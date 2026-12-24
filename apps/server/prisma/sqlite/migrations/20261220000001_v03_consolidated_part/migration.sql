-- ==== released rows
-- Rows a released 0.2 Home can hold and 0.3 does not take. The server is stopped, so nothing changes them meanwhile.

-- 0.2 cannot have a connected account like these. Refuse before the first change.
CREATE TEMPORARY TABLE "_ReleasedRowsUnknownAccount" ("ok" INTEGER NOT NULL
    CONSTRAINT "A connected account has a service or sign-in kind this version does not know. Nothing was changed. Remove that account in Happier 0.2, then start the upgrade again." CHECK ("ok" = 1));
INSERT INTO "_ReleasedRowsUnknownAccount" SELECT 0 WHERE EXISTS (
    SELECT 1 FROM "ServiceAccountToken" WHERE json_extract("metadata", '$.kind') NOT IN ('oauth', 'token')
    UNION ALL SELECT 1 FROM (SELECT "vendor" FROM "ServiceAccountToken" UNION SELECT "vendor" FROM "ConnectedServiceAuthGroup")
        WHERE "vendor" NOT IN ('openai-codex', 'openai', 'anthropic', 'claude-subscription', 'gemini', 'github', 'bitbucket', 'antigravity'));
DROP TABLE "_ReleasedRowsUnknownAccount";
CREATE TEMPORARY TABLE "_ReleasedRowsMismatch" ("ok" INTEGER NOT NULL
    CONSTRAINT "The connected accounts in this database do not fit together. Nothing was changed. Ask for help before you start the upgrade again." CHECK ("ok" = 1));
INSERT INTO "_ReleasedRowsMismatch" SELECT 0 WHERE EXISTS (
    SELECT 1 FROM "ConnectedServiceAuthGroupMember" member JOIN "ConnectedServiceAuthGroup" auth_group ON auth_group."id" = member."groupDbId"
    WHERE (member."accountId", member."vendor", member."groupId") <> (auth_group."accountId", auth_group."vendor", auth_group."groupId")
    UNION ALL SELECT 1 FROM "ConnectedServiceUsageSource" source WHERE NOT EXISTS (
        SELECT 1 FROM "ServiceAccountToken" credential WHERE credential."accountId" = source."accountId"
          AND credential."vendor" = source."serviceId" AND credential."profileId" = source."profileId"));
DROP TABLE "_ReleasedRowsMismatch";

-- A Run that had begun ends here. Runs that only wait, or were claimed without a start, stay and run after the upgrade.
UPDATE "AutomationRun" SET "state" = 'failed',
    "finishedAt" = CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER),
    "updatedAt" = CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER),
    "errorCode" = 'interrupted_by_update', "errorMessage" = 'Interrupted by the update to 0.3'
WHERE "state" = 'running' OR ("state" IN ('queued', 'claimed') AND (
    "startedAt" IS NOT NULL OR "finishedAt" IS NOT NULL
    OR "producedSessionId" IS NOT NULL OR "summaryCiphertext" IS NOT NULL
    OR EXISTS (SELECT 1 FROM "AutomationRunEvent" event WHERE event."runId" = "AutomationRun"."id" AND event."type" = 'run_started')));

-- Clearing connected accounts can leave a group on an account it lost. Choose the next one as 0.2 does.
UPDATE "ConnectedServiceAuthGroup" SET "activeProfileId" = (
    SELECT member."profileId" FROM "ConnectedServiceAuthGroupMember" member
    WHERE member."groupDbId" = "ConnectedServiceAuthGroup"."id" AND member."enabled"
    ORDER BY member."priority", member."profileId" LIMIT 1
) WHERE "activeProfileId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "ConnectedServiceAuthGroupMember" member
    WHERE member."groupDbId" = "ConnectedServiceAuthGroup"."id" AND member."profileId" = "ConnectedServiceAuthGroup"."activeProfileId"
);

-- A Session shared back to its owner carries a second key. The owner's own key counts.
UPDATE "SessionShare" SET "encryptedDataKey" = (
    SELECT session."dataEncryptionKey" FROM "Session" session WHERE session."id" = "SessionShare"."sessionId"
) WHERE "encryptedDataKey" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "Session" session WHERE session."id" = "SessionShare"."sessionId"
      AND session."accountId" = "SessionShare"."sharedWithUserId"
      AND session."dataEncryptionKey" <> "SessionShare"."encryptedDataKey"
);

-- ==== schema: prisma migrate diff (20260410103000_add_usage_event .. 20260713210000_add_session_subagent_custody)
-- AlterTable
ALTER TABLE "VoiceConversation" ADD COLUMN "providerConversationKey" TEXT;

