-- Names a member shares with the Team's owners and admins; the member's own App writes them, sealed for encrypted Accounts.
ALTER TABLE `TeamMembership` ADD COLUMN `usageProjectNames` LONGTEXT NULL;
ALTER TABLE `TeamMembership` ADD COLUMN `usageSessionTitles` LONGTEXT NULL;
ALTER TABLE `TeamMembership` ADD COLUMN `usageNamesAt` DATETIME(3) NULL;
