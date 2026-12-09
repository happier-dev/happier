import { createHmac, randomBytes } from "node:crypto";

import { readWebLatencySqlOperationSite, readWebLatencySqlTelemetry, runWithWebLatencySqlOperationSite, runWithWebLatencySqlTelemetry } from "@/utils/webLatencyTrace";

const N1_THRESHOLD = 3;

type ModelField = Readonly<{ name: string; kind: string; type: string }>;

type Model = Readonly<{
    name: string;
    dbName?: string | null;
    fields: readonly ModelField[];
}>;

type IndexedModel = Readonly<{
    model: Model;
    fieldsByName: ReadonlyMap<string, ModelField>;
}>;

type IndexedModels = Readonly<{
    byName: ReadonlyMap<string, IndexedModel>;
    byDbName: ReadonlyMap<string, Model>;
}>;

const indexedModelsCache = new WeakMap<readonly Model[], IndexedModels>();

function getIndexedModels(models: readonly Model[]): IndexedModels {
    let indexed = indexedModelsCache.get(models);
    if (indexed !== undefined) return indexed;
    const byName = new Map<string, IndexedModel>();
    const byDbName = new Map<string, Model>();
    for (let i = 0; i < models.length; i += 1) {
        const model = models[i]!;
        const fieldsByName = new Map<string, ModelField>();
        const fields = model.fields;
        for (let f = 0; f < fields.length; f += 1) {
            const field = fields[f]!;
            fieldsByName.set(field.name, field);
        }
        byName.set(model.name, { model, fieldsByName });
        const dbKey = model.dbName ?? model.name;
        if (!byDbName.has(dbKey)) byDbName.set(dbKey, model);
    }
    indexed = { byName, byDbName };
    indexedModelsCache.set(models, indexed);
    return indexed;
}

const CALL_SITE_FRAME_RE = /[/\\]server[/\\]sources[/\\]([\w./\\-]+:\d+:\d+)\)?$/u;
const INTERNAL_SQL_TELEMETRY_SITE_RE = /^(?:utils[/\\]sqlTelemetry|storage[/\\](?:prisma|prismaDriverAdapters|sqliteDriverAdapter|inTx))\.ts:/u;
const SQL_SHAPE_LITERAL_RE = /'(?:''|[^'])*'|\$\d+|\?\d*|\b\d+(?:\.\d+)?\b|\/\*[\s\S]*?\*\/|--[^\r\n]*/gu;
const WHITESPACE_RE = /\s+/gu;
const SQL_VERB_RE = /^[a-z]+/iu;
const SQL_RELATION_RE = /\b(?:from|into|update|join)\s+(?:(?:"\w+"|`\w+`|\w+)\.)?["`]?([a-z_]\w*)/iu;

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
    args: unknown, indexedModel: IndexedModel, indexedModels: IndexedModels, prefix: string, paths: Set<string>,
): void {
    if (Array.isArray(args)) {
        for (let i = 0; i < args.length; i += 1) {
            collectPaths(args[i], indexedModel, indexedModels, prefix, paths);
        }
        return;
    }
    if (args === null || typeof args !== "object") return;

    const record = args as Record<string, unknown>;
    for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        const field = prefix ? indexedModel.fieldsByName.get(key) : undefined;
        if (!field && !argumentContainers.has(key)) continue;
        const path = prefix ? `${prefix}.${key}` : key;
        paths.add(path);
        if (field?.type === "Json") continue;
        const value: unknown = record[key];
        if (!field || field.kind === "object") {
            const nestedModel = field ? indexedModels.byName.get(field.type) : indexedModel;
            if (nestedModel) collectPaths(value, nestedModel, indexedModels, path, paths);
        } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
            const operatorRecord = value as Record<string, unknown>;
            for (const operator in operatorRecord) {
                if (Object.hasOwn(operatorRecord, operator) && scalarOperators.has(operator)) {
                    paths.add(`${path}.${operator}`);
                }
            }
        }
    }
}

function queryShape(indexedModel: IndexedModel, operation: string, args: unknown, indexedModels: IndexedModels): string {
    const paths = new Set<string>();
    collectPaths(args, indexedModel, indexedModels, "", paths);
    const sortedPaths = [...paths].sort();
    const groups = new Map<string, string[]>();
    for (let i = 0; i < sortedPaths.length; i += 1) {
        const path = sortedPaths[i]!;
        const dot = path.indexOf(".");
        const group = dot < 0 ? path : path.slice(0, dot);
        let children = groups.get(group);
        if (children === undefined) {
            children = [];
            groups.set(group, children);
        }
        if (dot >= 0) children.push(path.slice(dot + 1));
    }
    let out = `${indexedModel.model.name}.${operation}`;
    for (const [group, children] of groups) {
        out += children.length ? `:${group}[${children.join(",")}]` : `:${group}`;
    }
    return out;
}

function captureCallSite(): string | undefined {
    // Capture only a source-relative frame. Never emit the raw stack or absolute paths.
    const stack = new Error().stack;
    if (!stack) return undefined;
    for (const frame of stack.split("\n")) {
        const site = CALL_SITE_FRAME_RE.exec(frame)?.[1];
        if (site && !INTERNAL_SQL_TELEMETRY_SITE_RE.test(site)) return site.replaceAll("\\", "/");
    }
    return undefined;
}

export function recordSqlOrmOperation(
    modelName: string | undefined, operation: string, args: unknown, models: readonly Model[],
): void {
    const current = readWebLatencySqlTelemetry();
    if (!current) return;
    current.ormCount++;
    if (!modelName) return;
    // Raw operations contribute to the total without grouping unrelated SQL strings.
    const indexedModels = getIndexedModels(models);
    const indexedModel = indexedModels.byName.get(modelName);
    if (!indexedModel) return;
    const shape = queryShape(indexedModel, operation, args, indexedModels);
    let entry = current.shapes.get(shape);
    if (entry === undefined) {
        entry = { count: 1 };
        current.shapes.set(shape, entry);
    } else if (++entry.count === N1_THRESHOLD) {
        entry.callSite = captureCallSite();
    }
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

    const shape = sql.replace(SQL_SHAPE_LITERAL_RE, token =>
        token.startsWith("/*") || token.startsWith("--") ? " " : "?",
    ).trim().replace(WHITESPACE_RE, " ");
    const command = SQL_VERB_RE.exec(shape)?.[0].toUpperCase();
    const verb = command && statementVerbs.has(command) ? command : "UNKNOWN";
    const relation = SQL_RELATION_RE.exec(shape)?.[1];
    // Emit only schema identifiers; SQL can contain user-controlled aliases
    // and inline literals, so the complete SQL shape is never logged.
    const model = relation && current.models ? getIndexedModels(current.models).byDbName.get(relation) : undefined;
    const table = model ? (model.dbName ?? model.name) : null;
    const callSite = readWebLatencySqlOperationSite() ?? captureCallSite() ?? null;
    fingerprintKey ??= randomBytes(32);
    const fingerprint = createHmac("sha256", fingerprintKey).update(shape).digest("hex").slice(0, 24);
    const key = `${fingerprint}\0${callSite ?? ""}`;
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
