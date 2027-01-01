import type { AccountPlanRenewalTargetV1, PlanIntervalV1, PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { BACKUP_VAULT_TIER_IDS, readBackupVaultConfig, resolveBackupVaultTierByProductId, type BackupVaultConfig } from '@/app/plans/backupVaultConfig';
import type { VoicePacksConfigRead } from '@/app/voice/voicePacksConfig';
import { isMonthlyBillingPeriod, isPolarAccountPlanInterval, LIVE_SUBSCRIPTION_STATUSES } from './billingFacts';
import type { PolarOrder, PolarSubscription } from './polarClient';

type AccountPlanBindings = readonly Pick<PlansConfigV1['plans'][number], 'id' | 'prices'>[];

export type MappedPolarAccountPlanProduct = Readonly<AccountPlanRenewalTargetV1 & { productId: string }>;

export type PolarAccountPlanRenewalFacts = Readonly<{
    nextInterval?: PlanIntervalV1;
    nextPlan?: AccountPlanRenewalTargetV1;
}>;

function findMappedPolarAccountPlanProduct(plans: AccountPlanBindings, productId: string | null | undefined) {
    if (!productId) return null;
    for (const { id: planId, prices } of plans) {
        const price = prices.find(candidate => candidate.polarProductId === productId);
        if (price) return { planId, interval: price.interval };
    }
    return null;
}

export function readPolarAccountPlanRenewalFacts(
    current: AccountPlanRenewalTargetV1,
    pending: AccountPlanRenewalTargetV1 | null | undefined,
): PolarAccountPlanRenewalFacts {
    if (!pending || !isPolarAccountPlanInterval(pending.planId, pending.interval)) return {};
    if (pending.planId !== current.planId) return {
        nextPlan: { planId: pending.planId, interval: pending.interval },
    };
    return pending.interval !== current.interval ? { nextInterval: pending.interval } : {};
}

export function listMappedPolarAccountPlanProducts(config: PlansConfigV1 | null): MappedPolarAccountPlanProduct[] {
    const products = new Map<string, MappedPolarAccountPlanProduct>();
    for (const { id: planId, prices } of config?.plans ?? []) {
        for (const { polarProductId, interval } of prices) {
            // Subscription reconciliation resolves a configured product to its first plan and price.
            if (polarProductId && !products.has(polarProductId)) {
                products.set(polarProductId, { productId: polarProductId, planId, interval });
            }
        }
    }
    return [...products.values()];
}

export type PolarPlanRefusal = Readonly<{ status: 'none' }>
    | Readonly<{ status: 'ambiguous' }>
    | Readonly<{ status: 'unrecognized' }>;

export function selectPolarAccountPlanSubscription(
    subscriptions: readonly PolarSubscription[],
    config: PlansConfigV1,
    env: NodeJS.ProcessEnv,
    voice: VoicePacksConfigRead,
    status?: 'canceled',
): PolarPlanRefusal | Readonly<{ status: 'single'; subscription: PolarSubscription }> {
    const planProducts = new Set(listMappedPolarAccountPlanProducts(config).map(({ productId }) => productId));
    const vault = readBackupVaultConfig(env);
    const otherProducts = new Set([
        config.teams?.polarProductId,
        config.supporter?.polarProductIds?.once,
        config.supporter?.polarProductIds?.monthly,
        config.alwaysOn?.managedServers.polarProductId,
        config.alwaysOn?.serverMonitors.polarProductId,
        ...(voice.ok ? voice.config?.packs.map(pack => pack.polarProductId) ?? [] : []),
        ...(vault.ok ? vault.config?.tiers.flatMap(tier => [tier.polarProductId, ...(tier.legacyPolarProductIds ?? [])]) ?? [] : []),
    ]);
    const matches: PolarSubscription[] = [];
    for (const subscription of subscriptions) {
        if (status ? subscription.status !== status : !LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) continue;
        const productId = subscription.product_id;
        if (!productId) return { status: 'unrecognized' };
        if (planProducts.has(productId) || (!otherProducts.has(productId)
            && readPolarAccountPlanFacts(subscription, config.plans)?.interval === 'year')) {
            matches.push(subscription);
        } else if (!otherProducts.has(productId)) {
            return { status: 'unrecognized' };
        }
    }
    const [match, duplicate] = matches;
    if (duplicate) return { status: 'ambiguous' };
    return match ? { status: 'single', subscription: match } : { status: 'none' };
}

export function isPolarTeamProduct(product: PolarSubscription['product']): boolean {
    return productKind({ product }) === 'team';
}

export const POLAR_SUPPORTER_PRODUCT_KIND = 'supporter';

export function productKind(item: Pick<PolarSubscription, 'product'>): string | null {
    const kind = item.product?.metadata?.happier_kind;
    return typeof kind === 'string' ? kind : null;
}

export function resolvePolarBillingProductKind(
    item: PolarSubscription | PolarOrder,
    plans: AccountPlanBindings,
): string | null {
    const productId = item.product_id;
    const configured = findMappedPolarAccountPlanProduct(plans, productId);
    if (configured) return configured.planId;
    const kind = productKind(item);
    // Older provider rows can lack a product ID, and custom catalogs can have metadata-only tiers.
    const taggedPlan = plans.find(plan => plan.id === kind);
    // Product metadata comes from Polar's authenticated read and survives removal of the offer binding.
    if (productId && taggedPlan && hasYearlyPlusProductTag(item)) return taggedPlan.id;
    return productId && taggedPlan?.prices.some(price => price.polarProductId) ? null : kind;
}

export function hasYearlyPlusProductTag(item: Pick<PolarSubscription, 'product'>): boolean {
    const interval = item.product?.metadata?.happier_interval;
    const kind = productKind(item);
    return interval === 'year' && kind !== null && isPolarAccountPlanInterval(kind, interval);
}

/** Positive order items must agree on the exact coverage period. */
export function readPolarOrderChargedPeriod(order: Pick<PolarOrder, 'items'>): Readonly<{ startsAt: Date; endsAt: Date }> | undefined {
    let period: { startsAt: Date; endsAt: Date } | undefined;
    for (const item of order.items ?? []) {
        // A prorated credit can share the order but does not define the new paid term.
        if (item.amount <= 0) continue;
        const startsAt = Date.parse(item.start_timestamp ?? '');
        const endsAt = Date.parse(item.end_timestamp ?? '');
        if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || startsAt >= endsAt) return undefined;
        if (period && (period.startsAt.getTime() !== startsAt || period.endsAt.getTime() !== endsAt)) return undefined;
        period = { startsAt: new Date(startsAt), endsAt: new Date(endsAt) };
    }
    return period;
}

