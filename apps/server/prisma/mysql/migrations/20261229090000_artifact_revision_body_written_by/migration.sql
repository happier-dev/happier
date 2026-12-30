-- The Home records the writer of the retained body. Existing rows have no writer.
ALTER TABLE `ArtifactRevision` ADD COLUMN `bodyWrittenBy` VARCHAR(191) NULL;
-- Account deletion clears the writer from other people's content.
CREATE INDEX `ArtifactRevision_bodyWrittenBy_idx` ON `ArtifactRevision`(`bodyWrittenBy`);
CREATE INDEX `Artifact_bodyWrittenBy_idx` ON `Artifact`(`bodyWrittenBy`);
