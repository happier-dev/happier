import { randomUUID } from "node:crypto";

import type { HOME_CHANNEL_APP_PLUGIN_IDS_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import type { FastifyBaseLogger } from "fastify";
import { z } from "zod/mini";

import { createServerFeatureGatePreHandler, isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { readHostedSharedAppEligibilityInTx } from "@/app/plans/accountPlanEntitlement";
import { buildHomeChannelAppReturnUrl } from "@/app/plugins/webhooks/homeChannelAppReturn";
import { buildPublicHomeUrl } from "@/app/serverUrls/effectiveServerUrls";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";

import type { Fastify } from "../../../types";
import { requirePresentUser } from "../../../utils/requirePresentUser";
import { consumeValidOAuthStateAttempt, oauthStateAttemptKey } from "../../connect/connectRoutes.oauthStateAttempt";
import { resolveOauthStateAttemptTtlMsFromEnv } from "../../connect/oauthExternal/oauthExternalConfig";
import { oauthExternalRateLimitCallbackPerIp, oauthExternalRateLimitConnectParamsPerUser } from "../../connect/oauthExternal/oauthExternalRateLimits";

/** One trip to the provider: where the person goes, and what only this Home remembers for their return. */
type ProviderVisit = Readonly<{ url: string; carry?: unknown }>;

export type HomeAppInstallationOutcome =
    | Readonly<{ installation: string }>
    | Readonly<{ error: string }>
    /** The person still has a page to finish at the provider and returns under a new single-use state. */
    | Readonly<{ visit: (state: string) => ProviderVisit }>;

type HomeAppInstallation<Config extends Readonly<{ publicUrl: string }>, Ask> = Readonly<{
    provider: keyof typeof HOME_CHANNEL_APP_PLUGIN_IDS_V1;
    installPath: string;
    /** What the person chose in the app; it comes back unchanged with the approval. */
    ask: z.ZodMiniType<Ask>;
    readRefusal?: (env: NodeJS.ProcessEnv) => 'broker_operation_unavailable' | undefined;
    /** The Home's app, or null while it isn't fully set up. A start may finish setting up its route. */
    readConfig: (env: NodeJS.ProcessEnv, starting: boolean) => Promise<Config | null>;
    /** The values that name the app: an approval only counts for the app it was started with. */
    identity: (config: Config) => Readonly<Record<string, string>>;
    /** Answers a start that needs no approval. */
    alreadyConnected?: (input: Readonly<{ config: Config; accountId: string; ask: Ask }>) => Promise<object | null>;
    visit: (input: Readonly<{ config: Config; redirectUri: string; state: string; ask: Ask }>) => ProviderVisit | Promise<ProviderVisit>;
    finish: (input: Readonly<{
        config: Config; redirectUri: string; accountId: string; ask: Ask; carry: unknown; code: string | undefined;
        expiresAt: Date; log: FastifyBaseLogger;
    }>) => Promise<HomeAppInstallationOutcome>;
}>;

const attemptSchema = z.strictObject({
    accountId: z.string(),
    app: z.record(z.string(), z.string()),
    ask: z.optional(z.unknown()),
    carry: z.optional(z.unknown()),
});

/**
 * The approval of an app this Home runs itself, the same for every provider: a signed-in, eligible person starts it,
 * proves themselves at the provider, and lands back in the app with a single-use installation or the reason there is none.
 */
export function registerHomeAppInstallationRoutes<Config extends Readonly<{ publicUrl: string }>, Ask>(
    app: Fastify, options: Readonly<{ env?: NodeJS.ProcessEnv }>, installation: HomeAppInstallation<Config, Ask>,
): void {
    const { provider } = installation;
    const env = options.env ?? process.env;
    const callbackPath = `/v1/plugins/webhooks/${provider}/callback`;
    const stateKey = (state: string) => `webhook_${provider}_${state}`;
    const read = async (homeEnv: NodeJS.ProcessEnv, starting: boolean) => {
        const config = await installation.readConfig(homeEnv, starting);
        if (!config) return null;
        const redirectUri = buildPublicHomeUrl(config.publicUrl, callbackPath).href;
        return { config, redirectUri, app: { ...installation.identity(config), redirectUri } };
    };
    const startVisit = async (
        attempt: Readonly<{ accountId: string; app: Readonly<Record<string, string>>; ask: Ask }>, expiresAt: Date,
        visit: (state: string) => ProviderVisit | Promise<ProviderVisit>,
    ) => {
        const state = randomUUID();
        const { url, carry } = await visit(state);
        await db.repeatKey.create({ data: {
            key: oauthStateAttemptKey(stateKey(state)),
            value: JSON.stringify({ ...attempt, carry } satisfies z.infer<typeof attemptSchema>),
            expiresAt,
        } });
        return url;
    };

    app.post(installation.installPath, {
        preHandler: [app.authenticate, requirePresentUser, createServerFeatureGatePreHandler("plugins.webhooks", env)],
        config: { rateLimit: oauthExternalRateLimitConnectParamsPerUser() },
        schema: { body: installation.ask },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const installationRefusal = installation.readRefusal?.(env);
        if (installationRefusal) return reply.code(503).send({ error: installationRefusal });
        const homeEnv = options.env ?? await readRequestHomeEnv(request);
        const accountId = request.userId;
        const ask = request.body as Ask;
        const refusal = await inReadSnapshot(tx => readHostedSharedAppEligibilityInTx(tx, accountId, homeEnv));
        if (refusal) return reply.code(refusal === "always_on_required" ? 403 : 503).send({ error: refusal });
        const current = await read(homeEnv, true);
        if (!current) return reply.code(404).send({ error: "route_unavailable" });
        const { config, redirectUri } = current;
        const connected = await installation.alreadyConnected?.({ config, accountId, ask });
        if (connected) return reply.send(connected);
        const authorizeUrl = await startVisit({ accountId, app: current.app, ask },
            new Date(Date.now() + resolveOauthStateAttemptTtlMsFromEnv(homeEnv)),
            state => installation.visit({ config, redirectUri, state, ask }));
        return reply.send({ authorizeUrl });
    });

    app.get(callbackPath, {
        config: { rateLimit: oauthExternalRateLimitCallbackPerIp() },
        schema: { querystring: z.object({ state: z.optional(z.string()), code: z.optional(z.string()), error: z.optional(z.string()) }) },
    }, async (request, reply) => {
        reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
        if (!await isServerFeatureEnabledForHome("plugins.webhooks", { env, request })) {
            return reply.code(404).send({ error: "route_unavailable" });
        }
        const homeEnv = options.env ?? await readRequestHomeEnv(request);
        // The person is on the provider's page: whatever happened, they land back in the app, which says so.
        const refuse = (error: string) => reply.redirect(buildHomeChannelAppReturnUrl(homeEnv, provider, { error }));
        const installationRefusal = installation.readRefusal?.(env);
        if (installationRefusal) return refuse(installationRefusal);
        const { state, code, error } = request.query;
        if (!state) return refuse("approval_not_started");
        const attempt = await consumeValidOAuthStateAttempt(stateKey(state));
        if (!attempt) return refuse("installation_conflict");
        if (error) return refuse(error === "access_denied" ? error : "installation_conflict");
        const current = await read(homeEnv, false);
        const started = attemptSchema.safeParse(JSON.parse(attempt.value));
        const ask = installation.ask.safeParse(started.data?.ask);
        if (!current || !started.success || !ask.success
            || Object.entries(current.app).some(([name, value]) => started.data.app[name] !== value)) {
            return refuse("installation_conflict");
        }
        const { accountId } = started.data;
        const outcome = await installation.finish({
            config: current.config, redirectUri: current.redirectUri, accountId, ask: ask.data, carry: started.data.carry,
            code, expiresAt: attempt.expiresAt, log: request.log,
        });
        if ("visit" in outcome) {
            return reply.redirect(await startVisit({ accountId, app: current.app, ask: ask.data }, attempt.expiresAt, outcome.visit));
        }
        return reply.redirect(buildHomeChannelAppReturnUrl(homeEnv, provider, outcome));
    });
}