/** Polar keeps the checkout date after conversion and advances the current period each renewal. */
export function readPolarSubscriptionPayment(subscription: PolarSubscription): Readonly<{
    beganWithTrial: boolean;
    paid: Readonly<{ startedAt: Date | null }> | null;
}> {
    const startedAt = Date.parse(subscription.started_at ?? '');
    const beganWithTrial = startedAt === Date.parse(subscription.trial_start ?? '');
    if (subscription.status === 'trialing' || subscription.status === 'trial_ended') {
        return { beganWithTrial, paid: null };
    }
    // Polar can add a trial to an already-paid subscription. Only an initial trial shifts the start.
    const paidStart = beganWithTrial ? Date.parse(subscription.trial_end ?? '') : startedAt;
    return { beganWithTrial, paid: { startedAt: Number.isFinite(paidStart) ? new Date(paidStart) : null } };
}

/** The share of the paid period that is left: what Polar charges for a change that starts now. */
export function readRemainingPolarPeriodShare(
    subscription: Pick<PolarSubscription, 'current_period_start' | 'current_period_end'>, now: Date,
): number | null {
    const start = Date.parse(subscription.current_period_start ?? '');
    const end = Date.parse(subscription.current_period_end ?? '');
    const at = now.getTime();
    return start <= at && at < end ? (end - at) / (end - start) : null;
}

