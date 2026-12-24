-- happier:postgres-rollback-witness AccountApiToken
-- ==== schema: prisma migrate diff (20260822120000_add_plugin_collection_account_live_scan_index .. 20260905220000_add_session_discussions)
-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "automationMaxActiveRunsPerMachine" INTEGER NOT NULL DEFAULT 4,
ADD COLUMN     "automationRunRetention" TEXT NOT NULL DEFAULT 'thirtyDays',
ADD COLUMN     "preferredHomeServerIdentityId" TEXT,
ADD COLUMN     "tokenEpoch" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "AccountAuthRequest" ADD COLUMN     "tokenEncrypted" TEXT;

-- AlterTable
ALTER TABLE "AccountEncryptionTransition" ADD COLUMN     "targetPasswordCredential" JSONB,
ADD COLUMN     "targetPasswordRevision" INTEGER;

-- AlterTable
ALTER TABLE "AuthPairingSession" ADD COLUMN     "approvalStatus" TEXT,
ADD COLUMN     "decidedAt" TIMESTAMP(3),
ADD COLUMN     "flow" TEXT NOT NULL DEFAULT 'direct_qr',
ADD COLUMN     "requestedBindingProof" TEXT,
ADD COLUMN     "requesterIssuerServerIdentityId" TEXT,
ADD COLUMN     "requesterIssuerSubjectId" TEXT;

-- AlterTable
ALTER TABLE "PluginWebhookEndpoint" ADD COLUMN     "providerConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "targetIntentEpoch" INTEGER;

-- AlterTable
ALTER TABLE "SessionPendingMessage" ADD COLUMN     "targetExecutionRunId" TEXT;

-- AlterTable
ALTER TABLE "TerminalAuthRequest" ADD COLUMN     "approvalTokenEpoch" INTEGER,
ADD COLUMN     "authenticationEvidence" JSONB;

-- CreateTable
CREATE TABLE "AccountApiToken" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "displayPrefix" TEXT NOT NULL,
    "secretDigest" TEXT NOT NULL,
    "encryptionAccess" JSONB,
    "authenticationEvidence" JSONB,
    "label" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "AccountApiToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountDirectoryLink" (
    "accountId" TEXT NOT NULL,
    "issuerServerIdentityId" TEXT NOT NULL,
    "issuerSubjectId" TEXT NOT NULL,
    "issuerSigningKeyId" TEXT NOT NULL,
    "issuerSigningPublicKey" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountDirectoryLink_pkey" PRIMARY KEY ("issuerServerIdentityId","issuerSubjectId")
);

-- CreateTable
CREATE TABLE "AccountEmail" (
    "accountId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,

    CONSTRAINT "AccountEmail_pkey" PRIMARY KEY ("accountId","normalizedEmail")
);

-- CreateTable
CREATE TABLE "AccountHomeDirectoryEntry" (
    "accountId" TEXT NOT NULL,
    "homeServerIdentityId" TEXT NOT NULL,
    "canonicalServerUrl" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "connectionDescriptor" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountHomeDirectoryEntry_pkey" PRIMARY KEY ("accountId","homeServerIdentityId")
);

-- CreateTable
CREATE TABLE "AccountPasswordCredential" (
    "accountId" TEXT NOT NULL,
    "credential" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "AccountPasswordCredential_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "KeyChallengeV2" (
    "id" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "audienceOrigin" TEXT NOT NULL,
    "audienceServerIdentityId" TEXT,
    "expectedAccountId" TEXT,
    "operationKind" TEXT,
    "operationDigest" TEXT,
    "verifiedNativeMethodId" TEXT,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "KeyChallengeV2_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginCollectionAbsenceEpoch" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginCollectionAbsenceEpoch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionDiscussion" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "creationLocalId" TEXT NOT NULL,
    "creationEqualityEvidenceV1" JSONB NOT NULL,
    "createdByAccountId" TEXT,
    "titleContent" JSONB NOT NULL,
    "messageSeq" INTEGER NOT NULL DEFAULT 0,
    "lastMessageAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionDiscussion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionDiscussionMessage" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "discussionId" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "requestEqualityEvidenceV1" JSONB NOT NULL,
    "seq" INTEGER NOT NULL,
    "authorAccountId" TEXT,
    "producerV1" JSONB,
    "content" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionDiscussionMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionDiscussionMessageMention" (
    "messageId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionDiscussionMessageMention_pkey" PRIMARY KEY ("messageId","accountId")
);

-- CreateTable
CREATE TABLE "SessionDiscussionReadState" (
    "discussionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "lastReadSeq" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionDiscussionReadState_pkey" PRIMARY KEY ("discussionId","accountId")
);

-- CreateTable
CREATE TABLE "review_comment_publication_correlations" (
    "publication_correlation_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "comment_id" TEXT,
    "target_key" TEXT NOT NULL,
    "target_json" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,

    CONSTRAINT "review_comment_publication_correlations_pkey" PRIMARY KEY ("publication_correlation_id")
);

-- CreateIndex
CREATE INDEX "AccountApiToken_accountId_createdAt_idx" ON "AccountApiToken"("accountId" ASC, "createdAt" ASC);

