-- A provider-confirmed uninstall releases the route key while retaining delivery history.
ALTER TABLE "PluginWebhookEndpoint" DROP CONSTRAINT "PluginWebhookEndpoint_provider_installation_check";
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "providerInstallationId" TYPE VARCHAR(64) COLLATE "C";

ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_provider_installation_check"
    CHECK (
        ("routingKind" = 'accountEndpoint' AND "providerInstallationId" IS NULL)
        OR
        ("routingKind" = 'providerInstallation' AND (
            "providerInstallationId" IS NOT NULL OR ("releasedAt" IS NOT NULL AND "enabled" = false)
        ))
    );
