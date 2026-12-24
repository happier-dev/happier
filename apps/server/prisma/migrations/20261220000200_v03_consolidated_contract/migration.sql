-- happier:postgres-rollback-witness AccountPluginIntent
-- ==== schema: prisma migrate diff (20260809170000_add_plugin_data_and_message_admission .. 20260809170000_add_plugin_data_and_message_admission)
-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "operationProtocolCapabilities" JSONB,
ADD COLUMN     "operationProtocolCapabilitiesRevision" INTEGER,
ADD COLUMN     "pluginMaterializationRevision" BIGINT;

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "inputAdmissionReceipt" JSONB,
ADD COLUMN     "requestEqualityEvidenceV1" JSONB;

-- AlterTable
ALTER TABLE "SessionPendingMessage" ADD COLUMN     "inputAdmissionReceipt" JSONB,
ADD COLUMN     "requestEqualityEvidenceV1" JSONB;

-- CreateTable
CREATE TABLE "AccountPluginIntent" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" VARCHAR(256) NOT NULL,
    "desiredVersion" VARCHAR(256),
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "offlineUiHosting" TEXT NOT NULL DEFAULT 'disabled',
    "writableCollections" JSONB NOT NULL,
    "releaseLessDeclaration" JSONB,
    "revision" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountPluginIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountPluginRelease" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" VARCHAR(256) NOT NULL,
    "version" VARCHAR(256) NOT NULL,
    "archiveDigestSha256" VARCHAR(71) NOT NULL,
    "normalizedManifest" JSONB NOT NULL,
    "collectionContracts" JSONB NOT NULL,
    "uiSlots" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountPluginRelease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountPluginUiArtifact" (
    "id" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "contributionId" VARCHAR(256) NOT NULL,
    "tier" VARCHAR(32) NOT NULL,
    "platform" VARCHAR(16) NOT NULL,
    "artifactId" TEXT NOT NULL,
    "artifactDigest" VARCHAR(71) NOT NULL,
    "compatibility" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountPluginUiArtifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginCollectionContract" (
    "id" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "contractDigest" VARCHAR(43) NOT NULL,
    "normalizedSchema" JSONB NOT NULL,
    "indexes" JSONB NOT NULL,
    "relations" JSONB NOT NULL,
    "privacyProjection" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginCollectionContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginCollectionIndexEntry" (
    "id" TEXT NOT NULL,
    "indexStateId" TEXT NOT NULL,
    "encodedSortKey" BYTEA NOT NULL,
    "rowId" TEXT NOT NULL,
    "rowRevision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginCollectionIndexEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginCollectionIndexState" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "indexId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "contractDigest" VARCHAR(43) NOT NULL,
    "buildState" TEXT NOT NULL,
    "indexedThroughRevision" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginCollectionIndexState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginCollectionProjection" (
    "id" TEXT NOT NULL,
    "rowDbId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "typedEncodedValue" TEXT NOT NULL,
    "rowRevision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginCollectionProjection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginCollectionRelation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sourceRowDbId" TEXT NOT NULL,
    "sourcePluginId" TEXT NOT NULL,
    "sourceCollectionId" TEXT NOT NULL,
    "sourceRowId" TEXT NOT NULL,
    "relationId" TEXT NOT NULL,
    "targetKind" TEXT NOT NULL,
    "targetPluginId" TEXT,
    "targetCollectionId" TEXT,
    "targetRowId" TEXT,
    "sourceRevision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PluginCollectionRelation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginCollectionRow" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "contractId" TEXT NOT NULL,
    "contractDigest" VARCHAR(43) NOT NULL,
    "contentEnvelope" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PluginCollectionRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginMachineMaterialization" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "serverIdentityId" VARCHAR(64) NOT NULL,
    "machineId" TEXT NOT NULL,
    "materializationId" VARCHAR(256) NOT NULL,
    "pluginId" VARCHAR(256) NOT NULL,
    "version" VARCHAR(256) NOT NULL,
    "sourceClass" VARCHAR(32) NOT NULL,
    "portableRelease" BOOLEAN NOT NULL,
    "archiveDigestSha256" VARCHAR(71),
    "uiArtifacts" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "trustState" VARCHAR(32) NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginMachineMaterialization_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountPluginIntent_accountId_pluginId_key" ON "AccountPluginIntent"("accountId" ASC, "pluginId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountPluginRelease_accountId_pluginId_version_key" ON "AccountPluginRelease"("accountId" ASC, "pluginId" ASC, "version" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountPluginUiArtifact_artifactId_key" ON "AccountPluginUiArtifact"("artifactId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountPluginUiArtifact_release_slot_key" ON "AccountPluginUiArtifact"("releaseId" ASC, "contributionId" ASC, "tier" ASC, "platform" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginCollectionContract_identity_digest_key" ON "PluginCollectionContract"("pluginId" ASC, "collectionId" ASC, "contractDigest" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionContract_identity_idx" ON "PluginCollectionContract"("pluginId" ASC, "collectionId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionIndexEntry_row_idx" ON "PluginCollectionIndexEntry"("indexStateId" ASC, "rowId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginCollectionIndexEntry_sort_key" ON "PluginCollectionIndexEntry"("indexStateId" ASC, "encodedSortKey" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionIndexState_build_idx" ON "PluginCollectionIndexState"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "buildState" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginCollectionIndexState_identity_key" ON "PluginCollectionIndexState"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "indexId" ASC, "contractDigest" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionProjection_field_idx" ON "PluginCollectionProjection"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "fieldId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginCollectionProjection_row_field_key" ON "PluginCollectionProjection"("rowDbId" ASC, "fieldId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionProjection_row_idx" ON "PluginCollectionProjection"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "rowId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionRelation_source_idx" ON "PluginCollectionRelation"("accountId" ASC, "sourcePluginId" ASC, "sourceCollectionId" ASC, "sourceRowId" ASC, "deletedAt" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionRelation_target_idx" ON "PluginCollectionRelation"("accountId" ASC, "targetKind" ASC, "targetPluginId" ASC, "targetCollectionId" ASC, "targetRowId" ASC, "deletedAt" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionRow_account_contract_idx" ON "PluginCollectionRow"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "contractDigest" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginCollectionRow_account_identity_key" ON "PluginCollectionRow"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "rowId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionRow_account_live_idx" ON "PluginCollectionRow"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "deletedAt" ASC);

-- CreateIndex
CREATE INDEX "PluginMachineMaterialization_accountId_pluginId_idx" ON "PluginMachineMaterialization"("accountId" ASC, "pluginId" ASC);

-- CreateIndex
CREATE INDEX "PluginMachineMaterialization_account_server_machine_idx" ON "PluginMachineMaterialization"("accountId" ASC, "serverIdentityId" ASC, "machineId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginMachineMaterialization_machineId_materializationId_key" ON "PluginMachineMaterialization"("machineId" ASC, "materializationId" ASC);

-- AddForeignKey
ALTER TABLE "AccountPluginIntent" ADD CONSTRAINT "AccountPluginIntent_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountPluginRelease" ADD CONSTRAINT "AccountPluginRelease_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountPluginUiArtifact" ADD CONSTRAINT "AccountPluginUiArtifact_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountPluginUiArtifact" ADD CONSTRAINT "AccountPluginUiArtifact_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "AccountPluginRelease"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionIndexEntry" ADD CONSTRAINT "PluginCollectionIndexEntry_indexStateId_fkey" FOREIGN KEY ("indexStateId") REFERENCES "PluginCollectionIndexState"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionIndexState" ADD CONSTRAINT "PluginCollectionIndexState_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionIndexState" ADD CONSTRAINT "PluginCollectionIndexState_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "PluginCollectionContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionProjection" ADD CONSTRAINT "PluginCollectionProjection_rowDbId_fkey" FOREIGN KEY ("rowDbId") REFERENCES "PluginCollectionRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionRelation" ADD CONSTRAINT "PluginCollectionRelation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionRelation" ADD CONSTRAINT "PluginCollectionRelation_sourceRowDbId_fkey" FOREIGN KEY ("sourceRowDbId") REFERENCES "PluginCollectionRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionRow" ADD CONSTRAINT "PluginCollectionRow_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionRow" ADD CONSTRAINT "PluginCollectionRow_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "PluginCollectionContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginMachineMaterialization" ADD CONSTRAINT "PluginMachineMaterialization_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginMachineMaterialization" ADD CONSTRAINT "PluginMachineMaterialization_accountId_machineId_fkey" FOREIGN KEY ("accountId", "machineId") REFERENCES "Machine"("accountId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260809170000_add_plugin_data_and_message_admission .. 20260809170000_add_plugin_data_and_message_admission)
ALTER TABLE "PluginCollectionContract" ADD CONSTRAINT "PluginCollectionContract_contract_digest_check" CHECK (((char_length(("contractDigest")::text) = 43) AND (("contractDigest")::text ~ '^[A-Za-z0-9_-]{43}$'::text)));
ALTER TABLE "PluginCollectionIndexState" ADD CONSTRAINT "PluginCollectionIndexState_contract_digest_check" CHECK (((char_length(("contractDigest")::text) = 43) AND (("contractDigest")::text ~ '^[A-Za-z0-9_-]{43}$'::text)));
ALTER TABLE "PluginCollectionRow" ADD CONSTRAINT "PluginCollectionRow_contract_digest_check" CHECK (((char_length(("contractDigest")::text) = 43) AND (("contractDigest")::text ~ '^[A-Za-z0-9_-]{43}$'::text)));
ALTER TABLE "AccountPluginIntent" ALTER COLUMN "desiredVersion" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginIntent" ALTER COLUMN "offlineUiHosting" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginIntent" ALTER COLUMN "pluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginRelease" ALTER COLUMN "archiveDigestSha256" TYPE character varying(71) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginRelease" ALTER COLUMN "pluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginRelease" ALTER COLUMN "version" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginUiArtifact" ALTER COLUMN "artifactDigest" TYPE character varying(71) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginUiArtifact" ALTER COLUMN "contributionId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginUiArtifact" ALTER COLUMN "platform" TYPE character varying(16) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountPluginUiArtifact" ALTER COLUMN "tier" TYPE character varying(32) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionContract" ALTER COLUMN "collectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionContract" ALTER COLUMN "contractDigest" TYPE character varying(43) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionContract" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionIndexEntry" ALTER COLUMN "rowId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionIndexState" ALTER COLUMN "collectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionIndexState" ALTER COLUMN "contractDigest" TYPE character varying(43) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionIndexState" ALTER COLUMN "indexId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionIndexState" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionProjection" ALTER COLUMN "collectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionProjection" ALTER COLUMN "fieldId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionProjection" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionProjection" ALTER COLUMN "rowId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "relationId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "sourceCollectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "sourcePluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "sourceRowId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "targetCollectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "targetKind" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "targetPluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRelation" ALTER COLUMN "targetRowId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRow" ALTER COLUMN "collectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRow" ALTER COLUMN "contractDigest" TYPE character varying(43) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRow" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionRow" ALTER COLUMN "rowId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginMachineMaterialization" ALTER COLUMN "archiveDigestSha256" TYPE character varying(71) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginMachineMaterialization" ALTER COLUMN "materializationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginMachineMaterialization" ALTER COLUMN "pluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginMachineMaterialization" ALTER COLUMN "serverIdentityId" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginMachineMaterialization" ALTER COLUMN "sourceClass" TYPE character varying(32) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginMachineMaterialization" ALTER COLUMN "trustState" TYPE character varying(32) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginMachineMaterialization" ALTER COLUMN "version" TYPE character varying(256) COLLATE "pg_catalog"."C";
-- ==== kept: 20260810120000_contract_session_system_record_addresses/migration.sql (verbatim)
-- This CONTRACT migration follows the explicit final backfill/audit. It deliberately
-- refuses expanded-only rows instead of guessing an address from predecessor fields.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "SessionSystemRecord"
        WHERE "ownerKind" IS NULL
            OR "ownerKind" NOT IN ('host', 'plugin')
            OR ("ownerKind" = 'host' AND "pluginId" IS NOT NULL)
            OR ("ownerKind" = 'plugin' AND ("pluginId" IS NULL OR octet_length("pluginId") = 0))
            OR "namespaceAddressKey" IS NULL
            OR octet_length("namespaceAddressKey") <> 32
            OR "recordAddressKey" IS NULL
            OR octet_length("recordAddressKey") <> 32
            OR "version" < 1
            OR "version" > 2147483647
    ) THEN
        RAISE EXCEPTION
            'SessionSystemRecord address CONTRACT cannot finalize: run the canonical backfill/audit with predecessor writers excluded';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "SessionSystemRecord"
        GROUP BY "accountId", "sessionId", "recordAddressKey"
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'SessionSystemRecord address CONTRACT cannot finalize: duplicate derived record address';
    END IF;
END $$;

ALTER TABLE "SessionSystemRecord"
    DROP CONSTRAINT "SessionSystemRecord_ownerKind_check",
    ALTER COLUMN "ownerKind" SET NOT NULL,
    ALTER COLUMN "namespaceAddressKey" SET NOT NULL,
    ALTER COLUMN "recordAddressKey" SET NOT NULL,
    ADD COLUMN "permissionTurnId" VARCHAR(191),
    ADD COLUMN "permissionRequestId" VARCHAR(256),
    ADD CONSTRAINT "SessionSystemRecord_owner_plugin_check"
        CHECK (
            ("ownerKind" = 'host' AND "pluginId" IS NULL)
            OR
            ("ownerKind" = 'plugin' AND "pluginId" IS NOT NULL AND octet_length("pluginId") > 0)
        ),
    ADD CONSTRAINT "SessionSystemRecord_namespaceAddressKey_length_check"
        CHECK (octet_length("namespaceAddressKey") = 32),
    ADD CONSTRAINT "SessionSystemRecord_recordAddressKey_length_check"
        CHECK (octet_length("recordAddressKey") = 32),
    ADD CONSTRAINT "SessionSystemRecord_permission_mediation_identity_check"
        CHECK (
            (
                "namespace" = 'permission'
                AND "kind" IN ('remote_settlement.v1', 'remote_grant.v1')
                AND (
                    ("permissionTurnId" IS NULL AND "permissionRequestId" IS NULL)
                    OR
                    ("permissionTurnId" IS NOT NULL AND "permissionRequestId" IS NOT NULL)
                )
            )
            OR
            (
                NOT ("namespace" = 'permission' AND "kind" IN ('remote_settlement.v1', 'remote_grant.v1'))
                AND "permissionTurnId" IS NULL
                AND "permissionRequestId" IS NULL
            )
        );

CREATE INDEX "SessionSystemRecord_sessionId_idx"
ON "SessionSystemRecord"("sessionId");

DROP INDEX "SessionSystemRecord_accountId_sessionId_namespace_localId_key";
DROP INDEX "SessionSystemRecord_account_kind_updated_idx";
DROP INDEX "SessionSystemRecord_sessionId_namespace_kind_updatedAt_id_idx";

CREATE UNIQUE INDEX "SessionSystemRecord_account_session_record_key"
ON "SessionSystemRecord"("accountId", "sessionId", "recordAddressKey");
CREATE INDEX "SessionSystemRecord_account_namespace_kind_updated_idx"
ON "SessionSystemRecord"(
    "accountId",
    "sessionId",
    "namespaceAddressKey",
    "kind",
    "updatedAt" DESC,
    "id" DESC
);
-- ==== schema: prisma migrate diff (20260810130000_add_plugin_webhook_ingress_v1 .. 20260812210000_add_account_encryption_transition_collection_staging)
-- AlterTable
ALTER TABLE "AccountPluginRelease" ADD COLUMN     "packageAssetArchive" JSONB,
ADD COLUMN     "packageAssetArtifactId" TEXT;

-- CreateTable
CREATE TABLE "AccountEncryptionTransition" (
    "id" VARCHAR(36) NOT NULL,
    "accountId" TEXT NOT NULL,
    "fromEncryptionMode" VARCHAR(16) NOT NULL,
    "toEncryptionMode" VARCHAR(16) NOT NULL,
    "sourceAccountVersion" INTEGER NOT NULL,
    "sourceSettingsVersion" INTEGER NOT NULL,
    "sourceSigningKeyFingerprint" VARCHAR(49),
    "sourceContentKeyFingerprint" VARCHAR(49),
    "targetSigningKeyFingerprint" VARCHAR(49),
    "targetContentKeyFingerprint" VARCHAR(49),
    "targetAccountPublicKey" VARCHAR(64),
    "targetContentPublicKey" BYTEA,
    "targetContentPublicKeySig" BYTEA,
    "status" VARCHAR(16) NOT NULL,
    "activeAccountId" TEXT,
    "preparedAt" TIMESTAMP(3) NOT NULL,
    "authorizedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "activatedAccountVersion" INTEGER,
    "activatedAccountUpdatedAt" TIMESTAMP(3),
    "activatedAccountCursor" INTEGER,
    "cancelledAt" TIMESTAMP(3),
    "expiredAt" TIMESTAMP(3),
    "censusParticipantCount" INTEGER NOT NULL DEFAULT 0,
    "censusSourceBytes" BIGINT NOT NULL DEFAULT 0,
    "censusTargetBytes" BIGINT NOT NULL DEFAULT 0,
    "stagedParticipantCount" INTEGER NOT NULL DEFAULT 0,
    "stagedSourceBytes" BIGINT NOT NULL DEFAULT 0,
    "stagedTargetBytes" BIGINT NOT NULL DEFAULT 0,
    "reservedCapacityBytes" BIGINT NOT NULL DEFAULT 0,
    "measuredParticipantLimit" INTEGER,
    "measuredEncodedByteLimit" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountEncryptionTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountEncryptionTransitionCollectionStage" (
    "id" TEXT NOT NULL,
    "transitionId" VARCHAR(36) NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "sourceEnvelope" JSONB NOT NULL,
    "targetEnvelope" JSONB,
    "schemaVersion" INTEGER NOT NULL,
    "contractDigest" VARCHAR(43) NOT NULL,
    "sourceEncodedBytes" BIGINT NOT NULL,
    "targetEncodedBytes" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountEncryptionTransitionCollectionStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginWebhookCredential" (
    "id" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "credentialVersionId" VARCHAR(64) NOT NULL,
    "verifierKind" VARCHAR(64) NOT NULL,
    "encryptedSecret" BYTEA NOT NULL,
    "state" VARCHAR(64) NOT NULL,
    "acceptUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginWebhookCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginWebhookDelivery" (
    "id" TEXT NOT NULL,
    "endpointId" VARCHAR(28) NOT NULL,
    "accountId" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "deliveryIdentityDigest" CHAR(64) NOT NULL,
    "verifierKind" VARCHAR(64) NOT NULL,
    "targetMachineId" VARCHAR(256) NOT NULL,
    "targetMachineInstallationId" VARCHAR(256) NOT NULL,
    "targetMaterializationId" VARCHAR(256) NOT NULL,
    "targetPluginId" VARCHAR(256) NOT NULL,
    "targetPluginVersion" VARCHAR(256) NOT NULL,
    "endpointRevision" INTEGER NOT NULL,
    "endpointWebhookContributionId" VARCHAR(256) NOT NULL,
    "endpointHandlerActionId" VARCHAR(256) NOT NULL,
    "endpointSourceInstanceId" VARCHAR(256) NOT NULL,
    "payloadKind" VARCHAR(16) NOT NULL,
    "payload" JSONB,
    "payloadBytes" BIGINT NOT NULL DEFAULT 0,
    "wireVersion" INTEGER NOT NULL,
    "payloadVersion" INTEGER NOT NULL,
    "state" VARCHAR(32) NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "replayCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,
    "offlineSinceAt" TIMESTAMP(3),
    "leaseId" VARCHAR(256),
    "claimedByMachineId" VARCHAR(256),
    "claimedByMachineInstallationId" VARCHAR(256),
    "firstClaimAt" TIMESTAMP(3),
    "executionStartedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" VARCHAR(128),
    "automationAdmissionUnresolved" JSONB,
    "terminalDisposition" VARCHAR(128),
    "succeededAt" TIMESTAMP(3),
    "deadLetteredAt" TIMESTAMP(3),
    "discardedAt" TIMESTAMP(3),
    "discardedByUserId" TEXT,
    "discardReasonCode" VARCHAR(128),
    "payloadPurgeAt" TIMESTAMP(3),
    "metadataDeleteAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginWebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginWebhookEndpoint" (
    "id" VARCHAR(28) NOT NULL,
    "accountId" TEXT,
    "pluginId" VARCHAR(256),
    "webhookContributionId" VARCHAR(128),
    "handlerActionId" VARCHAR(128),
    "sourceInstanceId" VARCHAR(128),
    "ensureIdempotencyKey" VARCHAR(128),
    "ensureRequestFingerprint" CHAR(64),
    "setupKind" VARCHAR(64),
    "routeId" TEXT NOT NULL,
    "routingKind" VARCHAR(64) NOT NULL,
    "providerInstallationId" VARCHAR(20),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "revokedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "tombstoneExpiresAt" TIMESTAMP(3),
    "targetMachineId" VARCHAR(256),
    "targetMachineInstallationId" VARCHAR(256),
    "targetMaterializationId" VARCHAR(256),
    "targetPluginVersion" VARCHAR(256),
    "previousTargetMachineId" VARCHAR(256),
    "previousTargetMachineInstallationId" VARCHAR(256),
    "previousTargetMaterializationId" VARCHAR(256),
    "previousTargetPluginVersion" VARCHAR(256),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginWebhookEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginWebhookEndpointOperation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "endpointId" VARCHAR(28) NOT NULL,
    "operationKind" VARCHAR(16) NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "expectedRevision" INTEGER NOT NULL,
    "requestTargetMachineId" VARCHAR(256),
    "requestTargetMaterializationId" VARCHAR(256),
    "requestTargetPluginId" VARCHAR(256),
    "resultKind" VARCHAR(32) NOT NULL,
    "resultRevision" INTEGER NOT NULL,
    "resultPreviousTargetMachineId" VARCHAR(256),
    "resultPreviousTargetMaterializationId" VARCHAR(256),
    "resultPreviousTargetPluginId" VARCHAR(256),
    "resultTargetMachineId" VARCHAR(256),
    "resultTargetMaterializationId" VARCHAR(256),
    "resultTargetPluginId" VARCHAR(256),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginWebhookEndpointOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginWebhookRoute" (
    "id" TEXT NOT NULL,
    "opaqueRouteId" VARCHAR(128) NOT NULL,
    "verifierKind" VARCHAR(64) NOT NULL,
    "routingKind" VARCHAR(64) NOT NULL,
    "operatorPluginId" VARCHAR(256),
    "operatorWebhookContributionId" VARCHAR(128),
    "accountEndpointId" VARCHAR(28),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "revokedAt" TIMESTAMP(3),
    "policyVersion" INTEGER NOT NULL DEFAULT 1,
    "currentCredentialId" TEXT,
    "previousCredentialId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginWebhookRoute_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountEncryptionTransition_account_status_expiry_idx" ON "AccountEncryptionTransition"("accountId" ASC, "status" ASC, "expiresAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountEncryptionTransition_activeAccountId_key" ON "AccountEncryptionTransition"("activeAccountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountEncryptionTransitionCollectionStage_identity_key" ON "AccountEncryptionTransitionCollectionStage"("transitionId" ASC, "pluginId" ASC, "collectionId" ASC, "rowId" ASC);

-- CreateIndex
CREATE INDEX "AccountEncryptionTransitionCollectionStage_transition_page_idx" ON "AccountEncryptionTransitionCollectionStage"("transitionId" ASC, "pluginId" ASC, "collectionId" ASC, "rowId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookCredential_credentialVersionId_key" ON "PluginWebhookCredential"("credentialVersionId" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookDelivery_accountId_state_idx" ON "PluginWebhookDelivery"("accountId" ASC, "state" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookDelivery_accountId_state_payloadBytes_idx" ON "PluginWebhookDelivery"("accountId" ASC, "state" ASC, "payloadBytes" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookDelivery_deliveryIdentityDigest_key" ON "PluginWebhookDelivery"("deliveryIdentityDigest" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookDelivery_endpointId_state_idx" ON "PluginWebhookDelivery"("endpointId" ASC, "state" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookDelivery_endpointId_state_payloadBytes_idx" ON "PluginWebhookDelivery"("endpointId" ASC, "state" ASC, "payloadBytes" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookDelivery_metadataDeleteAt_idx" ON "PluginWebhookDelivery"("metadataDeleteAt" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookDelivery_payloadPurgeAt_idx" ON "PluginWebhookDelivery"("payloadPurgeAt" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookDelivery_state_leaseExpiresAt_idx" ON "PluginWebhookDelivery"("state" ASC, "leaseExpiresAt" ASC);

-- CreateIndex
CREATE INDEX "plugin_webhook_delivery_target_claim_idx" ON "PluginWebhookDelivery"("targetMachineId" ASC, "targetMachineInstallationId" ASC, "targetMaterializationId" ASC, "state" ASC, "nextAttemptAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookEndpoint_accountId_ensureIdempotencyKey_key" ON "PluginWebhookEndpoint"("accountId" ASC, "ensureIdempotencyKey" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookEndpoint_routeId_providerInstallationId_key" ON "PluginWebhookEndpoint"("routeId" ASC, "providerInstallationId" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookEndpoint_tombstoneExpiresAt_idx" ON "PluginWebhookEndpoint"("tombstoneExpiresAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "plugin_webhook_endpoint_account_contribution_source_key" ON "PluginWebhookEndpoint"("accountId" ASC, "pluginId" ASC, "webhookContributionId" ASC, "sourceInstanceId" ASC);

-- CreateIndex
CREATE INDEX "PluginWebhookEndpointOperation_accountId_idx" ON "PluginWebhookEndpointOperation"("accountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookEndpointOperation_endpointId_idempotencyKey_key" ON "PluginWebhookEndpointOperation"("endpointId" ASC, "idempotencyKey" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookRoute_accountEndpointId_key" ON "PluginWebhookRoute"("accountEndpointId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookRoute_currentCredentialId_key" ON "PluginWebhookRoute"("currentCredentialId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookRoute_opaqueRouteId_key" ON "PluginWebhookRoute"("opaqueRouteId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginWebhookRoute_previousCredentialId_key" ON "PluginWebhookRoute"("previousCredentialId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "plugin_webhook_route_operator_contribution_key" ON "PluginWebhookRoute"("operatorPluginId" ASC, "operatorWebhookContributionId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountPluginRelease_packageAssetArtifactId_key" ON "AccountPluginRelease"("packageAssetArtifactId" ASC);

-- AddForeignKey
ALTER TABLE "AccountEncryptionTransition" ADD CONSTRAINT "AccountEncryptionTransition_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ADD CONSTRAINT "AccountEncryptionTransitionCollectionStage_transitionId_fkey" FOREIGN KEY ("transitionId") REFERENCES "AccountEncryptionTransition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountPluginRelease" ADD CONSTRAINT "AccountPluginRelease_packageAssetArtifactId_fkey" FOREIGN KEY ("packageAssetArtifactId") REFERENCES "Artifact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookCredential" ADD CONSTRAINT "PluginWebhookCredential_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "PluginWebhookRoute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "PluginWebhookEndpoint"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "PluginWebhookRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "PluginWebhookRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "PluginWebhookEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_accountEndpointId_fkey" FOREIGN KEY ("accountEndpointId") REFERENCES "PluginWebhookEndpoint"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_currentCredentialId_fkey" FOREIGN KEY ("currentCredentialId") REFERENCES "PluginWebhookCredential"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_previousCredentialId_fkey" FOREIGN KEY ("previousCredentialId") REFERENCES "PluginWebhookCredential"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260810130000_add_plugin_webhook_ingress_v1 .. 20260812210000_add_account_encryption_transition_collection_staging)
ALTER TABLE "AccountEncryptionTransition" ADD CONSTRAINT "AccountEncryptionTransition_activation_result_check" CHECK (((((status)::text = 'activated'::text) AND ("activatedAt" IS NOT NULL) AND ("activatedAccountVersion" IS NOT NULL) AND ("activatedAccountUpdatedAt" IS NOT NULL) AND ("activatedAccountCursor" IS NOT NULL) AND ("activatedAccountVersion" >= 0) AND ("activatedAccountCursor" >= 0)) OR (((status)::text <> 'activated'::text) AND ("activatedAccountVersion" IS NULL) AND ("activatedAccountUpdatedAt" IS NULL) AND ("activatedAccountCursor" IS NULL))));
ALTER TABLE "AccountEncryptionTransition" ADD CONSTRAINT "AccountEncryptionTransition_active_account_check" CHECK (((((status)::text = ANY ((ARRAY['preparing'::character varying, 'authorized'::character varying])::text[])) AND ("activeAccountId" = "accountId")) OR (((status)::text = ANY ((ARRAY['activated'::character varying, 'cancelled'::character varying, 'expired'::character varying])::text[])) AND ("activeAccountId" IS NULL))));
ALTER TABLE "AccountEncryptionTransition" ADD CONSTRAINT "AccountEncryptionTransition_capacity_check" CHECK ((("censusParticipantCount" >= 0) AND ("censusSourceBytes" >= 0) AND ("censusTargetBytes" >= 0) AND ("stagedParticipantCount" >= 0) AND ("stagedSourceBytes" >= 0) AND ("stagedTargetBytes" >= 0) AND ("reservedCapacityBytes" >= 0) AND (("measuredParticipantLimit" IS NULL) OR ("measuredParticipantLimit" >= 0)) AND (("measuredEncodedByteLimit" IS NULL) OR ("measuredEncodedByteLimit" >= 0))));
ALTER TABLE "AccountEncryptionTransition" ADD CONSTRAINT "AccountEncryptionTransition_currentness_check" CHECK ((("sourceAccountVersion" >= 0) AND ("sourceSettingsVersion" >= 0)));
ALTER TABLE "AccountEncryptionTransition" ADD CONSTRAINT "AccountEncryptionTransition_mode_check" CHECK (((("fromEncryptionMode")::text = ANY ((ARRAY['plain'::character varying, 'e2ee'::character varying])::text[])) AND (("toEncryptionMode")::text = ANY ((ARRAY['plain'::character varying, 'e2ee'::character varying])::text[]))));
ALTER TABLE "AccountEncryptionTransition" ADD CONSTRAINT "AccountEncryptionTransition_status_check" CHECK (((status)::text = ANY ((ARRAY['preparing'::character varying, 'authorized'::character varying, 'activated'::character varying, 'cancelled'::character varying, 'expired'::character varying])::text[])));
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ADD CONSTRAINT "AccountEncryptionTransitionCollectionStage_byte_check" CHECK ((("sourceEncodedBytes" >= 0) AND ((("targetEnvelope" IS NULL) AND ("targetEncodedBytes" IS NULL)) OR (("targetEnvelope" IS NOT NULL) AND ("targetEncodedBytes" >= 0)))));
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ADD CONSTRAINT "AccountEncryptionTransitionCollectionStage_contract_digest_chec" CHECK (((char_length(("contractDigest")::text) = 43) AND (("contractDigest")::text ~ '^[A-Za-z0-9_-]{43}$'::text)));
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ADD CONSTRAINT "AccountEncryptionTransitionCollectionStage_currentness_check" CHECK ((("sourceRevision" >= 1) AND ("schemaVersion" >= 1)));
ALTER TABLE "PluginWebhookCredential" ADD CONSTRAINT "PluginWebhookCredential_state_check" CHECK (((state)::text = ANY ((ARRAY['current'::character varying, 'previous'::character varying])::text[])));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_attempt_count_check" CHECK ((("attemptCount" >= 0) AND ("attemptCount" <= 12)));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_payload_bytes_check" CHECK (("payloadBytes" >= 0));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_payload_kind_check" CHECK ((("payloadKind")::text = ANY ((ARRAY['plain'::character varying, 'encrypted'::character varying])::text[])));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_payload_state_check" CHECK (((((state)::text = ANY ((ARRAY['queued'::character varying, 'claimed'::character varying])::text[])) AND (payload IS NOT NULL) AND ("payloadBytes" > 0)) OR (((state)::text = ANY ((ARRAY['succeeded'::character varying, 'discarded'::character varying])::text[])) AND (payload IS NULL) AND ("payloadBytes" = 0)) OR (((state)::text = 'dead_letter'::text) AND (((payload IS NOT NULL) AND ("payloadBytes" > 0)) OR ((payload IS NULL) AND ("payloadBytes" = 0))))));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_replay_count_check" CHECK ((("replayCount" >= 0) AND ("replayCount" <= 10)));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_revision_check" CHECK ((revision >= 0));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_state_check" CHECK (((state)::text = ANY ((ARRAY['queued'::character varying, 'claimed'::character varying, 'succeeded'::character varying, 'dead_letter'::character varying, 'discarded'::character varying])::text[])));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check" CHECK ((("verifierKind")::text = 'github_hmac_sha256_v1'::text));
ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_detached_tombstone_check" CHECK ((("accountId" IS NOT NULL) OR ((("routingKind")::text = 'providerInstallation'::text) AND ("providerInstallationId" IS NOT NULL) AND ("pluginId" IS NULL) AND ("webhookContributionId" IS NULL) AND ("handlerActionId" IS NULL) AND ("sourceInstanceId" IS NULL) AND ("ensureIdempotencyKey" IS NULL) AND ("ensureRequestFingerprint" IS NULL) AND ("setupKind" IS NULL) AND (enabled = false) AND ("revokedAt" IS NULL) AND ("targetMachineId" IS NULL) AND ("targetMachineInstallationId" IS NULL) AND ("targetMaterializationId" IS NULL) AND ("targetPluginVersion" IS NULL) AND ("previousTargetMachineId" IS NULL) AND ("previousTargetMachineInstallationId" IS NULL) AND ("previousTargetMaterializationId" IS NULL) AND ("previousTargetPluginVersion" IS NULL) AND ("releasedAt" IS NOT NULL) AND ("tombstoneExpiresAt" IS NOT NULL))));
ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_provider_installation_check" CHECK ((((("routingKind")::text = 'accountEndpoint'::text) AND ("providerInstallationId" IS NULL)) OR ((("routingKind")::text = 'providerInstallation'::text) AND ("providerInstallationId" IS NOT NULL))));
ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_revision_check" CHECK ((revision >= 1));
ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_routing_kind_check" CHECK ((("routingKind")::text = ANY ((ARRAY['accountEndpoint'::character varying, 'providerInstallation'::character varying])::text[])));
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_operation_kind_check" CHECK ((("operationKind")::text = ANY ((ARRAY['revoke'::character varying, 'retarget'::character varying])::text[])));
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_result_correspondence_check" CHECK ((((("operationKind")::text = 'revoke'::text) AND ("requestTargetMachineId" IS NULL) AND ("requestTargetMaterializationId" IS NULL) AND ("requestTargetPluginId" IS NULL) AND (("resultKind")::text = ANY ((ARRAY['revoked'::character varying, 'alreadyRevoked'::character varying])::text[])) AND ("resultPreviousTargetMachineId" IS NULL) AND ("resultPreviousTargetMaterializationId" IS NULL) AND ("resultPreviousTargetPluginId" IS NULL) AND ("resultTargetMachineId" IS NULL) AND ("resultTargetMaterializationId" IS NULL) AND ("resultTargetPluginId" IS NULL)) OR ((("operationKind")::text = 'retarget'::text) AND ("requestTargetMachineId" IS NOT NULL) AND ("requestTargetMaterializationId" IS NOT NULL) AND ("requestTargetPluginId" IS NOT NULL) AND (("resultKind")::text = ANY ((ARRAY['retargeted'::character varying, 'alreadyRetargeted'::character varying])::text[])) AND ("resultPreviousTargetMachineId" IS NOT NULL) AND ("resultPreviousTargetMaterializationId" IS NOT NULL) AND ("resultPreviousTargetPluginId" IS NOT NULL) AND ("resultTargetMachineId" IS NOT NULL) AND ("resultTargetMaterializationId" IS NOT NULL) AND ("resultTargetPluginId" IS NOT NULL))));
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_result_kind_check" CHECK ((("resultKind")::text = ANY ((ARRAY['revoked'::character varying, 'alreadyRevoked'::character varying, 'retargeted'::character varying, 'alreadyRetargeted'::character varying])::text[])));
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_revision_check" CHECK ((("expectedRevision" >= 1) AND ("resultRevision" >= 1)));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_distinct_credential_check" CHECK ((("currentCredentialId" IS NULL) OR ("previousCredentialId" IS NULL) OR ("currentCredentialId" <> "previousCredentialId")));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_operator_route_check" CHECK ((((("routingKind")::text = 'accountEndpoint'::text) AND ("operatorPluginId" IS NULL) AND ("operatorWebhookContributionId" IS NULL)) OR ((("routingKind")::text = 'providerInstallation'::text) AND ("operatorPluginId" IS NOT NULL) AND ("operatorWebhookContributionId" IS NOT NULL))));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_policy_version_check" CHECK (("policyVersion" >= 0));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_routing_kind_check" CHECK ((("routingKind")::text = ANY ((ARRAY['accountEndpoint'::character varying, 'providerInstallation'::character varying])::text[])));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check" CHECK ((("verifierKind")::text = 'github_hmac_sha256_v1'::text));
ALTER TABLE "AccountEncryptionTransition" ALTER COLUMN "sourceContentKeyFingerprint" TYPE character varying(49) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransition" ALTER COLUMN "sourceSigningKeyFingerprint" TYPE character varying(49) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransition" ALTER COLUMN "targetAccountPublicKey" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransition" ALTER COLUMN "targetContentKeyFingerprint" TYPE character varying(49) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransition" ALTER COLUMN "targetSigningKeyFingerprint" TYPE character varying(49) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ALTER COLUMN "collectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ALTER COLUMN "contractDigest" TYPE character varying(43) COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ALTER COLUMN "rowId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookCredential" ALTER COLUMN "credentialVersionId" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookCredential" ALTER COLUMN "state" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookCredential" ALTER COLUMN "verifierKind" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "claimedByMachineId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "claimedByMachineInstallationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "deliveryIdentityDigest" TYPE character(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "discardReasonCode" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "endpointHandlerActionId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "endpointId" TYPE character varying(28) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "endpointSourceInstanceId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "endpointWebhookContributionId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "lastErrorCode" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "leaseId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "payloadKind" TYPE character varying(16) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "state" TYPE character varying(32) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "targetMachineId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "targetMachineInstallationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "targetMaterializationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "targetPluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "targetPluginVersion" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "terminalDisposition" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookDelivery" ALTER COLUMN "verifierKind" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "ensureIdempotencyKey" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "ensureRequestFingerprint" TYPE character(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "handlerActionId" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "id" TYPE character varying(28) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "pluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "previousTargetMachineId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "previousTargetMachineInstallationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "previousTargetMaterializationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "previousTargetPluginVersion" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "providerInstallationId" TYPE character varying(20) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "routingKind" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "setupKind" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "sourceInstanceId" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "targetMachineId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "targetMachineInstallationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "targetMaterializationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "targetPluginVersion" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "webhookContributionId" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "endpointId" TYPE character varying(28) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "idempotencyKey" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "operationKind" TYPE character varying(16) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "requestTargetMachineId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "requestTargetMaterializationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "requestTargetPluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "resultKind" TYPE character varying(32) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "resultPreviousTargetMachineId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "resultPreviousTargetMaterializationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "resultPreviousTargetPluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "resultTargetMachineId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "resultTargetMaterializationId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookEndpointOperation" ALTER COLUMN "resultTargetPluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookRoute" ALTER COLUMN "accountEndpointId" TYPE character varying(28) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookRoute" ALTER COLUMN "opaqueRouteId" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookRoute" ALTER COLUMN "operatorPluginId" TYPE character varying(256) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookRoute" ALTER COLUMN "operatorWebhookContributionId" TYPE character varying(128) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookRoute" ALTER COLUMN "routingKind" TYPE character varying(64) COLLATE "pg_catalog"."C";
ALTER TABLE "PluginWebhookRoute" ALTER COLUMN "verifierKind" TYPE character varying(64) COLLATE "pg_catalog"."C";
-- ==== kept: 20260815110000_add_account_encryption_transition_automation_staging/migration.sql (verbatim)
CREATE TABLE "AccountEncryptionTransitionAutomationStageState" (
    "transitionId" VARCHAR(36) NOT NULL,
    "sourceParticipantCount" INTEGER NOT NULL,
    "sourceRunCount" INTEGER NOT NULL,
    "sourceEncodedBytes" BIGINT NOT NULL,
    "stagedParticipantCount" INTEGER NOT NULL,
    "stagedRunCount" INTEGER NOT NULL,
    "stagedSourceBytes" BIGINT NOT NULL,
    "stagedTargetBytes" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountEncryptionTransitionAutomationStageState_pkey"
        PRIMARY KEY ("transitionId"),
    CONSTRAINT "AccountEncryptionTransitionAutomationStageState_transition_fkey"
        FOREIGN KEY ("transitionId") REFERENCES "AccountEncryptionTransition"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AccountEncryptionTransitionAutomationStageState_counts_check"
        CHECK (
            "sourceParticipantCount" >= 0
            AND "sourceRunCount" >= 0
            AND "sourceRunCount" <= "sourceParticipantCount"
            AND "sourceEncodedBytes" >= 0
            AND "stagedParticipantCount" >= 0
            AND "stagedRunCount" >= 0
            AND "stagedRunCount" <= "stagedParticipantCount"
            AND "stagedSourceBytes" >= 0
            AND "stagedTargetBytes" >= 0
        )
);

CREATE TABLE "AccountEncryptionTransitionAutomationStage" (
    "id" VARCHAR(36) NOT NULL,
    "transitionId" VARCHAR(36) NOT NULL,
    "participantKind" VARCHAR(16) NOT NULL,
    "participantId" TEXT COLLATE "C" NOT NULL,
    "automationId" TEXT COLLATE "C" NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "sourceContent" TEXT NOT NULL,
    "targetContent" TEXT,
    "sourceEncodedBytes" BIGINT NOT NULL,
    "targetEncodedBytes" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountEncryptionTransitionAutomationStage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AccountEncryptionTransitionAutomationStage_transitionId_fkey"
        FOREIGN KEY ("transitionId") REFERENCES "AccountEncryptionTransition"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AccountEncryptionTransitionAutomationStage_kind_check"
        CHECK ("participantKind" IN ('definition', 'run')),
    CONSTRAINT "AccountEncryptionTransitionAutomationStage_currentness_check"
        CHECK ("sourceRevision" >= 0),
    CONSTRAINT "AccountEncryptionTransitionAutomationStage_bytes_check"
        CHECK (
            "sourceEncodedBytes" >= 0
            AND (
                ("targetContent" IS NULL AND "targetEncodedBytes" IS NULL)
                OR ("targetContent" IS NOT NULL AND "targetEncodedBytes" >= 0)
            )
        )
);

CREATE UNIQUE INDEX "AccountEncryptionTransitionAutomationStage_identity_key"
ON "AccountEncryptionTransitionAutomationStage"("transitionId", "participantKind", "participantId");
CREATE INDEX "AccountEncryptionTransitionAutomationStage_transition_page_idx"
ON "AccountEncryptionTransitionAutomationStage"("transitionId", "participantKind", "participantId");
-- ==== schema: prisma migrate diff (20260815170000_add_plugin_collection_candidate_preparation_stages .. 20260816220000_add_pending_message_mutation_rejoin)
-- AlterTable
ALTER TABLE "SessionPendingMessage" ADD COLUMN     "predecessorLocalId" TEXT,
ADD COLUMN     "replacementMutationFingerprint" TEXT;

-- CreateTable
CREATE TABLE "PluginCollectionCandidatePreparationStage" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "candidateIdentity" VARCHAR(43) NOT NULL,
    "sourceRowDbId" TEXT NOT NULL,
    "sourceContractId" TEXT NOT NULL,
    "sourceSchemaVersion" INTEGER NOT NULL,
    "sourceContractDigest" VARCHAR(43) NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "targetContractId" TEXT NOT NULL,
    "targetSchemaVersion" INTEGER NOT NULL,
    "targetContractDigest" VARCHAR(43) NOT NULL,
    "candidateReleaseVersion" TEXT NOT NULL,
    "candidateArtifactDigest" TEXT NOT NULL,
    "targetContentEnvelope" JSONB NOT NULL,
    "targetProjection" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginCollectionCandidatePreparationStage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PluginCollectionCandidatePreparationStage_candidate_idx" ON "PluginCollectionCandidatePreparationStage"("accountId" ASC, "pluginId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginCollectionCandidatePreparationStage_identity_key" ON "PluginCollectionCandidatePreparationStage"("accountId" ASC, "candidateIdentity" ASC, "sourceRowDbId" ASC, "targetContractId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionCandidatePreparationStage_source_idx" ON "PluginCollectionCandidatePreparationStage"("accountId" ASC, "sourceRowDbId" ASC);

-- AddForeignKey
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_account_fk" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_source_contract_fk" FOREIGN KEY ("sourceContractId") REFERENCES "PluginCollectionContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_source_row_fk" FOREIGN KEY ("sourceRowDbId") REFERENCES "PluginCollectionRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_target_contract_fk" FOREIGN KEY ("targetContractId") REFERENCES "PluginCollectionContract"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260815170000_add_plugin_collection_candidate_preparation_stages .. 20260816220000_add_pending_message_mutation_rejoin)
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_candidate_identity_check" CHECK ((("candidateIdentity")::text ~ '^[A-Za-z0-9_-]{43}$'::text));
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_currentness_check" CHECK ((("sourceSchemaVersion" >= 1) AND ("targetSchemaVersion" >= 1) AND ("sourceRevision" >= 0)));
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_source_digest_check" CHECK ((("sourceContractDigest")::text ~ '^[A-Za-z0-9_-]{43}$'::text));
ALTER TABLE "PluginCollectionCandidatePreparationStage" ADD CONSTRAINT "PCCPS_target_digest_check" CHECK ((("targetContractDigest")::text ~ '^[A-Za-z0-9_-]{43}$'::text));
-- ==== kept: 20260816231000_add_event_automations_v1/migration.sql (corrected for the upgrade)
CREATE TYPE "AutomationTriggerKind" AS ENUM ('schedule', 'pluginEvent', 'sessionLifecycle');
CREATE TYPE "AutomationSessionLifecycleEvent" AS ENUM ('parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled', 'userActionRequired', 'sessionStarted', 'sessionArchived');
CREATE TYPE "AutomationSessionLifecyclePolicyKind" AS ENUM ('currentTurn', 'firstMatch', 'nextMatches', 'everyMatch');
CREATE TYPE "AutomationSessionLifecycleRequestKind" AS ENUM ('permission', 'user_action');
CREATE TYPE "AutomationObservationTransport" AS ENUM ('checkpointedPull', 'durablePush', 'socket');
CREATE TYPE "AutomationRunCauseKind" AS ENUM ('trigger', 'manual', 'conversation');
CREATE TYPE "AutomationExecutionDispatchState" AS ENUM ('notStarted', 'dispatchPermitted', 'retryWaiting', 'started', 'settled', 'outcomeUnknown');
CREATE TYPE "AutomationRunReplyHandoffState" AS ENUM ('none', 'awaitingResult', 'ready', 'handingOff', 'accepted', 'suppressed', 'blocked');
CREATE TYPE "AutomationEventSourceStatusState" AS ENUM ('uninitialized', 'baselined', 'observing', 'backingOff', 'attention');
CREATE TYPE "AutomationEventSourceCatalogStatusState" AS ENUM ('current', 'reconciling', 'reconciliationLate');

ALTER TYPE "AutomationTargetType" ADD VALUE 'execution_run';
ALTER TYPE "AutomationRunState" ADD VALUE 'dispatch_failed';
ALTER TYPE "AutomationRunState" ADD VALUE 'skipped';
ALTER TYPE "AutomationRunState" ADD VALUE 'missed';
ALTER TYPE "AutomationRunState" ADD VALUE 'outcome_uncertain';

ALTER TABLE "Automation"
    ADD COLUMN "deletedAt" TIMESTAMP(3);

ALTER TABLE "AutomationRun"
    ADD COLUMN "triggerId" TEXT,
    ADD COLUMN "causeKind" "AutomationRunCauseKind" NOT NULL DEFAULT 'trigger',
    ADD COLUMN "causeTriggerKind" "AutomationTriggerKind",
    ADD COLUMN "causeTriggerRevision" INTEGER,
    ADD COLUMN "causeEventPluginId" TEXT,
    ADD COLUMN "causeEventLocalId" TEXT,
    ADD COLUMN "causeOccurredAt" TIMESTAMP(3),
    ADD COLUMN "causeScheduledFor" TIMESTAMP(3),
    ADD COLUMN "causeSessionLifecycleEvent" "AutomationSessionLifecycleEvent",
    ADD COLUMN "causeSourceSessionId" TEXT,
    ADD COLUMN "causeSourceTurnId" TEXT,
    ADD COLUMN "causeSessionLifecycleRequestId" TEXT,
    ADD COLUMN "causeSessionLifecycleRequestKind" "AutomationSessionLifecycleRequestKind",
    ADD COLUMN "causeSessionLifecyclePolicyKind" "AutomationSessionLifecyclePolicyKind",
    ADD COLUMN "causeSessionLifecycleConfiguredCount" INTEGER,
    ADD COLUMN "occurrenceKey" TEXT,
    ADD COLUMN "occurrenceEvidenceEqualityTag" TEXT,
    ADD COLUMN "causeSourceSelectorId" TEXT,
    ADD COLUMN "triggerEvidenceEnvelope" TEXT,
    ADD COLUMN "executionInputEnvelope" TEXT,
    ADD COLUMN "executionDispatchState" "AutomationExecutionDispatchState",
    ADD COLUMN "executionAttempt" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "executionDispatchCommittedAt" TIMESTAMP(3),
    ADD COLUMN "executionDispatchDueAt" TIMESTAMP(3),
    ADD COLUMN "executionNativeRunId" TEXT,
    ADD COLUMN "executionNativeCallId" TEXT,
    ADD COLUMN "executionNativeSidechainId" TEXT,
    ADD COLUMN "resultEnvelope" TEXT,
    ADD COLUMN "replyContextEnvelope" TEXT,
    ADD COLUMN "replyHandoffActionPluginId" TEXT,
    ADD COLUMN "replyHandoffActionLocalId" TEXT,
    ADD COLUMN "replyHandoffTargetMachineId" TEXT,
    ADD COLUMN "replyHandoffTargetMachineInstallationId" TEXT,
    ADD COLUMN "replyHandoffTargetMaterializationId" TEXT,
    ADD COLUMN "replyHandoffId" TEXT,
    ADD COLUMN "replyHandoffState" "AutomationRunReplyHandoffState" NOT NULL DEFAULT 'none',
    ADD COLUMN "replyHandoffAttempt" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "replyHandoffDueAt" TIMESTAMP(3),
    ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "AutomationTrigger" (
    "id" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "kind" "AutomationTriggerKind" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),
    "scheduleKind" "AutomationScheduleKind",
    "scheduleExpr" TEXT,
    "everyMs" INTEGER,
    "timezone" TEXT,
    "nextRunAt" TIMESTAMP(3),
    "eventPluginId" TEXT,
    "eventLocalId" TEXT,
    "sourceSelectorId" TEXT,
    "sourceContractVersion" INTEGER,
    "observationTransport" "AutomationObservationTransport",
    "webhookEndpointId" TEXT,
    "observationStartsAt" TIMESTAMP(3),
    "watcherMachineId" TEXT,
    "watcherMachineInstallationId" TEXT,
    "watcherPluginId" TEXT,
    "watcherMaterializationId" TEXT,
    "definitionEnvelope" TEXT,
    "sessionLifecycleEventsJson" TEXT,
    "sessionLifecyclePolicyKind" "AutomationSessionLifecyclePolicyKind",
    "sessionLifecycleMatchCount" INTEGER,
    "remainingOccurrences" INTEGER,
    "sourceSessionId" TEXT,
    "sourceTurnId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AutomationTrigger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AutomationTrigger_automationId_fkey"
        FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AutomationTrigger_arm_check" CHECK (
        ("deletedAt" IS NOT NULL AND "enabled" = false AND "kind" <> 'pluginEvent' AND "nextRunAt" IS NULL
            AND "scheduleKind" IS NULL AND "scheduleExpr" IS NULL AND "everyMs" IS NULL AND "timezone" IS NULL
            AND "eventPluginId" IS NULL AND "eventLocalId" IS NULL AND "sourceSelectorId" IS NULL
            AND "sourceContractVersion" IS NULL
            AND "definitionEnvelope" IS NULL AND "observationTransport" IS NULL
            AND "webhookEndpointId" IS NULL AND "observationStartsAt" IS NULL
            AND "watcherMachineId" IS NULL AND "watcherMachineInstallationId" IS NULL
            AND "watcherPluginId" IS NULL AND "watcherMaterializationId" IS NULL
            AND "sessionLifecycleEventsJson" IS NULL AND "sessionLifecyclePolicyKind" IS NULL
            AND "sessionLifecycleMatchCount" IS NULL AND "remainingOccurrences" IS NULL
            AND "sourceSessionId" IS NULL AND "sourceTurnId" IS NULL)
        OR ("deletedAt" IS NOT NULL AND "enabled" = false AND "kind" = 'pluginEvent'
            AND "scheduleKind" IS NULL AND "scheduleExpr" IS NULL AND "everyMs" IS NULL
            AND "timezone" IS NULL AND "nextRunAt" IS NULL
            AND "eventPluginId" IS NOT NULL AND "eventLocalId" IS NOT NULL
            AND "sourceSelectorId" IS NOT NULL AND "sourceContractVersion" IS NOT NULL
            AND "definitionEnvelope" IS NULL AND "observationTransport" IS NULL
            AND "webhookEndpointId" IS NULL AND "observationStartsAt" IS NULL
            AND "watcherMachineId" IS NULL AND "watcherMachineInstallationId" IS NULL
            AND "watcherPluginId" IS NULL AND "watcherMaterializationId" IS NULL
            AND "sessionLifecycleEventsJson" IS NULL AND "sessionLifecyclePolicyKind" IS NULL
            AND "sessionLifecycleMatchCount" IS NULL AND "remainingOccurrences" IS NULL
            AND "sourceSessionId" IS NULL AND "sourceTurnId" IS NULL)
        OR ("deletedAt" IS NULL AND "kind" = 'schedule' AND "scheduleKind" IS NOT NULL
            AND (("scheduleKind" = 'cron' AND "scheduleExpr" IS NOT NULL AND "everyMs" IS NULL)
                OR ("scheduleKind" = 'interval' AND "scheduleExpr" IS NULL AND "everyMs" IS NOT NULL))
            AND "eventPluginId" IS NULL AND "eventLocalId" IS NULL AND "sourceSelectorId" IS NULL
            AND "sourceContractVersion" IS NULL AND "observationTransport" IS NULL
            AND "webhookEndpointId" IS NULL AND "observationStartsAt" IS NULL
            AND "watcherMachineId" IS NULL AND "watcherMachineInstallationId" IS NULL
            AND "watcherPluginId" IS NULL AND "watcherMaterializationId" IS NULL
            AND "definitionEnvelope" IS NULL
            AND "sessionLifecycleEventsJson" IS NULL AND "sessionLifecyclePolicyKind" IS NULL
            AND "sessionLifecycleMatchCount" IS NULL AND "remainingOccurrences" IS NULL
            AND "sourceSessionId" IS NULL AND "sourceTurnId" IS NULL)
        OR ("deletedAt" IS NULL AND "kind" = 'pluginEvent' AND "scheduleKind" IS NULL AND "scheduleExpr" IS NULL
            AND "everyMs" IS NULL AND "timezone" IS NULL AND "nextRunAt" IS NULL
            AND "eventPluginId" IS NOT NULL AND "eventLocalId" IS NOT NULL
            AND "sourceSelectorId" IS NOT NULL AND "sourceContractVersion" IS NOT NULL
            AND "observationTransport" IS NOT NULL
            AND "definitionEnvelope" IS NOT NULL
            AND "sessionLifecycleEventsJson" IS NULL AND "sessionLifecyclePolicyKind" IS NULL
            AND "sessionLifecycleMatchCount" IS NULL AND "remainingOccurrences" IS NULL
            AND "sourceSessionId" IS NULL AND "sourceTurnId" IS NULL
            AND (("observationTransport" = 'checkpointedPull' AND "webhookEndpointId" IS NULL
                    AND "observationStartsAt" IS NULL
                    AND (("watcherMachineId" IS NULL AND "watcherMachineInstallationId" IS NULL
                            AND "watcherPluginId" IS NULL AND "watcherMaterializationId" IS NULL)
                        OR ("watcherMachineId" IS NOT NULL AND "watcherMachineInstallationId" IS NOT NULL
                            AND "watcherPluginId" IS NOT NULL AND "watcherMaterializationId" IS NOT NULL)))
                OR ("observationTransport" = 'socket' AND "webhookEndpointId" IS NULL
                    AND "observationStartsAt" IS NULL
                    AND "watcherMachineId" IS NOT NULL AND "watcherMachineInstallationId" IS NOT NULL
                    AND "watcherPluginId" IS NOT NULL AND "watcherMaterializationId" IS NOT NULL)
                OR ("observationTransport" = 'durablePush' AND "webhookEndpointId" IS NOT NULL
                    AND "observationStartsAt" IS NOT NULL AND "watcherMachineId" IS NULL
                    AND "watcherMachineInstallationId" IS NULL AND "watcherPluginId" IS NULL
                    AND "watcherMaterializationId" IS NULL)))
        OR ("deletedAt" IS NULL AND "kind" = 'sessionLifecycle' AND "scheduleKind" IS NULL AND "scheduleExpr" IS NULL
            AND "everyMs" IS NULL AND "timezone" IS NULL AND "nextRunAt" IS NULL
            AND "eventPluginId" IS NULL AND "eventLocalId" IS NULL AND "sourceSelectorId" IS NULL
            AND "sourceContractVersion" IS NULL AND "observationTransport" IS NULL
            AND "webhookEndpointId" IS NULL AND "observationStartsAt" IS NULL
            AND "watcherMachineId" IS NULL AND "watcherMachineInstallationId" IS NULL
            AND "watcherPluginId" IS NULL AND "watcherMaterializationId" IS NULL
            AND "definitionEnvelope" IS NULL
            AND "sessionLifecycleEventsJson" IS NOT NULL
            AND jsonb_typeof("sessionLifecycleEventsJson"::jsonb) = 'array'
            AND jsonb_array_length("sessionLifecycleEventsJson"::jsonb) > 0
            AND "sessionLifecyclePolicyKind" IS NOT NULL
            AND "sourceSessionId" IS NOT NULL
            AND (("sessionLifecyclePolicyKind" = 'currentTurn'
                    AND "sourceTurnId" IS NOT NULL AND "sessionLifecycleMatchCount" IS NULL
                    AND "remainingOccurrences" BETWEEN 0 AND 1)
                OR ("sessionLifecyclePolicyKind" = 'firstMatch'
                    AND "sourceTurnId" IS NULL AND "sessionLifecycleMatchCount" IS NULL
                    AND "remainingOccurrences" BETWEEN 0 AND 1)
                OR ("sessionLifecyclePolicyKind" = 'nextMatches'
                    AND "sourceTurnId" IS NULL AND "sessionLifecycleMatchCount" > 0
                    AND "remainingOccurrences" BETWEEN 0 AND "sessionLifecycleMatchCount")
                OR ("sessionLifecyclePolicyKind" = 'everyMatch'
                    AND "sourceTurnId" IS NULL AND "sessionLifecycleMatchCount" IS NULL
                    AND "remainingOccurrences" IS NULL)))
    )
);

INSERT INTO "AutomationTrigger" (
    "id", "automationId", "kind", "enabled", "scheduleKind", "scheduleExpr",
    "everyMs", "timezone", "nextRunAt", "createdAt", "updatedAt"
)
SELECT "id", "id", 'schedule', true, "scheduleKind", "scheduleExpr",
    "everyMs", "timezone", "nextRunAt", "createdAt", "updatedAt"
FROM "Automation"
WHERE "scheduleKind" IN ('cron', 'interval');

UPDATE "AutomationRun" AS run
SET
    "triggerId" = CASE WHEN run."idempotencyKey" IS NULL AND run."dueAt" <> run."scheduledAt"
        THEN run."automationId" ELSE NULL END,
    "causeKind" = CASE WHEN run."idempotencyKey" IS NOT NULL OR run."dueAt" = run."scheduledAt"
        THEN 'manual'::"AutomationRunCauseKind" ELSE 'trigger'::"AutomationRunCauseKind" END,
    "causeTriggerKind" = CASE WHEN run."idempotencyKey" IS NULL AND run."dueAt" <> run."scheduledAt"
        THEN 'schedule'::"AutomationTriggerKind" ELSE NULL END,
    "causeTriggerRevision" = CASE WHEN run."idempotencyKey" IS NULL AND run."dueAt" <> run."scheduledAt" THEN 0 ELSE NULL END,
    "causeOccurredAt" = CASE WHEN run."idempotencyKey" IS NULL AND run."dueAt" <> run."scheduledAt"
        THEN run."dueAt" ELSE run."createdAt" END,
    "causeScheduledFor" = CASE WHEN run."idempotencyKey" IS NULL AND run."dueAt" <> run."scheduledAt"
        THEN run."dueAt" ELSE NULL END,
    "occurrenceKey" = CASE WHEN run."idempotencyKey" IS NULL AND run."dueAt" <> run."scheduledAt"
        THEN substring(run."id" || '_' || run."automationId" || '___________________________________________' FROM 1 FOR 43)
        ELSE NULL END,
    "resultEnvelope" = CASE WHEN run."summaryCiphertext" IS NOT NULL
        THEN json_build_object('t', 'legacySummaryCiphertext', 'c', run."summaryCiphertext")::text
        ELSE NULL END;

ALTER TABLE "Automation"
    DROP COLUMN "scheduleKind",
    DROP COLUMN "scheduleExpr",
    DROP COLUMN "everyMs",
    DROP COLUMN "timezone",
    DROP COLUMN "nextRunAt";

ALTER TABLE "AutomationRun"
    DROP CONSTRAINT "AutomationRun_automationId_fkey";
ALTER TABLE "AutomationRun"
    ADD CONSTRAINT "AutomationRun_automationId_fkey"
        FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AutomationRun"
    ADD CONSTRAINT "AutomationRun_cause_arm_check" CHECK (
        ("causeKind" = 'trigger' AND "idempotencyKey" IS NULL AND "causeTriggerKind" IS NOT NULL
            AND "triggerId" IS NOT NULL AND "causeTriggerRevision" IS NOT NULL
            AND "causeOccurredAt" IS NOT NULL AND "occurrenceKey" IS NOT NULL AND (
                ("causeTriggerKind" = 'schedule' AND "causeEventPluginId" IS NULL AND "causeEventLocalId" IS NULL
                    AND "causeScheduledFor" IS NOT NULL
                    AND "causeSessionLifecycleEvent" IS NULL AND "causeSourceSessionId" IS NULL AND "causeSourceTurnId" IS NULL
                    AND "causeSessionLifecycleRequestId" IS NULL AND "causeSessionLifecycleRequestKind" IS NULL
                    AND "causeSessionLifecyclePolicyKind" IS NULL AND "causeSessionLifecycleConfiguredCount" IS NULL
                    AND "causeSourceSelectorId" IS NULL AND "triggerEvidenceEnvelope" IS NULL AND "occurrenceEvidenceEqualityTag" IS NULL)
                OR ("causeTriggerKind" = 'pluginEvent' AND "causeEventPluginId" IS NOT NULL AND "causeEventLocalId" IS NOT NULL
                    AND "causeScheduledFor" IS NULL
                    AND "causeSessionLifecycleEvent" IS NULL AND "causeSourceSessionId" IS NULL AND "causeSourceTurnId" IS NULL
                    AND "causeSessionLifecycleRequestId" IS NULL AND "causeSessionLifecycleRequestKind" IS NULL
                    AND "causeSessionLifecyclePolicyKind" IS NULL AND "causeSessionLifecycleConfiguredCount" IS NULL
                    AND "causeSourceSelectorId" IS NOT NULL AND "triggerEvidenceEnvelope" IS NOT NULL
                    AND ((COALESCE(("triggerEvidenceEnvelope"::jsonb ->> 't') = 'plain', FALSE)
                            AND "occurrenceEvidenceEqualityTag" IS NULL)
                        OR (COALESCE(("triggerEvidenceEnvelope"::jsonb ->> 't') = 'encrypted', FALSE)
                            AND "occurrenceEvidenceEqualityTag" IS NOT NULL
                            AND char_length("occurrenceEvidenceEqualityTag") = 43
                            AND "occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$')))
                OR ("causeTriggerKind" = 'sessionLifecycle' AND "causeEventPluginId" IS NULL AND "causeEventLocalId" IS NULL
                    AND "causeScheduledFor" IS NULL
                    AND "causeSessionLifecycleEvent" IS NOT NULL AND "causeSourceSessionId" IS NOT NULL
                    AND (("causeSessionLifecycleEvent" IN ('sessionStarted', 'sessionArchived') AND "causeSourceTurnId" IS NULL)
                        OR ("causeSessionLifecycleEvent" NOT IN ('sessionStarted', 'sessionArchived') AND "causeSourceTurnId" IS NOT NULL))
                    AND "causeSourceSelectorId" IS NULL
                    AND "causeSessionLifecyclePolicyKind" IS NOT NULL
                    AND (("causeSessionLifecycleEvent" = 'userActionRequired'
                            AND "causeSessionLifecycleRequestId" IS NOT NULL
                            AND "causeSessionLifecycleRequestKind" IS NOT NULL)
                        OR ("causeSessionLifecycleEvent" <> 'userActionRequired'
                            AND "causeSessionLifecycleRequestId" IS NULL
                            AND "causeSessionLifecycleRequestKind" IS NULL))
                    AND (("causeSessionLifecyclePolicyKind" = 'nextMatches'
                            AND "causeSessionLifecycleConfiguredCount" > 0)
                        OR ("causeSessionLifecyclePolicyKind" <> 'nextMatches'
                            AND "causeSessionLifecycleConfiguredCount" IS NULL))
                    AND "triggerEvidenceEnvelope" IS NULL AND "occurrenceEvidenceEqualityTag" IS NULL)
            ))
        OR ("causeKind" = 'manual' AND "triggerId" IS NULL AND "causeTriggerKind" IS NULL
            AND "causeTriggerRevision" IS NULL AND "causeEventPluginId" IS NULL AND "causeEventLocalId" IS NULL
            AND "causeOccurredAt" IS NOT NULL AND "causeScheduledFor" IS NULL AND "causeSessionLifecycleEvent" IS NULL
            AND "causeSourceSessionId" IS NULL AND "causeSourceTurnId" IS NULL
            AND "causeSessionLifecycleRequestId" IS NULL AND "causeSessionLifecycleRequestKind" IS NULL
            AND "causeSessionLifecyclePolicyKind" IS NULL AND "causeSessionLifecycleConfiguredCount" IS NULL
            AND ("occurrenceKey" IS NULL OR "idempotencyKey" IS NULL)
            AND "causeSourceSelectorId" IS NULL
            AND "triggerEvidenceEnvelope" IS NULL AND "occurrenceEvidenceEqualityTag" IS NULL)
        OR ("causeKind" = 'conversation'
            AND "idempotencyKey" IS NULL
            AND "triggerId" IS NULL AND "causeTriggerKind" IS NULL
            AND "causeTriggerRevision" IS NULL AND "causeEventPluginId" IS NULL AND "causeEventLocalId" IS NULL
            AND "causeOccurredAt" IS NOT NULL AND "causeScheduledFor" IS NULL AND "causeSessionLifecycleEvent" IS NULL
            AND "causeSourceSessionId" IS NULL AND "causeSourceTurnId" IS NULL
            AND "causeSessionLifecycleRequestId" IS NULL AND "causeSessionLifecycleRequestKind" IS NULL
            AND "causeSessionLifecyclePolicyKind" IS NULL AND "causeSessionLifecycleConfiguredCount" IS NULL
            AND "occurrenceKey" IS NOT NULL AND "causeSourceSelectorId" IS NULL
            AND "triggerEvidenceEnvelope" IS NOT NULL
            AND ((COALESCE(("triggerEvidenceEnvelope"::jsonb ->> 't') = 'plain', FALSE)
                    AND "occurrenceEvidenceEqualityTag" IS NULL)
                OR (COALESCE(("triggerEvidenceEnvelope"::jsonb ->> 't') = 'encrypted', FALSE)
                    AND "occurrenceEvidenceEqualityTag" IS NOT NULL
                    AND char_length("occurrenceEvidenceEqualityTag") = 43
                    AND "occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$')))
    );

ALTER TABLE "AutomationRun"
    ADD CONSTRAINT "AutomationRun_execution_input_arm_check" CHECK (
        "state" NOT IN ('queued', 'claimed', 'running')
        OR "executionInputEnvelope" IS NOT NULL
        OR ("state" IN ('queued', 'claimed') AND "startedAt" IS NULL
            AND "finishedAt" IS NULL AND "producedSessionId" IS NULL
            AND "summaryCiphertext" IS NULL AND "resultEnvelope" IS NULL
            AND "executionAttempt" = 0 AND "executionDispatchCommittedAt" IS NULL
            AND ("executionDispatchState" IS NULL OR "executionDispatchState" = 'notStarted')
            AND "executionNativeRunId" IS NULL AND "executionNativeCallId" IS NULL
            AND "executionNativeSidechainId" IS NULL)
    );

ALTER TABLE "AutomationRun"
    ADD CONSTRAINT "AutomationRun_reply_handoff_arm_check" CHECK (
        ("causeKind" = 'conversation' AND "replyContextEnvelope" IS NOT NULL
            AND "replyHandoffActionPluginId" IS NOT NULL AND "replyHandoffActionLocalId" IS NOT NULL
            AND "replyHandoffTargetMachineId" IS NOT NULL AND "replyHandoffTargetMachineInstallationId" IS NOT NULL
            AND "replyHandoffTargetMaterializationId" IS NOT NULL AND "replyHandoffId" IS NOT NULL
            AND "replyHandoffState" <> 'none')
        OR ("causeKind" IN ('trigger', 'manual', 'conversation')
            AND "replyContextEnvelope" IS NULL
            AND "replyHandoffActionPluginId" IS NULL AND "replyHandoffActionLocalId" IS NULL
            AND "replyHandoffTargetMachineId" IS NULL AND "replyHandoffTargetMachineInstallationId" IS NULL
            AND "replyHandoffTargetMaterializationId" IS NULL AND "replyHandoffId" IS NULL
            AND "replyHandoffState" = 'none' AND "replyHandoffAttempt" = 0
            AND "replyHandoffDueAt" IS NULL)
    );

CREATE TABLE "AutomationEventCatalogState" (
    "accountId" TEXT NOT NULL,
    "eventSourceDefinitionsRevision" BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT "AutomationEventCatalogState_pkey" PRIMARY KEY ("accountId"),
    CONSTRAINT "AutomationEventCatalogState_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "AutomationEventSourceStatus" (
    "triggerId" TEXT NOT NULL,
    "eventPluginId" TEXT NOT NULL,
    "eventLocalId" TEXT NOT NULL,
    "sourceSelectorId" TEXT NOT NULL,
    "triggerRevision" INTEGER NOT NULL,
    "reporterMachineId" TEXT NOT NULL,
    "reporterMachineInstallationId" TEXT NOT NULL,
    "reporterMaterializationId" TEXT NOT NULL,
    "reporterSourceCustody" JSONB NOT NULL,
    "state" "AutomationEventSourceStatusState" NOT NULL,
    "code" TEXT,
    "lastObservedAt" TIMESTAMP(3),
    "lastDispositionAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "observedCount" INTEGER NOT NULL DEFAULT 0,
    "admittedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "AutomationEventSourceStatus_pkey" PRIMARY KEY ("triggerId"),
    CONSTRAINT "AutomationEventSourceStatus_triggerId_fkey"
        FOREIGN KEY ("triggerId") REFERENCES "AutomationTrigger"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "AutomationEventSourceCatalogStatus" (
    "accountId" TEXT NOT NULL,
    "eventPluginId" TEXT NOT NULL,
    "reporterMachineId" TEXT NOT NULL,
    "reporterMachineInstallationId" TEXT NOT NULL,
    "reporterMaterializationId" TEXT NOT NULL,
    "reporterSourceCustody" JSONB NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "observedRevision" BIGINT NOT NULL,
    "adoptedRevision" BIGINT,
    "state" "AutomationEventSourceCatalogStatusState" NOT NULL,
    "scanStartedAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "reportedAt" TIMESTAMP(3) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "AutomationEventSourceCatalogStatus_pkey"
        PRIMARY KEY ("accountId", "eventPluginId", "reporterMaterializationId", "scopeKey"),
    CONSTRAINT "AutomationEventSourceCatalogStatus_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "AutomationRunAssignment" (
    "runId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "AutomationRunAssignment_pkey" PRIMARY KEY ("runId", "machineId"),
    CONSTRAINT "AutomationRunAssignment_runId_fkey"
        FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "AutomationWorkerClaimReceipt" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "machineInstallationId" TEXT NOT NULL,
    -- The strict V3 claim result owns the whole committed outcome, including
    -- the nullable claimed Run id/attempt and the currentness projection.
    -- Shadow columns for those facts would be a second outcome owner.
    "claimResultJson" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AutomationWorkerClaimReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AutomationWorkerClaimReceipt_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "AutomationRunAssignment" ("runId", "machineId", "priority")
SELECT run."id", assignment."machineId", assignment."priority"
FROM "AutomationRun" AS run
JOIN "AutomationAssignment" AS assignment ON assignment."automationId" = run."automationId"
WHERE assignment."enabled" = true;

-- The one ordinary nullable composite unique that owns Run rejoin for every
-- cause. Trigger identity is already inside the derived occurrence key, so a
-- trigger- or cause-scoped unique would be a second dedupe owner.
ALTER TABLE "AutomationRun"
    ADD CONSTRAINT "AutomationRun_automationId_occurrenceKey_key"
        UNIQUE ("automationId", "occurrenceKey");
CREATE INDEX "AutomationTrigger_automationId_enabled_updatedAt_idx"
ON "AutomationTrigger"("automationId", "enabled", "updatedAt" DESC);
CREATE INDEX "AutomationTrigger_event_lookup_idx"
ON "AutomationTrigger"("enabled", "kind", "eventPluginId", "eventLocalId");
CREATE INDEX "AutomationTrigger_watcher_lookup_idx"
ON "AutomationTrigger"("enabled", "watcherMachineId", "watcherMaterializationId");
CREATE INDEX "AutomationTrigger_schedule_due_idx"
ON "AutomationTrigger"("kind", "enabled", "deletedAt", "nextRunAt", "id");
CREATE INDEX "AutomationTrigger_session_lifecycle_lookup_idx"
ON "AutomationTrigger"("sourceSessionId", "sourceTurnId");
CREATE INDEX "AutomationRun_accountId_causeKind_state_idx"
ON "AutomationRun"("accountId", "causeKind", "state");
CREATE INDEX "AutomationRun_triggerId_state_idx"
ON "AutomationRun"("triggerId", "state");
CREATE INDEX "AutomationRun_replyHandoffState_replyHandoffDueAt_idx"
ON "AutomationRun"("replyHandoffState", "replyHandoffDueAt");
CREATE INDEX "AutomationRunAssignment_machineId_priority_idx"
ON "AutomationRunAssignment"("machineId", "priority");
CREATE INDEX "AutomationWorkerClaimReceipt_accountId_machineId_idx"
ON "AutomationWorkerClaimReceipt"("accountId", "machineId");
CREATE INDEX "AutomationWorkerClaimReceipt_expiresAt_idx"
ON "AutomationWorkerClaimReceipt"("expiresAt");
CREATE INDEX "AutomationEventSourceStatus_state_nextRetryAt_idx"
ON "AutomationEventSourceStatus"("state", "nextRetryAt");
CREATE INDEX "AutomationEventSourceCatalogStatus_state_reportedAt_idx"
ON "AutomationEventSourceCatalogStatus"("state", "reportedAt");

CREATE INDEX "AutomationRun_state_dueAt_idx" ON "AutomationRun"("state", "dueAt");
