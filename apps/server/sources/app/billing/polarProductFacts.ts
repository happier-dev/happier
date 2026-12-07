import { BACKUP_VAULT_TIER_IDS, resolveBackupVaultTierByProductId, type BackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { LIVE_SUBSCRIPTION_STATUSES } from './billingFacts';
import type { PolarOrder, PolarSubscription } from './polarClient';

export function productKind(item: PolarSubscription | PolarOrder): string | null {
    const kind = item.product?.metadata?.happier_kind;
    return typeof kind === 'string' ? kind : null;
}

/** Recover a legacy Vault lapse receipt when its older lapse marker lacks purchase identity. */
export function isIdentifiedBackupVaultOrder(order: PolarOrder, config: BackupVaultConfig | null): boolean {
    if (resolveBackupVaultTierByProductId(config, order.product_id ?? undefined)) return true;
    const kind = productKind(order);
    return kind === 'backup_vault' || BACKUP_VAULT_TIER_IDS.some(id => id === kind);
}

/** Monthly-only launch rule: missing, yearly and annual intervals never grant access. */
export function isMonthlySubscription(item: PolarSubscription): boolean {
    if (item.recurring_interval?.toLowerCase() !== 'month') return false;
    const metadataInterval = item.product?.metadata?.happier_interval ?? item.metadata?.happier_interval;
    if (typeof metadataInterval === 'string') {
        const normalized = metadataInterval.toLowerCase();
        if (normalized === 'year' || normalized === 'annual') return false;
    }
    return true;
}

/** Keep an existing Vault grant or lapse receipt when the catalog cannot rule out a live price replacement. */
export function isPossibleActiveBackupVaultSubscription(
    subscription: PolarSubscription,
    config: BackupVaultConfig,
    previouslyVerified?: Readonly<{ productId: string; subscriptionId?: string }>,
): boolean {
    if (!LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) return false;
    if (subscription.product_id === previouslyVerified?.productId) return true;
    if (resolveBackupVaultTierByProductId(config, subscription.product_id)) return true;
    const kind = productKind(subscription);
    if (kind === 'backup_vault' || BACKUP_VAULT_TIER_IDS.some(id => id === kind)) return true;
    if (kind !== null || !previouslyVerified) return false;
    return previouslyVerified.subscriptionId === undefined
        ? isMonthlySubscription(subscription)
        : previouslyVerified.subscriptionId === subscription.id;
}
