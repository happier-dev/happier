ALTER TABLE `Account` ADD COLUMN `acceptedTermsVersion` VARCHAR(191) NULL, ADD COLUMN `acceptedTermsAt` DATETIME(3) NULL;

CREATE TABLE `AccountLegalAcceptance` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `termsVersion` VARCHAR(191) NOT NULL,
    `acceptedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `context` VARCHAR(191) NOT NULL,
    UNIQUE INDEX `AccountLegalAcceptance_accountId_termsVersion_context_key`(`accountId`, `termsVersion`, `context`),
    INDEX `AccountLegalAcceptance_accountId_acceptedAt_idx`(`accountId`, `acceptedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `AccountLegalAcceptance` ADD CONSTRAINT `AccountLegalAcceptance_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
