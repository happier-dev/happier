-- Account deletion clears the writer from other people's records.
CREATE INDEX "SessionSystemRecord_contentWriterAccountId_idx" ON "SessionSystemRecord"("contentWriterAccountId");
