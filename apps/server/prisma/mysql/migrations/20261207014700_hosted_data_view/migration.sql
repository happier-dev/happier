-- AlterTable
ALTER TABLE `Automation` ADD COLUMN `cloudDataViewId` VARCHAR(191) NULL,
    ADD COLUMN `cloudDataViewRevision` INTEGER NULL;

-- AlterTable
ALTER TABLE `AutomationRun` ADD COLUMN `cloudDataViewId` VARCHAR(191) NULL,
    ADD COLUMN `cloudDataViewRevision` INTEGER NULL,
    ADD COLUMN `dataViewResultCiphertext` LONGBLOB NULL,
    ADD COLUMN `dataViewResultRowCount` INTEGER NULL;

-- CreateTable
CREATE TABLE `DataView` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `viewArtifactId` VARCHAR(191) NOT NULL,
    `visibleTeamId` VARCHAR(191) NULL,
    `sourceKind` VARCHAR(191) NOT NULL,
    `sourceRef` JSON NOT NULL,
    `sourceContentDigest` VARCHAR(191) NULL,
    `revision` INTEGER NOT NULL,
    `hostedSourceCiphertext` LONGBLOB NOT NULL,
    `rowLimit` INTEGER NOT NULL,
    `outputBytesLimit` INTEGER NOT NULL,
    `engine` VARCHAR(191) NULL,
    `credentialResourceId` VARCHAR(191) NULL,
    `credentialRevision` INTEGER NULL,
    `consentedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `invalidatedAt` DATETIME(3) NULL,
    `invalidatedForViewRevision` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `DataView_accountId_invalidatedAt_idx`(`accountId`, `invalidatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `DataView` ADD CONSTRAINT `DataView_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
