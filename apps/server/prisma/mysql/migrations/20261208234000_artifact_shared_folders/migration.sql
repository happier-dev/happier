-- AlterTable
ALTER TABLE `Artifact` ADD COLUMN `sharedFolderId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `ArtifactSharedFolder` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `parentId` VARCHAR(191) NULL,
    `projectKey` TEXT NULL,
    `name` TEXT NOT NULL,

    INDEX `ArtifactSharedFolder_parentId_idx`(`parentId`),
    INDEX `ArtifactSharedFolder_accountId_idx`(`accountId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ArtifactSharedFolderGrant` (
    `id` VARCHAR(191) NOT NULL,
    `folderId` VARCHAR(191) NOT NULL,
    `principalKind` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NULL,
    `teamId` VARCHAR(191) NULL,
    `teamGroupId` VARCHAR(191) NULL,
    `accessLevel` ENUM('view', 'comment', 'edit', 'admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ArtifactSharedFolderGrant_accountId_folderId_idx`(`accountId`, `folderId`),
    INDEX `ArtifactSharedFolderGrant_teamId_folderId_idx`(`teamId`, `folderId`),
    INDEX `ArtifactSharedFolderGrant_teamGroupId_folderId_idx`(`teamGroupId`, `folderId`),
    INDEX `ArtifactSharedFolderGrant_createdByAccountId_idx`(`createdByAccountId`),
    UNIQUE INDEX `ArtifactSharedFolderGrant_folderId_accountId_key`(`folderId`, `accountId`),
    UNIQUE INDEX `ArtifactSharedFolderGrant_folderId_teamId_key`(`folderId`, `teamId`),
    UNIQUE INDEX `ArtifactSharedFolderGrant_folderId_teamGroupId_key`(`folderId`, `teamGroupId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Artifact_sharedFolderId_idx` ON `Artifact`(`sharedFolderId`);

-- AddForeignKey
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_sharedFolderId_fkey` FOREIGN KEY (`sharedFolderId`) REFERENCES `ArtifactSharedFolder`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactSharedFolder` ADD CONSTRAINT `ArtifactSharedFolder_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactSharedFolder` ADD CONSTRAINT `ArtifactSharedFolder_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `ArtifactSharedFolder`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_folderId_fkey` FOREIGN KEY (`folderId`) REFERENCES `ArtifactSharedFolder`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- MySQL CHECK cannot reference cascading FK columns (error 3823).
CREATE TRIGGER `ArtifactSharedFolderGrant_principal_insert`
BEFORE INSERT ON `ArtifactSharedFolderGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ArtifactSharedFolderGrant selected principal arm is invalid';
    END IF;
END;

CREATE TRIGGER `ArtifactSharedFolderGrant_principal_update`
BEFORE UPDATE ON `ArtifactSharedFolderGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ArtifactSharedFolderGrant selected principal arm is invalid';
    END IF;
END;
