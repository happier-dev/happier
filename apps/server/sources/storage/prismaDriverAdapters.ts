import type {
    SqlDriverAdapter,
    SqlDriverAdapterFactory,
    SqlQuery,
    SqlResultSet,
    Transaction,
} from "@prisma/driver-adapter-utils";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import type pg from "pg";

import type { DbProvider } from "@/config/databaseProvider";
import type { DatabasePoolStats } from "@/app/monitoring/metrics/databaseDriverMetrics";

import { isSqlTelemetryEnabled, recordSqlPhysicalStatement } from "@/utils/sqlTelemetry";

import { cancelPostgresCheckout, retireDisconnectedPostgresCheckout } from "./postgresCheckout";
import { parseSqliteDatabaseUrl, SqliteDriverAdapterFactory } from "./sqliteDriverAdapter";

/**
 * Builds the Prisma 7 driver adapter for a database URL. This is the only place Prisma
 * connection URLs are translated into driver settings, keeping the parameters the Rust
 * engine read from them:
 * - `connection_limit` → pool size (Rust default when absent: physical CPUs × 2 + 1, not the
 *   drivers' own 10); `pool_timeout` (seconds, Rust default 10) → wait for a pooled connection
 *   before failing;
 * - PostgreSQL `schema` → the generated queries' schema and the connection's search_path,
 *   so raw SQL resolves unqualified tables in the same schema as before.
 */
export interface PrismaDriverAdapter {
    readonly factory: SqlDriverAdapterFactory;
    /** Current pool state, read on demand. */
    readonly poolStats: () => DatabasePoolStats | null;
}

// Prisma URL parameters the Rust engine consumed; drivers must not see them as their own options.
const PRISMA_URL_PARAMETERS = [
    "connection_limit",
    "pool_timeout",
    "connect_timeout",
    "socket_timeout",
    "schema",
    "pgbouncer",
    "statement_cache_size",
    "sslaccept",
] as const;

const RUST_ENGINE_DEFAULT_POOL_TIMEOUT_SECONDS = 10;

/**
 * Physical cores as the Rust engine counted them (`num_cpus::get_physical`): distinct
 * (physical id, core id) pairs in Linux's /proc/cpuinfo, otherwise the logical CPU count.
 */
export function countPhysicalCpus(cpuInfo: string | null, logicalCpus: number): number {
    const cores = new Set<string>();
    for (const block of (cpuInfo ?? "").split(/\n\s*\n/)) {
        const physical = /^physical id\s*:\s*(\d+)/m.exec(block)?.[1];
        const core = /^core id\s*:\s*(\d+)/m.exec(block)?.[1];
        if (physical !== undefined && core !== undefined) cores.add(`${physical}:${core}`);
    }
    return cores.size > 0 ? cores.size : logicalCpus;
}

function readLinuxCpuInfo(): string | null {
    if (process.platform !== "linux") return null;
    try {
        return readFileSync("/proc/cpuinfo", "utf8");
    } catch {
        return null;
    }
}

/** The Rust engine's pool size for a URL without `connection_limit`: physical CPUs × 2 + 1. */
function resolveDefaultConnectionLimit(): number {
    return countPhysicalCpus(readLinuxCpuInfo(), availableParallelism()) * 2 + 1;
}

function readPositiveNumber(url: URL, name: string): number | null {
    const raw = url.searchParams.get(name);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
}

function stripPrismaParameters(url: URL): string {
    const driverUrl = new URL(url.toString());
    for (const name of PRISMA_URL_PARAMETERS) driverUrl.searchParams.delete(name);
    return driverUrl.toString();
}

function quotePostgresIdentifier(identifier: string): string {
    return `"${identifier.replaceAll('"', '""')}"`;
}

/**
 * The Rust engine's TLS reading of a PostgreSQL URL: `sslmode=prefer|require` encrypts and,
 * unless `sslaccept=strict`, accepts any certificate; `sslcert` names the CA certificate file;
 * `verify-full` verifies. node-postgres reads `require` as verify-full, so the mode is
 * translated here instead of being passed through.
 */
function resolvePostgresTls(url: URL): pg.PoolConfig["ssl"] | undefined {
    const mode = url.searchParams.get("sslmode");
    const caPath = url.searchParams.get("sslcert");
    const ca = caPath ? readFileSync(caPath, "utf8") : undefined;
    switch (mode) {
        case null:
            return undefined;
        case "disable":
            return false;
        case "verify-full":
            return { rejectUnauthorized: true, ...(ca ? { ca } : {}) };
        default:
            return { rejectUnauthorized: url.searchParams.get("sslaccept") === "strict", ...(ca ? { ca } : {}) };
    }
}

const POSTGRES_ISOLATION_LEVELS = new Set([
    "READ UNCOMMITTED",
    "READ COMMITTED",
    "REPEATABLE READ",
    "SERIALIZABLE",
]);

export interface PostgresTransactionFrame {
    readonly readOnly: boolean;
    readonly statementTimeoutMs?: number;
    readonly signal?: AbortSignal;
    claimed: boolean;
    appliedReadOnly: boolean;
    appliedStatementTimeoutMs?: number;
    connectionLost?: AbortSignal;
}

