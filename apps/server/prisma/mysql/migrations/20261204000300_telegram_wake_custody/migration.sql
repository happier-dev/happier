-- Retain Telegram hosted-notice and daemon reply custody on the existing webhook records.
ALTER TABLE `PluginWebhookEndpoint` ADD COLUMN `telegramStatusNoticeBinding` JSON;
ALTER TABLE `PluginWebhookDelivery` ADD COLUMN `statusNoticeSentAt` DATETIME(3);
ALTER TABLE `PluginWebhookDelivery` ADD COLUMN `statusNoticeOutcome` VARCHAR(191);
ALTER TABLE `PluginWebhookDelivery` ADD COLUMN `automationRunId` VARCHAR(191);
ALTER TABLE `PluginWebhookDelivery` ADD COLUMN `repliedAt` DATETIME(3);
CREATE INDEX `plugin_webhook_delivery_account_run_idx` ON `PluginWebhookDelivery` (`accountId`, `automationRunId`);
