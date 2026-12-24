-- happier:postgres-rollback-witness Artifact_accountId_kind_idx
-- ==== kept: 20261019120000_discussion_typed_account_mentions/migration.sql (verbatim)
-- Convert only the retired plaintext Account-mention arm. Encrypted envelopes
-- and retry-equality evidence remain opaque and unchanged.
WITH parts AS (
    SELECT message."id", part.value, part.ordinality,
        part.value->>'t' = 'mention'
            AND jsonb_typeof(part.value->'accountId') = 'string'
            AND NOT (part.value ? 'participant') AS legacy
    FROM "DiscussionMessage" AS message
    CROSS JOIN LATERAL jsonb_array_elements(CASE
        WHEN message."content"->>'t' = 'plain'
            AND message."content"#>'{v,v}' = '1'::jsonb
            AND jsonb_typeof(message."content"#>'{v,parts}') = 'array'
        THEN message."content"#>'{v,parts}' ELSE '[]'::jsonb END)
        WITH ORDINALITY AS part(value, ordinality)
), converted AS (
    SELECT "id", jsonb_agg(CASE WHEN legacy THEN
        jsonb_set(value - 'accountId', '{participant}',
            jsonb_build_object('kind', 'account', 'accountId', value->'accountId'))
        ELSE value END ORDER BY ordinality) AS value
    FROM parts GROUP BY "id" HAVING bool_or(legacy)
)
UPDATE "DiscussionMessage" AS message
SET "content" = jsonb_set(message."content", '{v,parts}', converted.value)
FROM converted WHERE message."id" = converted."id";
-- ==== schema: prisma migrate diff (20261019150000_account_follow_generic_sources .. 20261021045500_personal_run_permission_progress)
-- AlterTable
ALTER TABLE "AccountSessionFollow" DROP CONSTRAINT "AccountSessionFollow_pkey",
ADD COLUMN     "deliveredDiscussionSeq" INTEGER,
ADD COLUMN     "deliveredExecutionRunPermissionKey" TEXT,
ADD COLUMN     "deliveredExecutionRunTerminalEventId" TEXT,
ADD COLUMN     "deliveredWorkflowRunRevision" INTEGER,
ADD COLUMN     "id" TEXT NOT NULL,
ADD COLUMN     "sourceDiscussionId" TEXT,
ADD COLUMN     "sourceExecutionRunId" TEXT,
ADD COLUMN     "sourceExecutionRunSessionId" TEXT,
ADD COLUMN     "sourceKey" TEXT,
ADD COLUMN     "sourceWorkflowRunId" TEXT,
ALTER COLUMN "sessionId" DROP NOT NULL,
ADD CONSTRAINT "AccountSessionFollow_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "kind" TEXT;

-- AlterTable
ALTER TABLE "SessionFollowEdge" ADD COLUMN     "deliveredExecutionRunTerminalEventId" TEXT,
ADD COLUMN     "deliveredWorkflowRunRevision" INTEGER,
ADD COLUMN     "sourceExecutionRunId" TEXT,
ADD COLUMN     "sourceExecutionRunSessionId" TEXT,
ADD COLUMN     "sourceWorkflowRunId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AccountSessionFollow_accountId_sessionId_key" ON "AccountSessionFollow"("accountId" ASC, "sessionId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountSessionFollow_accountId_sourceKey_key" ON "AccountSessionFollow"("accountId" ASC, "sourceKey" ASC);

-- CreateIndex
CREATE INDEX "AccountSessionFollow_sourceDiscussionId_idx" ON "AccountSessionFollow"("sourceDiscussionId" ASC);

-- CreateIndex
CREATE INDEX "AccountSessionFollow_sourceExecutionRunSessionId_idx" ON "AccountSessionFollow"("sourceExecutionRunSessionId" ASC);

-- CreateIndex
CREATE INDEX "AccountSessionFollow_sourceWorkflowRunId_idx" ON "AccountSessionFollow"("sourceWorkflowRunId" ASC);

-- CreateIndex
CREATE INDEX "Artifact_accountId_kind_idx" ON "Artifact"("accountId" ASC, "kind" ASC);

-- CreateIndex
CREATE INDEX "SessionFollowEdge_sourceExecutionRunSessionId_sourceExecutionRu" ON "SessionFollowEdge"("sourceExecutionRunSessionId" ASC, "sourceExecutionRunId" ASC);

-- CreateIndex
CREATE INDEX "SessionFollowEdge_sourceWorkflowRunId_idx" ON "SessionFollowEdge"("sourceWorkflowRunId" ASC);

-- AddForeignKey
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_sourceDiscussionId_fkey" FOREIGN KEY ("sourceDiscussionId") REFERENCES "Discussion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_sourceExecutionRunSessionId_fkey" FOREIGN KEY ("sourceExecutionRunSessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_sourceWorkflowRunId_fkey" FOREIGN KEY ("sourceWorkflowRunId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_sourceExecutionRunSessionId_fkey" FOREIGN KEY ("sourceExecutionRunSessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_sourceWorkflowRunId_fkey" FOREIGN KEY ("sourceWorkflowRunId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261019150000_account_follow_generic_sources .. 20261021045500_personal_run_permission_progress)
ALTER TABLE "SessionFollowEdge" DROP CONSTRAINT IF EXISTS "SessionFollowEdge_source_identity_check";
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_source_identity_check" CHECK (((("sessionId" IS NOT NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND (("sourceKey" IS NULL) OR ("sourceKey" = ('session:'::text || "sessionId"))) AND ("deliveredDiscussionSeq" IS NULL) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sessionId" IS NULL) AND ("sourceDiscussionId" IS NOT NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" = ('discussion:'::text || "sourceDiscussionId")) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NOT NULL) AND ("sourceExecutionRunId" IS NOT NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" ~~ 'execution_run:%'::text) AND ("deliveredDiscussionSeq" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NOT NULL) AND ("sourceKey" ~~ 'workflow_run:%'::text) AND ("deliveredDiscussionSeq" IS NULL) AND ("deliveredExecutionRunTerminalEventId" IS NULL))));
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_source_progress_check" CHECK (((("deliveredDiscussionSeq" IS NULL) OR ("deliveredDiscussionSeq" >= 0)) AND (("deliveredWorkflowRunRevision" IS NULL) OR ("deliveredWorkflowRunRevision" >= 0))));
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_workflow_progress_check" CHECK ((("deliveredWorkflowRunRevision" IS NULL) OR ("deliveredWorkflowRunRevision" >= 0)));
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_source_identity_check" CHECK (((("sourceSessionId" IS NOT NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" = ('session:'::text || "sourceSessionId")) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sourceSessionId" IS NULL) AND ("sourceDiscussionId" IS NOT NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" = ('discussion:'::text || "sourceDiscussionId")) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sourceSessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NOT NULL) AND ("sourceExecutionRunId" IS NOT NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" ~~ 'execution_run:%'::text) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sourceSessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NOT NULL) AND ("sourceKey" ~~ 'workflow_run:%'::text) AND ("deliveredExecutionRunTerminalEventId" IS NULL))));
-- ==== kept: 20261021120000_account_username_intent_and_release/migration.sql (verbatim)
ALTER TABLE "Account"
ADD COLUMN "usernameAutoFillEnabled" BOOLEAN NOT NULL DEFAULT true;

UPDATE "Account"
SET "usernameAutoFillEnabled" = false
WHERE "username" IS NOT NULL;

CREATE TABLE "ReleasedUsername" (
    "username" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReleasedUsername_pkey" PRIMARY KEY ("username")
);
-- ==== schema: prisma migrate diff (20261021120000_add_account_public_profile .. 20261024231000_add_session_managed_birth)
-- AlterTable
ALTER TABLE "AccountSessionFollow" DROP COLUMN "notificationLevel",
ADD COLUMN     "sourceExecutionRunMachineId" TEXT;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "attentionSeenFailureAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Discussion" ADD COLUMN     "settingsV1" JSONB;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "managedCreationId" TEXT,
ADD COLUMN     "projectKey" TEXT;

-- AlterTable
ALTER TABLE "SessionFollowEdge" ADD COLUMN     "sourceExecutionRunMachineId" TEXT;

-- DropEnum
DROP TYPE "SessionFollowNotificationLevel";

-- CreateTable
CREATE TABLE "AccountPublicProfile" (
    "accountId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "policyJson" TEXT,
    "metadataJson" TEXT,
    "queryJson" TEXT,
    "snapshotJson" TEXT,
    "layoutJson" TEXT,
    "appearanceJson" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "removedByAccountId" TEXT,
    "removalReason" TEXT,

    CONSTRAINT "AccountPublicProfile_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "Deployment" (
    "id" TEXT NOT NULL,
    "environmentId" TEXT NOT NULL,
    "targetLinkId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "operation" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "requestedByAccountId" TEXT NOT NULL,
    "actionOperationId" TEXT NOT NULL,
    "predecessorDeploymentId" TEXT,
    "rollbackOfDeploymentId" TEXT,
    "approvalId" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "contentArtifactId" TEXT NOT NULL,
    "contentHeaderVersion" INTEGER NOT NULL,
    "contentBodyVersion" INTEGER NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "Deployment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeploymentEnvironment" (
    "id" TEXT NOT NULL,
    "projectSourceId" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "protection" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "deployerMode" TEXT NOT NULL,
    "controllerMachineId" TEXT NOT NULL,
    "buildMachineId" TEXT,
    "runtimeTargetLinkId" TEXT,
    "contentArtifactId" TEXT NOT NULL,
    "contentHeaderVersion" INTEGER NOT NULL,
    "contentBodyVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "DeploymentEnvironment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeploymentTargetLink" (
    "id" TEXT NOT NULL,
    "environmentId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "role" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "hostTargetId" TEXT NOT NULL,
    "targetKind" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "activeDeploymentId" TEXT,
    "contentArtifactId" TEXT NOT NULL,
    "contentHeaderVersion" INTEGER NOT NULL,
    "contentBodyVersion" INTEGER NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "DeploymentTargetLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeploymentTargetLinkMachine" (
    "targetLinkId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "installationId" TEXT NOT NULL,
    "state" TEXT NOT NULL,

    CONSTRAINT "DeploymentTargetLinkMachine_pkey" PRIMARY KEY ("targetLinkId","machineId")
);

-- CreateTable
CREATE TABLE "DiscussionAttachment" (
    "blobId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "encryptionMode" TEXT NOT NULL,
    "storedSizeBytes" BIGINT NOT NULL,

    CONSTRAINT "DiscussionAttachment_pkey" PRIMARY KEY ("blobId")
);

-- CreateIndex
CREATE INDEX "Deployment_actionOperationId_idx" ON "Deployment"("actionOperationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "Deployment_environmentId_requestKey_key" ON "Deployment"("environmentId" ASC, "requestKey" ASC);

-- CreateIndex
CREATE INDEX "Deployment_environmentId_requestedAt_id_idx" ON "Deployment"("environmentId" ASC, "requestedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "Deployment_environmentId_state_id_idx" ON "Deployment"("environmentId" ASC, "state" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentEnvironment_buildMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("buildMachineId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentEnvironment_controllerMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("controllerMachineId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentEnvironment_projectSourceId_deletedAt_id_idx" ON "DeploymentEnvironment"("projectSourceId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "DeploymentEnvironment_runtimeTargetLinkId_key" ON "DeploymentEnvironment"("runtimeTargetLinkId" ASC);

-- CreateIndex
CREATE INDEX "DeploymentTargetLink_environmentId_role_deletedAt_id_idx" ON "DeploymentTargetLink"("environmentId" ASC, "role" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentTargetLinkMachine_machineId_targetLinkId_idx" ON "DeploymentTargetLinkMachine"("machineId" ASC, "targetLinkId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "DeploymentTargetLinkMachine_targetLinkId_position_key" ON "DeploymentTargetLinkMachine"("targetLinkId" ASC, "position" ASC);

-- CreateIndex
CREATE INDEX "DiscussionAttachment_messageId_idx" ON "DiscussionAttachment"("messageId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "DiscussionAttachment_storageKey_key" ON "DiscussionAttachment"("storageKey" ASC);

-- CreateIndex
CREATE INDEX "AccountSessionFollow_sourceExecutionRunMachineId_idx" ON "AccountSessionFollow"("sourceExecutionRunMachineId" ASC);

-- CreateIndex
CREATE INDEX "Session_account_managed_creation_idx" ON "Session"("accountId" ASC, "managedCreationId" ASC);

-- CreateIndex
CREATE INDEX "SessionFollowEdge_executionRunMachineSource_idx" ON "SessionFollowEdge"("sourceExecutionRunMachineId" ASC, "sourceExecutionRunId" ASC);

-- AddForeignKey
ALTER TABLE "AccountPublicProfile" ADD CONSTRAINT "AccountPublicProfile_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_sourceExecutionRunMachineId_fkey" FOREIGN KEY ("sourceExecutionRunMachineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_predecessorDeploymentId_fkey" FOREIGN KEY ("predecessorDeploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_requestedByAccountId_fkey" FOREIGN KEY ("requestedByAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_rollbackOfDeploymentId_fkey" FOREIGN KEY ("rollbackOfDeploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_targetLinkId_fkey" FOREIGN KEY ("targetLinkId") REFERENCES "DeploymentTargetLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_buildMachineId_fkey" FOREIGN KEY ("buildMachineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_controllerMachineId_fkey" FOREIGN KEY ("controllerMachineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_projectSourceId_fkey" FOREIGN KEY ("projectSourceId") REFERENCES "ProjectSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_runtimeTargetLinkId_fkey" FOREIGN KEY ("runtimeTargetLinkId") REFERENCES "DeploymentTargetLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_activeDeploymentId_fkey" FOREIGN KEY ("activeDeploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLinkMachine" ADD CONSTRAINT "DeploymentTargetLinkMachine_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLinkMachine" ADD CONSTRAINT "DeploymentTargetLinkMachine_targetLinkId_fkey" FOREIGN KEY ("targetLinkId") REFERENCES "DeploymentTargetLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscussionAttachment" ADD CONSTRAINT "DiscussionAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "DiscussionMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_managedCreationId_fkey" FOREIGN KEY ("managedCreationId") REFERENCES "ManagedMachine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_sourceExecutionRunMachineId_fkey" FOREIGN KEY ("sourceExecutionRunMachineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "ManagedMachine_homeId_custodianAccountId_archivedAt_createdAt_i" RENAME TO "ManagedMachine_home_custodian_archived_idx";

-- RenameIndex
ALTER INDEX "SessionFollowEdge_sourceExecutionRunSessionId_sourceExecutionRu" RENAME TO "SessionFollowEdge_executionRunSource_idx";
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261021120000_add_account_public_profile .. 20261024231000_add_session_managed_birth)
ALTER TABLE "AccountSessionFollow" DROP CONSTRAINT IF EXISTS "AccountSessionFollow_source_identity_check";
ALTER TABLE "SessionFollowEdge" DROP CONSTRAINT IF EXISTS "SessionFollowEdge_source_identity_check";
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_values_check" CHECK (((revision >= 1) AND ("contentHeaderVersion" >= 1) AND ("contentBodyVersion" >= 1) AND (operation = ANY (ARRAY['deploy'::text, 'rollback'::text, 'promote'::text, 'teardown'::text])) AND (state = ANY (ARRAY['queued'::text, 'waitingApproval'::text, 'running'::text, 'running_unverified'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text, 'outcome_unknown'::text]))));
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_values_check" CHECK (((revision >= 1) AND ("contentHeaderVersion" >= 1) AND ("contentBodyVersion" >= 1) AND (protection = ANY (ARRAY['production'::text, 'nonProduction'::text])) AND (purpose = ANY (ARRAY['standard'::text, 'preview'::text])) AND ("deployerMode" = ANY (ARRAY['managers'::text, 'members'::text, 'chosen'::text]))));
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_values_check" CHECK (((revision >= 1) AND ("contentHeaderVersion" >= 1) AND ("contentBodyVersion" >= 1) AND (role = 'runtime'::text) AND ("sourceKind" = 'host'::text) AND ("targetKind" = 'ownServer'::text) AND (state = ANY (ARRAY['none'::text, 'configured'::text, 'provisioned'::text, 'deployed'::text]))));
ALTER TABLE "DeploymentTargetLinkMachine" ADD CONSTRAINT "DeploymentTargetLinkMachine_values_check" CHECK ((("position" >= 0) AND (state = ANY (ARRAY['joining'::text, 'active'::text]))));
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_source_identity_check" CHECK (((("sessionId" IS NOT NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND (("sourceKey" IS NULL) OR ("sourceKey" = ('session:'::text || "sessionId"))) AND ("deliveredDiscussionSeq" IS NULL) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sessionId" IS NULL) AND ("sourceDiscussionId" IS NOT NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" IS NOT NULL) AND ("sourceKey" = ('discussion:'::text || "sourceDiscussionId")) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ((("sourceExecutionRunSessionId" IS NOT NULL) AND ("sourceExecutionRunMachineId" IS NULL)) OR (("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NOT NULL))) AND ("sourceExecutionRunId" IS NOT NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" IS NOT NULL) AND (substr("sourceKey", 1, 14) = 'execution_run:'::text) AND ("deliveredDiscussionSeq" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NOT NULL) AND ("sourceKey" IS NOT NULL) AND (substr("sourceKey", 1, 13) = 'workflow_run:'::text) AND ("deliveredDiscussionSeq" IS NULL) AND ("deliveredExecutionRunTerminalEventId" IS NULL))));
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_source_identity_check" CHECK (((("sourceSessionId" IS NOT NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" = ('session:'::text || "sourceSessionId")) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sourceSessionId" IS NULL) AND ("sourceDiscussionId" IS NOT NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NULL) AND ("sourceKey" = ('discussion:'::text || "sourceDiscussionId")) AND ("deliveredExecutionRunTerminalEventId" IS NULL) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sourceSessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ((("sourceExecutionRunSessionId" IS NOT NULL) AND ("sourceExecutionRunMachineId" IS NULL)) OR (("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NOT NULL))) AND ("sourceExecutionRunId" IS NOT NULL) AND ("sourceWorkflowRunId" IS NULL) AND (substr("sourceKey", 1, 14) = 'execution_run:'::text) AND ("deliveredWorkflowRunRevision" IS NULL)) OR (("sourceSessionId" IS NULL) AND ("sourceDiscussionId" IS NULL) AND ("sourceExecutionRunSessionId" IS NULL) AND ("sourceExecutionRunMachineId" IS NULL) AND ("sourceExecutionRunId" IS NULL) AND ("sourceWorkflowRunId" IS NOT NULL) AND (substr("sourceKey", 1, 13) = 'workflow_run:'::text) AND ("deliveredExecutionRunTerminalEventId" IS NULL))));
-- ==== kept: 20261025073000_discussion_list_summaries/migration.sql (verbatim)
ALTER TABLE "Discussion" ADD COLUMN "roundOutcomeV1" JSONB;
ALTER TABLE "Discussion" ADD COLUMN "openCommentCount" INTEGER NOT NULL DEFAULT 0;

-- Root identity is already server-visible; never open authored content to backfill.
UPDATE "Discussion" d SET "openCommentCount" = (
    SELECT COUNT(*) FROM "DiscussionMessage" m
    WHERE m."discussionId" = d."id" AND m."replyTargetV1"->>'kind' = 'doc_passage'
        AND m."replyTargetV1"->'doc'->'ref'->>'artifactId' = d."anchorV1"->'doc'->'ref'->>'artifactId'
) WHERE d."anchorV1"->>'kind' = 'doc';
-- ==== schema: prisma migrate diff (20261025090000_artifact_approval_query_hints .. 20261025125000_qualify_automation_catalog_status_machine)
-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "approvalSessionId" TEXT,
ADD COLUMN     "approvalState" TEXT;

-- AlterTable
ALTER TABLE "AutomationEventSourceCatalogStatus" DROP CONSTRAINT "AutomationEventSourceCatalogStatus_pkey",
ADD CONSTRAINT "AutomationEventSourceCatalogStatus_pkey" PRIMARY KEY ("accountId", "eventPluginId", "reporterMachineId", "reporterMaterializationId", "scopeKey");

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "managedCreationId" TEXT;

-- CreateIndex
CREATE INDEX "Artifact_accountId_approvalSessionId_updatedAt_id_idx" ON "Artifact"("accountId" ASC, "approvalSessionId" ASC, "updatedAt" DESC, "id" ASC);

-- CreateIndex
CREATE INDEX "Artifact_accountId_kind_approvalState_updatedAt_id_idx" ON "Artifact"("accountId" ASC, "kind" ASC, "approvalState" ASC, "updatedAt" DESC, "id" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_account_managed_creation_idx" ON "AutomationRun"("accountId" ASC, "managedCreationId" ASC);

-- AddForeignKey
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_managedCreationId_fkey" FOREIGN KEY ("managedCreationId") REFERENCES "ManagedMachine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20261026111000_automation_managed_target/migration.sql (verbatim)
ALTER TABLE "Automation" ADD COLUMN "managedTargetHomeId" TEXT;
ALTER TABLE "Automation" ADD COLUMN "managedTargetManagedId" TEXT;
ALTER TABLE "Automation" ADD COLUMN "managedTargetIndexed" BOOLEAN NOT NULL DEFAULT false;
-- Legacy Session targets and the exact canonical observation-only marker cannot execute a managed Workflow action.
UPDATE "Automation" SET "managedTargetIndexed" = true WHERE "targetType" IS NOT NULL
    OR "templateCiphertext" = '{"kind":"observationOnly","templateVersion":' || "templateVersion"::text || '}';
CREATE INDEX "Automation_account_managed_target_idx" ON "Automation"("accountId", "deletedAt", "managedTargetIndexed", "managedTargetHomeId", "managedTargetManagedId");
CREATE INDEX "Automation_account_managed_unknown_idx" ON "Automation"("accountId", "deletedAt", "managedTargetIndexed", "updatedAt" DESC, "id" ASC);
-- ==== schema: prisma migrate diff (20261026172000_rename_machine_setup_columns .. 20261111090000_home_session_defaults)
-- AlterEnum
ALTER TYPE "AutomationScheduleKind" ADD VALUE 'once';

-- DropIndex
DROP INDEX "PluginCollectionRow_account_live_idx";

-- DropIndex
DROP INDEX "plugin_webhook_endpoint_account_contribution_source_key";

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "pluginCollectionEncodedBytes" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "pluginCollectionRows" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "AccountApiToken" ADD COLUMN     "deploymentConsent" JSONB;

-- AlterTable
ALTER TABLE "AccountEncryptionTransitionCollectionStage" ADD COLUMN     "recipientKeyEnvelopes" JSONB;

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "transcriptVisualPublication" JSONB;

-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "deploymentEnvironmentId" TEXT,
ADD COLUMN     "deploymentPreviewRole" TEXT;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "originDiscussionId" TEXT;

-- AlterTable
ALTER TABLE "AutomationRunAssignment" ADD COLUMN     "admittedMachineInstallationId" TEXT;

-- AlterTable
ALTER TABLE "AutomationTrigger" ADD COLUMN     "scheduledAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Deployment" ADD COLUMN     "acceptedBuildInstallationId" TEXT,
ADD COLUMN     "acceptedBuildMachineId" TEXT,
ADD COLUMN     "acceptedControllerInstallationId" TEXT,
ADD COLUMN     "acceptedControllerMachineId" TEXT,
ADD COLUMN     "acceptedRequestEnvelopeDigest" TEXT,
ADD COLUMN     "promotedFromDeploymentId" TEXT,
ADD COLUMN     "teardownProof" JSONB;

-- AlterTable
ALTER TABLE "DeploymentEnvironment" ADD COLUMN     "edgeMachineId" TEXT,
ADD COLUMN     "pendingDeployContent" JSONB,
ADD COLUMN     "previewCompanionOfEnvironmentId" TEXT,
ADD COLUMN     "previewPullRequestId" TEXT,
ADD COLUMN     "previewRepositoryId" TEXT,
ADD COLUMN     "previewTargetLinkId" TEXT,
ADD COLUMN     "previewTemplateEnvironmentId" TEXT,
ADD COLUMN     "referencedSavedSecretRevisions" JSONB;

-- AlterTable
ALTER TABLE "DeploymentTargetLink" ADD COLUMN     "contributionLocalId" TEXT,
ADD COLUMN     "detachedAt" TIMESTAMP(3),
ADD COLUMN     "installationId" TEXT,
ADD COLUMN     "machineId" TEXT,
ADD COLUMN     "pluginId" TEXT,
ADD COLUMN     "predecessorTargetLinkId" TEXT,
ALTER COLUMN "hostTargetId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "HomeGovernancePolicy" ADD COLUMN     "sessionDefaults" JSONB;

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "presenceTransitions" TEXT;

-- AlterTable
ALTER TABLE "MachinePool" ADD COLUMN     "teamId" TEXT;

-- AlterTable
ALTER TABLE "ManagedMachine" DROP COLUMN "environmentSetup",
ADD COLUMN     "machineSetup" JSONB,
ALTER COLUMN "controllerMachineId" DROP NOT NULL,
ALTER COLUMN "controllerInstallationId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ManagedMachinePreset" DROP COLUMN "environment",
ADD COLUMN     "setup" JSONB,
ADD COLUMN     "teamAcquireDelegated" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "launch" DROP NOT NULL,
ALTER COLUMN "controllerMachineId" DROP NOT NULL,
ALTER COLUMN "controllerInstallationId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "PluginCollectionIndexState" ADD COLUMN     "quotaPrefixCounts" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "PluginWebhookEndpoint" ADD COLUMN     "checkId" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "checkIdDigest" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "lastAcceptedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ProjectSource" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "owner" JSONB,
ALTER COLUMN "repository" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "displayProjectionV1" TEXT,
ADD COLUMN     "usageTimingV1" JSONB;

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "usageTimingV1" JSONB;

-- AlterTable
ALTER TABLE "SessionPendingMessage" ADD COLUMN     "usageTimingV1" JSONB;

-- AlterTable
ALTER TABLE "SessionTeamCredentialBinding" ADD COLUMN     "nativeDeliveryJson" TEXT,
ADD COLUMN     "nativeManagedId" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "managedDefaults" JSONB;

-- AlterTable
ALTER TABLE "TeamCredentialActivityEvent" ADD COLUMN     "copyOutcome" TEXT,
ADD COLUMN     "copyRequestedAt" TIMESTAMP(3),
ADD COLUMN     "deviceId" TEXT,
ADD COLUMN     "outcome" TEXT,
ADD COLUMN     "ownerAccountId" TEXT,
ADD COLUMN     "resourceRevision" INTEGER,
ADD COLUMN     "subjectKind" TEXT NOT NULL DEFAULT 'team_credential',
ALTER COLUMN "teamId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "UsageEvent" ALTER COLUMN "inputTokens" DROP NOT NULL,
ALTER COLUMN "inputTokens" DROP DEFAULT,
ALTER COLUMN "outputTokens" DROP NOT NULL,
ALTER COLUMN "outputTokens" DROP DEFAULT,
ALTER COLUMN "reasoningTokens" DROP NOT NULL,
ALTER COLUMN "reasoningTokens" DROP DEFAULT,
ALTER COLUMN "cacheReadTokens" DROP NOT NULL,
ALTER COLUMN "cacheReadTokens" DROP DEFAULT,
ALTER COLUMN "cacheWriteTokens" DROP NOT NULL,
ALTER COLUMN "cacheWriteTokens" DROP DEFAULT,
ALTER COLUMN "totalTokens" DROP NOT NULL,
ALTER COLUMN "totalTokens" DROP DEFAULT,
ALTER COLUMN "reportedCostUsd" DROP NOT NULL,
ALTER COLUMN "reportedCostUsd" DROP DEFAULT,
ALTER COLUMN "estimatedCostUsd" DROP NOT NULL,
ALTER COLUMN "estimatedCostUsd" DROP DEFAULT,
ALTER COLUMN "invoiceCostUsd" DROP NOT NULL,
ALTER COLUMN "invoiceCostUsd" DROP DEFAULT;

-- CreateTable
CREATE TABLE "ArtifactSignedInLink" (
    "artifactId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "encryptedDataKey" BYTEA,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArtifactSignedInLink_pkey" PRIMARY KEY ("artifactId")
);

-- CreateTable
CREATE TABLE "ArtifactTemplateAcceptedVersion" (
    "artifactId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "copyId" TEXT NOT NULL,
    "acceptedVersion" TEXT NOT NULL,
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactTemplateAcceptedVersion_pkey" PRIMARY KEY ("artifactId","recipientAccountId","copyId")
);

-- CreateTable
CREATE TABLE "DeploymentDomain" (
    "id" TEXT NOT NULL,
    "environmentId" TEXT NOT NULL,
    "targetLinkId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "state" TEXT NOT NULL,
    "capturedPlacements" JSONB,
    "contentArtifactId" TEXT NOT NULL,
    "contentHeaderVersion" INTEGER NOT NULL,
    "contentBodyVersion" INTEGER NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "DeploymentDomain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeploymentEnvironmentDeployer" (
    "environmentId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "principalId" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeploymentEnvironmentDeployer_pkey" PRIMARY KEY ("environmentId","principalKind","principalId")
);

-- CreateTable
CREATE TABLE "MachineSecretGrant" (
    "subjectKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "environmentId" TEXT,
    "resourceId" TEXT,
    "resourceRevision" INTEGER,
    "phase" TEXT,
    "name" TEXT,
    "providerPluginId" TEXT,
    "providerLocalId" TEXT,
    "connectorId" TEXT,
    "contentEnvelope" TEXT NOT NULL,

    CONSTRAINT "MachineSecretGrant_pkey" PRIMARY KEY ("subjectKey")
);

-- CreateTable
CREATE TABLE "PluginCollectionAccountGrant" (
    "rowDbId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginCollectionAccountGrant_pkey" PRIMARY KEY ("rowDbId","accountId")
);

-- CreateTable
CREATE TABLE "PluginCollectionContractUsage" (
    "accountId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "rows" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "PluginCollectionContractUsage_pkey" PRIMARY KEY ("accountId","contractId")
);

-- CreateTable
CREATE TABLE "PluginCollectionGroupGrant" (
    "rowDbId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginCollectionGroupGrant_pkey" PRIMARY KEY ("rowDbId","teamGroupId")
);

-- CreateTable
CREATE TABLE "PluginCollectionKeyEnvelope" (
    "rowDbId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginCollectionKeyEnvelope_pkey" PRIMARY KEY ("rowDbId","recipientAccountId")
);

-- CreateTable
CREATE TABLE "PluginCollectionTeamGrant" (
    "rowDbId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginCollectionTeamGrant_pkey" PRIMARY KEY ("rowDbId","teamId")
);

-- CreateTable
CREATE TABLE "PluginCollectionUsage" (
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "rows" BIGINT NOT NULL DEFAULT 0,
    "encodedBytes" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "PluginCollectionUsage_pkey" PRIMARY KEY ("accountId","pluginId","collectionId")
);

-- CreateTable
CREATE TABLE "ProjectDeploymentDefaults" (
    "projectSourceId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "contentArtifactId" TEXT,
    "contentHeaderVersion" INTEGER,
    "contentBodyVersion" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectDeploymentDefaults_pkey" PRIMARY KEY ("projectSourceId")
);

-- CreateTable
CREATE TABLE "TaskAccountGrant" (
    "taskId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskAccountGrant_pkey" PRIMARY KEY ("taskId","accountId")
);

-- CreateTable
CREATE TABLE "TaskGroupGrant" (
    "taskId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskGroupGrant_pkey" PRIMARY KEY ("taskId","teamGroupId")
);

-- CreateTable
CREATE TABLE "TaskKeyEnvelope" (
    "taskId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskKeyEnvelope_pkey" PRIMARY KEY ("taskId","recipientAccountId")
);

-- CreateTable
CREATE TABLE "TaskTeamGrant" (
    "taskId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskTeamGrant_pkey" PRIMARY KEY ("taskId","teamId")
);

-- CreateTable
CREATE TABLE "UsageAccountingProjection" (
    "recordKey" VARCHAR(64) NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "subjectHash" VARCHAR(64),
    "itemKey" VARCHAR(64),
    "sessionId" TEXT,
    "observedAtMs" BIGINT NOT NULL,
    "validFromMs" BIGINT NOT NULL,
    "validUntilMs" BIGINT,
    "ordinal" INTEGER,
    "payload" TEXT NOT NULL,

    CONSTRAINT "UsageAccountingProjection_pkey" PRIMARY KEY ("recordKey")
);

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactSignedInLink_tokenHash_key" ON "ArtifactSignedInLink"("tokenHash" ASC);

-- CreateIndex
CREATE INDEX "DeploymentDomain_environmentId_deletedAt_id_idx" ON "DeploymentDomain"("environmentId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentDomain_environmentId_state_id_idx" ON "DeploymentDomain"("environmentId" ASC, "state" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "MSG_environment_installation_idx" ON "MachineSecretGrant"("environmentId" ASC, "machineId" ASC, "installationId" ASC);

-- CreateIndex
CREATE INDEX "MSG_installation_idx" ON "MachineSecretGrant"("machineId" ASC, "installationId" ASC);

-- CreateIndex
CREATE INDEX "MSG_resource_idx" ON "MachineSecretGrant"("resourceId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionAccountGrant_accountId_rowDbId_idx" ON "PluginCollectionAccountGrant"("accountId" ASC, "rowDbId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionGroupGrant_teamGroupId_rowDbId_idx" ON "PluginCollectionGroupGrant"("teamGroupId" ASC, "rowDbId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionKeyEnvelope_recipientAccountId_rowDbId_idx" ON "PluginCollectionKeyEnvelope"("recipientAccountId" ASC, "rowDbId" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionTeamGrant_teamId_rowDbId_idx" ON "PluginCollectionTeamGrant"("teamId" ASC, "rowDbId" ASC);

-- CreateIndex
CREATE INDEX "ProjectDeploymentDefaults_contentArtifactId_idx" ON "ProjectDeploymentDefaults"("contentArtifactId" ASC);

-- CreateIndex
CREATE INDEX "TaskAccountGrant_accountId_taskId_idx" ON "TaskAccountGrant"("accountId" ASC, "taskId" ASC);

-- CreateIndex
CREATE INDEX "TaskGroupGrant_teamGroupId_taskId_idx" ON "TaskGroupGrant"("teamGroupId" ASC, "taskId" ASC);

-- CreateIndex
CREATE INDEX "TaskKeyEnvelope_recipientAccountId_taskId_idx" ON "TaskKeyEnvelope"("recipientAccountId" ASC, "taskId" ASC);

-- CreateIndex
CREATE INDEX "TaskTeamGrant_teamId_taskId_idx" ON "TaskTeamGrant"("teamId" ASC, "taskId" ASC);

-- CreateIndex
CREATE INDEX "UsageAccountingProjection_accountId_kind_itemKey_idx" ON "UsageAccountingProjection"("accountId" ASC, "kind" ASC, "itemKey" ASC);

-- CreateIndex
CREATE INDEX "UsageAccountingProjection_accountId_kind_observedAtMs_idx" ON "UsageAccountingProjection"("accountId" ASC, "kind" ASC, "observedAtMs" ASC);

-- CreateIndex
CREATE INDEX "UsageAccountingProjection_accountId_kind_sessionId_idx" ON "UsageAccountingProjection"("accountId" ASC, "kind" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "UsageAccountingProjection_accountId_kind_subjectHash_idx" ON "UsageAccountingProjection"("accountId" ASC, "kind" ASC, "subjectHash" ASC);

-- CreateIndex
CREATE INDEX "Automation_deploymentEnvironmentId_deletedAt_id_idx" ON "Automation"("deploymentEnvironmentId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_originDiscussion_created_id_idx" ON "AutomationRun"("originDiscussionId" ASC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "Deployment_acceptedBuildMachineId_state_id_idx" ON "Deployment"("acceptedBuildMachineId" ASC, "state" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "Deployment_acceptedControllerMachineId_state_id_idx" ON "Deployment"("acceptedControllerMachineId" ASC, "state" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentEnvironment_edgeMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("edgeMachineId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "DeploymentEnvironment_previewCompanionOfEnvironmentId_key" ON "DeploymentEnvironment"("previewCompanionOfEnvironmentId" ASC);

-- CreateIndex
CREATE INDEX "DeploymentEnvironment_preview_scope_idx" ON "DeploymentEnvironment"("previewPullRequestId" ASC, "purpose" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentTargetLink_machineId_deletedAt_id_idx" ON "DeploymentTargetLink"("machineId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "DeploymentTargetLink_pluginId_contributionLocalId_idx" ON "DeploymentTargetLink"("pluginId" ASC, "contributionLocalId" ASC);

-- CreateIndex
CREATE INDEX "MachinePool_teamId_id_idx" ON "MachinePool"("teamId" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionRow_account_live_idx" ON "PluginCollectionRow"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "deletedAt" ASC, "revision" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "plugin_webhook_endpoint_account_contribution_source_key" ON "PluginWebhookEndpoint"("accountId" ASC, "pluginId" ASC, "webhookContributionId" ASC, "sourceInstanceId" ASC, "checkIdDigest" ASC);

-- CreateIndex
CREATE INDEX "Session_listing_hosted_activity_idx" ON "Session"("accountId" ASC, "currentStorageState" ASC, "meaningfulActivityAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "Session_listing_state_snapshot_idx" ON "Session"("accountId" ASC, "currentStorageState" ASC, "materializedThroughSourceAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "STCB_native_managed_idx" ON "SessionTeamCredentialBinding"("nativeManagedId" ASC);

-- CreateIndex
CREATE INDEX "CredentialActivity_owner_resource_cursor_idx" ON "TeamCredentialActivityEvent"("ownerAccountId" ASC, "resourceId" ASC, "createdAt" ASC, "id" ASC);

-- AddForeignKey
ALTER TABLE "ArtifactSignedInLink" ADD CONSTRAINT "ArtifactSignedInLink_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSignedInLink" ADD CONSTRAINT "ArtifactSignedInLink_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactTemplateAcceptedVersion" ADD CONSTRAINT "ArtifactTemplateAcceptedVersion_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactTemplateAcceptedVersion" ADD CONSTRAINT "ArtifactTemplateAcceptedVersion_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Automation" ADD CONSTRAINT "Automation_deploymentEnvironmentId_fkey" FOREIGN KEY ("deploymentEnvironmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_promotedFromDeploymentId_fkey" FOREIGN KEY ("promotedFromDeploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentDomain" ADD CONSTRAINT "DeploymentDomain_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentDomain" ADD CONSTRAINT "DeploymentDomain_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentDomain" ADD CONSTRAINT "DeploymentDomain_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentDomain" ADD CONSTRAINT "DeploymentDomain_targetLinkId_fkey" FOREIGN KEY ("targetLinkId") REFERENCES "DeploymentTargetLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_edgeMachineId_fkey" FOREIGN KEY ("edgeMachineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_previewCompanionOfEnvironmentId_fkey" FOREIGN KEY ("previewCompanionOfEnvironmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_previewRepositoryId_fkey" FOREIGN KEY ("previewRepositoryId") REFERENCES "ProjectSource"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_previewTargetLinkId_fkey" FOREIGN KEY ("previewTargetLinkId") REFERENCES "DeploymentTargetLink"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_previewTemplateEnvironmentId_fkey" FOREIGN KEY ("previewTemplateEnvironmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironmentDeployer" ADD CONSTRAINT "DeploymentEnvironmentDeployer_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEnvironmentDeployer" ADD CONSTRAINT "DeploymentEnvironmentDeployer_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_predecessorTargetLinkId_fkey" FOREIGN KEY ("predecessorTargetLinkId") REFERENCES "DeploymentTargetLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachinePool" ADD CONSTRAINT "MachinePool_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineSecretGrant" ADD CONSTRAINT "MachineSecretGrant_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineSecretGrant" ADD CONSTRAINT "MachineSecretGrant_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineSecretGrant" ADD CONSTRAINT "MachineSecretGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "SavedSecretResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionAccountGrant" ADD CONSTRAINT "PluginCollectionAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionAccountGrant" ADD CONSTRAINT "PluginCollectionAccountGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionAccountGrant" ADD CONSTRAINT "PluginCollectionAccountGrant_rowDbId_fkey" FOREIGN KEY ("rowDbId") REFERENCES "PluginCollectionRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionContractUsage" ADD CONSTRAINT "PluginCollectionContractUsage_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionContractUsage" ADD CONSTRAINT "PluginCollectionContractUsage_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "PluginCollectionContract"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionGroupGrant" ADD CONSTRAINT "PluginCollectionGroupGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionGroupGrant" ADD CONSTRAINT "PluginCollectionGroupGrant_rowDbId_fkey" FOREIGN KEY ("rowDbId") REFERENCES "PluginCollectionRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionGroupGrant" ADD CONSTRAINT "PluginCollectionGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionKeyEnvelope" ADD CONSTRAINT "PluginCollectionKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionKeyEnvelope" ADD CONSTRAINT "PluginCollectionKeyEnvelope_rowDbId_fkey" FOREIGN KEY ("rowDbId") REFERENCES "PluginCollectionRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionTeamGrant" ADD CONSTRAINT "PluginCollectionTeamGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionTeamGrant" ADD CONSTRAINT "PluginCollectionTeamGrant_rowDbId_fkey" FOREIGN KEY ("rowDbId") REFERENCES "PluginCollectionRow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionTeamGrant" ADD CONSTRAINT "PluginCollectionTeamGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionUsage" ADD CONSTRAINT "PluginCollectionUsage_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectDeploymentDefaults" ADD CONSTRAINT "ProjectDeploymentDefaults_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectDeploymentDefaults" ADD CONSTRAINT "ProjectDeploymentDefaults_projectSourceId_fkey" FOREIGN KEY ("projectSourceId") REFERENCES "ProjectSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskAccountGrant" ADD CONSTRAINT "TaskAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskAccountGrant" ADD CONSTRAINT "TaskAccountGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskAccountGrant" ADD CONSTRAINT "TaskAccountGrant_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "UserKVStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskGroupGrant" ADD CONSTRAINT "TaskGroupGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskGroupGrant" ADD CONSTRAINT "TaskGroupGrant_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "UserKVStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskGroupGrant" ADD CONSTRAINT "TaskGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskKeyEnvelope" ADD CONSTRAINT "TaskKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskKeyEnvelope" ADD CONSTRAINT "TaskKeyEnvelope_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "UserKVStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskTeamGrant" ADD CONSTRAINT "TaskTeamGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskTeamGrant" ADD CONSTRAINT "TaskTeamGrant_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "UserKVStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskTeamGrant" ADD CONSTRAINT "TaskTeamGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialActivityEvent" ADD CONSTRAINT "TeamCredentialActivityEvent_ownerAccountId_fkey" FOREIGN KEY ("ownerAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageAccountingProjection" ADD CONSTRAINT "UsageAccountingProjection_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
