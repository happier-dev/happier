import { hasFinishedPrismaMigration } from '@/migrations/readPrismaMigrationLedger';
import { runBackfilledMigrationDeployment, type BackfilledMigrationStage, type BackfilledMigrationDeployResult } from '@/migrations/backfilledMigrationDeployment';
import type { DbProvider } from '@/storage/db';

export const PLUGIN_COLLECTION_USAGE_EXPAND_MIGRATION = '20261030193000_plugin_collection_usage_totals';
export const PLUGIN_COLLECTION_USAGE_BACKFILLED_MIGRATION = '20261030193100_plugin_collection_usage_backfilled';

/** Reuses the existing migration ledger/staging owner; no recurring runtime reconciliation. */
export async function runPluginCollectionUsageMigrationDeployment<T>(input: Readonly<{
    provider: DbProvider; databaseUrl?: string; env?: NodeJS.ProcessEnv; migrationsDir: string; schemaPath?: string;
    deploy: (stage: BackfilledMigrationStage) => Promise<T>;
}>): Promise<BackfilledMigrationDeployResult<T>> {
    return runBackfilledMigrationDeployment({
        migrationsDir: input.migrationsDir,
        ...(input.schemaPath ? { schemaPath: input.schemaPath } : {}),
        migrationSequence: { expandMigration: PLUGIN_COLLECTION_USAGE_EXPAND_MIGRATION, contractMigration: PLUGIN_COLLECTION_USAGE_BACKFILLED_MIGRATION },
        isContractApplied: () => hasFinishedPrismaMigration({
            ...input, migrationName: PLUGIN_COLLECTION_USAGE_BACKFILLED_MIGRATION,
        }),
        deploy: input.deploy,
        runFinalContractBackfill: async () => {
            const { runPluginCollectionUsageBackfill } = await import('./usageTotalsBackfill');
            await runPluginCollectionUsageBackfill(input);
        },
    });
}
