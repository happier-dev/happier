CREATE TABLE `ArtifactDesignBuild` (
    `artifactId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NOT NULL,
    `number` INTEGER NOT NULL,
    `requestId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NOT NULL,
    `manifest` LONGBLOB NOT NULL,
    `blobIds` JSON NOT NULL,
    `storedSizeBytes` BIGINT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deletedAt` DATETIME(3),
    PRIMARY KEY (`artifactId`, `number`),
    UNIQUE KEY `ArtifactDesignBuild_artifactId_requestId_key` (`artifactId`, `requestId`),
    CONSTRAINT `ArtifactDesignBuild_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
