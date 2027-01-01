import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod/mini";

import {
    NATIVE_REFERRAL_OFFER_PATH, NativeReferralOfferInputV1Schema, NativeReferralOfferV1Schema,
    CUSTOMER_REFERRAL_CLAIM_PATH, CUSTOMER_REFERRAL_LINK_PARAM, CUSTOMER_REFERRAL_LINK_PATH,
    CustomerReferralClaimInputV1Schema, CustomerReferralClaimResultV1Schema, CustomerReferralLinkV1Schema,
    CustomerReferralAlreadyAttributedV1Schema, CustomerReferralProviderUnavailableV1Schema, CustomerReferralUnavailableV1Schema,
    BillingRefreshInputV1Schema, BillingRefreshResultV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';
import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { registerSupporterDiscordLinks, registerSupporterGitHubStart } from "@/app/supporter/supporterLinks";
import { registerSupporterPerkRoutes } from "@/app/supporter/supporterPerks";
import { registerStarAskRoutes } from "@/app/supporter/starAsk";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { inReadSnapshot } from "@/storage/inTx";
import { log } from "@/utils/logging/log";

import { createPolarClient, PolarDisputeWebhookSchema, PolarRefundSchema, PolarRequestError, teamCustomerId, type PolarClient, type PolarOrder } from "./polarClient";
import { verifyPolarWebhookSignature } from "./polarWebhookSignature";
import { readBillingConfig } from "./readBillingConfig";
import { isBillingRef, reconcileBillingForRef } from "./reconcileBilling";
import { polarCheckoutUnavailable, readPolarCheckoutForCustomer, type PaidPolarCheckout } from "./polarCheckoutReceipt";
import { reconcileTeamBilling } from "./reconcileTeamBilling";
import type { PolarPaidOrderNotice } from "@/app/voice/voicePacksConfig";
import { createRevenueCatClient, isRevenueCatRefund, readRevenueCatSupporterRefund, RevenueCatRequestError, RevenueCatWebhookEventSchema, type RevenueCatClient, type RevenueCatSupporterRefund } from "./revenueCatClient";
import { registerSupporterRoutes } from "./registerSupporterRoutes";
import { qualifyTeamBillingOwnerInTx, registerTeamBillingRoutes } from "./registerTeamBillingRoutes";
import { registerPolarSessions } from "./registerPolarSessions";
import { registerAlwaysOnAddOnRoutes } from "./registerAlwaysOnAddOnRoutes";
import {
    recordRevenueCatEvent, recordVerifiedPolarDispute, recordVerifiedPolarRefund, type RevenueCatSubscriptionIdentity,
} from './revenueLedger';
import { claimReferralCode, issueCustomerReferralCode } from './accountReferralAttribution';
import { AffonsoReferralUnavailableError, createAffonsoReferralValidator } from './affonsoReferral';
import { readNativeReferralOffers, resolveAppleReferralReward, resolveNativeReferralOffer } from './nativeReferralOffers';
import { hasCustomerReferralPrice, readNewPayingCustomerStatus } from './customerReferralEligibility';
import { readPolarAccountPlanSubscription } from './accountPlanSubscription';
import {
    removeRevokedPolarReferralCredits, schedulePlayReferralCredits, schedulePolarReferralCreditsForRenewal,
} from './customerReferralRewards';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import { PresentUserRequiredResponseSchema, requireOwnSignIn, requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { DEFAULT_PLAN_RETURN_URL } from '@/app/plans/planReturnUrl';

const PolarWebhookEnvelopeSchema = z.object({
    type: z.string(),
    timestamp: z.optional(z.iso.datetime({ offset: true })),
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
    const verifyAffiliate = config.affonsoApiKey ? createAffonsoReferralValidator(config.affonsoApiKey, deps.fetchImpl) : undefined;
    registerStarAskRoutes(app, env);
    registerSupporterRoutes(app, { billingConfigured: config.billingReference === "account", fetchImpl: deps.fetchImpl });
    registerSupporterDiscordLinks(app, env);
    if (config.billingReference !== "account") return;
    const referralPlans = (homeEnv: NodeJS.ProcessEnv) => {
        if (!isServerFeatureEnabledForRequest('plans', homeEnv)) return null;
        const table = resolveLimitTable(homeEnv);
        return table.ok ? table.config : null;
    };
    const nativeReferralOffers = readNativeReferralOffers(env);
    app.post(NATIVE_REFERRAL_OFFER_PATH, {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: NativeReferralOfferInputV1Schema,
            response: {
                200: NativeReferralOfferV1Schema,
                403: PresentUserRequiredResponseSchema,
                409: z.object({ error: z.literal('polar_subscription_active') }),
                503: CustomerReferralProviderUnavailableV1Schema,
            },
        },
    }, async (request, reply) => {
        reply.header('cache-control', 'no-store');
        const homeEnv = deps.env ?? await readRequestHomeEnv(request);
        const plans = referralPlans(homeEnv);
        if (!plans || !revenueCat) return reply.send({ kind: 'none' });
        try {
            if (!('purpose' in request.body) && polar) {
                const payer = await readPolarAccountPlanSubscription(polar, request.userId, plans, homeEnv);
                if (payer.status !== 'none') return reply.code(409).send({ error: 'polar_subscription_active' });
            }
            if (!nativeReferralOffers) return reply.send({ kind: 'none' });
            const input = { accountId: request.userId, plans, catalog: nativeReferralOffers, revenueCat };
            if ('purpose' in request.body) return reply.send(await resolveAppleReferralReward(input));
            if (!polar) return reply.send({ kind: 'none' });
            return reply.send(await resolveNativeReferralOffer({ ...request.body, ...input, polar }));
        } catch (error) {
            if (isProviderError(error)) return reply.code(503).send({ error: 'provider_unavailable' });
            throw error;
        }
    });
    app.post(CUSTOMER_REFERRAL_LINK_PATH, {
        preHandler: [app.authenticate],
        config: { allowApiToken: true },
        schema: { response: { 200: CustomerReferralLinkV1Schema, 404: CustomerReferralUnavailableV1Schema } },
    }, async (request, reply) => {
        if (!polar || !hasCustomerReferralPrice(referralPlans(deps.env ?? await readRequestHomeEnv(request)))) return reply.code(404).send({ error: 'referral_unavailable' });
        const code = await issueCustomerReferralCode(request.userId);
        if (!code) return reply.code(404).send({ error: 'referral_unavailable' });
        const url = new URL(DEFAULT_PLAN_RETURN_URL);
        url.searchParams.set(CUSTOMER_REFERRAL_LINK_PARAM, code);
        return reply.header('cache-control', 'no-store').send({ code, url: url.href });
    });
    app.post(CUSTOMER_REFERRAL_CLAIM_PATH, {
        preHandler: [app.authenticate, requireOwnSignIn],
        schema: {
            body: CustomerReferralClaimInputV1Schema,
            response: {
                200: CustomerReferralClaimResultV1Schema,
                403: PresentUserRequiredResponseSchema,
                404: CustomerReferralUnavailableV1Schema,
                409: CustomerReferralAlreadyAttributedV1Schema,
                503: CustomerReferralProviderUnavailableV1Schema,
            },
        },
    }, async (request, reply) => {
        try {
            const result = await claimReferralCode(request.userId, request.body.referralCode, {
                isNewPayingCustomer: async () => {
                    const plans = referralPlans(deps.env ?? await readRequestHomeEnv(request));
                    return polar !== null && plans !== null
                        && await readNewPayingCustomerStatus(polar, request.userId, plans) === 'new';
                },
                verifyAffiliate,
            });
            if (result === 'unavailable') return reply.code(404).send({ error: 'referral_unavailable' });
            if (result === 'already_attributed') return reply.code(409).send({ error: 'referral_already_attributed' });
            return reply.send({ ok: true });
        } catch (error) {
            if (error instanceof AffonsoReferralUnavailableError || error instanceof PolarRequestError) {
                return reply.code(503).send({ error: 'provider_unavailable' });
            }
            throw error;
        }
    });
    registerSupporterPerkRoutes(app, env);
    registerSupporterGitHubStart(app, env);

    const reconcile: BillingReconcile = async (ref, request, options) =>
        await reconcileBillingForRef(ref, {
            polar, revenueCat, supporterRefund: options?.supporterRefund, storeReceiptCorrected: options?.storeReceiptCorrected,
            correctionSubscription: options?.correctionSubscription, env: deps.env ?? await readRequestHomeEnv(request),
            markUnverifiedOnProviderError: options?.markUnverifiedOnProviderError,
        }, options?.transferFrom);

    registerPolarSessions(app, deps.env, polar, async (accountId, request, markUnverifiedOnProviderError) => {
        try {
            await reconcile(accountId, request, { markUnverifiedOnProviderError });
        } catch (error) {
            // A failed readback leaves the billing change to be verified later.
            log({ module: "billing", level: isProviderError(error) ? "warn" : "error" }, "Plan change verification deferred",
                error instanceof Error ? error.name : "Error");
        }
    });
    if (polar) registerTeamBillingRoutes(app, {
        env: deps.env, polar, customerReferralPolar: polar, canVerifyCheckout: Boolean(config.polar?.webhookSecret),
    });
    if (polar && config.polar?.webhookSecret) {
        registerAlwaysOnAddOnRoutes(app, { env: deps.env, polar });
        registerPolarWebhookRoute(app as unknown as FastifyInstance, {
            env: deps.env,
            secret: config.polar.webhookSecret,
            readOrder: polar.getOrder,
            removeRevokedReferralCredits: (orderId) => removeRevokedPolarReferralCredits(polar, [orderId]),
            reconcile: async (ref, request, paidCheckout, paidOrder) => await reconcileBillingForRef(ref, {
                polar, revenueCat, env: deps.env ?? await readRequestHomeEnv(request), paidCheckout, paidOrder,
            }),
            readCheckout: (ref, checkoutId) => readPolarCheckoutForCustomer(polar, ref, checkoutId),
            reconcileTeam: async (teamId, request) =>
                await reconcileTeamBilling(teamId, { polar, revenueCat, env: deps.env ?? await readRequestHomeEnv(request) }),
        });
    }
    if (config.revenueCat?.webhookAuth) {
        registerRevenueCatWebhookRoute(app, config.revenueCat.webhookAuth, reconcile, { polar, revenueCat, env: deps.env });
    }

    // Check again on Cloud, with an optional receipt for the exact authorized hosted checkout.
    app.post("/v1/billing/refresh", {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "billing.refresh") },
        schema: {
            body: z.nullish(BillingRefreshInputV1Schema),
            response: {
                200: BillingRefreshResultV1Schema,
                502: z.object({ error: z.literal("provider_unavailable") }),
            },
        },
    }, async (request, reply) => {
        try {
            const { checkoutId, teamId } = request.body ?? {};
            const homeEnv = deps.env ?? await readRequestHomeEnv(request);
            if (teamId) {
                if (!polar || !isServerFeatureEnabledForRequest('plans', homeEnv)) {
                    return reply.send({ ok: true, checkoutReceipt: polarCheckoutUnavailable });
                }
                const qualification = await inReadSnapshot(tx => qualifyTeamBillingOwnerInTx(tx, {
                    teamId, actorAccountId: request.userId,
                    authentication: readTeamOperationAuthenticationFromRequest(request, homeEnv),
                }));
                if (!qualification.ok) return reply.send({ ok: true, checkoutReceipt: polarCheckoutUnavailable });
                if (!checkoutId) {
                    await reconcileTeamBilling(teamId, { env: homeEnv, polar, revenueCat });
                    return reply.send({ ok: true });
                }
                const checkout = await readPolarCheckoutForCustomer(polar, teamCustomerId(teamId), checkoutId);
                if (checkout.status !== "paid") return reply.send({ ok: true, checkoutReceipt: checkout });
                const receipt = await reconcileTeamBilling(teamId, { env: homeEnv, polar, revenueCat, paidCheckout: checkout });
                return reply.send({ ok: true, ...(receipt ?? { checkoutReceipt: { status: "pending" } }) });
            }
            const checkout = checkoutId ? await readPolarCheckoutForCustomer(polar, request.userId, checkoutId) : undefined;
            // Only a paid checkout has anything to settle, as for a Team; Check again (no checkoutId) still reconciles.
            if (checkout && checkout.status !== "paid") return reply.send({ ok: true, checkoutReceipt: checkout });
            const result = await reconcileBillingForRef(request.userId, {
                polar, revenueCat, env: homeEnv,
                ...(checkout ? { paidCheckout: checkout, returnCheckoutReceiptWhileVaultRevocationPending: true } : {}),
            });
            return reply.send({
                ok: true,
                ...(checkout ? {
                    checkoutReceipt: result.checkoutReceipt ?? { status: "pending" },
                    backupVaultCheckoutEnded: result.backupVaultCheckoutEnded,
                } : {}),
            });
        } catch (error) {
            if (isProviderError(error)) return reply.code(502).send({ error: "provider_unavailable" });
            throw error;
        }
    });
}

