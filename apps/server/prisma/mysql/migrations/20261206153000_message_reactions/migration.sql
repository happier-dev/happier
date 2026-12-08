-- Equality tokens are case-sensitive base64url strings.
CREATE TABLE `MessageReaction` (
    `targetKind` VARCHAR(191) NOT NULL,
    `targetId` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `equalityToken` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `encryptedPayload` JSON NOT NULL,
    `wakeLocalId` VARCHAR(191) NULL,
    PRIMARY KEY (`targetKind`, `targetId`, `actorId`, `equalityToken`),
    INDEX `MessageReaction_actor_target_idx`(`actorId`, `targetKind`, `targetId`),
    CONSTRAINT `MessageReaction_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
