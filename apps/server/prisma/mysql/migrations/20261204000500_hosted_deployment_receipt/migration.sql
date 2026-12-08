ALTER TABLE `DeploymentEnvironment` MODIFY COLUMN `controllerMachineId` VARCHAR(191) NULL;
ALTER TABLE `Deployment` ADD COLUMN `acceptedHostedOperation` JSON NULL;
