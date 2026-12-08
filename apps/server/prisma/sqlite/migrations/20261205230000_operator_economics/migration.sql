-- CreateTable
CREATE TABLE "BillingRevenueEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "relatedEntryId" TEXT,
    "providerTransactionId" TEXT,
    "disputeId" TEXT,
    "grossCents" INTEGER NOT NULL,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "feeEstimated" BOOLEAN NOT NULL DEFAULT true,
    "netCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "featureKey" TEXT,
    "occurredAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BillingRevenueEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "BillingRevenueEntry_relatedEntryId_fkey" FOREIGN KEY ("relatedEntryId") REFERENCES "BillingRevenueEntry" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OperatorCostRateVersion" (
    "version" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "rates" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "OperatorFixedCostEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "monthKey" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AccountDailyCostRollup" (
    "accountId" TEXT NOT NULL,
    "dayKey" TEXT NOT NULL,
    "voiceCents" INTEGER NOT NULL DEFAULT 0,
    "analyticsCents" INTEGER NOT NULL DEFAULT 0,
    "growthCents" INTEGER NOT NULL DEFAULT 0,
    "alwaysOnCents" INTEGER NOT NULL DEFAULT 0,
    "sandboxCents" INTEGER NOT NULL DEFAULT 0,
    "storageCents" INTEGER NOT NULL DEFAULT 0,
    "relayCents" INTEGER NOT NULL DEFAULT 0,
    "resetsEstimatedCents" INTEGER NOT NULL DEFAULT 0,
    "totalCents" INTEGER NOT NULL DEFAULT 0,
    "measuredMask" INTEGER NOT NULL DEFAULT 0,
    "vaultBytes" BIGINT NOT NULL DEFAULT 0,
    "artifactBytes" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("accountId", "dayKey")
);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_accountId_occurredAt_idx" ON "BillingRevenueEntry"("accountId", "occurredAt");

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_occurredAt_currency_idx" ON "BillingRevenueEntry"("occurredAt", "currency");

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_relatedEntryId_idx" ON "BillingRevenueEntry"("relatedEntryId");

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_provider_providerTransactionId_idx" ON "BillingRevenueEntry"("provider", "providerTransactionId");

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_provider_disputeId_idx" ON "BillingRevenueEntry"("provider", "disputeId");

-- CreateIndex
CREATE INDEX "OperatorFixedCostEntry_monthKey_currency_idx" ON "OperatorFixedCostEntry"("monthKey", "currency");

-- CreateIndex
CREATE INDEX "AccountDailyCostRollup_dayKey_idx" ON "AccountDailyCostRollup"("dayKey");

-- CreateIndex
CREATE INDEX "VoiceConversation_createdAt_id_idx" ON "VoiceConversation"("createdAt", "id");