const postgresTransactionFrameStorage = new AsyncLocalStorage<PostgresTransactionFrame>();

/**
 * Associates one PostgreSQL `inTx()` attempt with its read-only mode and SQL statement budget so
 * the driver adapter can emit `BEGIN ISOLATION LEVEL ..., READ ONLY; SET LOCAL statement_timeout = ...`
 * in one PostgreSQL simple-query wire round-trip (100% PgBouncer transaction-mode safe).
 */
export function runWithPostgresTransactionFrame<T>(
    options: Readonly<{ readOnly: boolean; statementTimeoutMs?: number; signal?: AbortSignal }>,
    fn: (frame: PostgresTransactionFrame) => Promise<T>,
): Promise<T> {
    const frame: PostgresTransactionFrame = {
        readOnly: options.readOnly,
        statementTimeoutMs: options.statementTimeoutMs,
        signal: options.signal,
        claimed: false,
        appliedReadOnly: false,
    };
    return postgresTransactionFrameStorage.run(frame, () => fn(frame));
}

function normalizeValidPostgresStatementTimeoutMs(statementTimeoutMs: number | undefined): number | undefined {
    return typeof statementTimeoutMs === "number"
        && Number.isSafeInteger(statementTimeoutMs)
        && statementTimeoutMs >= 1
        ? statementTimeoutMs
        : undefined;
}

const STATIC_BEGIN_READ_COMMITTED_15S = "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL statement_timeout = 15000";
const STATIC_BEGIN_READ_COMMITTED_RO_15S = "BEGIN ISOLATION LEVEL READ COMMITTED, READ ONLY; SET LOCAL statement_timeout = 15000";
const STATIC_BEGIN_REPEATABLE_READ_RO_15S = "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY; SET LOCAL statement_timeout = 15000";
const STATIC_BEGIN_REPEATABLE_READ_15S = "BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL statement_timeout = 15000";
const STATIC_BEGIN_READ_COMMITTED = "BEGIN ISOLATION LEVEL READ COMMITTED";
const STATIC_BEGIN_REPEATABLE_READ_RO = "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY";

/** Formats a single PostgreSQL `BEGIN ...[; SET LOCAL statement_timeout = ...]` wire statement from validated modes. */
export function formatPostgresBeginStatement(
    isolationLevel: string | undefined,
    readOnly: boolean,
    statementTimeoutMs?: number,
): string | null {
    if (statementTimeoutMs === 15_000) {
        if (isolationLevel === "READ COMMITTED") {
            return readOnly ? STATIC_BEGIN_READ_COMMITTED_RO_15S : STATIC_BEGIN_READ_COMMITTED_15S;
        }
        if (isolationLevel === "REPEATABLE READ") {
            return readOnly ? STATIC_BEGIN_REPEATABLE_READ_RO_15S : STATIC_BEGIN_REPEATABLE_READ_15S;
        }
    } else if (statementTimeoutMs === undefined) {
        if (isolationLevel === "READ COMMITTED" && !readOnly) return STATIC_BEGIN_READ_COMMITTED;
        if (isolationLevel === "REPEATABLE READ" && readOnly) return STATIC_BEGIN_REPEATABLE_READ_RO;
    }
    if (isolationLevel !== undefined && !POSTGRES_ISOLATION_LEVELS.has(isolationLevel)) {
        return null;
    }
    const validTimeoutMs = normalizeValidPostgresStatementTimeoutMs(statementTimeoutMs);
    if (!isolationLevel && !readOnly && validTimeoutMs === undefined) return null;
    const beginClause = isolationLevel
        ? (readOnly ? `BEGIN ISOLATION LEVEL ${isolationLevel}, READ ONLY` : `BEGIN ISOLATION LEVEL ${isolationLevel}`)
        : (readOnly ? "BEGIN READ ONLY" : "BEGIN");
    return validTimeoutMs !== undefined
        ? `${beginClause}; SET LOCAL statement_timeout = ${validTimeoutMs}`
        : beginClause;
}

/** One statement as the driver sends it, including transaction framing Prisma's query log omits. */
export type DriverStatement = Readonly<{ query: string; params: readonly unknown[] }>;
export type DriverStatementObserver = (statement: DriverStatement) => void;

export type PostgresDriverTrace = Readonly<{
    checkout: (connect: () => Promise<pg.PoolClient>) => Promise<pg.PoolClient>;
    query: (run: () => Promise<SqlResultSet>) => Promise<SqlResultSet>;
}>;

type PendingPostgresBegin = {
    readonly sql: string;
    applied: boolean;
    client: ManagedPostgresClientInstance | null;
};

type PostgresTransactionCheckout = Readonly<{
    begin: PendingPostgresBegin | null;
    signal?: AbortSignal;
    connectionLost: AbortController;
}>;

interface ManagedPostgresClientInstance extends pg.PoolClient {
    __happierPendingBegin: PendingPostgresBegin | null;
}

/**
 * A pool client class with a stable V8 hidden class (no dynamic property addition
 * or `delete` on `conn.query`) that handles single-round-trip `BEGIN ...; SET LOCAL ...`
 * rewriting and optional driver statement observation without rest-array allocations.
 */
