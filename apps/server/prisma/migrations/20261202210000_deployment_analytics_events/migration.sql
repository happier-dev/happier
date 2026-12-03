ALTER TABLE "DeploymentEnvironment"
    ADD COLUMN "telemetryEventsEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "analyticsPublicKeyHash" TEXT;
