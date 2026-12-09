ALTER TABLE `Account` ADD COLUMN `customerReferralCode` VARCHAR(191) NULL;
CREATE UNIQUE INDEX `Account_customerReferralCode_key` ON `Account`(`customerReferralCode`);
ALTER TABLE `AccountReferralAttribution` ADD COLUMN `source` VARCHAR(191) NOT NULL DEFAULT 'legacy';

CREATE TABLE `PolarCustomerReferralDiscount` (
    `discountId` VARCHAR(191) NOT NULL PRIMARY KEY,
    `accountId` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `amountMinor` INTEGER NOT NULL,
    `scope` VARCHAR(191) NOT NULL,
    `settledOrderId` VARCHAR(191) NULL,
    CONSTRAINT `PolarCustomerReferralDiscount_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `AccountReferralAttribution`(`accountId`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `PolarCustomerReferralDiscount_checkout_key` ON `PolarCustomerReferralDiscount`(`accountId`, `productId`, `amountMinor`, `scope`);

CREATE TABLE `CustomerReferralReward` (
    `firstOrderId` VARCHAR(191) NOT NULL PRIMARY KEY,
    `referrerId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `friendAmountMinor` INTEGER NOT NULL DEFAULT 0,
    `renewalOrderId` VARCHAR(191),
    `polarDiscountId` VARCHAR(191),
    `playDeferralProductId` VARCHAR(191),
    `playDeferralEndsAt` DATETIME(3),
    `earnedAt` DATETIME(3),
    `deliveredAt` DATETIME(3),
    CONSTRAINT `CustomerReferralReward_referrerId_fkey` FOREIGN KEY (`referrerId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE INDEX `CustomerReferralReward_referrerId_earnedAt_idx` ON `CustomerReferralReward`(`referrerId`, `earnedAt`);
CREATE UNIQUE INDEX `CustomerReferralReward_polarDiscountId_key` ON `CustomerReferralReward`(`polarDiscountId`);
CREATE UNIQUE INDEX `PolarCustomerReferralDiscount_settledOrderId_key` ON `PolarCustomerReferralDiscount`(`settledOrderId`);
