CREATE TABLE `DeploymentVersion` (
    `id` VARCHAR(191) NOT NULL,
    `environmentId` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `serving` JSON,
    `contentArtifactId` VARCHAR(191),
    `contentHeaderVersion` INTEGER,
    `contentBodyVersion` INTEGER,
    `createdByAccountId` VARCHAR(191),
    `lastAskedOnDay` VARCHAR(191),
    `keptOnPurpose` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    CONSTRAINT `DeploymentVersion_pkey` PRIMARY KEY (`id`),
    CONSTRAINT `DeploymentVersion_environmentId_key_key` UNIQUE (`environmentId`, `key`),
    CONSTRAINT `DeploymentVersion_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DeploymentVersion_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT `DeploymentVersion_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DeploymentVersionAudienceGroup` (
    `environmentId` VARCHAR(191) NOT NULL,
    `id` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    PRIMARY KEY (`environmentId`, `id`),
    CONSTRAINT `DeploymentVersionAudienceGroup_environmentId_fkey` FOREIGN KEY (`environmentId`)
        REFERENCES `DeploymentEnvironment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DeploymentVersionHistory` (
    `id` VARCHAR(191) NOT NULL PRIMARY KEY,
    `versionId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actorAccountId` VARCHAR(191),
    `kind` VARCHAR(191) NOT NULL,
    `audience` JSON,
    CONSTRAINT `DeploymentVersionHistory_versionId_fkey` FOREIGN KEY (`versionId`)
        REFERENCES `DeploymentVersion`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DeploymentVersionHistory_actorAccountId_fkey` FOREIGN KEY (`actorAccountId`)
        REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE UNIQUE INDEX `DeploymentVersionHistory_versionId_revision_key` ON `DeploymentVersionHistory`(`versionId`, `revision`);
CREATE INDEX `DeploymentVersionHistory_actorAccountId_idx` ON `DeploymentVersionHistory`(`actorAccountId`);
