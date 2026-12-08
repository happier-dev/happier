-- Freeze the execution target on receipt. A preset delivery acquires its Machine before a daemon may claim it.
ALTER TABLE "PluginWebhookEndpoint"
    ADD COLUMN "executionTarget" JSONB,
    ADD COLUMN "routingPolicy" JSONB;

ALTER TABLE "PluginWebhookDelivery"
    ADD COLUMN "executionTarget" JSONB,
    ALTER COLUMN "targetMachineId" DROP NOT NULL,
    ALTER COLUMN "targetMachineInstallationId" DROP NOT NULL,
    ALTER COLUMN "targetMaterializationId" DROP NOT NULL;
