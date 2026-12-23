import {
    runBackfilledMigrationDeployment,
    type BackfilledMigrationStage,
} from "@/migrations/backfilledMigrationDeployment";
import { hasFinishedPrismaMigration } from "@/migrations/readPrismaMigrationLedger";
import type { DbProvider } from "@/storage/db";

export const TEAM_CREDENTIAL_RECIPIENT_MATERIAL_SEALED_MIGRATION = "20261206210500_seal_team_credential_recipient_material";

type MigrationTarget = Readonly<{ provider: DbProvider; databaseUrl?: string; env: NodeJS.ProcessEnv }>;

export function runTeamCredentialRecipientMaterialMigrationDeployment<T>(input: MigrationTarget & Readonly<{
    migrationsDir: string;
    schemaPath?: string;
    deploy: (stage: BackfilledMigrationStage) => Promise<T>;
}>) {
    return runBackfilledMigrationDeployment({
        migrationsDir: input.migrationsDir,
        schemaPath: input.schemaPath,
        migrationSequence: {
            contractMigration: TEAM_CREDENTIAL_RECIPIENT_MATERIAL_SEALED_MIGRATION,
        },
        isContractApplied: () => hasFinishedPrismaMigration({
            ...input,
            migrationName: TEAM_CREDENTIAL_RECIPIENT_MATERIAL_SEALED_MIGRATION,
        }),
        deploy: input.deploy,
        runFinalContractBackfill: async () => {
            const { sealLegacyTeamCredentialRecipientMaterial } = await import("./recipientMaterialMigration");
            await sealLegacyTeamCredentialRecipientMaterial(input);
        },
    });
}
