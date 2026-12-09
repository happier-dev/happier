import type { PlansConfigV1 } from '@happier-dev/protocol';

import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';

import { selectPolarAccountPlanSubscription } from './accountPlanSubscription';
import { deriveRevenueCatFacts } from './billingFacts';
import { PolarRequestError, type PolarClient, type PolarOrder, type PolarReferralDiscountClient, type PolarSubscription } from './polarClient';
import { RevenueCatRequestError, type RevenueCatClient, type RevenueCatSubscriber } from './revenueCatClient';

const REWARD_CAP_USD_CENTS = 1_900;

export function customerReferralRewardValue(planAmountMinor: number, friendAmountMinor: number): number {
    return Math.min(planAmountMinor, friendAmountMinor, REWARD_CAP_USD_CENTS);
}
const MAX_REWARDS_PER_YEAR = 12;
const MILLIS_PER_DAY = 86_400_000;

export type ReferralCreditRecipient = Readonly<{ id: string; source: 'polar' | 'play' }>;

function isSettledUsdOrder(order: PolarOrder): boolean {
    return (order.status === 'paid' || order.status === 'partially_refunded')
        && order.paid !== false && (order.net_amount ?? 0) > (order.refunded_amount ?? 0);
}

export function isReversedPolarReferralOrder(order: PolarOrder): boolean {
    const netAmount = order.net_amount ?? 0;
    return order.status === 'refunded' || (netAmount > 0 && (order.refunded_amount ?? 0) >= netAmount);
}

export async function revokeUnusedReferralRewardsForOrderInTx(tx: Tx, orderId: string): Promise<void> {
    await tx.customerReferralReward.updateMany({
        where: { state: { in: ['pending', 'qualified'] }, OR: [{ firstOrderId: orderId }, { renewalOrderId: orderId }] },
        data: { state: 'revoked' },
    });
}

function isRecognizedMonthlyInvoice(order: PolarOrder): boolean {
    return Boolean(order.subscription_id) && order.currency?.toLowerCase() === 'usd';
}

function monthlyOrders(orders: readonly PolarOrder[], accountId: string, config: PlansConfigV1) {
    const prices = new Map(config.plans.flatMap(({ prices }) => prices
        .filter(price => price.interval === 'month' && price.currency.toLowerCase() === 'usd' && price.polarProductId)
        .map(price => [price.polarProductId, price.amountMinor] as const)));
    return orders.flatMap(order => {
        if (order.customer?.external_id !== accountId || !isRecognizedMonthlyInvoice(order)) return [];
        const amount = prices.get(order.product_id ?? undefined);
        const at = Date.parse(order.created_at);
        return amount && Number.isFinite(at) ? [{ order, amount, at }] : [];
    }).sort((a, b) => a.at - b.at || a.order.id.localeCompare(b.order.id));
}

/** Earn from verified paid orders inside the existing serializable billing reconciliation. */
export async function earnCustomerReferralRewardInTx(tx: Tx, input: Readonly<{
    accountId: string;
    orders: readonly PolarOrder[];
    config: PlansConfigV1;
}>): Promise<ReferralCreditRecipient | undefined> {
    const { accountId, orders, config } = input;
    const attribution = await tx.accountReferralAttribution.findUnique({
        where: { accountId, source: 'customer' }, select: {
            referralCode: true,
            polarDiscounts: { where: { scope: 'personal' }, select: { discountId: true, productId: true } },
        },
    });
    if (!attribution?.polarDiscounts.length) return;
    const productsByDiscount = new Map(attribution.polarDiscounts.map(row => [row.discountId, row.productId]));
    const invoices = monthlyOrders(orders, accountId, config);
    let referrer: ReferralCreditRecipient | undefined;
    for (const initial of invoices) {
        const { order } = initial;
        if (order.billing_reason !== 'subscription_create' || !order.product_id || !order.discount_id
            || productsByDiscount.get(order.discount_id) !== order.product_id) continue;
        await recordPolarFirstMonthRedemptionInTx(tx, order, order.discount_id);
        referrer = await recordRewardInTx(tx, initial, attribution.referralCode, invoices) ?? referrer;
    }
    return referrer;
}

