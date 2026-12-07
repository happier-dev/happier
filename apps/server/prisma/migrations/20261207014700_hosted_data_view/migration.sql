-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "cloudDataViewId" TEXT,
ADD COLUMN     "cloudDataViewRevision" INTEGER;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "cloudDataViewId" TEXT,
ADD COLUMN     "cloudDataViewRevision" INTEGER,
ADD COLUMN     "dataViewResultCiphertext" BYTEA,
ADD COLUMN     "dataViewResultRowCount" INTEGER;

-- CreateTable
CREATE TABLE "DataView" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "viewArtifactId" TEXT NOT NULL,
    "visibleTeamId" TEXT,
    "sourceKind" TEXT NOT NULL,
    "sourceRef" JSONB NOT NULL,
    "sourceContentDigest" TEXT,
    "revision" INTEGER NOT NULL,
    "hostedSourceCiphertext" BYTEA NOT NULL,
    "rowLimit" INTEGER NOT NULL,
    "outputBytesLimit" INTEGER NOT NULL,
    "engine" TEXT,
    "credentialResourceId" TEXT,
    "credentialRevision" INTEGER,
    "consentedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invalidatedAt" TIMESTAMP(3),
    "invalidatedForViewRevision" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DataView_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DataView_accountId_invalidatedAt_idx" ON "DataView"("accountId", "invalidatedAt");

-- AddForeignKey
ALTER TABLE "DataView" ADD CONSTRAINT "DataView_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
