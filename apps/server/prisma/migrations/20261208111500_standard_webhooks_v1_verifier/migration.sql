-- Admit SEP-3415 Standard Webhooks (`standard_webhooks_v1`) on the durable webhook route.

ALTER TABLE "PluginWebhookRoute"
    DROP CONSTRAINT "PluginWebhookRoute_verifier_kind_check",
    ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check"
        CHECK ("verifierKind" IN ('github_hmac_sha256_v1', 'sentry_hmac_sha256_v1', 'capabilityUrl_v1', 'gitlab_token_v1', 'bitbucket_hmac_sha256_v1', 'telegram_secret_token_v1', 'slack_events_hmac_v1', 'inbound_email_webhook_v1', 'discord_gateway_v1', 'linear_hmac_sha256_v1', 'standard_webhooks_v1'));

ALTER TABLE "PluginWebhookDelivery"
    DROP CONSTRAINT "PluginWebhookDelivery_verifier_kind_check",
    ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check"
        CHECK ("verifierKind" IN ('github_hmac_sha256_v1', 'sentry_hmac_sha256_v1', 'capabilityUrl_v1', 'gitlab_token_v1', 'bitbucket_hmac_sha256_v1', 'telegram_secret_token_v1', 'slack_events_hmac_v1', 'inbound_email_webhook_v1', 'discord_gateway_v1', 'linear_hmac_sha256_v1', 'standard_webhooks_v1'));
