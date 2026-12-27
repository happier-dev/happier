import { decodeBase64, encodeBase64 } from "privacy-kit";
import { z } from "zod/mini";
import { createSlackInstallationAuthorizeUrl, exchangeSlackInstallationCode } from "@happier-dev/plugins-channel-slack/installation-oauth";
import { SLACK_APP_WEBHOOK_CONTRIBUTION_V1, SLACK_HOME_APP_INSTALLATION_V1, SlackHomeAppInstallationCompletedV1Schema } from "@happier-dev/protocol/plugins/contributions/webhooks";
import { PluginWebhookEndpointBindingV1Schema } from "@happier-dev/protocol/plugins/webhooks/endpointV1";

import { createServerFeatureGatePreHandler } from "@/app/features/catalog/serverFeatureGate";
import { readHomeConfigEnv } from "@/app/home/settings/homeSettings";
import { createOutboundFetch } from "@/app/net/outboundIdentityFetch";
import { vendorIdentityEndpointNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";
import { findBoundProviderInstallationV1 } from "@/app/plugins/webhooks/endpointStore";
import { readHomeSlackAppConfiguration } from "@/app/plugins/webhooks/homeSlackApp";
import { slackProviderInstallationIdV1 } from "@/app/plugins/webhooks/routingKind";
import { resolveSignedSharedWebhookRouteInTxV1 } from "@/app/plugins/webhooks/routeStore";
import { issueSharedInstallationAuthorizationInTxV1 } from "@/app/plugins/webhooks/sharedInstallationAuthorization";
import { decryptString, encryptString } from "@/modules/encrypt";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";

import type { Fastify } from "../../../types";
import { PresentUserRequiredResponseSchema, requirePresentUser } from "../../../utils/requirePresentUser";
import { consumeValidOAuthPendingInTx, createOAuthPendingKey, loadValidOAuthPending } from "../../connect/connectRoutes.oauthPending";
import { oauthExternalRateLimitConnectParamsPerUser } from "../../connect/oauthExternal/oauthExternalRateLimits";
import { registerHomeAppInstallationRoutes } from "./homeAppInstallationRoutes";

const PENDING_PURPOSE = "slackInstallation";
const slackSharedWebhook = { ...SLACK_APP_WEBHOOK_CONTRIBUTION_V1, routingKind: "providerInstallation", verifierKind: "slack_events_hmac_v1" } as const;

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

async function readSlackInstallationConfig(env: NodeJS.ProcessEnv, mode: "read" | "initialize" | "reconcile") {
    const configuration = readHomeSlackAppConfiguration(env);
    if (!configuration) return null;
    const { publicUrl, appId, clientId, clientSecret, scope, opaqueRouteId } = configuration;
    const signingSecret = mode === "read" ? undefined : env.HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET?.trim();
    const resolveRoute = (tx: Parameters<typeof resolveSignedSharedWebhookRouteInTxV1>[0]) =>
        resolveSignedSharedWebhookRouteInTxV1(tx, {
            opaqueRouteId, verifierKind: slackSharedWebhook.verifierKind, contribution: slackSharedWebhook,
            ...(signingSecret && mode === "initialize" ? { initialSecret: signingSecret } : {}),
            ...(signingSecret && mode === "reconcile" ? { configuredSecret: signingSecret } : {}),
        });
    const route = signingSecret
        ? await inTx(resolveRoute, { isolationLevel: "Serializable" })
        : await inReadSnapshot(resolveRoute);
    return route ? { publicUrl, appId, clientId, clientSecret, scope, routeId: route.id } : null;
}

export function registerSlackSharedInstallationOAuthRoutes(app: Fastify, options: Readonly<{
    env?: NodeJS.ProcessEnv;
    request?: (url: string, init?: RequestInit) => Promise<Response>;
}> = {}): void {
    const env = options.env ?? process.env;
    if (env.HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET?.trim()) {
        app.addHook("onReady", async () => {
            try {
                await readSlackInstallationConfig(await readHomeConfigEnv(env), "reconcile");
            } catch (error) {
                app.log.warn({ error: error instanceof Error ? error.name : typeof error },
                    "Could not take over the Home Slack app's signing secret; restart the Home to try again");
            }
        });
    }
    const gate = createServerFeatureGatePreHandler("plugins.webhooks", env);
    registerHomeAppInstallationRoutes(app, options, {
        provider: "slack",
        installPath: SLACK_HOME_APP_INSTALLATION_V1.installPath,
        ask: z.unknown(),
        readConfig: (env, initialize) => readSlackInstallationConfig(env, initialize ? "initialize" : "read"),
        identity: ({ appId, clientId, routeId }) => ({ appId, clientId, routeId }),
        visit: ({ config, redirectUri, state }) => ({ url: createSlackInstallationAuthorizeUrl({ ...config, redirectUri, state }) }),
        async finish({ config, redirectUri, accountId, code, expiresAt, log }) {
            if (!code) return { error: "installation_conflict" };
            const outbound = options.request ? null : createOutboundFetch({ policy: vendorIdentityEndpointNetworkPolicy(false) });
            const providerRequest = options.request ?? outbound!.fetch;
            const installation = await exchangeSlackInstallationCode({
                ...config, redirectUri, code,
                request: (url, init) => providerRequest(url, {
                    ...init,
                    signal: AbortSignal.timeout(Math.max(0, expiresAt.getTime() - Date.now())),
                }),
            }).catch(() => null).finally(async () => {
                await outbound?.close().catch((err: unknown) => log.warn({ err }, "Slack OAuth transport did not close"));
            });
            const setup = PluginWebhookEndpointBindingV1Schema.safeParse({
                kind: "slackSharedInstallationV1", teamId: installation?.teamId, appId: installation?.appId,
            });
            if (!installation || !setup.success || setup.data.kind !== "slackSharedInstallationV1"
                || setup.data.appId !== config.appId) return { error: "installation_conflict" };
            const pending = createOAuthPendingKey(PENDING_PURPOSE);
            const pendingInstallation = {
                accountId,
                routeId: config.routeId,
                providerInstallationId: slackProviderInstallationIdV1(setup.data.teamId, setup.data.appId),
                ...(installation.installerUserId ? { installerUserId: installation.installerUserId } : {}),
                encryptedBotToken: encodeBase64(encryptString(pendingBotTokenKey(accountId, pending), installation.botToken)),
            } satisfies z.infer<typeof pendingInstallationSchema>;
            await db.repeatKey.create({ data: { key: pending, value: JSON.stringify(pendingInstallation), expiresAt } });
            return { installation: pending };
        },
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
