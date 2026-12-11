import type { AccountPlanSwitchEstimateV1, PlansConfigV1 } from '@happier-dev/protocol';

import { readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { readVoicePacksConfig } from '@/app/voice/voicePacksConfig';

import { LIVE_SUBSCRIPTION_STATUSES } from './billingFacts';
import type { PolarClient, PolarSubscription } from './polarClient';
import { isMonthlySubscription } from './polarProductFacts';

type PolarPlanRefusal = Readonly<{ status: 'none' }>
    | Readonly<{ status: 'ambiguous' }>
    | Readonly<{ status: 'unrecognized' }>;

/** Match a person's live Polar plan obligation, regardless of its billing period. */
export async function readPolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'>,
    accountId: string,
    config: PlansConfigV1,
    env: NodeJS.ProcessEnv,
) {
    return selectPolarAccountPlanSubscription(await polar.listSubscriptionsForRef(accountId), config, env);
}

export function selectPolarAccountPlanSubscription(
    subscriptions: readonly PolarSubscription[],
    config: PlansConfigV1,
    env: NodeJS.ProcessEnv,
): PolarPlanRefusal | Readonly<{ status: 'single'; subscription: PolarSubscription }> {
    const planProducts = new Set(config.plans.flatMap(plan => plan.prices.map(price => price.polarProductId)));
    const voice = readVoicePacksConfig(env);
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
        if (!LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) continue;
        const productId = subscription.product_id;
        if (!productId) return { status: 'unrecognized' };
        if (planProducts.has(productId)) {
            matches.push(subscription);
        } else if (!otherProducts.has(productId)) {
            return { status: 'unrecognized' };
        }
    }
    const [match, duplicate] = matches;
    if (duplicate) return { status: 'ambiguous' };
    return match ? { status: 'single', subscription: match } : { status: 'none' };
}

/** Estimate the remaining-period upgrade from verified Polar facts and the selected catalog price. */
export async function estimatePolarAccountPlanSwitch(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'>,
    accountId: string,
    config: PlansConfigV1,
    target: PlansConfigV1['plans'][number]['prices'][number],
    now: Date,
    env: NodeJS.ProcessEnv,
): Promise<AccountPlanSwitchEstimateV1 | Readonly<{ error: 'polar_subscription_active' }>> {
    const found = await readPolarAccountPlanSubscription(polar, accountId, config, env);
    if (found.status === 'unrecognized') return { error: 'polar_subscription_active' };
    if (found.status !== 'single') return { estimate: null };
    const subscription = found.subscription;
    if (!isMonthlySubscription(subscription)) return { error: 'polar_subscription_active' };
    const currency = subscription.currency?.toLowerCase();
    const currentAmount = subscription.amount;
    if (subscription.status !== 'active' || subscription.recurring_interval_count !== 1
        || subscription.discount_id !== null || !subscription.product_id
        || subscription.product_id === target.polarProductId
        || !config.plans.some(plan => plan.prices.some(price => price.interval === 'month' && price.polarProductId === subscription.product_id))
        || !currency || !/^[a-z]{3}$/.test(currency) || currency !== target.currency.toLowerCase()
        || currentAmount == null || !Number.isSafeInteger(currentAmount) || currentAmount < 0
        || target.amountMinor <= currentAmount) return { estimate: null };
    const start = Date.parse(subscription.current_period_start ?? '');
    const end = Date.parse(subscription.current_period_end ?? '');
    const at = now.getTime();
    if (!(start <= at && at < end)) return { estimate: null };
    return { estimate: { amountMinor: Math.round((target.amountMinor - currentAmount) * ((end - at) / (end - start))), currency } };
}

export async function changePolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'> & Readonly<{ changeSubscriptionProduct(subscriptionId: string, productId: string, effectiveAt?: 'now' | 'renewal'): Promise<void> }>,
    accountId: string,
    config: PlansConfigV1,
    productId: string,
    env: NodeJS.ProcessEnv,
    effectiveAt: 'now' | 'renewal' = 'now',
    admitIntake?: (currentProductId: string | undefined) => Promise<boolean>,
): Promise<PolarPlanRefusal
    | Readonly<{ status: 'capacity_reached' }>
    | Readonly<{ status: 'changed'; subscriptionId: string }> | Readonly<{ status: 'unchanged'; subscriptionId: string }>> {
    const found = await readPolarAccountPlanSubscription(polar, accountId, config, env);
    if (found.status === 'ambiguous' || found.status === 'unrecognized') return found;
    if (found.status === 'single' && !isMonthlySubscription(found.subscription)) return { status: 'unrecognized' };
    if (found.status === 'single' && found.subscription.product_id === productId) {
        return { status: 'unchanged', subscriptionId: found.subscription.id };
    }
    const currentProductId = found.status === 'single' ? found.subscription.product_id : undefined;
    if (admitIntake && !await admitIntake(currentProductId)) return { status: 'capacity_reached' };
    if (found.status === 'none') return found;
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
    env: NodeJS.ProcessEnv,
): Promise<PolarPlanRefusal
    | Readonly<{ status: 'revoked'; subscriptionId: string }> | Readonly<{ status: 'scheduled'; subscriptionId: string }>> {
    const found = await readPolarAccountPlanSubscription(polar, accountId, config, env);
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
