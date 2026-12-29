CREATE TABLE "UsageCountProgress" (
    "id" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "phase" INTEGER NOT NULL,
    "cursorAt" TIMESTAMP(3),
    "cursorId" TEXT,
    PRIMARY KEY ("id")
);


CREATE TABLE "UsageCountedConversation" (
    "id" VARCHAR(64) NOT NULL,
    "accountId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "generation" VARCHAR(36) NOT NULL,
    "written" INTEGER NOT NULL,
    "counted" INTEGER NOT NULL,
    "firstCount" BOOLEAN NOT NULL,
    PRIMARY KEY ("id"),
    CONSTRAINT "UsageCountedConversation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "UsageCountedConversation_accountId_firstCount_idx" ON "UsageCountedConversation"("accountId", "firstCount");

CREATE TABLE "UsageCountedSource" (
    "id" SERIAL NOT NULL,
    "accountId" TEXT NOT NULL,
    "identity" VARCHAR(64) NOT NULL,
    "agentId" TEXT,
    "modelId" TEXT,
    "backendMode" TEXT,
    "projectKey" TEXT,
    "workspaceId" TEXT,
    "machineId" TEXT,
    "source" TEXT,
    "path" VARCHAR(16) NOT NULL,
    "execution" VARCHAR(16),
    "billingContext" VARCHAR(64),
    "costSource" VARCHAR(64),
    "currency" TEXT,
    "providerId" TEXT,
    "providerConnectionId" TEXT,
    "providerAttribution" VARCHAR(16),
    "providerSource" VARCHAR(16),
    "connectedAccount" JSONB,
    "publicEligible" BOOLEAN NOT NULL,
    "nativeSourceKey" VARCHAR(64),
    "amountMask" INTEGER NOT NULL,
    PRIMARY KEY ("id"),
    CONSTRAINT "UsageCountedSource_accountId_identity_key" UNIQUE ("accountId", "identity"),
    CONSTRAINT "UsageCountedSource_accountId_id_key" UNIQUE ("accountId", "id"),
    CONSTRAINT "UsageCountedSource_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "UsageCounted" (
    "id" SERIAL NOT NULL,
    "conversationId" VARCHAR(64) NOT NULL,
    "accountId" TEXT NOT NULL,
    "sourceId" INTEGER NOT NULL,
    "contributionId" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "lastAt" TIMESTAMP(3) NOT NULL,
    "contextCreatedAt" TIMESTAMP(3),
    "contextOrderId" TEXT,
    "sessionId" TEXT,
    "turnId" TEXT,
    "inputTokens" DOUBLE PRECISION,
    "outputTokens" DOUBLE PRECISION,
    "reasoningTokens" DOUBLE PRECISION,
    "cacheReadTokens" DOUBLE PRECISION,
    "cacheWriteTokens" DOUBLE PRECISION,
    "totalTokens" DOUBLE PRECISION,
    "measuredTokens" DOUBLE PRECISION,
    "categoryInputTokens" DOUBLE PRECISION,
    "categoryOutputTokens" DOUBLE PRECISION,
    "categoryReasoningTokens" DOUBLE PRECISION,
    "categoryCacheReadTokens" DOUBLE PRECISION,
    "categoryCacheWriteTokens" DOUBLE PRECISION,
    "categoryTotalTokens" DOUBLE PRECISION,
    "longCacheWriteTokens" DOUBLE PRECISION,
    "reportedPicoUsd" BIGINT,
    "estimatedPicoUsd" BIGINT,
    "invoicePicoUsd" BIGINT,
    "costBreakdown" JSONB,
    "reportedTotalId" TEXT,
    "reportedTotalContributionIds" JSONB,
    "contextUsedTokens" DOUBLE PRECISION,
    "contextWindowTokens" DOUBLE PRECISION,
    "events" INTEGER NOT NULL,
    "contributions" INTEGER NOT NULL,
    "modelChanges" INTEGER NOT NULL DEFAULT 0,
    "coverageReasons" JSONB,
    "status" VARCHAR(16),
    "records" INTEGER,
    "asOfMs" BIGINT,
    "historyComplete" BOOLEAN,
    "retentionBoundary" BOOLEAN NOT NULL DEFAULT false,
    "affectedSinceMs" BIGINT,
    "evidenceAt" TIMESTAMP(3),
    "evidenceCreatedAt" TIMESTAMP(3),
    "evidenceOrderId" TEXT,
    PRIMARY KEY ("id"),
    CONSTRAINT "UsageCounted_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "UsageCountedConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "UsageCounted_accountId_sourceId_fkey" FOREIGN KEY ("accountId", "sourceId") REFERENCES "UsageCountedSource"("accountId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "UsageCounted_accountId_observedAt_idx" ON "UsageCounted"("accountId", "observedAt");
CREATE INDEX "UsageCounted_conversationId_idx" ON "UsageCounted"("conversationId");
CREATE INDEX "UsageCounted_accountId_sessionId_idx" ON "UsageCounted"("accountId", "sessionId");
CREATE INDEX "UsageCounted_source_time_idx" ON "UsageCounted"("accountId", "sourceId", "observedAt");
CREATE INDEX "UsageCounted_reported_idx" ON "UsageCounted"("accountId", "observedAt") WHERE "reportedTotalId" IS NOT NULL OR "reportedTotalContributionIds" IS NOT NULL;
CREATE INDEX "UsageCounted_work_idx" ON "UsageCounted"("accountId", "observedAt") WHERE "sessionId" IS NOT NULL AND "contributionId" IS NOT NULL;
CREATE INDEX "UsageCounted_context_idx" ON "UsageCounted"("accountId", "lastAt" DESC, "contextCreatedAt" DESC, "contextOrderId" DESC) WHERE "contributionId" IS NOT NULL AND "contextCreatedAt" IS NOT NULL AND "contextOrderId" IS NOT NULL AND ("contextUsedTokens" IS NOT NULL OR "contextWindowTokens" IS NOT NULL);

CREATE INDEX "UsageCountedConversation_waiting_idx" ON "UsageCountedConversation" ("firstCount", "id") WHERE "written" > "counted";
CREATE INDEX "UsageEvent_first_count_idx" ON "UsageEvent" ("observedAt", "id");
CREATE INDEX "UsageReport_first_count_idx" ON "UsageReport" ("updatedAt", "id");
