import type { AccountPlanSwitchEstimateV1, BillingPlanChangeInputV1, PlansConfigV1 } from '@happier-dev/protocol';

import { readVoicePacksConfig } from '@/app/voice/voicePacksConfig';
import { log } from '@/utils/logging/log';

import { LIVE_SUBSCRIPTION_STATUSES, readPolarPlanSubscriptionState } from './billingFacts';
import { PolarChangeUnconfirmedError, PolarRequestError, type PolarAccountSessionClient, type PolarClient, type PolarSubscription, type PolarTeamClient } from './polarClient';
import { writeConfirmedPolarAccountPlanChange } from './reconcileBilling';
import { readPolarAccountPlanFacts, readRemainingPolarPeriodShare, selectPolarAccountPlanSubscription, type PolarPlanRefusal } from './polarProductFacts';
import { isNewAccountSubscriberIntake } from './subscriberIntake';

type PlanPrice = PlansConfigV1['plans'][number]['prices'][number];

function effectivePlanSwitchTime(
    plans: PlansConfigV1['plans'],
    current: Readonly<{ planId: string; interval: PlanPrice['interval'] }>,
    targetPlanId: string,
    target: PlanPrice,
) {
    if (current.planId === targetPlanId) {
        return current.interval === 'year' && target.interval === 'month' ? 'renewal' : 'now';
    }
    return isNewAccountSubscriberIntake(plans, targetPlanId, current.planId) ? 'now' : 'renewal';
}

/** Match a person's live Polar plan obligation, regardless of its billing period. */
export async function readPolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'>,
    accountId: string,
    config: PlansConfigV1,
    env: NodeJS.ProcessEnv,
) {
    return selectPolarAccountPlanSubscription(await polar.listSubscriptionsForRef(accountId), config, env, readVoicePacksConfig(env));
}

/** Estimate a change from verified Polar facts and the selected catalog price. */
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
    const current = readPolarAccountPlanFacts(subscription, config.plans);
    if (!current) return { error: 'polar_subscription_active' };
    const targetPlanId = config.plans.find(plan => plan.prices.includes(target))?.id;
    if (!targetPlanId) return { estimate: null };
    const end = Date.parse(subscription.current_period_end ?? '');
    const at = now.getTime();
    const startsAt = Number.isFinite(end) && end > at ? new Date(end).toISOString() : undefined;
    const targetCurrency = target.currency.toLowerCase();
    if (subscription.product_id === target.polarProductId) return { estimate: null };
    if (effectivePlanSwitchTime(config.plans, current, targetPlanId, target) === 'renewal') {
        if (!startsAt) return { estimate: null };
        return {
            estimate: { amountMinor: 0, currency: targetCurrency, startsAt },
        };
    }
    const currency = subscription.currency?.toLowerCase();
    // Polar credits unused time from its own amount, after a discount. The discount may also lower the new plan's
    // first bill, so the estimate is never below what is charged.
    const currentAmount = subscription.amount;
    const changesInterval = current.interval !== target.interval;
    const remaining = readRemainingPolarPeriodShare(subscription, now);
    if (subscription.status !== 'active' || subscription.recurring_interval_count !== 1
        || !subscription.product_id
        || !currency || !/^[a-z]{3}$/.test(currency) || currency !== targetCurrency
        || currentAmount == null || !Number.isSafeInteger(currentAmount) || currentAmount < 0
        || remaining === null) return { estimate: null };
    if (!changesInterval) {
        return { estimate: target.amountMinor > currentAmount
            ? { amountMinor: Math.round((target.amountMinor - currentAmount) * remaining), currency }
            : null };
    }
    const due = target.amountMinor - Math.round(currentAmount * remaining);
    return {
        estimate: { amountMinor: Math.max(0, due), currency, ...(due < 0 && { creditMinor: -due }) },
    };
}

function isPolarRequestRefusal(error: PolarRequestError): boolean {
    return error.status !== null && error.status >= 400 && error.status < 500;
}

/** A failed reply to a subscription write leaves the change unconfirmed unless Polar refused it. */
export async function writePolarSubscriptionChange<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await write();
    } catch (error) {
        if (error instanceof PolarRequestError && !isPolarRequestRefusal(error)) {
            throw new PolarChangeUnconfirmedError(error.message, error.status);
        }
        throw error;
    }
}

