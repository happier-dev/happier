ALTER TABLE "BillingRevenueEntry" ADD COLUMN "recognitionStartsAt" TIMESTAMP(3);
ALTER TABLE "BillingRevenueEntry" ADD COLUMN "recognitionEndsAt" TIMESTAMP(3);
CREATE INDEX "BillingRevenueEntry_recognitionEndsAt_idx" ON "BillingRevenueEntry"("recognitionEndsAt");