type BillingReconcile = (ref: string, request: object, options?: Readonly<{
    transferFrom?: readonly string[];
    supporterRefund?: RevenueCatSupporterRefund;
    storeReceiptCorrected?: boolean;
    correctionSubscription?: RevenueCatSubscriptionIdentity;
    markUnverifiedOnProviderError?: boolean;
}>) => ReturnType<typeof reconcileBillingForRef>;

/** RevenueCat sends a configured Authorization header with the event. */
function registerRevenueCatWebhookRoute(
    app: Fastify, authorization: string, reconcile: BillingReconcile,
    deps: Readonly<{ polar: PolarClient | null; revenueCat: RevenueCatClient | null; env?: NodeJS.ProcessEnv }>,
): void {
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
                    const result = await reconcile(destination, request, { transferFrom: sources });
                    if (result.transferReceiptPending) return reply.code(502).send({ error: "provider_unavailable" });
                } else {
                    await Promise.all([...new Set([...sources, ...destinations])].map((ref) => reconcile(ref, request)));
                }
            } else if (type !== "TEST" && app_user_id) {
                const { event } = parsed.data;
                const storeReceiptCorrected = isRevenueCatRefund(event) || type === "REFUND_REVERSED";
                const options = { supporterRefund: readRevenueCatSupporterRefund(event), storeReceiptCorrected };
                // The latest subscriber view may omit the corrected period. Settle the receipt before reconciling it.
                if (!storeReceiptCorrected) await reconcile(app_user_id, request, options);
                const env = deps.env ?? await readRequestHomeEnv(request);
                const effect = await recordRevenueCatEvent(event, env);
                if (effect?.kind === 'revoke') {
                    await removeRevokedPolarReferralCredits(deps.polar, [effect.orderId]);
                } else if (effect?.kind === 'schedule') {
                    const { recipient, config } = effect;
                    const referrers = new Map([[recipient.id, null]]);
                    if (recipient.source === 'polar' && deps.polar) {
                        await schedulePolarReferralCreditsForRenewal(deps.polar, config, referrers, env);
                    } else if (recipient.source === 'play' && deps.revenueCat) {
                        await schedulePlayReferralCredits(deps.revenueCat, config, referrers, new Date());
                    }
                }
                if (storeReceiptCorrected) {
                    const correction = effect?.correctionSubscription
                        ? { correctionSubscription: effect.correctionSubscription } : {};
                    await reconcile(app_user_id, request, { ...options, ...correction });
                }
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
    reconcile: (ref: string, request: object, paidCheckout?: PaidPolarCheckout, paidOrder?: PolarPaidOrderNotice) => Promise<unknown>;
    reconcileTeam: (ref: string, request: object) => ReturnType<typeof reconcileTeamBilling>;
    readCheckout: (ref: string, checkoutId: string) => ReturnType<typeof readPolarCheckoutForCustomer>;
    readOrder: (id: string) => Promise<PolarOrder>;
    removeRevokedReferralCredits: (orderId: string) => Promise<void>;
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
                    // Server-written metadata names the ref. Reconcile can complete ledger attribution
                    // once it proves the Polar customer.
                    order = await deps.readOrder(orderId);
                    ref = order.metadata?.reference_id;
                    teamId = order.metadata?.team_id;
                    if (typeof teamId === 'string') ref = teamId;
                }
                if (typeof ref !== "string") return reply.code(202).send({ ok: true });
                // Record verified losses before reconcile can qualify a credit using a stale paid invoice.
                if (order) {
                    const env = deps.env ?? await readRequestHomeEnv(request);
                    const revokedOrderId = refund?.success ? await recordVerifiedPolarRefund(order, refund.data,
                        envelope.type as 'refund.created' | 'refund.updated', env)
                        : dispute?.success ? await recordVerifiedPolarDispute(order, dispute.data, env) : undefined;
                    if (revokedOrderId) await deps.removeRevokedReferralCredits(revokedOrderId);
                }
                if (typeof teamId === 'string') {
                    await deps.reconcileTeam(ref, request);
                } else {
                    // An order's own checkout proves its payer when Polar reused a customer whose external ID names
                    // another Account, the same proof the receipt route uses, so the first event can settle it alone.
                    const checkoutId = !order && envelope.type.startsWith('order.') ? envelope.data.checkout_id : undefined;
                    const checkout = typeof checkoutId === 'string' ? await deps.readCheckout(ref, checkoutId) : undefined;
                    // Polar can deliver this event before its event list has it, and does not deliver it again.
                    const paidOrder = envelope.type === 'order.paid' && typeof envelope.data.id === 'string' && envelope.timestamp
                        ? { orderId: envelope.data.id, paidAt: new Date(envelope.timestamp) } : undefined;
                    await deps.reconcile(ref, request, checkout?.status === 'paid' ? checkout : undefined, paidOrder);
                }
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