/** Polar changes no subscription that is set to end, and paying for a change means keeping it. */
export async function changeKeptPolarSubscription<T>(
    polar: Pick<PolarTeamClient, 'resumeSubscription' | 'cancelSubscriptionAtPeriodEnd'>,
    subscription: Pick<PolarSubscription, 'id' | 'cancel_at_period_end'>,
    change: () => Promise<T>,
    readSubscriptions: () => Promise<readonly Pick<PolarSubscription, 'id' | 'cancel_at_period_end'>[]>,
): Promise<T> {
    const resumes = subscription.cancel_at_period_end === true;
    let changeRequested = false;
    try {
        if (resumes) await polar.resumeSubscription(subscription.id);
        changeRequested = true;
        return await writePolarSubscriptionChange(change);
    } catch (error) {
        const failedRequest = error instanceof PolarRequestError;
        const refused = failedRequest && isPolarRequestRefusal(error);
        // An uncertain change may already be charged. An uncertain resume could only have turned renewal on.
        const shouldRestore = changeRequested ? refused : failedRequest && !refused;
        if (resumes && shouldRestore) {
            try {
                await polar.cancelSubscriptionAtPeriodEnd(subscription.id);
            } catch (restoreError) {
                if (!(restoreError instanceof PolarRequestError)) throw restoreError;
                // A failed response can follow a successful restoration, so read back the scheduled end.
                const current = await readSubscriptions().catch((readError: unknown) => {
                    if (!(readError instanceof PolarRequestError)) throw readError;
                    return [];
                });
                if (current.find(candidate => candidate.id === subscription.id)?.cancel_at_period_end !== true) {
                    log({ module: 'billing', level: 'error', subscriptionId: subscription.id },
                        'Could not confirm cancellation was restored after an interrupted subscription change');
                    throw new PolarChangeUnconfirmedError('Polar did not confirm restoration of the scheduled cancellation', null);
                }
            }
        }
        throw error;
    }
}

export async function switchPolarSubscriptionProduct(
    polar: Pick<PolarAccountSessionClient, 'changeSubscriptionProduct' | 'resumeSubscription' | 'cancelSubscriptionAtPeriodEnd'>
        & Pick<PolarClient, 'listSubscriptionsForRef'>,
    accountId: string,
    subscription: Pick<PolarSubscription, 'id' | 'cancel_at_period_end'>,
    productId: string,
    proration: 'invoice' | 'prorate' | 'next_period',
) {
    return await changeKeptPolarSubscription(polar, subscription,
        () => polar.changeSubscriptionProduct(subscription.id, productId, proration),
        () => polar.listSubscriptionsForRef(accountId));
}

