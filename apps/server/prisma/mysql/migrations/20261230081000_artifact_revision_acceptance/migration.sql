CREATE TABLE `ArtifactRevisionAcceptance` (
    `artifactId` VARCHAR(191) NOT NULL,
    `bodyVersion` INTEGER NOT NULL,
    `acceptedBy` VARCHAR(191) NULL,
    `actorKind` VARCHAR(191) NULL,
    `actorId` VARCHAR(191) NULL,
    `acceptedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `ArtifactRevisionAcceptance_acceptedBy_idx`(`acceptedBy`),
    PRIMARY KEY (`artifactId`, `bodyVersion`),
    CONSTRAINT `ArtifactRevisionAcceptance_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `ArtifactRevisionAcceptance_acceptedBy_fkey` FOREIGN KEY (`acceptedBy`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
