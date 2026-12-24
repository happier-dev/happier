-- happier:postgres-rollback-witness AccountLiveActivityTarget
-- ==== released rows
-- Rows a released 0.2 Home can hold and 0.3 does not take. The server is stopped, so nothing changes them meanwhile.

-- 0.2 cannot have a connected account like these. Refuse before the first change.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "ServiceAccountToken" WHERE "metadata"->>'kind' NOT IN ('oauth', 'token')
        UNION ALL SELECT 1 FROM (SELECT "vendor" FROM "ServiceAccountToken" UNION SELECT "vendor" FROM "ConnectedServiceAuthGroup") used
            WHERE "vendor" NOT IN ('openai-codex', 'openai', 'anthropic', 'claude-subscription', 'gemini', 'github', 'bitbucket', 'antigravity')
    ) THEN
        RAISE EXCEPTION 'A connected account has a service or sign-in kind this version does not know. Nothing was changed. Remove that account in Happier 0.2, then start the upgrade again.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "ConnectedServiceAuthGroupMember" member JOIN "ConnectedServiceAuthGroup" auth_group ON auth_group."id" = member."groupDbId"
        WHERE (member."accountId", member."vendor", member."groupId") <> (auth_group."accountId", auth_group."vendor", auth_group."groupId")
        UNION ALL SELECT 1 FROM "ConnectedServiceUsageSource" source WHERE NOT EXISTS (
            SELECT 1 FROM "ServiceAccountToken" credential WHERE credential."accountId" = source."accountId"
              AND credential."vendor" = source."serviceId" AND credential."profileId" = source."profileId")
    ) THEN
        RAISE EXCEPTION 'The connected accounts in this database do not fit together. Nothing was changed. Ask for help before you start the upgrade again.';
    END IF;
END $$;

-- A Run that had begun ends here. Runs that only wait, or were claimed without a start, stay and run after the upgrade.
UPDATE "AutomationRun" SET "state" = 'failed', "finishedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP,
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
UPDATE "SessionShare" share SET "encryptedDataKey" = session."dataEncryptionKey" FROM "Session" session
WHERE session."id" = share."sessionId" AND session."accountId" = share."sharedWithUserId"
  AND share."encryptedDataKey" IS NOT NULL AND session."dataEncryptionKey" <> share."encryptedDataKey";

-- ==== schema: prisma migrate diff (20260410103000_add_usage_event .. 20260713210000_add_session_subagent_custody)
-- AlterTable
ALTER TABLE "VoiceConversation" ADD COLUMN     "providerConversationKey" TEXT;

-- AlterTable
ALTER TABLE "VoiceSessionLease" ADD COLUMN     "providerBindingNonce" TEXT,
ADD COLUMN     "providerConversationId" TEXT,
ADD COLUMN     "providerConversationKey" TEXT,
ADD COLUMN     "providerId" TEXT;

