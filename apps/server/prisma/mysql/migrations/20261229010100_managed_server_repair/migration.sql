ALTER TABLE `Machine` ADD COLUMN `repairServiceOccurrence` VARCHAR(191) NULL;
ALTER TABLE `Machine` ADD COLUMN `repairRebootOccurrence` VARCHAR(191) NULL;

CREATE TABLE `MachineRepairCredential` (
    `machineId` VARCHAR(191) NOT NULL,
    `homeId` VARCHAR(191) NOT NULL,
    `installationId` VARCHAR(191) NOT NULL,
    `setupId` VARCHAR(191) NOT NULL,
    `address` TEXT NOT NULL,
    `port` INTEGER NOT NULL,
    `repairPublicKey` VARCHAR(191) NOT NULL,
    `hostKey` TEXT NULL,
    `trustFailure` VARCHAR(191) NULL,
    `sealedKey` TEXT NOT NULL,
    PRIMARY KEY (`machineId`),
    CONSTRAINT `MachineRepairCredential_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
