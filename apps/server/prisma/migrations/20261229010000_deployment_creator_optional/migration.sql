ALTER TABLE "DeploymentEnvironment"
    DROP CONSTRAINT "DeploymentEnvironment_createdByAccountId_fkey",
    ALTER COLUMN "createdByAccountId" DROP NOT NULL,
    ADD CONSTRAINT "DeploymentEnvironment_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DeploymentEnvironmentDeployer"
    DROP CONSTRAINT "DeploymentEnvironmentDeployer_createdByAccountId_fkey",
    ALTER COLUMN "createdByAccountId" DROP NOT NULL,
    ADD CONSTRAINT "DeploymentEnvironmentDeployer_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DeploymentTargetLink"
    DROP CONSTRAINT "DeploymentTargetLink_createdByAccountId_fkey",
    ALTER COLUMN "createdByAccountId" DROP NOT NULL,
    ADD CONSTRAINT "DeploymentTargetLink_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DeploymentDomain"
    DROP CONSTRAINT "DeploymentDomain_createdByAccountId_fkey",
    ALTER COLUMN "createdByAccountId" DROP NOT NULL,
    ADD CONSTRAINT "DeploymentDomain_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
