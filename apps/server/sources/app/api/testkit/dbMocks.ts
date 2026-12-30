import { vi, type Mock } from "vitest";

export async function createPrismaRuntimeMock() {
    const { Prisma } = await import("@prisma/client");
    return { getActivePrismaRuntime: () => Prisma };
}

type MockFn = Mock;
type DbMockLeaf = readonly string[];
type DbMockValue = DbMockLeaf | DbMockShape;
type ModuleMockFactory<TModule extends object> = TModule | (() => TModule);
export interface DbMockShape {
    readonly [key: string]: DbMockValue;
}

function isDbMockRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
}

/** Evaluates the Prisma where subset used by stateful transaction fixtures. */
export function matchesDbMockWhere(actual: unknown, expected: unknown): boolean {
    if (!isDbMockRecord(expected)) return actual instanceof Date && expected instanceof Date
        ? actual.getTime() === expected.getTime() : actual === expected;
    for (const [key, value] of Object.entries(expected)) {
        if (key === "AND" || key === "OR") {
            const clauses = Array.isArray(value) ? value : [value];
            if (key === "AND" ? !clauses.every(clause => matchesDbMockWhere(actual, clause)) : !clauses.some(clause => matchesDbMockWhere(actual, clause))) return false;
        } else if (key === "equals" || key === "is") {
            if (!matchesDbMockWhere(actual, value)) return false;
        } else if (key === "NOT") {
            const clauses = Array.isArray(value) ? value : [value];
            if (clauses.some(clause => matchesDbMockWhere(actual, clause))) return false;
        } else if (key === "not") {
            if (matchesDbMockWhere(actual, value)) return false;
        } else if (key === "in" || key === "notIn") {
            if (!Array.isArray(value)) throw new Error("Invalid database set predicate");
            if (key === "in" ? !value.includes(actual) : value.includes(actual)) return false;
        } else if (key === "some" || key === "none") {
            if (!Array.isArray(actual)) return false;
            const hasMatch = actual.some(item => matchesDbMockWhere(item, value));
            if (key === "some" ? !hasMatch : hasMatch) return false;
        } else if (key === "lt" || key === "lte" || key === "gt" || key === "gte") {
            const left = actual instanceof Date ? actual.getTime() : actual;
            const right = value instanceof Date ? value.getTime() : value;
            if ((typeof left !== "number" && typeof left !== "bigint") || (typeof right !== "number" && typeof right !== "bigint")) return false;
            if (key === "lt" ? !(left < right) : key === "lte" ? !(left <= right) : key === "gt" ? !(left > right) : !(left >= right)) return false;
        } else if (!isDbMockRecord(actual) || !matchesDbMockWhere(actual[key], value)) return false;
    }
    return true;
}

/**
 * Field references (`db.<model>.fields.<column>`) are how Prisma expresses a column-to-column
 * comparison in a `where`, so a mocked delegate has to carry them the way a real one does.
 */
export interface DbMockFieldRef {
    readonly modelName: string;
    readonly name: string;
}

export type DbMockFromShape<TShape> =
    TShape extends DbMockLeaf
        ? { [K in TShape[number] & string]: MockFn } & { fields: Record<string, DbMockFieldRef> }
        : TShape extends Record<string, unknown>
            ? { [K in keyof TShape]: DbMockFromShape<TShape[K]> }
            : never;

type TransactionalDb<TDb extends object, TTx extends object> = TDb & {
    $transaction: {
        <T>(fn: (tx: TTx) => Promise<T>): Promise<T>;
        <T extends readonly unknown[]>(operations: T): Promise<{ [K in keyof T]: Awaited<T[K]> }>;
    };
};

function isDbMockLeaf(value: DbMockValue): value is DbMockLeaf {
    return Array.isArray(value);
}

function resolveModuleMock<TModule extends object>(module: ModuleMockFactory<TModule>): TModule {
    return typeof module === "function" ? (module as () => TModule)() : module;
}

function createDbMockFieldRefs(modelName: string): Record<string, DbMockFieldRef> {
    // Any column may be referenced, and the shape only declares delegate methods, so resolve field
    // refs on demand instead of enumerating columns the mock does not know about.
    return new Proxy({} as Record<string, DbMockFieldRef>, {
        get(_target, property) {
            return typeof property === "string"
                ? { modelName, name: property }
                : undefined;
        },
    });
}