/** Match the Team's first paid discount to its buyer, even if the billed Team changes owners. */
export async function earnTeamCustomerReferralRewardsInTx(
    tx: Tx, teamId: string, productId: string, orders: readonly PolarOrder[],
): Promise<readonly ReferralCreditRecipient[]> {
    const referrers = new Map<string, ReferralCreditRecipient>();
    const invoices = orders.flatMap(order => {
        if (order.metadata?.team_id !== teamId || order.product_id !== productId || !isRecognizedMonthlyInvoice(order)) return [];
        const at = Date.parse(order.created_at);
        return Number.isFinite(at) ? [{ order, at, amount: order.net_amount ?? 0 }] : [];
    }).sort((a, b) => a.at - b.at || a.order.id.localeCompare(b.order.id));
    for (const initial of invoices) {
        if (initial.order.billing_reason !== 'subscription_create' || !initial.order.discount_id) continue;
        const discount = await tx.polarCustomerReferralDiscount.findUnique({
            where: { discountId: initial.order.discount_id, productId, scope: `team:${teamId}` },
            select: { attribution: { select: { referralCode: true, source: true } } },
        });
        if (discount?.attribution.source === 'customer') {
            await recordPolarFirstMonthRedemptionInTx(tx, initial.order, initial.order.discount_id);
            const referrer = await recordRewardInTx(tx, initial, discount.attribution.referralCode, invoices);
            if (referrer) referrers.set(referrer.id, referrer);
        }
    }
    return [...referrers.values()];
}

async function recordPolarFirstMonthRedemptionInTx(tx: Tx, order: PolarOrder, discountId: string): Promise<void> {
    if (!isSettledUsdOrder(order) && !isReversedPolarReferralOrder(order)) return;
    await tx.polarCustomerReferralDiscount.updateMany({
        where: { discountId, settledOrderId: null },
        data: { settledOrderId: order.id },
    });
}

type ReferralInvoice = Readonly<{ order: PolarOrder; at: number; amount: number }>;

async function recordRewardInTx(tx: Tx, initial: ReferralInvoice, referralCode: string, invoices: readonly ReferralInvoice[]) {
    const firstOrderId = initial.order.id;
    const existing = await tx.customerReferralReward.findUnique({
        where: { firstOrderId }, select: { state: true, renewalOrderId: true },
    });
    if (existing && existing.state !== 'pending' && existing.state !== 'qualified') return;
    const reversed = isReversedPolarReferralOrder(initial.order) ? initial : invoices.find(
        ({ order }) => order.id === existing?.renewalOrderId && isReversedPolarReferralOrder(order),
    );
    if (reversed) {
        if (existing) await revokeUnusedReferralRewardsForOrderInTx(tx, reversed.order.id);
        return;
    }
    if (existing?.state === 'qualified' || !isSettledUsdOrder(initial.order)) return;
    const renewal = invoices.find(({ order, at }) => order.billing_reason === 'subscription_cycle'
        && order.subscription_id === initial.order.subscription_id && at > initial.at && isSettledUsdOrder(order));
    return recordVerifiedReferralMilestoneInTx(tx, firstOrderId, referralCode, renewal && {
        id: renewal.order.id, amount: renewal.amount, at: new Date(renewal.at),
    });
}

