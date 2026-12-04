-- AlterTable
ALTER TABLE "Account" ADD COLUMN "planVoiceBillingBlocked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN "planVoiceBillingBlocked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "VoiceSessionLease"
ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3),
ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'conversation',
ADD COLUMN "packReservedSeconds" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "providerUsage" JSONB;

-- CreateTable
CREATE TABLE "VoicePackCreditEntry" (
    "key" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "polarOrderId" TEXT,
    "seconds" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoicePackCreditEntry_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "HostedUsageBucket" (
    "ownerKind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "settled" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HostedUsageBucket_pkey" PRIMARY KEY ("ownerKind","ownerId","period","metric")
);

-- CreateIndex
CREATE INDEX "VoicePackCreditEntry_accountId_idx" ON "VoicePackCreditEntry"("accountId");

-- CreateIndex
CREATE INDEX "VoicePackCreditEntry_accountId_polarOrderId_idx" ON "VoicePackCreditEntry"("accountId", "polarOrderId");

-- CreateIndex
CREATE INDEX "HostedUsageBucket_period_metric_idx" ON "HostedUsageBucket"("period", "metric");

-- AddForeignKey
ALTER TABLE "VoicePackCreditEntry" ADD CONSTRAINT "VoicePackCreditEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
