ALTER TABLE "BillingRevenueEntry" ADD COLUMN "recognitionStartsAt" DATETIME;
ALTER TABLE "BillingRevenueEntry" ADD COLUMN "recognitionEndsAt" DATETIME;
CREATE INDEX "BillingRevenueEntry_recognitionEndsAt_idx" ON "BillingRevenueEntry"("recognitionEndsAt");
