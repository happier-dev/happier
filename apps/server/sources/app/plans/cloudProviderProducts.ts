import { selectTeamSeatPrice } from './teamSeatPrice';
import { z } from "zod/mini";
import { readServerConfig } from "@happier-dev/protocol/serverConfig/serverConfigCodec";
import { PlanPriceV1Schema, StorePlanProductIdsV1Schema, type PlansConfigV1 } from "@happier-dev/protocol/plans/accountPlanV1";
import { HAPPIER_CLOUD_PLANS_CATALOG_V1, HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { BILLING_SERVER_CONFIG } from "@/app/billing/billingServerConfig";
import { readBillingConfig } from "@/app/billing/readBillingConfig";

const catalog = HAPPIER_CLOUD_PLANS_CATALOG_V1;
const setting = BILLING_SERVER_CONFIG.HAPPIER_PLANS__PROVIDER_PRODUCTS;
const storeId = z.string().check(z.trim(), z.minLength(1));
const polarId = z.pipe(z.uuid(), z.transform((id: string) => id.toLowerCase()));
const priceIdentity = {
    planId: z.string(),
    interval: PlanPriceV1Schema.shape.interval,
};
const ProductsSchema = z.strictObject({
    polar: z.optional(z.strictObject({
        planPrices: z.array(z.strictObject({ ...priceIdentity, productId: polarId })),
        teamSeat: z.optional(polarId),
        supporter: z.optional(z.strictObject({ monthly: polarId, once: polarId })),
        alwaysOn: z.strictObject({
            managedServers: polarId,
            serverMonitors: polarId,
        }),
    })),
    store: z.optional(z.strictObject({
        planPrices: z.array(z.strictObject({ ...priceIdentity, productIds: StorePlanProductIdsV1Schema, offeringId: storeId })),
        supporterOfferingId: z.optional(storeId),
    })),
});

type CloudProviderProductCode = "cloud_polar_credentials_missing" | "cloud_provider_products_missing" | "cloud_provider_products_invalid"
    | "cloud_provider_products_duplicate" | "cloud_provider_products_unknown" | "cloud_polar_price_mismatch";

export type CloudProviderProductsFailure = Readonly<{ ok: false; code: CloudProviderProductCode; error: string }>;
type CloudProviderProductsRead = Readonly<{ ok: true; config: PlansConfigV1 | null; polarProductIds: ReadonlySet<string> }>
    | CloudProviderProductsFailure;

function failure(code: CloudProviderProductCode, detail: string): CloudProviderProductsFailure {
    return { ok: false, code, error: `${setting.key} ${detail}` };
}

export class CloudProviderProductsBootError extends Error {
    readonly code: CloudProviderProductCode;

    constructor(result: CloudProviderProductsFailure) {
        super(result.error);
        this.name = "CloudProviderProductsBootError";
        this.code = result.code;
    }
}

type PriceIdentity = Readonly<{ planId: string; interval: string }>;
const priceKey = ({ planId, interval }: PriceIdentity) => `${planId}:${interval}`;
const paidPrices = catalog.config.plans.flatMap(({ id: planId, prices }) =>
    prices.filter(({ amountMinor }) => amountMinor > 0).map(({ interval }) => priceKey({ planId, interval })));
const paidPriceKeys = new Set(paidPrices);
const { planId: yearlyPlanId, ...yearlyPrice } = HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1;
const yearlyPriceKey = priceKey(HAPPIER_CLOUD_YEARLY_PLUS_PRICE_V1);

function indexPrices<T extends PriceIdentity>(provider: string, prices: readonly T[] | undefined, optionalKey?: string) {
    const index = new Map<string, T>();
    for (const price of prices ?? []) {
        const key = priceKey(price);
        if (!paidPriceKeys.has(key) && key !== optionalKey) {
            return failure("cloud_provider_products_unknown", `has an unknown ${provider} plan price`);
        }
        if (index.has(key)) return failure("cloud_provider_products_duplicate", `repeats the ${provider} plan price ${key}`);
        index.set(key, price);
    }
    if (prices) {
        const missing = paidPrices.find(key => !index.has(key));
        if (missing) return failure("cloud_provider_products_missing", `requires a ${provider} mapping for ${missing}`);
    }
    return { ok: true as const, index };
}

function checkSection(expected: boolean, supplied: boolean, label: string): CloudProviderProductsFailure | null {
    if (expected && !supplied) return failure("cloud_provider_products_missing", `requires ${label}`);
    if (!expected && supplied) return failure("cloud_provider_products_unknown", `has an unexpected ${label}`);
    return null;
}

function bindProducts(raw: string, hasPolar: boolean, hasStore: boolean): CloudProviderProductsRead {
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return failure("cloud_provider_products_invalid", "is not valid JSON"); }
    const parsed = ProductsSchema.safeParse(json);
    if (!parsed.success) return failure("cloud_provider_products_invalid", "must contain provider product and offering IDs only");
    const { polar, store } = parsed.data;
    const { config, addOns, alwaysOnPlanId } = catalog;
    const hasPaidTeam = selectTeamSeatPrice(config.teams) !== null;
    const sectionFailure = checkSection(hasPolar, polar !== undefined, "a Polar mapping")
        ?? checkSection(hasStore, store !== undefined, "a store mapping")
        ?? checkSection(hasPolar && hasPaidTeam, polar?.teamSeat !== undefined, "a Polar Team seat product")
        ?? checkSection(hasPolar && config.supporter !== null, polar?.supporter !== undefined, "Polar Supporter products")
        ?? checkSection(hasStore && config.supporter !== null, store?.supporterOfferingId !== undefined, "a store Supporter offering");
    if (sectionFailure) return sectionFailure;

    const polarPrices = indexPrices("Polar", polar?.planPrices, yearlyPriceKey);
    if (!polarPrices.ok) return polarPrices;
    const storePrices = indexPrices("store", store?.planPrices);
    if (!storePrices.ok) return storePrices;
    const polarIds = polar ? [
        ...polar.planPrices.map(({ productId }) => productId),
        ...(polar.teamSeat ? [polar.teamSeat] : []),
        ...(polar.supporter ? Object.values(polar.supporter) : []),
        ...Object.values(polar.alwaysOn),
    ] : [];
    const polarProductIds = new Set(polarIds);
    if (polarProductIds.size !== polarIds.length) return failure("cloud_provider_products_duplicate", "reuses a Polar product");
    if (store) {
        for (const platform of Object.keys(StorePlanProductIdsV1Schema.shape)) {
            const ids = store.planPrices.map(({ productIds }) => productIds[platform as keyof typeof productIds]);
            if (new Set(ids).size !== ids.length) {
                return failure("cloud_provider_products_duplicate", `reuses a ${platform} product`);
            }
        }
    }
    if (store?.planPrices.some(({ offeringId }) => offeringId === store.supporterOfferingId)) {
        return failure("cloud_provider_products_duplicate", "reuses a plan store offering for Supporter");
    }

    return { ok: true, polarProductIds, config: {
        ...config,
        plans: config.plans.map(plan => ({
            ...plan,
            prices: [...plan.prices, ...(plan.id === yearlyPlanId && polarPrices.index.has(yearlyPriceKey) ? [yearlyPrice] : [])].map(price => {
                const key = priceKey({ planId: plan.id, interval: price.interval });
                const polarPrice = polarPrices.index.get(key);
                const storePrice = storePrices.index.get(key);
                return {
                    ...price,
                    ...(polarPrice && { polarProductId: polarPrice.productId }),
                    ...(storePrice && { storeProductIds: storePrice.productIds, storeOfferingId: storePrice.offeringId }),
                };
            }),
        })),
        teams: config.teams && polar?.teamSeat ? { ...config.teams, polarProductId: polar.teamSeat } : config.teams,
        supporter: config.supporter && {
            ...config.supporter,
            ...(polar?.supporter && { polarProductIds: polar.supporter }),
            ...(store?.supporterOfferingId && { storeOfferingId: store.supporterOfferingId }),
        },
        ...(polar && { alwaysOn: {
            planId: alwaysOnPlanId,
            managedServers: { polarProductId: polar.alwaysOn.managedServers, amountMinor: addOns.extraManagedServer.amountMinor },
            serverMonitors: { polarProductId: polar.alwaysOn.serverMonitors, amountMinor: addOns.extraServerMonitors.amountMinor },
        } }),
    } };
}

