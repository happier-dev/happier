-- A webhook delivery runs on its endpoint's own computer. Nothing chose, read or wrote a separate target.
ALTER TABLE `PluginWebhookEndpoint` DROP COLUMN `executionTarget`;
ALTER TABLE `PluginWebhookDelivery` DROP COLUMN `executionTarget`;
