-- MySQL commits each ALTER independently. Drop the old foreign key, make
-- its column nullable, then validate the replacement against the stored rows.

ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_createdByAccountId_fkey`;
ALTER TABLE `DeploymentEnvironment` MODIFY COLUMN `createdByAccountId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NULL;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_createdByAccountId_fkey`
    FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `DeploymentEnvironmentDeployer` DROP FOREIGN KEY `DeploymentEnvironmentDeployer_createdByAccountId_fkey`;
ALTER TABLE `DeploymentEnvironmentDeployer` MODIFY COLUMN `createdByAccountId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NULL;
ALTER TABLE `DeploymentEnvironmentDeployer` ADD CONSTRAINT `DeploymentEnvironmentDeployer_createdByAccountId_fkey`
    FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_createdByAccountId_fkey`;
ALTER TABLE `DeploymentTargetLink` MODIFY COLUMN `createdByAccountId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NULL;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_createdByAccountId_fkey`
    FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `DeploymentDomain` DROP FOREIGN KEY `DeploymentDomain_createdByAccountId_fkey`;
ALTER TABLE `DeploymentDomain` MODIFY COLUMN `createdByAccountId` VARCHAR(191) COLLATE utf8mb4_unicode_ci NULL;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_createdByAccountId_fkey`
    FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
