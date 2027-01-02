import type { PlanPriceV1, PlansConfigV1 } from "@happier-dev/protocol";
import { z } from "zod/mini";
import { normalizeVerifiedEmail } from "@happier-dev/protocol/auth/verifiedEmail";
import {
    ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH,
    AccountPlanSwitchEstimateV1Schema,
    BILLING_PLAN_CANCEL_PATH_V1,
    BILLING_PLAN_CHANGE_PATH_V1,
    BillingPlanCancelInputV1Schema,
    BillingPlanCancelResultV1Schema,
    BillingPlanChangeInputV1Schema,
    BillingPlanChangeResultV1Schema,
    BACKUP_VAULT_CHECKOUT_EMAIL_PATH,
    BACKUP_VAULT_CHECKOUT_RETURN_PARAM,
    BackupVaultCheckoutEmailV1Schema,
    BackupVaultCheckoutIdV1Schema,
    BillingCheckoutSessionV1Schema,
    PlanCapacityReachedV1Schema,
} from "@happier-dev/protocol/plans/accountPlanV1";
import { HOSTED_VOICE_PACK_OFFER_PREFIX_V1, hostedVoicePackOfferIdV1 } from "@happier-dev/protocol/voice/hostedVoice";

import type { Fastify } from "@/app/api/types";
import { PresentUserRequiredResponseSchema, refuseOtherComputerSignIn } from "@/app/api/utils/requirePresentUser";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { DEFAULT_PLAN_RETURN_URL, isWebPlanReturnUrl, parsePlanReturnUrl } from "@/app/plans/planReturnUrl";
import { backupVaultCheckoutOfferId, readBackupVaultCheckoutCatalog, readBackupVaultConfig, resolveBackupVaultTierByProductId, type BackupVaultConfig, type BackupVaultTier } from "@/app/plans/backupVaultConfig";
import { readAccountBackupVaultInTx } from "@/app/plans/accountPlanAddOns";
import { readAccountVerifiedMailboxInTx } from "@/app/auth/verifiedMailboxEvidence";
import { readPlansConfig } from "@/app/plans/plansConfig";
import { log } from "@/utils/logging/log";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { readHostedAccountLimitsInTx } from "@/app/plans/accountPlanEntitlement";
import { resolveHostedVoicePackOffers } from "@/app/voice/hostedVoiceQuota";
import { readVoicePacksConfig } from "@/app/voice/voicePacksConfig";
import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";

import { type createPolarClient, PolarChangeUnconfirmedError, PolarRequestError, type PolarSubscription, readPolarConfig } from "./polarClient";
import { readPolarCheckoutForCustomer } from "./polarCheckoutReceipt";
import { cancelPolarAccountPlanSubscription, changePolarAccountPlanSubscription, estimatePolarAccountPlanSwitch, switchPolarSubscriptionProduct, writePolarSubscriptionChange } from "./accountPlanSubscription";
import { readProviderPlanCandidatesInTx } from "./providerPlanCandidates";
import { isIdentifiedLiveBackupVaultSubscription, isPossibleActiveBackupVaultSubscription, readLiveBackupVaultTier, selectPolarAccountPlanSubscription } from "./polarProductFacts";
import { resolvePolarSupporterProduct } from "./supporterCheckout";
import { readAccountReferral } from './accountReferralAttribution';
import { preparePolarCustomerReferralCredit, readPolarCustomerReferralCredit } from './customerReferralRewards';
import { materializePolarCustomerFirstMonthDiscount, readPolarCustomerFirstMonthDiscount } from './customerReferralEligibility';
import { isLiveProductionStorePlan, isPolarAccountPlanInterval, isStoreRenewalUnresolved } from "./billingFacts";

import { isNewAccountSubscriberIntake, readSubscriberIntakeInTx } from "./subscriberIntake";

const checkoutRequest = z.strictObject({
    product: z.string().check(z.minLength(1)),
    amountCents: z.optional(z.int().check(z.positive())),
    returnUrl: z.optional(z.string()),
});
const billingSessionResponse = {
    200: z.object({ url: z.url({ protocol: /^https$/ }) }),
    403: PresentUserRequiredResponseSchema,
    503: z.object({ error: z.literal("provider_unavailable") }),
};