function rewritePendingBeginConfig(pendingBegin: PendingPostgresBegin, config: unknown): unknown {
    if (!pendingBegin.applied) {
        if (config === "BEGIN") {
            pendingBegin.applied = true;
            return pendingBegin.sql;
        }
        if (config && typeof config === "object" && (config as { text?: unknown }).text === "BEGIN") {
            pendingBegin.applied = true;
            // Clear values and name so node-postgres always uses the simple
            // query protocol ('Q'), which supports BEGIN ...; SET LOCAL ...
            // in a single wire round-trip (including PgBouncer transaction mode).
            return { ...(config as Record<string, unknown>), text: pendingBegin.sql, values: undefined, name: undefined };
        }
    }
    return config;
}

type PgFieldDescLike = Readonly<{ name: string; dataTypeID: number; format?: string }>;
type PgTypesLike = Readonly<{ getTypeParser: (oid: number, format?: string) => (val: string) => unknown }>;
type PgResultLike = {
    command: string | null;
    rowCount: number | null;
    oid: number | null;
    rows: unknown[];
    fields: readonly PgFieldDescLike[];
    _parsers: Array<(val: string) => unknown> | undefined;
    _types: PgTypesLike | undefined;
    RowCtor: null;
    rowAsArray: boolean;
    parseRow: (rowData: readonly (string | null)[]) => unknown;
    _parseRowAsArray: (rowData: readonly (string | null)[]) => unknown;
    _prebuiltEmptyResultObject: null;
};
type PgArrayQueryConfig = Readonly<{
    text?: string;
    values?: unknown[];
    rows?: number;
    types?: PgTypesLike;
    name?: string;
    queryMode?: string;
    binary?: boolean;
    portal?: string;
    rowMode?: string;
    callback?: unknown;
    submit?: unknown;
    query_timeout?: number;
}>;
type PgQueryCallback = (err: unknown, res: unknown) => void;

type FastPgQueryInstance = {
    _events: Record<string, unknown> | undefined;
    _eventsCount: number;
    _maxListeners: number | undefined;
    text: string | undefined;
    values: unknown[] | undefined;
    rows: number | undefined;
    types: PgTypesLike | undefined;
    name: string | undefined;
    queryMode: string | undefined;
    binary: boolean | undefined;
    portal: string;
    callback: PgQueryCallback | undefined;
    query_timeout: number | undefined;
    _rowMode: string;
    _result: PgResultLike;
    _results: PgResultLike;
    _canceledDueToError: boolean;
};

type FastArrayPgQueryFactory = (config: PgArrayQueryConfig, callback?: PgQueryCallback, clientTypes?: PgTypesLike) => FastPgQueryInstance;

const fastArrayPgQueryFactoryByCtor = new WeakMap<object, FastArrayPgQueryFactory | null>();

