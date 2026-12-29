ALTER TABLE `TeamCredentialResource` MODIFY COLUMN `teamId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NULL;

CREATE TABLE `TeamCredentialAccountGrant` (
    `resourceId` VARCHAR(256) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `deliveryMode` VARCHAR(191) NOT NULL,
    PRIMARY KEY (`resourceId`, `accountId`),
    INDEX `TeamCredentialAccountGrant_accountId_resourceId_idx` (`accountId`, `resourceId`),
    CONSTRAINT `TeamCredentialAccountGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `TeamCredentialAccountGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
