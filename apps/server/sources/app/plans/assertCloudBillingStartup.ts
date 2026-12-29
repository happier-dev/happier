import { selectTeamSeatPrice } from './teamSeatPrice';
import type { PlansConfigV1 } from "@happier-dev/protocol/plans/accountPlanV1";
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

import { findPlanReductions } from "@happier-dev/protocol/plans/planLowerings";
import { createPolarClient, readPolarConfig, type PolarCatalogProduct } from "@/app/billing/polarClient";
import { hasYearlyPlusProductTag, isMonthlySubscription, isPolarTeamProduct, POLAR_SUPPORTER_PRODUCT_KIND, productKind } from "@/app/billing/polarProductFacts";
import { readPlansFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readVoicePacksConfig } from "@/app/voice/voicePacksConfig";

import { applyPlansOverrideValues, parsePlansOverrideDocument } from "./plansConfig";
import { readBackupVaultConfig } from "./backupVaultConfig";
import {
    CloudProviderProductsBootError, readCloudProviderProducts, validateCloudAdditionalPolarProducts, type CloudProviderProductsFailure,
} from "./cloudProviderProducts";

function requireValidAddOn<T>(result: { ok: true; config: T } | { ok: false; error: string }): T {
    if (result.ok) return result.config;
    const invalid: CloudProviderProductsFailure = { ...result, code: "cloud_provider_products_invalid" };
    throw new CloudProviderProductsBootError(invalid);
}

function assertCloudDeploymentOverrides(deploymentEnv: NodeJS.ProcessEnv, baseline: PlansConfigV1): void {
    const raw = readPlansFeatureEnv(deploymentEnv).plansOverridesRaw;
    if (raw === null) return;
    const document = parsePlansOverrideDocument(raw, baseline);
    if (!document) {
        throw Object.assign(new Error("HAPPIER_PLANS__OVERRIDES is invalid"), { code: "invalid_plans_overrides" });
    }
    const active = findPlanReductions(baseline, applyPlansOverrideValues(baseline, document.active));
    const scheduled = document.scheduled
        ? findPlanReductions(baseline, applyPlansOverrideValues(baseline, document.scheduled.values))
        : [];
    const reduction = active[0] ?? scheduled[0];
    if (reduction) {
        throw Object.assign(
            new Error(`HAPPIER_PLANS__OVERRIDES lowers ${reduction.path} below the Cloud catalog. Schedule the reduction in the Home Plans editor.`),
            { code: "plan_lowering_notice_required", field: reduction.path },
        );
    }
}

export function assertCloudBillingStartup(env: NodeJS.ProcessEnv, deploymentEnv = env) {
    const products = readCloudProviderProducts(env, true);
    if (!products.ok) throw new CloudProviderProductsBootError(products);
    assertCloudDeploymentOverrides(deploymentEnv, products.config ?? HAPPIER_CLOUD_PLANS_CATALOG_V1.config);

    const voice = requireValidAddOn(readVoicePacksConfig(env));
    const vault = requireValidAddOn(readBackupVaultConfig(env));
    const { backupVault } = HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns;
    const tiers = vault?.tiers ?? [];
    if (tiers.some(tier => !backupVault.some(offer => tier.storageBytes === offer.storageGb * 1_000_000_000
        && tier.amountMinor === offer.amountMinor && tier.currency === offer.currency))) {
        throw new CloudProviderProductsBootError({
            ok: false, code: "cloud_provider_products_invalid",
            error: "HAPPIER_BACKUP_VAULT__CONFIG does not match the Cloud offer",
        });
    }
    const duplicate = validateCloudAdditionalPolarProducts(products.polarProductIds, [
        ...(voice?.packs ?? []).map(({ polarProductId }) => polarProductId),
        ...tiers.flatMap(({ polarProductId, legacyPolarProductIds }) => [polarProductId, ...(legacyPolarProductIds ?? [])]),
    ]);
    if (duplicate) throw new CloudProviderProductsBootError(duplicate);
    return { config: products.config, voice, vault };
}

type CatalogPrice = Readonly<{
    interval: string | null;
    currency: string;
    amountMinor: number;
    type: "fixed" | "custom" | "unit_based";
    usesMonthlySubscription?: true;
}>;

