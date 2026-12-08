-- AlterTable
ALTER TABLE "TeamCredentialResource" ADD COLUMN "quotaVisible" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "ConnectedServiceAuthGroup" ADD COLUMN "active_team_credential_member_key" TEXT
    CONSTRAINT "csag_active_arm_check" CHECK ("active_team_credential_member_key" IS NULL OR "active_connected_account_id" IS NULL);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ConnectedServiceAuthGroupMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "groupDbId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "credential_id" TEXT,
    "team_credential_resource_id" TEXT,
    "qualified_service_digest" TEXT NOT NULL,
    "qualified_group_digest" TEXT NOT NULL,
    "qualified_identity_digest" TEXT,
    "vendor" TEXT,
    "groupId" TEXT,
    "profileId" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "stateJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "csagm_source_arm_check" CHECK (
        ("team_credential_resource_id" IS NULL AND "credential_id" IS NOT NULL AND "qualified_identity_digest" IS NOT NULL)
        OR ("team_credential_resource_id" IS NOT NULL AND "credential_id" IS NULL AND "qualified_identity_digest" IS NULL)
    ),
    CONSTRAINT "ConnectedServiceAuthGroupMember_accountId_qualified_service_digest_qualified_group_digest_groupDbId_fkey" FOREIGN KEY ("accountId", "qualified_service_digest", "qualified_group_digest", "groupDbId") REFERENCES "ConnectedServiceAuthGroup" ("accountId", "qualified_service_digest", "qualified_group_digest", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ConnectedServiceAuthGroupMember_accountId_qualified_service_digest_qualified_identity_digest_credential_id_fkey" FOREIGN KEY ("accountId", "qualified_service_digest", "qualified_identity_digest", "credential_id") REFERENCES "ServiceAccountToken" ("accountId", "qualified_service_digest", "qualified_identity_digest", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ConnectedServiceAuthGroupMember_team_credential_resource_id_fkey" FOREIGN KEY ("team_credential_resource_id") REFERENCES "TeamCredentialResource" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ConnectedServiceAuthGroupMember" ("accountId", "createdAt", "credential_id", "enabled", "groupDbId", "groupId", "id", "priority", "profileId", "qualified_group_digest", "qualified_identity_digest", "qualified_service_digest", "stateJson", "updatedAt", "vendor") SELECT "accountId", "createdAt", "credential_id", "enabled", "groupDbId", "groupId", "id", "priority", "profileId", "qualified_group_digest", "qualified_identity_digest", "qualified_service_digest", "stateJson", "updatedAt", "vendor" FROM "ConnectedServiceAuthGroupMember";
DROP TABLE "ConnectedServiceAuthGroupMember";
ALTER TABLE "new_ConnectedServiceAuthGroupMember" RENAME TO "ConnectedServiceAuthGroupMember";
CREATE INDEX "csagm_team_resource_idx" ON "ConnectedServiceAuthGroupMember"("team_credential_resource_id");
CREATE INDEX "ConnectedServiceAuthGroupMember_groupDbId_idx" ON "ConnectedServiceAuthGroupMember"("groupDbId");
CREATE INDEX "ConnectedServiceAuthGroupMember_credential_id_idx" ON "ConnectedServiceAuthGroupMember"("credential_id");
CREATE UNIQUE INDEX "csagm_account_vendor_group_profile_key" ON "ConnectedServiceAuthGroupMember"("accountId", "vendor", "groupId", "profileId");
CREATE UNIQUE INDEX "csagm_group_credential_key" ON "ConnectedServiceAuthGroupMember"("groupDbId", "credential_id");
CREATE UNIQUE INDEX "csagm_group_team_resource_key" ON "ConnectedServiceAuthGroupMember"("groupDbId", "team_credential_resource_id");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