export async function changePolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'>
        & Pick<PolarAccountSessionClient, 'changeSubscriptionProduct' | 'clearPendingSubscriptionUpdate' | 'resumeSubscription' | 'cancelSubscriptionAtPeriodEnd'>,
    accountId: string,
    config: PlansConfigV1,
    productId: string,
    env: NodeJS.ProcessEnv,
    { effectiveAt, admitIntake, intervalChange, mayRenew, reviewedSource }: Readonly<{
        effectiveAt?: 'now' | 'renewal';
        intervalChange?: BillingPlanChangeInputV1['intervalChange'];
        reviewedSource?: BillingPlanChangeInputV1['reviewedSource'];
        admitIntake?: (currentPlanId: string | undefined) => Promise<boolean>;
        mayRenew: boolean;
    }>,
): Promise<PolarPlanRefusal
    | Readonly<{ status: 'capacity_reached' }> | Readonly<{ status: 'renewal_not_agreed' }> | Readonly<{ status: 'interval_review_required' }>
    | Readonly<{ status: 'plan_changed' }>
    | Readonly<{ status: 'changed'; subscriptionId: string }> | Readonly<{ status: 'unchanged'; subscriptionId: string }>> {
    const found = await readPolarAccountPlanSubscription(polar, accountId, config, env);
    if (found.status === 'ambiguous' || found.status === 'unrecognized') return found;
    if (found.status === 'none') {
        if (reviewedSource) return { status: 'plan_changed' };
        if (intervalChange !== 'keep' && admitIntake && !await admitIntake(undefined)) return { status: 'capacity_reached' };
        return found;
    }
    const subscription = found.subscription;
    const current = readPolarAccountPlanFacts(subscription, config.plans);
    if (!current) return { status: 'unrecognized' };
    const holdsProduct = subscription.product_id === productId;
    const targetPlan = config.plans.find(plan => plan.prices.some(price => price.polarProductId === productId));
    const targetPrice = targetPlan?.prices.find(price => price.polarProductId === productId);
    const timing = effectiveAt ?? (targetPlan && targetPrice
        ? effectivePlanSwitchTime(config.plans, current, targetPlan.id, targetPrice) : 'now');
    const alreadyPending = timing === 'renewal' && subscription.pending_update?.product_id === productId;
    // A reviewed Keep refers to the live term, even if the offer now sells a different Polar product.
    const keepsPendingChange = effectiveAt === undefined
        && (current.nextInterval !== undefined || (intervalChange === 'keep' && current.nextPlan !== undefined))
        && (holdsProduct || (intervalChange === 'keep' && reviewedSource !== undefined
            && targetPlan?.id === current.planId && targetPrice?.interval === current.interval));
    const changesInterval = !holdsProduct && targetPlan?.id === current.planId && targetPrice?.interval !== current.interval;
    const { renews } = readPolarPlanSubscriptionState(subscription);
    if (reviewedSource && reviewedSource.subscriptionId !== subscription.id) return { status: 'plan_changed' };
    // A reviewed Keep on the same subscription is unchanged once there is no switch left to clear.
    if (reviewedSource && (intervalChange !== 'keep' || keepsPendingChange)) {
        const periodEnd = Date.parse(subscription.current_period_end ?? '');
        if (reviewedSource.planId !== current.planId
            || reviewedSource.interval !== current.interval
            || reviewedSource.endsAt !== (Number.isNaN(periodEnd) ? null : periodEnd) || reviewedSource.renews !== renews) {
            return { status: 'plan_changed' };
        }
    }
    const confirmChange = (write: () => Promise<PolarSubscription | undefined>) =>
        writeConfirmedPolarAccountPlanChange(accountId, subscription, env, write);
    const reviewedNextPlan = reviewedSource?.nextPlan;
    if (reviewedNextPlan && (renews || intervalChange !== undefined
        || targetPlan?.id !== current.planId || targetPrice?.interval !== current.interval)) return { status: 'plan_changed' };
    if (intervalChange === 'keep') {
        if (keepsPendingChange) await confirmChange(() => writePolarSubscriptionChange(() => polar.clearPendingSubscriptionUpdate(subscription.id)));
        return { status: keepsPendingChange ? 'changed' : 'unchanged', subscriptionId: subscription.id };
    }
    if (intervalChange === 'reviewed' && targetPlan?.id !== current.planId) return { status: 'plan_changed' };
    // Older Apps send the same request for Keep and for a confirmed interval switch.
    if (changesInterval && !alreadyPending && effectiveAt === undefined && intervalChange !== 'reviewed') {
        return { status: 'interval_review_required' };
    }
    if (!renews && !mayRenew) return { status: 'renewal_not_agreed' };
    // Without the shown payer and term, only Keep and a request that leaves billing as it is can settle.
    if (!reviewedSource && (!renews || (!holdsProduct && !alreadyPending))) return { status: 'plan_changed' };
    if (!renews && (reviewedNextPlan || holdsProduct || alreadyPending)) {
        const nextPlan = current.nextPlan
            ?? (current.nextInterval && { planId: current.planId, interval: current.nextInterval });
        // Uncancel keeps the pending product. Selecting that product already reviews it.
        if (reviewedNextPlan || (!alreadyPending && subscription.pending_update?.product_id)) {
            if (!nextPlan || !reviewedNextPlan || nextPlan.planId !== reviewedNextPlan.planId
                || nextPlan.interval !== reviewedNextPlan.interval) return { status: 'plan_changed' };
        }
        await confirmChange(() => writePolarSubscriptionChange(() => polar.resumeSubscription(subscription.id)));
        return { status: 'changed', subscriptionId: subscription.id };
    }
    if (holdsProduct || alreadyPending) {
        if (keepsPendingChange) await confirmChange(() => writePolarSubscriptionChange(() => polar.clearPendingSubscriptionUpdate(subscription.id)));
        return { status: keepsPendingChange ? 'changed' : 'unchanged', subscriptionId: subscription.id };
    }
    if (admitIntake && !await admitIntake(current.planId)) return { status: 'capacity_reached' };
    // A dearer plan is paid for when it starts; otherwise ending it before the next bill would leave it unpaid.
    // Polar's own amount is after a discount, so the catalog price of the current product counts where it has one.
    const currentAmount = config.plans.flatMap(plan => plan.prices).find(price => price.polarProductId === subscription.product_id)
        ?.amountMinor ?? subscription.amount;
    const proration = timing === 'renewal' ? 'next_period'
        : targetPrice && currentAmount != null && targetPrice.amountMinor > currentAmount ? 'invoice' : 'prorate';
    await confirmChange(() => switchPolarSubscriptionProduct(polar, accountId, subscription, productId, proration));
    return { status: 'changed', subscriptionId: subscription.id };
}

