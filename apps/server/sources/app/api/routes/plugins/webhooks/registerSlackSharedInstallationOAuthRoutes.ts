import { randomUUID } from "node:crypto";
import { decodeBase64, encodeBase64 } from "privacy-kit";
import { z } from "zod/mini";
import { createSlackInstallationAuthorizeUrl, exchangeSlackInstallationCode } from "@happier-dev/plugins-channel-slack/installation-oauth";
import { SLACK_APP_WEBHOOK_CONTRIBUTION_V1, SLACK_HOME_APP_INSTALLATION_V1, SlackHomeAppInstallationCompletedV1Schema } from "@happier-dev/protocol/plugins/contributions/webhooks";
import { PluginWebhookEndpointBindingV1Schema } from "@happier-dev/protocol/plugins/webhooks/endpointV1";

import { createServerFeatureGatePreHandler, isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { createOutboundFetch } from "@/app/net/outboundIdentityFetch";
import { vendorIdentityEndpointNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";
import { readHostedSharedAppEligibilityInTx } from "@/app/plans/accountPlanEntitlement";
import { findBoundProviderInstallationV1 } from "@/app/plugins/webhooks/endpointStore";
import { readHomeSlackAppConfiguration } from "@/app/plugins/webhooks/homeSlackApp";
import { slackProviderInstallationIdV1 } from "@/app/plugins/webhooks/routingKind";
import { resolveSignedSharedWebhookRouteInTxV1 } from "@/app/plugins/webhooks/routeStore";
import { issueSharedInstallationAuthorizationInTxV1 } from "@/app/plugins/webhooks/sharedInstallationAuthorization";
import { buildPublicHomeUrl } from "@/app/serverUrls/effectiveServerUrls";
import { decryptString, encryptString } from "@/modules/encrypt";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";

import type { Fastify } from "../../../types";
import { PresentUserRequiredResponseSchema, requirePresentUser } from "../../../utils/requirePresentUser";
import { consumeValidOAuthPendingInTx, createOAuthPendingKey, loadValidOAuthPending } from "../../connect/connectRoutes.oauthPending";
import { consumeValidOAuthStateAttempt, oauthStateAttemptKey } from "../../connect/connectRoutes.oauthStateAttempt";
import {
    buildRedirectUrl,
    resolveOauthStateAttemptTtlMsFromEnv,
    resolveWebAppOAuthReturnUrlFromEnv,
} from "../../connect/oauthExternal/oauthExternalConfig";
import { oauthExternalRateLimitCallbackPerIp, oauthExternalRateLimitConnectParamsPerUser } from "../../connect/oauthExternal/oauthExternalRateLimits";

const CALLBACK_PATH = "/v1/plugins/webhooks/slack/callback";
const PENDING_PURPOSE = "slackInstallation";
const stateKey = (state: string) => `webhook_slack_${state}`;
const slackSharedWebhook = { ...SLACK_APP_WEBHOOK_CONTRIBUTION_V1, routingKind: "providerInstallation", verifierKind: "slack_events_hmac_v1" } as const;

const attemptSchema = z.strictObject({
    accountId: z.string(),
    routeId: z.string(),
    appId: z.string(),
    clientId: z.string(),
    redirectUri: z.string(),
});

const pendingInstallationSchema = z.strictObject({
    accountId: z.string(),
    routeId: z.string(),
    providerInstallationId: z.string(),
    encryptedBotToken: z.string(),
    installerUserId: z.optional(z.string()),
});

function pendingBotTokenKey(accountId: string, pending: string): string[] {
    return ["user", accountId, "connect", "slack_shared_installation", "pending", pending];
}

async function readSlackInstallationConfig(env: NodeJS.ProcessEnv, configure = false) {
    const configuration = readHomeSlackAppConfiguration(env);
    if (!configuration) return null;
    const { publicUrl, appId, clientId, clientSecret, scope, opaqueRouteId } = configuration;
    const signingSecret = configure ? env.HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET?.trim() : undefined;
    const resolveRoute = (tx: Parameters<typeof resolveSignedSharedWebhookRouteInTxV1>[0]) =>
        resolveSignedSharedWebhookRouteInTxV1(tx, {
            opaqueRouteId, verifierKind: slackSharedWebhook.verifierKind, contribution: slackSharedWebhook,
            ...(signingSecret ? { initialSecret: signingSecret } : {}),
        });
    const route = signingSecret ? await inTx(resolveRoute) : await inReadSnapshot(resolveRoute);
    return route ? { appId, clientId, clientSecret, scope, routeId: route.id, redirectUri: buildPublicHomeUrl(publicUrl, CALLBACK_PATH).href } : null;
}

export function registerSlackSharedInstallationOAuthRoutes(app: Fastify, options: Readonly<{
    env?: NodeJS.ProcessEnv;
    request?: (url: string, init?: RequestInit) => Promise<Response>;
}> = {}): void {
    const env = options.env ?? process.env;
    const gate = createServerFeatureGatePreHandler("plugins.webhooks", env);
    app.post(SLACK_HOME_APP_INSTALLATION_V1.installPath, {
        preHandler: [app.authenticate, requirePresentUser, gate],
        config: { rateLimit: oauthExternalRateLimitConnectParamsPerUser() },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const homeEnv = options.env ?? await readRequestHomeEnv(request);
        const refusal = await inReadSnapshot(tx => readHostedSharedAppEligibilityInTx(tx, request.userId, homeEnv));
        if (refusal) return reply.code(refusal === "always_on_required" ? 403 : 503).send({ error: refusal });
        const config = await readSlackInstallationConfig(homeEnv, true);
        if (!config) return reply.code(404).send({ error: "route_unavailable" });
        const state = randomUUID();
        await db.repeatKey.create({ data: {
            key: oauthStateAttemptKey(stateKey(state)),
            value: JSON.stringify({
                accountId: request.userId, routeId: config.routeId, appId: config.appId,
                clientId: config.clientId, redirectUri: config.redirectUri,
            }),
            expiresAt: new Date(Date.now() + resolveOauthStateAttemptTtlMsFromEnv(homeEnv)),
        } });
        return reply.send({ authorizeUrl: createSlackInstallationAuthorizeUrl({ ...config, state }) });
    });

    app.get(CALLBACK_PATH, {
        config: { rateLimit: oauthExternalRateLimitCallbackPerIp() },
        schema: { querystring: z.object({ state: z.string(), code: z.optional(z.string()), error: z.optional(z.string()) }) },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
        if (!await isServerFeatureEnabledForHome("plugins.webhooks", { env, request })) {
            return reply.code(404).send({ error: "route_unavailable" });
        }
        const homeEnv = options.env ?? await readRequestHomeEnv(request);
        // The person is on Slack's page: whatever happened, they land back in the app, which says so.
        const refuse = (error: string) => reply.redirect(buildRedirectUrl(resolveWebAppOAuthReturnUrlFromEnv(homeEnv, "slack"),
            { flow: "connect", error }));
        const attempt = await consumeValidOAuthStateAttempt(stateKey(request.query.state));
        if (!attempt) return refuse("installation_conflict");
        if (request.query.error || !request.query.code) {
            return refuse(request.query.error === "access_denied" ? "access_denied" : "installation_conflict");
        }
        const config = await readSlackInstallationConfig(homeEnv);
        const binding = attemptSchema.safeParse(JSON.parse(attempt.value));
        if (!config || !binding.success || binding.data.clientId !== config.clientId
            || binding.data.appId !== config.appId || binding.data.routeId !== config.routeId
            || binding.data.redirectUri !== config.redirectUri) {
            return refuse("installation_conflict");
        }
        const outbound = options.request ? null : createOutboundFetch({ policy: vendorIdentityEndpointNetworkPolicy(false) });
        const providerRequest = options.request ?? outbound!.fetch;
        const installation = await exchangeSlackInstallationCode({
            ...config,
            code: request.query.code,
            request: (url, init) => providerRequest(url, {
                ...init,
                signal: AbortSignal.timeout(Math.max(0, attempt.expiresAt.getTime() - Date.now())),
            }),
        }).catch(() => null).finally(async () => {
            await outbound?.close().catch((err: unknown) => request.log.warn({ err }, "Slack OAuth transport did not close"));
        });
        if (!installation) return refuse("installation_conflict");
        const setup = PluginWebhookEndpointBindingV1Schema.safeParse({
            kind: "slackSharedInstallationV1", teamId: installation.teamId, appId: installation.appId,
        });
        if (!setup.success || setup.data.kind !== "slackSharedInstallationV1" || setup.data.appId !== binding.data.appId) {
            return refuse("installation_conflict");
        }
        const pending = createOAuthPendingKey(PENDING_PURPOSE);
        const pendingInstallation = {
            accountId: binding.data.accountId,
            routeId: binding.data.routeId,
            providerInstallationId: slackProviderInstallationIdV1(setup.data.teamId, setup.data.appId),
            ...(installation.installerUserId ? { installerUserId: installation.installerUserId } : {}),
            encryptedBotToken: encodeBase64(encryptString(pendingBotTokenKey(binding.data.accountId, pending), installation.botToken)),
        } satisfies z.infer<typeof pendingInstallationSchema>;
        await db.repeatKey.create({ data: { key: pending, value: JSON.stringify(pendingInstallation), expiresAt: attempt.expiresAt } });
        return reply.redirect(buildRedirectUrl(resolveWebAppOAuthReturnUrlFromEnv(homeEnv, "slack"), {
            flow: "connect",
            [SLACK_HOME_APP_INSTALLATION_V1.returnParam]: pending,
        }));
    });

    app.post(SLACK_HOME_APP_INSTALLATION_V1.completePath, {
        preHandler: [app.authenticate, requirePresentUser, gate],
        config: { rateLimit: oauthExternalRateLimitConnectParamsPerUser() },
        schema: {
            body: z.strictObject({ pending: z.string() }),
            response: {
                200: SlackHomeAppInstallationCompletedV1Schema,
                403: z.union([z.strictObject({ error: z.literal("installation_conflict") }), PresentUserRequiredResponseSchema]),
            },
        },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const pending = await loadValidOAuthPending(request.body.pending, PENDING_PURPOSE);
        if (!pending) return reply.code(403).send({ error: "installation_conflict" });
        let value: unknown;
        try {
            value = JSON.parse(pending.value);
        } catch {
            return reply.code(403).send({ error: "installation_conflict" });
        }
        const installation = pendingInstallationSchema.safeParse(value);
        if (!installation.success || installation.data.accountId !== request.userId) {
            return reply.code(403).send({ error: "installation_conflict" });
        }
        const { accountId, routeId, providerInstallationId, encryptedBotToken, installerUserId } = installation.data;
        const result = await inTx(async tx => {
            if (!await consumeValidOAuthPendingInTx(tx, pending, PENDING_PURPOSE)) return null;
            const existing = await findBoundProviderInstallationV1(tx, slackSharedWebhook, providerInstallationId);
            if (existing && existing.accountId !== accountId) return null;
            const botToken = decryptString(pendingBotTokenKey(accountId, pending.key), decodeBase64(encryptedBotToken));
            const installationAuthorizationRef = await issueSharedInstallationAuthorizationInTxV1(tx, {
                accountId, routeId, providerInstallationId, ...(installerUserId ? { installerUserId } : {}),
            }, pending.expiresAt);
            return { botToken, installationAuthorizationRef };
        });
        return result ? reply.send(result) : reply.code(403).send({ error: "installation_conflict" });
    });
}
