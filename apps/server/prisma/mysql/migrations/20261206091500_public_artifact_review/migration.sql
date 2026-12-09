ALTER TABLE `PublicSessionShare` ADD COLUMN `commentMode` VARCHAR(191) NOT NULL DEFAULT 'off';
ALTER TABLE `PublicSessionShare` ADD COLUMN `commentVisibility` VARCHAR(191) NOT NULL DEFAULT 'own_and_replies';
ALTER TABLE `PublicSessionShare` ADD COLUMN `reviewDiscussionId` VARCHAR(191);
CREATE UNIQUE INDEX `PublicSessionShare_reviewDiscussionId_key` ON `PublicSessionShare`(`reviewDiscussionId`);
ALTER TABLE `PublicSessionShare` ADD COLUMN `sealedDiscussionKey` LONGBLOB;
ALTER TABLE `DiscussionMessage` ADD COLUMN `publicReviewGuestHash` VARCHAR(191);
ALTER TABLE `DiscussionMessage` ADD COLUMN `publicReviewReplyGuestHash` VARCHAR(191);
ALTER TABLE `DiscussionMessage` ADD COLUMN `publicReviewEmail` JSON;
ALTER TABLE `DiscussionMessage` ADD COLUMN `publicReviewHidden` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_reviewDiscussionId_fkey` FOREIGN KEY (`reviewDiscussionId`) REFERENCES `Discussion`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
CREATE TABLE `PublicShareGuestGrant` (
    `publicShareId` VARCHAR(191) NOT NULL,
    `guestSecretHash` VARCHAR(191) NOT NULL,
    PRIMARY KEY (`publicShareId`, `guestSecretHash`),
    CONSTRAINT `PublicShareGuestGrant_publicShareId_fkey` FOREIGN KEY (`publicShareId`)
        REFERENCES `PublicSessionShare`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
