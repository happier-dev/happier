-- CreateTable
CREATE TABLE "PlanGrant" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageGrantBatch" (
    "id" TEXT NOT NULL,
    "meter" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "selection" JSONB,
    "cursor" TEXT,
    "issuedByAccountId" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageGrantBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageGrant" (
    "id" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "meter" TEXT NOT NULL,
    "period" TEXT,
    "amount" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "tokenHash" TEXT,
    "batchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HostedUsageAttribution" (
    "ownerKind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "settled" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HostedUsageAttribution_pkey" PRIMARY KEY ("ownerKind","ownerId","period","metric","accountId")
);


-- Preserve existing manual awards before the column-only bypass is removed.
INSERT INTO "PlanGrant" ("id", "accountId", "planId", "source", "startsAt", "endsAt", "updatedAt")
SELECT 'legacy:' || "id", "id", "plan", 'legacy', "createdAt", "planEndsAt", CURRENT_TIMESTAMP
FROM "Account" WHERE "planSource" = 'manual' AND "plan" IS NOT NULL;

-- CreateIndex
CREATE INDEX "PlanGrant_accountId_revokedAt_endsAt_idx" ON "PlanGrant"("accountId", "revokedAt", "endsAt");

-- CreateIndex
CREATE INDEX "PlanGrant_startsAt_endsAt_idx" ON "PlanGrant"("startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "UsageGrantBatch_status_createdAt_idx" ON "UsageGrantBatch"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UsageGrant_tokenHash_key" ON "UsageGrant"("tokenHash");

-- CreateIndex
CREATE INDEX "UsageGrant_ownerKind_ownerId_meter_period_status_idx" ON "UsageGrant"("ownerKind", "ownerId", "meter", "period", "status");

-- CreateIndex
CREATE INDEX "UsageGrant_accountId_meter_status_period_idx" ON "UsageGrant"("accountId", "meter", "status", "period");

-- CreateIndex
CREATE INDEX "UsageGrant_teamId_meter_status_period_idx" ON "UsageGrant"("teamId", "meter", "status", "period");

-- CreateIndex
CREATE UNIQUE INDEX "UsageGrant_batchId_accountId_meter_key" ON "UsageGrant"("batchId", "accountId", "meter");

-- CreateIndex
CREATE UNIQUE INDEX "UsageGrant_batchId_teamId_meter_key" ON "UsageGrant"("batchId", "teamId", "meter");

-- CreateIndex
CREATE INDEX "HostedUsageAttribution_accountId_period_metric_idx" ON "HostedUsageAttribution"("accountId", "period", "metric");

-- CreateIndex
CREATE INDEX "Account_plan_planEndsAt_idx" ON "Account"("plan", "planEndsAt");

-- AddForeignKey
ALTER TABLE "PlanGrant" ADD CONSTRAINT "PlanGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageGrant" ADD CONSTRAINT "UsageGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageGrant" ADD CONSTRAINT "UsageGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageGrant" ADD CONSTRAINT "UsageGrant_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "UsageGrantBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HostedUsageAttribution" ADD CONSTRAINT "HostedUsageAttribution_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
