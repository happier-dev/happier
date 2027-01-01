ALTER TABLE "AutomationRun" ADD COLUMN "resultRecipientSessionId" TEXT NULL;
ALTER TABLE "AutomationRun" ADD COLUMN "resultRecipientEnvelope" TEXT NULL;
CREATE INDEX "AutomationRun_resultRecipient_created_id_idx" ON "AutomationRun"("resultRecipientSessionId", "createdAt" DESC, "id" DESC);