function resolveCheckoutProduct(config: PlansConfigV1, product: string) {
    if (product === "supporter:monthly" || product === "supporter_monthly") {
        return { ...resolvePolarSupporterProduct(config.supporter, "monthly"), isPlan: false };
    }
    if (product === "supporter:once" || product === "supporter_once") {
        return { ...resolvePolarSupporterProduct(config.supporter, "once"), isPlan: false };
    }
    return resolvePolarPlanPrice(config, product);
}

function resolvePolarPlanPrice(config: PlansConfigV1, product: string) {
    const selector = product === "plus" || product === "pro" ? `plan:${product}:month` : product;
    const match = /^plan:(.+):([^:]+)$/.exec(selector);
    const plan = match && isPolarAccountPlanInterval(match[1], match[2])
        ? config.plans.find(({ id }) => id === match[1]) : undefined;
    const price = plan?.prices.find(({ interval }) => interval === match?.[2]);
    return { productId: price?.polarProductId, isPlan: Boolean(plan), price, plan };
}

async function readPlanCheckoutDiscount(
    polar: ReturnType<typeof createPolarClient>, config: PlansConfigV1, accountId: string,
    price: PlanPriceV1, productId: string, destination: URL | null,
    subscriptions?: readonly PolarSubscription[],
) {
    const affonsoReferral = destination && isWebPlanReturnUrl(destination) ? await readAccountReferral(accountId) : null;
    if (affonsoReferral) return { kind: 'affiliate', affonsoReferral } as const;
    if (price.interval !== 'month') return null;
    if (destination) {
        const friend = await readPolarCustomerFirstMonthDiscount(polar, config, {
            accountId, productId, amountMinor: price.amountMinor, currency: price.currency,
        }, subscriptions);
        if (friend) return { kind: 'friend', friend } as const;
    }
    const credit = await readPolarCustomerReferralCredit(accountId, productId, config);
    return credit ? { kind: 'credit', credit } as const : null;
}

async function readPlanCheckoutPrice(
    polar: ReturnType<typeof createPolarClient>, config: PlansConfigV1, accountId: string,
    price: PlanPriceV1, productId: string, destination: URL,
) {
    const discount = await readPlanCheckoutDiscount(polar, config, accountId, price, productId, destination);
    if (!discount || discount.kind === 'affiliate') return null;
    const firstCharge = (discountMinor: number) => ({
        amountMinor: Math.max(0, price.amountMinor - discountMinor), currency: price.currency.toLowerCase(),
    });
    if (discount.kind === 'friend') {
        return discount.friend.kind === 'eligible' ? firstCharge(discount.friend.key.amountMinor)
            : { friendDiscountAtCheckout: true } as const;
    }
    const amount = discount.credit.kind === 'available' ? discount.credit.amountMinor
        : await polar.getReferralDiscountAmount(discount.credit.discountId, productId);
    return amount === null ? null : firstCharge(amount);
}

async function readStorePlanCheckoutBlock(accountId: string, now: Date) {
    return inReadSnapshot(async tx => {
        const { candidates, hasSnapshot } = await readProviderPlanCandidatesInTx(tx, accountId, now);
        const active = candidates.find(candidate => isLiveProductionStorePlan(candidate, now));
        if (active) return { error: "store_subscription_active", store: active.source === "play" ? "play_store" : "app_store" } as const;
        const unavailable = { error: "provider_unavailable" } as const;
        if (candidates.some(candidate => isStoreRenewalUnresolved(candidate, now))) return unavailable;
        if (!hasSnapshot) return null;
        // A pre-upgrade snapshot could omit a late renewal still recorded on the Account.
        const account = await tx.account.findUnique({
            where: { id: accountId }, select: { planSource: true, planEndsAt: true, planRenews: true },
        });
        return account?.planSource && isStoreRenewalUnresolved({
            source: account.planSource, endsAt: account.planEndsAt, renews: account.planRenews,
        }, now) ? unavailable : null;
    });
}

