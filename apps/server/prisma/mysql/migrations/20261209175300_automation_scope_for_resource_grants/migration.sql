ALTER TABLE `SavedSecretAccountGrant` ADD COLUMN `allowTeamAutomations` BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE `SavedSecretTeamGrant` ADD COLUMN `allowTeamAutomations` BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE `SavedSecretGroupGrant` ADD COLUMN `allowTeamAutomations` BOOLEAN NOT NULL DEFAULT FALSE;
