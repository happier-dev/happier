CREATE TABLE `SessionUsageLimitWait` (
    `sessionId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `armed` BOOLEAN NOT NULL,
    `intentRevision` INTEGER NOT NULL,
    `dueAtMs` BIGINT NULL,
    PRIMARY KEY (`sessionId`),
    INDEX `SessionUsageLimitWait_account_armed_idx`(`accountId`, `armed`, `sessionId`),
    CONSTRAINT `SessionUsageLimitWait_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
