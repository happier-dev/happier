import type { PlanPriceV1, PlansConfigV1 } from "@happier-dev/protocol";
import { z } from "zod/mini";
import { normalizeVerifiedEmail } from "@happier-dev/protocol/auth/verifiedEmail";
import {
    ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH,
    AccountPlanSwitchEstimateV1Schema,
    BACKUP_VAULT_CHECKOUT_EMAIL_PATH,
    BACKUP_VAULT_CHECKOUT_RETURN_PARAM,
    BackupVaultCheckoutEmailV1Schema,
    BackupVaultCheckoutIdV1Schema,
    PlanCapacityReachedV1Schema,
} from "@happier-dev/protocol/plans/accountPlanV1";

import type { Fastify } from "@/app/api/types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { DEFAULT_PLAN_RETURN_URL, isWebPlanReturnUrl, parsePlanReturnUrl } from "@/app/plans/planReturnUrl";
import { backupVaultCheckoutOfferId, readBackupVaultCheckoutCatalog, readBackupVaultConfig, resolveBackupVaultTierByProductId, type BackupVaultConfig, type BackupVaultTier } from "@/app/plans/backupVaultConfig";
import { readAccountBackupVaultInTx } from "@/app/plans/accountPlanAddOns";
import { readAccountVerifiedMailboxInTx } from "@/app/auth/verifiedMailboxEvidence";
import { readPlansConfig } from "@/app/plans/plansConfig";
import { log } from "@/utils/logging/log";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { readVoicePacksConfig } from "@/app/voice/voicePacksConfig";
import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";

import { type createPolarClient, PolarRequestError, readPolarConfig } from "./polarClient";
import { changePolarAccountPlanSubscription, estimatePolarAccountPlanSwitch } from "./accountPlanSubscription";
import { readProviderPlanCandidatesInTx } from "./providerPlanCandidates";
import { isIdentifiedLiveBackupVaultSubscription, isPossibleActiveBackupVaultSubscription, readLiveBackupVaultTier } from "./polarProductFacts";
import { resolvePolarSupporterProduct } from "./supporterCheckout";
import { readAccountReferral } from './accountReferralAttribution';
import { preparePolarCustomerReferralCredit } from './customerReferralRewards';
import { preparePolarCustomerFirstMonthDiscount } from './customerReferralEligibility';

import { readSubscriberIntakeInTx } from "./subscriberIntake";

const checkoutRequest = z.strictObject({
    product: z.string().check(z.minLength(1)),
    amountCents: z.optional(z.int().check(z.positive())),
    returnUrl: z.optional(z.string()),
});
const billingSessionResponse = {
    200: z.object({ url: z.url({ protocol: /^https$/ }) }),
    503: z.object({ error: z.literal("provider_unavailable") }),
};

function resolveCheckoutProduct(config: PlansConfigV1, product: string) {
    if (product === "supporter:monthly" || product === "supporter_monthly") {
        return { ...resolvePolarSupporterProduct(config.supporter, "monthly"), isPlan: false };
    }
    if (product === "supporter:once" || product === "supporter_once") {
        return { ...resolvePolarSupporterProduct(config.supporter, "once"), isPlan: false };
    }
    return resolveMonthlyPlanPrice(config, product);
}

function resolveMonthlyPlanPrice(config: PlansConfigV1, product: string) {
    const selector = product === "lite" || product === "plus" || product === "pro" ? `plan:${product}:month` : product;
    // Monthly-only launch rule: reject yearly plan checkout until annual billing is enabled.
    const match = /^plan:(.+):month$/.exec(selector);
    const plan = match ? config.plans.find(({ id }) => id === match[1]) : undefined;
    const price = plan?.prices.find(({ interval }) => interval === 'month');
    return { productId: price?.polarProductId, isPlan: Boolean(plan), price, plan };
}

async function readActiveStorePlan(accountId: string, now: Date) {
    const { candidates } = await inReadSnapshot(tx => readProviderPlanCandidatesInTx(tx, accountId, now));
    return candidates.find(({ source, endsAt }) =>
        (source === "app_store" || source === "play") && (endsAt === null || endsAt > now));
}

