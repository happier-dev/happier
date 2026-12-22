-- DropForeignKey
ALTER TABLE `ArtifactGrant` DROP FOREIGN KEY `ArtifactGrant_createdByAccountId_fkey`;

-- AlterTable
ALTER TABLE `Artifact` ADD COLUMN `ownerTeamId` VARCHAR(191) NULL,
    ADD COLUMN `teamEncryptionMode` VARCHAR(191) NULL,
    MODIFY `accountId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `ArtifactGrant` MODIFY `createdByAccountId` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `Artifact_ownerTeamId_kind_updatedAt_id_idx` ON `Artifact`(`ownerTeamId`, `kind`, `updatedAt`, `id`);

-- AddForeignKey
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_ownerTeamId_fkey` FOREIGN KEY (`ownerTeamId`) REFERENCES `Team`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ArtifactGrant` ADD CONSTRAINT `ArtifactGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- MySQL disallows CHECK constraints on columns with cascading foreign keys.
CREATE TRIGGER `Artifact_owner_principal_insert`
BEFORE INSERT ON `Artifact`
FOR EACH ROW
BEGIN
    IF NOT (
        (NEW.`accountId` IS NOT NULL AND NEW.`ownerTeamId` IS NULL AND NEW.`teamEncryptionMode` IS NULL)
        OR (NEW.`accountId` IS NULL AND NEW.`ownerTeamId` IS NOT NULL AND NEW.`teamEncryptionMode` IS NOT NULL AND NEW.`teamEncryptionMode` IN ('plain', 'e2ee'))
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Artifact selected owner arm or storage mode is invalid';
    END IF;
END;

CREATE TRIGGER `Artifact_owner_principal_update`
BEFORE UPDATE ON `Artifact`
FOR EACH ROW
BEGIN
    IF NOT (
        (NEW.`accountId` IS NOT NULL AND NEW.`ownerTeamId` IS NULL AND NEW.`teamEncryptionMode` IS NULL)
        OR (NEW.`accountId` IS NULL AND NEW.`ownerTeamId` IS NOT NULL AND NEW.`teamEncryptionMode` IS NOT NULL AND NEW.`teamEncryptionMode` IN ('plain', 'e2ee'))
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Artifact selected owner arm or storage mode is invalid';
    END IF;
END;
