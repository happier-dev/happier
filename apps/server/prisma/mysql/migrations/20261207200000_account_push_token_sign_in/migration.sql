ALTER TABLE `AccountPushToken` ADD COLUMN `signInId` VARCHAR(191) NULL;
CREATE INDEX `AccountPushToken_accountId_signInId_idx` ON `AccountPushToken`(`accountId`, `signInId`);
