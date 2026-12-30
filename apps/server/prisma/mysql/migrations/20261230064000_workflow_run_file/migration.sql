CREATE TABLE `WorkflowRunFile` (
    `id` VARCHAR(191) COLLATE utf8mb4_unicode_ci NOT NULL,
    `runId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NOT NULL,
    `storageKey` VARCHAR(191) COLLATE utf8mb4_unicode_ci NOT NULL,
    `encryptionMode` VARCHAR(191) COLLATE utf8mb4_unicode_ci NOT NULL,
    `storedSizeBytes` BIGINT NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `WorkflowRunFile_storageKey_key` (`storageKey`),
    KEY `WorkflowRunFile_runId_idx` (`runId`),
    CONSTRAINT `WorkflowRunFile_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `WorkflowRunInvocation` ADD COLUMN `filmEnvelope` LONGTEXT;