function buildFastArrayPgQueryFactory(
    QueryCtor: typeof pg.Query | undefined,
    defaultTypes?: PgTypesLike,
): FastArrayPgQueryFactory | null {
    if (typeof QueryCtor !== "function") return null;
    const cached = fastArrayPgQueryFactoryByCtor.get(QueryCtor);
    if (cached !== undefined) return cached;
    try {
        const probe = new QueryCtor({ text: "" }) as unknown as {
            submit?: unknown;
            _result?: { constructor?: { prototype?: Record<string, unknown> }; _parseRowAsArray?: unknown };
        };
        const resultProto = probe?._result?.constructor?.prototype;
        if (
            typeof probe?.submit !== "function"
            || !resultProto
            || typeof resultProto.addFields !== "function"
            || typeof resultProto._parseRowAsArray !== "function"
        ) {
            fastArrayPgQueryFactoryByCtor.set(QueryCtor, null);
            return null;
        }
        const queryProto = QueryCtor.prototype;
        const parseRowAsArray = resultProto._parseRowAsArray as (rowData: readonly (string | null)[]) => unknown;
        const fallbackAddFields = resultProto.addFields as (this: PgResultLike, fields: readonly PgFieldDescLike[]) => void;

        // Specialized Result prototype for rowMode === "array": populates `fields` and `_parsers`
        // directly without allocating `Object.create(null)` or spreading `_prebuiltEmptyResultObject`,
        // which `parseRowAsArray` never reads.
        const fastArrayResultProto = Object.create(resultProto) as Record<string, unknown>;
        fastArrayResultProto.addFields = function addFieldsArrayFast(
            this: PgResultLike,
            fieldDescriptions: readonly PgFieldDescLike[],
        ): void {
            const resolvedTypes = this._types ?? defaultTypes;
            if (!resolvedTypes) {
                fallbackAddFields.call(this, fieldDescriptions);
                return;
            }
            this.fields = fieldDescriptions;
            const len = fieldDescriptions.length;
            if (len === 0) return;
            const parsers = new Array<(val: string) => unknown>(len);
            for (let i = 0; i < len; i += 1) {
                const desc = fieldDescriptions[i]!;
                parsers[i] = resolvedTypes.getTypeParser(desc.dataTypeID, desc.format || "text");
            }
            this._parsers = parsers;
        };

        // Real constructors give V8 stable in-object hidden classes without Object.create transitions
        // or per-query EventEmitter `_events = Object.create(null)` allocations when unused.
        function FastArrayPgResult(this: PgResultLike, types: PgTypesLike | undefined) {
            this.command = null;
            this.rowCount = null;
            this.oid = null;
            this.rows = [];
            this.fields = [];
            this._parsers = undefined;
            this._types = types;
            this.RowCtor = null;
            this.rowAsArray = true;
            this.parseRow = parseRowAsArray;
            this._prebuiltEmptyResultObject = null;
        }
        FastArrayPgResult.prototype = fastArrayResultProto;
        const ResultCtor = FastArrayPgResult as unknown as new (types: PgTypesLike | undefined) => PgResultLike;

        const fastArrayQueryProto = Object.create(queryProto) as Record<string, unknown>;
        function FastArrayPgQuery(this: FastPgQueryInstance, config: PgArrayQueryConfig, callback?: PgQueryCallback, clientTypes?: PgTypesLike) {
            this._events = undefined;
            this._eventsCount = 0;
            this._maxListeners = undefined;
            this.text = config.text;
            this.values = config.values;
            this.rows = config.rows;
            this.types = config.types;
            this.name = config.name;
            this.queryMode = config.queryMode;
            this.binary = config.binary;
            this.portal = config.portal || "";
            this.callback = callback;
            this.query_timeout = config.query_timeout;
            this._rowMode = "array";
            const result = new ResultCtor(config.types ?? clientTypes);
            this._result = result;
            this._results = result;
            this._canceledDueToError = false;
        }
        FastArrayPgQuery.prototype = fastArrayQueryProto;
        const FastQueryCtor = FastArrayPgQuery as unknown as new (config: PgArrayQueryConfig, callback?: PgQueryCallback, clientTypes?: PgTypesLike) => FastPgQueryInstance;

        const factory: FastArrayPgQueryFactory = (config: PgArrayQueryConfig, callback?: PgQueryCallback, clientTypes?: PgTypesLike): FastPgQueryInstance =>
            new FastQueryCtor(config, callback, clientTypes);
        fastArrayPgQueryFactoryByCtor.set(QueryCtor, factory);
        return factory;
    } catch {
        fastArrayPgQueryFactoryByCtor.set(QueryCtor, null);
        return null;
    }
}

/** Internal test hook for verifying FastArrayPgQuery construction & Result.addFields. */
export function createFastArrayPgQueryForTest(QueryCtor: typeof pg.Query, config: PgArrayQueryConfig): FastPgQueryInstance | null {
    return buildFastArrayPgQueryFactory(QueryCtor)?.(config) ?? null;
}

function isFastArrayPgQueryConfig(config: unknown): config is PgArrayQueryConfig {
    if (config === null || typeof config !== "object") return false;
    const cfg = config as PgArrayQueryConfig;
    return cfg.rowMode === "array"
        && typeof cfg.submit !== "function"
        && cfg.callback === undefined
        && !(process as { domain?: unknown }).domain;
}

function resolveFastArrayPgQueryCallback(values: unknown, callback: unknown): PgQueryCallback | null | undefined {
    // undefined => promise overload; function => callback overload (including pg-pool's pool.query);
    // null => unsupported overload (e.g. separate values array), fall back to pg.Client.
    if (values === undefined) {
        if (callback === undefined) return undefined;
        return typeof callback === "function" ? (callback as PgQueryCallback) : null;
    }
    if (callback === undefined && typeof values === "function") {
        return values as PgQueryCallback;
    }
    return null;
}

