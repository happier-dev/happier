import { createHmac, randomBytes } from "node:crypto";

import { readWebLatencySqlOperationSite, readWebLatencySqlTelemetry, runWithWebLatencySqlOperationSite, runWithWebLatencySqlTelemetry } from "@/utils/webLatencyTrace";

const N1_THRESHOLD = 3;

type Model = Readonly<{
    name: string;
    dbName?: string | null;
    fields: readonly Readonly<{ name: string; kind: string; type: string }>[];
}>;

type StatementFingerprint = {
    verb: string;
    table: string | null;
    fingerprint: string;
    callSite: string | null;
    count: number;
};

type ShapeCount = { count: number; callSite?: string };

export type SqlTelemetryAccumulator = {
    ormCount: number;
    sqlCount: number;
    txCount: number;
    shapes: Map<string, ShapeCount>;
    fingerprints?: Map<string, StatementFingerprint>;
    models?: readonly Model[];
};

type SqlTelemetrySummary = Readonly<{
    ormCount: number;
    sqlCount: number;
    txCount: number;
    n1: readonly Readonly<{ shape: string } & ShapeCount>[];
    sqlFingerprints?: readonly StatementFingerprint[];
}>;

export function isSqlTelemetryEnabled(): boolean {
    return process.env.HAPPIER_SQL_TELEMETRY === "1";
}

export function withSqlTelemetryScope<T>(run: () => T): T {
    return isSqlTelemetryEnabled()
        ? runWithWebLatencySqlTelemetry({ ormCount: 0, sqlCount: 0, txCount: 0, shapes: new Map(),
            ...(process.env.HAPPIER_SQL_TELEMETRY_FINGERPRINTS === "1" ? { fingerprints: new Map() } : {}),
        }, run)
        : run();
}

// Prisma argument containers preserve the current model. Relation fields switch
// the model, while scalar and JSON fields never expose payload keys as fields.
const argumentContainers = new Set([
    "where", "select", "include", "omit", "orderBy", "cursor", "distinct", "take", "skip",
    "data", "create", "createMany", "update", "updateMany", "upsert", "connect", "connectOrCreate",
    "disconnect", "delete", "deleteMany", "set", "skipDuplicates", "AND", "OR", "NOT",
    "is", "isNot", "some", "none", "every", "having", "by", "_count", "_avg", "_sum", "_min", "_max",
]);
const scalarOperators = new Set([
    "equals", "not", "in", "notIn", "lt", "lte", "gt", "gte", "contains", "startsWith", "endsWith",
    "mode", "search", "has", "hasEvery", "hasSome", "isEmpty", "set", "push",
    "increment", "decrement", "multiply", "divide", "sort", "nulls",
]);

function collectPaths(
    args: unknown, model: Model, models: readonly Model[], prefix: string, paths: Set<string>,
): void {
    if (Array.isArray(args)) {
        for (const item of args) collectPaths(item, model, models, prefix, paths);
        return;
    }
    if (args === null || typeof args !== "object") return;

    for (const key of Object.keys(args)) {
        const field = prefix ? model.fields.find(field => field.name === key) : undefined;
        if (!field && !argumentContainers.has(key)) continue;
        const path = prefix ? `${prefix}.${key}` : key;
        paths.add(path);
        if (field?.type === "Json") continue;
        const value: unknown = Reflect.get(args, key);
        if (!field || field.kind === "object") {
            const nestedModel = field ? models.find(model => model.name === field.type) : model;
            if (nestedModel) collectPaths(value, nestedModel, models, path, paths);
        } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
            for (const operator of Object.keys(value)) {
                if (scalarOperators.has(operator)) paths.add(`${path}.${operator}`);
            }
        }
    }
}

function queryShape(model: Model, operation: string, args: unknown, models: readonly Model[]): string {
    const paths = new Set<string>();
    collectPaths(args, model, models, "", paths);
    const groups = new Map<string, string[]>();
    for (const path of [...paths].sort()) {
        const dot = path.indexOf(".");
        const group = dot < 0 ? path : path.slice(0, dot);
        const children = groups.get(group) ?? [];
        if (dot >= 0) children.push(path.slice(dot + 1));
        groups.set(group, children);
    }
    const keys = [...groups].map(([group, children]) => children.length ? `${group}[${children.join(",")}]` : group);
    return [`${model.name}.${operation}`, ...keys].join(":");
}

function captureCallSite(): string | undefined {
    // Capture only a source-relative frame. Never emit the raw stack or absolute paths.
    for (const frame of new Error().stack?.split("\n") ?? []) {
        const site = frame.match(/[/\\]server[/\\]sources[/\\]([\w./\\-]+:\d+:\d+)\)?$/u)?.[1];
        if (site && !/^(?:utils[/\\]sqlTelemetry|storage[/\\](?:prisma|prismaDriverAdapters|sqliteDriverAdapter|inTx))\.ts:/u.test(site)) return site.replaceAll("\\", "/");
    }
    return undefined;
}

