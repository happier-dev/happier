-- CreateTable
CREATE TABLE `CommunityIndexListing` (
    `id` VARCHAR(191) NOT NULL,
    `slug` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `publisherAccountId` VARCHAR(191) NULL,
    `publisherByline` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `summary` LONGTEXT NOT NULL,
    `markdownDescription` LONGTEXT NOT NULL,
    `galleryKeys` JSON NOT NULL,
    `tags` JSON NOT NULL,
    `cover` VARCHAR(191) NULL,
    `category` VARCHAR(191) NULL,
    `license` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'live',
    `restrictionReason` LONGTEXT NULL,
    `restrictedBy` VARCHAR(191) NULL,
    `restrictedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `CommunityIndexListing_slug_key`(`slug`),
    INDEX `community_listing_publisher_order`(`publisherAccountId`, `updatedAt`, `id`),
    INDEX `community_listing_discovery`(`status`, `slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommunityIndexVersion` (
    `id` VARCHAR(191) NOT NULL,
    `listingId` VARCHAR(191) NOT NULL,
    `version` VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    `changelog` LONGTEXT NULL,
    `payloadBytes` LONGBLOB NOT NULL,
    `assetPackMetadata` JSON NULL,
    `byteSize` BIGINT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `community_version_order`(`listingId`, `createdAt`, `id`),
    UNIQUE INDEX `community_version_exact`(`listingId`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommunityIndexReport` (
    `id` VARCHAR(191) NOT NULL,
    `listingId` VARCHAR(191) NOT NULL,
    `reporterAccountId` VARCHAR(191) NULL,
    `kind` VARCHAR(191) NOT NULL,
    `details` LONGTEXT NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'open',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `community_report_queue`(`status`, `createdAt`, `id`),
    INDEX `community_report_listing_status`(`listingId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommunityIndexUse` (
    `listingId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,

    INDEX `community_use_account`(`accountId`),
    PRIMARY KEY (`listingId`, `accountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommunityIndexLike` (
    `listingId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,

    INDEX `community_like_account`(`accountId`),
    PRIMARY KEY (`listingId`, `accountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommunityIndexFollow` (
    `creatorAccountId` VARCHAR(191) NOT NULL,
    `followerAccountId` VARCHAR(191) NOT NULL,

    INDEX `community_follow_follower_first`(`followerAccountId`, `creatorAccountId`),
    PRIMARY KEY (`creatorAccountId`, `followerAccountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `CommunityIndexListing` ADD CONSTRAINT `CommunityIndexListing_publisherAccountId_fkey` FOREIGN KEY (`publisherAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexVersion` ADD CONSTRAINT `CommunityIndexVersion_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexReport` ADD CONSTRAINT `CommunityIndexReport_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexReport` ADD CONSTRAINT `CommunityIndexReport_reporterAccountId_fkey` FOREIGN KEY (`reporterAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexUse` ADD CONSTRAINT `CommunityIndexUse_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexUse` ADD CONSTRAINT `CommunityIndexUse_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexLike` ADD CONSTRAINT `CommunityIndexLike_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexLike` ADD CONSTRAINT `CommunityIndexLike_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexFollow` ADD CONSTRAINT `CommunityIndexFollow_creatorAccountId_fkey` FOREIGN KEY (`creatorAccountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityIndexFollow` ADD CONSTRAINT `CommunityIndexFollow_followerAccountId_fkey` FOREIGN KEY (`followerAccountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
