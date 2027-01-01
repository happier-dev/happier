ALTER TABLE "ReviewMetadata" ADD COLUMN "handoverRecipientAccountId" TEXT,
ADD COLUMN "handover" JSONB,
ADD COLUMN "owningTask" JSONB;
CREATE INDEX "ReviewMetadata_handoverRecipientAccountId_idx" ON "ReviewMetadata" ("handoverRecipientAccountId");
