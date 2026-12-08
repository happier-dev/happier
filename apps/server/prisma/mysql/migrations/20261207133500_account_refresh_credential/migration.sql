ALTER TABLE `AccountSignIn`
    ADD COLUMN `refreshCredentialDigest` TEXT NULL,
    ADD COLUMN `refreshCredentialGeneration` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `refreshCredentialHistory` JSON NULL,
    ADD COLUMN `refreshCredentialSwappedAt` DATETIME(3) NULL,
    ADD COLUMN `refreshCredentialGraceSealed` LONGBLOB NULL,
    ADD COLUMN `refreshCredentialContext` TEXT NULL;
