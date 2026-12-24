SELECT happier_prepare_qualified_connected_accounts_v4();

CREATE TABLE "_QualifiedMemberBackup" AS SELECT * FROM "ConnectedServiceAuthGroupMember";
CREATE TABLE "_QualifiedUsageBackup" AS SELECT * FROM "ConnectedServiceUsageSource";
DROP TABLE "ConnectedServiceAuthGroupMember";
DROP TABLE "ConnectedServiceUsageSource";

CREATE TABLE "new_ServiceAccountToken" (
    "id" TEXT NOT NULL PRIMARY KEY, "accountId" TEXT NOT NULL, "vendor" TEXT,
    "token" BLOB NOT NULL, "metadata" JSONB, "lastUsedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL,
    "profileId" TEXT, "expiresAt" DATETIME, "refreshLeaseOwnerMachineId" TEXT,
    "refreshLeaseExpiresAt" DATETIME, "service_plugin_id" TEXT NOT NULL,
    "service_local_id" TEXT NOT NULL, "qualified_service_digest" TEXT NOT NULL,
    "connected_account_id" TEXT NOT NULL, "qualified_identity_digest" TEXT NOT NULL,
    "authentication_mode_id" TEXT NOT NULL, "configuration_revision" TEXT,
    "configuration_content" BLOB CHECK (("configuration_revision" IS NULL) = ("configuration_content" IS NULL)),
    CONSTRAINT "ServiceAccountToken_accountId_fkey" FOREIGN KEY ("accountId")
      REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ServiceAccountToken" SELECT
    "id","accountId","vendor","token","metadata","lastUsedAt","createdAt","updatedAt",
    "profileId","expiresAt","refreshLeaseOwnerMachineId","refreshLeaseExpiresAt",
    "service_plugin_id","service_local_id","qualified_service_digest","connected_account_id",
    "qualified_identity_digest","authentication_mode_id","configuration_revision","configuration_content"
FROM "ServiceAccountToken";
DROP TABLE "ServiceAccountToken";
ALTER TABLE "new_ServiceAccountToken" RENAME TO "ServiceAccountToken";
CREATE INDEX "ServiceAccountToken_accountId_idx" ON "ServiceAccountToken"("accountId");
CREATE UNIQUE INDEX "ServiceAccountToken_accountId_vendor_profileId_key" ON "ServiceAccountToken"("accountId","vendor","profileId");
CREATE UNIQUE INDEX "sat_qualified_identity_key" ON "ServiceAccountToken"("accountId","qualified_identity_digest");
CREATE UNIQUE INDEX "sat_qualified_credential_fkey" ON "ServiceAccountToken"("accountId","qualified_service_digest","qualified_identity_digest","id");

CREATE TABLE "new_ConnectedServiceAuthGroup" (
    "id" TEXT NOT NULL PRIMARY KEY, "accountId" TEXT NOT NULL, "vendor" TEXT,
    "service_plugin_id" TEXT NOT NULL, "service_local_id" TEXT NOT NULL,
    "qualified_service_digest" TEXT NOT NULL, "qualified_group_digest" TEXT NOT NULL,
    "groupId" TEXT NOT NULL, "displayName" TEXT, "policyJson" TEXT NOT NULL,
    "activeProfileId" TEXT, "active_connected_account_id" TEXT,
    "generation" INTEGER NOT NULL DEFAULT 0, "runtimeStateRevision" INTEGER NOT NULL DEFAULT 0,
    "stateJson" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ConnectedServiceAuthGroup_accountId_fkey" FOREIGN KEY ("accountId")
      REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ConnectedServiceAuthGroup" SELECT
    "id","accountId","vendor","service_plugin_id","service_local_id","qualified_service_digest",
    "qualified_group_digest","groupId","displayName","policyJson","activeProfileId",
    "active_connected_account_id","generation","runtimeStateRevision","stateJson","createdAt","updatedAt"
FROM "ConnectedServiceAuthGroup";
DROP TABLE "ConnectedServiceAuthGroup";
ALTER TABLE "new_ConnectedServiceAuthGroup" RENAME TO "ConnectedServiceAuthGroup";
CREATE UNIQUE INDEX "ConnectedServiceAuthGroup_accountId_vendor_groupId_key" ON "ConnectedServiceAuthGroup"("accountId","vendor","groupId");
CREATE UNIQUE INDEX "csag_qualified_group_key" ON "ConnectedServiceAuthGroup"("accountId","qualified_group_digest");
CREATE UNIQUE INDEX "csag_qualified_group_fkey" ON "ConnectedServiceAuthGroup"("accountId","qualified_service_digest","qualified_group_digest","id");
CREATE INDEX "ConnectedServiceAuthGroup_accountId_vendor_idx" ON "ConnectedServiceAuthGroup"("accountId","vendor");

CREATE TABLE "ConnectedServiceAuthGroupMember" (
    "id" TEXT NOT NULL PRIMARY KEY, "groupDbId" TEXT NOT NULL, "accountId" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL, "qualified_service_digest" TEXT NOT NULL,
    "qualified_group_digest" TEXT NOT NULL, "qualified_identity_digest" TEXT NOT NULL,
    "vendor" TEXT, "groupId" TEXT, "profileId" TEXT, "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true, "stateJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "csagm_group_fkey" FOREIGN KEY ("accountId","qualified_service_digest","qualified_group_digest","groupDbId")
      REFERENCES "ConnectedServiceAuthGroup" ("accountId","qualified_service_digest","qualified_group_digest","id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "csagm_credential_fkey" FOREIGN KEY ("accountId","qualified_service_digest","qualified_identity_digest","credential_id")
      REFERENCES "ServiceAccountToken" ("accountId","qualified_service_digest","qualified_identity_digest","id")
      ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "ConnectedServiceAuthGroupMember" SELECT
    "id","groupDbId","accountId","credential_id","qualified_service_digest","qualified_group_digest",
    "qualified_identity_digest","vendor","groupId","profileId","priority","enabled","stateJson","createdAt","updatedAt"
FROM "_QualifiedMemberBackup";
DROP TABLE "_QualifiedMemberBackup";
CREATE UNIQUE INDEX "csagm_account_vendor_group_profile_key" ON "ConnectedServiceAuthGroupMember"("accountId","vendor","groupId","profileId");
CREATE UNIQUE INDEX "csagm_group_credential_key" ON "ConnectedServiceAuthGroupMember"("groupDbId","credential_id");
CREATE INDEX "ConnectedServiceAuthGroupMember_groupDbId_idx" ON "ConnectedServiceAuthGroupMember"("groupDbId");
CREATE INDEX "ConnectedServiceAuthGroupMember_credential_id_idx" ON "ConnectedServiceAuthGroupMember"("credential_id");

CREATE TABLE "ConnectedServiceUsageSource" (
    "id" TEXT NOT NULL PRIMARY KEY, "accountId" TEXT NOT NULL, "serviceId" TEXT, "profileId" TEXT,
    "service_plugin_id" TEXT NOT NULL, "service_local_id" TEXT NOT NULL,
    "qualified_service_digest" TEXT NOT NULL, "connected_account_id" TEXT NOT NULL,
    "qualified_identity_digest" TEXT NOT NULL, "credential_id" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL, "providerAccountUsageRecordId" TEXT NOT NULL,
    "bindingKind" TEXT NOT NULL, "groupId" TEXT, "groupGeneration" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "csus_record_fkey" FOREIGN KEY ("accountId","providerAccountUsageRecordId")
      REFERENCES "ProviderAccountUsageRecord" ("accountId","recordId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "csus_credential_fkey" FOREIGN KEY ("accountId","qualified_service_digest","qualified_identity_digest","credential_id")
      REFERENCES "ServiceAccountToken" ("accountId","qualified_service_digest","qualified_identity_digest","id")
      ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "ConnectedServiceUsageSource" SELECT
    "id","accountId","serviceId","profileId","service_plugin_id","service_local_id",
    "qualified_service_digest","connected_account_id","qualified_identity_digest","credential_id",
    "sourceKey","providerAccountUsageRecordId","bindingKind","groupId","groupGeneration","createdAt","updatedAt"
FROM "_QualifiedUsageBackup";
DROP TABLE "_QualifiedUsageBackup";
CREATE UNIQUE INDEX "ConnectedServiceUsageSource_accountId_sourceKey_key" ON "ConnectedServiceUsageSource"("accountId","sourceKey");
CREATE INDEX "csus_account_service_profile_idx" ON "ConnectedServiceUsageSource"("accountId","serviceId","profileId");
CREATE INDEX "csus_record_idx" ON "ConnectedServiceUsageSource"("accountId","providerAccountUsageRecordId");

CREATE TEMPORARY TABLE "_QualifiedForeignKeyGuard" (
    "foreignKeyViolationRows" INTEGER NOT NULL CHECK ("foreignKeyViolationRows" = 0)
);
INSERT INTO "_QualifiedForeignKeyGuard" SELECT COUNT(*) FROM pragma_foreign_key_check;
DROP TABLE "_QualifiedForeignKeyGuard";
-- ==== kept: 20260725110000_reconcile_predecessor_migration_lineage/migration.sql (verbatim)
-- Preserve the remote-dev migration ledger and move its physical schema to the
-- current canonical names through an append-only transition.

-- The supported 0.2 predecessor dropped this released compatibility table,
-- while 0.3 still reads it until each service/profile is replaced or deleted.
-- Recreate only the missing storage; an existing table and its rows stay intact.
CREATE TABLE IF NOT EXISTS "ServiceAccountQuotaSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "profileId" TEXT NOT NULL DEFAULT 'default',
    "snapshot" BLOB NOT NULL,
    "status" TEXT,
    "fetchedAt" DATETIME,
    "staleAfterMs" INTEGER,
    "metadata" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,

    CONSTRAINT "ServiceAccountQuotaSnapshot_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "ServiceAccountQuotaSnapshot_accountId_vendor_profileId_key"
ON "ServiceAccountQuotaSnapshot"("accountId", "vendor", "profileId");

CREATE INDEX IF NOT EXISTS "ServiceAccountQuotaSnapshot_accountId_idx"
ON "ServiceAccountQuotaSnapshot"("accountId");

ALTER TABLE "SessionTurn" RENAME COLUMN "provider" TO "agentId";
ALTER TABLE "SessionTurn" RENAME COLUMN "providerTurnId" TO "agentTurnId";
ALTER TABLE "SessionTurn" RENAME COLUMN "providerRollbackOrdinal" TO "agentRollbackOrdinal";

DROP INDEX "SessionTurn_sessionId_provider_providerTurnId_idx";
CREATE INDEX "SessionTurn_sessionId_agentId_agentTurnId_idx"
ON "SessionTurn"("sessionId", "agentId", "agentTurnId");

DROP INDEX "ssr_account_session_kind_updated_id_idx";
CREATE INDEX "SessionSystemRecord_account_kind_updated_idx"
ON "SessionSystemRecord"("accountId", "sessionId", "namespace", "kind", "updatedAt", "id");

-- The V4 activation rebuilds ConnectedServiceUsageSource with its canonical
-- foreign-key and index names. ProviderAccountUsageRecord remains in place.
DROP INDEX "paur_identity_key";
CREATE UNIQUE INDEX "paur_scope_key"
ON "ProviderAccountUsageRecord"(
    "accountId", "providerId", "accountSubjectId", "quotaScope", "quotaScopeIdKey"
);
-- ==== schema: prisma migrate diff (20260727140000_add_session_metadata_privacy_envelope .. 20260727140000_add_session_metadata_privacy_envelope)
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tag" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "metadata" TEXT NOT NULL,
    "metadataVersion" INTEGER NOT NULL DEFAULT 0,
    "agentState" TEXT,
    "agentStateVersion" INTEGER NOT NULL DEFAULT 0,
    "dataEncryptionKey" BLOB,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "lastActiveAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "pendingVersion" INTEGER NOT NULL DEFAULT 0,
    "pendingCount" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" DATETIME,
    "encryptionMode" TEXT NOT NULL DEFAULT 'e2ee',
    "lastViewedSessionSeq" INTEGER,
    "pendingPermissionRequestCount" INTEGER NOT NULL DEFAULT 0,
    "pendingUserActionRequestCount" INTEGER NOT NULL DEFAULT 0,
    "pendingQueueSeq" INTEGER NOT NULL DEFAULT 0,
    "latestTurnStatus" TEXT,
    "lastRuntimeIssue" TEXT,
    "meaningfulActivityAt" DATETIME,
    "latestTurnStatusObservedAt" BIGINT,
    "latestTurnId" TEXT,
    "pendingRequestObservedAt" DATETIME,
    "latestReadyEventSeq" INTEGER,
    "latestReadyEventAt" DATETIME,
    "thinking" BOOLEAN NOT NULL DEFAULT false,
    "thinkingAt" DATETIME,
    "pendingBlockedCount" INTEGER NOT NULL DEFAULT 0,
    "runtimeActivityState" TEXT NOT NULL DEFAULT 'unknown',
    "runtimeActivityActiveCount" INTEGER NOT NULL DEFAULT 0,
    "runtimeActivityObservedAt" BIGINT,
    "runtimeActivityRevision" BIGINT NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "publisherGeneration" BIGINT NOT NULL DEFAULT 0,
    "publisherGenerationLastActiveAt" DATETIME,
    "unreadSince" DATETIME,
    "pendingActivationRequestId" TEXT,
    "pendingActivationRequestedAt" DATETIME,
    "pendingActivationStatus" TEXT,
    "pendingActivationFailureCode" TEXT,
    "cloudCopyLeftAt" DATETIME,
    "currentStorageState" TEXT NOT NULL DEFAULT 'hosted',
    "acceptedThroughServerSeq" INTEGER,
    "materializationPublicationId" TEXT,
    "materializedThroughSourceAt" BIGINT,
    "publishedThroughServerSeq" INTEGER,
    "ownerMetadata" TEXT,
    "metadataLayoutVersion" INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Session" ("acceptedThroughServerSeq", "accountId", "active", "agentState", "agentStateVersion", "archivedAt", "cloudCopyLeftAt", "createdAt", "currentStorageState", "dataEncryptionKey", "encryptionMode", "id", "lastActiveAt", "lastRuntimeIssue", "lastViewedSessionSeq", "latestReadyEventAt", "latestReadyEventSeq", "latestTurnId", "latestTurnStatus", "latestTurnStatusObservedAt", "materializationPublicationId", "materializedThroughSourceAt", "meaningfulActivityAt", "metadata", "metadataVersion", "pendingActivationFailureCode", "pendingActivationRequestId", "pendingActivationRequestedAt", "pendingActivationStatus", "pendingBlockedCount", "pendingCount", "pendingPermissionRequestCount", "pendingQueueSeq", "pendingRequestObservedAt", "pendingUserActionRequestCount", "pendingVersion", "publishedThroughServerSeq", "publisherGeneration", "publisherGenerationLastActiveAt", "runtimeActivityActiveCount", "runtimeActivityObservedAt", "runtimeActivityRevision", "runtimeActivityState", "seq", "tag", "thinking", "thinkingAt", "unreadSince", "updatedAt") SELECT "acceptedThroughServerSeq", "accountId", "active", "agentState", "agentStateVersion", "archivedAt", "cloudCopyLeftAt", "createdAt", "currentStorageState", "dataEncryptionKey", "encryptionMode", "id", "lastActiveAt", "lastRuntimeIssue", "lastViewedSessionSeq", "latestReadyEventAt", "latestReadyEventSeq", "latestTurnId", "latestTurnStatus", "latestTurnStatusObservedAt", "materializationPublicationId", "materializedThroughSourceAt", "meaningfulActivityAt", "metadata", "metadataVersion", "pendingActivationFailureCode", "pendingActivationRequestId", "pendingActivationRequestedAt", "pendingActivationStatus", "pendingBlockedCount", "pendingCount", "pendingPermissionRequestCount", "pendingQueueSeq", "pendingRequestObservedAt", "pendingUserActionRequestCount", "pendingVersion", "publishedThroughServerSeq", "publisherGeneration", "publisherGenerationLastActiveAt", "runtimeActivityActiveCount", "runtimeActivityObservedAt", "runtimeActivityRevision", "runtimeActivityState", "seq", "tag", "thinking", "thinkingAt", "unreadSince", "updatedAt" FROM "Session";
DROP TABLE "Session";
ALTER TABLE "new_Session" RENAME TO "Session";
CREATE INDEX "Session_accountId_meaningfulActivityAt_id_idx" ON "Session"("accountId" ASC, "meaningfulActivityAt" ASC, "id" ASC);
CREATE INDEX "Session_lastActiveAt_updatedAt_idx" ON "Session"("lastActiveAt" ASC, "updatedAt" ASC);
CREATE INDEX "Session_accountId_archivedAt_idx" ON "Session"("accountId" ASC, "archivedAt" ASC);
CREATE UNIQUE INDEX "Session_accountId_tag_key" ON "Session"("accountId" ASC, "tag" ASC);
CREATE INDEX "Session_accountId_updatedAt_idx" ON "Session"("accountId" ASC, "updatedAt" ASC);
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260727140000_add_session_metadata_privacy_envelope .. 20260727140000_add_session_metadata_privacy_envelope)
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tag" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "metadata" TEXT NOT NULL,
    "metadataVersion" INTEGER NOT NULL DEFAULT 0,
    "agentState" TEXT,
    "agentStateVersion" INTEGER NOT NULL DEFAULT 0,
    "dataEncryptionKey" BLOB,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "lastActiveAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL, "pendingVersion" INTEGER NOT NULL DEFAULT 0, "pendingCount" INTEGER NOT NULL DEFAULT 0, "archivedAt" DATETIME, "encryptionMode" TEXT NOT NULL DEFAULT 'e2ee', "lastViewedSessionSeq" INTEGER, "pendingPermissionRequestCount" INTEGER NOT NULL DEFAULT 0, "pendingUserActionRequestCount" INTEGER NOT NULL DEFAULT 0, "pendingQueueSeq" INTEGER NOT NULL DEFAULT 0, "latestTurnStatus" TEXT, "lastRuntimeIssue" TEXT, "meaningfulActivityAt" DATETIME, "latestTurnStatusObservedAt" BIGINT, "latestTurnId" TEXT, "pendingRequestObservedAt" DATETIME, "latestReadyEventSeq" INTEGER, "latestReadyEventAt" DATETIME, "thinking" BOOLEAN NOT NULL DEFAULT false, "thinkingAt" DATETIME, "pendingBlockedCount" INTEGER NOT NULL DEFAULT 0, "runtimeActivityState" TEXT NOT NULL DEFAULT 'unknown', "runtimeActivityActiveCount" INTEGER NOT NULL DEFAULT 0, "runtimeActivityObservedAt" BIGINT, "runtimeActivityRevision" BIGINT NOT NULL DEFAULT 0, "active" BOOLEAN NOT NULL DEFAULT false, "publisherGeneration" BIGINT NOT NULL DEFAULT 0, "publisherGenerationLastActiveAt" DATETIME, "unreadSince" DATETIME, "needsAttention" BOOLEAN NOT NULL GENERATED ALWAYS AS (
    "seq" > COALESCE("lastViewedSessionSeq", 0)
    OR COALESCE("latestTurnStatus", '') = 'failed'
    OR "pendingPermissionRequestCount" > 0
    OR "pendingUserActionRequestCount" > 0
) VIRTUAL, "pendingActivationRequestId" TEXT, "pendingActivationRequestedAt" DATETIME, "pendingActivationStatus" TEXT, "pendingActivationFailureCode" TEXT, "cloudCopyLeftAt" DATETIME, "currentStorageState" TEXT NOT NULL DEFAULT 'hosted', "acceptedThroughServerSeq" INTEGER, "materializationPublicationId" TEXT, "materializedThroughSourceAt" BIGINT, "publishedThroughServerSeq" INTEGER, "ownerMetadata" TEXT, "metadataLayoutVersion" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "Session_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Session" ("id", "tag", "accountId", "metadata", "metadataVersion", "agentState", "agentStateVersion", "dataEncryptionKey", "seq", "lastActiveAt", "createdAt", "updatedAt", "pendingVersion", "pendingCount", "archivedAt", "encryptionMode", "lastViewedSessionSeq", "pendingPermissionRequestCount", "pendingUserActionRequestCount", "pendingQueueSeq", "latestTurnStatus", "lastRuntimeIssue", "meaningfulActivityAt", "latestTurnStatusObservedAt", "latestTurnId", "pendingRequestObservedAt", "latestReadyEventSeq", "latestReadyEventAt", "thinking", "thinkingAt", "pendingBlockedCount", "runtimeActivityState", "runtimeActivityActiveCount", "runtimeActivityObservedAt", "runtimeActivityRevision", "active", "publisherGeneration", "publisherGenerationLastActiveAt", "unreadSince", "pendingActivationRequestId", "pendingActivationRequestedAt", "pendingActivationStatus", "pendingActivationFailureCode", "cloudCopyLeftAt", "currentStorageState", "acceptedThroughServerSeq", "materializationPublicationId", "materializedThroughSourceAt", "publishedThroughServerSeq", "ownerMetadata", "metadataLayoutVersion") SELECT "id", "tag", "accountId", "metadata", "metadataVersion", "agentState", "agentStateVersion", "dataEncryptionKey", "seq", "lastActiveAt", "createdAt", "updatedAt", "pendingVersion", "pendingCount", "archivedAt", "encryptionMode", "lastViewedSessionSeq", "pendingPermissionRequestCount", "pendingUserActionRequestCount", "pendingQueueSeq", "latestTurnStatus", "lastRuntimeIssue", "meaningfulActivityAt", "latestTurnStatusObservedAt", "latestTurnId", "pendingRequestObservedAt", "latestReadyEventSeq", "latestReadyEventAt", "thinking", "thinkingAt", "pendingBlockedCount", "runtimeActivityState", "runtimeActivityActiveCount", "runtimeActivityObservedAt", "runtimeActivityRevision", "active", "publisherGeneration", "publisherGenerationLastActiveAt", "unreadSince", "pendingActivationRequestId", "pendingActivationRequestedAt", "pendingActivationStatus", "pendingActivationFailureCode", "cloudCopyLeftAt", "currentStorageState", "acceptedThroughServerSeq", "materializationPublicationId", "materializedThroughSourceAt", "publishedThroughServerSeq", "ownerMetadata", "metadataLayoutVersion" FROM "Session";
DROP TABLE "Session";
ALTER TABLE "new_Session" RENAME TO "Session";
CREATE INDEX "Session_accountId_updatedAt_idx" ON "Session"("accountId", "updatedAt");
CREATE UNIQUE INDEX "Session_accountId_tag_key" ON "Session"("accountId", "tag");
CREATE INDEX "Session_accountId_archivedAt_idx" ON "Session"("accountId", "archivedAt");
CREATE INDEX "Session_lastActiveAt_updatedAt_idx" ON "Session"("lastActiveAt", "updatedAt");
CREATE INDEX "Session_accountId_meaningfulActivityAt_id_idx" ON "Session"("accountId", "meaningfulActivityAt", "id");
CREATE INDEX "Session_accountId_needsAttention_meaningfulActivityAt_id_idx" ON "Session"("accountId", "needsAttention", "meaningfulActivityAt", "id");
PRAGMA foreign_keys=ON;
-- ==== kept: 20260729102000_add_voice_conversation_grant_provenance/migration.sql (corrected for the upgrade)
-- Persist the quota grant classification after the pruneable lease is removed.
ALTER TABLE "VoiceConversation" ADD COLUMN "grantedBy" TEXT;
ALTER TABLE "VoiceConversation" ADD COLUMN "grantPeriodKey" TEXT;

-- Preserve exact known provenance for completed rows whose lease still exists.
-- Rows whose lease was already pruned remain NULL (legacy/unknown).
UPDATE "VoiceConversation"
SET "grantedBy" = (
    SELECT lease."grantedBy"
    FROM "VoiceSessionLease" AS lease
    WHERE lease."id" = "VoiceConversation"."leaseId"
),
"grantPeriodKey" = (
    SELECT lease."periodKey"
    FROM "VoiceSessionLease" AS lease
    WHERE lease."id" = "VoiceConversation"."leaseId"
)
WHERE (
      "grantedBy" IS NULL
      OR "grantPeriodKey" IS NULL
  )
  AND "leaseId" IS NOT NULL;
-- ==== kept: 20260731170000_expand_session_system_record_addresses/migration.sql (verbatim)
ALTER TABLE "SessionSystemRecord" ADD COLUMN "ownerKind" TEXT;
ALTER TABLE "SessionSystemRecord" ADD COLUMN "pluginId" TEXT;
ALTER TABLE "SessionSystemRecord" ADD COLUMN "namespaceAddressKey" BLOB;
ALTER TABLE "SessionSystemRecord" ADD COLUMN "recordAddressKey" BLOB;
ALTER TABLE "SessionSystemRecord" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
