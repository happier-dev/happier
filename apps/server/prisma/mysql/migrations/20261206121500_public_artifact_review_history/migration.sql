ALTER TABLE `Discussion` ADD COLUMN `publicReviewArtifactId` VARCHAR(191);
UPDATE `Discussion` SET `publicReviewArtifactId` = (SELECT `artifactId` FROM `PublicSessionShare` WHERE `reviewDiscussionId` = `Discussion`.`id`) WHERE `id` IN (SELECT `reviewDiscussionId` FROM `PublicSessionShare` WHERE `artifactId` IS NOT NULL);
CREATE INDEX `Discussion_publicReviewArtifact_idx` ON `Discussion`(`ownerAccountId`, `publicReviewArtifactId`, `id`);
