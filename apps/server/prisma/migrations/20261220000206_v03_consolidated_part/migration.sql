-- happier:postgres-rollback-witness Machine_active_live_id_idx
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261206153000_message_reactions .. 20261210023600_automation_run_hosted_data_view_delivery_outcome)
ALTER TABLE "AutomationRun" DROP CONSTRAINT IF EXISTS "AutomationRun_cause_arm_check";
ALTER TABLE "PluginWebhookDelivery" DROP CONSTRAINT IF EXISTS "PluginWebhookDelivery_verifier_kind_check";
ALTER TABLE "PluginWebhookRoute" DROP CONSTRAINT IF EXISTS "PluginWebhookRoute_verifier_kind_check";
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_cause_arm_check" CHECK ((((((("originKind" = 'direct'::text) OR ((("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("idempotencyKey" IS NULL) AND ("causeTriggerKind" IS NOT NULL) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ((("causeTriggerKind" = 'schedule'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NOT NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (("causeTriggerKind" = 'pluginEvent'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NOT NULL) AND ("causeEventLocalId" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NOT NULL) AND ("triggerEvidenceEnvelope" IS NOT NULL) AND ((COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'plain'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'encrypted'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NOT NULL) AND (char_length("occurrenceEvidenceEqualityTag") = 43) AND ("occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$'::text)))) OR (("causeTriggerKind" = 'sessionLifecycle'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NOT NULL) AND ("causeSourceSessionId" IS NOT NULL) AND ((("causeSessionLifecycleEvent" = ANY (ARRAY['sessionStarted'::"AutomationSessionLifecycleEvent", 'sessionArchived'::"AutomationSessionLifecycleEvent"])) AND ("causeSourceTurnId" IS NULL)) OR (("causeSessionLifecycleEvent" = ANY (ARRAY['parentTurnStarted'::"AutomationSessionLifecycleEvent", 'parentTurnCompleted'::"AutomationSessionLifecycleEvent", 'parentTurnFailed'::"AutomationSessionLifecycleEvent", 'parentTurnCancelled'::"AutomationSessionLifecycleEvent", 'userActionRequired'::"AutomationSessionLifecycleEvent"])) AND ("causeSourceTurnId" IS NOT NULL)) OR ("causeSessionLifecycleEvent" = ANY (ARRAY['contextNearLimit'::"AutomationSessionLifecycleEvent", 'usageLimitOrAuthFailed'::"AutomationSessionLifecycleEvent", 'sessionIdle'::"AutomationSessionLifecycleEvent", 'costThresholdReached'::"AutomationSessionLifecycleEvent", 'sessionPrUpdated'::"AutomationSessionLifecycleEvent", 'turnTestsFailed'::"AutomationSessionLifecycleEvent", 'planProposed'::"AutomationSessionLifecycleEvent"]))) AND ("causeSourceSelectorId" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NOT NULL) AND ((("causeSessionLifecycleEvent" = 'userActionRequired'::"AutomationSessionLifecycleEvent") AND ("causeSessionLifecycleRequestId" IS NOT NULL) AND ("causeSessionLifecycleRequestKind" IS NOT NULL)) OR (("causeSessionLifecycleEvent" <> 'userActionRequired'::"AutomationSessionLifecycleEvent") AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL))) AND ((("causeSessionLifecyclePolicyKind" = 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("causeSessionLifecycleConfiguredCount" > 0)) OR (("causeSessionLifecyclePolicyKind" <> 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("causeSessionLifecycleConfiguredCount" IS NULL))) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)))) OR (("causeKind" = 'manual'::"AutomationRunCauseKind") AND ("triggerId" IS NULL) AND ("causeTriggerKind" IS NULL) AND ("causeTriggerRevision" IS NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND (("occurrenceKey" IS NULL) OR ("idempotencyKey" IS NULL)) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (("causeKind" = 'conversation'::"AutomationRunCauseKind") AND ("idempotencyKey" IS NULL) AND ("causeTriggerKind" IS NULL) AND ("causeTriggerRevision" IS NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NOT NULL) AND ((COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'plain'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'encrypted'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NOT NULL) AND (char_length("occurrenceEvidenceEqualityTag") = 43) AND ("occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$'::text)))))) AND ("causeRunLifecycleEvidenceJson" IS NULL)) OR (("originKind" = 'automation'::text) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND (("causeTriggerKind")::text = 'runLifecycle'::text) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeRunLifecycleEvidenceJson" IS NOT NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("idempotencyKey" IS NULL))) AND ("causeActionEvidenceJson" IS NULL) AND ("causePluginEventEvidenceJson" IS NULL)) OR (("originKind" = 'automation'::text) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("causeTriggerKind" IS NOT NULL) AND (("causeTriggerKind")::text = 'action'::text) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeActionEvidenceJson" IS NOT NULL) AND (jsonb_typeof(("causeActionEvidenceJson")::jsonb) = 'object'::text) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("causeRunLifecycleEvidenceJson" IS NULL) AND ("causeOriginRunId" IS NULL) AND ("idempotencyKey" IS NULL) AND ("causePluginEventEvidenceJson" IS NULL)) OR (("originKind" = 'automation'::text) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("causeTriggerKind" IS NOT NULL) AND (("causeTriggerKind")::text = 'pluginEvent'::text) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causePluginEventEvidenceJson" IS NOT NULL) AND (jsonb_typeof(("causePluginEventEvidenceJson")::jsonb) = 'object'::text) AND ("causeEventPluginId" IS NOT NULL) AND ("causeEventPluginId" = 'happier.machine.services'::text) AND ("causeEventLocalId" IS NOT NULL) AND ("causeEventLocalId" = ANY (ARRAY['machine-offline'::text, 'machine-online'::text])) AND ("causeSourceSelectorId" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("causeRunLifecycleEvidenceJson" IS NULL) AND ("causeOriginRunId" IS NULL) AND ("idempotencyKey" IS NULL) AND ("causeActionEvidenceJson" IS NULL))));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying, 'telegram_secret_token_v1'::character varying, 'slack_events_hmac_v1'::character varying, 'inbound_email_webhook_v1'::character varying, 'discord_gateway_v1'::character varying, 'linear_hmac_sha256_v1'::character varying, 'standard_webhooks_v1'::character varying])::text[])));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying, 'telegram_secret_token_v1'::character varying, 'slack_events_hmac_v1'::character varying, 'inbound_email_webhook_v1'::character varying, 'discord_gateway_v1'::character varying, 'linear_hmac_sha256_v1'::character varying, 'standard_webhooks_v1'::character varying])::text[])));
CREATE INDEX "AutomationTrigger_home_monitor_scheduled_v2_idx" ON "AutomationTrigger" USING btree ("eventPluginId", "eventLocalId", "scheduledAt", id) WHERE ((kind = 'pluginEvent'::"AutomationTriggerKind") AND (enabled = true) AND ("deletedAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("scheduledAt" IS NOT NULL));
CREATE INDEX "Deployment_hosted_queued_id_idx" ON "Deployment" USING btree (id) WHERE ((state = 'queued'::text) AND ("acceptedControllerMachineId" IS NULL) AND ("acceptedHostedOperation" IS NOT NULL));
CREATE INDEX "Deployment_hosted_running_startedAt_id_idx" ON "Deployment" USING btree ("startedAt", id) WHERE ((state = 'running'::text) AND ("acceptedControllerMachineId" IS NULL) AND ("acceptedHostedOperation" IS NOT NULL));
CREATE INDEX "Machine_active_live_id_idx" ON "Machine" USING btree (id) WHERE ((active = true) AND ("revokedAt" IS NULL) AND ("replacedByMachineId" IS NULL));
CREATE INDEX "Session_active_unarchived_lastActiveAt_id_idx" ON "Session" USING btree ("lastActiveAt", id) WHERE ((active = true) AND ("archivedAt" IS NULL));
CREATE INDEX "VoiceSessionLease_hosted_bridge_stale_v2_idx" ON "VoiceSessionLease" USING btree ("expiresAt", id) WHERE (("providerId" = 'happier-hosted-realtime-bridge'::text) AND ("claimedAt" IS NOT NULL) AND ("endedAt" IS NULL));
-- ==== kept: 20261210110200_cloud_machine_default_access_full/migration.sql (verbatim)
-- AlterTable
ALTER TABLE "Account" ALTER COLUMN "cloudMachineDefaultAccess" SET DEFAULT 'full';

-- The Restricted default predates any released preference writer.
UPDATE "Account" SET "cloudMachineDefaultAccess" = 'full' WHERE "cloudMachineDefaultAccess" = 'restricted';
-- ==== schema: prisma migrate diff (20261210122500_team_machine_grant_access_class .. 20261211061500_machine_direct_grant_self_restriction)
-- DropIndex
DROP INDEX "Session_accountId_meaningfulActivityAt_id_idx";

-- DropIndex
DROP INDEX "Session_accountId_needsAttention_meaningfulActivityAt_id_idx";

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "automationHostedEscrowEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AccountLiveActivityTarget" ADD COLUMN     "signInId" TEXT;

-- AlterTable
ALTER TABLE "AutomationRunAssignment" ADD COLUMN     "restrictedRunGrant" JSONB;

-- AlterTable
ALTER TABLE "AutomationWorkerClaimReceipt" ALTER COLUMN "expiresAt" DROP NOT NULL;

-- AlterTable
ALTER TABLE "BillingRevenueEntry" ADD COLUMN     "providerPurchasedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MachineGrant" ADD COLUMN     "accessClass" "MachineAccessClass" NOT NULL DEFAULT 'full',
ADD COLUMN     "accountSelfRestricted" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MachineGrantMemberRestriction" (
    "machineGrantId" TEXT NOT NULL,
    "teamMembershipId" TEXT NOT NULL,

    CONSTRAINT "MachineGrantMemberRestriction_pkey" PRIMARY KEY ("machineGrantId","teamMembershipId")
);

-- CreateTable
CREATE TABLE "PlanSubscriberOccupancy" (
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "endsAt" TIMESTAMP(3),

    CONSTRAINT "PlanSubscriberOccupancy_pkey" PRIMARY KEY ("subjectKind","subjectId","planId")
);

-- CreateIndex
CREATE INDEX "MachineGrantMemberRestriction_member_idx" ON "MachineGrantMemberRestriction"("teamMembershipId" ASC);

-- CreateIndex
CREATE INDEX "PlanSubscriberOccupancy_planId_endsAt_idx" ON "PlanSubscriberOccupancy"("planId" ASC, "endsAt" ASC);

-- CreateIndex
CREATE INDEX "AccountLiveActivityTarget_accountId_signInId_idx" ON "AccountLiveActivityTarget"("accountId" ASC, "signInId" ASC);

-- AddForeignKey
ALTER TABLE "MachineGrantMemberRestriction" ADD CONSTRAINT "MachineGrantMemberRestriction_grant_fkey" FOREIGN KEY ("machineGrantId") REFERENCES "MachineGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineGrantMemberRestriction" ADD CONSTRAINT "MachineGrantMemberRestriction_member_fkey" FOREIGN KEY ("teamMembershipId") REFERENCES "TeamMembership"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261211064500_provider_usage_page_projection/migration.sql (verbatim)
ALTER TABLE "ProviderAccountUsageRecord" ADD COLUMN "pageProjection" JSONB;

UPDATE "ProviderAccountUsageRecord"
SET "pageProjection" = "metadata" -> 'pageProjection'
WHERE ("metadata" -> 'pageProjection') <> 'null'::jsonb;
-- ==== schema: prisma migrate diff (20261211071000_machine_installation_key_self_binding .. 20261216161200_review_composed_workflow_run_link)
-- DropForeignKey
ALTER TABLE "ArtifactGrant" DROP CONSTRAINT "ArtifactGrant_createdByAccountId_fkey";

-- DropForeignKey
ALTER TABLE "ProjectSource" DROP CONSTRAINT "ProjectSource_createdByAccountId_fkey";

-- DropIndex
DROP INDEX "SubagentCustodyRetiredSource_capacity_slot_key";

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "ownerTeamId" TEXT,
ADD COLUMN     "teamEncryptionMode" TEXT,
ALTER COLUMN "accountId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ArtifactGrant" ALTER COLUMN "createdByAccountId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "observationReservationKey" TEXT;

-- AlterTable
ALTER TABLE "AutomationTrigger" ADD COLUMN     "schedulePolicyEnvelope" TEXT;

-- AlterTable
ALTER TABLE "BillingRevenueEntry" ADD COLUMN     "recognitionEndsAt" TIMESTAMP(3),
ADD COLUMN     "recognitionStartsAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "installationKeySelfBindingV1" BYTEA;

-- AlterTable
ALTER TABLE "MachineSecretGrant" ADD COLUMN     "teamCredentialResourceId" TEXT,
ADD COLUMN     "teamId" TEXT;

-- AlterTable
ALTER TABLE "PluginWebhookRoute" ADD COLUMN     "privateBrokerCredential" JSONB;

-- AlterTable
ALTER TABLE "ProjectSource" ALTER COLUMN "createdByAccountId" DROP NOT NULL,
ALTER COLUMN "owner" SET NOT NULL;

-- AlterTable
ALTER TABLE "PublicSessionShare" ADD COLUMN     "cloudDesignSourceHasContentKey" BOOLEAN;

-- AlterTable
ALTER TABLE "Session" DROP COLUMN "needsAttention";

-- AlterTable
ALTER TABLE "SessionSubagentCustodyRetiredSource" DROP COLUMN "capacitySlot";

-- CreateTable
CREATE TABLE "AutomationTriggerDisposition" (
    "id" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "triggerId" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "disposition" TEXT,
    "reasonCode" TEXT,
    "filterRuleIndex" INTEGER,
    "runId" TEXT,

    CONSTRAINT "AutomationTriggerDisposition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewWorkflowRun" (
    "reviewId" TEXT NOT NULL,
    "roundOrdinal" INTEGER NOT NULL,
    "runId" TEXT NOT NULL,
    "composedWorkflowRunId" TEXT,

    CONSTRAINT "ReviewWorkflowRun_pkey" PRIMARY KEY ("reviewId","roundOrdinal")
);

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_automation_window_idx" ON "AutomationTriggerDisposition"("automationId" ASC, "observedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_run_idx" ON "AutomationTriggerDisposition"("runId" ASC);

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_trigger_window_idx" ON "AutomationTriggerDisposition"("triggerId" ASC, "observedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "ReviewWorkflowRun_composedWorkflowRunId_idx" ON "ReviewWorkflowRun"("composedWorkflowRunId" ASC);

-- CreateIndex
CREATE INDEX "ReviewWorkflowRun_runId_idx" ON "ReviewWorkflowRun"("runId" ASC);

-- CreateIndex
CREATE INDEX "AccountChange_sessionId_idx" ON "AccountChange"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "AccountLiveActivityTarget_accountId_sessionId_idx" ON "AccountLiveActivityTarget"("accountId" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "AccountLiveActivityTarget_endedAt_id_idx" ON "AccountLiveActivityTarget"("endedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "AccountSessionFollow_sourceKey_idx" ON "AccountSessionFollow"("sourceKey" ASC);

-- CreateIndex
CREATE INDEX "Artifact_ownerTeamId_kind_updatedAt_id_idx" ON "Artifact"("ownerTeamId" ASC, "kind" ASC, "updatedAt" DESC, "id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AutomationRun_trigger_observation_key" ON "AutomationRun"("triggerId" ASC, "observationReservationKey" ASC);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_recognitionEndsAt_idx" ON "BillingRevenueEntry"("recognitionEndsAt" ASC);

-- CreateIndex
CREATE INDEX "MSG_team_credential_resource_idx" ON "MachineSecretGrant"("teamCredentialResourceId" ASC);

-- CreateIndex
CREATE INDEX "SessionFollowEdge_sourceKey_relation_dest_idx" ON "SessionFollowEdge"("sourceKey" ASC, "relation" ASC, "destinationSessionId" ASC);

-- CreateIndex
CREATE INDEX "review_comments_account_session_run_updated_rev_id_idx" ON "review_comments"("account_id" ASC, "session_id" ASC, "run_id" ASC, "updated_at" DESC, "server_revision" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "review_comments_finding_identity_review_idx" ON "review_comments"("finding_identity" ASC, "review_id" ASC);

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_ownerTeamId_fkey" FOREIGN KEY ("ownerTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactGrant" ADD CONSTRAINT "ArtifactGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationTriggerDisposition" ADD CONSTRAINT "AutomationTriggerDisposition_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationTriggerDisposition" ADD CONSTRAINT "AutomationTriggerDisposition_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineSecretGrant" ADD CONSTRAINT "MachineSecretGrant_teamCredentialResourceId_fkey" FOREIGN KEY ("teamCredentialResourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSource" ADD CONSTRAINT "ProjectSource_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewWorkflowRun" ADD CONSTRAINT "ReviewWorkflowRun_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ReviewMetadata"("artifactId") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261211071000_machine_installation_key_self_binding .. 20261216161200_review_composed_workflow_run_link)
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_owner_principal_check" CHECK (((("accountId" IS NOT NULL) AND ("ownerTeamId" IS NULL) AND ("teamEncryptionMode" IS NULL)) OR (("accountId" IS NULL) AND ("ownerTeamId" IS NOT NULL) AND ("teamEncryptionMode" IS NOT NULL) AND ("teamEncryptionMode" = ANY (ARRAY['plain'::text, 'e2ee'::text])))));
CREATE INDEX "SessionMessage_tool_output_retention_idx" ON "SessionMessage" USING btree ("createdAt", id) WHERE (("toolOutputBytes" IS NOT NULL) AND ("toolOutputExpiredAfterDays" IS NULL));
-- ==== kept: 20261216170000_port_pairing_sign_out/migration.sql (verbatim)
-- Carry forward the released 0.2 sign-out epoch once.
UPDATE "Account" SET "tokenEpoch" = "tokenEpoch" + "signInEpoch";
-- ==== schema: prisma migrate diff (20261217192500_account_signup_cohort_index .. 20261221133000_session_embed_recipient_envelope)
-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "causeSourceProjectId" TEXT;

-- AlterTable
ALTER TABLE "AutomationTriggerDisposition" ADD COLUMN     "sourceMachineId" TEXT,
ADD COLUMN     "sourceTeamId" TEXT;

-- AlterTable
ALTER TABLE "PublicSessionShare" ADD COLUMN     "viewerOriginArtifactId" TEXT,
ADD COLUMN     "workflowSourceArtifactId" TEXT;

-- CreateTable
CREATE TABLE "CommunityIndexListingMedia" (
    "listingId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "contentBytes" BYTEA NOT NULL,
    "byteSize" BIGINT NOT NULL,

    CONSTRAINT "CommunityIndexListingMedia_pkey" PRIMARY KEY ("listingId","key")
);

-- CreateTable
CREATE TABLE "SessionEmbedDataKeyEnvelope" (
    "sessionId" TEXT NOT NULL,
    "embedTokenId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA,

    CONSTRAINT "SessionEmbedDataKeyEnvelope_pkey" PRIMARY KEY ("sessionId","embedTokenId")
);

-- CreateIndex
CREATE INDEX "SessionEmbedDataKeyEnvelope_embedTokenId_idx" ON "SessionEmbedDataKeyEnvelope"("embedTokenId" ASC);

-- CreateIndex
CREATE INDEX "Account_createdAt_idx" ON "Account"("createdAt" ASC);

-- CreateIndex
CREATE INDEX "PublicSessionShare_workflowSourceArtifactId_idx" ON "PublicSessionShare"("workflowSourceArtifactId" ASC);

-- AddForeignKey
ALTER TABLE "CommunityIndexListingMedia" ADD CONSTRAINT "CommunityIndexListingMedia_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionEmbedDataKeyEnvelope" ADD CONSTRAINT "SessionEmbedDataKeyEnvelope_embedTokenId_fkey" FOREIGN KEY ("embedTokenId") REFERENCES "AccountApiToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionEmbedDataKeyEnvelope" ADD CONSTRAINT "SessionEmbedDataKeyEnvelope_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261217192500_account_signup_cohort_index .. 20261221133000_session_embed_recipient_envelope)
CREATE INDEX "UsageEvent_account_native_subject_idx" ON "UsageEvent" USING btree ("accountId", ((metadata #>> '{accountingSubject,nativeSessionKey}'::text[])), ((metadata #>> '{accountingSubject,sourceRootKey}'::text[]))) WHERE ((jsonb_typeof(metadata) = 'object'::text) AND ((metadata #>> '{accountingSubject,sourceRootKey}'::text[]) IS NOT NULL) AND ((metadata #>> '{accountingSubject,nativeSessionKey}'::text[]) IS NOT NULL));
CREATE INDEX "UsageEvent_account_producer_key_idx" ON "UsageEvent" USING btree ("accountId", COALESCE(('key:'::text || (metadata #>> '{usageAccounting,nativeSessionKey}'::text[])), ('id:'::text || regexp_replace((metadata #>> '{usageAccounting,nativeSessionId}'::text[]), '[^a-zA-Z0-9]'::text, ''::text, 'g'::text)))) WHERE ((jsonb_typeof(metadata) = 'object'::text) AND (((metadata #>> '{usageAccounting,nativeSessionKey}'::text[]) IS NOT NULL) OR ((metadata #>> '{usageAccounting,nativeSessionId}'::text[]) IS NOT NULL)));
CREATE INDEX "UsageEvent_account_retention_boundary_idx" ON "UsageEvent" USING btree ("accountId", "observedAt") WHERE (scope = 'retention_boundary'::text);
CREATE INDEX "UsageEvent_account_string_metadata_idx" ON "UsageEvent" USING btree ("accountId", "observedAt") WHERE (jsonb_typeof(metadata) = 'string'::text);
-- ==== kept: 20261222203000_automation_run_receipt_detachment/migration.sql (verbatim)
-- AutomationRun.accountId stays the immutable encryption binding. linkedAccountId carries the Account cascade
-- so erasure can detach a Team-owned Workflow's finished receipt.
ALTER TABLE "AutomationRun" DROP CONSTRAINT "AutomationRun_accountId_fkey";
ALTER TABLE "AutomationRun" ADD COLUMN "linkedAccountId" TEXT,
ADD COLUMN "detachedOwnerCurrentness" JSONB;

UPDATE "AutomationRun" SET "linkedAccountId" = "accountId";

CREATE INDEX "AutomationRun_linkedAccountId_idx" ON "AutomationRun"("linkedAccountId");
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_linkedAccountId_fkey" FOREIGN KEY ("linkedAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: prisma migrate diff (20261223011000_index_account_change_artifact_machine .. 20261223220000_pool_preset_members)
-- AlterTable
ALTER TABLE "MachinePool" ADD COLUMN     "routing" TEXT NOT NULL DEFAULT 'least_busy';

-- AlterTable
ALTER TABLE "ManagedMachine" ADD COLUMN     "machinePoolId" TEXT;

-- CreateTable
CREATE TABLE "MachinePoolPresetMember" (
    "poolId" TEXT NOT NULL,
    "presetId" TEXT NOT NULL,
    "priorityTier" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sessionsPerMachine" INTEGER NOT NULL,
    "maximumMachines" INTEGER NOT NULL,

    CONSTRAINT "MachinePoolPresetMember_pkey" PRIMARY KEY ("poolId","presetId")
);

-- CreateIndex
CREATE INDEX "MachinePoolPresetMember_presetId_idx" ON "MachinePoolPresetMember"("presetId" ASC);

-- CreateIndex
CREATE INDEX "AccountChange_artifactId_idx" ON "AccountChange"("artifactId" ASC);

-- CreateIndex
CREATE INDEX "AccountChange_machineId_idx" ON "AccountChange"("machineId" ASC);

-- CreateIndex
CREATE INDEX "ManagedMachine_machinePoolId_presetId_idx" ON "ManagedMachine"("machinePoolId" ASC, "presetId" ASC);

-- AddForeignKey
ALTER TABLE "MachinePoolPresetMember" ADD CONSTRAINT "MachinePoolPresetMember_poolId_fkey" FOREIGN KEY ("poolId") REFERENCES "MachinePool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachinePoolPresetMember" ADD CONSTRAINT "MachinePoolPresetMember_presetId_fkey" FOREIGN KEY ("presetId") REFERENCES "ManagedMachinePreset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManagedMachine" ADD CONSTRAINT "ManagedMachine_machinePoolId_fkey" FOREIGN KEY ("machinePoolId") REFERENCES "MachinePool"("id") ON DELETE SET NULL ON UPDATE CASCADE;
