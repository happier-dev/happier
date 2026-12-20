CREATE TABLE `CommunityIndexListingMedia` (
    `listingId` VARCHAR(191) NOT NULL,
    `key` VARCHAR(191) NOT NULL,
    `mediaType` VARCHAR(191) NOT NULL,
    `contentBytes` LONGBLOB NOT NULL,
    `byteSize` BIGINT NOT NULL,
    PRIMARY KEY (`listingId`, `key`),
    CONSTRAINT `CommunityIndexListingMedia_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
