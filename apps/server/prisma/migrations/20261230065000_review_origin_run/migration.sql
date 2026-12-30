ALTER TABLE "ReviewMetadata" ADD COLUMN "originRunId" TEXT;
CREATE INDEX "ReviewMetadata_originRunId_idx" ON "ReviewMetadata" ("originRunId");