export function readPolarAccountPlanFacts(
    subscription: PolarSubscription,
    plans: AccountPlanBindings,
): Readonly<AccountPlanRenewalTargetV1 & PolarAccountPlanRenewalFacts> | null {
    const planId = resolvePolarBillingProductKind(subscription, plans);
    const plan = plans.find(candidate => candidate.id === planId);
    if (!plan) return null;
    const binding = plan.prices.find(price => price.polarProductId && price.polarProductId === subscription.product_id);
    const interval = subscription.recurring_interval?.toLowerCase();
    if (!interval || !isPolarAccountPlanInterval(plan.id, interval) || (binding && binding.interval !== interval)) return null;
    if (interval === 'month' && !isMonthlySubscription(subscription)) return null;
    if (interval === 'year' && (!subscription.product_id || subscription.recurring_interval_count !== 1
        || (!binding && !hasYearlyPlusProductTag(subscription)))) return null;
    const current = { planId: plan.id, interval };
    const pending = findMappedPolarAccountPlanProduct(plans, subscription.pending_update?.product_id);
    return { ...current, ...readPolarAccountPlanRenewalFacts(current, pending) };
}

function isIdentifiedBackupVaultProduct(item: PolarOrder | PolarSubscription, config: BackupVaultConfig | null): boolean {
    if (resolveBackupVaultTierByProductId(config, item.product_id ?? undefined)) return true;
    return isBackupVaultProductKind(productKind(item));
}

export function isBackupVaultProductKind(kind: string | null): boolean {
    return kind === 'backup_vault' || BACKUP_VAULT_TIER_IDS.some(id => id === kind);
}

/** Recover a legacy Vault lapse receipt when its older lapse marker lacks purchase identity. */
export function isIdentifiedBackupVaultOrder(order: PolarOrder, config: BackupVaultConfig | null): boolean {
    return isIdentifiedBackupVaultProduct(order, config);
}

/** Find declared Vault products independently of any previously verified Account grant. */
export function isIdentifiedLiveBackupVaultSubscription(subscription: PolarSubscription, config: BackupVaultConfig): boolean {
    return LIVE_SUBSCRIPTION_STATUSES.has(subscription.status) && isIdentifiedBackupVaultProduct(subscription, config);
}

/** Adapter for products with a single monthly period. */
export function isMonthlySubscription(
    item: Pick<PolarSubscription, 'product' | 'metadata' | 'recurring_interval' | 'recurring_interval_count'>,
): boolean {
    // Older subscription responses omit the count for a single interval.
    const { recurring_interval_count: count = 1 } = item;
    if (!isMonthlyBillingPeriod(item.recurring_interval, count)) return false;
    const metadataInterval = item.product?.metadata?.happier_interval ?? item.metadata?.happier_interval;
    if (typeof metadataInterval === 'string') {
        const normalized = metadataInterval.toLowerCase();
        if (normalized !== 'month' && normalized !== 'monthly') return false;
    }
    return true;
}

/** Only a mapped live monthly subscription confers a verified Vault tier. */
export function readLiveBackupVaultTier(config: BackupVaultConfig, subscription: PolarSubscription) {
    const productId = subscription.product_id;
    if (!productId || !LIVE_SUBSCRIPTION_STATUSES.has(subscription.status) || !isMonthlySubscription(subscription)) return null;
    const tier = resolveBackupVaultTierByProductId(config, productId);
    if (!tier) return null;
    const pending = resolveBackupVaultTierByProductId(config, subscription.pending_update?.product_id ?? undefined);
    return { tier, productId, pendingTier: pending && pending.storageBytes !== tier.storageBytes ? pending : null };
}

/** Keep an existing Vault grant or lapse receipt when the catalog cannot rule out a live price replacement. */
export function isPossibleActiveBackupVaultSubscription(
    subscription: PolarSubscription,
    config: BackupVaultConfig,
    previouslyVerified?: Readonly<{ productId: string; subscriptionId?: string }>,
): boolean {
    if (!LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) return false;
    if (subscription.product_id === previouslyVerified?.productId) return true;
    if (isIdentifiedBackupVaultProduct(subscription, config)) return true;
    if (productKind(subscription) !== null || !previouslyVerified) return false;
    return previouslyVerified.subscriptionId === undefined
        ? isMonthlySubscription(subscription)
        : previouslyVerified.subscriptionId === subscription.id;
}
