ALTER TABLE `ReviewMetadata` ADD COLUMN `originRunId` VARCHAR(191) NULL;
CREATE INDEX `ReviewMetadata_originRunId_idx` ON `ReviewMetadata` (`originRunId`);
