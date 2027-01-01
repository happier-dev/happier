import { createFetchPluginHttpRuntime, createPluginHttpService } from '@happier-dev/cli-common/plugins/http';
import { DISCORD_HOME_BOT_INSTALL_PATH_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { type DiscordHomeBotInstallationV1Schema, PluginWebhookDiscordInstallationTargetV1Schema, PluginWebhookDiscordInstallationScopeV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { z } from 'zod/mini';

import { createOutboundFetch } from '@/app/net/outboundIdentityFetch';
import { vendorIdentityEndpointNetworkPolicy } from '@/app/net/outboundIdentityNetworkPolicy';
import { readHomeDiscordAppConfiguration } from '@/app/plugins/webhooks/homeDiscordApp';
import { readHomeSlackInstallationRefusal } from '@/app/plugins/webhooks/homeSlackApp';
import { ensureDiscordGatewayWebhookRouteV1 } from '@/app/plugins/webhooks/routeStore';
import { discordProviderInstallationIdV1 } from '@/app/plugins/webhooks/routingKind';
import { issueSharedInstallationAuthorizationV1 } from '@/app/plugins/webhooks/sharedInstallationAuthorization';

import type { Fastify } from '../../../types';
import { registerHomeAppInstallationRoutes } from './homeAppInstallationRoutes';

async function readInstallationConfig(env: NodeJS.ProcessEnv) {
    const app = readHomeDiscordAppConfiguration(env);
    if (!app) return null;
    const discord = await import('@happier-dev/plugins-channel-discord/home-gateway');
    const route = await ensureDiscordGatewayWebhookRouteV1(discord.DISCORD_HOME_GATEWAY_CONTRIBUTION);
    return route ? { ...app, discord, routeId: route.routeId } : null;
}

export function registerDiscordSharedInstallationOAuthRoutes(app: Fastify, options: Readonly<{
    env?: NodeJS.ProcessEnv;
    request?: typeof fetch;
}> = {}): void {
    registerHomeAppInstallationRoutes(app, options, {
        provider: 'discord',
        installPath: DISCORD_HOME_BOT_INSTALL_PATH_V1,
        ask: PluginWebhookDiscordInstallationTargetV1Schema,
        readRefusal: readHomeSlackInstallationRefusal,
        readConfig: readInstallationConfig,
        identity: ({ applicationId, routeId }) => ({ applicationId, routeId }),
        visit: ({ config, redirectUri, state, ask: target }) => ({
            url: config.discord.createDiscordHomeAuthorizeUrl({ ...config, redirectUri, state, target }),
        }),
        async finish({ config, redirectUri, accountId, ask: target, code, expiresAt }) {
            if (!code) return { error: 'installation_conflict' };
            const outbound = options.request ? null : createOutboundFetch({ policy: vendorIdentityEndpointNetworkPolicy(false) });
            const fetchProvider = options.request ?? outbound!.fetch;
            const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(fetchProvider) });
            const installation = await config.discord.verifyDiscordHomeInstallation({
                ...config, redirectUri, code, target, request: fetchProvider,
                bot: config.discord.createDiscordBotApi({ token: config.token, http }),
                signal: AbortSignal.timeout(Math.max(0, expiresAt.getTime() - Date.now())),
            }).catch(() => null).finally(() => outbound?.close());
            const scope = PluginWebhookDiscordInstallationScopeV1Schema.safeParse(installation?.scope);
            if (!installation || !scope.success) return { error: 'installation_conflict' };
            const installationAuthorizationRef = await issueSharedInstallationAuthorizationV1({
                accountId,
                routeId: config.routeId,
                providerInstallationId: discordProviderInstallationIdV1(config.applicationId, scope.data),
                installerUserId: installation.installerUserId,
            }, expiresAt);
            return { installation: JSON.stringify({
                applicationId: config.applicationId, scope: scope.data, installationAuthorizationRef,
            } satisfies z.infer<typeof DiscordHomeBotInstallationV1Schema>) };
        },
    });
}
