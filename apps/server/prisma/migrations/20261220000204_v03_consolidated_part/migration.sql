-- happier:postgres-rollback-witness Session_accountId_externalIdentityTag_key
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261026172000_rename_machine_setup_columns .. 20261111090000_home_session_defaults)
ALTER TABLE "AutomationTrigger" DROP CONSTRAINT IF EXISTS "AutomationTrigger_arm_check";
ALTER TABLE "DeploymentTargetLink" DROP CONSTRAINT IF EXISTS "DeploymentTargetLink_values_check";
ALTER TABLE "PluginWebhookDelivery" DROP CONSTRAINT IF EXISTS "PluginWebhookDelivery_verifier_kind_check";
ALTER TABLE "PluginWebhookEndpointOperation" DROP CONSTRAINT IF EXISTS "PluginWebhookEndpointOperation_operation_kind_check";
ALTER TABLE "PluginWebhookEndpointOperation" DROP CONSTRAINT IF EXISTS "PluginWebhookEndpointOperation_result_correspondence_check";
ALTER TABLE "PluginWebhookEndpointOperation" DROP CONSTRAINT IF EXISTS "PluginWebhookEndpointOperation_result_kind_check";
ALTER TABLE "PluginWebhookRoute" DROP CONSTRAINT IF EXISTS "PluginWebhookRoute_verifier_kind_check";
ALTER TABLE "Automation" ADD CONSTRAINT "Automation_deploymentPreviewRole_check" CHECK ((("deploymentPreviewRole" IS NULL) OR ("deploymentPreviewRole" = ANY (ARRAY['preview_admission'::text, 'preview_cleanup'::text]))));
ALTER TABLE "DeploymentDomain" ADD CONSTRAINT "DeploymentDomain_values_check" CHECK (((revision >= 1) AND ("contentHeaderVersion" >= 1) AND ("contentBodyVersion" >= 1) AND (state = ANY (ARRAY['pending'::text, 'applying'::text, 'active'::text, 'warning'::text, 'failed'::text, 'removing'::text]))));
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_preview_relation_check" CHECK ((((purpose = 'standard'::text) AND ("previewTemplateEnvironmentId" IS NULL) AND ("previewRepositoryId" IS NULL) AND ("previewPullRequestId" IS NULL) AND ("previewTargetLinkId" IS NULL)) OR ((purpose = 'preview'::text) AND ("previewTemplateEnvironmentId" IS NOT NULL) AND ("previewRepositoryId" IS NOT NULL) AND ("previewPullRequestId" IS NOT NULL) AND ("previewTargetLinkId" IS NOT NULL))));
ALTER TABLE "DeploymentEnvironmentDeployer" ADD CONSTRAINT "DeploymentEnvironmentDeployer_values_check" CHECK (("principalKind" = ANY (ARRAY['account'::text, 'teamGroup'::text])));
ALTER TABLE "ManagedMachine" ADD CONSTRAINT "ManagedMachine_controller_pair_check" CHECK ((("controllerMachineId" IS NULL) = ("controllerInstallationId" IS NULL)));
ALTER TABLE "ProjectDeploymentDefaults" ADD CONSTRAINT "ProjectDeploymentDefaults_content_check" CHECK (((("contentHeaderVersion" IS NULL) AND ("contentBodyVersion" IS NULL)) OR (("contentHeaderVersion" IS NOT NULL) AND ("contentBodyVersion" IS NOT NULL) AND ("contentHeaderVersion" > 0) AND ("contentBodyVersion" > 0))));
ALTER TABLE "AutomationTrigger" ADD CONSTRAINT "AutomationTrigger_arm_check" CHECK (((((("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind <> 'pluginEvent'::"AutomationTriggerKind") AND ("nextRunAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'schedule'::"AutomationTriggerKind") AND ("scheduleKind" IS NOT NULL) AND ((("scheduleKind" = 'cron'::"AutomationScheduleKind") AND ("scheduleExpr" IS NOT NULL) AND ("everyMs" IS NULL) AND ("scheduledAt" IS NULL)) OR (("scheduleKind" = 'interval'::"AutomationScheduleKind") AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NOT NULL) AND ("scheduledAt" IS NULL)) OR ((("scheduleKind")::text = 'once'::text) AND ("scheduledAt" IS NOT NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1)))) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ((("scheduleKind")::text = 'once'::text) OR ("remainingOccurrences" IS NULL)) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("observationTransport" IS NOT NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ((("observationTransport" = 'checkpointedPull'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ((("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)) OR (("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)))) OR (("observationTransport" = 'socket'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)) OR (("observationTransport" = 'durablePush'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NOT NULL) AND ("observationStartsAt" IS NOT NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)))) OR (("deletedAt" IS NULL) AND ((kind)::text = ANY (ARRAY['prComment'::text, 'ciFailed'::text])) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sourceSessionId" IS NOT NULL) AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'sessionLifecycle'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NOT NULL) AND (jsonb_typeof(("sessionLifecycleEventsJson")::jsonb) = 'array'::text) AND (jsonb_array_length(("sessionLifecycleEventsJson")::jsonb) > 0) AND ("sessionLifecyclePolicyKind" IS NOT NULL) AND ("sourceSessionId" IS NOT NULL) AND ((("sessionLifecyclePolicyKind" = 'currentTurn'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NOT NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'firstMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" > 0) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= "sessionLifecycleMatchCount"))) OR (("sessionLifecyclePolicyKind" = 'everyMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL))))) AND ("sourceRunId" IS NULL) AND ("sourceRunMachineId" IS NULL) AND ("runLifecycleConfigurationJson" IS NULL)) OR (((kind)::text = 'runLifecycle'::text) AND ("deletedAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ("sourceRunId" IS NOT NULL) AND ("runLifecycleConfigurationJson" IS NOT NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1)))));
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_values_check" CHECK (((revision >= 1) AND ("contentHeaderVersion" >= 1) AND ("contentBodyVersion" >= 1) AND (state = ANY (ARRAY['none'::text, 'configured'::text, 'provisioned'::text, 'deployed'::text])) AND ((("sourceKind" = 'host'::text) AND (role = 'runtime'::text) AND ("targetKind" = 'ownServer'::text) AND ("hostTargetId" IS NOT NULL) AND ("pluginId" IS NULL) AND ("contributionLocalId" IS NULL)) OR (("sourceKind" = 'plugin'::text) AND (role = ANY (ARRAY['runtime'::text, 'data'::text])) AND ("hostTargetId" IS NULL) AND (length(TRIM(BOTH FROM "targetKind")) > 0) AND ("pluginId" IS NOT NULL) AND (length(TRIM(BOTH FROM "pluginId")) > 0) AND ("contributionLocalId" IS NOT NULL) AND (length(TRIM(BOTH FROM "contributionLocalId")) > 0)))));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying])::text[])));
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_operation_kind_check" CHECK ((("operationKind")::text = ANY ((ARRAY['revoke'::character varying, 'retarget'::character varying, 'rotateUrl'::character varying])::text[])));
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_result_correspondence_check" CHECK ((((("operationKind")::text = 'revoke'::text) AND ("requestTargetMachineId" IS NULL) AND ("requestTargetMaterializationId" IS NULL) AND ("requestTargetPluginId" IS NULL) AND (("resultKind")::text = ANY ((ARRAY['revoked'::character varying, 'alreadyRevoked'::character varying])::text[])) AND ("resultPreviousTargetMachineId" IS NULL) AND ("resultPreviousTargetMaterializationId" IS NULL) AND ("resultPreviousTargetPluginId" IS NULL) AND ("resultTargetMachineId" IS NULL) AND ("resultTargetMaterializationId" IS NULL) AND ("resultTargetPluginId" IS NULL)) OR ((("operationKind")::text = 'retarget'::text) AND ("requestTargetMachineId" IS NOT NULL) AND ("requestTargetMaterializationId" IS NOT NULL) AND ("requestTargetPluginId" IS NOT NULL) AND (("resultKind")::text = ANY ((ARRAY['retargeted'::character varying, 'alreadyRetargeted'::character varying])::text[])) AND ("resultPreviousTargetMachineId" IS NOT NULL) AND ("resultPreviousTargetMaterializationId" IS NOT NULL) AND ("resultPreviousTargetPluginId" IS NOT NULL) AND ("resultTargetMachineId" IS NOT NULL) AND ("resultTargetMaterializationId" IS NOT NULL) AND ("resultTargetPluginId" IS NOT NULL)) OR ((("operationKind")::text = 'rotateUrl'::text) AND ("requestTargetMachineId" IS NULL) AND ("requestTargetMaterializationId" IS NULL) AND ("requestTargetPluginId" IS NULL) AND (("resultKind")::text = 'rotated'::text) AND ("resultPreviousTargetMachineId" IS NULL) AND ("resultPreviousTargetMaterializationId" IS NULL) AND ("resultPreviousTargetPluginId" IS NULL) AND ("resultTargetMachineId" IS NULL) AND ("resultTargetMaterializationId" IS NULL) AND ("resultTargetPluginId" IS NULL))));
ALTER TABLE "PluginWebhookEndpointOperation" ADD CONSTRAINT "PluginWebhookEndpointOperation_result_kind_check" CHECK ((("resultKind")::text = ANY ((ARRAY['revoked'::character varying, 'alreadyRevoked'::character varying, 'retargeted'::character varying, 'alreadyRetargeted'::character varying, 'rotated'::character varying])::text[])));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying])::text[])));
CREATE UNIQUE INDEX "DeploymentEnvironment_preview_live_key" ON "DeploymentEnvironment" USING btree ("previewTemplateEnvironmentId", "previewRepositoryId", "previewPullRequestId", "previewTargetLinkId") WHERE ((purpose = 'preview'::text) AND ("deletedAt" IS NULL));
CREATE INDEX "Session_listing_hosted_created_idx" ON "Session" USING btree ("accountId", "createdAt" DESC, id DESC) WHERE (("currentStorageState" = 'hosted'::text) AND ("meaningfulActivityAt" IS NULL));
CREATE INDEX "Session_listing_incomplete_created_idx" ON "Session" USING btree ("accountId", "createdAt" DESC, id DESC) WHERE (("currentStorageState" <> 'hosted'::text) AND (NOT (("currentStorageState" = 'snapshot_complete'::text) AND ("materializationPublicationId" <> ''::text) AND ("materializedThroughSourceAt" >= 0) AND ("materializedThroughSourceAt" <= '9007199254740991'::bigint) AND ("publishedThroughServerSeq" >= 0) AND ("publishedThroughServerSeq" <= seq))));
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "checkId" SET DEFAULT ''::character varying;
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "checkId" TYPE text COLLATE "pg_catalog"."C";
-- ==== kept: 20261111180000_session_external_identity_tag/migration.sql (verbatim)
-- Session external identity: the opaque `direct:v1:<sha256>` external-conversation
-- identity, set at most once and distinct from the immutable creation `tag`.
ALTER TABLE "Session" ADD COLUMN "externalIdentityTag" TEXT;

