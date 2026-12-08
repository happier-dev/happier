-- Retain Telegram hosted-notice and daemon reply custody on the existing webhook records.
ALTER TABLE "PluginWebhookEndpoint" ADD COLUMN "telegramStatusNoticeBinding" JSONB;
ALTER TABLE "PluginWebhookDelivery" ADD COLUMN "statusNoticeSentAt" TIMESTAMP(3);
ALTER TABLE "PluginWebhookDelivery" ADD COLUMN "statusNoticeOutcome" TEXT;
ALTER TABLE "PluginWebhookDelivery" ADD COLUMN "automationRunId" TEXT;
ALTER TABLE "PluginWebhookDelivery" ADD COLUMN "repliedAt" TIMESTAMP(3);
CREATE INDEX "plugin_webhook_delivery_account_run_idx" ON "PluginWebhookDelivery" ("accountId", "automationRunId");
