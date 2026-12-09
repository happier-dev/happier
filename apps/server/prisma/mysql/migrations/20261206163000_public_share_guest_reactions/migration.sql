ALTER TABLE `PublicShareGuestGrant` ADD COLUMN `id` VARCHAR(191) NULL;
UPDATE `PublicShareGuestGrant` SET `id` = SHA2(CONCAT(`publicShareId`, ':', `guestSecretHash`), 256) WHERE `id` IS NULL;
ALTER TABLE `PublicShareGuestGrant` MODIFY COLUMN `id` VARCHAR(191) NOT NULL;
CREATE UNIQUE INDEX `PublicShareGuestGrant_publicShareId_guestSecretHash_key` ON `PublicShareGuestGrant`(`publicShareId`, `guestSecretHash`);
ALTER TABLE `PublicShareGuestGrant` DROP PRIMARY KEY, ADD PRIMARY KEY (`id`);

-- Equality tokens are case-sensitive base64url strings.
CREATE TABLE `PublicShareGuestReaction` (
    `targetId` VARCHAR(191) NOT NULL,
    `guestGrantId` VARCHAR(191) NOT NULL,
    `equalityToken` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `encryptedPayload` JSON NOT NULL,
    PRIMARY KEY (`targetId`, `guestGrantId`, `equalityToken`),
    INDEX `PublicShareGuestReaction_guest_target_idx`(`guestGrantId`, `targetId`),
    CONSTRAINT `PublicShareGuestReaction_guestGrantId_fkey` FOREIGN KEY (`guestGrantId`) REFERENCES `PublicShareGuestGrant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
