-- AlterTable
ALTER TABLE "Automation" ADD COLUMN "cloudDataViewId" TEXT;
ALTER TABLE "Automation" ADD COLUMN "cloudDataViewRevision" INTEGER;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN "cloudDataViewId" TEXT;
ALTER TABLE "AutomationRun" ADD COLUMN "cloudDataViewRevision" INTEGER;
ALTER TABLE "AutomationRun" ADD COLUMN "dataViewResultCiphertext" BLOB;
ALTER TABLE "AutomationRun" ADD COLUMN "dataViewResultRowCount" INTEGER;

-- CreateTable
CREATE TABLE "DataView" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "viewArtifactId" TEXT NOT NULL,
    "visibleTeamId" TEXT,
    "sourceKind" TEXT NOT NULL,
    "sourceRef" JSONB NOT NULL,
    "sourceContentDigest" TEXT,
    "revision" INTEGER NOT NULL,
    "hostedSourceCiphertext" BLOB NOT NULL,
    "rowLimit" INTEGER NOT NULL,
    "outputBytesLimit" INTEGER NOT NULL,
    "engine" TEXT,
    "credentialResourceId" TEXT,
    "credentialRevision" INTEGER,
    "consentedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invalidatedAt" DATETIME,
    "invalidatedForViewRevision" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DataView_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "DataView_accountId_invalidatedAt_idx" ON "DataView"("accountId", "invalidatedAt");