export async function recordVerifiedReferralMilestoneInTx(
    tx: Tx, firstOrderId: string, referralCode: string,
    renewal: Readonly<{ id: string; amount: number; at: Date }> | undefined,
) {
    const existing = await tx.customerReferralReward.findUnique({ where: { firstOrderId }, select: { state: true } });
    if (existing && existing.state !== 'pending') return;
    const referrer = await tx.account.findUnique({
        where: { customerReferralCode: referralCode }, select: { id: true, planSource: true },
    });
    if (!referrer) return;
    if (!existing) await tx.customerReferralReward.create({ data: { firstOrderId, referrerId: referrer.id } });
    if (!renewal) return;
    const earnedAt = renewal.at;
    const year = earnedAt.getUTCFullYear();
    const rewardsThisYear = await tx.customerReferralReward.count({
        where: { referrerId: referrer.id, state: { in: ['qualified', 'applied'] },
            earnedAt: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
    });
    const state = rewardsThisYear < MAX_REWARDS_PER_YEAR ? 'qualified' : 'expired';
    await tx.customerReferralReward.update({ where: { firstOrderId }, data: {
        state, renewalOrderId: renewal.id, friendAmountMinor: renewal.amount, earnedAt,
    } });
    if (state === 'qualified' && (referrer.planSource === 'polar' || referrer.planSource === 'play')) {
        return { id: referrer.id, source: referrer.planSource } satisfies ReferralCreditRecipient;
    }
}

/** The paid provider invoice is the receipt. Preparing or attaching a coupon leaves the credit available. */
export async function settlePolarCustomerReferralCreditsInTx(
    tx: Tx, accountId: string, orders: readonly PolarOrder[], now: Date,
): Promise<void> {
    const ids = orders.flatMap(order => {
        if (order.customer?.external_id !== accountId || !order.discount_id || order.status !== 'paid' || order.paid === false) return [];
        if (order.billing_reason !== 'subscription_create' && order.billing_reason !== 'subscription_cycle') return [];
        return [order.discount_id];
    });
    if (!ids.length) return;
    await tx.customerReferralReward.updateMany({
        where: { referrerId: accountId, state: 'qualified', polarDiscountId: { in: ids } },
        data: { state: 'applied', deliveredAt: now },
    });
}

/** One earned credit can cover one invoice across the eligible monthly products. */
export async function preparePolarCustomerReferralCredit(
    polar: Pick<PolarReferralDiscountClient, 'createReferralDiscount'>,
    accountId: string,
    productId: string,
    config: PlansConfigV1,
): Promise<string | null> {
    const prices = config.plans.flatMap(({ prices }) => prices).flatMap(price =>
        price.interval === 'month' && price.currency.toLowerCase() === 'usd' && price.amountMinor > 0 && price.polarProductId
            ? [{ productId: price.polarProductId, amountMinor: price.amountMinor }] : []);
    if (!prices.some(price => price.productId === productId)) return null;
    const availableCredit = { referrerId: accountId, state: 'qualified', appleCodeDigest: null, playDeferralEndsAt: null };
    const reward = await db.customerReferralReward.findFirst({
        where: availableCredit,
        orderBy: [{ earnedAt: 'asc' }, { firstOrderId: 'asc' }],
        select: { firstOrderId: true, friendAmountMinor: true, polarDiscountId: true },
    });
    if (!reward) return null;
    if (reward.polarDiscountId) return reward.polarDiscountId;
    // Polar bounds a fixed discount by the invoice subtotal, including on a cheaper plan.
    const amount = customerReferralRewardValue(Math.max(...prices.map(price => price.amountMinor)), reward.friendAmountMinor);
    if (amount <= 0) return null;
    const products = [...new Set(prices.map(price => price.productId))];
    const created = await polar.createReferralDiscount(products, amount, 'reward');
    const { count } = await db.customerReferralReward.updateMany({
        where: { ...availableCredit, firstOrderId: reward.firstOrderId, polarDiscountId: null },
        data: { polarDiscountId: created },
    });
    if (count === 1) return created;
    const winner = await db.customerReferralReward.findFirst({
        where: { ...availableCredit, firstOrderId: reward.firstOrderId },
        select: { polarDiscountId: true },
    });
    return winner?.polarDiscountId ?? null;
}

async function preparePolarReferralCreditForRenewal(
    polar: PolarReferralDiscountClient,
    accountId: string,
    config: PlansConfigV1,
    subscriptions: readonly PolarSubscription[],
): Promise<void> {
    const match = selectPolarAccountPlanSubscription(subscriptions, config);
    if (match.status !== 'single') return;
    const subscription = match.subscription;
    const productId = subscription.product_id;
    if (subscription.status !== 'active' || subscription.cancel_at_period_end !== false
        || subscription.discount_id !== null || !productId || subscription.currency?.toLowerCase() !== 'usd') return;
    const discountId = await preparePolarCustomerReferralCredit(polar, accountId, productId, config);
    if (discountId) await polar.setReferralDiscount(subscription.id, discountId);
}

export async function schedulePolarReferralCreditsForRenewal(
    polar: Partial<Pick<PolarClient, 'listSubscriptionsForRef' | keyof PolarReferralDiscountClient>>,
    config: PlansConfigV1,
    referrers: ReadonlyMap<string, readonly PolarSubscription[] | null>,
): Promise<void> {
    if (!polar.listSubscriptionsForRef || !polar.createReferralDiscount || !polar.setReferralDiscount) return;
    const discountClient = {
        createReferralDiscount: polar.createReferralDiscount,
        setReferralDiscount: polar.setReferralDiscount,
    };
    for (const [accountId, knownSubscriptions] of referrers) {
        try {
            const subscriptions = knownSubscriptions ?? await polar.listSubscriptionsForRef(accountId);
            await preparePolarReferralCreditForRenewal(discountClient, accountId, config, subscriptions);
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: 'billing', level: 'warn' }, 'Polar referral credit remains available for a later invoice');
        }
    }
}

