import { runPluginCollectionUsageMigrationDeployment } from "@/app/plugins/data/collections/usageTotalsMigrationDeployment";
import {
    hasSessionSystemRecordContractMigration,
    runSessionSystemRecordMigrationDeployment,
} from "@/app/session/systemRecords/sessionSystemRecordMigrationDeployment";
import { runTeamCredentialRecipientMaterialMigrationDeployment } from "@/app/teams/credentials/recipientMaterialMigrationDeployment";
import { assertSampleMasterSecretHasAccounts, usesPublishedSampleMasterSecret } from "@/modules/serverMasterSecretSetup";
import type { DbProvider } from "@/config/databaseProvider";
import { log } from "@/utils/logging/log";

import type { BackfilledMigrationStage } from "./backfilledMigrationDeployment";

/** All server migration entry points apply the same application data backfills. */
export async function deployServerMigrations<T>(input: BackfilledMigrationStage & Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    env: NodeJS.ProcessEnv;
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

    const results: T[] = [];
    await runTeamCredentialRecipientMaterialMigrationDeployment({
        ...input,
        deploy: teamStage => runSessionSystemRecordMigrationDeployment({
            ...teamStage,
            isContractApplied: () => hasSessionSystemRecordContractMigration(input),
            runFinalContractBackfill: async () => {
                const { runSessionSystemRecordFinalContractBackfill } =
                    await import("@/app/session/systemRecords/sessionSystemRecordBackfillExecution");
                await runSessionSystemRecordFinalContractBackfill(input);
            },
            deploy: sessionStage => runPluginCollectionUsageMigrationDeployment({
                ...input,
                ...sessionStage,
                deploy: async stage => { results.push(await input.deploy(stage)); },
            }),
        }),
    });
    return { results, usesSampleMasterSecret };
}
