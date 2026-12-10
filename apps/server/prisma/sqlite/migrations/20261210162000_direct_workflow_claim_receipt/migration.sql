CREATE TABLE "new_AutomationWorkerClaimReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "machineInstallationId" TEXT NOT NULL,
    "claimResultJson" TEXT NOT NULL,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AutomationWorkerClaimReceipt_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "new_AutomationWorkerClaimReceipt"
    ("id", "accountId", "machineId", "machineInstallationId", "claimResultJson", "expiresAt", "createdAt")
SELECT "id", "accountId", "machineId", "machineInstallationId", "claimResultJson", "expiresAt", "createdAt"
FROM "AutomationWorkerClaimReceipt";

DROP TABLE "AutomationWorkerClaimReceipt";
ALTER TABLE "new_AutomationWorkerClaimReceipt" RENAME TO "AutomationWorkerClaimReceipt";
CREATE INDEX "AutomationWorkerClaimReceipt_accountId_machineId_idx" ON "AutomationWorkerClaimReceipt"("accountId", "machineId");
CREATE INDEX "AutomationWorkerClaimReceipt_expiresAt_idx" ON "AutomationWorkerClaimReceipt"("expiresAt");
