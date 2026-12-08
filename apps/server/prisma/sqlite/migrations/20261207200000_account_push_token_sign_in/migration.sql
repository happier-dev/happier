ALTER TABLE "AccountPushToken" ADD COLUMN "signInId" TEXT;
CREATE INDEX "AccountPushToken_accountId_signInId_idx" ON "AccountPushToken"("accountId", "signInId");
