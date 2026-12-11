import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { BACKUP_VAULT_TIER_IDS, resolveBackupVaultTierByProductId, type BackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { isMonthlyBillingPeriod, LIVE_SUBSCRIPTION_STATUSES } from './billingFacts';
import type { PolarOrder, PolarSubscription } from './polarClient';

export function productKind(item: PolarSubscription | PolarOrder): string | null {
    const kind = item.product?.metadata?.happier_kind;
    return typeof kind === 'string' ? kind : null;
}

export function resolvePolarBillingProductKind(
    item: PolarSubscription | PolarOrder,
    plans: readonly Pick<PlansConfigV1['plans'][number], 'id' | 'prices'>[],
): string | null {
    const productId = item.product_id;
    if (productId) {
        const configured = plans.find(plan => plan.prices.some(price => price.polarProductId === productId));
        if (configured) return configured.id;
    }
    const kind = productKind(item);
    // Older provider rows can lack a product ID, and custom catalogs can have metadata-only tiers.
    const taggedPlan = plans.find(plan => plan.id === kind);
    return productId && taggedPlan?.prices.some(price => price.polarProductId) ? null : kind;
}

function isIdentifiedBackupVaultProduct(item: PolarOrder | PolarSubscription, config: BackupVaultConfig | null): boolean {
    if (resolveBackupVaultTierByProductId(config, item.product_id ?? undefined)) return true;
    const kind = productKind(item);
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

/** Monthly-only launch rule: missing, yearly and annual intervals never grant access. */
export function isMonthlySubscription(item: PolarSubscription): boolean {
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
    return tier && { tier, productId };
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
