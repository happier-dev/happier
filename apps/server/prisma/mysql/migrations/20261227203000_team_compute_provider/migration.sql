CREATE TABLE `TeamComputeProvider` (
    `id` VARCHAR(191) NOT NULL PRIMARY KEY,
    `teamId` VARCHAR(191) NOT NULL,
    `position` INTEGER NOT NULL,
    `entry` JSON NOT NULL,
    `encryptedSecrets` LONGBLOB NOT NULL,
    `revision` INTEGER NOT NULL,
    CONSTRAINT `TeamComputeProvider_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE INDEX `TeamComputeProvider_teamId_position_idx` ON `TeamComputeProvider`(`teamId`, `position`);