-- Backfill: `direct:v1:` creation tags already are the plaintext identity hashes.
-- The new column is all-NULL before this statement and (accountId, tag) is already
-- unique, so the copied (accountId, externalIdentityTag) pairs are unique too.
UPDATE "Session" SET "externalIdentityTag" = "tag" WHERE "tag" LIKE 'direct:v1:%';

-- CreateIndex
CREATE UNIQUE INDEX "Session_accountId_externalIdentityTag_key" ON "Session"("accountId", "externalIdentityTag");
-- ==== schema: prisma migrate diff (20261112040000_deployment_content_artifact_indexes .. 20261112223000_session_project_key_none)
-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "workflowDisplaySummaryEnvelope" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "projectKeyNone" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "contentBytes" BYTEA;

-- CreateTable
CREATE TABLE "ProviderAccountUsageDaySummary" (
    "accountId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "dayStartAt" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "ProviderAccountUsageDaySummary_pkey" PRIMARY KEY ("accountId","recordId","dayStartAt")
);

-- CreateIndex
CREATE INDEX "Deployment_contentArtifactId_idx" ON "Deployment"("contentArtifactId" ASC);

-- CreateIndex
CREATE INDEX "DeploymentDomain_contentArtifactId_idx" ON "DeploymentDomain"("contentArtifactId" ASC);

