import { hasFinishedPrismaMigration, type CreatePrismaMigrationLedgerClient } from '@/migrations/readPrismaMigrationLedger';
import type { DbProvider } from '@/storage/db';
import {
    runBackfilledMigrationDeployment,
    type BackfilledMigrationStage,
    type BackfilledMigrationDeployResult,
} from '@/migrations/backfilledMigrationDeployment';

export type {
    BackfilledMigrationStage as SessionSystemRecordMigrationStage,
    BackfilledMigrationDeployResult as SessionSystemRecordMigrationDeployResult,
} from '@/migrations/backfilledMigrationDeployment';

export const SESSION_SYSTEM_RECORD_EXPAND_MIGRATION = '20261220000100_v03_consolidated';
export const SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION = '20261220000200_v03_consolidated_contract';

export async function runSessionSystemRecordMigrationDeployment<T>(params: Readonly<{
    migrationsDir: string;
    schemaPath?: string;
    deploy: (stage: BackfilledMigrationStage) => Promise<T>;
    isContractApplied?: () => Promise<boolean>;
    runFinalContractBackfill: () => Promise<void>;
}>): Promise<BackfilledMigrationDeployResult<T>> {
    return runBackfilledMigrationDeployment({ ...params, migrationSequence: {
        expandMigration: SESSION_SYSTEM_RECORD_EXPAND_MIGRATION,
        contractMigration: SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION,
    } });
}

export function hasSessionSystemRecordContractMigration(params: Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    createClient?: CreatePrismaMigrationLedgerClient;
}>): Promise<boolean> {
    return hasFinishedPrismaMigration({ ...params, migrationName: SESSION_SYSTEM_RECORD_CONTRACT_MIGRATION });
}
