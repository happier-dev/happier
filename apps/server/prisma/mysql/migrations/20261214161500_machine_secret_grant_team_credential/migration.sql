ALTER TABLE `MachineSecretGrant` ADD COLUMN `teamId` VARCHAR(191) NULL;
ALTER TABLE `MachineSecretGrant` ADD COLUMN `teamCredentialResourceId` VARCHAR(191) NULL;
CREATE INDEX `MSG_team_credential_resource_idx` ON `MachineSecretGrant`(`teamCredentialResourceId`);
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_teamCredentialResourceId_fkey` FOREIGN KEY (`teamCredentialResourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