-- CreateIndex
CREATE INDEX "DeploymentEnvironment_contentArtifactId_idx" ON "DeploymentEnvironment"("contentArtifactId" ASC);

-- CreateIndex
CREATE INDEX "DeploymentTargetLink_contentArtifactId_idx" ON "DeploymentTargetLink"("contentArtifactId" ASC);

-- CreateIndex
CREATE INDEX "Session_project_selection_idx" ON "Session"("accountId" ASC, "projectKey" ASC, "projectKeyNone" ASC);

-- AddForeignKey
ALTER TABLE "ProviderAccountUsageDaySummary" ADD CONSTRAINT "ProviderAccountUsageDaySummary_accountId_recordId_fkey" FOREIGN KEY ("accountId", "recordId") REFERENCES "ProviderAccountUsageRecord"("accountId", "recordId") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261112040000_deployment_content_artifact_indexes .. 20261112223000_session_project_key_none)
ALTER TABLE "PluginWebhookDelivery" DROP CONSTRAINT IF EXISTS "PluginWebhookDelivery_verifier_kind_check";
ALTER TABLE "PluginWebhookRoute" DROP CONSTRAINT IF EXISTS "PluginWebhookRoute_verifier_kind_check";
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying])::text[])));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying])::text[])));
CREATE INDEX pauds_day_idx ON "ProviderAccountUsageDaySummary" USING btree ("dayStartAt", "accountId", "recordId") WHERE (((payload #>> '{coverage,observationCount}'::text[]))::bigint > 0);
-- ==== kept: 20261113163000_grant_model_b6_consolidation/migration.sql (transaction wrapper removed)
-- Consolidate Machine principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE "MachineGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "machineId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" "MachineShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MachineGrant_principal_check" CHECK (("principalKind" = 'account' AND "accountId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'team' AND "accountId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'group' AND "accountId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL)),
    CONSTRAINT "MachineGrant_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MachineGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MachineGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MachineGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MachineGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "MachineGrant" ("id", "machineId", "principalKind", "accountId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "machineId", 'account', "accountId", "accessLevel", "createdByAccountId", "createdAt" FROM "MachineAccountGrant";
INSERT INTO "MachineGrant" ("id", "machineId", "principalKind", "teamId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "machineId", 'team', "teamId", "accessLevel", "createdByAccountId", "createdAt" FROM "MachineTeamGrant";
INSERT INTO "MachineGrant" ("id", "machineId", "principalKind", "teamGroupId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "machineId", 'group', "teamGroupId", "accessLevel", "createdByAccountId", "createdAt" FROM "MachineGroupGrant";
CREATE UNIQUE INDEX "MachineGrant_machineId_accountId_key" ON "MachineGrant"("machineId", "accountId");
CREATE INDEX "MachineGrant_accountId_machineId_idx" ON "MachineGrant"("accountId", "machineId");
CREATE UNIQUE INDEX "MachineGrant_machineId_teamId_key" ON "MachineGrant"("machineId", "teamId");
CREATE INDEX "MachineGrant_teamId_machineId_idx" ON "MachineGrant"("teamId", "machineId");
CREATE UNIQUE INDEX "MachineGrant_machineId_teamGroupId_key" ON "MachineGrant"("machineId", "teamGroupId");
CREATE INDEX "MachineGrant_teamGroupId_machineId_idx" ON "MachineGrant"("teamGroupId", "machineId");
CREATE INDEX "MachineGrant_createdByAccountId_idx" ON "MachineGrant"("createdByAccountId");
DROP TABLE "MachineAccountGrant";
DROP TABLE "MachineTeamGrant";
DROP TABLE "MachineGroupGrant";

-- Consolidate Artifact principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE "ArtifactGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "artifactId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArtifactGrant_principal_check" CHECK (("principalKind" = 'account' AND "accountId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'team' AND "accountId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'group' AND "accountId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL)),
    CONSTRAINT "ArtifactGrant_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "ArtifactGrant" ("id", "artifactId", "principalKind", "accountId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "artifactId", 'account', "accountId", "accessLevel", "createdByAccountId", "createdAt" FROM "ArtifactAccountGrant";
INSERT INTO "ArtifactGrant" ("id", "artifactId", "principalKind", "teamId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "artifactId", 'team', "teamId", "accessLevel", "createdByAccountId", "createdAt" FROM "ArtifactTeamGrant";
INSERT INTO "ArtifactGrant" ("id", "artifactId", "principalKind", "teamGroupId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "artifactId", 'group', "teamGroupId", "accessLevel", "createdByAccountId", "createdAt" FROM "ArtifactGroupGrant";
CREATE UNIQUE INDEX "ArtifactGrant_artifactId_accountId_key" ON "ArtifactGrant"("artifactId", "accountId");
CREATE INDEX "ArtifactGrant_accountId_artifactId_idx" ON "ArtifactGrant"("accountId", "artifactId");
CREATE UNIQUE INDEX "ArtifactGrant_artifactId_teamId_key" ON "ArtifactGrant"("artifactId", "teamId");
CREATE INDEX "ArtifactGrant_teamId_artifactId_idx" ON "ArtifactGrant"("teamId", "artifactId");
CREATE UNIQUE INDEX "ArtifactGrant_artifactId_teamGroupId_key" ON "ArtifactGrant"("artifactId", "teamGroupId");
CREATE INDEX "ArtifactGrant_teamGroupId_artifactId_idx" ON "ArtifactGrant"("teamGroupId", "artifactId");
CREATE INDEX "ArtifactGrant_createdByAccountId_idx" ON "ArtifactGrant"("createdByAccountId");
DROP TABLE "ArtifactAccountGrant";
DROP TABLE "ArtifactTeamGrant";
DROP TABLE "ArtifactGroupGrant";

-- Consolidate Task principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE "TaskGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taskId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaskGrant_principal_check" CHECK (("principalKind" = 'account' AND "accountId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'team' AND "accountId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'group' AND "accountId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL)),
    CONSTRAINT "TaskGrant_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "UserKVStore" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "TaskGrant" ("id", "taskId", "principalKind", "accountId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "taskId", 'account', "accountId", "accessLevel", "createdByAccountId", "createdAt" FROM "TaskAccountGrant";
INSERT INTO "TaskGrant" ("id", "taskId", "principalKind", "teamId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "taskId", 'team', "teamId", "accessLevel", "createdByAccountId", "createdAt" FROM "TaskTeamGrant";
INSERT INTO "TaskGrant" ("id", "taskId", "principalKind", "teamGroupId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "taskId", 'group', "teamGroupId", "accessLevel", "createdByAccountId", "createdAt" FROM "TaskGroupGrant";
CREATE UNIQUE INDEX "TaskGrant_taskId_accountId_key" ON "TaskGrant"("taskId", "accountId");
CREATE INDEX "TaskGrant_accountId_taskId_idx" ON "TaskGrant"("accountId", "taskId");
CREATE UNIQUE INDEX "TaskGrant_taskId_teamId_key" ON "TaskGrant"("taskId", "teamId");
CREATE INDEX "TaskGrant_teamId_taskId_idx" ON "TaskGrant"("teamId", "taskId");
CREATE UNIQUE INDEX "TaskGrant_taskId_teamGroupId_key" ON "TaskGrant"("taskId", "teamGroupId");
CREATE INDEX "TaskGrant_teamGroupId_taskId_idx" ON "TaskGrant"("teamGroupId", "taskId");
CREATE INDEX "TaskGrant_createdByAccountId_idx" ON "TaskGrant"("createdByAccountId");
DROP TABLE "TaskAccountGrant";
DROP TABLE "TaskTeamGrant";
DROP TABLE "TaskGroupGrant";

-- Consolidate PluginCollection principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE "PluginCollectionGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "rowDbId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PluginCollectionGrant_principal_check" CHECK (("principalKind" = 'account' AND "accountId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'team' AND "accountId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'group' AND "accountId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL)),
    CONSTRAINT "PluginCollectionGrant_rowDbId_fkey" FOREIGN KEY ("rowDbId") REFERENCES "PluginCollectionRow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PluginCollectionGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PluginCollectionGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PluginCollectionGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PluginCollectionGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "PluginCollectionGrant" ("id", "rowDbId", "principalKind", "accountId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "rowDbId", 'account', "accountId", "accessLevel", "createdByAccountId", "createdAt" FROM "PluginCollectionAccountGrant";
INSERT INTO "PluginCollectionGrant" ("id", "rowDbId", "principalKind", "teamId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "rowDbId", 'team', "teamId", "accessLevel", "createdByAccountId", "createdAt" FROM "PluginCollectionTeamGrant";
INSERT INTO "PluginCollectionGrant" ("id", "rowDbId", "principalKind", "teamGroupId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "rowDbId", 'group', "teamGroupId", "accessLevel", "createdByAccountId", "createdAt" FROM "PluginCollectionGroupGrant";
CREATE UNIQUE INDEX "PluginCollectionGrant_rowDbId_accountId_key" ON "PluginCollectionGrant"("rowDbId", "accountId");
CREATE INDEX "PluginCollectionGrant_accountId_rowDbId_idx" ON "PluginCollectionGrant"("accountId", "rowDbId");
CREATE UNIQUE INDEX "PluginCollectionGrant_rowDbId_teamId_key" ON "PluginCollectionGrant"("rowDbId", "teamId");
CREATE INDEX "PluginCollectionGrant_teamId_rowDbId_idx" ON "PluginCollectionGrant"("teamId", "rowDbId");
CREATE UNIQUE INDEX "PluginCollectionGrant_rowDbId_teamGroupId_key" ON "PluginCollectionGrant"("rowDbId", "teamGroupId");
CREATE INDEX "PluginCollectionGrant_teamGroupId_rowDbId_idx" ON "PluginCollectionGrant"("teamGroupId", "rowDbId");
CREATE INDEX "PluginCollectionGrant_createdByAccountId_idx" ON "PluginCollectionGrant"("createdByAccountId");
DROP TABLE "PluginCollectionAccountGrant";
DROP TABLE "PluginCollectionTeamGrant";
DROP TABLE "PluginCollectionGroupGrant";

-- Consolidate Discussion principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE "DiscussionGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "discussionId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscussionGrant_principal_check" CHECK (("principalKind" = 'account' AND "accountId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'team' AND "accountId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'group' AND "accountId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL)),
    CONSTRAINT "DiscussionGrant_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "DiscussionGrant" ("id", "discussionId", "principalKind", "accountId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "discussionId", 'account', "accountId", "accessLevel", "createdByAccountId", "createdAt" FROM "DiscussionAccountGrant";
INSERT INTO "DiscussionGrant" ("id", "discussionId", "principalKind", "teamId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "discussionId", 'team', "teamId", "accessLevel", "createdByAccountId", "createdAt" FROM "DiscussionTeamGrant";
INSERT INTO "DiscussionGrant" ("id", "discussionId", "principalKind", "teamGroupId", "accessLevel", "createdByAccountId", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), "discussionId", 'group', "teamGroupId", "accessLevel", "createdByAccountId", "createdAt" FROM "DiscussionGroupGrant";
CREATE UNIQUE INDEX "DiscussionGrant_discussionId_accountId_key" ON "DiscussionGrant"("discussionId", "accountId");
CREATE INDEX "DiscussionGrant_accountId_discussionId_idx" ON "DiscussionGrant"("accountId", "discussionId");
CREATE UNIQUE INDEX "DiscussionGrant_discussionId_teamId_key" ON "DiscussionGrant"("discussionId", "teamId");
CREATE INDEX "DiscussionGrant_teamId_discussionId_idx" ON "DiscussionGrant"("teamId", "discussionId");
CREATE UNIQUE INDEX "DiscussionGrant_discussionId_teamGroupId_key" ON "DiscussionGrant"("discussionId", "teamGroupId");
CREATE INDEX "DiscussionGrant_teamGroupId_discussionId_idx" ON "DiscussionGrant"("teamGroupId", "discussionId");
CREATE INDEX "DiscussionGrant_createdByAccountId_idx" ON "DiscussionGrant"("createdByAccountId");
DROP TABLE "DiscussionAccountGrant";
DROP TABLE "DiscussionTeamGrant";
DROP TABLE "DiscussionGroupGrant";

ALTER TABLE "SessionShare"
 ALTER COLUMN "sharedWithUserId" DROP NOT NULL,
 ALTER COLUMN "sharedByUserId" DROP NOT NULL,
 ADD COLUMN "principalKind" TEXT NOT NULL DEFAULT 'account',
 ADD COLUMN "teamId" TEXT,
 ADD COLUMN "teamGroupId" TEXT,
 ADD COLUMN "requiredByTeamPolicy" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "effectiveAt" TIMESTAMP(3);
ALTER TABLE "SessionShare" ADD CONSTRAINT "SessionShare_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SessionShare" ADD CONSTRAINT "SessionShare_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SessionShare" ADD CONSTRAINT "SessionShare_principal_check" CHECK (("principalKind" = 'account' AND "sharedWithUserId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL AND "effectiveAt" IS NULL AND "sharedByUserId" IS NOT NULL AND "requiredByTeamPolicy" = false) OR ("principalKind" = 'team' AND "sharedWithUserId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL AND "effectiveAt" IS NOT NULL) OR ("principalKind" = 'group' AND "sharedWithUserId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL AND "effectiveAt" IS NOT NULL AND "requiredByTeamPolicy" = false));
ALTER TABLE "SessionShare" ALTER COLUMN "principalKind" DROP DEFAULT;
INSERT INTO "SessionShare" ("id","sessionId","principalKind","teamId","accessLevel","canApprovePermissions","requiredByTeamPolicy","effectiveAt","createdAt","updatedAt")
SELECT md5(random()::text || clock_timestamp()::text),"sessionId",'team',"teamId","accessLevel","canApprovePermissions","requiredByTeamPolicy","effectiveAt","effectiveAt","effectiveAt" FROM "SessionTeamGrant";
INSERT INTO "SessionShare" ("id","sessionId","principalKind","teamGroupId","accessLevel","canApprovePermissions","requiredByTeamPolicy","effectiveAt","createdAt","updatedAt")
SELECT md5(random()::text || clock_timestamp()::text),"sessionId",'group',"teamGroupId","accessLevel","canApprovePermissions",false,"effectiveAt","effectiveAt","effectiveAt" FROM "SessionGroupGrant";
CREATE INDEX "SessionShare_sharedWithUserId_sessionId_idx" ON "SessionShare" ("sharedWithUserId","sessionId");
CREATE UNIQUE INDEX "SessionShare_sessionId_teamId_key" ON "SessionShare" ("sessionId","teamId");
CREATE INDEX "SessionShare_teamId_sessionId_idx" ON "SessionShare" ("teamId","sessionId");
CREATE UNIQUE INDEX "SessionShare_sessionId_teamGroupId_key" ON "SessionShare" ("sessionId","teamGroupId");
CREATE INDEX "SessionShare_teamGroupId_sessionId_idx" ON "SessionShare" ("teamGroupId","sessionId");
DROP INDEX "SessionShare_sharedWithUserId_idx";
DROP TABLE "SessionTeamGrant";
DROP TABLE "SessionGroupGrant";
-- ==== schema: prisma migrate diff (20261114000500_private_labels .. 20261117211500_add_session_lifecycle_filter)
-- AlterEnum
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'parentTurnStarted';

-- AlterEnum
ALTER TYPE "AutomationTriggerKind" ADD VALUE 'action';

-- DropForeignKey
ALTER TABLE "SessionShareAccessLog" DROP CONSTRAINT "SessionShareAccessLog_sessionShareId_fkey";

-- DropForeignKey
ALTER TABLE "SessionShareAccessLog" DROP CONSTRAINT "SessionShareAccessLog_userId_fkey";

-- DropIndex
DROP INDEX "TeamGroup_teamId_nameKey_key";

-- AlterTable
ALTER TABLE "AccountSettingsSnapshot" ADD COLUMN     "settingsDbValueBytes" BYTEA;

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "lastUpdateOperation" TEXT;

-- AlterTable
ALTER TABLE "ArtifactGrant" ADD COLUMN     "requiredByTeamPolicy" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "causeActionEvidenceJson" TEXT,
ADD COLUMN     "causePluginEventEvidenceJson" TEXT,
ADD COLUMN     "resultEnvelopeBytes" BYTEA,
ADD COLUMN     "workflowCheckpointEnvelopeBytes" BYTEA;

-- AlterTable
ALTER TABLE "AutomationTrigger" ADD COLUMN     "actionId" TEXT,
ADD COLUMN     "actionIdsJson" TEXT,
ADD COLUMN     "consentForAutomationId" TEXT,
ADD COLUMN     "consentForTriggerId" TEXT,
ADD COLUMN     "consentedWorkflowRevision" INTEGER,
ADD COLUMN     "mode" TEXT,
ADD COLUMN     "onFailure" TEXT,
ADD COLUMN     "phase" TEXT,
ADD COLUMN     "reachesOthers" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sessionLifecycleFilterJson" TEXT,
ADD COLUMN     "subjectKey" TEXT,
ADD COLUMN     "subjectKind" TEXT;

-- AlterTable
ALTER TABLE "Deployment" ADD COLUMN     "originRunId" TEXT,
ADD COLUMN     "restoreBackupId" TEXT;

-- AlterTable
ALTER TABLE "DeploymentEnvironment" ADD COLUMN     "dataAgentAccess" TEXT NOT NULL DEFAULT 'read',
ADD COLUMN     "dataEditorMode" TEXT NOT NULL DEFAULT 'off',
ADD COLUMN     "telemetryAppLlmCostEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "telemetryExceptionsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "telemetryMachineId" TEXT,
ADD COLUMN     "telemetryMetricsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "telemetryTokenHash" TEXT;

-- AlterTable
ALTER TABLE "DeploymentEnvironmentDeployer" DROP CONSTRAINT "DeploymentEnvironmentDeployer_pkey",
ADD COLUMN     "principalTeamId" TEXT,
ADD COLUMN     "purpose" TEXT NOT NULL,
ADD CONSTRAINT "DeploymentEnvironmentDeployer_pkey" PRIMARY KEY ("environmentId", "purpose", "principalKind", "principalId");

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "daemonStateBytes" BYTEA,
ADD COLUMN     "deploymentAppDeploymentId" TEXT,
ADD COLUMN     "metadataBytes" BYTEA,
ADD COLUMN     "terminalAuthRequestId" TEXT;

-- AlterTable
ALTER TABLE "ManagedMachine" ADD COLUMN     "presetConfigurationRevision" INTEGER,
ADD COLUMN     "presetSetupRevision" INTEGER;

-- AlterTable
ALTER TABLE "ManagedMachinePreset" ADD COLUMN     "configurationRevision" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "setupRevision" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "agentStateBytes" BYTEA,
ADD COLUMN     "metadataBytes" BYTEA;

-- AlterTable
ALTER TABLE "SessionPendingMessage" ADD COLUMN     "deliveryFailure" JSONB;

-- AlterTable
ALTER TABLE "SessionSystemRecord" ADD COLUMN     "contentBytes" BYTEA;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "reviewCreationPolicy" "TeamSessionCreationPolicy" NOT NULL DEFAULT 'private_default';

-- AlterTable
ALTER TABLE "TeamGroup" DROP COLUMN "nameKey";

-- AlterTable
ALTER TABLE "TerminalAuthRequest" ADD COLUMN     "deploymentAppEnrollment" JSONB;

-- AlterTable
ALTER TABLE "review_comments" ADD COLUMN     "review_id" TEXT;

-- DropTable
DROP TABLE "ReleasedUsername";

-- DropTable
DROP TABLE "SessionShareAccessLog";

-- CreateTable
CREATE TABLE "ProjectSourceSessionDefaults" (
    "sourceId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "defaults" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectSourceSessionDefaults_pkey" PRIMARY KEY ("sourceId")
);

-- CreateTable
CREATE TABLE "ResourceSpaceMembership" (
    "accountId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "resourceKind" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,

    CONSTRAINT "ResourceSpaceMembership_pkey" PRIMARY KEY ("accountId","spaceId","resourceKind","resourceId")
);

-- CreateTable
CREATE TABLE "ReviewMetadata" (
    "artifactId" TEXT NOT NULL,
    "projectSourceId" TEXT,
    "workflowId" TEXT,
    "subjectKind" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "currentRoundOrdinal" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ReviewMetadata_pkey" PRIMARY KEY ("artifactId")
);

-- CreateTable
CREATE TABLE "ReviewRequestedReviewer" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "roundOrdinal" INTEGER NOT NULL,
    "principalKey" TEXT NOT NULL,
    "principal" JSONB NOT NULL,
    "required" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewRequestedReviewer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewRequestedReviewerAccount" (
    "requestId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "ReviewRequestedReviewerAccount_pkey" PRIMARY KEY ("requestId","accountId")
);

-- CreateTable
CREATE TABLE "ReviewVerdict" (
    "reviewId" TEXT NOT NULL,
    "roundOrdinal" INTEGER NOT NULL,
    "accountId" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "content" JSONB,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewVerdict_pkey" PRIMARY KEY ("reviewId","roundOrdinal","accountId")
);

-- CreateTable
CREATE TABLE "review_comment_appearances" (
    "review_id" TEXT NOT NULL,
    "comment_id" TEXT NOT NULL,
    "round_ordinal" INTEGER NOT NULL,
    "source_key" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "reviewer_id" TEXT NOT NULL,
    "machine_id" TEXT,
    "session_id" TEXT,

    CONSTRAINT "review_comment_appearances_pkey" PRIMARY KEY ("comment_id","round_ordinal","source_key")
);

-- CreateIndex
CREATE INDEX "ResourceSpaceMembership_accountId_resourceKind_resourceId_idx" ON "ResourceSpaceMembership"("accountId" ASC, "resourceKind" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "ResourceSpaceMembership_resourceId_idx" ON "ResourceSpaceMembership"("resourceId" ASC);

-- CreateIndex
CREATE INDEX "ReviewMetadata_finishedAt_artifactId_idx" ON "ReviewMetadata"("finishedAt" ASC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ReviewMetadata_projectSourceId_state_artifactId_idx" ON "ReviewMetadata"("projectSourceId" ASC, "state" ASC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ReviewMetadata_state_startedAt_artifactId_idx" ON "ReviewMetadata"("state" ASC, "startedAt" DESC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ReviewMetadata_workflowId_startedAt_artifactId_idx" ON "ReviewMetadata"("workflowId" ASC, "startedAt" DESC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ReviewRequestedReviewer_reviewId_roundOrdinal_idx" ON "ReviewRequestedReviewer"("reviewId" ASC, "roundOrdinal" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ReviewRequestedReviewer_reviewId_roundOrdinal_principalKey_key" ON "ReviewRequestedReviewer"("reviewId" ASC, "roundOrdinal" ASC, "principalKey" ASC);

-- CreateIndex
CREATE INDEX "ReviewRequestedReviewerAccount_accountId_requestId_idx" ON "ReviewRequestedReviewerAccount"("accountId" ASC, "requestId" ASC);

-- CreateIndex
CREATE INDEX "ReviewVerdict_accountId_reviewId_idx" ON "ReviewVerdict"("accountId" ASC, "reviewId" ASC);

-- CreateIndex
CREATE INDEX "review_comment_appearances_review_id_round_ordinal_idx" ON "review_comment_appearances"("review_id" ASC, "round_ordinal" ASC);

-- CreateIndex
CREATE INDEX "AutomationTrigger_consent_lookup_idx" ON "AutomationTrigger"("consentForAutomationId" ASC, "consentForTriggerId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "AutomationTrigger_subject_lookup_idx" ON "AutomationTrigger"("subjectKind" ASC, "subjectKey" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentEnvironment_telemetryMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("telemetryMachineId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "Machine_deploymentAppDeploymentId_idx" ON "Machine"("deploymentAppDeploymentId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "Machine_terminalAuthRequestId_key" ON "Machine"("terminalAuthRequestId" ASC);

-- CreateIndex
CREATE INDEX "Session_active_lastActiveAt_idx" ON "Session"("active" ASC, "lastActiveAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "review_comments_review_finding_identity_key" ON "review_comments"("review_id" ASC, "finding_identity" ASC);

-- CreateIndex
CREATE INDEX "review_comments_review_id_state_updated_at_idx" ON "review_comments"("review_id" ASC, "state" ASC, "updated_at" ASC);

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_telemetryMachineId_fkey" FOREIGN KEY ("telemetryMachineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSourceSessionDefaults" ADD CONSTRAINT "ProjectSourceSessionDefaults_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "ProjectSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResourceSpaceMembership" ADD CONSTRAINT "ResourceSpaceMembership_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResourceSpaceMembership" ADD CONSTRAINT "ResourceSpaceMembership_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewMetadata" ADD CONSTRAINT "ReviewMetadata_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewRequestedReviewer" ADD CONSTRAINT "ReviewRequestedReviewer_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewRequestedReviewerAccount" ADD CONSTRAINT "ReviewRequestedReviewerAccount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewRequestedReviewerAccount" ADD CONSTRAINT "ReviewRequestedReviewerAccount_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ReviewRequestedReviewer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewVerdict" ADD CONSTRAINT "ReviewVerdict_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewVerdict" ADD CONSTRAINT "ReviewVerdict_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comment_appearances" ADD CONSTRAINT "review_comment_appearances_comment_id_fkey" FOREIGN KEY ("comment_id") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