-- AlterTable
ALTER TABLE "VoiceSessionLease" ADD COLUMN "providerBindingNonce" TEXT;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "providerConversationId" TEXT;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "providerConversationKey" TEXT;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "providerId" TEXT;

-- CreateTable
CREATE TABLE "AccountLiveActivityTarget" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "activityInstanceKey" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "activityName" TEXT NOT NULL,
    "targetIdentityHash" TEXT NOT NULL,
    "transportMode" TEXT NOT NULL,
    "bundleId" TEXT,
    "environment" TEXT,
    "tokenKind" TEXT NOT NULL,
    "rawTokenEncrypted" BLOB,
    "expoPushToken" TEXT,
    "clientServerUrl" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "endedAt" DATETIME,
    "lastPushedAt" DATETIME,
    "lastPayloadHash" TEXT,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastFailureCode" TEXT,
    "diagnostics" JSONB,
    FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SessionSubagentCustody" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "custodyKey" TEXT NOT NULL,
    "subagentId" TEXT NOT NULL,
    "subagentKey" TEXT NOT NULL,
    "groupId" TEXT,
    "status" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "content" JSONB NOT NULL,
    "terminalAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "pluginId" TEXT NOT NULL DEFAULT '__legacy_unscoped__',
    "contributionId" TEXT NOT NULL DEFAULT '__legacy_unscoped__',
    "immutableGenerationId" TEXT NOT NULL DEFAULT '__legacy_unscoped__',
    FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SessionSubagentCustodyReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "custodyKey" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "requestDigest" TEXT NOT NULL,
    "resultSubagentId" TEXT NOT NULL,
    "resultGroupId" TEXT,
    "resultStatus" TEXT NOT NULL,
    "resultRevision" INTEGER NOT NULL,
    "resultUpdatedAt" DATETIME NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pluginId" TEXT NOT NULL DEFAULT '__legacy_unscoped__',
    "contributionId" TEXT NOT NULL DEFAULT '__legacy_unscoped__',
    "immutableGenerationId" TEXT NOT NULL DEFAULT '__legacy_unscoped__',
    FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SessionSubagentCustodyRetiredGeneration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "immutableGenerationId" TEXT NOT NULL,
    "capacitySlot" INTEGER NOT NULL,
    "retiredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "UsageEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT,
    "observedAt" DATETIME NOT NULL,
    "agentId" TEXT NOT NULL,
    "backendMode" TEXT,
    "modelId" TEXT,
    "projectKey" TEXT,
    "workspaceId" TEXT,
    "machineId" TEXT,
    "source" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "externalKey" TEXT,
    "turnId" TEXT,
    "isCumulative" BOOLEAN NOT NULL DEFAULT false,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "reasoningTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "reportedCostUsd" REAL NOT NULL DEFAULT 0,
    "estimatedCostUsd" REAL NOT NULL DEFAULT 0,
    "invoiceCostUsd" REAL NOT NULL DEFAULT 0,
    "billingContext" TEXT,
    "costSource" TEXT,
    "idempotencyKey" TEXT,
    "costBreakdown" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "contextUsedTokens" INTEGER,
    "contextWindowTokens" INTEGER,
    "metadata" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "plugin_permission_grant_events" (
    "event_id" TEXT NOT NULL PRIMARY KEY,
    "account_id" TEXT NOT NULL,
    "plugin_id" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "scope_kind" TEXT NOT NULL,
    "scope_project_id" TEXT,
    "scope_workspace_id" TEXT,
    "subject_json" TEXT NOT NULL,
    "event_kind" TEXT NOT NULL,
    "actor_json" TEXT NOT NULL,
    "request_id" TEXT,
    "grant_id" TEXT,
    "previous_state_json" TEXT,
    "next_state_json" TEXT,
    "reason" TEXT,
    "created_at" BIGINT NOT NULL,
    "authority_kind" TEXT NOT NULL DEFAULT 'bundled',
    "authority_machine_id" TEXT,
    "authority_installation_id" TEXT,
    FOREIGN KEY ("account_id") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "plugin_permission_grant_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account_id" TEXT NOT NULL,
    "plugin_id" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "scope_kind" TEXT NOT NULL,
    "scope_project_id" TEXT,
    "scope_workspace_id" TEXT,
    "subject_json" TEXT NOT NULL,
    "requester_json" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "grant_id" TEXT,
    "created_by_user_id" TEXT,
    "decided_by_user_id" TEXT,
    "decided_at" BIGINT,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    "authority_kind" TEXT NOT NULL DEFAULT 'bundled',
    "authority_machine_id" TEXT,
    "authority_installation_id" TEXT,
    "active_identity_key" TEXT,
    FOREIGN KEY ("account_id") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "plugin_permission_grants" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account_id" TEXT NOT NULL,
    "plugin_id" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "scope_kind" TEXT NOT NULL,
    "scope_project_id" TEXT,
    "scope_workspace_id" TEXT,
    "subject_json" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "request_id" TEXT,
    "granted_by_user_id" TEXT NOT NULL,
    "granted_at" BIGINT NOT NULL,
    "revoked_by_user_id" TEXT,
    "revoked_at" BIGINT,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    "active_identity_key" TEXT,
    "authority_kind" TEXT NOT NULL DEFAULT 'bundled',
    "authority_machine_id" TEXT,
    "authority_installation_id" TEXT,
    FOREIGN KEY ("account_id") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "review_comment_events" (
    "event_id" TEXT NOT NULL PRIMARY KEY,
    "comment_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "event_kind" TEXT NOT NULL,
    "event_envelope_json" TEXT NOT NULL,
    "bulk_action_id" TEXT,
    "client_mutation_id" TEXT,
    "actor_json" TEXT NOT NULL,
    "author_device_id" TEXT,
    "client_lamport" BIGINT,
    "server_revision" INTEGER NOT NULL,
    "created_at" INTEGER NOT NULL,
    FOREIGN KEY ("comment_id") REFERENCES "review_comments" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("account_id") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "review_comments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "workspace_id" TEXT,
    "session_id" TEXT,
    "run_id" TEXT,
    "engine_id" TEXT,
    "finding_id" TEXT,
    "thread_id" TEXT NOT NULL,
    "parent_comment_id" TEXT,
    "state" TEXT NOT NULL,
    "flags_json" TEXT NOT NULL,
    "anchor_json" TEXT NOT NULL,
    "anchor_file_path" TEXT,
    "anchor_folder_path" TEXT,
    "snapshot_envelope_json" TEXT NOT NULL,
    "body_envelope_json" TEXT NOT NULL,
    "body_version" INTEGER NOT NULL,
    "author_json" TEXT NOT NULL,
    "edits_json" TEXT NOT NULL,
    "dispositions_json" TEXT NOT NULL,
    "evidence_json" TEXT,
    "transitions_json" TEXT NOT NULL,
    "fingerprint_json" TEXT,
    "linked_refs_json" TEXT,
    "suggested_fix_json" TEXT,
    "metadata_json" TEXT,
    "tombstone_json" TEXT,
    "create_client_mutation_id" TEXT,
    "create_request_fingerprint" TEXT,
    "server_revision" INTEGER NOT NULL,
    "created_at" BIGINT NOT NULL,
    "updated_at" BIGINT NOT NULL,
    FOREIGN KEY ("account_id") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AccountLiveActivityTarget_accountId_transportMode_endedAt_idx" ON "AccountLiveActivityTarget"("accountId" ASC, "transportMode" ASC, "endedAt" ASC);

-- CreateIndex
CREATE INDEX "AccountLiveActivityTarget_lookup_active_idx" ON "AccountLiveActivityTarget"("accountId" ASC, "serverId" ASC, "sessionId" ASC, "activityName" ASC, "endedAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountLiveActivityTarget_accountId_targetIdentityHash_key" ON "AccountLiveActivityTarget"("accountId" ASC, "targetIdentityHash" ASC);

-- CreateIndex
CREATE INDEX "SubagentCustody_generation_retirement_idx" ON "SessionSubagentCustody"("accountId" ASC, "pluginId" ASC, "immutableGenerationId" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustody_sessionId_idx" ON "SessionSubagentCustody"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustody_scope_list_idx" ON "SessionSubagentCustody"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "subagentKey" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustody_scope_subagent_key" ON "SessionSubagentCustody"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "subagentKey" ASC);

-- CreateIndex
CREATE INDEX "SubagentCustodyReceipt_generation_retirement_idx" ON "SessionSubagentCustodyReceipt"("accountId" ASC, "pluginId" ASC, "immutableGenerationId" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustodyReceipt_sessionId_idx" ON "SessionSubagentCustodyReceipt"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustodyReceipt_expiresAt_idx" ON "SessionSubagentCustodyReceipt"("expiresAt" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustodyReceipt_scope_expiry_idx" ON "SessionSubagentCustodyReceipt"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "expiresAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyReceipt_scope_operation_key" ON "SessionSubagentCustodyReceipt"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "operationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyRetiredGeneration_capacity_slot_key" ON "SessionSubagentCustodyRetiredGeneration"("accountId" ASC, "capacitySlot" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyRetiredGeneration_key" ON "SessionSubagentCustodyRetiredGeneration"("accountId" ASC, "pluginId" ASC, "immutableGenerationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "UsageEvent_idempotencyKey_key" ON "UsageEvent"("idempotencyKey" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_sessionId_source_externalKey_idx" ON "UsageEvent"("accountId" ASC, "sessionId" ASC, "source" ASC, "externalKey" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_source_observedAt_idx" ON "UsageEvent"("accountId" ASC, "source" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_workspaceId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "workspaceId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_projectKey_observedAt_idx" ON "UsageEvent"("accountId" ASC, "projectKey" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_modelId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "modelId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_agentId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "agentId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_sessionId_observedAt_idx" ON "UsageEvent"("sessionId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_events_grant_idx" ON "plugin_permission_grant_events"("account_id" ASC, "grant_id" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_events_request_idx" ON "plugin_permission_grant_events"("account_id" ASC, "request_id" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_events_kind_idx" ON "plugin_permission_grant_events"("account_id" ASC, "plugin_id" ASC, "capability" ASC, "event_kind" ASC, "created_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "plugin_permission_requests_active_identity_key" ON "plugin_permission_grant_requests"("account_id" ASC, "active_identity_key" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_requests_scope_idx" ON "plugin_permission_grant_requests"("account_id" ASC, "plugin_id" ASC, "capability" ASC, "scope_kind" ASC, "scope_project_id" ASC, "scope_workspace_id" ASC, "authority_kind" ASC, "authority_machine_id" ASC, "authority_installation_id" ASC, "status" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_requests_grant_idx" ON "plugin_permission_grant_requests"("account_id" ASC, "grant_id" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_grants_scope_idx" ON "plugin_permission_grants"("account_id" ASC, "plugin_id" ASC, "capability" ASC, "scope_kind" ASC, "scope_project_id" ASC, "scope_workspace_id" ASC, "authority_kind" ASC, "authority_machine_id" ASC, "authority_installation_id" ASC, "status" ASC, "updated_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "plugin_permission_grants_active_identity_key" ON "plugin_permission_grants"("account_id" ASC, "active_identity_key" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_grants_request_idx" ON "plugin_permission_grants"("account_id" ASC, "request_id" ASC);

-- CreateIndex
CREATE INDEX "review_comment_events_account_project_idx" ON "review_comment_events"("account_id" ASC, "project_id" ASC, "created_at" ASC);

-- CreateIndex
CREATE INDEX "review_comment_events_comment_idx" ON "review_comment_events"("comment_id" ASC, "server_revision" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "review_comments_account_create_mutation_key" ON "review_comments"("account_id" ASC, "create_client_mutation_id" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_file_idx" ON "review_comments"("project_id" ASC, "anchor_file_path" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_engine_idx" ON "review_comments"("project_id" ASC, "engine_id" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_run_idx" ON "review_comments"("project_id" ASC, "run_id" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_state_idx" ON "review_comments"("project_id" ASC, "state" ASC, "updated_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "VoiceConversation_providerId_providerConversationKey_key" ON "VoiceConversation"("providerId" ASC, "providerConversationKey" ASC);

-- CreateIndex
CREATE INDEX "VoiceSessionLease_provider_binding_key_lookup_idx" ON "VoiceSessionLease"("accountId" ASC, "providerId" ASC, "providerConversationKey" ASC);

-- CreateIndex
CREATE INDEX "VoiceSessionLease_provider_binding_lookup_idx" ON "VoiceSessionLease"("accountId" ASC, "providerId" ASC, "providerConversationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "VoiceSessionLease_providerBindingNonce_key" ON "VoiceSessionLease"("providerBindingNonce" ASC);
-- ==== kept: 20260723150000_add_external_session_publication_authority/migration.sql (verbatim)
ALTER TABLE "Session" ADD COLUMN "currentStorageState" TEXT NOT NULL DEFAULT 'hosted';
ALTER TABLE "Session" ADD COLUMN "acceptedThroughServerSeq" INTEGER;
ALTER TABLE "Session" ADD COLUMN "materializationPublicationId" TEXT;
ALTER TABLE "Session" ADD COLUMN "materializedThroughSourceAt" BIGINT;
ALTER TABLE "Session" ADD COLUMN "publishedThroughServerSeq" INTEGER;

-- Predecessor direct External Session rows were created before any
-- server-readable publication authority existed, so nothing proves their
-- server transcript is the complete conversation. Inheriting the `hosted`
-- default would make them unbounded and shareable. They fail closed at
-- `legacy_external_unknown` until the owner machine reconciles them; the
-- message count is deliberately not consulted, because a partial import is
-- exactly the row that looks non-empty. Ordinary Sessions keep `hosted`.
-- GLOB is used instead of LIKE because SQLite's LIKE is ASCII-case-insensitive.
UPDATE "Session"
SET "currentStorageState" = 'legacy_external_unknown'
WHERE "tag" GLOB 'direct:v1:*';