function createManagedPostgresClient(
    Client: typeof pg.Client,
    QueryCtor: typeof pg.Query | undefined,
    onDriverStatement: DriverStatementObserver | undefined,
    sqlTelemetry: boolean,
    defaultTypes?: PgTypesLike,
): typeof pg.Client {
    const fastArrayQuery = buildFastArrayPgQueryFactory(QueryCtor, defaultTypes);
    if (!onDriverStatement && !sqlTelemetry) {
        return class ManagedPostgresClient extends Client {
            __happierPendingBegin: PendingPostgresBegin | null = null;

            // super.query resolves Client.prototype.query dynamically on each call so
            // connections opened before initializeServerSentry() immediately observe Sentry's unpatch.
            override query(config?: unknown, values?: unknown, callback?: unknown): any {
                const pendingBegin = this.__happierPendingBegin;
                if (pendingBegin !== null) {
                    this.__happierPendingBegin = null;
                    config = rewritePendingBeginConfig(pendingBegin, config);
                }
                if (fastArrayQuery !== null && isFastArrayPgQueryConfig(config)) {
                    const resolvedCb = resolveFastArrayPgQueryCallback(values, callback);
                    if (resolvedCb !== null) {
                        const clientTypes = (this as unknown as { _types?: PgTypesLike })._types;
                        if (resolvedCb !== undefined) {
                            const query = fastArrayQuery(config, resolvedCb, clientTypes);
                            return (super.query as (q: unknown) => unknown)(query);
                        }
                        const query = fastArrayQuery(config, undefined, clientTypes);
                        return new Promise((resolve, reject) => {
                            query.callback = (err, res) => {
                                if (err) {
                                    if (typeof err === "object") Error.captureStackTrace(err);
                                    reject(err);
                                } else {
                                    resolve(res);
                                }
                            };
                            (super.query as (q: unknown) => unknown)(query);
                        });
                    }
                }
                if (callback === undefined) {
                    if (values === undefined) {
                        return (super.query as (c?: unknown) => unknown)(config);
                    }
                    return (super.query as (c?: unknown, v?: unknown) => unknown)(config, values);
                }
                return (super.query as (c?: unknown, v?: unknown, cb?: unknown) => unknown)(config, values, callback);
            }
        };
    }
    return class ObservedManagedPostgresClient extends Client {
        __happierPendingBegin: PendingPostgresBegin | null = null;

        override query(config?: unknown, values?: unknown, callback?: unknown): any {
            const pendingBegin = this.__happierPendingBegin;
            if (pendingBegin !== null) {
                this.__happierPendingBegin = null;
                config = rewritePendingBeginConfig(pendingBegin, config);
            }
            const text = typeof config === "string"
                ? config
                : (config as { text?: unknown } | null)?.text;
            if (typeof text === "string") {
                if (sqlTelemetry) recordSqlPhysicalStatement(text);
                if (onDriverStatement) {
                    const params = typeof config === "string"
                        ? values
                        : (config as { values?: unknown }).values;
                    onDriverStatement({ query: text, params: Array.isArray(params) ? params : [] });
                }
            }
            if (fastArrayQuery !== null && isFastArrayPgQueryConfig(config)) {
                const resolvedCb = resolveFastArrayPgQueryCallback(values, callback);
                if (resolvedCb !== null) {
                    const clientTypes = (this as unknown as { _types?: PgTypesLike })._types;
                    if (resolvedCb !== undefined) {
                        const query = fastArrayQuery(config, resolvedCb, clientTypes);
                        return (super.query as (q: unknown) => unknown)(query);
                    }
                    const query = fastArrayQuery(config, undefined, clientTypes);
                    return new Promise((resolve, reject) => {
                        query.callback = (err, res) => {
                            if (err) {
                                if (typeof err === "object") Error.captureStackTrace(err);
                                reject(err);
                            } else {
                                resolve(res);
                            }
                        };
                        (super.query as (q: unknown) => unknown)(query);
                    });
                }
            }
            if (callback === undefined) {
                if (values === undefined) {
                    return (super.query as (c?: unknown) => unknown)(config);
                }
                return (super.query as (c?: unknown, v?: unknown) => unknown)(config, values);
            }
            return (super.query as (c?: unknown, v?: unknown, cb?: unknown) => unknown)(config, values, callback);
        }
    };
}

/** Internal test hook for ManagedPostgresClient unit tests. */
export const createManagedPostgresClientForTest = createManagedPostgresClient;

/** Load the selected network driver at Prisma's first connection. */
function deferNetworkDriver(
    provider: SqlDriverAdapterFactory["provider"],
    adapterName: SqlDriverAdapterFactory["adapterName"],
    load: () => Promise<PrismaDriverAdapter>,
): PrismaDriverAdapter {
    let pending: Promise<PrismaDriverAdapter> | undefined;
    let loaded: PrismaDriverAdapter | undefined;
    return {
        factory: {
            provider,
            adapterName,
            async connect(): Promise<SqlDriverAdapter> {
                pending ??= load().then(driver => {
                    loaded = driver;
                    return driver;
                }, error => {
                    pending = undefined;
                    throw error;
                });
                return (await pending).factory.connect();
            },
        },
        poolStats: () => loaded ? loaded.poolStats() : { open: 0, idle: 0, waiting: 0 },
    };
}

