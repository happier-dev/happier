-- AlterTable
ALTER TABLE "Account" ADD COLUMN "planVoiceBillingBlocked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN "planVoiceBillingBlocked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "VoiceSessionLease" ADD COLUMN "lastHeartbeatAt" DATETIME;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'conversation';
ALTER TABLE "VoiceSessionLease" ADD COLUMN "packReservedSeconds" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "providerUsage" JSONB;

-- CreateTable
CREATE TABLE "VoicePackCreditEntry" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "polarOrderId" TEXT,
    "seconds" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VoicePackCreditEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HostedUsageBucket" (
    "ownerKind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "settled" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("ownerKind", "ownerId", "period", "metric")
);

-- CreateIndex
CREATE INDEX "VoicePackCreditEntry_accountId_idx" ON "VoicePackCreditEntry"("accountId");

-- CreateIndex
CREATE INDEX "VoicePackCreditEntry_accountId_polarOrderId_idx" ON "VoicePackCreditEntry"("accountId", "polarOrderId");

-- CreateIndex
CREATE INDEX "HostedUsageBucket_period_metric_idx" ON "HostedUsageBucket"("period", "metric");
