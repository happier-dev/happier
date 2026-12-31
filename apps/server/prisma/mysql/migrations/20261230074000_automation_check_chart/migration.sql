ALTER TABLE `AutomationTrigger` ADD COLUMN `chartArtifactId` VARCHAR(191);
ALTER TABLE `AutomationTrigger` ADD COLUMN `chartHeaderVersion` INT;
ALTER TABLE `AutomationTrigger` ADD COLUMN `chartBodyVersion` INT;
CREATE INDEX `AutomationTrigger_chartArtifactId_deletedAt_idx` ON `AutomationTrigger`(`chartArtifactId`, `deletedAt`);
