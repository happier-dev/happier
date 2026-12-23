import type { DbProvider } from "@/config/databaseProvider";

type PrismaMigrationLedgerRow = Readonly<{ migration_name?: unknown }>;

export type CreatePrismaMigrationLedgerClient = (
    provider: DbProvider,
    databaseUrl?: string,
) => Promise<Readonly<{
    $connect(): Promise<void>;
    $disconnect(): Promise<void>;
    $queryRawUnsafe(query: string): PromiseLike<readonly PrismaMigrationLedgerRow[]>;
}>>;

function isMissingMigrationLedger(error: unknown): boolean {
    const message = String((error as { message?: unknown })?.message ?? error ?? "").toLowerCase();
    return message.includes("no such table")
        || message.includes("does not exist")
        || message.includes("doesn't exist")
        || message.includes("unknown table");
}

export function assertPrismaMigrationName(name: string): void {
    if (!/^\d{14}_[a-z0-9_]+$/.test(name)) throw new Error("Invalid Prisma migration name");
}

export async function readFinishedPrismaMigrationNames(params: Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    migrationNames: readonly string[];
    createClient?: CreatePrismaMigrationLedgerClient;
}>): Promise<ReadonlySet<string>> {
    if (params.migrationNames.length === 0) return new Set();
    params.migrationNames.forEach(assertPrismaMigrationName);
    const createClient = params.createClient ?? (await import("@/storage/prismaClientConstruction")).createDbMaintenanceClient;
    const client = await createClient(params.provider, params.databaseUrl);
    let failed = false;
    try {
        await client.$connect();
        const rows = await client.$queryRawUnsafe(
            "SELECT migration_name FROM _prisma_migrations "
            + `WHERE migration_name IN (${params.migrationNames.map((name) => `'${name}'`).join(", ")}) `
            + "AND finished_at IS NOT NULL AND rolled_back_at IS NULL",
        );
        return new Set(rows.flatMap(({ migration_name }) => typeof migration_name === "string" ? [migration_name] : []));
    } catch (error) {
        if (isMissingMigrationLedger(error)) return new Set();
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

export async function hasFinishedPrismaMigration(params: Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    migrationName: string;
    createClient?: CreatePrismaMigrationLedgerClient;
}>): Promise<boolean> {
    const { migrationName, ...connection } = params;
    const finished = await readFinishedPrismaMigrationNames({ ...connection, migrationNames: [migrationName] });
    return finished.has(migrationName);
}
