CREATE TABLE `ContributorRecord` (
    `number` INTEGER NOT NULL AUTO_INCREMENT,
    `accountId` VARCHAR(191) NOT NULL,
    `githubLogin` VARCHAR(191),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE UNIQUE INDEX `ContributorRecord_accountId_key` ON `ContributorRecord`(`accountId`);

ALTER TABLE `ContributorRecord` ADD CONSTRAINT `ContributorRecord_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve attached legacy grants in their original grant order. Historical Supporter numbers remain reserved.
INSERT INTO `ContributorRecord` (`accountId`, `githubLogin`, `createdAt`, `updatedAt`)
SELECT `accountId`, `githubLogin`, COALESCE(`grantedAt`, `createdAt`), `updatedAt`
FROM `SupporterRecord`
WHERE `accountId` IS NOT NULL AND (`contributor` = true OR `kind` = 'contributor')
ORDER BY COALESCE(`grantedAt`, `createdAt`), `id`;
