-- ProjectSource ownership, not creator attribution, decides its lifetime.
UPDATE `ProjectSource`
SET `owner` = JSON_OBJECT('kind', 'account', 'accountId', `createdByAccountId`)
WHERE `owner` IS NULL OR JSON_TYPE(`owner`) = 'NULL';

ALTER TABLE `ProjectSource` MODIFY `owner` JSON NOT NULL;
ALTER TABLE `ProjectSource` DROP FOREIGN KEY `ProjectSource_createdByAccountId_fkey`;
ALTER TABLE `ProjectSource` MODIFY `createdByAccountId` VARCHAR(191) NULL;
ALTER TABLE `ProjectSource` ADD CONSTRAINT `ProjectSource_createdByAccountId_fkey`
    FOREIGN KEY (`createdByAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
