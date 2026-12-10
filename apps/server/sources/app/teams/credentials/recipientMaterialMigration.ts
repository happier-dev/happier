import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { loadExistingHandyMasterSecret, loadExistingStorageSealingKeyring } from "@/flavors/light/env";
import { hasFinishedPrismaMigration } from "@/migrations/readPrismaMigrationLedger";
import {
    runBackfilledMigrationDeployment,
    type BackfilledMigrationStage,
} from "@/migrations/backfilledMigrationDeployment";
import { initEncrypt } from "@/modules/encrypt";
import { readLegacyServerMasterSecret, readLegacyServerSealingSecret } from "@/modules/serverKeyring";
import { createDbMaintenanceClient, type DbProvider } from "@/storage/db";

import {
    encodeTeamCredentialRecipientMaterial,
    readLegacyPlainTeamCredentialRecipientMaterial,
} from "./recipientMaterialStorage";

const UTF8_DECODER = new TextDecoder();

export const TEAM_CREDENTIAL_RECIPIENT_MATERIAL_SEALED_MIGRATION = "20261206210500_seal_team_credential_recipient_material";

type MigrationTarget = Readonly<{ provider: DbProvider; databaseUrl?: string; env: NodeJS.ProcessEnv }>;

async function initializeMigrationEncryption({ provider, env }: MigrationTarget): Promise<void> {
    const keyEnv = { ...env };
    if (provider === "sqlite" || provider === "pglite") {
        await Promise.all([
            readLegacyServerMasterSecret(keyEnv) ? undefined : loadExistingHandyMasterSecret(keyEnv),
            loadExistingStorageSealingKeyring(keyEnv),
        ]);
    }
    const masterSecret = readLegacyServerSealingSecret(keyEnv);
    if (!masterSecret?.trim()) {
        throw new Error("Sealing Direct Team recipient material requires the Home's existing HANDY_MASTER_SECRET");
    }
    await initEncrypt(masterSecret, undefined, keyEnv);
}

async function sealLegacyTeamCredentialRecipientMaterial(target: MigrationTarget): Promise<void> {
    if (readEncryptionFeatureEnv(target.env).plainAccountCredentialsAtRest === "none") return;

    const client = await createDbMaintenanceClient(target.provider, target.databaseUrl);
    let failed = false;
    try {
        await client.$connect();
        let afterId: string | undefined;
        let encryptionReady = false;
        for (;;) {
            const row = await client.teamCredentialRecipientMaterial.findFirst({
                where: { recipientMode: "plain", ...(afterId ? { id: { gt: afterId } } : {}) },
                orderBy: { id: "asc" },
                select: { id: true, resourceId: true, recipientAccountId: true, sourceMemberKey: true, storedMaterial: true },
            });
            if (!row) return;
            afterId = row.id;

            // An interrupted deploy can leave already-sealed rows before the completion marker.
            let legacy;
            try {
                legacy = readLegacyPlainTeamCredentialRecipientMaterial(JSON.parse(UTF8_DECODER.decode(row.storedMaterial)));
            } catch {
                throw new Error("Invalid legacy plain Direct Team recipient material during sealing migration");
            }
            if (!legacy) continue;

            if (!encryptionReady) {
                await initializeMigrationEncryption(target);
                encryptionReady = true;
            }
            await client.teamCredentialRecipientMaterial.updateMany({
                where: { id: row.id, storedMaterial: { equals: row.storedMaterial } },
                data: { storedMaterial: encodeTeamCredentialRecipientMaterial(row, legacy, target.env) },
            });
        }
    } catch (error) {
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
        runFinalContractBackfill: () => sealLegacyTeamCredentialRecipientMaterial(input),
    });
}
