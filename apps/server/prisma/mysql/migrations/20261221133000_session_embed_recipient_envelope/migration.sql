CREATE TABLE `SessionEmbedDataKeyEnvelope` (
    `sessionId` VARCHAR(191) NOT NULL,
    `embedTokenId` VARCHAR(191) NOT NULL,
    `encryptedDataKey` LONGBLOB,
    INDEX `SessionEmbedDataKeyEnvelope_embedTokenId_idx`(`embedTokenId`),
    PRIMARY KEY (`sessionId`, `embedTokenId`),
    CONSTRAINT `SessionEmbedDataKeyEnvelope_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `SessionEmbedDataKeyEnvelope_embedTokenId_fkey` FOREIGN KEY (`embedTokenId`) REFERENCES `AccountApiToken`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
