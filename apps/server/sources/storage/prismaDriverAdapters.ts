import type {
    SqlDriverAdapter,
    SqlDriverAdapterFactory,
    SqlQuery,
    SqlResultSet,
    Transaction,
} from "@prisma/driver-adapter-utils";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import type pg from "pg";

import type { DbProvider } from "@/config/databaseProvider";
import type { DatabasePoolStats } from "@/app/monitoring/metrics/databaseDriverMetrics";

import { isSqlTelemetryEnabled, recordSqlPhysicalStatement } from "@/utils/sqlTelemetry";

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

/** One statement as the driver sends it, including transaction framing Prisma's query log omits. */
export type DriverStatement = Readonly<{ query: string; params: readonly unknown[] }>;
export type DriverStatementObserver = (statement: DriverStatement) => void;

export type PostgresDriverTrace = Readonly<{
    checkout: (connect: () => Promise<pg.PoolClient>) => Promise<pg.PoolClient>;
    query: (run: () => Promise<SqlResultSet>) => Promise<SqlResultSet>;
}>;

/**
 * A pool client class that reports each statement before sending it. It lives in the pool's
 * options: after `$disconnect()` the adapter builds its next pool from those options, so every
 * later pool keeps the observer (a listener on one pool instance would stop seeing statements).
 */
function createObservedPostgresClient(
    Client: typeof pg.Client, onDriverStatement: DriverStatementObserver | undefined, sqlTelemetry: boolean,
): typeof pg.Client {
    return class ObservedPostgresClient extends Client {
        constructor(config?: string | pg.ClientConfig) {
            super(config);
            // Statement-cost contracts count what reaches PostgreSQL: adapter-pg sends BEGIN and
            // SET TRANSACTION itself, outside the statements Prisma's query log reports.
            const query = this.query.bind(this) as (...args: unknown[]) => unknown;
            (this as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
                const [config, values] = args;
                const text = typeof config === "string" ? config : (config as { text?: unknown } | null)?.text;
                if (typeof text === "string") {
                    if (sqlTelemetry) recordSqlPhysicalStatement(text);
                    if (onDriverStatement) {
                        const params = typeof config === "string" ? values : (config as { values?: unknown }).values;
                        onDriverStatement({ query: text, params: Array.isArray(params) ? params : [] });
                    }
                }
                return query(...args);
            };
        }
    };
}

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
        const pool = new pg.Pool({
            connectionString: driverUrl.toString(),
            fallback_application_name: postgresApplicationName,
            max: connectionLimit,
            connectionTimeoutMillis: Math.round(poolTimeoutSeconds * 1000),
            ...(ssl !== undefined ? { ssl } : {}),
            ...(schema ? { options: `-c search_path=${quotePostgresIdentifier(schema)}` } : {}),
            ...(onDriverStatement || sqlTelemetry
                ? { Client: createObservedPostgresClient(pg.Client, onDriverStatement, sqlTelemetry) } : {}),
        });
        if (postgresTrace) {
            const connect = pool.connect.bind(pool);
            const traceCheckout = postgresTrace.checkout;
            type ConnectCallback = Parameters<pg.Pool["connect"]>[0];
            function connectWithTrace(): Promise<pg.PoolClient>;
            function connectWithTrace(callback: ConnectCallback): void;
            function connectWithTrace(callback?: ConnectCallback): Promise<pg.PoolClient> | void {
                if (callback) return connect(callback);
                // PrismaPg starts transactions through the promise overload.
                return traceCheckout(() => connect());
            }
            pool.connect = connectWithTrace;
        }
        return {
            factory: new PrismaPg(pool, { ...(schema ? { schema } : {}), disposeExternalPool: true }),
            poolStats: () => ({ open: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }),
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
        return {
            factory: new PrismaMariaDb(pool, { disposeExternalPool: true }),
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
    if (provider === "postgres" || provider === "pglite") return createPostgresAdapter(databaseUrl, options, sqlTelemetry);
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

/** Times every SQL statement the client sends, for `prisma_datasource_queries_duration_histogram_ms`. */
export function withStatementTiming(
    factory: SqlDriverAdapterFactory,
    observeMs?: (durationMs: number) => void,
    traceQuery?: PostgresDriverTrace["query"],
): SqlDriverAdapterFactory {
    const timed = async <T>(run: () => Promise<T>): Promise<T> => {
        if (!observeMs) return run();
        const startedAt = performance.now();
        try {
            return await run();
        } finally {
            observeMs(performance.now() - startedAt);
        }
    };
    const query = (run: () => Promise<SqlResultSet>): Promise<SqlResultSet> =>
        timed(() => traceQuery ? traceQuery(run) : run());
    // Explicit delegation: driver adapters keep #private state, so their methods must run on themselves.
    const timeTransaction = (transaction: Transaction): Transaction => ({
        provider: transaction.provider,
        adapterName: transaction.adapterName,
        options: transaction.options,
        queryRaw: (statement: SqlQuery): Promise<SqlResultSet> => query(() => transaction.queryRaw(statement)),
        executeRaw: (query: SqlQuery): Promise<number> => timed(() => transaction.executeRaw(query)),
        commit: () => transaction.commit(),
        rollback: () => transaction.rollback(),
        ...(transaction.createSavepoint ? { createSavepoint: (name: string) => transaction.createSavepoint!(name) } : {}),
        ...(transaction.rollbackToSavepoint ? { rollbackToSavepoint: (name: string) => transaction.rollbackToSavepoint!(name) } : {}),
        ...(transaction.releaseSavepoint ? { releaseSavepoint: (name: string) => transaction.releaseSavepoint!(name) } : {}),
    });
    return {
        provider: factory.provider,
        adapterName: factory.adapterName,
        async connect(): Promise<SqlDriverAdapter> {
            const adapter = await factory.connect();
            return {
                provider: adapter.provider,
                adapterName: adapter.adapterName,
                queryRaw: (statement: SqlQuery): Promise<SqlResultSet> => query(() => adapter.queryRaw(statement)),
                executeRaw: (query: SqlQuery): Promise<number> => timed(() => adapter.executeRaw(query)),
                executeScript: (script: string) => adapter.executeScript(script),
                startTransaction: async (...args: Parameters<SqlDriverAdapter["startTransaction"]>) =>
                    timeTransaction(await adapter.startTransaction(...args)),
                ...(adapter.getConnectionInfo ? { getConnectionInfo: () => adapter.getConnectionInfo!() } : {}),
                dispose: () => adapter.dispose(),
            };
        },
    };
}
