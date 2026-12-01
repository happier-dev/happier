-- AlterTable
ALTER TABLE "TeamCredentialResource" ADD COLUMN     "quotaVisible" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "ConnectedServiceAuthGroup" ADD COLUMN     "active_team_credential_member_key" TEXT;

-- AlterTable
ALTER TABLE "ConnectedServiceAuthGroupMember" ADD COLUMN     "team_credential_resource_id" TEXT,
ALTER COLUMN "credential_id" DROP NOT NULL,
ALTER COLUMN "qualified_identity_digest" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "csagm_team_resource_idx" ON "ConnectedServiceAuthGroupMember"("team_credential_resource_id");

-- CreateIndex
CREATE UNIQUE INDEX "csagm_group_team_resource_key" ON "ConnectedServiceAuthGroupMember"("groupDbId", "team_credential_resource_id");

-- AddForeignKey
ALTER TABLE "ConnectedServiceAuthGroupMember" ADD CONSTRAINT "csagm_team_resource_fkey" FOREIGN KEY ("team_credential_resource_id") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ConnectedServiceAuthGroup" ADD CONSTRAINT "csag_active_arm_check"
    CHECK ("active_team_credential_member_key" IS NULL OR "active_connected_account_id" IS NULL);

ALTER TABLE "ConnectedServiceAuthGroupMember" ADD CONSTRAINT "csagm_source_arm_check" CHECK (
        ("team_credential_resource_id" IS NULL AND "credential_id" IS NOT NULL AND "qualified_identity_digest" IS NOT NULL)
        OR ("team_credential_resource_id" IS NOT NULL AND "credential_id" IS NULL AND "qualified_identity_digest" IS NULL)
    );
