import type { PlansConfigV1 } from "@happier-dev/protocol";
import { z } from "zod/mini";

import type { Fastify } from "@/app/api/types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { DEFAULT_PLAN_RETURN_URL, parsePlanReturnUrl } from "@/app/plans/planReturnUrl";
import { readBackupVaultConfig } from "@/app/plans/backupVaultConfig";
import { readPlansConfig } from "@/app/plans/plansConfig";
import { log } from "@/utils/logging/log";
import { inReadSnapshot } from "@/storage/inTx";
import { readHostedVoiceQuota } from "@/app/voice/hostedVoiceQuota";
import { readVoicePacksConfig } from "@/app/voice/voicePacksConfig";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";

import { type createPolarClient, PolarRequestError, readPolarConfig } from "./polarClient";
import { LIVE_SUBSCRIPTION_STATUSES } from "./billingFacts";
import { isMonthlySubscription } from "./reconcileBilling";
import { claimAndReadAccountReferral, readAffonsoReferralCookie } from './accountReferralAttribution';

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
        return { productId: config.supporter?.polarProductIds?.monthly, minimumMinor: config.supporter?.minimumMinor, isPlan: false };
    }
    if (product === "supporter:once" || product === "supporter_once") {
        return { productId: config.supporter?.polarProductIds?.once, minimumMinor: config.supporter?.minimumMinor, isPlan: false };
    }
    const selector = product === "lite" || product === "plus" || product === "pro" ? `plan:${product}:month` : product;
    // Monthly-only launch rule: reject yearly plan checkout until annual billing is enabled.
    const match = /^plan:(.+):month$/.exec(selector);
    const plan = match ? config.plans.find(({ id }) => id === match[1]) : undefined;
    return { productId: plan?.prices.find(({ interval }) => interval === "month")?.polarProductId, isPlan: Boolean(plan) };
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
        } },
    }, async (request, reply) => {
        const requestEnv = env ?? await readRequestHomeEnv(request);
        if (!polar) return reply.code(503).send({ error: "provider_unavailable" });
        const { product, amountCents, returnUrl } = request.body;
        const destination = parsePlanReturnUrl(returnUrl ?? DEFAULT_PLAN_RETURN_URL);
        if (!destination) return reply.code(400).send({ error: "invalid_return_url" });
        const isWebDestination = destination.protocol === "https:" || destination.protocol === "http:";
        let productId: string | undefined;
        let minimumMinor: number | undefined;
        let isPlan = false;
        let plansConfig: PlansConfigV1 | null = null;
        const isVoicePack = product.startsWith("voice_pack:");
        if (isVoicePack) {
            if (!returnUrl || !isWebDestination) return reply.code(400).send({ error: "web_checkout_required" });
            const packs = readVoicePacksConfig(requestEnv);
            if (!packs.ok || !readPolarConfig(requestEnv)?.webhookSecret) return reply.code(503).send({ error: "provider_unavailable" });
            productId = packs.config?.packs.find(pack => product === `voice_pack:${pack.minutes}`)?.polarProductId;
        } else if (product.startsWith("backup_vault:")) {
            if (!returnUrl || !isWebDestination) return reply.code(400).send({ error: "web_checkout_required" });
            const vault = readBackupVaultConfig(requestEnv);
            if (!vault.ok || !readPolarConfig(requestEnv)?.webhookSecret) return reply.code(503).send({ error: "provider_unavailable" });
            productId = vault.config?.tiers.find(tier => product === `backup_vault:${tier.id}`)?.polarProductId;
        } else {
            const config = readPlansConfig(requestEnv);
            if (!config.ok || !config.config) return reply.code(503).send({ error: "provider_unavailable" });
            plansConfig = config.config;
            ({ productId, minimumMinor, isPlan } = resolveCheckoutProduct(config.config, product));
        }
        if (!productId) return reply.code(404).send({ error: "checkout_unavailable" });
        if (amountCents !== undefined && (minimumMinor === undefined || amountCents < minimumMinor)) {
            return reply.code(400).send({ error: "invalid_amount" });
        }
        if (isVoicePack) {
            const quota = await inReadSnapshot(tx => readHostedVoiceQuota(tx, request.userId, requestEnv, new Date()));
            if (!quota.ok && quota.error === "plan_config_unavailable") return reply.code(503).send({ error: "provider_unavailable" });
            if (!quota.ok || !quota.balance.canPurchaseTopUp) return reply.code(404).send({ error: "checkout_unavailable" });
        }
        // Polar's success URL accepts HTTP(S). Desktop and native use the Cloud plan page.
        const successUrl = isWebDestination ? destination.href : DEFAULT_PLAN_RETURN_URL;
        try {
            const affonsoReferral = isPlan && returnUrl && isWebDestination
                && isServerFeatureEnabledForRequest('plans', requestEnv)
                ? await claimAndReadAccountReferral(request.userId, readAffonsoReferralCookie(request.headers))
                : undefined;
            if (isPlan && plansConfig) {
                const planIds = new Set(plansConfig.plans.map(plan => plan.id));
                const planProductIds = new Set(plansConfig.plans.flatMap(plan => plan.prices.map(price => price.polarProductId).filter(Boolean)));
                const subscriptions = await polar.listSubscriptionsForRef(request.userId);
                const existing = subscriptions.find(sub =>
                    LIVE_SUBSCRIPTION_STATUSES.has(sub.status)
                    && isMonthlySubscription(sub)
                    && (planIds.has(String(sub.product?.metadata?.happier_kind ?? ""))
                        || (sub.product_id !== undefined && planProductIds.has(sub.product_id))),
                );
                if (existing) {
                    if (existing.product_id !== productId) {
                        await polar.changeSubscriptionProduct(existing.id, productId);
                    }
                    return reply.header("cache-control", "no-store").send({ url: successUrl });
                }
            }
            const url = await polar.createCheckout({ accountId: request.userId, productId, successUrl, amountCents, affonsoReferral: affonsoReferral ?? undefined });
            return reply.header("cache-control", "no-store").send({ url });
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: "billing", level: "warn" }, `Polar checkout session failed: ${error.message}`);
            return reply.code(503).send({ error: "provider_unavailable" });
        }
    });
}
