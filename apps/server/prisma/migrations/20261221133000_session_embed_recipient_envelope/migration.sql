CREATE TABLE "SessionEmbedDataKeyEnvelope" (
    "sessionId" TEXT NOT NULL,
    "embedTokenId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA,
    CONSTRAINT "SessionEmbedDataKeyEnvelope_pkey" PRIMARY KEY ("sessionId", "embedTokenId"),
    CONSTRAINT "SessionEmbedDataKeyEnvelope_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SessionEmbedDataKeyEnvelope_embedTokenId_fkey" FOREIGN KEY ("embedTokenId") REFERENCES "AccountApiToken"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SessionEmbedDataKeyEnvelope_embedTokenId_idx" ON "SessionEmbedDataKeyEnvelope"("embedTokenId");
