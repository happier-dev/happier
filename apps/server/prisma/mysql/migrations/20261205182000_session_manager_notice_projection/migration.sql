CREATE TABLE `SessionManagerNotice` (
    `sessionId` VARCHAR(191) NOT NULL PRIMARY KEY,
    `accountId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `acknowledged` BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT `SessionManagerNotice_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE INDEX `SessionManagerNotice_account_pending_idx` ON `SessionManagerNotice`(`accountId`, `acknowledged`, `sessionId`);
