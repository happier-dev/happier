-- Freeze the execution target on receipt. A preset delivery acquires its Machine before a daemon may claim it.
ALTER TABLE `PluginWebhookEndpoint`
    ADD COLUMN `executionTarget` JSON,
    ADD COLUMN `routingPolicy` JSON;

ALTER TABLE `PluginWebhookDelivery`
    ADD COLUMN `executionTarget` JSON,
    MODIFY `targetMachineId` VARCHAR(256) CHARACTER SET ascii COLLATE ascii_bin NULL,
    MODIFY `targetMachineInstallationId` VARCHAR(256) CHARACTER SET ascii COLLATE ascii_bin NULL,
    MODIFY `targetMaterializationId` VARCHAR(256) CHARACTER SET ascii COLLATE ascii_bin NULL;
