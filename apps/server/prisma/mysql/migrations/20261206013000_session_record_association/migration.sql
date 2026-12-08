ALTER TABLE `Session` ADD COLUMN `recordAssociationKey` VARCHAR(191);
CREATE INDEX `Session_account_record_association_idx` ON `Session`(`accountId`, `recordAssociationKey`, `createdAt`, `id`);
