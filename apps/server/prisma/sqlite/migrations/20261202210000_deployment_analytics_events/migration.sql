ALTER TABLE "DeploymentEnvironment" ADD COLUMN "telemetryEventsEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DeploymentEnvironment" ADD COLUMN "analyticsPublicKeyHash" TEXT;
