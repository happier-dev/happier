import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import type { PluginWebhookEndpointDiscordRequestInputV1, PluginWebhookEndpointDiscordRequestResultV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { readHostedSharedAppEligibilityInTx } from '@/app/plans/accountPlanEntitlement';
import { inReadSnapshot } from '@/storage/inTx';

import { readHomeDiscordBotConfiguration } from './homeDiscordApp';
import { DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1, discordProviderInstallationIdV1 } from './routingKind';

/**
 * Asks Discord for a connection that uses the Home's own bot. The bot sits in many people's servers, so this is where
 * one person's request is held to what they approved: the live endpoint of their connection proves the installation,
 * and the target must lie inside it. The bot token stays here.
 */
export async function answerHomeDiscordRequestV1(params: Readonly<{
    accountId: string;
    callerPluginId: string;
    input: PluginWebhookEndpointDiscordRequestInputV1;
}>): Promise<PluginWebhookEndpointDiscordRequestResultV1> {
    const { accountId, input } = params;
    const env = await readHomeConfigEnv();
    const configuration = readHomeDiscordBotConfiguration(env);
    if (configuration?.applicationId !== input.applicationId) return { kind: 'unavailable', code: 'endpoint_unavailable' };
    const discordPlugin = await import('@happier-dev/plugins-channel-discord/home-gateway');
    const { pluginId, localId } = discordPlugin.DISCORD_HOME_GATEWAY_CONTRIBUTION;
    const refusal = params.callerPluginId !== pluginId ? 'endpoint_unavailable' : await inReadSnapshot(async (tx) => {
        if ('sourceInstanceId' in input && !await tx.pluginWebhookEndpoint.findFirst({
            where: {
                accountId, pluginId, webhookContributionId: localId, sourceInstanceId: input.sourceInstanceId,
                setupKind: DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1,
                providerInstallationId: discordProviderInstallationIdV1(input.applicationId, input.scope),
                enabled: true, revokedAt: null, releasedAt: null, route: { enabled: true, revokedAt: null },
            },
            select: { id: true },
        })) return 'endpoint_unavailable';
        return await readHostedSharedAppEligibilityInTx(tx, accountId, env);
    });
    if (refusal) return { kind: 'unavailable', code: refusal };

    const http = createFetchPluginHttpRuntime(globalThis.fetch);
    return discordPlugin.answerInstalledDiscordRequestV1({ configuration, input, http });
}
