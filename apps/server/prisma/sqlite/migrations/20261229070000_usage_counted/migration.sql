CREATE TABLE "UsageCountProgress" (
    "id" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "phase" INTEGER NOT NULL,
    "cursorAt" DATETIME,
    "cursorId" TEXT,
    PRIMARY KEY ("id")
);


CREATE TABLE "UsageCountedConversation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "generation" TEXT NOT NULL,
    "written" INTEGER NOT NULL,
    "counted" INTEGER NOT NULL,
    "firstCount" BOOLEAN NOT NULL,
    PRIMARY KEY ("id"),
    CONSTRAINT "UsageCountedConversation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "UsageCountedConversation_accountId_firstCount_idx" ON "UsageCountedConversation"("accountId", "firstCount");

CREATE TABLE "UsageCountedSource" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "accountId" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    "agentId" TEXT,
    "modelId" TEXT,
    "backendMode" TEXT,
    "projectKey" TEXT,
    "workspaceId" TEXT,
    "machineId" TEXT,
    "source" TEXT,
    "path" TEXT NOT NULL,
    "execution" TEXT,
    "billingContext" TEXT,
    "costSource" TEXT,
    "currency" TEXT,
    "providerId" TEXT,
    "providerConnectionId" TEXT,
    "providerAttribution" TEXT,
    "providerSource" TEXT,
    "connectedAccount" JSONB,
    "publicEligible" BOOLEAN NOT NULL,
    "nativeSourceKey" TEXT,
    "amountMask" INTEGER NOT NULL,
    CONSTRAINT "UsageCountedSource_accountId_identity_key" UNIQUE ("accountId", "identity"),
    CONSTRAINT "UsageCountedSource_accountId_id_key" UNIQUE ("accountId", "id"),
    CONSTRAINT "UsageCountedSource_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "UsageCounted" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "conversationId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sourceId" INTEGER NOT NULL,
    "contributionId" TEXT,
    "observedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL,
    "lastAt" DATETIME NOT NULL,
    "contextCreatedAt" DATETIME,
    "contextOrderId" TEXT,
    "sessionId" TEXT,
    "turnId" TEXT,
    "inputTokens" REAL,
    "outputTokens" REAL,
    "reasoningTokens" REAL,
    "cacheReadTokens" REAL,
    "cacheWriteTokens" REAL,
    "totalTokens" REAL,
    "measuredTokens" REAL,
    "categoryInputTokens" REAL,
    "categoryOutputTokens" REAL,
    "categoryReasoningTokens" REAL,
    "categoryCacheReadTokens" REAL,
    "categoryCacheWriteTokens" REAL,
    "categoryTotalTokens" REAL,
    "longCacheWriteTokens" REAL,
    "reportedPicoUsd" BIGINT,
    "estimatedPicoUsd" BIGINT,
    "invoicePicoUsd" BIGINT,
    "costBreakdown" JSONB,
    "reportedTotalId" TEXT,
    "reportedTotalContributionIds" JSONB,
    "contextUsedTokens" REAL,
    "contextWindowTokens" REAL,
    "events" INTEGER NOT NULL,
    "contributions" INTEGER NOT NULL,
    "modelChanges" INTEGER NOT NULL DEFAULT 0,
    "coverageReasons" JSONB,
    "status" TEXT,
    "records" INTEGER,
    "asOfMs" BIGINT,
    "historyComplete" BOOLEAN,
    "retentionBoundary" BOOLEAN NOT NULL DEFAULT false,
    "affectedSinceMs" BIGINT,
    "evidenceAt" DATETIME,
    "evidenceCreatedAt" DATETIME,
    "evidenceOrderId" TEXT,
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
-- A single invalid JSON value must not stop the whole step. The reader repeats this expression to use the indexes.
CREATE INDEX "UsageEvent_account_native_subject_idx" ON "UsageEvent" ("accountId", json_extract("metadata", '$.accountingSubject.nativeSessionKey'), json_extract("metadata", '$.accountingSubject.sourceRootKey')) WHERE CASE WHEN json_valid("metadata") THEN json_type("metadata") END = 'object';
CREATE INDEX "UsageEvent_account_producer_key_idx" ON "UsageEvent" ("accountId", json_extract("metadata", '$.usageAccounting.nativeSessionKey')) WHERE CASE WHEN json_valid("metadata") THEN json_type("metadata") END = 'object';
CREATE INDEX "UsageEvent_account_producer_id_idx" ON "UsageEvent" ("accountId", json_extract("metadata", '$.usageAccounting.nativeSessionId')) WHERE CASE WHEN json_valid("metadata") THEN json_type("metadata") END = 'object';
CREATE INDEX "UsageEvent_account_string_metadata_idx" ON "UsageEvent" ("accountId", "observedAt") WHERE CASE WHEN json_valid("metadata") THEN json_type("metadata") END = 'text';
CREATE INDEX "UsageEvent_first_count_idx" ON "UsageEvent" ("observedAt", "id");
CREATE INDEX "UsageReport_first_count_idx" ON "UsageReport" ("updatedAt", "id");
