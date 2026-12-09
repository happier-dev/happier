CREATE TABLE `AppleReferralCodeAllocation` (
    `digest` VARCHAR(191) NOT NULL PRIMARY KEY,
    `accountId` VARCHAR(191) NULL,
    `productId` VARCHAR(191) NOT NULL,
    `offerId` VARCHAR(191) NOT NULL,
    `issuedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `AppleReferralCodeAllocation_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `AppleReferralCodeAllocation_accountId_key` ON `AppleReferralCodeAllocation`(`accountId`);
ALTER TABLE `CustomerReferralReward` ADD COLUMN `appleCodeDigest` VARCHAR(191) NULL;
ALTER TABLE `CustomerReferralReward` ADD CONSTRAINT `CustomerReferralReward_appleCodeDigest_fkey` FOREIGN KEY (`appleCodeDigest`) REFERENCES `AppleReferralCodeAllocation`(`digest`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CustomerReferralReward` ADD COLUMN `appleRedemptionTransactionId` VARCHAR(191) NULL;
CREATE UNIQUE INDEX `CustomerReferralReward_appleCodeDigest_key` ON `CustomerReferralReward`(`appleCodeDigest`);
CREATE UNIQUE INDEX `CustomerReferralReward_appleRedemptionTransactionId_key` ON `CustomerReferralReward`(`appleRedemptionTransactionId`);
ALTER TABLE `BillingRevenueEntry` ADD COLUMN `nativeReferralChain` VARCHAR(191) NULL;
ALTER TABLE `BillingRevenueEntry` ADD COLUMN `nativeReferralMilestone` VARCHAR(191) NULL;
CREATE INDEX `BillingRevenueEntry_native_referral_chain_idx` ON `BillingRevenueEntry`(`accountId`, `nativeReferralChain`);
