-- Preserve the existing SQLite Account.avatar column type during the rebuild.
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Account" (
    "customerReferralCode" TEXT,
    "pluginCollectionRows" BIGINT NOT NULL DEFAULT 0,
    "pluginCollectionEncodedBytes" BIGINT NOT NULL DEFAULT 0,
    "id" TEXT NOT NULL PRIMARY KEY,
    "homeRole" TEXT NOT NULL DEFAULT 'member',
    "status" TEXT NOT NULL DEFAULT 'active',
    "publicKey" TEXT,
    "contentPublicKey" BLOB,
    "contentPublicKeySig" BLOB,
    "pqSigningPublicKey" BLOB,
    "pqRecoveryRotationProofV1" JSONB,
    "pqRecoveryHistoryCapsule" BLOB,
    "xWingContentPublicKey" BLOB,
    "pqEnrollmentIncumbentSignature" BLOB,
    "pqEnrollmentPossessionSignature" BLOB,
    "pqEnrollmentPredecessorInstallations" JSONB,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "changesFloor" INTEGER NOT NULL DEFAULT 0,
    "feedSeq" BIGINT NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedTermsVersion" TEXT,
    "acceptedTermsAt" DATETIME,
    "updatedAt" DATETIME NOT NULL,
    "settings" TEXT,
    "settingsVersion" INTEGER NOT NULL DEFAULT 0,
    "remoteAlertPolicy" JSONB,
    "machineDriveReach" JSONB,
    "cloudMachineDefaultAccess" TEXT NOT NULL DEFAULT 'full',
    "tokenEpoch" INTEGER NOT NULL DEFAULT 0,
    "legacySignInsRevoked" BOOLEAN NOT NULL DEFAULT false,
    "terminalPresentUserPolicy" TEXT NOT NULL DEFAULT 'allowed',
    "encryptionMode" TEXT NOT NULL DEFAULT 'e2ee',
    "encryptionModeUpdatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accountScopedWriteV2At" DATETIME,
    "accountScopedResealComplete" BOOLEAN NOT NULL DEFAULT false,
    "automationMaxActiveRunsPerMachine" INTEGER NOT NULL DEFAULT 4,
    "automationRunRetention" TEXT NOT NULL DEFAULT 'thirtyDays',
    "sessionAutoFollowAssigned" BOOLEAN NOT NULL DEFAULT true,
    "sessionAutoFollowDirect" BOOLEAN NOT NULL DEFAULT false,
    "sessionAutoFollowTeam" BOOLEAN NOT NULL DEFAULT false,
    "sessionAutoFollowGroup" BOOLEAN NOT NULL DEFAULT false,
    "deliveryMutes" TEXT,
    "preferredHomeServerIdentityId" TEXT,
    "name" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "username" TEXT,
    "usernameAutoFillEnabled" BOOLEAN NOT NULL DEFAULT true,
    "avatar" TEXT,
    "plan" TEXT,
    "planSource" TEXT,
    "planEndsAt" DATETIME,
    "planRenews" BOOLEAN NOT NULL DEFAULT false,
    "planVoiceBillingBlocked" BOOLEAN NOT NULL DEFAULT false,
    "supporterRing" BOOLEAN NOT NULL DEFAULT false
);
INSERT INTO "new_Account" ("acceptedTermsAt", "acceptedTermsVersion", "accountScopedResealComplete", "accountScopedWriteV2At", "automationMaxActiveRunsPerMachine", "automationRunRetention", "avatar", "changesFloor", "cloudMachineDefaultAccess", "contentPublicKey", "contentPublicKeySig", "createdAt", "customerReferralCode", "deliveryMutes", "encryptionMode", "encryptionModeUpdatedAt", "feedSeq", "firstName", "homeRole", "id", "lastName", "legacySignInsRevoked", "machineDriveReach", "name", "plan", "planEndsAt", "planRenews", "planSource", "planVoiceBillingBlocked", "pluginCollectionEncodedBytes", "pluginCollectionRows", "pqEnrollmentIncumbentSignature", "pqEnrollmentPossessionSignature", "pqEnrollmentPredecessorInstallations", "pqRecoveryHistoryCapsule", "pqRecoveryRotationProofV1", "pqSigningPublicKey", "preferredHomeServerIdentityId", "publicKey", "remoteAlertPolicy", "seq", "sessionAutoFollowAssigned", "sessionAutoFollowDirect", "sessionAutoFollowGroup", "sessionAutoFollowTeam", "settings", "settingsVersion", "status", "supporterRing", "terminalPresentUserPolicy", "tokenEpoch", "updatedAt", "username", "usernameAutoFillEnabled", "xWingContentPublicKey") SELECT "acceptedTermsAt", "acceptedTermsVersion", "accountScopedResealComplete", "accountScopedWriteV2At", "automationMaxActiveRunsPerMachine", "automationRunRetention", "avatar", "changesFloor", "cloudMachineDefaultAccess", "contentPublicKey", "contentPublicKeySig", "createdAt", "customerReferralCode", "deliveryMutes", "encryptionMode", "encryptionModeUpdatedAt", "feedSeq", "firstName", "homeRole", "id", "lastName", "legacySignInsRevoked", "machineDriveReach", "name", "plan", "planEndsAt", "planRenews", "planSource", "planVoiceBillingBlocked", "pluginCollectionEncodedBytes", "pluginCollectionRows", "pqEnrollmentIncumbentSignature", "pqEnrollmentPossessionSignature", "pqEnrollmentPredecessorInstallations", "pqRecoveryHistoryCapsule", "pqRecoveryRotationProofV1", "pqSigningPublicKey", "preferredHomeServerIdentityId", "publicKey", "remoteAlertPolicy", "seq", "sessionAutoFollowAssigned", "sessionAutoFollowDirect", "sessionAutoFollowGroup", "sessionAutoFollowTeam", "settings", "settingsVersion", "status", "supporterRing", "terminalPresentUserPolicy", "tokenEpoch", "updatedAt", "username", "usernameAutoFillEnabled", "xWingContentPublicKey" FROM "Account";
DROP TABLE "Account";
ALTER TABLE "new_Account" RENAME TO "Account";
CREATE UNIQUE INDEX "Account_customerReferralCode_key" ON "Account"("customerReferralCode");
CREATE UNIQUE INDEX "Account_publicKey_key" ON "Account"("publicKey");
CREATE UNIQUE INDEX "Account_username_key" ON "Account"("username");
CREATE INDEX "Account_plan_planEndsAt_idx" ON "Account"("plan", "planEndsAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- The Restricted default predates any released preference writer.
UPDATE "Account" SET "cloudMachineDefaultAccess" = 'full' WHERE "cloudMachineDefaultAccess" = 'restricted';
