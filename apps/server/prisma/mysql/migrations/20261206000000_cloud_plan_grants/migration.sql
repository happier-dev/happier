-- CreateTable
CREATE TABLE `PlanGrant` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `planId` VARCHAR(191) NOT NULL,
    `source` VARCHAR(191) NOT NULL,
    `startsAt` DATETIME(3) NOT NULL,
    `endsAt` DATETIME(3) NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `PlanGrant_accountId_revokedAt_endsAt_idx`(`accountId`, `revokedAt`, `endsAt`),
    INDEX `PlanGrant_startsAt_endsAt_idx`(`startsAt`, `endsAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UsageGrantBatch` (
    `id` VARCHAR(191) NOT NULL,
    `meter` VARCHAR(191) NOT NULL,
    `amount` INTEGER NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `selection` JSON NULL,
    `cursor` VARCHAR(191) NULL,
    `issuedByAccountId` VARCHAR(191) NULL,
    `completedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `UsageGrantBatch_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UsageGrant` (
    `id` VARCHAR(191) NOT NULL,
    `ownerKind` VARCHAR(64) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NULL,
    `teamId` VARCHAR(191) NULL,
    `meter` VARCHAR(64) NOT NULL,
    `period` VARCHAR(64) NULL,
    `amount` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NULL,
    `status` VARCHAR(32) NOT NULL,
    `redeemedAt` DATETIME(3) NULL,
    `tokenHash` VARCHAR(191) NULL,
    `batchId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `UsageGrant_tokenHash_key`(`tokenHash`),
    INDEX `UsageGrant_ownerKind_ownerId_meter_period_status_idx`(`ownerKind`, `ownerId`, `meter`, `period`, `status`),
    INDEX `UsageGrant_accountId_meter_status_period_idx`(`accountId`, `meter`, `status`, `period`),
    INDEX `UsageGrant_teamId_meter_status_period_idx`(`teamId`, `meter`, `status`, `period`),
    UNIQUE INDEX `UsageGrant_batchId_accountId_meter_key`(`batchId`, `accountId`, `meter`),
    UNIQUE INDEX `UsageGrant_batchId_teamId_meter_key`(`batchId`, `teamId`, `meter`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `HostedUsageAttribution` (
    `ownerKind` VARCHAR(64) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(64) NOT NULL,
    `metric` VARCHAR(64) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `reserved` INTEGER NOT NULL DEFAULT 0,
    `settled` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HostedUsageAttribution_accountId_period_metric_idx`(`accountId`, `period`, `metric`),
    PRIMARY KEY (`ownerKind`, `ownerId`, `period`, `metric`, `accountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


-- Preserve existing manual awards before the column-only bypass is removed.
INSERT INTO `PlanGrant` (`id`, `accountId`, `planId`, `source`, `startsAt`, `endsAt`, `updatedAt`)
SELECT CONCAT('legacy:', `id`), `id`, `plan`, 'legacy', `createdAt`, `planEndsAt`, CURRENT_TIMESTAMP(3)
FROM `Account` WHERE `planSource` = 'manual' AND `plan` IS NOT NULL;

-- CreateIndex
CREATE INDEX `Account_plan_planEndsAt_idx` ON `Account`(`plan`, `planEndsAt`);

-- AddForeignKey
ALTER TABLE `PlanGrant` ADD CONSTRAINT `PlanGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UsageGrant` ADD CONSTRAINT `UsageGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UsageGrant` ADD CONSTRAINT `UsageGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UsageGrant` ADD CONSTRAINT `UsageGrant_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `UsageGrantBatch`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `HostedUsageAttribution` ADD CONSTRAINT `HostedUsageAttribution_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
