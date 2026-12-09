CREATE TABLE "AppleReferralCodeAllocation" (
    "digest" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NULL,
    "productId" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppleReferralCodeAllocation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AppleReferralCodeAllocation_accountId_key" ON "AppleReferralCodeAllocation"("accountId");
ALTER TABLE "CustomerReferralReward" ADD COLUMN "appleCodeDigest" TEXT NULL;
ALTER TABLE "CustomerReferralReward" ADD CONSTRAINT "CustomerReferralReward_appleCodeDigest_fkey" FOREIGN KEY ("appleCodeDigest") REFERENCES "AppleReferralCodeAllocation"("digest") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerReferralReward" ADD COLUMN "appleRedemptionTransactionId" TEXT NULL;
CREATE UNIQUE INDEX "CustomerReferralReward_appleCodeDigest_key" ON "CustomerReferralReward"("appleCodeDigest");
CREATE UNIQUE INDEX "CustomerReferralReward_appleRedemptionTransactionId_key" ON "CustomerReferralReward"("appleRedemptionTransactionId");
ALTER TABLE "BillingRevenueEntry" ADD COLUMN "nativeReferralChain" TEXT NULL;
ALTER TABLE "BillingRevenueEntry" ADD COLUMN "nativeReferralMilestone" TEXT NULL;
CREATE INDEX "BillingRevenueEntry_native_referral_chain_idx" ON "BillingRevenueEntry"("accountId", "nativeReferralChain");
