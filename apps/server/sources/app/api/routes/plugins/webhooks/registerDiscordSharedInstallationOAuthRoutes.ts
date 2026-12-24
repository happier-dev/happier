import { randomUUID } from 'node:crypto';

import { createFetchPluginHttpRuntime, createPluginHttpService } from '@happier-dev/cli-common/plugins/http';
import { DISCORD_HOME_BOT_INSTALL_PATH_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { type DiscordHomeBotInstallationV1Schema, PluginWebhookDiscordGuildChannelTargetV1Schema, PluginWebhookDiscordInstallationScopeV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { z } from 'zod/mini';

import { createServerFeatureGatePreHandler, isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { createOutboundFetch } from '@/app/net/outboundIdentityFetch';
import { vendorIdentityEndpointNetworkPolicy } from '@/app/net/outboundIdentityNetworkPolicy';
import { readHostedSharedAppEligibilityInTx } from '@/app/plans/accountPlanEntitlement';
import { buildHomeChannelAppReturnUrl } from '@/app/plugins/webhooks/homeChannelAppReturn';
import { readHomeDiscordAppConfiguration } from '@/app/plugins/webhooks/homeDiscordApp';
import { ensureDiscordGatewayWebhookRouteV1 } from '@/app/plugins/webhooks/routeStore';
import { discordProviderInstallationIdV1 } from '@/app/plugins/webhooks/routingKind';
import { issueSharedInstallationAuthorizationV1 } from '@/app/plugins/webhooks/sharedInstallationAuthorization';
import { buildPublicHomeUrl } from '@/app/serverUrls/effectiveServerUrls';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';

import type { Fastify } from '../../../types';
import { requirePresentUser } from '../../../utils/requirePresentUser';
import { consumeValidOAuthStateAttempt, oauthStateAttemptKey } from '../../connect/connectRoutes.oauthStateAttempt';
import { resolveOauthStateAttemptTtlMsFromEnv } from '../../connect/oauthExternal/oauthExternalConfig';
import { oauthExternalRateLimitCallbackPerIp, oauthExternalRateLimitConnectParamsPerUser } from '../../connect/oauthExternal/oauthExternalRateLimits';

const CALLBACK_PATH = '/v1/plugins/webhooks/discord/callback';
const stateKey = (state: string) => `webhook_discord_${state}`;

const targetSchema = z.union([z.strictObject({ kind: z.literal('directMessage') }), PluginWebhookDiscordGuildChannelTargetV1Schema]);
const attemptSchema = z.strictObject({
    accountId: z.string(), routeId: z.string(), applicationId: z.string(), redirectUri: z.string(), target: targetSchema,
});

async function readInstallationConfig(env: NodeJS.ProcessEnv) {
    const app = readHomeDiscordAppConfiguration(env);
    if (!app) return null;
    const discord = await import('@happier-dev/plugins-channel-discord/home-gateway');
    const route = await ensureDiscordGatewayWebhookRouteV1(discord.DISCORD_HOME_GATEWAY_CONTRIBUTION);
    return route ? { ...app, discord, routeId: route.routeId, redirectUri: buildPublicHomeUrl(app.publicUrl, CALLBACK_PATH).href } : null;
}

export function registerDiscordSharedInstallationOAuthRoutes(app: Fastify, options: Readonly<{
    env?: NodeJS.ProcessEnv;
    request?: typeof fetch;
}> = {}): void {
    const env = options.env ?? process.env;
    app.post(DISCORD_HOME_BOT_INSTALL_PATH_V1, {
        preHandler: [app.authenticate, requirePresentUser, createServerFeatureGatePreHandler('plugins.webhooks', env)],
        config: { rateLimit: oauthExternalRateLimitConnectParamsPerUser() },
        schema: { body: targetSchema },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const homeEnv = options.env ?? await readRequestHomeEnv(request);
        const refusal = await inReadSnapshot(tx => readHostedSharedAppEligibilityInTx(tx, request.userId, homeEnv));
        if (refusal) return reply.code(refusal === 'always_on_required' ? 403 : 503).send({ error: refusal });
        const config = await readInstallationConfig(homeEnv);
        if (!config) return reply.code(404).send({ error: 'route_unavailable' });
        const state = randomUUID();
        await db.repeatKey.create({ data: {
            key: oauthStateAttemptKey(stateKey(state)),
            value: JSON.stringify({ accountId: request.userId, routeId: config.routeId,
                applicationId: config.applicationId, redirectUri: config.redirectUri, target: request.body }),
            expiresAt: new Date(Date.now() + resolveOauthStateAttemptTtlMsFromEnv(homeEnv)),
        } });
        return reply.send({ authorizeUrl: config.discord.createDiscordHomeAuthorizeUrl({ ...config, state, target: request.body }) });
    });

    app.get(CALLBACK_PATH, {
        config: { rateLimit: oauthExternalRateLimitCallbackPerIp() },
        schema: { querystring: z.object({ state: z.string(), code: z.optional(z.string()), error: z.optional(z.string()) }) },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (!await isServerFeatureEnabledForHome('plugins.webhooks', { env, request })) {
            return reply.code(404).send({ error: 'route_unavailable' });
        }
        const homeEnv = options.env ?? await readRequestHomeEnv(request);
        // The person is on Discord's page: whatever happened, they land back in the app, which says so.
        const refuse = (error: string) => reply.redirect(buildHomeChannelAppReturnUrl(homeEnv, 'discord', { error }));
        const attempt = await consumeValidOAuthStateAttempt(stateKey(request.query.state));
        if (!attempt) return refuse('installation_conflict');
        if (request.query.error || !request.query.code) {
            return refuse(request.query.error === 'access_denied' ? 'access_denied' : 'installation_conflict');
        }
        const config = await readInstallationConfig(homeEnv);
        const binding = attemptSchema.safeParse(JSON.parse(attempt.value));
        if (!config || !binding.success || binding.data.applicationId !== config.applicationId
            || binding.data.routeId !== config.routeId || binding.data.redirectUri !== config.redirectUri) {
            return refuse('installation_conflict');
        }
        const outbound = options.request ? null : createOutboundFetch({ policy: vendorIdentityEndpointNetworkPolicy(false) });
        const fetchProvider = options.request ?? outbound!.fetch;
        const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(fetchProvider) });
        const installation = await config.discord.verifyDiscordHomeInstallation({
            ...config, code: request.query.code, target: binding.data.target, request: fetchProvider,
            bot: config.discord.createDiscordBotApi({ token: config.token, http }),
            signal: AbortSignal.timeout(Math.max(0, attempt.expiresAt.getTime() - Date.now())),
        }).catch(() => null).finally(() => outbound?.close());
        const scope = PluginWebhookDiscordInstallationScopeV1Schema.safeParse(installation?.scope);
        if (!scope.success) return refuse('installation_conflict');
        const installationAuthorizationRef = await issueSharedInstallationAuthorizationV1({
            accountId: binding.data.accountId,
            routeId: config.routeId,
            providerInstallationId: discordProviderInstallationIdV1(config.applicationId, scope.data),
            ...(installation?.installerUserId ? { installerUserId: installation.installerUserId } : {}),
        }, attempt.expiresAt);
        return reply.redirect(buildHomeChannelAppReturnUrl(homeEnv, 'discord', { installation: JSON.stringify({
            applicationId: config.applicationId, scope: scope.data, installationAuthorizationRef,
        } satisfies z.infer<typeof DiscordHomeBotInstallationV1Schema>) }));
    });
}
