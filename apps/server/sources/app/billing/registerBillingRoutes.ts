import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod/mini";

import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { registerSupporterDiscordLinks, registerSupporterGitHubStart } from "@/app/supporter/supporterLinks";
import { registerSupporterPerkRoutes } from "@/app/supporter/supporterPerks";
import { registerStarAskRoutes } from "@/app/supporter/starAsk";
import { log } from "@/utils/logging/log";

import { createPolarClient, PolarDisputeWebhookSchema, PolarRefundSchema, PolarRequestError, type PolarOrder } from "./polarClient";
import { verifyPolarWebhookSignature } from "./polarWebhookSignature";
import { readBillingConfig } from "./readBillingConfig";
import { isBillingRef, reconcileBillingForRef } from "./reconcileBilling";
import { reconcileTeamBilling } from "./reconcileTeamBilling";
import { createRevenueCatClient, RevenueCatRequestError, RevenueCatWebhookEventSchema } from "./revenueCatClient";
import { registerSupporterRoutes } from "./registerSupporterRoutes";
import { registerTeamBillingRoutes } from "./registerTeamBillingRoutes";
import { registerPolarSessions } from "./registerPolarSessions";
import { registerAlwaysOnAddOnRoutes } from "./registerAlwaysOnAddOnRoutes";
import { recordRevenueCatEvent, recordVerifiedPolarDispute, recordVerifiedPolarRefund } from './revenueLedger';
import { accountReferralCodeSchema, claimAccountReferral } from './accountReferralAttribution';

const PolarWebhookEnvelopeSchema = z.object({
    type: z.string(),
    data: z.looseObject({ metadata: z.nullish(z.record(z.string(), z.unknown())) }),
});

const RevenueCatWebhookEnvelopeSchema = z.object({
    event: RevenueCatWebhookEventSchema,
});

function isProviderError(error: unknown): error is PolarRequestError | RevenueCatRequestError {
    return error instanceof PolarRequestError || error instanceof RevenueCatRequestError;
}

function readHeader(value: string | string[] | undefined): string | undefined {
    return typeof value === "string" ? value : undefined;
}

/**
 * Provider routes follow the Home's configured billing services.
 */
export function billingRoutes(app: Fastify, deps: Readonly<{ env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }> = {}): void {
    const env = deps.env ?? process.env;
    const config = readBillingConfig(env);
    const polar = config.polar ? createPolarClient(config.polar, deps.fetchImpl) : null;
    const revenueCat = config.revenueCat ? createRevenueCatClient(config.revenueCat.secret, deps.fetchImpl) : null;
    registerStarAskRoutes(app, env);
    registerSupporterRoutes(app, { billingConfigured: config.billingReference === "account" });
    registerSupporterDiscordLinks(app, env);
    if (config.billingReference !== "account") return;
    app.post('/v1/account/referral-attribution', {
        preHandler: app.authenticate,
        schema: {
            body: z.strictObject({ referralCode: accountReferralCodeSchema }),
            response: {
                200: z.strictObject({ ok: z.literal(true) }),
                404: z.strictObject({ error: z.literal('plans_unavailable') }),
            },
        },
    }, async (request, reply) => {
        const requestEnv = deps.env ?? await readRequestHomeEnv(request);
        if (!isServerFeatureEnabledForRequest('plans', requestEnv)) {
            return reply.code(404).send({ error: 'plans_unavailable' });
        }
        await claimAccountReferral(request.userId, request.body.referralCode);
        return reply.send({ ok: true });
    });
    registerSupporterPerkRoutes(app, env);
    registerSupporterGitHubStart(app, env);

    const reconcile: BillingReconcile = async (ref, request, transferFrom) =>
        await reconcileBillingForRef(ref, { polar, revenueCat, env: deps.env ?? await readRequestHomeEnv(request) }, transferFrom);

    registerPolarSessions(app, deps.env, polar);
    if (polar) registerTeamBillingRoutes(app, { env: deps.env, polar, canVerifyCheckout: Boolean(config.polar?.webhookSecret) });
    if (polar && config.polar?.webhookSecret) {
        registerAlwaysOnAddOnRoutes(app, { env: deps.env, polar });
        registerPolarWebhookRoute(app as unknown as FastifyInstance, {
            env: deps.env,
            secret: config.polar.webhookSecret,
            readOrder: polar.getOrder,
            reconcile,
            reconcileTeam: async (teamId, request) =>
                await reconcileTeamBilling(teamId, { polar, env: deps.env ?? await readRequestHomeEnv(request) }),
        });
    }
    if (config.revenueCat?.webhookAuth) {
        registerRevenueCatWebhookRoute(app, config.revenueCat.webhookAuth, reconcile, deps.env);
    }

    // Check again on Cloud: the read-your-own-write after a purchase, and the only repair control.
    app.post("/v1/billing/refresh", {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "billing.refresh") },
        schema: {
            response: {
                200: z.object({ ok: z.literal(true) }),
                502: z.object({ error: z.literal("provider_unavailable") }),
            },
        },
    }, async (request, reply) => {
        try {
            await reconcile(request.userId, request);
        } catch (error) {
            if (isProviderError(error)) return reply.code(502).send({ error: "provider_unavailable" });
            throw error;
        }
        return reply.send({ ok: true });
    });
}

type BillingReconcile = (ref: string, request: object, transferFrom?: readonly string[]) => Promise<unknown>;

