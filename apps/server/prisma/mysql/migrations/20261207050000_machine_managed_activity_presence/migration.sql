ALTER TABLE `Machine` ADD COLUMN `managedActivityKind` VARCHAR(191) NULL;
ALTER TABLE `Machine` ADD COLUMN `managedActivityIdleSince` DATETIME(3) NULL;
