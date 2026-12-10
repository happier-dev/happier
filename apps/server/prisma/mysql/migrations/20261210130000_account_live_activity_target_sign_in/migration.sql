ALTER TABLE `AccountLiveActivityTarget` ADD COLUMN `signInId` VARCHAR(191) NULL;
CREATE INDEX `AccountLiveActivityTarget_accountId_signInId_idx` ON `AccountLiveActivityTarget`(`accountId`, `signInId`);