-- CreateIndex
CREATE INDEX "AccountDirectoryLink_accountId_idx" ON "AccountDirectoryLink"("accountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountDirectoryLink_accountId_issuerServerIdentityId_key" ON "AccountDirectoryLink"("accountId" ASC, "issuerServerIdentityId" ASC);

-- CreateIndex
CREATE INDEX "AccountEmail_normalizedEmail_idx" ON "AccountEmail"("normalizedEmail" ASC);

-- CreateIndex
CREATE INDEX "AccountHomeDirectoryEntry_accountId_updatedAt_idx" ON "AccountHomeDirectoryEntry"("accountId" ASC, "updatedAt" ASC);

-- CreateIndex
CREATE INDEX "KeyChallengeV2_expiresAt_idx" ON "KeyChallengeV2"("expiresAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PluginCollectionAbsenceEpoch_account_collection_key" ON "PluginCollectionAbsenceEpoch"("accountId" ASC, "pluginId" ASC, "collectionId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SessionDiscussion_id_sessionId_key" ON "SessionDiscussion"("id" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "SessionDiscussion_sessionId_archivedAt_lastMessageAt_id_idx" ON "SessionDiscussion"("sessionId" ASC, "archivedAt" ASC, "lastMessageAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SessionDiscussion_sessionId_creationLocalId_key" ON "SessionDiscussion"("sessionId" ASC, "creationLocalId" ASC);

-- CreateIndex
CREATE INDEX "SessionDiscussionMessage_authorAccountId_createdAt_idx" ON "SessionDiscussionMessage"("authorAccountId" ASC, "createdAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SessionDiscussionMessage_discussionId_localId_key" ON "SessionDiscussionMessage"("discussionId" ASC, "localId" ASC);

-- CreateIndex
CREATE INDEX "SessionDiscussionMessage_discussionId_seq_idx" ON "SessionDiscussionMessage"("discussionId" ASC, "seq" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SessionDiscussionMessage_discussionId_seq_key" ON "SessionDiscussionMessage"("discussionId" ASC, "seq" ASC);

-- CreateIndex
CREATE INDEX "SessionDiscussionMessageMention_accountId_createdAt_idx" ON "SessionDiscussionMessageMention"("accountId" ASC, "createdAt" ASC);

-- CreateIndex
CREATE INDEX "SessionDiscussionReadState_accountId_discussionId_idx" ON "SessionDiscussionReadState"("accountId" ASC, "discussionId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "review_comment_publication_target_key" ON "review_comment_publication_correlations"("account_id" ASC, "comment_id" ASC, "target_key" ASC);

-- CreateIndex
CREATE INDEX "Automation_account_deleted_updated_id_idx" ON "Automation"("accountId" ASC, "deletedAt" ASC, "updatedAt" DESC, "id" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_automationId_createdAt_id_idx" ON "AutomationRun"("automationId" ASC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "PluginCollectionRow_account_live_scan_idx" ON "PluginCollectionRow"("accountId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "SessionPendingMessage_sid_target_status_dstate_position_idx" ON "SessionPendingMessage"("sessionId" ASC, "targetExecutionRunId" ASC, "status" ASC, "deliveryState" ASC, "position" ASC);

-- AddForeignKey
ALTER TABLE "AccountApiToken" ADD CONSTRAINT "AccountApiToken_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountDirectoryLink" ADD CONSTRAINT "AccountDirectoryLink_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountEmail" ADD CONSTRAINT "AccountEmail_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountHomeDirectoryEntry" ADD CONSTRAINT "AccountHomeDirectoryEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountPasswordCredential" ADD CONSTRAINT "AccountPasswordCredential_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginCollectionAbsenceEpoch" ADD CONSTRAINT "PluginCollectionAbsenceEpoch_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussion" ADD CONSTRAINT "SessionDiscussion_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussion" ADD CONSTRAINT "SessionDiscussion_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussionMessage" ADD CONSTRAINT "SessionDiscussionMessage_authorAccountId_fkey" FOREIGN KEY ("authorAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussionMessage" ADD CONSTRAINT "SessionDiscussionMessage_discussionId_sessionId_fkey" FOREIGN KEY ("discussionId", "sessionId") REFERENCES "SessionDiscussion"("id", "sessionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussionMessageMention" ADD CONSTRAINT "SessionDiscussionMessageMention_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussionMessageMention" ADD CONSTRAINT "SessionDiscussionMessageMention_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "SessionDiscussionMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussionReadState" ADD CONSTRAINT "SessionDiscussionReadState_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionDiscussionReadState" ADD CONSTRAINT "SessionDiscussionReadState_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "SessionDiscussion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comment_publication_correlations" ADD CONSTRAINT "review_comment_publication_correlations_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comment_publication_correlations" ADD CONSTRAINT "review_comment_publication_correlations_comment_id_fkey" FOREIGN KEY ("comment_id") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260822120000_add_plugin_collection_account_live_scan_index .. 20260905220000_add_session_discussions)
ALTER TABLE "PluginCollectionAbsenceEpoch" ALTER COLUMN "collectionId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "PluginCollectionAbsenceEpoch" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
-- ==== kept: 20260905220000_add_team_home_governance/migration.sql (verbatim)
-- CreateEnum
CREATE TYPE "HomeRole" AS ENUM ('owner', 'admin', 'member');

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('active', 'suspended', 'disabled');

-- CreateEnum
CREATE TYPE "TeamCreationPolicy" AS ENUM ('self_service', 'managed_only', 'disabled');

-- CreateEnum
CREATE TYPE "TeamRole" AS ENUM ('owner', 'admin', 'member', 'guest');

-- CreateEnum
CREATE TYPE "TeamMembershipStatus" AS ENUM ('active', 'suspended');

-- CreateEnum
CREATE TYPE "TeamSessionCreationPolicy" AS ENUM ('private_default', 'team_default', 'team_required');

-- CreateEnum
CREATE TYPE "TeamExternalSharingPolicy" AS ENUM ('allowed', 'team_admins_only', 'disabled');

-- CreateEnum
CREATE TYPE "SessionHistoryAccess" AS ENUM ('all_existing', 'from_membership');

-- CreateEnum
CREATE TYPE "TeamAdmissionMode" AS ENUM ('invite_only', 'provisioned', 'jit');

-- CreateEnum
CREATE TYPE "TeamExternalGroupBindingMode" AS ENUM ('directory_created', 'native_target');

-- CreateEnum
CREATE TYPE "TeamInvitationEmailDeliveryStatus" AS ENUM ('sent', 'failed');

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "homeRole" "HomeRole" NOT NULL DEFAULT 'member',
ADD COLUMN     "status" "AccountStatus" NOT NULL DEFAULT 'active';

-- CreateTable
CREATE TABLE "HomeGovernancePolicy" (
    "id" TEXT NOT NULL,
    "teamCreationPolicy" "TeamCreationPolicy" NOT NULL DEFAULT 'managed_only',
    "authenticationPolicy" JSONB,
    "teamProviderPolicy" JSONB,
    "identityNetworkPolicy" JSONB,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HomeGovernancePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "logo" JSONB,
    "sessionCreationPolicy" "TeamSessionCreationPolicy" NOT NULL DEFAULT 'private_default',
    "externalSharingPolicy" "TeamExternalSharingPolicy" NOT NULL DEFAULT 'allowed',
    "defaultSessionHistoryAccess" "SessionHistoryAccess" NOT NULL DEFAULT 'from_membership',
    "admissionMode" "TeamAdmissionMode" NOT NULL DEFAULT 'invite_only',
    "authenticationPolicy" JSONB,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamMembership" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "role" "TeamRole" NOT NULL,
    "status" "TeamMembershipStatus" NOT NULL DEFAULT 'active',
    "sessionAccessStartsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamGroup" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "description" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamGroupMembership" (
    "teamId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "teamMembershipId" TEXT NOT NULL,
    "nativeContribution" BOOLEAN NOT NULL DEFAULT false,
    "sessionAccessStartsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamGroupMembership_pkey" PRIMARY KEY ("teamGroupId","teamMembershipId")
);

-- CreateTable
CREATE TABLE "TeamExternalGroupBinding" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "directorySourceId" TEXT,
    "teamIdentityConnectionId" TEXT,
    "externalGroupId" TEXT NOT NULL,
    "bindingMode" "TeamExternalGroupBindingMode" NOT NULL,

    CONSTRAINT "TeamExternalGroupBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamGroupMembershipExternalContribution" (
    "teamGroupId" TEXT NOT NULL,
    "teamMembershipId" TEXT NOT NULL,
    "externalGroupBindingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamGroupContribution_pkey" PRIMARY KEY ("teamGroupId","teamMembershipId","externalGroupBindingId")
);

-- CreateTable
CREATE TABLE "TeamInvitation" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "recipientEmailNormalized" TEXT,
    "role" "TeamRole" NOT NULL,
    "historyAccess" "SessionHistoryAccess" NOT NULL,
    "createdByAccountId" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByAccountId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastEmailDeliveryStatus" "TeamInvitationEmailDeliveryStatus",
    "lastEmailDeliveryAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Team_name_id_idx" ON "Team"("name", "id");

-- CreateIndex
CREATE INDEX "TeamMembership_accountId_status_teamId_idx" ON "TeamMembership"("accountId", "status", "teamId");

-- CreateIndex
CREATE INDEX "TeamMembership_teamId_createdAt_id_idx" ON "TeamMembership"("teamId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "TeamMembership_teamId_accountId_key" ON "TeamMembership"("teamId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamMembership_id_teamId_key" ON "TeamMembership"("id", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamGroup_id_teamId_key" ON "TeamGroup"("id", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamGroup_teamId_nameKey_key" ON "TeamGroup"("teamId", "nameKey");

-- CreateIndex
CREATE INDEX "TeamGroupMembership_teamMembershipId_teamId_idx" ON "TeamGroupMembership"("teamMembershipId", "teamId");

-- CreateIndex
CREATE INDEX "TeamGroupMembership_page_idx" ON "TeamGroupMembership"("teamGroupId", "createdAt", "teamMembershipId");

-- CreateIndex
CREATE INDEX "TeamExternalGroupBinding_teamGroupId_idx" ON "TeamExternalGroupBinding"("teamGroupId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamExternalGroupBinding_id_teamGroupId_key" ON "TeamExternalGroupBinding"("id", "teamGroupId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamExternalGroupBinding_directory_key" ON "TeamExternalGroupBinding"("directorySourceId", "externalGroupId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamExternalGroupBinding_connection_key" ON "TeamExternalGroupBinding"("teamIdentityConnectionId", "externalGroupId");

-- CreateIndex
CREATE INDEX "TeamGroupContribution_binding_idx" ON "TeamGroupMembershipExternalContribution"("externalGroupBindingId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamInvitation_tokenHash_key" ON "TeamInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "TeamInvitation_teamId_createdAt_id_idx" ON "TeamInvitation"("teamId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "TeamMembership" ADD CONSTRAINT "TeamMembership_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMembership" ADD CONSTRAINT "TeamMembership_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamGroup" ADD CONSTRAINT "TeamGroup_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamGroupMembership" ADD CONSTRAINT "TeamGroupMembership_teamGroupId_teamId_fkey" FOREIGN KEY ("teamGroupId", "teamId") REFERENCES "TeamGroup"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamGroupMembership" ADD CONSTRAINT "TeamGroupMembership_teamMembershipId_teamId_fkey" FOREIGN KEY ("teamMembershipId", "teamId") REFERENCES "TeamMembership"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamExternalGroupBinding" ADD CONSTRAINT "TeamExternalGroupBinding_teamGroupId_teamId_fkey" FOREIGN KEY ("teamGroupId", "teamId") REFERENCES "TeamGroup"("id", "teamId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamGroupMembershipExternalContribution" ADD CONSTRAINT "TeamGroupContribution_membership_fkey" FOREIGN KEY ("teamGroupId", "teamMembershipId") REFERENCES "TeamGroupMembership"("teamGroupId", "teamMembershipId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamGroupMembershipExternalContribution" ADD CONSTRAINT "TeamGroupContribution_binding_fkey" FOREIGN KEY ("externalGroupBindingId", "teamGroupId") REFERENCES "TeamExternalGroupBinding"("id", "teamGroupId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_acceptedByAccountId_fkey" FOREIGN KEY ("acceptedByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Contract the exact legacy Account-disable namespace after preserving effective markers.
UPDATE "Account" SET "status" = 'disabled'
WHERE EXISTS (SELECT 1 FROM "RepeatKey" WHERE "key" = 'auth_disabled_' || "Account"."id" AND "expiresAt" > CURRENT_TIMESTAMP);
DELETE FROM "RepeatKey" WHERE left("key", 14) = 'auth_disabled_';

-- A native mapping always names exactly one external owner.
ALTER TABLE "TeamExternalGroupBinding" ADD CONSTRAINT "TeamExternalGroupBinding_owner_check" CHECK (("directorySourceId" IS NULL) <> ("teamIdentityConnectionId" IS NULL));
-- ==== schema: prisma migrate diff (20260905230000_add_session_follow_edges .. 20260905233000_add_machine_pools)
-- CreateEnum
CREATE TYPE "SessionFollowDeliveredTurnStatus" AS ENUM ('completed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "SessionFollowMode" AS ENUM ('next_turn', 'wake_on_human_change');

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "primaryTeamId" TEXT;

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "authorAccountId" TEXT;

-- CreateTable
CREATE TABLE "MachinePool" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MachinePool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachinePoolMember" (
    "poolId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "priorityTier" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "MachinePoolMember_pkey" PRIMARY KEY ("poolId","machineId")
);

-- CreateTable
CREATE TABLE "SessionFollowEdge" (
    "sourceSessionId" TEXT NOT NULL,
    "destinationSessionId" TEXT NOT NULL,
    "mode" "SessionFollowMode" NOT NULL DEFAULT 'next_turn',
    "deliveredTranscriptSeq" INTEGER NOT NULL DEFAULT 0,
    "deliveredReadyEventSeq" INTEGER NOT NULL DEFAULT 0,
    "deliveredAgentStateVersion" INTEGER NOT NULL DEFAULT 0,
    "deliveredTurnId" TEXT,
    "deliveredTurnStatus" "SessionFollowDeliveredTurnStatus",

    CONSTRAINT "SessionFollowEdge_pkey" PRIMARY KEY ("destinationSessionId","sourceSessionId")
);

-- CreateTable
CREATE TABLE "SessionGroupGrant" (
    "sessionId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL DEFAULT 'view',
    "canApprovePermissions" BOOLEAN NOT NULL DEFAULT false,
    "effectiveAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionGroupGrant_pkey" PRIMARY KEY ("sessionId","teamGroupId")
);

-- CreateTable
CREATE TABLE "SessionTeamGrant" (
    "sessionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL DEFAULT 'view',
    "canApprovePermissions" BOOLEAN NOT NULL DEFAULT false,
    "requiredByTeamPolicy" BOOLEAN NOT NULL DEFAULT false,
    "effectiveAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionTeamGrant_pkey" PRIMARY KEY ("sessionId","teamId")
);

-- CreateIndex
CREATE INDEX "MachinePool_accountId_id_idx" ON "MachinePool"("accountId" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "MachinePoolMember_machineId_idx" ON "MachinePoolMember"("machineId" ASC);

-- CreateIndex
CREATE INDEX "SessionFollowEdge_sourceSessionId_idx" ON "SessionFollowEdge"("sourceSessionId" ASC);

-- CreateIndex
CREATE INDEX "SessionGroupGrant_teamGroupId_sessionId_idx" ON "SessionGroupGrant"("teamGroupId" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "SessionTeamGrant_teamId_sessionId_idx" ON "SessionTeamGrant"("teamId" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "Session_primaryTeamId_idx" ON "Session"("primaryTeamId" ASC);

-- CreateIndex
CREATE INDEX "SessionMessage_authorAccountId_sessionId_idx" ON "SessionMessage"("authorAccountId" ASC, "sessionId" ASC);

-- AddForeignKey
ALTER TABLE "MachinePool" ADD CONSTRAINT "MachinePool_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachinePoolMember" ADD CONSTRAINT "MachinePoolMember_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachinePoolMember" ADD CONSTRAINT "MachinePoolMember_poolId_fkey" FOREIGN KEY ("poolId") REFERENCES "MachinePool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_primaryTeamId_fkey" FOREIGN KEY ("primaryTeamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_destinationSessionId_fkey" FOREIGN KEY ("destinationSessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_sourceSessionId_fkey" FOREIGN KEY ("sourceSessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionGroupGrant" ADD CONSTRAINT "SessionGroupGrant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionGroupGrant" ADD CONSTRAINT "SessionGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionMessage" ADD CONSTRAINT "SessionMessage_authorAccountId_fkey" FOREIGN KEY ("authorAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionTeamGrant" ADD CONSTRAINT "SessionTeamGrant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionTeamGrant" ADD CONSTRAINT "SessionTeamGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260905230000_add_session_follow_edges .. 20260905233000_add_machine_pools)
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_deliveredTurn_pair_check" CHECK (((("deliveredTurnId" IS NULL) AND ("deliveredTurnStatus" IS NULL)) OR (("deliveredTurnId" IS NOT NULL) AND ("deliveredTurnStatus" IS NOT NULL))));
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_distinct_sessions_check" CHECK (("sourceSessionId" <> "destinationSessionId"));
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_frontier_nonnegative_check" CHECK ((("deliveredTranscriptSeq" >= 0) AND ("deliveredReadyEventSeq" >= 0) AND ("deliveredAgentStateVersion" >= 0)));
-- ==== kept: 20260905235000_add_account_session_read_state/migration.sql (verbatim)
-- CreateTable
CREATE TABLE "AccountSessionReadState" (
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "lastViewedSessionSeq" INTEGER NOT NULL,
    "unreadSince" TIMESTAMP(3),

    CONSTRAINT "AccountSessionReadState_pkey" PRIMARY KEY ("accountId","sessionId")
);

-- CreateIndex
CREATE INDEX "AccountSessionReadState_sessionId_idx" ON "AccountSessionReadState"("sessionId");

-- AddForeignKey
ALTER TABLE "AccountSessionReadState" ADD CONSTRAINT "AccountSessionReadState_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountSessionReadState" ADD CONSTRAINT "AccountSessionReadState_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill the Session owner only. The shared cursor cannot prove which non-owner
-- ever saw the Session, so direct recipients, Team members and Group members get
-- no row: absence means quiet, and fabricating recipient baselines would either
-- invent history or erase somebody's manual unread. A NULL legacy cursor becomes
-- 0, preserving the incumbent owner rule that "never viewed" is unread.
-- Keep this one-time transition aligned with sessionTranscriptPublicationPolicy.
-- Unknown historical entry time remains NULL; caught-up owners have no unread entry.
INSERT INTO "AccountSessionReadState" ("accountId", "sessionId", "lastViewedSessionSeq", "unreadSince")
SELECT "accountId", "id", LEAST(GREATEST(COALESCE("lastViewedSessionSeq", 0), 0), "visibleSeq"),
    CASE WHEN GREATEST(COALESCE("lastViewedSessionSeq", 0), 0) < "visibleSeq" THEN "unreadSince" ELSE NULL END
FROM (
    SELECT "accountId", "id", "lastViewedSessionSeq", "unreadSince",
        GREATEST(0, LEAST("seq", CASE
        WHEN "currentStorageState" = 'hosted' THEN "seq"
        WHEN "currentStorageState" = 'server_partial'
            THEN GREATEST(COALESCE("acceptedThroughServerSeq", 0), 0)
        WHEN "currentStorageState" = 'snapshot_complete'
            AND LENGTH(TRIM("materializationPublicationId")) > 0
            AND "materializedThroughSourceAt" BETWEEN 0 AND 9007199254740991
            AND "publishedThroughServerSeq" BETWEEN 0 AND "seq"
            THEN "publishedThroughServerSeq"
        ELSE 0
    END)) AS "visibleSeq"
    FROM "Session"
) AS "ownerReadBaseline";

-- Session owners are implicitly tracked. Establish every existing Discussion
-- at its current ceiling in the same migration so an upgrade cannot turn
-- historical Discussion activity into unread work. Non-owners are deliberately
-- absent: readable access alone is not tracking entry.
INSERT INTO "SessionDiscussionReadState" ("discussionId", "accountId", "lastReadSeq", "updatedAt")
SELECT "SessionDiscussion"."id", "Session"."accountId", "SessionDiscussion"."messageSeq", CURRENT_TIMESTAMP
FROM "SessionDiscussion"
INNER JOIN "Session" ON "Session"."id" = "SessionDiscussion"."sessionId";
-- ==== schema: prisma migrate diff (20260906000000_add_session_responsible_account .. 20260906160000_add_ephemeral_runner_endpoint_facts)
-- CreateEnum
CREATE TYPE "SessionFollowNotificationLevel" AS ENUM ('none', 'important', 'all_messages');

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "remoteAlertPolicy" JSONB,
ADD COLUMN     "sessionAutoFollowAssigned" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "sessionAutoFollowDirect" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sessionAutoFollowGroup" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sessionAutoFollowTeam" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AccountPushToken" ADD COLUMN     "remoteAlerts" JSONB;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "responsibleAccountId" TEXT;

-- CreateTable
CREATE TABLE "AccountSessionFollow" (
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "following" BOOLEAN NOT NULL DEFAULT true,
    "notificationLevel" "SessionFollowNotificationLevel" NOT NULL DEFAULT 'important',
    "includeInVoice" BOOLEAN NOT NULL DEFAULT false,
    "voiceDeliveredFrontier" TEXT,

    CONSTRAINT "AccountSessionFollow_pkey" PRIMARY KEY ("accountId","sessionId")
);

-- CreateTable
CREATE TABLE "EphemeralRunnerActivation" (
    "id" TEXT NOT NULL,
    "creatorAccountId" TEXT NOT NULL,
    "creatorTokenEpoch" INTEGER NOT NULL,
    "draftId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "closeReason" TEXT,
    "progressPhase" TEXT,
    "activationExpiresAt" TIMESTAMP(3),
    "workspacePolicy" TEXT NOT NULL,
    "homeServerIdentityId" TEXT NOT NULL,
    "activationSigningPublicKey" TEXT NOT NULL,
    "authoringCommitment" TEXT NOT NULL,
    "artifact" JSONB NOT NULL,
    "endpointFactsRecipient" JSONB NOT NULL,
    "authenticationEvidence" JSONB,
    "claim" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "endpointFacts" JSONB,

    CONSTRAINT "EphemeralRunnerActivation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountSessionFollow_sessionId_idx" ON "AccountSessionFollow"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "EphemeralRunnerActivation_creatorAccountId_draftId_idx" ON "EphemeralRunnerActivation"("creatorAccountId" ASC, "draftId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "EphemeralRunnerActivation_machineId_key" ON "EphemeralRunnerActivation"("machineId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "EphemeralRunnerActivation_sessionId_key" ON "EphemeralRunnerActivation"("sessionId" ASC);

-- CreateIndex
CREATE INDEX "Session_responsibleAccountId_idx" ON "Session"("responsibleAccountId" ASC);

-- AddForeignKey
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountSessionFollow" ADD CONSTRAINT "AccountSessionFollow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EphemeralRunnerActivation" ADD CONSTRAINT "EphemeralRunnerActivation_creatorAccountId_fkey" FOREIGN KEY ("creatorAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_responsibleAccountId_fkey" FOREIGN KEY ("responsibleAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20260906160000_expand_session_data_key_envelopes/migration.sql (corrected for the upgrade)
-- Offline forward cutover only: stop predecessor writers before either migration.
-- Preserve all non-null bytes; structural admission applies to new writes only.
CREATE TABLE "SessionDataKeyEnvelope" (
    "sessionId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    CONSTRAINT "SessionDataKeyEnvelope_pkey" PRIMARY KEY ("sessionId", "recipientAccountId"),
    CONSTRAINT "SessionDataKeyEnvelope_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SessionDataKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SessionDataKeyEnvelope_recipientAccountId_sessionId_idx"
    ON "SessionDataKeyEnvelope" ("recipientAccountId", "sessionId");

INSERT INTO "SessionDataKeyEnvelope" ("sessionId", "recipientAccountId", "encryptedDataKey")
SELECT "id" AS "sessionId", "accountId" AS "recipientAccountId", "dataEncryptionKey" AS "encryptedDataKey"
    FROM "Session" WHERE "dataEncryptionKey" IS NOT NULL
UNION
SELECT "sessionId", "sharedWithUserId", "encryptedDataKey"
    FROM "SessionShare" WHERE "encryptedDataKey" IS NOT NULL;

CREATE TEMPORARY TABLE "session_envelope_backfill_mismatch" (
    "ok" INTEGER NOT NULL CONSTRAINT "session_envelope_backfill_mismatch" CHECK ("ok" = 1)
);
INSERT INTO "session_envelope_backfill_mismatch" ("ok") SELECT CASE WHEN EXISTS (
    SELECT 1 FROM (SELECT "id" AS "sessionId", "accountId" AS "recipientAccountId", "dataEncryptionKey" AS "encryptedDataKey"
    FROM "Session" WHERE "dataEncryptionKey" IS NOT NULL
UNION
SELECT "sessionId", "sharedWithUserId", "encryptedDataKey"
    FROM "SessionShare" WHERE "encryptedDataKey" IS NOT NULL) legacy
    LEFT JOIN "SessionDataKeyEnvelope" e
      ON e."sessionId" = legacy."sessionId" AND e."recipientAccountId" = legacy."recipientAccountId"
    WHERE e."sessionId" IS NULL OR e."encryptedDataKey" <> legacy."encryptedDataKey"
) OR (SELECT COUNT(*) FROM "SessionDataKeyEnvelope") <> (SELECT COUNT(*) FROM (SELECT "id" AS "sessionId", "accountId" AS "recipientAccountId", "dataEncryptionKey" AS "encryptedDataKey"
    FROM "Session" WHERE "dataEncryptionKey" IS NOT NULL
UNION
SELECT "sessionId", "sharedWithUserId", "encryptedDataKey"
    FROM "SessionShare" WHERE "encryptedDataKey" IS NOT NULL) legacy) THEN 0 ELSE 1 END;
DROP TABLE "session_envelope_backfill_mismatch";
-- ==== kept: 20260906160100_contract_session_data_key_envelopes/migration.sql (verbatim)
-- Irreversible for predecessor binaries. Keep the server stopped on failure.
CREATE TEMPORARY TABLE "session_envelope_backfill_mismatch" (
    "ok" INTEGER NOT NULL CONSTRAINT "session_envelope_backfill_mismatch" CHECK ("ok" = 1)
);
INSERT INTO "session_envelope_backfill_mismatch" ("ok") SELECT CASE WHEN EXISTS (
    SELECT 1 FROM (SELECT "id" AS "sessionId", "accountId" AS "recipientAccountId", "dataEncryptionKey" AS "encryptedDataKey"
    FROM "Session" WHERE "dataEncryptionKey" IS NOT NULL
UNION
SELECT "sessionId", "sharedWithUserId", "encryptedDataKey"
    FROM "SessionShare" WHERE "encryptedDataKey" IS NOT NULL) legacy
    LEFT JOIN "SessionDataKeyEnvelope" e
      ON e."sessionId" = legacy."sessionId" AND e."recipientAccountId" = legacy."recipientAccountId"
    WHERE e."sessionId" IS NULL OR e."encryptedDataKey" <> legacy."encryptedDataKey"
) OR (SELECT COUNT(*) FROM "SessionDataKeyEnvelope") <> (SELECT COUNT(*) FROM (SELECT "id" AS "sessionId", "accountId" AS "recipientAccountId", "dataEncryptionKey" AS "encryptedDataKey"
    FROM "Session" WHERE "dataEncryptionKey" IS NOT NULL
UNION
SELECT "sessionId", "sharedWithUserId", "encryptedDataKey"
    FROM "SessionShare" WHERE "encryptedDataKey" IS NOT NULL) legacy) THEN 0 ELSE 1 END;
DROP TABLE "session_envelope_backfill_mismatch";
ALTER TABLE "Session" DROP COLUMN "dataEncryptionKey";
ALTER TABLE "SessionShare" DROP COLUMN "encryptedDataKey";
-- ==== schema: prisma migrate diff (20260906200000_add_machine_kind .. 20261010100000_message_surface_reference_and_share_network)
-- CreateEnum
CREATE TYPE "IdentityProviderKind" AS ENUM ('oidc', 'workos_sso', 'github_app_identity');

-- CreateEnum
CREATE TYPE "MachineKind" AS ENUM ('persistent', 'ephemeral_session_runner');

-- CreateEnum
CREATE TYPE "MachineShareAccessLevel" AS ENUM ('view', 'admin');

-- CreateEnum
CREATE TYPE "TeamDirectoryGroupState" AS ENUM ('active', 'deleted');

-- CreateEnum
CREATE TYPE "TeamDirectorySourceKind" AS ENUM ('workos_directory', 'github_organization');

-- CreateEnum
CREATE TYPE "TeamDirectorySourceState" AS ENUM ('initializing', 'active', 'paused', 'needs_attention');

-- CreateEnum
CREATE TYPE "TeamProvisionedIdentityState" AS ENUM ('active', 'suspended', 'deleted');

-- CreateEnum
CREATE TYPE "WorkflowInvocationLifecycle" AS ENUM ('pending', 'waiting_for_capacity', 'admitting', 'running', 'waiting_for_approval', 'waiting_for_review', 'needs_attention', 'completed', 'failed', 'skipped', 'cancel_requested', 'cancelled', 'outcome_uncertain', 'superseded');

-- CreateEnum
CREATE TYPE "WorkflowRunCustodyState" AS ENUM ('pending', 'settled');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AutomationRunState" ADD VALUE 'pause_requested';
ALTER TYPE "AutomationRunState" ADD VALUE 'paused';
ALTER TYPE "AutomationRunState" ADD VALUE 'interrupted';
ALTER TYPE "AutomationRunState" ADD VALUE 'waiting_for_review';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AutomationTriggerKind" ADD VALUE 'runLifecycle';
ALTER TYPE "AutomationTriggerKind" ADD VALUE 'prComment';
ALTER TYPE "AutomationTriggerKind" ADD VALUE 'ciFailed';

-- DropForeignKey
ALTER TABLE "AccessKey" DROP CONSTRAINT "AccessKey_accountId_machineId_fkey";

-- DropForeignKey
ALTER TABLE "SessionSubagentCustodyRetiredGeneration" DROP CONSTRAINT "SessionSubagentCustodyRetiredGeneration_accountId_fkey";

-- DropIndex
DROP INDEX "SubagentCustody_generation_retirement_idx";

-- DropIndex
DROP INDEX "SubagentCustodyReceipt_generation_retirement_idx";

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "terminalPresentUserPolicy" TEXT NOT NULL DEFAULT 'allowed';

-- AlterTable
ALTER TABLE "AccountApiToken" ADD COLUMN     "accessGrant" JSONB,
ADD COLUMN     "embedConfig" JSONB,
ADD COLUMN     "parentTokenId" TEXT;

-- AlterTable
ALTER TABLE "AccountEncryptionTransitionAutomationStage" ALTER COLUMN "participantKind" SET DATA TYPE VARCHAR(32),
ALTER COLUMN "automationId" DROP NOT NULL,
ALTER COLUMN "sourceRevision" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "currentBlobId" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "provenance" BYTEA,
ADD COLUMN     "provenanceDataEncryptionKey" BYTEA;

-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "scopeSessionId" TEXT,
ADD COLUMN     "workflowDefinitionId" TEXT,
ALTER COLUMN "targetType" DROP NOT NULL;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "causeOriginRunId" TEXT,
ADD COLUMN     "causeRunLifecycleEvidenceJson" TEXT,
ADD COLUMN     "originDeliveryAckRevision" INTEGER,
ADD COLUMN     "originKind" TEXT NOT NULL DEFAULT 'automation',
ADD COLUMN     "originSessionId" TEXT,
ADD COLUMN     "sourceArtifactId" TEXT,
ADD COLUMN     "visibleTeamId" TEXT,
ADD COLUMN     "workflowAcceptedSnapshotEnvelope" TEXT,
ADD COLUMN     "workflowCheckpointEnvelope" TEXT,
ADD COLUMN     "workflowCustodyState" "WorkflowRunCustodyState",
ADD COLUMN     "workflowResumeRequestedRevision" INTEGER,
ALTER COLUMN "automationId" DROP NOT NULL,
ALTER COLUMN "causeKind" DROP NOT NULL;

-- AlterTable
ALTER TABLE "AutomationTrigger" ADD COLUMN     "runLifecycleConfigurationJson" TEXT,
ADD COLUMN     "sourceRunId" TEXT,
ADD COLUMN     "sourceRunMachineId" TEXT;

-- AlterTable
ALTER TABLE "EphemeralRunnerActivation" ADD COLUMN     "consent" JSONB,
ADD COLUMN     "credentialSelection" JSONB,
ADD COLUMN     "readiness" JSONB,
ADD COLUMN     "review" JSONB,
ADD COLUMN     "sealedBootstrap" JSONB;

-- AlterTable
ALTER TABLE "HomeGovernancePolicy" ADD COLUMN     "teamsVisibleToMembers" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "kind" "MachineKind" NOT NULL DEFAULT 'persistent',
ADD COLUMN     "runnerContentKeyBinding" JSONB;

-- AlterTable
ALTER TABLE "PublicSessionShare" ADD COLUMN     "artifactId" TEXT,
ADD COLUMN     "keyDerivation" TEXT NOT NULL DEFAULT 'legacy_token_v1',
ADD COLUMN     "networkOff" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "sessionId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "createdByApiTokenId" TEXT,
ADD COLUMN     "originKind" TEXT NOT NULL DEFAULT 'none',
ADD COLUMN     "originRunId" TEXT,
ADD COLUMN     "originSessionId" TEXT,
ADD COLUMN     "pendingActivationManagedTarget" JSONB,
ADD COLUMN     "runtimeMachineTarget" JSONB,
ADD COLUMN     "workDepth" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "surfaceItemReference" JSONB,
ADD COLUMN     "targetExecutionRunId" TEXT;

-- AlterTable
ALTER TABLE "SessionPin" ADD COLUMN     "listPinned" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "railPinned" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SessionSubagentCustody" DROP COLUMN "immutableGenerationId",
ADD COLUMN     "sourceCustodyId" TEXT NOT NULL,
ADD COLUMN     "sourceCustodyKind" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "SessionSubagentCustodyReceipt" DROP COLUMN "immutableGenerationId",
ADD COLUMN     "sourceCustodyId" TEXT NOT NULL,
ADD COLUMN     "sourceCustodyKind" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "SessionTurn" ADD COLUMN     "credentialDeliveryMode" TEXT,
ADD COLUMN     "initiator" TEXT NOT NULL DEFAULT 'user',
ADD COLUMN     "teamCredentialResourceId" TEXT,
ADD COLUMN     "usageActorAccountId" TEXT,
ADD COLUMN     "workDepth" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "workflowInvocationJson" TEXT;

-- AlterTable
ALTER TABLE "UsageEvent" ADD COLUMN     "brokerMachineId" TEXT,
ADD COLUMN     "credentialDeliveryMode" TEXT,
ADD COLUMN     "executionRunId" TEXT,
ADD COLUMN     "requestCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "teamCredentialActorAccountId" TEXT,
ADD COLUMN     "teamCredentialExternalApiKeyId" TEXT,
ADD COLUMN     "teamCredentialResourceId" TEXT,
ADD COLUMN     "teamCredentialSourceCredentialId" TEXT;

-- AlterTable
ALTER TABLE "review_comment_events" ADD COLUMN     "workspace_json" TEXT,
ALTER COLUMN "project_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "review_comments" ADD COLUMN     "finding_identity" TEXT,
ADD COLUMN     "finding_scope_key" TEXT,
ADD COLUMN     "finding_severity" TEXT,
ADD COLUMN     "review_triage_status" TEXT,
ADD COLUMN     "reviewed_fingerprint" TEXT,
ADD COLUMN     "workspace_json" TEXT,
ALTER COLUMN "project_id" DROP NOT NULL;

-- DropTable
DROP TABLE "SessionSubagentCustodyRetiredGeneration";

-- CreateTable
CREATE TABLE "ArtifactAccountGrant" (
    "artifactId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactAccountGrant_pkey" PRIMARY KEY ("artifactId","accountId")
);

-- CreateTable
CREATE TABLE "ArtifactBlob" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "encryptionMode" TEXT NOT NULL,
    "storedSizeBytes" BIGINT NOT NULL,

    CONSTRAINT "ArtifactBlob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArtifactGroupGrant" (
    "artifactId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactGroupGrant_pkey" PRIMARY KEY ("artifactId","teamGroupId")
);

-- CreateTable
CREATE TABLE "ArtifactKeyEnvelope" (
    "artifactId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "encryptedProvenanceDataKey" BYTEA,

    CONSTRAINT "ArtifactKeyEnvelope_pkey" PRIMARY KEY ("artifactId","recipientAccountId")
);

-- CreateTable
CREATE TABLE "ArtifactRevision" (
    "artifactId" TEXT NOT NULL,
    "bodyVersion" INTEGER NOT NULL,
    "body" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blobId" TEXT,
    "provenance" BYTEA,

    CONSTRAINT "ArtifactRevision_pkey" PRIMARY KEY ("artifactId","bodyVersion")
);

-- CreateTable
CREATE TABLE "ArtifactTeamGrant" (
    "artifactId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactTeamGrant_pkey" PRIMARY KEY ("artifactId","teamId")
);

-- CreateTable
CREATE TABLE "GitHubAppInstallation" (
    "id" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "githubInstallationId" BIGINT NOT NULL,
    "githubOrganizationId" BIGINT NOT NULL,
    "githubOrganizationLogin" TEXT NOT NULL,
    "repositorySelection" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "state" TEXT NOT NULL DEFAULT 'unverified',
    "verifiedPermissions" JSONB,
    "verifiedEvents" JSONB,
    "suspendedAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitHubAppInstallation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitHubAppRegistration" (
    "id" TEXT NOT NULL,
    "ownerTeamId" TEXT,
    "githubHost" TEXT NOT NULL,
    "githubAppId" BIGINT NOT NULL,
    "githubClientId" TEXT NOT NULL,
    "githubAppSlug" TEXT,
    "githubOwnerId" BIGINT,
    "githubOwnerLogin" TEXT,
    "config" JSONB NOT NULL,
    "encryptedSecrets" BYTEA NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "securityRevision" INTEGER NOT NULL DEFAULT 1,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "verificationHealth" JSONB,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitHubAppRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HomeAdministrationEvent" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorKind" TEXT NOT NULL,
    "actorAccountId" TEXT,
    "action" TEXT NOT NULL,
    "targetKind" TEXT,
    "targetId" TEXT,
    "summary" JSONB NOT NULL,

    CONSTRAINT "HomeAdministrationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HomeSettings" (
    "id" TEXT NOT NULL,
    "values" JSONB,
    "encryptedSecrets" BYTEA,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HomeSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityProviderInstance" (
    "id" TEXT NOT NULL,
    "ownerTeamId" TEXT,
    "kind" "IdentityProviderKind" NOT NULL,
    "displayName" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "firstEnabledAt" TIMESTAMP(3),
    "securityRevision" INTEGER NOT NULL DEFAULT 1,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "config" JSONB NOT NULL,
    "encryptedSecrets" BYTEA,
    "githubAppInstallationId" TEXT,
    "lastSuccessfulTestAt" TIMESTAMP(3),
    "lastSuccessfulTestRuntimeFingerprint" TEXT,
    "lastSuccessfulTestSecurityRevision" INTEGER,
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityProviderInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachineAccountGrant" (
    "machineId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accessLevel" "MachineShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MachineAccountGrant_pkey" PRIMARY KEY ("machineId","accountId")
);

-- CreateTable
CREATE TABLE "MachineGroupGrant" (
    "machineId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "accessLevel" "MachineShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MachineGroupGrant_pkey" PRIMARY KEY ("machineId","teamGroupId")
);

-- CreateTable
CREATE TABLE "MachineKeyEnvelope" (
    "machineId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    "machineOwnerEnvelopeFingerprint" TEXT NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MachineKeyEnvelope_pkey" PRIMARY KEY ("machineId","recipientAccountId")
);

-- CreateTable
CREATE TABLE "MachineTeamGrant" (
    "machineId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" "MachineShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MachineTeamGrant_pkey" PRIMARY KEY ("machineId","teamId")
);

-- CreateTable
CREATE TABLE "ManagedMachine" (
    "id" TEXT NOT NULL,
    "homeId" TEXT NOT NULL,
    "custodianAccountId" TEXT NOT NULL,
    "controllerMachineId" TEXT NOT NULL,
    "controllerInstallationId" TEXT NOT NULL,
    "admittedActionRequestId" TEXT NOT NULL,
    "admittedInput" JSONB NOT NULL,
    "presetId" TEXT,
    "presetRevision" INTEGER,
    "launch" JSONB NOT NULL,
    "reviewedFacts" JSONB,
    "allocation" TEXT NOT NULL DEFAULT 'unsubmitted',
    "creationState" TEXT NOT NULL DEFAULT 'active',
    "resource" JSONB,
    "nativeOperationRef" JSONB,
    "recovery" JSONB,
    "bootstrapCredentialRef" JSONB,
    "enrolledMachineId" TEXT,
    "desired" TEXT NOT NULL DEFAULT 'start',
    "desiredWhen" TEXT NOT NULL DEFAULT 'now',
    "desiredAfterMs" DOUBLE PRECISION,
    "intentRevision" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMP(3),
    "retention" JSONB NOT NULL,
    "wakeOnAcceptedMessage" BOOLEAN NOT NULL,
    "observation" JSONB,
    "cleanup" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "environmentSetup" JSONB,

    CONSTRAINT "ManagedMachine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ManagedMachinePreset" (
    "id" TEXT NOT NULL,
    "homeId" TEXT NOT NULL,
    "custodianAccountId" TEXT,
    "teamId" TEXT,
    "name" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "launch" JSONB NOT NULL,
    "controllerMachineId" TEXT NOT NULL,
    "controllerInstallationId" TEXT NOT NULL,
    "retentionOverride" JSONB,
    "wakeOnAcceptedMessage" BOOLEAN,
    "simultaneousMaximum" INTEGER,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "environment" JSONB,

    CONSTRAINT "ManagedMachinePreset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectSource" (
    "id" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "repository" JSONB NOT NULL,
    "defaultRef" TEXT,
    "subdir" TEXT,
    "audience" JSONB NOT NULL,
    "attachments" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderAccountUsageHistory" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "ProviderAccountUsageHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedSecretAccountGrant" (
    "resourceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedSecretAccountGrant_pkey" PRIMARY KEY ("resourceId","accountId")
);

-- CreateTable
CREATE TABLE "SavedSecretGroupGrant" (
    "resourceId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedSecretGroupGrant_pkey" PRIMARY KEY ("resourceId","teamGroupId")
);

-- CreateTable
CREATE TABLE "SavedSecretResource" (
    "id" TEXT NOT NULL,
    "ownerAccountId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "encryptionMode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "storedContent" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedSecretResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedSecretResourceKeyEnvelope" (
    "resourceId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedSecretResourceKeyEnvelope_pkey" PRIMARY KEY ("resourceId","recipientAccountId")
);

-- CreateTable
CREATE TABLE "SavedSecretTeamGrant" (
    "resourceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedSecretTeamGrant_pkey" PRIMARY KEY ("resourceId","teamId")
);

-- CreateTable
CREATE TABLE "SessionReportsTo" (
    "sessionId" TEXT NOT NULL,
    "leadSessionId" TEXT NOT NULL,
    "attachedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredTranscriptSeq" INTEGER NOT NULL DEFAULT 0,
    "deliveredReadyEventSeq" INTEGER NOT NULL DEFAULT 0,
    "deliveredAgentStateVersion" INTEGER NOT NULL DEFAULT 0,
    "deliveredTurnId" TEXT,
    "deliveredTurnStatus" "SessionFollowDeliveredTurnStatus",

    CONSTRAINT "SessionReportsTo_pkey" PRIMARY KEY ("sessionId")
);

-- CreateTable
CREATE TABLE "SessionSubagentCustodyRetiredSource" (
    "id" TEXT CONSTRAINT "SessionSubagentCustodyRetiredGeneration_id_not_null" NOT NULL,
    "accountId" TEXT CONSTRAINT "SessionSubagentCustodyRetiredGeneration_accountId_not_null" NOT NULL,
    "pluginId" TEXT CONSTRAINT "SessionSubagentCustodyRetiredGeneration_pluginId_not_null" NOT NULL,
    "capacitySlot" INTEGER CONSTRAINT "SessionSubagentCustodyRetiredGeneration_capacitySlot_not_null" NOT NULL,
    "retiredAt" TIMESTAMP(3) CONSTRAINT "SessionSubagentCustodyRetiredGeneration_retiredAt_not_null" NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceCustodyKind" TEXT NOT NULL,
    "sourceCustodyId" TEXT NOT NULL,

    CONSTRAINT "SessionSubagentCustodyRetiredGeneration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionTeamCredentialBinding" (
    "sessionId" TEXT NOT NULL,
    "slotKind" TEXT NOT NULL,
    "slotKey" BYTEA NOT NULL,
    "resourceId" TEXT NOT NULL,
    "resourceRevision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionTeamCredentialBinding_pkey" PRIMARY KEY ("sessionId","slotKind","slotKey")
);

-- CreateTable
CREATE TABLE "TeamCredentialActivityEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actorAccountId" TEXT,
    "subjectDisplayName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamCredentialActivityEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamCredentialExternalApiKey" (
    "id" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "teamMembershipId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "displayPrefix" TEXT NOT NULL,
    "secretDigest" TEXT NOT NULL,
    "authenticationEvidence" JSONB,
    "currentBrokerOperationJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "TeamCredentialExternalApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamCredentialGroupGrant" (
    "resourceId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "deliveryMode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamCredentialGroupGrant_pkey" PRIMARY KEY ("resourceId","teamGroupId")
);

-- CreateTable
CREATE TABLE "TeamCredentialMemberGrant" (
    "resourceId" TEXT NOT NULL,
    "teamMembershipId" TEXT NOT NULL,
    "deliveryMode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamCredentialMemberGrant_pkey" PRIMARY KEY ("resourceId","teamMembershipId")
);

-- CreateTable
CREATE TABLE "TeamCredentialRecipientMaterial" (
    "id" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "sourceMemberKey" TEXT NOT NULL,
    "sourceVersion" TEXT NOT NULL,
    "recipientMode" TEXT NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT,
    "storedMaterial" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamCredentialRecipientMaterial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamCredentialResource" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "custodianAccountId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "disclosureCeiling" TEXT NOT NULL,
    "sessionUsePolicy" TEXT NOT NULL,
    "sourceBindingJson" TEXT NOT NULL,
    "directSourceVersionsJson" TEXT,
    "requestPolicyJson" TEXT,
    "brokerMachineId" TEXT,
    "allMembersDeliveryMode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "brokerPoolId" TEXT,

    CONSTRAINT "TeamCredentialResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamCredentialUsageLimit" (
    "id" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "subjectKind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL DEFAULT '',
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "maximum" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamCredentialUsageLimit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamDirectoryGroup" (
    "id" TEXT NOT NULL,
    "directorySourceId" TEXT NOT NULL,
    "externalGroupId" TEXT NOT NULL,
    "externalDisplayName" TEXT NOT NULL,
    "state" "TeamDirectoryGroupState" NOT NULL,
    "externalUpdatedAt" TIMESTAMP(3),
    "lastSeenReconcileRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamDirectoryGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamDirectoryGroupMember" (
    "directorySourceId" TEXT NOT NULL,
    "externalGroupId" TEXT NOT NULL,
    "externalUserId" TEXT NOT NULL,
    "lastSeenReconcileRunId" TEXT,

    CONSTRAINT "TeamDirectoryGroupMember_pkey" PRIMARY KEY ("directorySourceId","externalGroupId","externalUserId")
);

-- CreateTable
CREATE TABLE "TeamDirectorySource" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "kind" "TeamDirectorySourceKind" NOT NULL,
    "state" "TeamDirectorySourceState" NOT NULL DEFAULT 'initializing',
    "displayName" TEXT NOT NULL,
    "externalSourceKey" TEXT NOT NULL,
    "bindingConfig" JSONB NOT NULL,
    "teamIdentityConnectionId" TEXT,
    "githubAppInstallationId" TEXT,
    "eventCursor" TEXT,
    "eventRangeStart" TIMESTAMP(3),
    "manualSyncRequestedAt" TIMESTAMP(3),
    "activeReconcileRunId" TEXT,
    "activeReconcileStartedAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastFullReconcileAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "consecutiveFailureCount" INTEGER NOT NULL DEFAULT 0,
    "retryNotBefore" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamDirectorySource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamIdentityConnection" (
    "id" TEXT NOT NULL,
    "teamId" TEXT,
    "providerInstanceId" TEXT NOT NULL,
    "externalReference" JSONB NOT NULL,
    "settings" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "firstEnabledAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "lastObservation" JSONB,
    "lastSuccessfulTestAt" TIMESTAMP(3),
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamIdentityConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamMembershipIdentityConnectionManagement" (
    "teamMembershipId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "teamIdentityConnectionId" TEXT NOT NULL,

    CONSTRAINT "TeamMembershipIdentityConnectionManagement_pkey" PRIMARY KEY ("teamMembershipId")
);

-- CreateTable
CREATE TABLE "TeamProvisionedIdentity" (
    "id" TEXT NOT NULL,
    "directorySourceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "externalUserId" TEXT NOT NULL,
    "externalSubjectId" TEXT,
    "normalizedEmail" TEXT,
    "displayName" TEXT,
    "externalLogin" TEXT,
    "state" "TeamProvisionedIdentityState" NOT NULL,
    "boundAccountId" TEXT,
    "teamMembershipId" TEXT,
    "teamMembershipTeamId" TEXT,
    "externalUpdatedAt" TIMESTAMP(3),
    "lastSeenReconcileRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamProvisionedIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageEventTeamCredentialGroupAttribution" (
    "usageEventId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,

    CONSTRAINT "UsageEventTeamCredentialGroupAttribution_pkey" PRIMARY KEY ("usageEventId","teamGroupId")
);

-- CreateTable
CREATE TABLE "WorkflowRunDataKeyEnvelope" (
    "runId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT NOT NULL,

    CONSTRAINT "WorkflowRunDataKeyEnvelope_pkey" PRIMARY KEY ("runId","recipientAccountId")
);

-- CreateTable
CREATE TABLE "WorkflowRunInvocation" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL,
    "parentRecordId" TEXT,
    "memberOrdinal" BIGINT NOT NULL,
    "attempt" BIGINT NOT NULL DEFAULT 0,
    "contentRevision" BIGINT NOT NULL DEFAULT 0,
    "lifecycle" "WorkflowInvocationLifecycle" NOT NULL DEFAULT 'pending',
    "contentEnvelope" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowRunInvocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ArtifactAccountGrant_accountId_artifactId_idx" ON "ArtifactAccountGrant"("accountId" ASC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactBlob_artifactId_idx" ON "ArtifactBlob"("artifactId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactBlob_storageKey_key" ON "ArtifactBlob"("storageKey" ASC);

-- CreateIndex
CREATE INDEX "ArtifactGroupGrant_teamGroupId_artifactId_idx" ON "ArtifactGroupGrant"("teamGroupId" ASC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactKeyEnvelope_recipientAccountId_artifactId_idx" ON "ArtifactKeyEnvelope"("recipientAccountId" ASC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactTeamGrant_teamId_artifactId_idx" ON "ArtifactTeamGrant"("teamId" ASC, "artifactId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "GitHubAppInstallation_registrationId_githubInstallationId_key" ON "GitHubAppInstallation"("registrationId" ASC, "githubInstallationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "GitHubAppInstallation_registrationId_githubOrganizationId_key" ON "GitHubAppInstallation"("registrationId" ASC, "githubOrganizationId" ASC);

-- CreateIndex
CREATE INDEX "GitHubAppInstallation_registrationId_state_id_idx" ON "GitHubAppInstallation"("registrationId" ASC, "state" ASC, "id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "GitHubAppRegistration_githubHost_githubAppId_key" ON "GitHubAppRegistration"("githubHost" ASC, "githubAppId" ASC);

-- CreateIndex
CREATE INDEX "GitHubAppRegistration_ownerTeamId_createdAt_id_idx" ON "GitHubAppRegistration"("ownerTeamId" ASC, "createdAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "HomeAdministrationEvent_at_id_idx" ON "HomeAdministrationEvent"("at" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "HomeAdministrationEvent_targetId_at_idx" ON "HomeAdministrationEvent"("targetId" ASC, "at" ASC);

-- CreateIndex
CREATE INDEX "IdentityProviderInstance_githubAppInstallationId_idx" ON "IdentityProviderInstance"("githubAppInstallationId" ASC);

-- CreateIndex
CREATE INDEX "IdentityProviderInstance_ownerTeamId_createdAt_id_idx" ON "IdentityProviderInstance"("ownerTeamId" ASC, "createdAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "MachineAccountGrant_accountId_machineId_idx" ON "MachineAccountGrant"("accountId" ASC, "machineId" ASC);

-- CreateIndex
CREATE INDEX "MachineGroupGrant_teamGroupId_machineId_idx" ON "MachineGroupGrant"("teamGroupId" ASC, "machineId" ASC);

-- CreateIndex
CREATE INDEX "MachineKeyEnvelope_recipientAccountId_machineId_idx" ON "MachineKeyEnvelope"("recipientAccountId" ASC, "machineId" ASC);

-- CreateIndex
CREATE INDEX "MachineTeamGrant_teamId_machineId_idx" ON "MachineTeamGrant"("teamId" ASC, "machineId" ASC);

-- CreateIndex
CREATE INDEX "ManagedMachine_controllerMachineId_controllerInstallationId_idx" ON "ManagedMachine"("controllerMachineId" ASC, "controllerInstallationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ManagedMachine_enrolledMachineId_key" ON "ManagedMachine"("enrolledMachineId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ManagedMachine_homeId_admittedActionRequestId_key" ON "ManagedMachine"("homeId" ASC, "admittedActionRequestId" ASC);

-- CreateIndex
CREATE INDEX "ManagedMachine_homeId_custodianAccountId_archivedAt_createdAt_i" ON "ManagedMachine"("homeId" ASC, "custodianAccountId" ASC, "archivedAt" ASC, "createdAt" ASC);

-- CreateIndex
CREATE INDEX "ManagedMachinePreset_homeId_custodianAccountId_idx" ON "ManagedMachinePreset"("homeId" ASC, "custodianAccountId" ASC);

-- CreateIndex
CREATE INDEX "ManagedMachinePreset_homeId_teamId_idx" ON "ManagedMachinePreset"("homeId" ASC, "teamId" ASC);

-- CreateIndex
CREATE INDEX "ProjectSource_createdByAccountId_id_idx" ON "ProjectSource"("createdByAccountId" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "pauh_record_time_idx" ON "ProviderAccountUsageHistory"("accountId" ASC, "recordId" ASC, "observedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "SavedSecretAccountGrant_accountId_resourceId_idx" ON "SavedSecretAccountGrant"("accountId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "SavedSecretGroupGrant_teamGroupId_resourceId_idx" ON "SavedSecretGroupGrant"("teamGroupId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "SavedSecretResource_owner_updated_idx" ON "SavedSecretResource"("ownerAccountId" ASC, "updatedAt" ASC);

-- CreateIndex
CREATE INDEX "SSRKE_recipient_resource_idx" ON "SavedSecretResourceKeyEnvelope"("recipientAccountId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "SavedSecretTeamGrant_teamId_resourceId_idx" ON "SavedSecretTeamGrant"("teamId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "SessionReportsTo_leadSessionId_idx" ON "SessionReportsTo"("leadSessionId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyRetiredSource_capacity_slot_key" ON "SessionSubagentCustodyRetiredSource"("accountId" ASC, "capacitySlot" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "SubagentCustodyRetiredSource_key" ON "SessionSubagentCustodyRetiredSource"("accountId" ASC, "pluginId" ASC, "sourceCustodyKind" ASC, "sourceCustodyId" ASC);

-- CreateIndex
CREATE INDEX "SessionTeamCredentialBinding_resourceId_sessionId_idx" ON "SessionTeamCredentialBinding"("resourceId" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialActivityEvent_actorAccountId_idx" ON "TeamCredentialActivityEvent"("actorAccountId" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialActivityEvent_teamId_resourceId_createdAt_idx" ON "TeamCredentialActivityEvent"("teamId" ASC, "resourceId" ASC, "createdAt" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialExternalApiKey_resourceId_createdAt_idx" ON "TeamCredentialExternalApiKey"("resourceId" ASC, "createdAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamCredentialExternalApiKey_secretDigest_key" ON "TeamCredentialExternalApiKey"("secretDigest" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialExternalApiKey_teamMembershipId_resourceId_idx" ON "TeamCredentialExternalApiKey"("teamMembershipId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialGroupGrant_teamGroupId_resourceId_idx" ON "TeamCredentialGroupGrant"("teamGroupId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialMemberGrant_teamMembershipId_resourceId_idx" ON "TeamCredentialMemberGrant"("teamMembershipId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE INDEX "TCRM_recipient_resource_idx" ON "TeamCredentialRecipientMaterial"("recipientAccountId" ASC, "resourceId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TCRM_resource_recipient_member_key" ON "TeamCredentialRecipientMaterial"("resourceId" ASC, "recipientAccountId" ASC, "sourceMemberKey" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialResource_brokerMachineId_idx" ON "TeamCredentialResource"("brokerMachineId" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialResource_brokerPoolId_idx" ON "TeamCredentialResource"("brokerPoolId" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialResource_custodianAccountId_updatedAt_idx" ON "TeamCredentialResource"("custodianAccountId" ASC, "updatedAt" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialResource_teamId_enabled_updatedAt_idx" ON "TeamCredentialResource"("teamId" ASC, "enabled" ASC, "updatedAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamCredentialUsageLimit_identity_key" ON "TeamCredentialUsageLimit"("resourceId" ASC, "subjectKind" ASC, "subjectId" ASC, "period" ASC, "metric" ASC);

-- CreateIndex
CREATE INDEX "TeamCredentialUsageLimit_resourceId_enabled_idx" ON "TeamCredentialUsageLimit"("resourceId" ASC, "enabled" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamDirectoryGroup_directorySourceId_externalGroupId_key" ON "TeamDirectoryGroup"("directorySourceId" ASC, "externalGroupId" ASC);

-- CreateIndex
CREATE INDEX "TeamDirectoryGroupMember_directorySourceId_externalUserId_idx" ON "TeamDirectoryGroupMember"("directorySourceId" ASC, "externalUserId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamDirectorySource_externalSourceKey_key" ON "TeamDirectorySource"("externalSourceKey" ASC);

-- CreateIndex
CREATE INDEX "TeamDirectorySource_githubAppInstallationId_idx" ON "TeamDirectorySource"("githubAppInstallationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamDirectorySource_id_teamId_key" ON "TeamDirectorySource"("id" ASC, "teamId" ASC);

-- CreateIndex
CREATE INDEX "TeamDirectorySource_state_manualSyncRequestedAt_idx" ON "TeamDirectorySource"("state" ASC, "manualSyncRequestedAt" ASC);

-- CreateIndex
CREATE INDEX "TeamDirectorySource_state_retryNotBefore_lastAttemptAt_id_idx" ON "TeamDirectorySource"("state" ASC, "retryNotBefore" ASC, "lastAttemptAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "TeamDirectorySource_teamId_state_idx" ON "TeamDirectorySource"("teamId" ASC, "state" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamIdentityConnection_id_teamId_key" ON "TeamIdentityConnection"("id" ASC, "teamId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamIdentityConnection_teamId_providerInstanceId_key" ON "TeamIdentityConnection"("teamId" ASC, "providerInstanceId" ASC);

-- CreateIndex
CREATE INDEX "TeamMembershipIdentityConnectionManagement_connection_idx" ON "TeamMembershipIdentityConnectionManagement"("teamIdentityConnectionId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamMembershipIdentityConnectionManagement_membership_team_key" ON "TeamMembershipIdentityConnectionManagement"("teamMembershipId" ASC, "teamId" ASC);

-- CreateIndex
CREATE INDEX "TeamProvisionedIdentity_boundAccountId_idx" ON "TeamProvisionedIdentity"("boundAccountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamProvisionedIdentity_directorySourceId_externalUserId_key" ON "TeamProvisionedIdentity"("directorySourceId" ASC, "externalUserId" ASC);

-- CreateIndex
CREATE INDEX "TeamProvisionedIdentity_directorySourceId_state_idx" ON "TeamProvisionedIdentity"("directorySourceId" ASC, "state" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamProvisionedIdentity_membership_team_key" ON "TeamProvisionedIdentity"("teamMembershipId" ASC, "teamMembershipTeamId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamProvisionedIdentity_teamMembershipId_key" ON "TeamProvisionedIdentity"("teamMembershipId" ASC);

-- CreateIndex
CREATE INDEX "UETCGA_group_event_idx" ON "UsageEventTeamCredentialGroupAttribution"("teamGroupId" ASC, "usageEventId" ASC);

-- CreateIndex
CREATE INDEX "WorkflowRunDataKeyEnvelope_recipientAccountId_idx" ON "WorkflowRunDataKeyEnvelope"("recipientAccountId" ASC);

-- CreateIndex
CREATE INDEX "WorkflowRunInvocation_lifecycle_idx" ON "WorkflowRunInvocation"("runId" ASC, "lifecycle" ASC, "sequence" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowRunInvocation_run_sequence_key" ON "WorkflowRunInvocation"("runId" ASC, "sequence" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowRunInvocation_slot_attempt_key" ON "WorkflowRunInvocation"("runId" ASC, "parentRecordId" ASC, "memberOrdinal" ASC, "attempt" ASC);

-- CreateIndex
CREATE INDEX "AccountApiToken_parentTokenId_idx" ON "AccountApiToken"("parentTokenId" ASC);

-- CreateIndex
CREATE INDEX "Automation_account_scope_idx" ON "Automation"("accountId" ASC, "scopeSessionId" ASC);

-- CreateIndex
CREATE INDEX "Automation_account_workflow_idx" ON "Automation"("accountId" ASC, "workflowDefinitionId" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_account_created_id_idx" ON "AutomationRun"("accountId" ASC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationRun_account_origin_created_id_idx" ON "AutomationRun"("accountId" ASC, "originKind" ASC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationRun_originSession_created_id_idx" ON "AutomationRun"("originSessionId" ASC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationRun_source_created_id_idx" ON "AutomationRun"("sourceArtifactId" ASC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationTrigger_run_lifecycle_lookup_idx" ON "AutomationTrigger"("sourceRunId" ASC, "kind" ASC, "deletedAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PublicSessionShare_artifactId_key" ON "PublicSessionShare"("artifactId" ASC);

-- CreateIndex
CREATE INDEX "Session_createdByApiTokenId_idx" ON "Session"("createdByApiTokenId" ASC);

-- CreateIndex
CREATE INDEX "SubagentCustody_source_retirement_idx" ON "SessionSubagentCustody"("accountId" ASC, "pluginId" ASC, "sourceCustodyKind" ASC, "sourceCustodyId" ASC);

-- CreateIndex
CREATE INDEX "SubagentCustodyReceipt_source_retirement_idx" ON "SessionSubagentCustodyReceipt"("accountId" ASC, "pluginId" ASC, "sourceCustodyKind" ASC, "sourceCustodyId" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_resource_actor_observed_idx" ON "UsageEvent"("teamCredentialResourceId" ASC, "teamCredentialActorAccountId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_teamCredentialExternalApiKeyId_observedAt_idx" ON "UsageEvent"("teamCredentialExternalApiKeyId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_teamCredentialResourceId_observedAt_idx" ON "UsageEvent"("teamCredentialResourceId" ASC, "observedAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "review_comments_account_finding_scope_key" ON "review_comments"("account_id" ASC, "finding_scope_key" ASC);

-- AddForeignKey
ALTER TABLE "AccessKey" ADD CONSTRAINT "AccessKey_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountApiToken" ADD CONSTRAINT "AccountApiToken_parentTokenId_fkey" FOREIGN KEY ("parentTokenId") REFERENCES "AccountApiToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactAccountGrant" ADD CONSTRAINT "ArtifactAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactAccountGrant" ADD CONSTRAINT "ArtifactAccountGrant_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactAccountGrant" ADD CONSTRAINT "ArtifactAccountGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactBlob" ADD CONSTRAINT "ArtifactBlob_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactGroupGrant" ADD CONSTRAINT "ArtifactGroupGrant_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactGroupGrant" ADD CONSTRAINT "ArtifactGroupGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactGroupGrant" ADD CONSTRAINT "ArtifactGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactKeyEnvelope" ADD CONSTRAINT "ArtifactKeyEnvelope_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactKeyEnvelope" ADD CONSTRAINT "ArtifactKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactRevision" ADD CONSTRAINT "ArtifactRevision_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactTeamGrant" ADD CONSTRAINT "ArtifactTeamGrant_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactTeamGrant" ADD CONSTRAINT "ArtifactTeamGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactTeamGrant" ADD CONSTRAINT "ArtifactTeamGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_originSessionId_fkey" FOREIGN KEY ("originSessionId") REFERENCES "Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubAppInstallation" ADD CONSTRAINT "GitHubAppInstallation_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "GitHubAppRegistration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubAppRegistration" ADD CONSTRAINT "GitHubAppRegistration_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubAppRegistration" ADD CONSTRAINT "GitHubAppRegistration_ownerTeamId_fkey" FOREIGN KEY ("ownerTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdentityProviderInstance" ADD CONSTRAINT "IdentityProviderInstance_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdentityProviderInstance" ADD CONSTRAINT "IdentityProviderInstance_githubAppInstallationId_fkey" FOREIGN KEY ("githubAppInstallationId") REFERENCES "GitHubAppInstallation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "IdentityProviderInstance" ADD CONSTRAINT "IdentityProviderInstance_ownerTeamId_fkey" FOREIGN KEY ("ownerTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineAccountGrant" ADD CONSTRAINT "MachineAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineAccountGrant" ADD CONSTRAINT "MachineAccountGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineAccountGrant" ADD CONSTRAINT "MachineAccountGrant_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineGroupGrant" ADD CONSTRAINT "MachineGroupGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineGroupGrant" ADD CONSTRAINT "MachineGroupGrant_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineGroupGrant" ADD CONSTRAINT "MachineGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineKeyEnvelope" ADD CONSTRAINT "MachineKeyEnvelope_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineKeyEnvelope" ADD CONSTRAINT "MachineKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineTeamGrant" ADD CONSTRAINT "MachineTeamGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineTeamGrant" ADD CONSTRAINT "MachineTeamGrant_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineTeamGrant" ADD CONSTRAINT "MachineTeamGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManagedMachine" ADD CONSTRAINT "ManagedMachine_custodianAccountId_fkey" FOREIGN KEY ("custodianAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManagedMachine" ADD CONSTRAINT "ManagedMachine_enrolledMachineId_fkey" FOREIGN KEY ("enrolledMachineId") REFERENCES "Machine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManagedMachinePreset" ADD CONSTRAINT "ManagedMachinePreset_custodianAccountId_fkey" FOREIGN KEY ("custodianAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManagedMachinePreset" ADD CONSTRAINT "ManagedMachinePreset_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectSource" ADD CONSTRAINT "ProjectSource_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderAccountUsageHistory" ADD CONSTRAINT "ProviderAccountUsageHistory_accountId_recordId_fkey" FOREIGN KEY ("accountId", "recordId") REFERENCES "ProviderAccountUsageRecord"("accountId", "recordId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicSessionShare" ADD CONSTRAINT "PublicSessionShare_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretAccountGrant" ADD CONSTRAINT "SavedSecretAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretAccountGrant" ADD CONSTRAINT "SavedSecretAccountGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretAccountGrant" ADD CONSTRAINT "SavedSecretAccountGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "SavedSecretResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretGroupGrant" ADD CONSTRAINT "SavedSecretGroupGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretGroupGrant" ADD CONSTRAINT "SavedSecretGroupGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "SavedSecretResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretGroupGrant" ADD CONSTRAINT "SavedSecretGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretResource" ADD CONSTRAINT "SavedSecretResource_ownerAccountId_fkey" FOREIGN KEY ("ownerAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretResourceKeyEnvelope" ADD CONSTRAINT "SavedSecretResourceKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretResourceKeyEnvelope" ADD CONSTRAINT "SavedSecretResourceKeyEnvelope_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "SavedSecretResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretTeamGrant" ADD CONSTRAINT "SavedSecretTeamGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretTeamGrant" ADD CONSTRAINT "SavedSecretTeamGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "SavedSecretResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSecretTeamGrant" ADD CONSTRAINT "SavedSecretTeamGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_createdByApiTokenId_fkey" FOREIGN KEY ("createdByApiTokenId") REFERENCES "AccountApiToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionReportsTo" ADD CONSTRAINT "SessionReportsTo_leadSessionId_fkey" FOREIGN KEY ("leadSessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionReportsTo" ADD CONSTRAINT "SessionReportsTo_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSubagentCustodyRetiredSource" ADD CONSTRAINT "SessionSubagentCustodyRetiredGeneration_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionTeamCredentialBinding" ADD CONSTRAINT "SessionTeamCredentialBinding_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionTeamCredentialBinding" ADD CONSTRAINT "SessionTeamCredentialBinding_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialActivityEvent" ADD CONSTRAINT "TeamCredentialActivityEvent_actorAccountId_fkey" FOREIGN KEY ("actorAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialActivityEvent" ADD CONSTRAINT "TeamCredentialActivityEvent_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialExternalApiKey" ADD CONSTRAINT "TeamCredentialExternalApiKey_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialExternalApiKey" ADD CONSTRAINT "TeamCredentialExternalApiKey_teamMembershipId_fkey" FOREIGN KEY ("teamMembershipId") REFERENCES "TeamMembership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialGroupGrant" ADD CONSTRAINT "TeamCredentialGroupGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialGroupGrant" ADD CONSTRAINT "TeamCredentialGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialMemberGrant" ADD CONSTRAINT "TeamCredentialMemberGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialMemberGrant" ADD CONSTRAINT "TeamCredentialMemberGrant_teamMembershipId_fkey" FOREIGN KEY ("teamMembershipId") REFERENCES "TeamMembership"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialRecipientMaterial" ADD CONSTRAINT "TeamCredentialRecipientMaterial_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialRecipientMaterial" ADD CONSTRAINT "TeamCredentialRecipientMaterial_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialResource" ADD CONSTRAINT "TeamCredentialResource_brokerMachineId_fkey" FOREIGN KEY ("brokerMachineId") REFERENCES "Machine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialResource" ADD CONSTRAINT "TeamCredentialResource_brokerPoolId_fkey" FOREIGN KEY ("brokerPoolId") REFERENCES "MachinePool"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialResource" ADD CONSTRAINT "TeamCredentialResource_custodianAccountId_fkey" FOREIGN KEY ("custodianAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialResource" ADD CONSTRAINT "TeamCredentialResource_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCredentialUsageLimit" ADD CONSTRAINT "TeamCredentialUsageLimit_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamDirectoryGroup" ADD CONSTRAINT "TeamDirectoryGroup_directorySourceId_fkey" FOREIGN KEY ("directorySourceId") REFERENCES "TeamDirectorySource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamDirectoryGroupMember" ADD CONSTRAINT "TeamDirectoryGroupMember_directorySourceId_externalGroupId_fkey" FOREIGN KEY ("directorySourceId", "externalGroupId") REFERENCES "TeamDirectoryGroup"("directorySourceId", "externalGroupId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamDirectoryGroupMember" ADD CONSTRAINT "TeamDirectoryGroupMember_directorySourceId_externalUserId_fkey" FOREIGN KEY ("directorySourceId", "externalUserId") REFERENCES "TeamProvisionedIdentity"("directorySourceId", "externalUserId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamDirectoryGroupMember" ADD CONSTRAINT "TeamDirectoryGroupMember_directorySourceId_fkey" FOREIGN KEY ("directorySourceId") REFERENCES "TeamDirectorySource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamDirectorySource" ADD CONSTRAINT "TeamDirectorySource_githubAppInstallationId_fkey" FOREIGN KEY ("githubAppInstallationId") REFERENCES "GitHubAppInstallation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamDirectorySource" ADD CONSTRAINT "TeamDirectorySource_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamDirectorySource" ADD CONSTRAINT "TeamDirectorySource_teamIdentityConnectionId_teamId_fkey" FOREIGN KEY ("teamIdentityConnectionId", "teamId") REFERENCES "TeamIdentityConnection"("id", "teamId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamExternalGroupBinding" ADD CONSTRAINT "TeamExternalGroupBinding_directorySourceId_teamId_fkey" FOREIGN KEY ("directorySourceId", "teamId") REFERENCES "TeamDirectorySource"("id", "teamId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamExternalGroupBinding" ADD CONSTRAINT "TeamExternalGroupBinding_teamIdentityConnectionId_teamId_fkey" FOREIGN KEY ("teamIdentityConnectionId", "teamId") REFERENCES "TeamIdentityConnection"("id", "teamId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamIdentityConnection" ADD CONSTRAINT "TeamIdentityConnection_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamIdentityConnection" ADD CONSTRAINT "TeamIdentityConnection_providerInstanceId_fkey" FOREIGN KEY ("providerInstanceId") REFERENCES "IdentityProviderInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamIdentityConnection" ADD CONSTRAINT "TeamIdentityConnection_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMembershipIdentityConnectionManagement" ADD CONSTRAINT "TeamMembershipIdentityConnectionManagement_connection_fkey" FOREIGN KEY ("teamIdentityConnectionId", "teamId") REFERENCES "TeamIdentityConnection"("id", "teamId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamMembershipIdentityConnectionManagement" ADD CONSTRAINT "TeamMembershipIdentityConnectionManagement_membership_fkey" FOREIGN KEY ("teamMembershipId", "teamId") REFERENCES "TeamMembership"("id", "teamId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamProvisionedIdentity" ADD CONSTRAINT "TeamProvisionedIdentity_boundAccountId_fkey" FOREIGN KEY ("boundAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamProvisionedIdentity" ADD CONSTRAINT "TeamProvisionedIdentity_directorySourceId_fkey" FOREIGN KEY ("directorySourceId", "teamId") REFERENCES "TeamDirectorySource"("id", "teamId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamProvisionedIdentity" ADD CONSTRAINT "TeamProvisionedIdentity_teamMembershipId_fkey" FOREIGN KEY ("teamMembershipId", "teamMembershipTeamId") REFERENCES "TeamMembership"("id", "teamId") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "UsageEventTeamCredentialGroupAttribution" ADD CONSTRAINT "UsageEventTeamCredentialGroupAttribution_usageEventId_fkey" FOREIGN KEY ("usageEventId") REFERENCES "UsageEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRunDataKeyEnvelope" ADD CONSTRAINT "WorkflowRunDataKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRunDataKeyEnvelope" ADD CONSTRAINT "WorkflowRunDataKeyEnvelope_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRunInvocation" ADD CONSTRAINT "WorkflowRunInvocation_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
