ALTER TABLE `TerminalAuthRequest` ADD COLUMN `installationBindingCandidate` JSON NULL;
ALTER TABLE `TerminalAuthRequest` ADD COLUMN `installationBinding` JSON NULL;
ALTER TABLE `Machine` ADD COLUMN `installationBinding` JSON NULL;