export function createDbMocks<const TShape extends DbMockShape>(shape: TShape): {
    db: DbMockFromShape<TShape>;
    reset: () => void;
} {
    const fns: MockFn[] = [];

    const build = (current: DbMockValue, modelName: string): Record<string, unknown> => {
        if (isDbMockLeaf(current)) {
            const delegate = { fields: createDbMockFieldRefs(modelName) } as Record<string, unknown>;
            for (const method of current) {
                const fn = vi.fn();
                fns.push(fn);
                delegate[method] = fn;
            }
            return delegate;
        }

        const nested = {} as Record<string, unknown>;
        for (const [key, value] of Object.entries(current)) {
            nested[key] = build(value, key);
        }
        return nested;
    };

    return {
        db: build(shape, "") as DbMockFromShape<TShape>,
        reset() {
            for (const fn of fns) {
                fn.mockReset();
            }
        },
    };
}

export function installDbModuleMock<TModule extends object>(module: ModuleMockFactory<TModule>): void {
    vi.doMock("@/storage/db", () => resolveModuleMock(module));
}

export function installPrismaModuleMock<TModule extends object>(module: ModuleMockFactory<TModule>): void {
    vi.doMock("@/storage/prisma", () => resolveModuleMock(module));
}

/** Mirrors the transaction-local PostgreSQL control statements owned by `inTx`. */
export const inTxPostgresControlStatementMock = {
    async $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number> {
        if (query.join('?').trim() === 'SET TRANSACTION READ ONLY' && values.length === 0) return 0;
        throw new Error('Unexpected fixture SQL');
    },
    async $queryRaw(query: TemplateStringsArray, ...values: unknown[]) {
        if (query.join('?').trim() === 'SHOW statement_timeout' && values.length === 0) return [{ statement_timeout: '0' }];
        throw new Error('Unexpected fixture SQL');
    },
    async $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> {
        if (/^SET LOCAL statement_timeout = [1-9]\d*$/.test(query) && values.length === 0) return 0;
        if (/^SET LOCAL application_name = '[a-z0-9-]+:[1-9]\d*(?::(?:[a-zA-Z0-9._-]*:)?[a-zA-Z0-9-]+)?'$/.test(query) && values.length === 0) return 0;
        throw new Error('Unexpected fixture SQL');
    },
};

export function createDbTransactionMock<TTx extends object>(createTxState: () => TTx): {
    transaction: Mock;
    readSnapshot: <T>(read: (reader: TTx) => Promise<T>) => Promise<T>;
    wrapDb: <TDb extends object>(db: TDb) => TransactionalDb<TDb, TTx>;
} {
    const transaction = vi.fn(async <T>(fnOrOperations: ((tx: TTx) => Promise<T>) | readonly unknown[]): Promise<T> => {
        if (typeof fnOrOperations === "function") {
            return await fnOrOperations(createTxState());
        }

        return await Promise.all(fnOrOperations) as T;
    });

    return {
        transaction,
        // Substitute the persistent connection only; the real reader callback
        // still owns configuration, policy, and query interpretation.
        readSnapshot: async <T>(read: (reader: TTx) => Promise<T>): Promise<T> =>
            await read(createTxState()),
        wrapDb<TDb extends object>(db: TDb): TransactionalDb<TDb, TTx> {
            return {
                ...db,
                $transaction: async <T>(fnOrOperations: ((tx: TTx) => Promise<T>) | readonly unknown[]): Promise<T> =>
                    await transaction(fnOrOperations) as T,
            };
        },
    };
}

type FixtureDelegate = Record<string, unknown>;
type AccountSeqUpdate = (args: {
    where: { id: string };
    data: { seq: { increment: number } };
    select: { seq: true };
}) => Promise<{ seq: number }>;
type AccountChangeUpsert = (args: {
    where: { accountId_kind_entityId: { accountId: unknown; kind: unknown; entityId: unknown } };
    create: Record<string, unknown>;
    update: Record<string, unknown>;
}) => Promise<unknown>;

