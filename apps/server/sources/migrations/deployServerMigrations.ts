import { runPluginCollectionUsageMigrationDeployment } from "@/app/plugins/data/collections/usageTotalsBackfill";
import {
    hasSessionSystemRecordContractMigration,
    runSessionSystemRecordFinalContractBackfill,
} from "@/app/session/systemRecords/sessionSystemRecordBackfillExecution";
import { runSessionSystemRecordMigrationDeployment } from "@/app/session/systemRecords/sessionSystemRecordMigrationDeployment";
import { runTeamCredentialRecipientMaterialMigrationDeployment } from "@/app/teams/credentials/recipientMaterialMigration";
import type { DbProvider } from "@/storage/db";

import type { BackfilledMigrationStage } from "./backfilledMigrationDeployment";

/** All server migration entry points apply the same application data backfills. */
export async function deployServerMigrations<T>(input: BackfilledMigrationStage & Readonly<{
    provider: DbProvider;
    databaseUrl?: string;
    env: NodeJS.ProcessEnv;
    deploy: (stage: BackfilledMigrationStage) => Promise<T>;
}>): Promise<T[]> {
    const results: T[] = [];
    await runTeamCredentialRecipientMaterialMigrationDeployment({
        ...input,
        deploy: teamStage => runSessionSystemRecordMigrationDeployment({
            ...teamStage,
            isContractApplied: () => hasSessionSystemRecordContractMigration(input),
            runFinalContractBackfill: async () => { await runSessionSystemRecordFinalContractBackfill(input); },
            deploy: sessionStage => runPluginCollectionUsageMigrationDeployment({
                ...input,
                ...sessionStage,
                deploy: async stage => { results.push(await input.deploy(stage)); },
            }),
        }),
    });
    return results;
}