function createPostgresAdapter(
    provider: "postgres" | "pglite",
    databaseUrl: string,
    { onDriverStatement, postgresApplicationName, postgresTrace }: Pick<PrismaDriverAdapterOptions, "onDriverStatement" | "postgresApplicationName" | "postgresTrace">,
    sqlTelemetry: boolean,
): PrismaDriverAdapter {
    const url = new URL(databaseUrl);
    const schema = url.searchParams.get("schema") ?? undefined;
    const connectionLimit = readPositiveNumber(url, "connection_limit") ?? resolveDefaultConnectionLimit();
    const poolTimeoutSeconds = readPositiveNumber(url, "pool_timeout") ?? RUST_ENGINE_DEFAULT_POOL_TIMEOUT_SECONDS;
    const ssl = resolvePostgresTls(url);
    const driverUrl = new URL(stripPrismaParameters(url));
    for (const name of ["sslmode", "sslcert"]) driverUrl.searchParams.delete(name);
    const driver = deferNetworkDriver("postgres", "@prisma/adapter-pg", async () => {
        const [{ PrismaPg }, { default: pg }] = await Promise.all([
            import("@prisma/adapter-pg"),
            import("pg"),
        ]);
        // PrismaPg identifies external pools using its own pg.Pool constructor.
        // Pass config so separately loaded copies of pg cannot turn a Pool into startup options.
        const connectionTimeoutMillis = Math.round(poolTimeoutSeconds * 1000);
        const connectionConfig = { connectionString: driverUrl.toString(), ...(ssl !== undefined ? { ssl } : {}) };
        const baseFactory = new PrismaPg({
            ...connectionConfig,
            fallback_application_name: postgresApplicationName,
            max: connectionLimit,
            connectionTimeoutMillis,
            ...(schema ? { options: `-c search_path=${quotePostgresIdentifier(schema)}` } : {}),
            ...(provider === "postgres" ? {
                // pg-pool awaits this once per new connection, before handing it to Prisma.
                async onConnect(client: pg.ClientBase) {
                    try {
                        // Connection setup is outside the request's SQL statement accounting.
                        await pg.Client.prototype.query.bind(client)("SET jit = off");
                    } catch {
                        // The setting is best effort. A rejected SET leaves the server default in effect.
                    }
                },
            } : {}),
            Client: createManagedPostgresClient(pg.Client, pg.Query, onDriverStatement, sqlTelemetry, pg.types as unknown as PgTypesLike),
        }, schema ? { schema } : undefined);
        const transactionCheckoutStorage = new AsyncLocalStorage<PostgresTransactionCheckout>();
        const traceCheckout = postgresTrace?.checkout;
        let activePool: pg.Pool | undefined;
        const factory: SqlDriverAdapterFactory = {
            provider: baseFactory.provider,
            adapterName: baseFactory.adapterName,
            async connect(): Promise<SqlDriverAdapter> {
                const adapter = await baseFactory.connect();
                const pool = adapter.underlyingDriver();
                const rawConnect = pool.connect.bind(pool);
                type ConnectCallback = Parameters<pg.Pool["connect"]>[0];
                function connectManaged(): Promise<pg.PoolClient>;
                function connectManaged(callback: ConnectCallback): void;
                function connectManaged(callback?: ConnectCallback): Promise<pg.PoolClient> | void {
                    if (callback) return rawConnect(callback);
                    // PrismaPg starts transactions through the promise overload.
                    const checkout = transactionCheckoutStorage.getStore();
                    const connectPromise = traceCheckout ? traceCheckout(() => rawConnect()) : rawConnect();
                    if (!checkout) return connectPromise;
                    return connectPromise.then(conn => {
                        retireDisconnectedPostgresCheckout(conn, checkout.connectionLost, checkout.signal && {
                            signal: checkout.signal,
                            cancel: () => cancelPostgresCheckout(conn, pg.Client, connectionConfig, connectionTimeoutMillis),
                        });
                        checkout.connectionLost.signal.throwIfAborted();
                        if (checkout.begin) {
                            const managed = conn as ManagedPostgresClientInstance;
                            managed.__happierPendingBegin = checkout.begin;
                            checkout.begin.client = managed;
                        }
                        return conn;
                    });
                }
                pool.connect = connectManaged;
                activePool = pool;
                return {
                    provider: adapter.provider,
                    adapterName: adapter.adapterName,
                    queryRaw: adapter.queryRaw.bind(adapter),
                    executeRaw: adapter.executeRaw.bind(adapter),
                    executeScript: adapter.executeScript.bind(adapter),
                    startTransaction: async (isolationLevel) => {
                        const frame = postgresTransactionFrameStorage.getStore();
                        const claimFrame = frame !== undefined && !frame.claimed;
                        if (claimFrame) frame.claimed = true;
                        const readOnly = claimFrame && frame.readOnly;
                        const requestedTimeoutMs = claimFrame
                            ? normalizeValidPostgresStatementTimeoutMs(frame.statementTimeoutMs)
                            : undefined;
                        const beginSql = formatPostgresBeginStatement(isolationLevel, readOnly, requestedTimeoutMs);
                        const pendingBegin: PendingPostgresBegin | null = beginSql ? { sql: beginSql, applied: false, client: null } : null;
                        const checkout: PostgresTransactionCheckout = { begin: pendingBegin, connectionLost: new AbortController(),
                            signal: claimFrame ? frame.signal : undefined };
                        if (claimFrame) frame.connectionLost = checkout.connectionLost.signal;
                        let tx: Transaction;
                        try {
                            tx = await transactionCheckoutStorage.run(checkout, () =>
                                adapter.startTransaction(pendingBegin ? undefined : isolationLevel));
                        } catch (error) {
                            checkout.connectionLost.signal.throwIfAborted();
                            throw error;
                        } finally {
                            const managed = pendingBegin?.client;
                            if (managed && managed.__happierPendingBegin === pendingBegin) {
                                managed.__happierPendingBegin = null;
                            }
                            if (pendingBegin) pendingBegin.client = null;
                        }
                        checkout.connectionLost.signal.throwIfAborted();
                        if (!pendingBegin) return tx;
                        if (!pendingBegin.applied) {
                            // Fail closed if @prisma/adapter-pg ever changes its internal BEGIN SQL.
                            const modeSql = formatPostgresBeginStatement(isolationLevel, readOnly);
                            if (modeSql) {
                                const modeClause = modeSql.slice("BEGIN ".length);
                                await tx.executeRaw({ sql: `SET TRANSACTION ${modeClause}`, args: [], argTypes: [] });
                            }
                            if (claimFrame && readOnly) {
                                frame.appliedReadOnly = true;
                            }
                            return tx;
                        }
                        if (claimFrame && readOnly) {
                            frame.appliedReadOnly = true;
                        }
                        if (claimFrame && requestedTimeoutMs !== undefined) {
                            frame.appliedStatementTimeoutMs = requestedTimeoutMs;
                        }
                        return tx;
                    },
                    ...(adapter.getConnectionInfo ? { getConnectionInfo: () => adapter.getConnectionInfo!() } : {}),
                    dispose: async () => {
                        try {
                            await adapter.dispose();
                        } finally {
                            if (activePool === pool) activePool = undefined;
                        }
                    },
                };
            },
        };
        return {
            factory,
            poolStats: () => ({
                open: activePool?.totalCount ?? 0,
                idle: activePool?.idleCount ?? 0,
                waiting: activePool?.waitingCount ?? 0,
            }),
        };
    });
    return {
        factory: driver.factory,
        poolStats: () => {
            const stats = driver.poolStats();
            return stats && { ...stats, max: connectionLimit, poolTimeoutSeconds };
        },
    };
}

