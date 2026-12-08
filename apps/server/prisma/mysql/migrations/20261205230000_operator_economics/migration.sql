-- CreateTable
CREATE TABLE `BillingRevenueEntry` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NULL,
    `provider` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `externalId` VARCHAR(191) NOT NULL,
    `relatedEntryId` VARCHAR(191) NULL,
    `providerTransactionId` VARCHAR(191) NULL,
    `disputeId` VARCHAR(191) NULL,
    `grossCents` INTEGER NOT NULL,
    `feeCents` INTEGER NOT NULL DEFAULT 0,
    `feeEstimated` BOOLEAN NOT NULL DEFAULT true,
    `netCents` INTEGER NOT NULL,
    `currency` VARCHAR(191) NOT NULL,
    `featureKey` VARCHAR(191) NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `BillingRevenueEntry_accountId_occurredAt_idx`(`accountId`, `occurredAt`),
    INDEX `BillingRevenueEntry_occurredAt_currency_idx`(`occurredAt`, `currency`),
    INDEX `BillingRevenueEntry_relatedEntryId_idx`(`relatedEntryId`),
    INDEX `BillingRevenueEntry_provider_providerTransactionId_idx`(`provider`, `providerTransactionId`),
    INDEX `BillingRevenueEntry_provider_disputeId_idx`(`provider`, `disputeId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `OperatorCostRateVersion` (
    `version` INTEGER NOT NULL,
    `rates` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `OperatorFixedCostEntry` (
    `id` VARCHAR(191) NOT NULL,
    `monthKey` VARCHAR(191) NOT NULL,
    `category` VARCHAR(191) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `currency` VARCHAR(191) NOT NULL DEFAULT 'usd',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `OperatorFixedCostEntry_monthKey_currency_idx`(`monthKey`, `currency`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AccountDailyCostRollup` (
    `accountId` VARCHAR(191) NOT NULL,
    `dayKey` VARCHAR(191) NOT NULL,
    `voiceCents` INTEGER NOT NULL DEFAULT 0,
    `analyticsCents` INTEGER NOT NULL DEFAULT 0,
    `growthCents` INTEGER NOT NULL DEFAULT 0,
    `alwaysOnCents` INTEGER NOT NULL DEFAULT 0,
    `sandboxCents` INTEGER NOT NULL DEFAULT 0,
    `storageCents` INTEGER NOT NULL DEFAULT 0,
    `relayCents` INTEGER NOT NULL DEFAULT 0,
    `resetsEstimatedCents` INTEGER NOT NULL DEFAULT 0,
    `totalCents` INTEGER NOT NULL DEFAULT 0,
    `measuredMask` INTEGER NOT NULL DEFAULT 0,
    `vaultBytes` BIGINT NOT NULL DEFAULT 0,
    `artifactBytes` BIGINT NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AccountDailyCostRollup_dayKey_idx`(`dayKey`),
    PRIMARY KEY (`accountId`, `dayKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `VoiceConversation_createdAt_id_idx` ON `VoiceConversation`(`createdAt`, `id`);

-- AddForeignKey
ALTER TABLE `BillingRevenueEntry` ADD CONSTRAINT `BillingRevenueEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `BillingRevenueEntry` ADD CONSTRAINT `BillingRevenueEntry_relatedEntryId_fkey` FOREIGN KEY (`relatedEntryId`) REFERENCES `BillingRevenueEntry`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
