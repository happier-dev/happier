ALTER TABLE `AccessKey` ADD COLUMN `machineEnvelope` LONGBLOB NULL;
ALTER TABLE `Machine` ADD COLUMN `installationDataEncryptionKey` LONGBLOB NULL;
