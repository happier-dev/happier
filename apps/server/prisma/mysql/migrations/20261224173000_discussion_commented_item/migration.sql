-- The document or design a Discussion comments on. Its readers read the comment.
ALTER TABLE `Discussion` ADD COLUMN `anchorArtifactId` VARCHAR(191) NULL;
CREATE INDEX `Discussion_anchorArtifactId_archivedAt_lastMessageAt_idx` ON `Discussion`(`anchorArtifactId`, `archivedAt`, `lastMessageAt`);