const unbound: CloudProviderProductsRead = { ok: true, config: null, polarProductIds: new Set<string>() };
// A restart-scoped mapping is projected once per deployment input, shared by boot and request readers.
let latest: Readonly<{ raw: string; hasPolar: boolean; hasStore: boolean; result: CloudProviderProductsRead }> | undefined;

export function readCloudProviderProducts(env: NodeJS.ProcessEnv, requireBindings = false): CloudProviderProductsRead {
    const raw = readServerConfig(env, setting);
    if (!raw && !requireBindings) return unbound;
    const { polar, revenueCat } = readBillingConfig(env);
    if (requireBindings && !polar?.webhookSecret) {
        return {
            ok: false, code: "cloud_polar_credentials_missing",
            error: polar ? "Cloud billing requires POLAR_WEBHOOK_SECRET" : "Cloud billing requires POLAR_ACCESS_TOKEN",
        };
    }
    if (!raw) return failure("cloud_provider_products_missing", "is required for Cloud billing");
    const hasPolar = polar !== null;
    const hasStore = revenueCat !== null;
    if (latest?.raw === raw && latest.hasPolar === hasPolar && latest.hasStore === hasStore) return latest.result;
    const result = bindProducts(raw, hasPolar, hasStore);
    latest = { raw, hasPolar, hasStore, result };
    return result;
}

export function validateCloudAdditionalPolarProducts(
    boundIds: ReadonlySet<string>,
    additionalIds: readonly string[],
): CloudProviderProductsFailure | null {
    const normalized = additionalIds.map(id => id.toLowerCase());
    if (new Set(normalized).size !== normalized.length || normalized.some(id => boundIds.has(id))) {
        return failure("cloud_provider_products_duplicate", "reuses a Polar product configured for Voice Packs or Backup Vault");
    }
    return null;
}
