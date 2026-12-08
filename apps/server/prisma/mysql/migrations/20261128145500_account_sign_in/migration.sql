ALTER TABLE `Machine` RENAME COLUMN `terminalAuthRequestId` TO `signInId`, RENAME INDEX `Machine_terminalAuthRequestId_key` TO `Machine_signInId_key`;

CREATE TABLE `AccountSignIn` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `method` VARCHAR(191) NULL,
    `label` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastSeenAt` DATETIME(3) NULL,
    PRIMARY KEY (`id`),
    INDEX `AccountSignIn_accountId_createdAt_idx` (`accountId`, `createdAt`),
    CONSTRAINT `AccountSignIn_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