/** RevenueCat sends a configured Authorization header. Its events only identify records to re-read. */
function registerRevenueCatWebhookRoute(app: Fastify, authorization: string, reconcile: BillingReconcile, env?: NodeJS.ProcessEnv): void {
    const expected = createHash("sha256").update(authorization).digest();
    app.post("/v1/billing/revenuecat", async (request, reply) => {
        const received = readHeader(request.headers.authorization);
        if (received === undefined || !timingSafeEqual(createHash("sha256").update(received).digest(), expected)) {
            return reply.code(403).send({ error: "invalid_signature" });
        }
        const parsed = RevenueCatWebhookEnvelopeSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "invalid_payload" });
        const { type, app_user_id, transferred_from, transferred_to } = parsed.data.event;
        try {
            if (type === "TRANSFER") {
                const sources = transferred_from?.filter(isBillingRef) ?? [];
                const destinations = [...new Set(transferred_to?.filter(isBillingRef))];
                const [destination] = destinations;
                if (destination && destinations.length === 1) {
                    await reconcile(destination, request, sources);
                } else {
                    await Promise.all([...new Set([...sources, ...destinations])].map((ref) => reconcile(ref, request)));
                }
            } else if (type !== "TEST" && app_user_id) {
                await reconcile(app_user_id, request);
                await recordRevenueCatEvent(parsed.data.event, env ?? await readRequestHomeEnv(request));
            }
        } catch (error) {
            if (!isProviderError(error)) throw error;
            log({ module: "billing", level: "warn" }, `RevenueCat webhook reconcile deferred: ${error.message}`);
            return reply.code(502).send({ error: "provider_unavailable" });
        }
        return reply.send({ ok: true });
    });
}

/**
 * `POST /v1/billing/polar`. Unauthenticated apart from the Standard Webhooks signature, which is
 * computed over the exact bytes Polar sent, so this route alone parses its body as a raw string
 * (an encapsulated Fastify scope; every other route keeps the JSON parser). The event only names
 * the `ref`; state comes from re-reading Polar. A failed read answers 502 so Polar redelivers.
 */
function registerPolarWebhookRoute(app: FastifyInstance, deps: Readonly<{
    env?: NodeJS.ProcessEnv;
    secret: string;
    reconcile: BillingReconcile;
    reconcileTeam: BillingReconcile;
    readOrder: (id: string) => Promise<PolarOrder>;
}>): void {
    app.register(async (scope) => {
        scope.removeContentTypeParser("application/json");
        scope.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => done(null, body));

        scope.post("/v1/billing/polar", async (request, reply) => {
            const rawBody = typeof request.body === "string" ? request.body : "";
            const verified = verifyPolarWebhookSignature({
                secret: deps.secret,
                rawBody,
                webhookId: readHeader(request.headers["webhook-id"]),
                webhookTimestamp: readHeader(request.headers["webhook-timestamp"]),
                webhookSignature: readHeader(request.headers["webhook-signature"]),
            });
            if (!verified) return reply.code(403).send({ error: "invalid_signature" });

            let envelope: z.infer<typeof PolarWebhookEnvelopeSchema>;
            try {
                envelope = PolarWebhookEnvelopeSchema.parse(JSON.parse(rawBody));
            } catch {
                return reply.code(400).send({ error: "invalid_payload" });
            }
            const isSubscription = envelope.type.startsWith("subscription.");
            const isDispute = envelope.type === "dispute.created" || envelope.type === "dispute.updated";
            const isRefund = envelope.type === 'refund.created' || envelope.type === 'refund.updated';
            let teamId = envelope.data.metadata?.team_id;
            let ref = typeof teamId === 'string' ? teamId : envelope.data.metadata?.reference_id;
            const relevant = isSubscription || envelope.type.startsWith('order.') || isRefund;
            if (!isDispute && !relevant) return reply.code(202).send({ ok: true });
            const refund = isRefund ? PolarRefundSchema.safeParse(envelope.data) : null;
            if (refund && !refund.success) return reply.code(400).send({ error: 'invalid_payload' });
            const dispute = isDispute ? PolarDisputeWebhookSchema.safeParse(envelope.data) : null;
            if (dispute && !dispute.success) return reply.code(400).send({ error: 'invalid_payload' });

            try {
                let order: PolarOrder | null = null;
                if (isDispute || isRefund) {
                    const orderId = refund?.success ? refund.data.order_id : envelope.data.order_id;
                    if (typeof orderId !== 'string') return reply.code(202).send({ ok: true });
                    // A dispute has no order metadata. Resolve its current order instead of trusting event claims.
                    order = await deps.readOrder(orderId);
                    ref = order.metadata?.reference_id;
                    teamId = order.metadata?.team_id;
                    if (typeof teamId === 'string') ref = teamId;
                    else if (typeof ref !== 'string' || order.customer?.external_id !== ref) return reply.code(202).send({ ok: true });
                }
                if (typeof ref !== "string") return reply.code(202).send({ ok: true });
                await (typeof teamId === 'string' ? deps.reconcileTeam : deps.reconcile)(ref, request);
                if (refund?.success && order) await recordVerifiedPolarRefund(order, refund.data,
                    envelope.type as 'refund.created' | 'refund.updated',
                    deps.env ?? await readRequestHomeEnv(request));
                if (dispute?.success && order) await recordVerifiedPolarDispute(order, dispute.data,
                    deps.env ?? await readRequestHomeEnv(request));
            } catch (error) {
                if (isProviderError(error)) {
                    log({ module: "billing", level: "warn" }, `Polar webhook reconcile deferred: ${error.message}`);
                    return reply.code(502).send({ error: "provider_unavailable" });
                }
                throw error;
            }
            return reply.code(200).send({ ok: true });
        });
    });
}
