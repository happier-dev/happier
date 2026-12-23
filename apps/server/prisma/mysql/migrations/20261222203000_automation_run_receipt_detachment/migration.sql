-- AutomationRun.accountId stays the immutable encryption binding. linkedAccountId carries the Account cascade
-- so erasure can detach a Team-owned Workflow's finished receipt.
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_accountId_fkey`;
ALTER TABLE `AutomationRun` ADD COLUMN `linkedAccountId` VARCHAR(191) NULL,
    ADD COLUMN `detachedOwnerCurrentness` JSON NULL;

UPDATE `AutomationRun` SET `linkedAccountId` = `accountId`;

CREATE INDEX `AutomationRun_linkedAccountId_idx` ON `AutomationRun`(`linkedAccountId`);
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_linkedAccountId_fkey` FOREIGN KEY (`linkedAccountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