/** Find the one live contract both checkout and plan change must respect. */
async function readBackupVaultSubscription(
    polar: ReturnType<typeof createPolarClient>,
    accountId: string,
    config: BackupVaultConfig,
) {
    const subscriptions = await polar.listSubscriptionsForRef(accountId);
    if (subscriptions.length === 0) return { status: "none" } as const;
    const previous = await inReadSnapshot(tx => readAccountBackupVaultInTx(tx, accountId, config), { singleStatementRead: true });
    const matches = subscriptions.filter(subscription => previous
        ? isPossibleActiveBackupVaultSubscription(subscription, config, previous)
        : isIdentifiedLiveBackupVaultSubscription(subscription, config));
    if (matches.length === 0) return { status: "none" } as const;
    const [existing, duplicate] = matches;
    if (!existing || duplicate) return { status: "unavailable" } as const;
    const current = readLiveBackupVaultTier(config, existing);
    if (!current) return { status: "unavailable" } as const;
    return { status: "single", subscription: existing, tier: current.tier, pendingTier: current.pendingTier } as const;
}

function readVaultOffer(env: NodeJS.ProcessEnv, offerId: string) {
    const vault = readBackupVaultCheckoutCatalog(env);
    if (!vault.ok) return { status: "unavailable" } as const;
    const config = vault.config;
    const tier = config?.tiers.find(tier => offerId === backupVaultCheckoutOfferId(tier));
    return config && tier ? { status: "offered", config, tier } as const : { status: "none" } as const;
}

function makeAccountSubscriberAdmission(
    env: NodeJS.ProcessEnv | undefined,
    planId: string,
    productId: string,
) {
    return (currentPlanId: string | undefined) => inReadSnapshot(async tx => {
        const effective = readPlansConfig(await readHomeEffectiveEnv({ env, tx }));
        if (!effective.ok || !effective.config) throw new PolarRequestError("Plan intake policy unavailable", null);
        const currentOffer = effective.config.plans.find(plan => plan.id === planId);
        if (!currentOffer?.prices.some(price => price.polarProductId === productId)) {
            throw new PolarRequestError("Plan offer changed during admission", null);
        }
        if (!isNewAccountSubscriberIntake(effective.config.plans, planId, currentPlanId)) return true;
        const availability = await readSubscriberIntakeInTx(tx, [{
            kind: "account", planId, cap: currentOffer.maxActiveSubscribers,
        }], new Date());
        return availability.account(planId) !== true;
    });
}

