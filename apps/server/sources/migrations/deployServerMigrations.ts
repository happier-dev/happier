import {
    hasSessionSystemRecordContractMigration,
    runSessionSystemRecordMigrationDeployment,
} from "@/app/session/systemRecords/sessionSystemRecordMigrationDeployment";
import { assertSampleMasterSecretHasAccounts, usesPublishedSampleMasterSecret } from "@/modules/serverMasterSecretSetup";
import type { DbProvider } from "@/config/databaseProvider";
import { log } from "@/utils/logging/log";

import type { CreatePrismaMigrationLedgerClient } from "./readPrismaMigrationLedger";
import type { BackfilledMigrationStage } from "./backfilledMigrationDeployment";
import { recoverPostgresMergedMigration } from "./recoverPostgresMergedMigration";

/** All server migration entry points apply the same application data backfills. */
export async function deployServerMigrations<T>(input: BackfilledMigrationStage & Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    env: NodeJS.ProcessEnv;
    createClient?: CreatePrismaMigrationLedgerClient;
    deploy: (stage: BackfilledMigrationStage) => Promise<T>;
}>): Promise<{ results: T[]; usesSampleMasterSecret: boolean }> {
    const usesSampleMasterSecret = usesPublishedSampleMasterSecret(input.env);
    if (usesSampleMasterSecret) {
        const { createDbMaintenanceClient } = await import("@/storage/prismaClientConstruction");
        const client = await createDbMaintenanceClient(input.provider, input.databaseUrl);
        let failed = false;
        try {
            await assertSampleMasterSecretHasAccounts(client);
        } catch (error) {
            failed = true;
            throw error;
        } finally {
            try {
                await client.$disconnect();
            } catch (error) {
                if (!failed) throw error;
                log({ module: 'server-keyring', level: 'warn' }, 'Could not close the master-secret setup check connection.');
            }
        }
    }

    const deployAll = async (): Promise<T[]> => {
        const results: T[] = [];
        await runSessionSystemRecordMigrationDeployment({
            ...input,
            isContractApplied: () => hasSessionSystemRecordContractMigration(input),
            runFinalContractBackfill: async () => {
                const { runSessionSystemRecordFinalContractBackfill } =
                    await import("@/app/session/systemRecords/sessionSystemRecordBackfillExecution");
                await runSessionSystemRecordFinalContractBackfill(input);
            },
            deploy: async stage => { results.push(await input.deploy(stage)); },
        });
        return results;
    };
    // Reads the complete folder: a stopped step can be missing from the stage that Prisma refused.
    const recover = async (): Promise<boolean> => {
        const { provider, databaseUrl, migrationsDir, env } = input;
        if ((provider !== "postgres" && provider !== "pglite") || !databaseUrl) return false;
        try {
            return await recoverPostgresMergedMigration({ provider, databaseUrl, migrationRoot: migrationsDir, env });
        } catch {
            log({ module: 'server-migrations', level: 'warn' }, 'PostgreSQL migration recovery could not complete.');
            return false;
        }
    };
    let results: T[];
    try {
        results = await deployAll();
    } catch (error) {
        if (!await recover()) throw error;
        try {
            // From the start: a step that turns out to be committed must not get the backfill that precedes it.
            results = await deployAll();
        } catch (retryError) {
            // The retry left an open record again. Close it, or the released server can't start either.
            await recover();
            throw retryError;
        }
    }
    return { results, usesSampleMasterSecret };
}
