ALTER TABLE "DeploymentEnvironment" ALTER COLUMN "controllerMachineId" DROP NOT NULL;
ALTER TABLE "Deployment" ADD COLUMN "acceptedHostedOperation" JSONB;
