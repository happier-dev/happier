-- AlterTable
ALTER TABLE `Account` ADD COLUMN `signInEpoch` INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `TerminalSignInMachine` (
    `accountId` VARCHAR(191) NOT NULL,
    `terminalSignInId` VARCHAR(191) NOT NULL,
    `machineId` VARCHAR(191) NOT NULL,
    `endedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TerminalSignInMachine_accountId_machineId_idx`(`accountId`, `machineId`),
    PRIMARY KEY (`accountId`, `terminalSignInId`, `machineId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TerminalSignInMachine` ADD CONSTRAINT `TerminalSignInMachine_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
