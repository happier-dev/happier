ALTER TABLE `ContributorRecord` MODIFY `accountId` VARCHAR(191),
    ADD COLUMN `code` VARCHAR(191),
    ADD UNIQUE INDEX `ContributorRecord_code_key`(`code`);