-- CreateTable
CREATE TABLE "AccountLiveActivityTarget" (
    "id" TEXT NOT NULL,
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
    "rawTokenEncrypted" BYTEA,
    "expoPushToken" TEXT,
    "clientServerUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "lastPushedAt" TIMESTAMP(3),
    "lastPayloadHash" TEXT,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastFailureCode" TEXT,
    "diagnostics" JSONB,

    CONSTRAINT "AccountLiveActivityTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionSubagentCustody" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "custodyKey" TEXT NOT NULL,
    "subagentId" TEXT NOT NULL,
    "subagentKey" TEXT NOT NULL,
    "groupId" TEXT,
    "status" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "content" JSONB NOT NULL,
    "terminalAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "pluginId" TEXT NOT NULL,
    "contributionId" TEXT NOT NULL,
    "immutableGenerationId" TEXT NOT NULL,

    CONSTRAINT "SessionSubagentCustody_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionSubagentCustodyReceipt" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "custodyKey" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "requestDigest" TEXT NOT NULL,
    "resultSubagentId" TEXT NOT NULL,
    "resultGroupId" TEXT,
    "resultStatus" TEXT NOT NULL,
    "resultRevision" INTEGER NOT NULL,
    "resultUpdatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pluginId" TEXT NOT NULL,
    "contributionId" TEXT NOT NULL,
    "immutableGenerationId" TEXT NOT NULL,

    CONSTRAINT "SessionSubagentCustodyReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionSubagentCustodyRetiredGeneration" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "immutableGenerationId" TEXT NOT NULL,
    "capacitySlot" INTEGER NOT NULL,
    "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionSubagentCustodyRetiredGeneration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageEvent" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL,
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
    "reportedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimatedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "invoiceCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "billingContext" TEXT,
    "costSource" TEXT,
    "idempotencyKey" TEXT,
    "costBreakdown" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "contextUsedTokens" INTEGER,
    "contextWindowTokens" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plugin_permission_grant_events" (
    "event_id" TEXT NOT NULL,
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

    CONSTRAINT "plugin_permission_grant_events_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "plugin_permission_grant_requests" (
    "id" TEXT NOT NULL,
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

    CONSTRAINT "plugin_permission_grant_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plugin_permission_grants" (
    "id" TEXT NOT NULL,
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

    CONSTRAINT "plugin_permission_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_comment_events" (
    "event_id" TEXT NOT NULL,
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
    "created_at" BIGINT NOT NULL,

    CONSTRAINT "review_comment_events_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "review_comments" (
    "id" TEXT NOT NULL,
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

    CONSTRAINT "review_comments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountLiveActivityTarget_accountId_targetIdentityHash_key" ON "AccountLiveActivityTarget"("accountId" ASC, "targetIdentityHash" ASC);

-- CreateIndex
CREATE INDEX "AccountLiveActivityTarget_accountId_transportMode_endedAt_idx" ON "AccountLiveActivityTarget"("accountId" ASC, "transportMode" ASC, "endedAt" ASC);

-- CreateIndex
CREATE INDEX "AccountLiveActivityTarget_lookup_active_idx" ON "AccountLiveActivityTarget"("accountId" ASC, "serverId" ASC, "sessionId" ASC, "activityName" ASC, "endedAt" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustody_scope_list_idx" ON "SessionSubagentCustody"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "subagentKey" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustody_sessionId_idx" ON "SessionSubagentCustody"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "SubagentCustody_generation_retirement_idx" ON "SessionSubagentCustody"("accountId" ASC, "pluginId" ASC, "immutableGenerationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustody_scope_subagent_key" ON "SessionSubagentCustody"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "subagentKey" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustodyReceipt_expiresAt_idx" ON "SessionSubagentCustodyReceipt"("expiresAt" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustodyReceipt_scope_expiry_idx" ON "SessionSubagentCustodyReceipt"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "expiresAt" ASC);

-- CreateIndex
CREATE INDEX "SessionSubagentCustodyReceipt_sessionId_idx" ON "SessionSubagentCustodyReceipt"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "SubagentCustodyReceipt_generation_retirement_idx" ON "SessionSubagentCustodyReceipt"("accountId" ASC, "pluginId" ASC, "immutableGenerationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyReceipt_scope_operation_key" ON "SessionSubagentCustodyReceipt"("accountId" ASC, "sessionId" ASC, "custodyKey" ASC, "operationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyRetiredGeneration_capacity_slot_key" ON "SessionSubagentCustodyRetiredGeneration"("accountId" ASC, "capacitySlot" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyRetiredGeneration_key" ON "SessionSubagentCustodyRetiredGeneration"("accountId" ASC, "pluginId" ASC, "immutableGenerationId" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_agentId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "agentId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_modelId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "modelId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_projectKey_observedAt_idx" ON "UsageEvent"("accountId" ASC, "projectKey" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_sessionId_source_externalKey_idx" ON "UsageEvent"("accountId" ASC, "sessionId" ASC, "source" ASC, "externalKey" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_source_observedAt_idx" ON "UsageEvent"("accountId" ASC, "source" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_accountId_workspaceId_observedAt_idx" ON "UsageEvent"("accountId" ASC, "workspaceId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "UsageEvent_idempotencyKey_key" ON "UsageEvent"("idempotencyKey" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_sessionId_observedAt_idx" ON "UsageEvent"("sessionId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_events_grant_idx" ON "plugin_permission_grant_events"("account_id" ASC, "grant_id" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_events_kind_idx" ON "plugin_permission_grant_events"("account_id" ASC, "plugin_id" ASC, "capability" ASC, "event_kind" ASC, "created_at" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_events_request_idx" ON "plugin_permission_grant_events"("account_id" ASC, "request_id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "plugin_permission_requests_active_identity_key" ON "plugin_permission_grant_requests"("account_id" ASC, "active_identity_key" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_requests_grant_idx" ON "plugin_permission_grant_requests"("account_id" ASC, "grant_id" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_requests_scope_idx" ON "plugin_permission_grant_requests"("account_id" ASC, "plugin_id" ASC, "capability" ASC, "scope_kind" ASC, "scope_project_id" ASC, "scope_workspace_id" ASC, "authority_kind" ASC, "authority_machine_id" ASC, "authority_installation_id" ASC, "status" ASC, "updated_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "plugin_permission_grants_active_identity_key" ON "plugin_permission_grants"("account_id" ASC, "active_identity_key" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_grants_request_idx" ON "plugin_permission_grants"("account_id" ASC, "request_id" ASC);

-- CreateIndex
CREATE INDEX "plugin_permission_grants_scope_idx" ON "plugin_permission_grants"("account_id" ASC, "plugin_id" ASC, "capability" ASC, "scope_kind" ASC, "scope_project_id" ASC, "scope_workspace_id" ASC, "authority_kind" ASC, "authority_machine_id" ASC, "authority_installation_id" ASC, "status" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "review_comment_events_account_project_idx" ON "review_comment_events"("account_id" ASC, "project_id" ASC, "created_at" ASC);

-- CreateIndex
CREATE INDEX "review_comment_events_comment_idx" ON "review_comment_events"("comment_id" ASC, "server_revision" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "review_comments_account_create_mutation_key" ON "review_comments"("account_id" ASC, "create_client_mutation_id" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_engine_idx" ON "review_comments"("project_id" ASC, "engine_id" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_file_idx" ON "review_comments"("project_id" ASC, "anchor_file_path" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_run_idx" ON "review_comments"("project_id" ASC, "run_id" ASC, "updated_at" ASC);

-- CreateIndex
CREATE INDEX "review_comments_project_state_idx" ON "review_comments"("project_id" ASC, "state" ASC, "updated_at" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "VoiceConversation_providerId_providerConversationKey_key" ON "VoiceConversation"("providerId" ASC, "providerConversationKey" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "VoiceSessionLease_providerBindingNonce_key" ON "VoiceSessionLease"("providerBindingNonce" ASC);

-- CreateIndex
CREATE INDEX "VoiceSessionLease_provider_binding_key_lookup_idx" ON "VoiceSessionLease"("accountId" ASC, "providerId" ASC, "providerConversationKey" ASC);

-- CreateIndex
CREATE INDEX "VoiceSessionLease_provider_binding_lookup_idx" ON "VoiceSessionLease"("accountId" ASC, "providerId" ASC, "providerConversationId" ASC);

-- AddForeignKey
ALTER TABLE "AccountLiveActivityTarget" ADD CONSTRAINT "AccountLiveActivityTarget_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSubagentCustody" ADD CONSTRAINT "SessionSubagentCustody_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSubagentCustody" ADD CONSTRAINT "SessionSubagentCustody_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSubagentCustodyReceipt" ADD CONSTRAINT "SessionSubagentCustodyReceipt_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSubagentCustodyReceipt" ADD CONSTRAINT "SessionSubagentCustodyReceipt_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSubagentCustodyRetiredGeneration" ADD CONSTRAINT "SessionSubagentCustodyRetiredGeneration_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plugin_permission_grant_events" ADD CONSTRAINT "plugin_permission_grant_events_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plugin_permission_grant_requests" ADD CONSTRAINT "plugin_permission_grant_requests_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plugin_permission_grants" ADD CONSTRAINT "plugin_permission_grants_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comment_events" ADD CONSTRAINT "review_comment_events_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comment_events" ADD CONSTRAINT "review_comment_events_comment_id_fkey" FOREIGN KEY ("comment_id") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260410103000_add_usage_event .. 20260713210000_add_session_subagent_custody)
ALTER TABLE "SessionSubagentCustody" ALTER COLUMN "contributionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustody" ALTER COLUMN "custodyKey" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustody" ALTER COLUMN "immutableGenerationId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustody" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustody" ALTER COLUMN "subagentKey" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyReceipt" ALTER COLUMN "contributionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyReceipt" ALTER COLUMN "custodyKey" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyReceipt" ALTER COLUMN "immutableGenerationId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyReceipt" ALTER COLUMN "operationId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyReceipt" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyRetiredGeneration" ALTER COLUMN "immutableGenerationId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyRetiredGeneration" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
-- ==== kept: 20260723150000_add_external_session_publication_authority/migration.sql (verbatim)
ALTER TABLE "Session"
    ADD COLUMN "currentStorageState" TEXT NOT NULL DEFAULT 'hosted',
    ADD COLUMN "acceptedThroughServerSeq" INTEGER,
    ADD COLUMN "materializationPublicationId" TEXT,
    ADD COLUMN "materializedThroughSourceAt" BIGINT,
    ADD COLUMN "publishedThroughServerSeq" INTEGER;

-- Predecessor direct External Session rows were created before any
-- server-readable publication authority existed, so nothing proves their
-- server transcript is the complete conversation. Inheriting the `hosted`
-- default would make them unbounded and shareable. They fail closed at
-- `legacy_external_unknown` until the owner machine reconciles them; the
-- message count is deliberately not consulted, because a partial import is
-- exactly the row that looks non-empty. Ordinary Sessions keep `hosted`.
UPDATE "Session"
SET "currentStorageState" = 'legacy_external_unknown'
WHERE "tag" COLLATE "C" LIKE 'direct:v1:%';
-- ==== kept: 20260725100000_activate_qualified_connected_accounts_v4/migration.sql (corrected for the upgrade)
-- Prepare the existing Connected Services rows for canonical qualified identity.
-- Every qualified column is nullable in this expand step. The activation migration
-- backfills them, proves collision freedom through the unique indexes below, and
-- only then makes the canonical identity columns required.

ALTER TABLE "ServiceAccountToken"
    ADD COLUMN "service_plugin_id" TEXT,
    ADD COLUMN "service_local_id" TEXT,
    ADD COLUMN "qualified_service_digest" TEXT,
    ADD COLUMN "connected_account_id" TEXT,
    ADD COLUMN "qualified_identity_digest" TEXT,
    ADD COLUMN "authentication_mode_id" TEXT,
    ADD COLUMN "configuration_revision" TEXT,
    ADD COLUMN "configuration_content" BYTEA;

ALTER TABLE "ServiceAccountToken"
    ADD CONSTRAINT "sat_configuration_sidecar_pair_check"
    CHECK (("configuration_revision" IS NULL) = ("configuration_content" IS NULL));

CREATE UNIQUE INDEX "sat_qualified_identity_key"
ON "ServiceAccountToken"("accountId", "qualified_identity_digest");

ALTER TABLE "ConnectedServiceAuthGroup"
    ADD COLUMN "service_plugin_id" TEXT,
    ADD COLUMN "service_local_id" TEXT,
    ADD COLUMN "qualified_service_digest" TEXT,
    ADD COLUMN "qualified_group_digest" TEXT,
    ADD COLUMN "active_connected_account_id" TEXT;

CREATE UNIQUE INDEX "csag_qualified_group_key"
ON "ConnectedServiceAuthGroup"("accountId", "qualified_group_digest");

ALTER TABLE "ConnectedServiceAuthGroupMember"
    ADD COLUMN "credential_id" TEXT,
    ADD COLUMN "qualified_service_digest" TEXT,
    ADD COLUMN "qualified_group_digest" TEXT,
    ADD COLUMN "qualified_identity_digest" TEXT;

CREATE UNIQUE INDEX "csagm_group_credential_key"
ON "ConnectedServiceAuthGroupMember"("groupDbId", "credential_id");

ALTER TABLE "ConnectedServiceUsageSource"
    ADD COLUMN "service_plugin_id" TEXT,
    ADD COLUMN "service_local_id" TEXT,
    ADD COLUMN "qualified_service_digest" TEXT,
    ADD COLUMN "connected_account_id" TEXT,
    ADD COLUMN "qualified_identity_digest" TEXT,
    ADD COLUMN "credential_id" TEXT;

-- The qualified projection was never a runtime owner. Its unique legacy and
-- qualified keys are retained through prepare as collision evidence only; no
-- credential, configuration, group, or usage writer reads it.


-- Activate exact qualified identity across credential, group, member, and usage
-- rows. PostgreSQL's built-in sha256 hashes the exact JSON.stringify byte form
-- used by the server identity codec. The frozen map combines five 0.2.1 services,
-- prospective Remote GitHub, and evolved-Dev Bitbucket compatibility.

CREATE TEMPORARY TABLE "_QualifiedLegacyServiceMap" (
    "serviceId" TEXT PRIMARY KEY, "pluginId" TEXT NOT NULL, "localId" TEXT NOT NULL,
    "serviceDigest" TEXT NOT NULL, "defaultModeId" TEXT NOT NULL,
    "oauthModeId" TEXT, "tokenModeId" TEXT
) ON COMMIT DROP;
INSERT INTO "_QualifiedLegacyServiceMap" VALUES
    ('openai-codex', 'happier.agent.codex', 'openai-codex', 'a8d53eff624b4a3b71570b0367fc4738a8ea4dc5f3018bbc501f281dad087bea', 'oauth', 'oauth', 'legacy-token-unsupported'),
    ('openai', 'happier.voice.openai', 'openai', 'ec3a0fd63cbee7f50c3e2977fc882d6183379e6392b5d51b3efa390cc53f7c9b', 'api-key', 'legacy-oauth-unsupported', 'api-key'),
    ('anthropic', 'happier.agent.claude', 'anthropic', '749d2df955d1d61572285abffa1d2324101c1433c355946eba65bb121a63987a', 'api-key', 'legacy-oauth-unsupported', 'api-key'),
    ('claude-subscription', 'happier.agent.claude', 'claude-subscription', '40a8a0ad2615b95f046a13632ac3d0aae5da32ef634dd11053ecad6e1884675e', 'setup-token', 'oauth', 'setup-token'),
    ('gemini', 'happier.agent.gemini', 'gemini-account', '38b3ec1a4e87b7ce2a5bd41838eb0e5155170df35d937709d8db4836442f9e23', 'api-key', 'legacy-oauth-unsupported', 'api-key'),
    ('github', 'happier.scm.forge.github', 'github-account', 'bafdd80f57f752d0867fef33b99a3750286f07a2c2dc4896c3b7f7bb7c707ebd', 'fine-grained-pat', 'legacy-oauth-unsupported', 'fine-grained-pat'),
    ('bitbucket', 'happier.scm.forge.bitbucket', 'bitbucket-account', '4b276e5f5b66a036ede597b0926d7f7991772bfe891698b76fd7be0e52fa2616', 'manual', 'legacy-oauth-unsupported', 'manual'),
    ('antigravity', 'happier.agent.antigravity', 'antigravity-account', '1e3efca62a3732d77c8707f4cca89a6fa6c6dfddc975f8ad382edf931c4f0467', 'oauth-personal', 'oauth-personal', 'legacy-token-unsupported');

UPDATE "ServiceAccountToken" credential SET
    "service_plugin_id" = mapping."pluginId",
    "service_local_id" = mapping."localId",
    "qualified_service_digest" = mapping."serviceDigest",
    "connected_account_id" = credential."profileId",
    "qualified_identity_digest" = encode(sha256(convert_to(
        '["account",' || to_json(mapping."pluginId")::text || ',' ||
        to_json(mapping."localId")::text || ',' || to_json(credential."profileId")::text || ']',
        'UTF8'
    )), 'hex'),
    "authentication_mode_id" = CASE credential."metadata"->>'kind'
        WHEN 'oauth' THEN mapping."oauthModeId"
        WHEN 'token' THEN mapping."tokenModeId"
        ELSE mapping."defaultModeId"
    END
FROM "_QualifiedLegacyServiceMap" mapping
WHERE mapping."serviceId" = credential."vendor";

UPDATE "ConnectedServiceAuthGroup" auth_group SET
    "service_plugin_id" = mapping."pluginId",
    "service_local_id" = mapping."localId",
    "qualified_service_digest" = mapping."serviceDigest",
    "qualified_group_digest" = encode(sha256(convert_to(
        '["group",' || to_json(mapping."pluginId")::text || ',' ||
        to_json(mapping."localId")::text || ',' || to_json(auth_group."groupId")::text || ']',
        'UTF8'
    )), 'hex'),
    "active_connected_account_id" = auth_group."activeProfileId"
FROM "_QualifiedLegacyServiceMap" mapping
WHERE mapping."serviceId" = auth_group."vendor";

UPDATE "ConnectedServiceAuthGroupMember" member SET
    "credential_id" = credential."id",
    "qualified_service_digest" = credential."qualified_service_digest",
    "qualified_group_digest" = auth_group."qualified_group_digest",
    "qualified_identity_digest" = credential."qualified_identity_digest"
FROM "ConnectedServiceAuthGroup" auth_group, "ServiceAccountToken" credential
WHERE auth_group."id" = member."groupDbId"
  AND credential."accountId" = member."accountId"
  AND credential."vendor" = member."vendor"
  AND credential."profileId" = member."profileId";

UPDATE "ConnectedServiceUsageSource" source SET
    "service_plugin_id" = credential."service_plugin_id",
    "service_local_id" = credential."service_local_id",
    "qualified_service_digest" = credential."qualified_service_digest",
    "connected_account_id" = credential."connected_account_id",
    "qualified_identity_digest" = credential."qualified_identity_digest",
    "credential_id" = credential."id"
FROM "ServiceAccountToken" credential
WHERE credential."accountId" = source."accountId"
  AND credential."vendor" = source."serviceId"
  AND credential."profileId" = source."profileId";

ALTER TABLE "ServiceAccountToken"
  ALTER COLUMN "vendor" DROP NOT NULL,
  ALTER COLUMN "profileId" DROP DEFAULT,
  ALTER COLUMN "profileId" DROP NOT NULL,
  ALTER COLUMN "service_plugin_id" SET NOT NULL,
  ALTER COLUMN "service_local_id" SET NOT NULL,
  ALTER COLUMN "qualified_service_digest" SET NOT NULL,
  ALTER COLUMN "connected_account_id" SET NOT NULL,
  ALTER COLUMN "qualified_identity_digest" SET NOT NULL,
  ALTER COLUMN "authentication_mode_id" SET NOT NULL;
CREATE UNIQUE INDEX "sat_qualified_credential_fkey" ON "ServiceAccountToken"("accountId","qualified_service_digest","qualified_identity_digest","id");

ALTER TABLE "ConnectedServiceAuthGroup"
  ALTER COLUMN "vendor" DROP NOT NULL,
  ALTER COLUMN "service_plugin_id" SET NOT NULL,
  ALTER COLUMN "service_local_id" SET NOT NULL,
  ALTER COLUMN "qualified_service_digest" SET NOT NULL,
  ALTER COLUMN "qualified_group_digest" SET NOT NULL;
CREATE UNIQUE INDEX "csag_qualified_group_fkey" ON "ConnectedServiceAuthGroup"("accountId","qualified_service_digest","qualified_group_digest","id");

ALTER TABLE "ConnectedServiceAuthGroupMember"
  DROP CONSTRAINT "ConnectedServiceAuthGroupMember_groupDbId_fkey",
  DROP CONSTRAINT "ConnectedServiceAuthGroupMember_accountId_vendor_profileId_fkey",
  ALTER COLUMN "vendor" DROP NOT NULL,
  ALTER COLUMN "groupId" DROP NOT NULL,
  ALTER COLUMN "profileId" DROP NOT NULL,
  ALTER COLUMN "credential_id" SET NOT NULL,
  ALTER COLUMN "qualified_service_digest" SET NOT NULL,
  ALTER COLUMN "qualified_group_digest" SET NOT NULL,
  ALTER COLUMN "qualified_identity_digest" SET NOT NULL,
  ADD CONSTRAINT "csagm_group_fkey" FOREIGN KEY ("accountId","qualified_service_digest","qualified_group_digest","groupDbId")
    REFERENCES "ConnectedServiceAuthGroup"("accountId","qualified_service_digest","qualified_group_digest","id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "csagm_credential_fkey" FOREIGN KEY ("accountId","qualified_service_digest","qualified_identity_digest","credential_id")
    REFERENCES "ServiceAccountToken"("accountId","qualified_service_digest","qualified_identity_digest","id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX "ConnectedServiceAuthGroupMember_accountId_vendor_profileId_idx";
CREATE INDEX "ConnectedServiceAuthGroupMember_credential_id_idx"
  ON "ConnectedServiceAuthGroupMember"("credential_id");

ALTER TABLE "ConnectedServiceUsageSource"
  ALTER COLUMN "serviceId" DROP NOT NULL,
  ALTER COLUMN "profileId" DROP NOT NULL,
  ALTER COLUMN "service_plugin_id" SET NOT NULL,
  ALTER COLUMN "service_local_id" SET NOT NULL,
  ALTER COLUMN "qualified_service_digest" SET NOT NULL,
  ALTER COLUMN "connected_account_id" SET NOT NULL,
  ALTER COLUMN "qualified_identity_digest" SET NOT NULL,
  ALTER COLUMN "credential_id" SET NOT NULL,
  ADD CONSTRAINT "csus_credential_fkey" FOREIGN KEY ("accountId","qualified_service_digest","qualified_identity_digest","credential_id")
    REFERENCES "ServiceAccountToken"("accountId","qualified_service_digest","qualified_identity_digest","id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20260725110000_reconcile_predecessor_migration_lineage/migration.sql (verbatim)
-- Preserve the remote-dev migration ledger and move its physical schema to the
-- current canonical names through an append-only transition.

-- The supported 0.2 predecessor dropped this released compatibility table,
-- while 0.3 still reads it until each service/profile is replaced or deleted.
-- Recreate only the missing storage; an existing table and its rows stay intact.
CREATE TABLE IF NOT EXISTS "ServiceAccountQuotaSnapshot" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "profileId" TEXT NOT NULL DEFAULT 'default',
    "snapshot" BYTEA NOT NULL,
    "status" TEXT,
    "fetchedAt" TIMESTAMP(3),
    "staleAfterMs" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceAccountQuotaSnapshot_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ServiceAccountQuotaSnapshot_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "ServiceAccountQuotaSnapshot_accountId_vendor_profileId_key"
ON "ServiceAccountQuotaSnapshot"("accountId", "vendor", "profileId");

CREATE INDEX IF NOT EXISTS "ServiceAccountQuotaSnapshot_accountId_idx"
ON "ServiceAccountQuotaSnapshot"("accountId");

ALTER TABLE "SessionTurn" RENAME COLUMN "provider" TO "agentId";
ALTER TABLE "SessionTurn" RENAME COLUMN "providerTurnId" TO "agentTurnId";
ALTER TABLE "SessionTurn" RENAME COLUMN "providerRollbackOrdinal" TO "agentRollbackOrdinal";

ALTER INDEX "SessionTurn_sessionId_provider_providerTurnId_idx"
RENAME TO "SessionTurn_sessionId_agentId_agentTurnId_idx";

ALTER INDEX "ssr_account_session_kind_updated_id_idx"
RENAME TO "SessionSystemRecord_account_kind_updated_idx";

ALTER TABLE "ConnectedServiceUsageSource"
RENAME CONSTRAINT "csus_paur_fkey" TO "csus_record_fkey";

ALTER INDEX "paur_identity_key" RENAME TO "paur_scope_key";
ALTER INDEX "csus_paur_idx" RENAME TO "csus_record_idx";
-- ==== schema: prisma migrate diff (20260727140000_add_session_metadata_privacy_envelope .. 20260727140000_add_session_metadata_privacy_envelope)
-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "metadataLayoutVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "ownerMetadata" TEXT;
-- ==== kept: 20260729102000_add_voice_conversation_grant_provenance/migration.sql (corrected for the upgrade)
-- Persist the quota grant classification after the pruneable lease is removed.
ALTER TABLE "VoiceConversation"
ADD COLUMN "grantedBy" TEXT,
ADD COLUMN "grantPeriodKey" TEXT;

-- Preserve exact known provenance for completed rows whose lease still exists.
-- Rows whose lease was already pruned remain NULL (legacy/unknown).
UPDATE "VoiceConversation" AS conversation
SET "grantedBy" = COALESCE(conversation."grantedBy", lease."grantedBy"),
    "grantPeriodKey" = COALESCE(conversation."grantPeriodKey", lease."periodKey")
FROM "VoiceSessionLease" AS lease
WHERE conversation."leaseId" = lease."id"
  AND (
      conversation."grantedBy" IS NULL
      OR conversation."grantPeriodKey" IS NULL
  );
-- ==== kept: 20260731170000_expand_session_system_record_addresses/migration.sql (verbatim)
ALTER TABLE "SessionSystemRecord"
ADD COLUMN "ownerKind" TEXT,
ADD COLUMN "pluginId" TEXT,
ADD COLUMN "namespaceAddressKey" BYTEA,
ADD COLUMN "recordAddressKey" BYTEA,
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "SessionSystemRecord"
ADD CONSTRAINT "SessionSystemRecord_ownerKind_check"
CHECK ("ownerKind" IS NULL OR "ownerKind" IN ('host', 'plugin'));

ALTER TABLE "SessionSystemRecord"
ADD CONSTRAINT "SessionSystemRecord_version_check"
CHECK ("version" BETWEEN 1 AND 2147483647);
