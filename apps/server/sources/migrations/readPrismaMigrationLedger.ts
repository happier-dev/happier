import type { DbProvider } from "@/config/databaseProvider";

function isMissingMigrationLedger(error: unknown): boolean {
    const message = String((error as { message?: unknown })?.message ?? error ?? "").toLowerCase();
    return message.includes("no such table")
        || message.includes("does not exist")
        || message.includes("doesn't exist")
        || message.includes("unknown table");
}

export async function hasFinishedPrismaMigration(params: Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    migrationName: string;
}>): Promise<boolean> {
    const provider = params.provider;
    if (!/^\d{14}_[a-z0-9_]+$/.test(params.migrationName)) throw new Error("Invalid Prisma migration name");
    const { createDbMaintenanceClient } = await import("@/storage/prismaClientConstruction");
    const client = await createDbMaintenanceClient(provider, params.databaseUrl);
    let failed = false;
    try {
        await client.$connect();
        const rows = await client.$queryRawUnsafe<Array<{ migration_name?: unknown }>>(
            "SELECT migration_name FROM _prisma_migrations "
            + `WHERE migration_name = '${params.migrationName}' `
            + "AND finished_at IS NOT NULL AND rolled_back_at IS NULL",
        );
        return rows.some((row) => row.migration_name === params.migrationName);
    } catch (error) {
        if (isMissingMigrationLedger(error)) return false;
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
