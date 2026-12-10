ALTER TABLE "AccountLiveActivityTarget" ADD COLUMN "signInId" TEXT;
CREATE INDEX "AccountLiveActivityTarget_accountId_signInId_idx" ON "AccountLiveActivityTarget"("accountId", "signInId");