export function recordSqlOrmOperation(
    modelName: string | undefined, operation: string, args: unknown, models: readonly Model[],
): void {
    const current = readWebLatencySqlTelemetry();
    if (!current) return;
    current.ormCount++;
    // Raw operations contribute to the total without grouping unrelated SQL strings.
    const model = modelName && models.find(model => model.name === modelName);
    if (!model) return;
    const shape = queryShape(model, operation, args, models);
    const entry = current.shapes.get(shape) ?? { count: 0 };
    if (++entry.count === N1_THRESHOLD) entry.callSite = captureCallSite();
    current.shapes.set(shape, entry);
}

export function withSqlOrmOperationSite<T>(models: readonly Model[], run: () => T): T {
    const telemetry = readWebLatencySqlTelemetry();
    if (!telemetry?.fingerprints) return run();
    telemetry.models ??= models;
    return withSqlOperationSite(run);
}

export function withSqlOperationSite<T>(run: () => T): T {
    if (!readWebLatencySqlTelemetry()?.fingerprints) return run();
    const site = captureCallSite();
    return site ? runWithWebLatencySqlOperationSite(site, run) : run();
}

// The digest is useful for grouping within a Home run. A process-local key
// also keeps inline/raw literals and identifiers out of guessable digests.
const statementVerbs = new Set([
    "SELECT", "INSERT", "UPDATE", "DELETE", "WITH", "REPLACE", "MERGE", "UPSERT",
    "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE", "SET", "PRAGMA", "EXPLAIN",
    "CREATE", "ALTER", "DROP", "TRUNCATE",
]);
let fingerprintKey: Buffer | undefined;
export function recordSqlPhysicalStatement(sql: string | undefined): void {
    const current = readWebLatencySqlTelemetry();
    if (!current) return;
    current.sqlCount++;
    if (!current.fingerprints || !sql) return;

    const shape = sql.replace(/'(?:''|[^'])*'|\$\d+|\?\d*|\b\d+(?:\.\d+)?\b|\/\*[\s\S]*?\*\/|--[^\r\n]*/gu, token =>
        token.startsWith("/*") || token.startsWith("--") ? " " : "?",
    ).trim().replace(/\s+/gu, " ");
    const command = /^[a-z]+/iu.exec(shape)?.[0].toUpperCase();
    const verb = command && statementVerbs.has(command) ? command : "UNKNOWN";
    const relation = /\b(?:from|into|update|join)\s+(?:(?:"\w+"|`\w+`|\w+)\.)?["`]?([a-z_]\w*)/iu.exec(shape)?.[1];
    // Emit only schema identifiers; SQL can contain user-controlled aliases
    // and inline literals, so the complete SQL shape is never logged.
    const model = relation && current.models?.find(model => (model.dbName ?? model.name) === relation);
    const table = model ? (model.dbName ?? model.name) : null;
    const callSite = readWebLatencySqlOperationSite() ?? captureCallSite() ?? null;
    fingerprintKey ??= randomBytes(32);
    const fingerprint = createHmac("sha256", fingerprintKey).update(shape).digest("hex").slice(0, 24);
    const key = JSON.stringify([fingerprint, callSite]);
    const entry = current.fingerprints.get(key);
    if (entry) entry.count++;
    else current.fingerprints.set(key, { verb, table, fingerprint, callSite, count: 1 });
}

export function recordSqlTransaction(): void {
    const current = readWebLatencySqlTelemetry();
    if (current) current.txCount++;
}

export function readSqlTelemetrySummary(): SqlTelemetrySummary | undefined {
    const current = readWebLatencySqlTelemetry();
    if (!current) return undefined;
    const { ormCount, sqlCount, txCount } = current;
    const n1 = [...current.shapes].filter(([, entry]) => entry.count >= N1_THRESHOLD)
        .map(([shape, { count, callSite }]) => ({ shape, count, ...(callSite ? { callSite } : {}) }))
        .sort((left, right) => right.count - left.count || left.shape.localeCompare(right.shape));
    return { ormCount, sqlCount, txCount, n1,
        ...(current.fingerprints ? { sqlFingerprints: [...current.fingerprints.values()] } : {}),
    };
}

export function formatSqlTelemetryHeader({ ormCount, sqlCount, txCount }: SqlTelemetrySummary): string {
    return `orm=${ormCount};sql=${sqlCount};tx=${txCount}`;
}

export function formatSqlTelemetryN1Header({ n1 }: SqlTelemetrySummary): string {
    return JSON.stringify(n1.map(({ shape, count }) => ({ shape, count })));
}

/** Capture an isolated scope for tests without booting Fastify. */
export async function captureSqlTelemetry<T>(run: () => T | PromiseLike<T>) {
    return withSqlTelemetryScope(async () => ({ result: await run(), summary: readSqlTelemetrySummary() }));
}
