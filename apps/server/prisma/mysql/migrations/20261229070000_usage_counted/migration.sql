CREATE TABLE `UsageCountProgress` (
    `id` INTEGER NOT NULL,
    `version` INTEGER NOT NULL,
    `phase` INTEGER NOT NULL,
    `cursorAt` DATETIME(3) NULL,
    `cursorId` VARCHAR(191) NULL,
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


CREATE TABLE `UsageCountedConversation` (
    `id` VARCHAR(64) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `subject` TEXT NOT NULL,
    `generation` VARCHAR(36) NOT NULL,
    `written` INTEGER NOT NULL,
    `counted` INTEGER NOT NULL,
    `firstCount` BOOLEAN NOT NULL,
    PRIMARY KEY (`id`),
    CONSTRAINT `UsageCountedConversation_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE INDEX `UsageCountedConversation_accountId_firstCount_idx` ON `UsageCountedConversation`(`accountId`, `firstCount`);

CREATE TABLE `UsageCountedSource` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `accountId` VARCHAR(191) NOT NULL,
    `identity` VARCHAR(64) NOT NULL,
    `agentId` TEXT NULL,
    `modelId` TEXT NULL,
    `backendMode` TEXT NULL,
    `projectKey` TEXT NULL,
    `workspaceId` TEXT NULL,
    `machineId` TEXT NULL,
    `source` TEXT NULL,
    `path` VARCHAR(16) NOT NULL,
    `execution` VARCHAR(16) NULL,
    `billingContext` VARCHAR(64) NULL,
    `costSource` VARCHAR(64) NULL,
    `currency` TEXT NULL,
    `providerId` TEXT NULL,
    `providerConnectionId` TEXT NULL,
    `providerAttribution` VARCHAR(16) NULL,
    `providerSource` VARCHAR(16) NULL,
    `connectedAccount` JSON NULL,
    `publicEligible` BOOLEAN NOT NULL,
    `nativeSourceKey` VARCHAR(64) NULL,
    `amountMask` INTEGER NOT NULL,
    PRIMARY KEY (`id`),
    CONSTRAINT `UsageCountedSource_accountId_identity_key` UNIQUE (`accountId`, `identity`),
    CONSTRAINT `UsageCountedSource_accountId_id_key` UNIQUE (`accountId`, `id`),
    CONSTRAINT `UsageCountedSource_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `UsageCounted` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `conversationId` VARCHAR(64) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `sourceId` INTEGER NOT NULL,
    `contributionId` TEXT NULL,
    `observedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL,
    `lastAt` DATETIME(3) NOT NULL,
    `contextCreatedAt` DATETIME(3) NULL,
    `contextOrderId` TEXT NULL,
    `sessionId` VARCHAR(191) NULL,
    `turnId` TEXT NULL,
    `inputTokens` DOUBLE NULL,
    `outputTokens` DOUBLE NULL,
    `reasoningTokens` DOUBLE NULL,
    `cacheReadTokens` DOUBLE NULL,
    `cacheWriteTokens` DOUBLE NULL,
    `totalTokens` DOUBLE NULL,
    `measuredTokens` DOUBLE NULL,
    `categoryInputTokens` DOUBLE NULL,
    `categoryOutputTokens` DOUBLE NULL,
    `categoryReasoningTokens` DOUBLE NULL,
    `categoryCacheReadTokens` DOUBLE NULL,
    `categoryCacheWriteTokens` DOUBLE NULL,
    `categoryTotalTokens` DOUBLE NULL,
    `longCacheWriteTokens` DOUBLE NULL,
    `reportedPicoUsd` BIGINT NULL,
    `estimatedPicoUsd` BIGINT NULL,
    `invoicePicoUsd` BIGINT NULL,
    `costBreakdown` JSON NULL,
    `reportedTotalId` TEXT NULL,
    `reportedTotalContributionIds` JSON NULL,
    `contextUsedTokens` DOUBLE NULL,
    `contextWindowTokens` DOUBLE NULL,
    `events` INTEGER NOT NULL,
    `contributions` INTEGER NOT NULL,
    `modelChanges` INTEGER NOT NULL DEFAULT 0,
    `coverageReasons` JSON NULL,
    `status` VARCHAR(16) NULL,
    `records` INTEGER NULL,
    `asOfMs` BIGINT NULL,
    `historyComplete` BOOLEAN NULL,
    `retentionBoundary` BOOLEAN NOT NULL DEFAULT false,
    `affectedSinceMs` BIGINT NULL,
    `evidenceAt` DATETIME(3) NULL,
    `evidenceCreatedAt` DATETIME(3) NULL,
    `evidenceOrderId` VARCHAR(191) NULL,
    PRIMARY KEY (`id`),
    CONSTRAINT `UsageCounted_conversationId_fkey` FOREIGN KEY (`conversationId`) REFERENCES `UsageCountedConversation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `UsageCounted_accountId_sourceId_fkey` FOREIGN KEY (`accountId`, `sourceId`) REFERENCES `UsageCountedSource`(`accountId`, `id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE INDEX `UsageCounted_accountId_observedAt_idx` ON `UsageCounted`(`accountId`, `observedAt`);
CREATE INDEX `UsageCounted_conversationId_idx` ON `UsageCounted`(`conversationId`);
CREATE INDEX `UsageCounted_accountId_sessionId_idx` ON `UsageCounted`(`accountId`, `sessionId`);
CREATE INDEX `UsageCounted_source_time_idx` ON `UsageCounted`(`accountId`, `sourceId`, `observedAt`);
CREATE INDEX `UsageCounted_reported_idx` ON `UsageCounted`(`accountId`, ((`reportedTotalId` IS NOT NULL OR `reportedTotalContributionIds` IS NOT NULL)), `observedAt`);
CREATE INDEX `UsageCounted_work_idx` ON `UsageCounted`(`accountId`, ((`sessionId` IS NOT NULL AND `contributionId` IS NOT NULL)), `observedAt`);
CREATE INDEX `UsageCounted_context_idx` ON `UsageCounted`(`accountId`, ((`contributionId` IS NOT NULL AND `contextCreatedAt` IS NOT NULL AND `contextOrderId` IS NOT NULL AND (`contextUsedTokens` IS NOT NULL OR `contextWindowTokens` IS NOT NULL))), `lastAt` DESC, `contextCreatedAt` DESC);

CREATE INDEX `UsageCountedConversation_waiting_idx` ON `UsageCountedConversation` (((`written` > `counted`)), `firstCount`, `id`);
-- Virtual columns expose the indexed JSON identity without rewriting retained events.
ALTER TABLE `UsageEvent`
    ADD COLUMN `countedNativeKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
        GENERATED ALWAYS AS (LEFT(JSON_UNQUOTE(JSON_EXTRACT(CASE WHEN JSON_TYPE(`metadata`) = 'STRING' THEN CASE WHEN JSON_VALID(JSON_UNQUOTE(`metadata`)) THEN JSON_UNQUOTE(`metadata`) END ELSE `metadata` END, '$.accountingSubject.nativeSessionKey')), 191)) VIRTUAL,
    ADD COLUMN `countedNativeRoot` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
        GENERATED ALWAYS AS (LEFT(JSON_UNQUOTE(JSON_EXTRACT(CASE WHEN JSON_TYPE(`metadata`) = 'STRING' THEN CASE WHEN JSON_VALID(JSON_UNQUOTE(`metadata`)) THEN JSON_UNQUOTE(`metadata`) END ELSE `metadata` END, '$.accountingSubject.sourceRootKey')), 191)) VIRTUAL,
    ADD COLUMN `countedProducerKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
        GENERATED ALWAYS AS (LEFT(JSON_UNQUOTE(JSON_EXTRACT(CASE WHEN JSON_TYPE(`metadata`) = 'STRING' THEN CASE WHEN JSON_VALID(JSON_UNQUOTE(`metadata`)) THEN JSON_UNQUOTE(`metadata`) END ELSE `metadata` END, '$.usageAccounting.nativeSessionKey')), 191)) VIRTUAL,
    ADD COLUMN `countedProducerId` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
        GENERATED ALWAYS AS (LEFT(JSON_UNQUOTE(JSON_EXTRACT(CASE WHEN JSON_TYPE(`metadata`) = 'STRING' THEN CASE WHEN JSON_VALID(JSON_UNQUOTE(`metadata`)) THEN JSON_UNQUOTE(`metadata`) END ELSE `metadata` END, '$.usageAccounting.nativeSessionId')), 191)) VIRTUAL;
CREATE INDEX `UsageEvent_account_native_subject_idx` ON `UsageEvent` (`accountId`, `countedNativeKey`, `countedNativeRoot`);
CREATE INDEX `UsageEvent_account_producer_key_idx` ON `UsageEvent` (`accountId`, `countedProducerKey`);
CREATE INDEX `UsageEvent_account_producer_id_idx` ON `UsageEvent` (`accountId`, `countedProducerId`);
CREATE INDEX `UsageReport_first_count_idx` ON `UsageReport` (`updatedAt`, `id`);
