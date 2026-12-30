import type { DbProvider } from "@/config/databaseProvider";

export type CreatePrismaMigrationLedgerClient = (
    provider: DbProvider,
    databaseUrl?: string,
) => Promise<Readonly<{
    $connect(): Promise<void>;
    $disconnect(): Promise<void>;
    $queryRawUnsafe(query: string, ...values: unknown[]): PromiseLike<readonly Readonly<Record<string, unknown>>[]>;
}>>;

function isMissingMigrationTable(error: unknown): boolean {
    const message = String((error as { message?: unknown })?.message ?? error ?? "").toLowerCase();
    return message.includes("no such table")
        || message.includes("does not exist")
        || message.includes("doesn't exist")
        || message.includes("unknown table");
}

export function assertPrismaMigrationName(name: string): void {
    if (!/^\d{14}_[a-z0-9_]+$/.test(name)) throw new Error("Invalid Prisma migration name");
}

type LedgerConnection = Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    createClient?: CreatePrismaMigrationLedgerClient;
}>;

async function readMigrationLedger<T>(
    params: LedgerConnection,
    read: (client: Awaited<ReturnType<CreatePrismaMigrationLedgerClient>>) => Promise<T>,
): Promise<T | undefined> {
    const createClient = params.createClient ?? (await import("@/storage/prismaClientConstruction")).createDbMaintenanceClient;
    const client = await createClient(params.provider, params.databaseUrl);
    let failed = false;
    try {
        await client.$connect();
        return await read(client);
    } catch (error) {
        if (isMissingMigrationTable(error)) return undefined;
        failed = true;
        throw error;
    } finally {
        try {
            await client.$disconnect();
        } catch (error) {
            if (!failed) throw error;
        }
    }
}

export async function readActivePrismaMigrationLedger(params: LedgerConnection): Promise<readonly Readonly<{
    name: string;
    finished: boolean;
}>[]> {
    return await readMigrationLedger(params, async client => {
        const rows = await client.$queryRawUnsafe(
            "SELECT migration_name, finished_at FROM _prisma_migrations WHERE rolled_back_at IS NULL",
        );
        return rows.map(({ migration_name, finished_at }) => {
            if (typeof migration_name !== "string") throw new Error("Missing migration name in Prisma ledger");
            return { name: migration_name, finished: finished_at != null };
        });
    }) ?? [];
}

export async function readFinishedPrismaMigrationNames(params: LedgerConnection & Readonly<{
    migrationNames: readonly string[];
    populatedOnly?: true;
}>): Promise<ReadonlySet<string> | null> {
    if (params.migrationNames.length === 0) return params.populatedOnly ? null : new Set();
    params.migrationNames.forEach(assertPrismaMigrationName);
    const finished = await readMigrationLedger(params, async client => {
        if (params.populatedOnly) {
            const accountTable = params.provider === "mysql" ? "`Account`" : '"Account"';
            try {
                const accounts = await client.$queryRawUnsafe(`SELECT 1 AS present FROM ${accountTable} LIMIT 1`);
                if (!accounts.length) return null;
            } catch (error) {
                if (isMissingMigrationTable(error)) return null;
                throw error;
            }
        }
        const rows = await client.$queryRawUnsafe(
            "SELECT migration_name FROM _prisma_migrations "
            + `WHERE migration_name IN (${params.migrationNames.map((name) => `'${name}'`).join(", ")}) `
            + "AND finished_at IS NOT NULL AND rolled_back_at IS NULL",
        );
        return new Set(rows.flatMap(({ migration_name }) => typeof migration_name === "string" ? [migration_name] : []));
    });
    return finished === undefined ? new Set() : finished;
}

export async function hasFinishedPrismaMigration(params: Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    migrationName: string;
    createClient?: CreatePrismaMigrationLedgerClient;
}>): Promise<boolean> {
    const { migrationName, ...connection } = params;
    const finished = await readFinishedPrismaMigrationNames({ ...connection, migrationNames: [migrationName] });
    return finished?.has(migrationName) ?? false;
}