export async function schedulePlayReferralCredits(
    revenueCat: RevenueCatClient,
    config: PlansConfigV1,
    referrers: ReadonlyMap<string, RevenueCatSubscriber | null>,
    now: Date,
): Promise<void> {
    if (!revenueCat.deferPlaySubscription) return;
    for (const [referrerId, knownSubscriber] of referrers) {
        const reward = await db.customerReferralReward.findFirst({
            where: { referrerId, state: 'qualified', appleCodeDigest: null, polarDiscountId: null },
            orderBy: [{ earnedAt: 'asc' }, { firstOrderId: 'asc' }],
            select: { firstOrderId: true, friendAmountMinor: true, playDeferralProductId: true, playDeferralEndsAt: true },
        });
        if (!reward) continue;
        try {
            const subscriber = knownSubscriber ?? await revenueCat.readSubscriber(referrerId);
            const { plan } = deriveRevenueCatFacts(subscriber, config.plans.map(({ id }) => id), now);
            if (plan?.source !== 'play' || !plan.renews || plan.voiceBillingBlocked || !plan.endsAt) continue;
            const productId = subscriber?.entitlements[plan.planId]?.product_identifier;
            const subscription = productId === undefined ? undefined : subscriber?.subscriptions[productId];
            const price = config.plans.find(({ id }) => id === plan.planId)?.prices.find(price =>
                price.storeProductId === productId && price.interval === 'month' && price.currency.toLowerCase() === 'usd');
            if (!productId || !subscription || subscription.ownership_type === 'FAMILY_SHARED' || !price || price.amountMinor <= 0) continue;
            const currentExpiry = plan.endsAt.getTime();
            const days = Math.floor(30 * customerReferralRewardValue(price.amountMinor, reward.friendAmountMinor) / price.amountMinor);
            if (days < 1) continue;
            let expiry = reward.playDeferralEndsAt;
            if (expiry) {
                if (reward.playDeferralProductId !== productId || currentExpiry > expiry.getTime()) continue;
            } else {
                expiry = new Date(currentExpiry + days * MILLIS_PER_DAY);
                const { count } = await db.customerReferralReward.updateMany({
                    where: { firstOrderId: reward.firstOrderId, state: 'qualified', appleCodeDigest: null, polarDiscountId: null, playDeferralEndsAt: null },
                    data: { playDeferralProductId: productId, playDeferralEndsAt: expiry },
                });
                if (count === 0) continue;
            }
            // Retry the same absolute expiry. A provider response lost after
            // application is acknowledged by the next verified subscriber read.
            if (currentExpiry < expiry.getTime()) {
                const updated = await revenueCat.deferPlaySubscription(referrerId, productId, expiry.getTime());
                if (Date.parse(updated.subscriptions[productId]?.expires_date ?? '') !== expiry.getTime()) continue;
            }
            await db.customerReferralReward.updateMany({
                where: { firstOrderId: reward.firstOrderId, state: 'qualified', playDeferralEndsAt: expiry },
                data: { state: 'applied', deliveredAt: now },
            });
        } catch (error) {
            if (!(error instanceof RevenueCatRequestError)) throw error;
            log({ module: 'billing', level: 'warn' }, 'Play referral credit remains available for a later renewal');
        }
    }
}

/** Replayed webhooks can finish provider removal after the ledger has committed. */
export async function removeRevokedPolarReferralCredits(
    polar: Pick<PolarClient, 'listSubscriptionsForRef'> & Pick<PolarReferralDiscountClient, 'setReferralDiscount'>,
    orderId: string,
): Promise<void> {
    const rewards = await db.customerReferralReward.findMany({
        where: { state: 'revoked', polarDiscountId: { not: null }, OR: [{ firstOrderId: orderId }, { renewalOrderId: orderId }] },
        select: { referrerId: true, polarDiscountId: true },
    });
    for (const { referrerId, polarDiscountId } of rewards) {
        const subscriptions = await polar.listSubscriptionsForRef(referrerId);
        const applied = subscriptions.find(subscription => subscription.discount_id === polarDiscountId);
        if (applied) await polar.setReferralDiscount(applied.id, null);
    }
}
