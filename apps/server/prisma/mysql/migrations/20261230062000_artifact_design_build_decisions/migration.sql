-- AlterTable
ALTER TABLE `ArtifactDesignBuild` ADD COLUMN `decisionVersion` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `decisions` LONGBLOB NULL;
