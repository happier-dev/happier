ALTER TABLE `AutomationRun` ADD COLUMN `resultRecipientSessionId` VARCHAR(191) NULL;
ALTER TABLE `AutomationRun` ADD COLUMN `resultRecipientEnvelope` LONGTEXT NULL;
CREATE INDEX `AutomationRun_resultRecipient_created_id_idx` ON `AutomationRun`(`resultRecipientSessionId`, `createdAt`, `id`);