function matchesPolarPrice(product: PolarCatalogProduct, expected: CatalogPrice): boolean {
    const matchesInterval = expected.interval === null
        ? product.recurring_interval === null && product.recurring_interval_count === null
        : product.recurring_interval === expected.interval && product.recurring_interval_count === 1;
    if (product.is_archived || !matchesInterval) return false;
    const active = product.prices.filter(price => !price.is_archived);
    if (active.length !== 1) return false;
    const [price] = active;
    if (price.price_currency?.toLowerCase() !== expected.currency.toLowerCase() || price.amount_type !== expected.type) return false;
    if (expected.type === "fixed") return price.price_amount === expected.amountMinor;
    if (expected.type === "custom") return price.minimum_amount === expected.amountMinor;
    const tiers = price.tiers?.tiers;
    return tiers?.length === 1 && tiers[0].bound === null
        && Number(tiers[0].unit_amount) === expected.amountMinor;
}

export async function verifyCloudPolarPrices(
    env: NodeJS.ProcessEnv,
    { config, voice, vault }: ReturnType<typeof assertCloudBillingStartup>,
    fetchImpl: typeof fetch = fetch,
): Promise<void> {
    const polar = readPolarConfig(env);
    if (!polar || !config) throw new Error("Cloud billing product bindings are unavailable");
    const client = createPolarClient(polar, fetchImpl);
    const expected = new Map<string, CatalogPrice>();
    for (const plan of config.plans) {
        for (const price of plan.prices) {
            if (price.polarProductId) expected.set(price.polarProductId, { ...price, type: "fixed", usesMonthlySubscription: true });
        }
    }
    const teamPrice = selectTeamSeatPrice(config.teams);
    if (config.teams?.polarProductId && teamPrice) {
        expected.set(config.teams.polarProductId, { ...teamPrice, type: "unit_based", usesMonthlySubscription: true });
    }
    const supporter = config.supporter;
    if (supporter?.polarProductIds) {
        for (const [kind, id] of Object.entries(supporter.polarProductIds)) {
            if (!id) continue;
            expected.set(id, { interval: kind === "monthly" ? "month" : null, currency: supporter.currency,
                amountMinor: supporter.minimumMinor, type: "custom", usesMonthlySubscription: true });
        }
    }
    const { addOns } = HAPPIER_CLOUD_PLANS_CATALOG_V1;
    if (config.alwaysOn) {
        expected.set(config.alwaysOn.managedServers.polarProductId, { ...addOns.extraManagedServer, type: "unit_based" });
        expected.set(config.alwaysOn.serverMonitors.polarProductId, { ...addOns.extraServerMonitors, type: "unit_based" });
    }
    for (const pack of voice?.packs ?? []) {
        expected.set(pack.polarProductId, { ...pack, interval: null, type: "fixed" });
    }
    for (const tier of vault?.tiers ?? []) {
        expected.set(tier.polarProductId, { ...tier, interval: "month", type: "fixed", usesMonthlySubscription: true });
    }
    const entries = [...expected.entries()];
    const products = await Promise.all(entries.map(([productId]) => client.getProduct(productId)));
    for (let i = 0; i < entries.length; i += 1) {
        const [productId, price] = entries[i]!;
        const product = products[i]!;
        if (product.id !== productId || !matchesPolarPrice(product, price)) {
            throw new CloudProviderProductsBootError({
                ok: false, code: "cloud_polar_price_mismatch",
                error: `Polar product ${productId} does not match the Cloud catalog price or billing interval`,
            });
        }
        if (price.interval === "year" && !hasYearlyPlusProductTag({ product })) {
            throw new CloudProviderProductsBootError({
                ok: false, code: "cloud_provider_products_invalid",
                error: `Polar yearly Plus product ${productId} must set metadata.happier_kind = "plus" and metadata.happier_interval = "year"`,
            });
        }
        if (price.interval === "month" && price.usesMonthlySubscription && !isMonthlySubscription({
            product, recurring_interval: product.recurring_interval, recurring_interval_count: product.recurring_interval_count,
        })) {
            throw new CloudProviderProductsBootError({
                ok: false, code: "cloud_provider_products_invalid",
                error: `Polar monthly product ${productId} must use "month" or "monthly" for metadata.happier_interval if set`,
            });
        }
        if (price.type === "custom" && productKind({ product }) !== POLAR_SUPPORTER_PRODUCT_KIND) {
            throw new CloudProviderProductsBootError({
                ok: false, code: "cloud_provider_products_invalid",
                error: `Polar Supporter product ${productId} must set metadata.happier_kind = "${POLAR_SUPPORTER_PRODUCT_KIND}"`,
            });
        }
        if (productId === config.teams?.polarProductId && !isPolarTeamProduct(product)) {
            throw new CloudProviderProductsBootError({
                ok: false, code: "cloud_provider_products_invalid",
                error: `Polar Team product ${productId} must set metadata.happier_kind = "team"`,
            });
        }
    }
}