const EMPTY_TABLE: Readonly<Record<string, () => Promise<unknown>>> = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    groupBy: async () => [],
    count: async () => 0,
    updateMany: async () => ({ count: 0 }),
    deleteMany: async () => ({ count: 0 }),
};

/**
 * Run a transaction fixture on the supported provider whose reads and writes are the ordinary
 * Prisma delegates plus row locks. PostgreSQL and SQLite statements are proven on real databases;
 * imitating their SQL here would only copy them.
 */
export function posePortableDbProvider(): void {
    vi.stubEnv("HAPPIER_DB_PROVIDER", "mysql");
}

/**
 * Complete a hand-made transaction for {@link posePortableDbProvider}: a table or read the fixture
 * does not name is empty, row locks hold every requested row, and set-based Account cursor writes
 * reach the fixture's own `account.update` and `accountChange.upsert`. An unnamed create, update
 * or upsert still throws.
 */
export function createPortableTransactionFixture<TTables extends object>(tables: TTables): TTables {
    const named = tables as Record<string, unknown>;
    const accountSeqs = new Map<string, number>();
    const delegates = new Map<string, unknown>();
    const fallback = (table: string, method: string): unknown => {
        const own = named[table] as FixtureDelegate | undefined;
        if (table === "accountChange" && method === "createMany" && typeof own?.upsert === "function") {
            return async ({ data }: { data: Array<Record<string, unknown>> }) => {
                for (const row of data) {
                    await (own.upsert as AccountChangeUpsert)({
                        where: { accountId_kind_entityId: { accountId: row.accountId, kind: row.kind, entityId: row.entityId } },
                        create: row, update: row,
                    });
                }
                return { count: data.length };
            };
        }
        return EMPTY_TABLE[method] ?? (async () => {
            throw new Error(`The transaction fixture has no ${table}.${method}`);
        });
    };
    const completeDelegate = (table: string, own: object): unknown => new Proxy(own, {
        get(target, method, receiver) {
            const value = Reflect.get(target, method, receiver) as unknown;
            if (table === "account" && method === "findMany") {
                return async (args?: { where?: { id?: { in?: string[] } }; select?: Record<string, unknown> }) => {
                    const ids = args?.where?.id?.in;
                    if (ids && Object.keys(args?.select ?? {}).sort().join() === "id,seq" && ids.every(id => accountSeqs.has(id))) {
                        return ids.map(id => ({ id, seq: accountSeqs.get(id)! }));
                    }
                    return typeof value === "function" ? await value.call(target, args) : [];
                };
            }
            return value !== undefined || typeof method !== "string" || method === "then" ? value : fallback(table, method);
        },
    });
    const portable: Record<string, unknown> = {
        $queryRaw: async () => [],
        $queryRawUnsafe: async (query: string, ...ids: unknown[]) => {
            if (!/ FOR UPDATE$/.test(query.trim())) throw new Error(`Unexpected fixture SQL: ${query}`);
            return ids.map(id => ({ id }));
        },
        $executeRaw: async () => 0,
        $executeRawUnsafe: async (query: string, ...values: unknown[]) => {
            const update = (named.account as { update?: AccountSeqUpdate } | undefined)?.update;
            if (!query.startsWith("UPDATE `Account` SET `seq`") || !update) throw new Error(`Unexpected fixture SQL: ${query}`);
            // CASE pairs (Account id, count), the timestamp, then the Account ids.
            const pairs = values.slice(0, values.findIndex(value => value instanceof Date));
            for (let index = 0; index < pairs.length; index += 2) {
                const id = String(pairs[index]);
                const { seq } = await update({
                    where: { id }, data: { seq: { increment: Number(pairs[index + 1]) } }, select: { seq: true },
                });
                accountSeqs.set(id, seq);
            }
            return pairs.length / 2;
        },
    };
    return new Proxy(tables, {
        get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver) as unknown;
            if (typeof property !== "string" || property === "then") return value;
            if (property.startsWith("$")) return property in target ? value : portable[property];
            if (value !== undefined && (typeof value !== "object" || value === null)) return value;
            const known = delegates.get(property);
            if (known) return known;
            const delegate = completeDelegate(property, (value as object | undefined) ?? {});
            delegates.set(property, delegate);
            return delegate;
        },
    });
}
