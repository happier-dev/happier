PRAGMA foreign_keys=OFF;

CREATE TABLE "new_TeamCredentialResource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "teamId" TEXT,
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
    "brokerPoolId" TEXT,
    "allMembersDeliveryMode" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "quotaVisible" BOOLEAN NOT NULL DEFAULT true,
    "allMembersAllowTeamAutomations" BOOLEAN NOT NULL DEFAULT false,
    FOREIGN KEY ("brokerPoolId") REFERENCES "MachinePool" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    FOREIGN KEY ("brokerMachineId") REFERENCES "Machine" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    FOREIGN KEY ("custodianAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_TeamCredentialResource" ("allMembersAllowTeamAutomations", "allMembersDeliveryMode", "brokerMachineId", "brokerPoolId", "createdAt", "custodianAccountId", "directSourceVersionsJson", "disclosureCeiling", "displayName", "enabled", "id", "quotaVisible", "requestPolicyJson", "revision", "sessionUsePolicy", "sourceBindingJson", "teamId", "updatedAt") SELECT "allMembersAllowTeamAutomations", "allMembersDeliveryMode", "brokerMachineId", "brokerPoolId", "createdAt", "custodianAccountId", "directSourceVersionsJson", "disclosureCeiling", "displayName", "enabled", "id", "quotaVisible", "requestPolicyJson", "revision", "sessionUsePolicy", "sourceBindingJson", "teamId", "updatedAt" FROM "TeamCredentialResource";
DROP TABLE "TeamCredentialResource";
ALTER TABLE "new_TeamCredentialResource" RENAME TO "TeamCredentialResource";
CREATE INDEX "TeamCredentialResource_brokerPoolId_idx" ON "TeamCredentialResource"("brokerPoolId" ASC);
CREATE INDEX "TeamCredentialResource_brokerMachineId_idx" ON "TeamCredentialResource"("brokerMachineId" ASC);
CREATE INDEX "TeamCredentialResource_custodianAccountId_updatedAt_idx" ON "TeamCredentialResource"("custodianAccountId" ASC, "updatedAt" ASC);
CREATE INDEX "TeamCredentialResource_teamId_enabled_updatedAt_idx" ON "TeamCredentialResource"("teamId" ASC, "enabled" ASC, "updatedAt" ASC);

CREATE TABLE "TeamCredentialAccountGrant" (
    "resourceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "deliveryMode" TEXT NOT NULL,
    PRIMARY KEY ("resourceId", "accountId"),
    CONSTRAINT "TeamCredentialAccountGrant_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TeamCredentialResource" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamCredentialAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TeamCredentialAccountGrant_accountId_resourceId_idx" ON "TeamCredentialAccountGrant" ("accountId", "resourceId");

PRAGMA foreign_keys=ON;
