-- What this member lets the Team's owners and admins see of their usage. Nothing until they choose.
ALTER TABLE `TeamMembership` ADD COLUMN `usageSharingLevel` VARCHAR(191) NOT NULL DEFAULT 'none';
ALTER TABLE `TeamMembership` ADD COLUMN `usageSharingIncludesOutside` BOOLEAN NOT NULL DEFAULT false;