export async function readPolarAccountPlanRevocation(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'>,
    accountId: string,
    subscriptionId: string,
    config: PlansConfigV1,
    env: NodeJS.ProcessEnv,
    previousCustomerId?: string | null,
) {
    const ended = (await polar.listSubscriptionsForRef(accountId)).find(item =>
        item.id === subscriptionId && item.status === 'canceled'
        && item.metadata?.reference_id === accountId && item.metadata.team_id == null);
    if (!ended || (previousCustomerId !== undefined && (ended.customer_id ?? null) !== previousCustomerId)
        || selectPolarAccountPlanSubscription([ended], config, env, readVoicePacksConfig(env), 'canceled').status !== 'single') return;
    const canceledAt = Date.parse(ended.canceled_at ?? '');
    const endedAt = Date.parse(ended.ended_at ?? '');
    if (!Number.isFinite(canceledAt) || !Number.isFinite(endedAt)) return;
    // Polar sets both timestamps together on immediate revocation. Period-end expiry retains the earlier cancellation time.
    if (canceledAt < endedAt) return { status: 'ended_normally' as const };
    if (canceledAt > endedAt) return { status: 'replaced' as const };
    return { status: 'revocation_observed' as const, subscriptionId: ended.id, customerId: ended.customer_id ?? null };
}

export async function cancelPolarAccountPlanSubscription(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'> & Pick<PolarAccountSessionClient, 'revokeSubscription' | 'cancelSubscriptionAtPeriodEnd'>,
    accountId: string,
    config: PlansConfigV1,
    timing: 'now' | 'period_end',
    env: NodeJS.ProcessEnv,
    /** The subscription somebody else's request was shown; any other one is left alone. */
    shown?: Readonly<{ subscriptionId: string | undefined }>,
): Promise<PolarPlanRefusal
    | Readonly<{ status: 'replaced' }>
    | Readonly<{ status: 'revoked' | 'revocation_observed' | 'scheduled'; subscriptionId: string; customerId: string | null }>> {
    const subscriptions = await polar.listSubscriptionsForRef(accountId);
    // A named subscription is that one, also while the person has a second one running.
    const found = selectPolarAccountPlanSubscription(shown?.subscriptionId === undefined ? subscriptions
        : subscriptions.filter(({ id }) => id === shown.subscriptionId), config, env, readVoicePacksConfig(env));
    if (found.status === 'none' && shown?.subscriptionId !== undefined) return { status: 'replaced' };
    if (found.status !== 'single') return found;
    const { id: subscriptionId, customer_id: customerId = null } = found.subscription;
    if (shown && shown.subscriptionId !== subscriptionId) return { status: 'replaced' };
    if (timing === 'period_end') {
        // Polar refuses to schedule the same cancellation twice, so a repeat reports the one it holds.
        if (!found.subscription.cancel_at_period_end) {
            await writeConfirmedPolarAccountPlanChange(accountId, found.subscription, env,
                () => writePolarSubscriptionChange(() => polar.cancelSubscriptionAtPeriodEnd(subscriptionId)));
        }
        return { status: 'scheduled', subscriptionId, customerId };
    }
    try {
        await writePolarSubscriptionChange(() => polar.revokeSubscription(subscriptionId));
    } catch (error) {
        if (!(error instanceof PolarChangeUnconfirmedError)) throw error;
        const observed = await readPolarAccountPlanRevocation(polar, accountId, subscriptionId, config, env, customerId).catch(readError => {
            if (readError instanceof PolarRequestError) throw error;
            throw readError;
        });
        if (!observed) throw error;
        if (observed.status !== 'revocation_observed') return { status: 'replaced' };
        return observed;
    }
    return { status: 'revoked', subscriptionId, customerId };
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
