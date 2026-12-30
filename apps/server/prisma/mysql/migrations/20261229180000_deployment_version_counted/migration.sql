ALTER TABLE `DeploymentVersion`
    ADD COLUMN `countedPlan` JSON,
    ADD COLUMN `countedResults` JSON;
