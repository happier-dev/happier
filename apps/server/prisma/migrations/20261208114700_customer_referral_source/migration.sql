ALTER TABLE "Account" ADD COLUMN "customerReferralCode" TEXT;
CREATE UNIQUE INDEX "Account_customerReferralCode_key" ON "Account"("customerReferralCode");
ALTER TABLE "AccountReferralAttribution" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'legacy';

CREATE TABLE "PolarCustomerReferralDiscount" (
    "discountId" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "settledOrderId" TEXT NULL,
    CONSTRAINT "PolarCustomerReferralDiscount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AccountReferralAttribution"("accountId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PolarCustomerReferralDiscount_checkout_key" ON "PolarCustomerReferralDiscount"("accountId", "productId", "amountMinor", "scope");

CREATE TABLE "CustomerReferralReward" (
    "firstOrderId" TEXT NOT NULL PRIMARY KEY,
    "referrerId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "friendAmountMinor" INTEGER NOT NULL DEFAULT 0,
    "renewalOrderId" TEXT,
    "polarDiscountId" TEXT,
    "playDeferralProductId" TEXT,
    "playDeferralEndsAt" TIMESTAMP(3),
    "earnedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    CONSTRAINT "CustomerReferralReward_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "CustomerReferralReward_referrerId_earnedAt_idx" ON "CustomerReferralReward"("referrerId", "earnedAt");
CREATE UNIQUE INDEX "CustomerReferralReward_polarDiscountId_key" ON "CustomerReferralReward"("polarDiscountId");
CREATE UNIQUE INDEX "PolarCustomerReferralDiscount_settledOrderId_key" ON "PolarCustomerReferralDiscount"("settledOrderId");