export function registerPolarSessions(
    app: Fastify,
    env: NodeJS.ProcessEnv | undefined,
    polar: ReturnType<typeof createPolarClient> | null,
    reconcilePlanChange: (accountId: string, request: object, markUnverifiedOnProviderError?: boolean) => Promise<void>,
): void {
    app.post("/v1/billing/portal", {
        preHandler: [app.authenticate, refuseOtherComputerSignIn],
        schema: { response: {
            ...billingSessionResponse,
            404: z.object({ error: z.literal("customer_not_found") }),
        } },
    }, async (request, reply) => {
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        try {
            const url = await polar.createCustomerSession(request.userId);
            return reply.header("cache-control", "no-store").send({ url });
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            if (error.status === 404) return reply.code(404).send({ error: "customer_not_found" });
            log({ module: "billing", level: "warn" }, `Polar portal session failed: ${error.message}`);
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });

    app.get(BACKUP_VAULT_CHECKOUT_EMAIL_PATH, {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ checkoutId: BackupVaultCheckoutIdV1Schema }),
            response: {
                200: BackupVaultCheckoutEmailV1Schema,
                404: z.object({ error: z.literal("checkout_unavailable") }),
                503: billingSessionResponse[503],
            },
        },
    }, async (request, reply) => {
        reply.header("cache-control", "no-store");
        const unavailable = () => reply.code(404).send({ error: "checkout_unavailable" });
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        if (await readAccountVerifiedMailboxInTx(db, request.userId)) return unavailable();
        const vault = readBackupVaultConfig(env ?? await readRequestHomeEnv(request));
        if (!vault.ok) return reply.code(503).send({ error: "provider_unavailable" });
        if (!vault.config) return unavailable();
        try {
            const receipt = await readPolarCheckoutForCustomer(polar, request.userId, request.params.checkoutId);
            if (receipt.status !== "paid" || !resolveBackupVaultTierByProductId(vault.config, receipt.productId)) return unavailable();
            const email = normalizeVerifiedEmail(receipt.email ?? "");
            return email ? reply.send({ email: email.address }) : unavailable();
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: "billing", level: "warn" }, "Polar checkout receipt unavailable");
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });

    app.get(ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, {
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({ product: checkoutRequest.shape.product, checkoutReturnUrl: checkoutRequest.shape.returnUrl }),
            response: {
                200: AccountPlanSwitchEstimateV1Schema,
                409: z.object({ error: z.literal("polar_subscription_active") }),
                503: billingSessionResponse[503],
            },
        },
    }, async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        const requestEnv = env ?? await readRequestHomeEnv(request);
        const config = readPlansConfig(requestEnv);
        if (!config.ok) return reply.code(503).send({ error: "provider_unavailable" });
        const { checkoutReturnUrl, product } = request.query;
        const empty = checkoutReturnUrl === undefined ? { estimate: null } : { estimate: null, checkout: null };
        if (!config.config) return reply.send(empty);
        const { price } = resolvePolarPlanPrice(config.config, product);
        const now = new Date();
        if (!price?.polarProductId) return reply.send(empty);
        const storeBlock = await readStorePlanCheckoutBlock(request.userId, now);
        if (storeBlock?.error === "provider_unavailable") return reply.code(503).send(storeBlock);
        if (storeBlock) return reply.send(empty);
        try {
            if (checkoutReturnUrl !== undefined) {
                const destination = parsePlanReturnUrl(checkoutReturnUrl);
                if (!destination || price.interval !== 'month' || !isServerFeatureEnabledForRequest('plans', requestEnv)) return reply.send(empty);
                const checkout = await readPlanCheckoutPrice(polar, config.config, request.userId, price, price.polarProductId, destination);
                return reply.send({ estimate: null, checkout });
            }
            const result = await estimatePolarAccountPlanSwitch(polar, request.userId, config.config, price, now, requestEnv);
            return "error" in result ? reply.code(409).send(result) : reply.send(result);
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: "billing", level: "warn" }, checkoutReturnUrl === undefined
                ? "Polar plan switch estimate unavailable" : "Polar plan checkout estimate unavailable");
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });

    app.post(BILLING_PLAN_CHANGE_PATH_V1, {
        preHandler: [app.authenticate, refuseOtherComputerSignIn],
        schema: {
            body: BillingPlanChangeInputV1Schema,
            response: {
                200: BillingPlanChangeResultV1Schema,
                402: z.object({ error: z.literal("payment_failed") }),
                403: PresentUserRequiredResponseSchema,
                404: z.object({ error: z.literal("plan_change_unavailable") }),
                409: z.union([
                    z.object({ error: z.literal("store_subscription_active"), store: z.enum(["app_store", "play_store"]) }),
                    z.object({ error: z.literal("polar_subscription_active") }),
                    z.object({ error: z.enum(["plan_ending", "plan_changed"]) }),
                    PlanCapacityReachedV1Schema,
                ]),
                503: z.object({ error: z.enum(["provider_unavailable", "plan_change_unconfirmed"]) }),
            },
        },
    }, async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        const unavailable = () => reply.code(404).send({ error: "plan_change_unavailable" });
        const requestEnv = env ?? await readRequestHomeEnv(request);
        const { offerId, interval = "month", intervalChange, renewalShown, reviewedSource, vaultSubscriptionId } = request.body;
        const changedPlan = async (error: "plan_changed" | "plan_ending") => {
            await reconcilePlanChange(request.userId, request);
            return reply.code(409).send({ error });
        };
        // Polar holds the change; a failed re-read is logged there, settled by the next one, and never reported as a failed change.
        const settled = async (status: "changed" | "unchanged", vaultChange?: "resumed" | "scheduled") => {
            await reconcilePlanChange(request.userId, request, status === "changed");
            return reply.send({ status, ...(vaultChange && { vaultChange }) });
        };
        if (!isServerFeatureEnabledForRequest("plans", requestEnv)) return unavailable();
        try {
            if (offerId.startsWith("backup_vault:")) {
                if (interval !== "month" || intervalChange === "reviewed") return unavailable();
                const keeps = intervalChange === "keep";
                const vault = readVaultOffer(requestEnv, offerId);
                if (vault.status === "unavailable") return reply.code(503).send({ error: "provider_unavailable" });
                if (vault.status === "none") return unavailable();
                const existing = await readBackupVaultSubscription(polar, request.userId, vault.config);
                if (existing.status === "unavailable") return reply.code(503).send({ error: "provider_unavailable" });
                if (existing.status === "none") {
                    return keeps || vaultSubscriptionId !== undefined ? await changedPlan("plan_changed") : unavailable();
                }
                if (vaultSubscriptionId !== undefined && existing.subscription.id !== vaultSubscriptionId) {
                    return await changedPlan("plan_changed");
                }
                const smaller = vault.tier.storageBytes < existing.tier.storageBytes;
                const ending = existing.subscription.cancel_at_period_end === true;
                if (ending && (keeps || renewalShown !== true)) return await changedPlan("plan_ending");
                const holdsSize = existing.tier.id === vault.tier.id;
                if (keeps && !holdsSize) return await changedPlan("plan_changed");
                const keepsScheduledSize = !keeps && smaller && existing.pendingTier?.id === vault.tier.id;
                if (holdsSize || keepsScheduledSize) {
                    const clearsPending = holdsSize && Boolean(existing.pendingTier);
                    if (clearsPending) {
                        await writePolarSubscriptionChange(() => polar.clearPendingSubscriptionUpdate(existing.subscription.id));
                    }
                    if (ending) {
                        await writePolarSubscriptionChange(() => polar.resumeSubscription(existing.subscription.id));
                        return await settled("changed", "resumed");
                    }
                    return await settled(clearsPending ? "changed" : "unchanged");
                }
                await switchPolarSubscriptionProduct(polar, request.userId, existing.subscription, vault.tier.polarProductId,
                    smaller ? "next_period" : "invoice");
                return await settled("changed", smaller ? "scheduled" : undefined);
            }
            const config = readPlansConfig(requestEnv);
            if (!config.ok) return reply.code(503).send({ error: "provider_unavailable" });
            if (!config.config) return unavailable();
            const { plan, productId } = resolvePolarPlanPrice(config.config, `plan:${offerId}:${interval}`);
            if (!plan || !productId) return unavailable();
            const storeBlock = await readStorePlanCheckoutBlock(request.userId, new Date());
            if (storeBlock?.error === "provider_unavailable") return reply.code(503).send(storeBlock);
            if (storeBlock) return reply.code(409).send(storeBlock);
            const result = await changePolarAccountPlanSubscription(polar, request.userId, config.config, productId, requestEnv,
                { intervalChange, reviewedSource, mayRenew: renewalShown === true, admitIntake: makeAccountSubscriberAdmission(env, plan.id, productId) });
            switch (result.status) {
                case "none": return unavailable();
                case "interval_review_required":
                    await reconcilePlanChange(request.userId, request);
                    return unavailable();
                case "plan_changed": return await changedPlan("plan_changed");
                case "renewal_not_agreed": return await changedPlan("plan_ending");
                case "ambiguous": return reply.code(503).send({ error: "provider_unavailable" });
                case "unrecognized": return reply.code(409).send({ error: "polar_subscription_active" });
                case "capacity_reached": return reply.code(409).send({ error: "plan_capacity_reached" });
                case "changed":
                case "unchanged": return await settled(result.status);
            }
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            if (error.status === 402) return reply.code(402).send({ error: "payment_failed" });
            log({ module: "billing", level: "warn" }, "Polar plan change failed");
            if (error instanceof PolarChangeUnconfirmedError) {
                await reconcilePlanChange(request.userId, request, true);
                return reply.code(503).send({ error: "plan_change_unconfirmed" });
            }
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });

    // Ends only the subscription the person was shown, among the signed-in Account's own: the signed-in portal
    // cannot open for a second Account that paid with an email Polar already binds to another one.
    app.post(BILLING_PLAN_CANCEL_PATH_V1, {
        preHandler: [app.authenticate, refuseOtherComputerSignIn],
        schema: {
            body: BillingPlanCancelInputV1Schema,
            response: {
                200: BillingPlanCancelResultV1Schema,
                403: PresentUserRequiredResponseSchema,
                404: z.object({ error: z.literal("plan_cancel_unavailable") }),
                409: z.object({ error: z.literal("polar_subscription_active") }),
                503: billingSessionResponse[503],
            },
        },
    }, async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        const requestEnv = env ?? await readRequestHomeEnv(request);
        const config = readPlansConfig(requestEnv);
        if (!config.ok) return reply.code(503).send({ error: "provider_unavailable" });
        if (!config.config) return reply.code(404).send({ error: "plan_cancel_unavailable" });
        try {
            const result = await cancelPolarAccountPlanSubscription(polar, request.userId, config.config, "period_end", requestEnv, request.body);
            switch (result.status) {
                case "none":
                case "replaced":
                    // The person was shown a subscription that is gone: their next read shows what runs now.
                    await reconcilePlanChange(request.userId, request);
                    return reply.code(404).send({ error: "plan_cancel_unavailable" });
                case "ambiguous":
                case "unrecognized": return reply.code(409).send({ error: "polar_subscription_active" });
                case "revoked":
                case "scheduled":
                    // Keep the paid floor and withhold verification if the provider read fails.
                    await reconcilePlanChange(request.userId, request, true);
                    return reply.send({ status: "scheduled" });
            }
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            if (error instanceof PolarChangeUnconfirmedError) await reconcilePlanChange(request.userId, request, true);
            log({ module: "billing", level: "warn" }, "Polar plan cancellation failed");
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });

    app.post("/v1/billing/checkout", {
        preHandler: [app.authenticate, refuseOtherComputerSignIn],
        schema: { body: checkoutRequest, response: {
            ...billingSessionResponse,
            200: BillingCheckoutSessionV1Schema,
            400: z.object({
                error: z.string(),
                code: z.optional(z.string()),
                message: z.optional(z.string()),
                statusCode: z.optional(z.number()),
            }),
            404: z.object({ error: z.literal("checkout_unavailable") }),
            409: z.union([
                z.object({ error: z.literal("store_subscription_active"), store: z.enum(["app_store", "play_store"]) }),
                z.object({ error: z.literal("polar_subscription_active") }),
                PlanCapacityReachedV1Schema,
            ]),
        } },
    }, async (request, reply) => {
        const requestEnv = env ?? await readRequestHomeEnv(request);
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        const { product, amountCents, returnUrl } = request.body;
        const destination = parsePlanReturnUrl(returnUrl ?? DEFAULT_PLAN_RETURN_URL);
        if (!destination) return reply.code(400).send({ error: "invalid_return_url" });
        const isWebDestination = isWebPlanReturnUrl(destination);
        let productId: string | undefined;
        let minimumMinor: number | undefined;
        let isPlan = false;
        let plansConfig: PlansConfigV1 | null = null;
        let vaultOffer: { config: BackupVaultConfig; tier: BackupVaultTier } | undefined;
        let price: PlanPriceV1 | undefined;
        let plan: PlansConfigV1["plans"][number] | undefined;
        const isVoicePack = product.startsWith(HOSTED_VOICE_PACK_OFFER_PREFIX_V1);
        const isBackupVault = product.startsWith("backup_vault:");
        if (isVoicePack) {
            if (!returnUrl || !isWebDestination) return reply.code(400).send({ error: "web_checkout_required" });
            const packs = readVoicePacksConfig(requestEnv);
            if (!packs.ok || !readPolarConfig(requestEnv)?.webhookSecret) return reply.code(503).send({ error: "provider_unavailable" });
            productId = packs.config?.packs.find(pack => product === hostedVoicePackOfferIdV1(pack.minutes))?.polarProductId;
        } else if (isBackupVault) {
            if (!returnUrl || !isWebDestination) return reply.code(400).send({ error: "web_checkout_required" });
            const vault = readVaultOffer(requestEnv, product);
            if (vault.status === "unavailable") return reply.code(503).send({ error: "provider_unavailable" });
            if (vault.status === "offered") {
                vaultOffer = vault;
                productId = vault.tier.polarProductId;
            }
        } else {
            const config = readPlansConfig(requestEnv);
            if (!config.ok || !config.config) return reply.code(503).send({ error: "provider_unavailable" });
            plansConfig = config.config;
            const selected = resolveCheckoutProduct(config.config, product);
            ({ productId, isPlan } = selected);
            if ('minimumMinor' in selected) minimumMinor = selected.minimumMinor;
            if ('price' in selected) ({ price, plan } = selected);
        }
        if (!productId) return reply.code(404).send({ error: "checkout_unavailable" });
        if (price?.interval === "year" && (!returnUrl || !isWebDestination)) {
            return reply.code(400).send({ error: "web_checkout_required" });
        }
        if (amountCents !== undefined && (minimumMinor === undefined || amountCents < minimumMinor)) {
            return reply.code(400).send({ error: "invalid_amount" });
        }
        // An open page can still show offers from before an operator turned them off.
        if (!isVoicePack && !isServerFeatureEnabledForRequest(product.startsWith("supporter") ? "supporter" : "plans", requestEnv)) {
            return reply.code(404).send({ error: "checkout_unavailable" });
        }
        if (isVoicePack) {
            const entitlement = await inReadSnapshot(tx => readHostedAccountLimitsInTx(tx, request.userId, requestEnv));
            if (!entitlement.ok) {
                if (entitlement.error === "plan_config_unavailable") {
                    return reply.code(503).send({ error: "provider_unavailable" });
                }
                return reply.code(404).send({ error: "checkout_unavailable" });
            }
            const { packCheckoutReady, packOffers } = resolveHostedVoicePackOffers(requestEnv, entitlement);
            if (!packCheckoutReady) return reply.code(503).send({ error: "provider_unavailable" });
            if (packOffers.length === 0) return reply.code(404).send({ error: "checkout_unavailable" });
        }
        if (isBackupVault) {
            destination.pathname = new URL(DEFAULT_PLAN_RETURN_URL).pathname;
            destination.searchParams.delete(BACKUP_VAULT_CHECKOUT_RETURN_PARAM);
        }
        // Polar's success URL accepts HTTP(S). Desktop and native use the Cloud plan page.
        const successUrl = isWebDestination ? destination.href : DEFAULT_PLAN_RETURN_URL;
        try {
            if (isPlan) {
                const storeBlock = await readStorePlanCheckoutBlock(request.userId, new Date());
                if (storeBlock?.error === "provider_unavailable") return reply.code(503).send(storeBlock);
                if (storeBlock) return reply.code(409).send(storeBlock);
            }
            let affonsoReferral: string | null = null;
            let discountId: string | undefined;
            if (isPlan && plansConfig) {
                const subscriptions = await polar.listSubscriptionsForRef(request.userId);
                const existing = selectPolarAccountPlanSubscription(subscriptions, plansConfig, requestEnv, readVoicePacksConfig(requestEnv));
                if (existing.status === 'ambiguous') return reply.code(503).send({ error: 'provider_unavailable' });
                if (existing.status !== "none") return reply.code(409).send({ error: "polar_subscription_active" });
                if (plan && !await makeAccountSubscriberAdmission(env, plan.id, productId)(undefined)) {
                    return reply.code(409).send({ error: "plan_capacity_reached" });
                }
                if (price && isServerFeatureEnabledForRequest('plans', requestEnv)) {
                    const discount = await readPlanCheckoutDiscount(
                        polar, plansConfig, request.userId, price, productId, returnUrl ? destination : null, subscriptions,
                    );
                    if (discount?.kind === 'affiliate') affonsoReferral = discount.affonsoReferral;
                    if (discount?.kind === 'friend') {
                        if (discount.friend.kind === 'unavailable') throw discount.friend.error;
                        discountId = await materializePolarCustomerFirstMonthDiscount(polar, discount.friend.key);
                    }
                    if (discount?.kind === 'credit') {
                        discountId = await preparePolarCustomerReferralCredit(polar, request.userId, discount.credit) ?? undefined;
                    }
                }
            }
            if (vaultOffer) {
                const existing = await readBackupVaultSubscription(polar, request.userId, vaultOffer.config);
                if (existing.status === "unavailable") return reply.code(503).send({ error: "provider_unavailable" });
                if (existing.status === "single") return reply.code(409).send({ error: "polar_subscription_active" });
                // Polar substitutes the literal placeholder after a new checkout succeeds.
                destination.search += `${destination.search ? "&" : "?"}${BACKUP_VAULT_CHECKOUT_RETURN_PARAM}={CHECKOUT_ID}`;
            }
            const { url, id: checkoutId } = await polar.createCheckout({ accountId: request.userId, productId,
                successUrl: vaultOffer ? destination.href : successUrl, amountCents, affonsoReferral: affonsoReferral ?? undefined, discountId });
            if (isVoicePack && !checkoutId) return reply.code(503).send({ error: "provider_unavailable" });
            return reply.header("cache-control", "no-store").send({ url, ...(checkoutId ? { checkoutId } : {}) });
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: "billing", level: "warn" }, `Polar checkout session failed: ${error.message}`);
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });
}
