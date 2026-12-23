ALTER TABLE `PublicSessionShare` ADD COLUMN `viewerOriginArtifactId` VARCHAR(191) NULL;
ALTER TABLE `PublicSessionShare` ADD COLUMN `workflowSourceArtifactId` VARCHAR(191) NULL;
CREATE INDEX `PublicSessionShare_workflowSourceArtifactId_idx` ON `PublicSessionShare`(`workflowSourceArtifactId`);