function observeMysqlStatements(client: {
    query: (...args: never[]) => unknown;
    execute: (...args: never[]) => unknown;
}): void {
    for (const method of ["query", "execute"] as const) {
        const run = client[method].bind(client);
        client[method] = (...args) => {
            const [statement]: readonly unknown[] = args;
            const sql = typeof statement === "string" ? statement
                : statement && typeof statement === "object" ? Reflect.get(statement, "sql") : undefined;
            recordSqlPhysicalStatement(typeof sql === "string" ? sql : undefined);
            return run(...args);
        };
    }
}

function createMysqlAdapter(databaseUrl: string, sqlTelemetry: boolean): PrismaDriverAdapter {
    const url = new URL(databaseUrl);
    const connectionLimit = readPositiveNumber(url, "connection_limit") ?? resolveDefaultConnectionLimit();
    const poolTimeoutSeconds = readPositiveNumber(url, "pool_timeout") ?? RUST_ENGINE_DEFAULT_POOL_TIMEOUT_SECONDS;
    const driverUrl = new URL(stripPrismaParameters(url));
    driverUrl.protocol = "mariadb:";
    driverUrl.searchParams.set("connectionLimit", String(connectionLimit));
    driverUrl.searchParams.set("acquireTimeout", String(Math.round(poolTimeoutSeconds * 1000)));
    // The adapter's own default for pools it creates: Prisma's plan cache, not the driver, owns reuse.
    driverUrl.searchParams.set("prepareCacheLength", "0");
    // The server-key exchange the Rust engine performed for caching_sha2_password accounts.
    if (!driverUrl.searchParams.has("allowPublicKeyRetrieval")) driverUrl.searchParams.set("allowPublicKeyRetrieval", "true");
    return deferNetworkDriver("mysql", "@prisma/adapter-mariadb", async () => {
        const [{ PrismaMariaDb }, { createPool }] = await Promise.all([
            import("@prisma/adapter-mariadb"),
            import("mariadb"),
        ]);
        const pool = createPool(driverUrl.toString());
        if (sqlTelemetry) {
            // Adapter-mariadb dispatches autocommit SQL through the pool and
            // transaction SQL (including BEGIN/COMMIT/ROLLBACK) on a connection.
            observeMysqlStatements(pool);
            const connect = pool.getConnection.bind(pool);
            pool.getConnection = async () => {
                const connection = await connect();
                observeMysqlStatements(connection);
                return connection;
            };
        }
        // Prisma 7.10.1 declares a MariaDB 3.5.4 pool. Its adapter uses the query
        // and connection lifecycle APIs, which 3.5.5 retains despite changes to
        // the pool event overloads and connection metadata types.
        type Adapter = Awaited<ReturnType<InstanceType<typeof PrismaMariaDb>['connect']>>;
        const adapterPool = pool as unknown as ReturnType<Adapter['underlyingDriver']>;
        return {
            factory: new PrismaMariaDb(adapterPool, { disposeExternalPool: true }),
            poolStats: () => ({
                open: pool.totalConnections(),
                idle: pool.idleConnections(),
                waiting: pool.taskQueueSize(),
            }),
        };
    });
}

type PrismaDriverAdapterOptions = Readonly<{
    sqliteBusyTimeoutMs: number;
    onDriverStatement?: DriverStatementObserver;
    onSqliteStatementAttempt?: (sql: string) => void;
    postgresApplicationName?: string;
    postgresTrace?: PostgresDriverTrace;
}>;

