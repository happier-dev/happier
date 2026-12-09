import type { AccountPlanSwitchEstimateV1, PlansConfigV1 } from '@happier-dev/protocol';

import { LIVE_SUBSCRIPTION_STATUSES } from './billingFacts';
import type { PolarClient, PolarSubscription } from './polarClient';
import { isMonthlySubscription } from './polarProductFacts';

/** Billing's one match for a person's live monthly Polar plan contract. */
export async function readPolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'>,
    accountId: string,
    config: PlansConfigV1,
) {
    return selectPolarAccountPlanSubscription(await polar.listSubscriptionsForRef(accountId), config);
}

export function selectPolarAccountPlanSubscription(
    subscriptions: readonly PolarSubscription[],
    config: PlansConfigV1,
): Readonly<{ status: 'none' }> | Readonly<{ status: 'single'; subscription: PolarSubscription }> | Readonly<{ status: 'ambiguous' }> {
    const planIds = new Set(config.plans.map((plan) => plan.id));
    const productIds = new Set(config.plans.flatMap((plan) => plan.prices.map((price) => price.polarProductId).filter(Boolean)));
    const matches = subscriptions.filter((subscription) =>
        LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)
        && isMonthlySubscription(subscription)
        && (planIds.has(String(subscription.product?.metadata?.happier_kind ?? ''))
            || (subscription.product_id !== undefined && productIds.has(subscription.product_id))),
    );
    if (matches.length > 1) return { status: 'ambiguous' };
    return matches.length === 1 ? { status: 'single', subscription: matches[0]! } : { status: 'none' };
}

/** Estimate the remaining-period upgrade from verified Polar facts and the selected catalog price. */
export async function estimatePolarAccountPlanSwitch(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'>,
    accountId: string,
    config: PlansConfigV1,
    target: PlansConfigV1['plans'][number]['prices'][number],
    now: Date,
): Promise<AccountPlanSwitchEstimateV1['estimate']> {
    const found = await readPolarAccountPlanSubscription(polar, accountId, config);
    if (found.status !== 'single') return null;
    const subscription = found.subscription;
    const currency = subscription.currency?.toLowerCase();
    const currentAmount = subscription.amount;
    if (subscription.status !== 'active' || subscription.recurring_interval_count !== 1
        || subscription.discount_id !== null || !subscription.product_id
        || subscription.product_id === target.polarProductId
        || !config.plans.some(plan => plan.prices.some(price => price.interval === 'month' && price.polarProductId === subscription.product_id))
        || !currency || !/^[a-z]{3}$/.test(currency) || currency !== target.currency.toLowerCase()
        || currentAmount == null || !Number.isSafeInteger(currentAmount) || currentAmount < 0
        || target.amountMinor <= currentAmount) return null;
    const start = Date.parse(subscription.current_period_start ?? '');
    const end = Date.parse(subscription.current_period_end ?? '');
    const at = now.getTime();
    if (!(start <= at && at < end)) return null;
    return { amountMinor: Math.round((target.amountMinor - currentAmount) * ((end - at) / (end - start))), currency };
}

export async function changePolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'> & Readonly<{ changeSubscriptionProduct(subscriptionId: string, productId: string, effectiveAt?: 'now' | 'renewal'): Promise<void> }>,
    accountId: string,
    config: PlansConfigV1,
    productId: string,
    effectiveAt: 'now' | 'renewal' = 'now',
): Promise<Readonly<{ status: 'none' }> | Readonly<{ status: 'ambiguous' }>
    | Readonly<{ status: 'changed'; subscriptionId: string }> | Readonly<{ status: 'unchanged'; subscriptionId: string }>> {
    const found = await readPolarAccountPlanSubscription(polar, accountId, config);
    if (found.status !== 'single') return found;
    if (found.subscription.product_id === productId) return { status: 'unchanged', subscriptionId: found.subscription.id };
    await polar.changeSubscriptionProduct(found.subscription.id, productId, effectiveAt);
    return { status: 'changed', subscriptionId: found.subscription.id };
}

export async function cancelPolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'> & Readonly<{
        revokeSubscription(subscriptionId: string): Promise<void>;
        cancelSubscriptionAtPeriodEnd(subscriptionId: string): Promise<void>;
    }>,
    accountId: string,
    config: PlansConfigV1,
    timing: 'now' | 'period_end',
): Promise<Readonly<{ status: 'none' }> | Readonly<{ status: 'ambiguous' }>
    | Readonly<{ status: 'revoked'; subscriptionId: string }> | Readonly<{ status: 'scheduled'; subscriptionId: string }>> {
    const found = await readPolarAccountPlanSubscription(polar, accountId, config);
    if (found.status !== 'single') return found;
    if (timing === 'period_end') {
        await polar.cancelSubscriptionAtPeriodEnd(found.subscription.id);
        return { status: 'scheduled', subscriptionId: found.subscription.id };
    }
    await polar.revokeSubscription(found.subscription.id);
    return { status: 'revoked', subscriptionId: found.subscription.id };
}

/** Erasure retires every subscription purchased for this Account, including add-ons and Vault. */
export async function cancelPolarAccountSubscriptionsForErasure(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'> & Readonly<{ revokeSubscription(subscriptionId: string): Promise<void> }>,
    accountId: string,
): Promise<void> {
    const subscriptions = await polar.listSubscriptionsForRef(accountId);
    for (const subscription of subscriptions) {
        if (LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) {
            await polar.revokeSubscription(subscription.id);
        }
    }
}