/** Use the existing Vault subscription when Polar can identify one unambiguous contract. */
async function changeBackupVaultSubscription(
    polar: ReturnType<typeof createPolarClient>,
    accountId: string,
    config: BackupVaultConfig,
    requested: BackupVaultTier,
): Promise<"none" | "handled" | "unavailable"> {
    const subscriptions = await polar.listSubscriptionsForRef(accountId);
    if (subscriptions.length === 0) return "none";
    const previous = await inReadSnapshot(tx => readAccountBackupVaultInTx(tx, accountId, config), { singleStatementRead: true });
    const matches = subscriptions.filter(subscription => previous
        ? isPossibleActiveBackupVaultSubscription(subscription, config, previous)
        : isIdentifiedLiveBackupVaultSubscription(subscription, config));
    if (matches.length === 0) return "none";
    const [existing, duplicate] = matches;
    if (!existing || duplicate) return "unavailable";
    const current = readLiveBackupVaultTier(config, existing)?.tier;
    if (!current) return "unavailable";
    if (current.id !== requested.id) {
        await polar.changeSubscriptionProduct(existing.id, requested.polarProductId,
            requested.storageBytes < current.storageBytes ? "renewal" : "now");
    }
    return "handled";
}

export function registerPolarSessions(app: Fastify, env: NodeJS.ProcessEnv | undefined, polar: ReturnType<typeof createPolarClient> | null): void {
    app.post("/v1/billing/portal", {
        preHandler: app.authenticate,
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
            const receipt = await polar.getCheckoutReceipt(request.params.checkoutId);
            if (receipt.status !== "succeeded" || receipt.external_customer_id !== request.userId
                || !resolveBackupVaultTierByProductId(vault.config, receipt.product_id ?? undefined)) return unavailable();
            const email = normalizeVerifiedEmail(receipt.customer_email ?? "");
            return email ? reply.send({ email: email.address }) : unavailable();
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            if (error.status === 404) return unavailable();
            log({ module: "billing", level: "warn" }, "Polar checkout receipt unavailable");
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });

    app.get(ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, {
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({ product: checkoutRequest.shape.product }),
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
        if (!config.config) return reply.send({ estimate: null });
        const { price } = resolveMonthlyPlanPrice(config.config, request.query.product);
        const now = new Date();
        if (!price?.polarProductId || await readActiveStorePlan(request.userId, now)) return reply.send({ estimate: null });
        try {
            const result = await estimatePolarAccountPlanSwitch(polar, request.userId, config.config, price, now, requestEnv);
            return "error" in result ? reply.code(409).send(result) : reply.send(result);
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: "billing", level: "warn" }, "Polar plan switch estimate unavailable");
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });

    app.post("/v1/billing/checkout", {
        preHandler: app.authenticate,
        schema: { body: checkoutRequest, response: {
            ...billingSessionResponse,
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
        const isVoicePack = product.startsWith("voice_pack:");
        const isBackupVault = product.startsWith("backup_vault:");
        if (isVoicePack) {
            if (!returnUrl || !isWebDestination) return reply.code(400).send({ error: "web_checkout_required" });
            const packs = readVoicePacksConfig(requestEnv);
            if (!packs.ok || !readPolarConfig(requestEnv)?.webhookSecret) return reply.code(503).send({ error: "provider_unavailable" });
            productId = packs.config?.packs.find(pack => product === `voice_pack:${pack.minutes}`)?.polarProductId;
        } else if (isBackupVault) {
            if (!returnUrl || !isWebDestination) return reply.code(400).send({ error: "web_checkout_required" });
            const vault = readBackupVaultCheckoutCatalog(requestEnv);
            if (!vault.ok) return reply.code(503).send({ error: "provider_unavailable" });
            const tier = vault.config?.tiers.find(tier => product === backupVaultCheckoutOfferId(tier));
            if (vault.config && tier) vaultOffer = { config: vault.config, tier };
            productId = tier?.polarProductId;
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
        if (amountCents !== undefined && (minimumMinor === undefined || amountCents < minimumMinor)) {
            return reply.code(400).send({ error: "invalid_amount" });
        }
        if (isVoicePack) {
            const quota = await inReadSnapshot(tx => readHostedVoiceQuota(tx, request.userId, requestEnv, new Date()));
            if ((!quota.ok && quota.error === "plan_config_unavailable") || (quota.ok && !quota.packCheckoutReady)) {
                return reply.code(503).send({ error: "provider_unavailable" });
            }
            if (!quota.ok || !quota.balance.canPurchaseTopUp) return reply.code(404).send({ error: "checkout_unavailable" });
        }
        if (isBackupVault) {
            destination.pathname = new URL(DEFAULT_PLAN_RETURN_URL).pathname;
            destination.searchParams.delete(BACKUP_VAULT_CHECKOUT_RETURN_PARAM);
        }
        // Polar's success URL accepts HTTP(S). Desktop and native use the Cloud plan page.
        const successUrl = isWebDestination ? destination.href : DEFAULT_PLAN_RETURN_URL;
        try {
            if (isPlan) {
                const activeStore = await readActiveStorePlan(request.userId, new Date());
                if (activeStore) return reply.code(409).send({
                    error: "store_subscription_active",
                    store: activeStore.source === "play" ? "play_store" : "app_store",
                });
            }
            let affonsoReferral: string | null = null;
            let discountId: string | undefined;
            if (isPlan && plansConfig) {
                const selected = plan;
                const orderedPlans = plansConfig.plans;
                const admitIntake = selected && typeof selected.maxActiveSubscribers === "number"
                    ? async (currentProductId: string | undefined) => {
                        const currentRank = orderedPlans.findIndex(item =>
                            currentProductId !== undefined && item.prices.some(price => price.polarProductId === currentProductId));
                        const targetRank = orderedPlans.indexOf(selected);
                        if (currentRank >= targetRank) return true;
                        return inReadSnapshot(async tx => {
                            const effective = readPlansConfig(await readHomeEffectiveEnv({ env, tx }));
                            if (!effective.ok || !effective.config) {
                                throw new PolarRequestError("Plan intake policy unavailable", null);
                            }
                            const currentOffer = effective.config.plans.find(item => item.id === selected.id);
                            if (!currentOffer?.prices.some(item => item.polarProductId === productId)) {
                                throw new PolarRequestError("Plan offer changed during admission", null);
                            }
                            const availability = await readSubscriberIntakeInTx(tx, [{
                                kind: "account", planId: currentOffer.id, cap: currentOffer.maxActiveSubscribers,
                            }], new Date());
                            return availability.account(currentOffer.id) !== true;
                        });
                    } : undefined;
                const existing = await changePolarAccountPlanSubscription(
                    polar, request.userId, plansConfig, productId, requestEnv, 'now', admitIntake,
                );
                if (existing.status === 'capacity_reached') return reply.code(409).send({ error: 'plan_capacity_reached' });
                if (existing.status === "unrecognized") return reply.code(409).send({ error: "polar_subscription_active" });
                if (existing.status === 'ambiguous') return reply.code(503).send({ error: 'provider_unavailable' });
                if (existing.status === 'changed' || existing.status === 'unchanged') {
                    return reply.header("cache-control", "no-store").send({ url: successUrl });
                }
                if (returnUrl && isWebDestination && isServerFeatureEnabledForRequest('plans', requestEnv)) {
                    affonsoReferral = await readAccountReferral(request.userId);
                    if (!affonsoReferral && price) discountId = await preparePolarCustomerFirstMonthDiscount(polar, plansConfig, {
                        accountId: request.userId, productId, amountMinor: price.amountMinor, currency: price.currency,
                    });
                }
            }
            if (isPlan && plansConfig && price && !discountId && !affonsoReferral
                && isServerFeatureEnabledForRequest('plans', requestEnv)) {
                discountId = await preparePolarCustomerReferralCredit(polar, request.userId, productId, plansConfig) ?? undefined;
            }
            if (vaultOffer) {
                const existing = await changeBackupVaultSubscription(polar, request.userId, vaultOffer.config, vaultOffer.tier);
                if (existing === "unavailable") return reply.code(503).send({ error: "provider_unavailable" });
                if (existing === "handled") return reply.header("cache-control", "no-store").send({ url: successUrl });
                // Polar substitutes the literal placeholder after a new checkout succeeds.
                destination.search += `${destination.search ? "&" : "?"}${BACKUP_VAULT_CHECKOUT_RETURN_PARAM}={CHECKOUT_ID}`;
            }
            const url = await polar.createCheckout({ accountId: request.userId, productId,
                successUrl: vaultOffer ? destination.href : successUrl, amountCents, affonsoReferral: affonsoReferral ?? undefined, discountId });
            return reply.header("cache-control", "no-store").send({ url });
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: "billing", level: "warn" }, `Polar checkout session failed: ${error.message}`);
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });
}
