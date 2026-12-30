ALTER TABLE `ProjectSource`
    ADD COLUMN `repositorySetByAccountId` VARCHAR(191) NULL,
    ADD CONSTRAINT `ProjectSource_repositorySetByAccountId_fkey`
        FOREIGN KEY (`repositorySetByAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
