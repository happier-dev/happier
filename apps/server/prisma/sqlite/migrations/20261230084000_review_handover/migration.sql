ALTER TABLE "ReviewMetadata" ADD COLUMN "handoverRecipientAccountId" TEXT;
ALTER TABLE "ReviewMetadata" ADD COLUMN "handover" JSONB;
ALTER TABLE "ReviewMetadata" ADD COLUMN "owningTask" JSONB;
CREATE INDEX "ReviewMetadata_handoverRecipientAccountId_idx" ON "ReviewMetadata" ("handoverRecipientAccountId");