export function createPrismaDriverAdapter(
    provider: DbProvider,
    databaseUrl: string,
    options: PrismaDriverAdapterOptions,
): PrismaDriverAdapter {
    const sqlTelemetry = isSqlTelemetryEnabled();
    if (provider === "postgres" || provider === "pglite") return createPostgresAdapter(provider, databaseUrl, options, sqlTelemetry);
    if (options.onDriverStatement) throw new Error(`Driver statement observation is not implemented for ${provider}`);
    if (provider === "mysql") return createMysqlAdapter(databaseUrl, sqlTelemetry);
    const existingObserver = options.onSqliteStatementAttempt;
    const onSqliteStatementAttempt = sqlTelemetry
        ? (existingObserver ? (sql: string) => { existingObserver(sql); recordSqlPhysicalStatement(sql); } : recordSqlPhysicalStatement)
        : existingObserver;
    const factory = new SqliteDriverAdapterFactory({
        ...parseSqliteDatabaseUrl(databaseUrl),
        busyTimeoutMs: options.sqliteBusyTimeoutMs,
        onSqliteStatementAttempt,
    });
    return { factory, poolStats: () => factory.poolStats() };
}

class TimedTransaction implements Transaction {
    readonly provider: Transaction["provider"];
    readonly adapterName: Transaction["adapterName"];
    readonly options: Transaction["options"];

    constructor(
        protected readonly inner: Transaction,
        private readonly runQueryRaw: (target: Pick<SqlDriverAdapter, "queryRaw">, statement: SqlQuery) => Promise<SqlResultSet>,
        private readonly runExecuteRaw: (target: Pick<SqlDriverAdapter, "executeRaw">, statement: SqlQuery) => Promise<number>,
    ) {
        this.provider = inner.provider;
        this.adapterName = inner.adapterName;
        this.options = inner.options;
    }

    queryRaw(statement: SqlQuery): Promise<SqlResultSet> {
        return this.runQueryRaw(this.inner, statement);
    }

    executeRaw(statement: SqlQuery): Promise<number> {
        return this.runExecuteRaw(this.inner, statement);
    }

    commit(): Promise<void> {
        return this.inner.commit();
    }

    rollback(): Promise<void> {
        return this.inner.rollback();
    }
}

class TimedSavepointTransaction extends TimedTransaction {
    createSavepoint(name: string): Promise<void> {
        return this.inner.createSavepoint!(name);
    }

    rollbackToSavepoint(name: string): Promise<void> {
        return this.inner.rollbackToSavepoint!(name);
    }

    releaseSavepoint(name: string): Promise<void> {
        return this.inner.releaseSavepoint!(name);
    }
}

/** Times every SQL statement the client sends, for `prisma_datasource_queries_duration_histogram_ms`. */
export function withStatementTiming(
    factory: SqlDriverAdapterFactory,
    observeMs?: (durationMs: number) => void,
    traceQuery?: PostgresDriverTrace["query"],
): SqlDriverAdapterFactory {
    if (!observeMs && !traceQuery) return factory;

    const runQueryRaw = observeMs
        ? traceQuery
            ? async (target: Pick<SqlDriverAdapter, "queryRaw">, statement: SqlQuery): Promise<SqlResultSet> => {
                const startedAt = performance.now();
                try {
                    return await traceQuery(() => target.queryRaw(statement));
                } finally {
                    observeMs(performance.now() - startedAt);
                }
            }
            : async (target: Pick<SqlDriverAdapter, "queryRaw">, statement: SqlQuery): Promise<SqlResultSet> => {
                const startedAt = performance.now();
                try {
                    return await target.queryRaw(statement);
                } finally {
                    observeMs(performance.now() - startedAt);
                }
            }
        : (target: Pick<SqlDriverAdapter, "queryRaw">, statement: SqlQuery): Promise<SqlResultSet> =>
            traceQuery!(() => target.queryRaw(statement));

    const runExecuteRaw = observeMs
        ? async (target: Pick<SqlDriverAdapter, "executeRaw">, statement: SqlQuery): Promise<number> => {
            const startedAt = performance.now();
            try {
                return await target.executeRaw(statement);
            } finally {
                observeMs(performance.now() - startedAt);
            }
        }
        : (target: Pick<SqlDriverAdapter, "executeRaw">, statement: SqlQuery): Promise<number> =>
            target.executeRaw(statement);

    // Explicit delegation: driver adapters keep #private state, so their methods must run on themselves.
    const timeTransaction = (transaction: Transaction): Transaction =>
        transaction.createSavepoint
            ? new TimedSavepointTransaction(transaction, runQueryRaw, runExecuteRaw)
            : new TimedTransaction(transaction, runQueryRaw, runExecuteRaw);

    return {
        provider: factory.provider,
        adapterName: factory.adapterName,
        async connect(): Promise<SqlDriverAdapter> {
            const adapter = await factory.connect();
            return {
                provider: adapter.provider,
                adapterName: adapter.adapterName,
                queryRaw: (statement: SqlQuery): Promise<SqlResultSet> => runQueryRaw(adapter, statement),
                executeRaw: (statement: SqlQuery): Promise<number> => runExecuteRaw(adapter, statement),
                executeScript: (script: string) => adapter.executeScript(script),
                startTransaction: (isolationLevel) =>
                    adapter.startTransaction(isolationLevel).then(timeTransaction),
                ...(adapter.getConnectionInfo ? { getConnectionInfo: () => adapter.getConnectionInfo!() } : {}),
                dispose: () => adapter.dispose(),
            };
        },
    };
}
