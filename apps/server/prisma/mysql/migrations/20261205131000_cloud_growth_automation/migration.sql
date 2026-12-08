ALTER TABLE `Automation`
    ADD COLUMN `cloudSiteId` VARCHAR(191) NULL,
    ADD COLUMN `cloudJobKind` VARCHAR(191) NULL,
    ADD COLUMN `cloudScheduledPostId` VARCHAR(191) NULL,
    ADD COLUMN `cloudTeamId` VARCHAR(191) NULL,
    ADD COLUMN `cloudMediaHandoffs` JSON NULL;

ALTER TABLE `AutomationRun`
    ADD COLUMN `cloudSiteId` VARCHAR(191) NULL,
    ADD COLUMN `cloudJobKind` VARCHAR(191) NULL,
    ADD COLUMN `cloudScheduledPostId` VARCHAR(191) NULL,
    ADD COLUMN `cloudTeamId` VARCHAR(191) NULL,
    ADD COLUMN `cloudMediaHandoffs` JSON NULL,
    ADD COLUMN `claimedByWorkerId` VARCHAR(191) NULL;

CREATE INDEX `Automation_account_cloud_site_idx` ON `Automation`(`accountId`, `cloudSiteId`, `deletedAt`, `id`);
CREATE INDEX `AutomationRun_cloud_due_idx` ON `AutomationRun`(`cloudJobKind`, `state`, `dueAt`);
CREATE INDEX `AutomationRun_cloud_lease_idx` ON `AutomationRun`(`cloudJobKind`, `state`, `leaseExpiresAt`);
