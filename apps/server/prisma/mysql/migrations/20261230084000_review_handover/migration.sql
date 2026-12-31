ALTER TABLE `ReviewMetadata` ADD COLUMN `handoverRecipientAccountId` VARCHAR(191) NULL,
ADD COLUMN `handover` JSON NULL,
ADD COLUMN `owningTask` JSON NULL;
CREATE INDEX `ReviewMetadata_handoverRecipientAccountId_idx` ON `ReviewMetadata` (`handoverRecipientAccountId`);
