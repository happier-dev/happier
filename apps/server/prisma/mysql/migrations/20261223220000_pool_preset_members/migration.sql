-- A Pool can start computers from saved setups, and remembers which computers it started.
ALTER TABLE `MachinePool` ADD COLUMN `routing` VARCHAR(191) NOT NULL DEFAULT 'least_busy';

-- AlterTable
ALTER TABLE `ManagedMachine` ADD COLUMN `machinePoolId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `MachinePoolPresetMember` (
    `poolId` VARCHAR(191) NOT NULL,
    `presetId` VARCHAR(191) NOT NULL,
    `priorityTier` INTEGER NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `sessionsPerMachine` INTEGER NOT NULL,
    `maximumMachines` INTEGER NOT NULL,

    INDEX `MachinePoolPresetMember_presetId_idx`(`presetId`),
    PRIMARY KEY (`poolId`, `presetId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `ManagedMachine_machinePoolId_presetId_idx` ON `ManagedMachine`(`machinePoolId`, `presetId`);

-- AddForeignKey
ALTER TABLE `ManagedMachine` ADD CONSTRAINT `ManagedMachine_machinePoolId_fkey` FOREIGN KEY (`machinePoolId`) REFERENCES `MachinePool`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MachinePoolPresetMember` ADD CONSTRAINT `MachinePoolPresetMember_poolId_fkey` FOREIGN KEY (`poolId`) REFERENCES `MachinePool`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MachinePoolPresetMember` ADD CONSTRAINT `MachinePoolPresetMember_presetId_fkey` FOREIGN KEY (`presetId`) REFERENCES `ManagedMachinePreset`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
