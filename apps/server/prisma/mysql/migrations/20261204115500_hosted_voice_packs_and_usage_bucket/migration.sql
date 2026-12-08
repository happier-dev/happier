-- AlterTable
ALTER TABLE `Account` ADD COLUMN `planVoiceBillingBlocked` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `Team` ADD COLUMN `planVoiceBillingBlocked` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `VoiceSessionLease`
    ADD COLUMN `lastHeartbeatAt` DATETIME(3) NULL,
    ADD COLUMN `purpose` VARCHAR(191) NOT NULL DEFAULT 'conversation',
    ADD COLUMN `packReservedSeconds` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `providerUsage` JSON NULL;

-- CreateTable
CREATE TABLE `VoicePackCreditEntry` (
    `key` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `polarOrderId` VARCHAR(191) NULL,
    `seconds` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `VoicePackCreditEntry_accountId_idx`(`accountId`),
    INDEX `VoicePackCreditEntry_accountId_polarOrderId_idx`(`accountId`, `polarOrderId`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `HostedUsageBucket` (
    `ownerKind` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(191) NOT NULL,
    `metric` VARCHAR(191) NOT NULL,
    `reserved` INTEGER NOT NULL DEFAULT 0,
    `settled` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HostedUsageBucket_period_metric_idx`(`period`, `metric`),
    PRIMARY KEY (`ownerKind`, `ownerId`, `period`, `metric`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `VoicePackCreditEntry` ADD CONSTRAINT `VoicePackCreditEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
