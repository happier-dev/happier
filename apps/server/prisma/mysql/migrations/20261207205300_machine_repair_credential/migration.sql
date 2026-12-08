CREATE TABLE `MachineRepairCredential` (
    `machineId` VARCHAR(191) NOT NULL,
    `installationId` VARCHAR(191) NULL,
    `encryptedPrivateKey` BLOB NOT NULL,
    `publicKey` VARCHAR(191) NOT NULL,
    `address` TEXT NULL,
    `port` INTEGER NULL,
    `hostKey` TEXT NULL,
    `activatedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`machineId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `MachineRepairCredential` ADD CONSTRAINT `MachineRepairCredential_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
