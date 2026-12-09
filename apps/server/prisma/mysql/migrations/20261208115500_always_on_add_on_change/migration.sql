CREATE TABLE `AlwaysOnAddOnChange` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `addOn` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `units` BIGINT NOT NULL,
    `phase` VARCHAR(191) NOT NULL,
    `effect` JSON NULL,
    UNIQUE INDEX `AlwaysOnAddOnChange_accountId_productId_key`(`accountId`, `productId`),
    INDEX `AlwaysOnAddOnChange_phase_accountId_idx`(`phase`, `accountId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `AlwaysOnAddOnChange` ADD CONSTRAINT `AlwaysOnAddOnChange_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
