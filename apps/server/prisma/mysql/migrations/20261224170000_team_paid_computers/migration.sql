-- Hours of a computer the Home pays for come from the person's own plan or from one of their Teams.
ALTER TABLE `SandboxCreditEntry` ADD COLUMN `teamId` VARCHAR(191) NULL;
ALTER TABLE `HostedSandboxLease` ADD COLUMN `teamId` VARCHAR(191) NULL;
