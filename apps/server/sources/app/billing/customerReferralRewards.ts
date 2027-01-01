import { readPlanStoreProductId, type PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { readVoicePacksConfig } from '@/app/voice/voicePacksConfig';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';

import { deriveRevenueCatFacts } from './billingFacts';
import { isPolarOrderOfCustomer, provePolarCustomer, type PolarCustomerProof } from './polarCheckoutReceipt';
import { PolarRequestError, type PolarClient, type PolarOrder, type PolarReferralDiscountClient, type PolarSubscription } from './polarClient';
import { isReversedPolarReferralOrder, readPolarReferralOrderCorrectionsInTx } from './polarOrderCorrections';
import { isMonthlySubscription, selectPolarAccountPlanSubscription } from './polarProductFacts';
import { RevenueCatRequestError, type RevenueCatClient, type RevenueCatSubscriber } from './revenueCatClient';

const REWARD_CAP_USD_CENTS = 1_900;

export function customerReferralRewardValue(planAmountMinor: number, friendAmountMinor: number): number {
    return Math.min(planAmountMinor, friendAmountMinor, REWARD_CAP_USD_CENTS);
}
const MAX_REWARDS_PER_YEAR = 12;
const MILLIS_PER_DAY = 86_400_000;

export type ReferralCreditRecipient = Readonly<{ id: string; source: 'polar' | 'play' }>;

function isPaidOrder(order: PolarOrder): boolean {
    return (order.status === 'paid' || order.status === 'partially_refunded') && order.paid !== false;
}

function isSettledUsdOrder(order: PolarOrder): boolean {
    return isPaidOrder(order) && (order.net_amount ?? 0) > (order.refunded_amount ?? 0);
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

function monthlyOrders(orders: readonly PolarOrder[], customer: PolarCustomerProof, config: PlansConfigV1) {
    const prices = new Map(config.plans.flatMap(({ prices }) => prices
        .filter(price => price.interval === 'month' && price.currency.toLowerCase() === 'usd' && price.polarProductId)
        .map(price => [price.polarProductId, price.amountMinor] as const)));
    return orders.flatMap(order => {
        if (!isPolarOrderOfCustomer(customer, order) || !isRecognizedMonthlyInvoice(order)) return [];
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
    customer?: PolarCustomerProof;
}>): Promise<ReferralCreditRecipient | undefined> {
    const { accountId, orders, config } = input;
    const attribution = await tx.accountReferralAttribution.findUnique({
        where: { accountId, source: 'customer' }, select: {
            referralCode: true,
            polarDiscounts: { where: { scope: 'personal' }, select: { discountId: true, productId: true, settledOrderId: true } },
        },
    });
    if (!attribution?.polarDiscounts.length) return;
    const discountsById = new Map(attribution.polarDiscounts.map(row => [row.discountId, row]));
    const invoices = monthlyOrders(orders, input.customer ?? provePolarCustomer(accountId), config);
    const candidates: Array<Readonly<{ initial: ReferralInvoice; discountId: string; settledOrderId: string | null }>> = [];
    for (const initial of invoices) {
        const { order } = initial;
        if (order.billing_reason !== 'subscription_create' || !order.product_id || !order.discount_id) continue;
        const discount = discountsById.get(order.discount_id);
        if (!discount || discount.productId !== order.product_id) continue;
        candidates.push({ initial, discountId: order.discount_id, settledOrderId: discount.settledOrderId });
    }
    if (candidates.length === 0) return;
    const batchCtx = await createReferralRewardBatchContextInTx(
        tx,
        candidates.map(({ initial }) => initial.order.id),
        [attribution.referralCode],
        invoices,
    );
    const settledDiscountIds = new Set(
        attribution.polarDiscounts.flatMap(row => row.settledOrderId !== null ? [row.discountId] : []),
    );
    const pendingRedemptions: Array<Readonly<{ discountId: string; orderId: string }>> = [];
    for (const { initial, discountId } of candidates) {
        if (!settledDiscountIds.has(discountId) && (isSettledUsdOrder(initial.order) || isReversedPolarReferralOrder(initial.order))) {
            settledDiscountIds.add(discountId);
            pendingRedemptions.push({ discountId, orderId: initial.order.id });
        }
    }
    await recordPolarFirstMonthRedemptionsBatchInTx(tx, pendingRedemptions);
    let referrer: ReferralCreditRecipient | undefined;
    for (const { initial } of candidates) {
        referrer = await recordRewardInTx(tx, initial, attribution.referralCode, batchCtx) ?? referrer;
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
    const initialCandidates = invoices.filter(
        (initial): initial is ReferralInvoice & Readonly<{ order: PolarOrder & Readonly<{ discount_id: string }> }> =>
            initial.order.billing_reason === 'subscription_create' && Boolean(initial.order.discount_id),
    );
    if (initialCandidates.length === 0) return [];
    const uniqueDiscountIds = [...new Set(initialCandidates.map(initial => initial.order.discount_id))];
    const discountsById = new Map<string, Readonly<{
        settledOrderId: string | null;
        attribution: Readonly<{ referralCode: string; source: string }>;
    }>>();
    const scope = `team:${teamId}`;
    for (const discountIds of portableQueryChunks({ values: uniqueDiscountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.polarCustomerReferralDiscount.findMany({
            where: { discountId: { in: [...discountIds] }, productId, scope },
            select: { discountId: true, settledOrderId: true, attribution: { select: { referralCode: true, source: true } } },
        });
        for (const row of rows) discountsById.set(row.discountId, row);
    }
    const matched: Array<Readonly<{ initial: ReferralInvoice; discountId: string; referralCode: string }>> = [];
    const settledDiscountIds = new Set<string>();
    for (const initial of initialCandidates) {
        const discount = discountsById.get(initial.order.discount_id);
        if (discount?.attribution.source !== 'customer') continue;
        if (discount.settledOrderId !== null) settledDiscountIds.add(initial.order.discount_id);
        matched.push({ initial, discountId: initial.order.discount_id, referralCode: discount.attribution.referralCode });
    }
    if (matched.length === 0) return [];
    const batchCtx = await createReferralRewardBatchContextInTx(
        tx,
        matched.map(({ initial }) => initial.order.id),
        matched.map(({ referralCode }) => referralCode),
        invoices,
    );
    const pendingRedemptions: Array<Readonly<{ discountId: string; orderId: string }>> = [];
    for (const { initial, discountId } of matched) {
        if (!settledDiscountIds.has(discountId) && (isSettledUsdOrder(initial.order) || isReversedPolarReferralOrder(initial.order))) {
            settledDiscountIds.add(discountId);
            pendingRedemptions.push({ discountId, orderId: initial.order.id });
        }
    }
    await recordPolarFirstMonthRedemptionsBatchInTx(tx, pendingRedemptions);
    for (const { initial, referralCode } of matched) {
        const referrer = await recordRewardInTx(tx, initial, referralCode, batchCtx);
        if (referrer) referrers.set(referrer.id, referrer);
    }
    return [...referrers.values()];
}

async function recordPolarFirstMonthRedemptionsBatchInTx(
    tx: Tx,
    entries: readonly Readonly<{ discountId: string; orderId: string }>[],
): Promise<void> {
    if (entries.length === 0) return;
    if (entries.length === 1) {
        const only = entries[0]!;
        await tx.polarCustomerReferralDiscount.updateMany({
            where: { discountId: only.discountId, settledOrderId: null },
            data: { settledOrderId: only.orderId },
        });
        return;
    }
    const { sql, identifier } = storageSql();
    const table = identifier('PolarCustomerReferralDiscount');
    const discountIdCol = identifier('discountId');
    const settledOrderIdCol = identifier('settledOrderId');
    for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue: 3, fixedBindings: 0 })) {
        const cases = sql.join(
            chunk.map((entry) => sql.sql`WHEN ${entry.discountId} THEN ${entry.orderId}`),
            ' ',
        );
        const ids = sql.join(chunk.map((entry) => sql.sql`${entry.discountId}`), ', ');
        await tx.$executeRaw(sql.sql`
            UPDATE ${table}
            SET ${settledOrderIdCol} = CASE ${discountIdCol} ${cases} END
            WHERE ${settledOrderIdCol} IS NULL AND ${discountIdCol} IN (${ids})
        `);
    }
}

type ReferralInvoice = Readonly<{ order: PolarOrder; at: number; amount: number }>;

type PreloadedRewardRow = { state: string; renewalOrderId: string | null };
type PreloadedReferrerRow = Readonly<{ id: string; planSource: string | null }>;

type ReferralRewardBatchContext = Readonly<{
    existingByFirstOrderId: Map<string, PreloadedRewardRow>;
    referrersByCode: Map<string, PreloadedReferrerRow>;
    rewardsThisYearByKey: Map<string, number>;
    lostOrderIds: ReadonlySet<string>;
    wonDisputeOrderIds: ReadonlySet<string>;
    ordinarilyRefundedOrderIds: ReadonlySet<string>;
    settledRenewalsBySubscriptionId: ReadonlyMap<string, readonly ReferralInvoice[]>;
}>;

async function createReferralRewardBatchContextInTx(
    tx: Tx,
    firstOrderIds: readonly string[],
    referralCodes: readonly string[],
    invoices: readonly ReferralInvoice[],
): Promise<ReferralRewardBatchContext> {
    const existingByFirstOrderId = new Map<string, PreloadedRewardRow>();
    const uniqueOrderIds = [...new Set(firstOrderIds)];
    for (const ids of portableQueryChunks({ values: uniqueOrderIds, bindingsPerValue: 1 })) {
        const rows = await tx.customerReferralReward.findMany({
            where: { firstOrderId: { in: [...ids] } },
            select: { firstOrderId: true, state: true, renewalOrderId: true },
        });
        for (const row of rows) {
            existingByFirstOrderId.set(row.firstOrderId, { state: row.state, renewalOrderId: row.renewalOrderId });
        }
    }
    const referrersByCode = new Map<string, PreloadedReferrerRow>();
    const uniqueCodes = [...new Set(referralCodes)];
    for (const codes of portableQueryChunks({ values: uniqueCodes, bindingsPerValue: 1 })) {
        const rows = await tx.account.findMany({
            where: { customerReferralCode: { in: [...codes] } },
            select: { id: true, customerReferralCode: true, planSource: true },
        });
        for (const row of rows) {
            if (row.customerReferralCode !== null) {
                referrersByCode.set(row.customerReferralCode, { id: row.id, planSource: row.planSource });
            }
        }
    }
    const { losses: lostOrderIds, wonDisputes: wonDisputeOrderIds, ordinaryRefunds: ordinarilyRefundedOrderIds } =
        await readPolarReferralOrderCorrectionsInTx(tx, invoices.map(({ order }) => order));
    const settledRenewalsBySubscriptionId = new Map<string, ReferralInvoice[]>();
    for (const invoice of invoices) {
        if (
            invoice.order.billing_reason === 'subscription_cycle'
            && invoice.order.subscription_id
            && !lostOrderIds.has(invoice.order.id)
            && isSettledUsdOrder(invoice.order)
        ) {
            let list = settledRenewalsBySubscriptionId.get(invoice.order.subscription_id);
            if (!list) {
                list = [];
                settledRenewalsBySubscriptionId.set(invoice.order.subscription_id, list);
            }
            list.push(invoice);
        }
    }
    return {
        existingByFirstOrderId,
        referrersByCode,
        rewardsThisYearByKey: new Map(),
        lostOrderIds,
        wonDisputeOrderIds,
        ordinarilyRefundedOrderIds,
        settledRenewalsBySubscriptionId,
    };
}

async function recordRewardInTx(
    tx: Tx,
    initial: ReferralInvoice,
    referralCode: string,
    batchCtx: ReferralRewardBatchContext,
) {
    const firstOrderId = initial.order.id;
    const existing = batchCtx.existingByFirstOrderId.get(firstOrderId) ?? null;
    const renewalOrderId = existing?.renewalOrderId;
    const reconsidering = existing?.state === 'revoked';
    if (reconsidering) {
        if (batchCtx.ordinarilyRefundedOrderIds.has(firstOrderId)
            || (renewalOrderId && batchCtx.ordinarilyRefundedOrderIds.has(renewalOrderId))) return;
        if (!batchCtx.wonDisputeOrderIds.has(firstOrderId)
            && !(renewalOrderId && batchCtx.wonDisputeOrderIds.has(renewalOrderId))) return;
    } else if (existing && existing.state !== 'pending' && existing.state !== 'qualified') {
        return;
    }
    const lostOrderId = batchCtx.lostOrderIds.has(firstOrderId) ? firstOrderId
        : renewalOrderId && batchCtx.lostOrderIds.has(renewalOrderId) ? renewalOrderId : null;
    if (lostOrderId) {
        if (existing && !reconsidering) {
            await revokeUnusedReferralRewardsForOrderInTx(tx, lostOrderId);
            existing.state = 'revoked';
        }
        return;
    }
    if (existing?.state === 'qualified' || !isSettledUsdOrder(initial.order)) return;
    const renewals = initial.order.subscription_id
        ? batchCtx.settledRenewalsBySubscriptionId.get(initial.order.subscription_id)
        : undefined;
    const renewal = renewals?.find(({ at, order }) => at > initial.at && (!reconsidering || !renewalOrderId || order.id === renewalOrderId));
    if (reconsidering && renewalOrderId && !renewal) return;
    if (reconsidering && !renewal) {
        await tx.customerReferralReward.update({ where: { firstOrderId }, data: { state: 'pending' } });
        batchCtx.existingByFirstOrderId.set(firstOrderId, { state: 'pending', renewalOrderId: null });
        return;
    }
    return recordVerifiedReferralMilestoneInternalInTx(tx, firstOrderId, referralCode, renewal && {
        id: renewal.order.id, amount: renewal.amount, at: new Date(renewal.at),
    }, reconsidering ? { state: 'pending' } : existing, batchCtx);
}

export async function recordVerifiedReferralMilestoneInTx(
    tx: Tx, firstOrderId: string, referralCode: string,
    renewal: Readonly<{ id: string; amount: number; at: Date }> | undefined,
) {
    const existing = await tx.customerReferralReward.findUnique({
        where: { firstOrderId }, select: { state: true, renewalOrderId: true },
    });
    if (existing?.state === 'revoked') {
        // The native receipt owner verified both original milestones before requalifying an unused reward.
        if (existing.renewalOrderId && existing.renewalOrderId !== renewal?.id) return;
        if (!renewal) {
            await tx.customerReferralReward.update({ where: { firstOrderId }, data: { state: 'pending' } });
            return;
        }
        return recordVerifiedReferralMilestoneInternalInTx(tx, firstOrderId, referralCode, renewal, { state: 'pending' });
    }
    return recordVerifiedReferralMilestoneInternalInTx(tx, firstOrderId, referralCode, renewal, existing);
}

async function recordVerifiedReferralMilestoneInternalInTx(
    tx: Tx, firstOrderId: string, referralCode: string,
    renewal: Readonly<{ id: string; amount: number; at: Date }> | undefined,
    existing: Readonly<{ state: string }> | null,
    batchCtx?: ReferralRewardBatchContext,
) {
    if (existing && existing.state !== 'pending') return;
    const referrer = batchCtx
        ? batchCtx.referrersByCode.get(referralCode) ?? null
        : await tx.account.findUnique({
            where: { customerReferralCode: referralCode }, select: { id: true, planSource: true },
        });
    if (!referrer) return;
    if (!existing) {
        await tx.customerReferralReward.create({ data: { firstOrderId, referrerId: referrer.id } });
        batchCtx?.existingByFirstOrderId.set(firstOrderId, { state: 'pending', renewalOrderId: null });
    }
    if (!renewal) return;
    const earnedAt = renewal.at;
    const year = earnedAt.getUTCFullYear();
    const yearKey = `${referrer.id}:${year}`;
    let rewardsThisYear = batchCtx?.rewardsThisYearByKey.get(yearKey);
    if (rewardsThisYear === undefined) {
        rewardsThisYear = await tx.customerReferralReward.count({
            where: { referrerId: referrer.id, state: { in: ['qualified', 'applied'] },
                earnedAt: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
        });
        batchCtx?.rewardsThisYearByKey.set(yearKey, rewardsThisYear);
    }
    const state = rewardsThisYear < MAX_REWARDS_PER_YEAR ? 'qualified' : 'expired';
    await tx.customerReferralReward.update({ where: { firstOrderId }, data: {
        state, renewalOrderId: renewal.id, friendAmountMinor: renewal.amount, earnedAt,
    } });
    if (batchCtx) {
        batchCtx.existingByFirstOrderId.set(firstOrderId, { state, renewalOrderId: renewal.id });
        if (state === 'qualified') {
            batchCtx.rewardsThisYearByKey.set(yearKey, rewardsThisYear + 1);
        }
    }
    if (state === 'qualified' && (referrer.planSource === 'polar' || referrer.planSource === 'play')) {
        return { id: referrer.id, source: referrer.planSource } satisfies ReferralCreditRecipient;
    }
}

/** The paid provider invoice is the receipt. Preparing or attaching a coupon leaves the credit available. */
export async function settlePolarCustomerReferralCreditsInTx(
    tx: Tx, accountId: string, orders: readonly PolarOrder[], now: Date, customer = provePolarCustomer(accountId),
): Promise<void> {
    const ids = [...new Set(orders.flatMap(order => {
        if (!isPolarOrderOfCustomer(customer, order) || !order.discount_id || !isPaidOrder(order)) return [];
        if (order.billing_reason !== 'subscription_create' && order.billing_reason !== 'subscription_cycle') return [];
        return [order.discount_id];
    }))];
    if (!ids.length) return;
    for (const discountIds of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 4 })) {
        await tx.customerReferralReward.updateMany({
            where: { referrerId: accountId, state: 'qualified', polarDiscountId: { in: [...discountIds] } },
            data: { state: 'applied', deliveredAt: now },
        });
    }
}

const availablePolarCredit = { state: 'qualified', appleCodeDigest: null, playDeferralEndsAt: null } as const;
const REFERRAL_CREDIT_MAX_CONCURRENCY = 6;

type AvailablePolarReferralReward = Readonly<{
    firstOrderId: string;
    friendAmountMinor: number;
    polarDiscountId: string | null;
}>;

async function runBoundedReferralCreditWorkers<T>(
    items: readonly T[],
    work: (item: T) => Promise<void>,
): Promise<void> {
    const maxConcurrency = Math.min(REFERRAL_CREDIT_MAX_CONCURRENCY, items.length);
    if (maxConcurrency === 0) return;
    let nextIndex = 0;
    let workerFailed = false;
    const worker = async (): Promise<void> => {
        while (!workerFailed && nextIndex < items.length) {
            const item = items[nextIndex++]!;
            try {
                await work(item);
            } catch (error) {
                workerFailed = true;
                throw error;
            }
        }
    };
    const settled = await Promise.allSettled(Array.from({ length: maxConcurrency }, () => worker()));
    const rejected = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected');
    if (rejected) throw rejected.reason;
}

async function readPolarCustomerReferralCreditWithReward(
    productId: string,
    config: PlansConfigV1,
    loadReward: () => Promise<AvailablePolarReferralReward | null>,
) {
    const prices = config.plans.flatMap(({ prices }) => prices).flatMap(price =>
        price.interval === 'month' && price.currency.toLowerCase() === 'usd' && price.amountMinor > 0 && price.polarProductId
            ? [{ productId: price.polarProductId, amountMinor: price.amountMinor }] : []);
    if (!prices.some(price => price.productId === productId)) return null;
    const reward = await loadReward();
    if (!reward) return null;
    if (reward.polarDiscountId) return { kind: 'issued', discountId: reward.polarDiscountId } as const;
    // Polar bounds a fixed discount by the invoice subtotal, including on a cheaper plan.
    const amountMinor = customerReferralRewardValue(Math.max(...prices.map(price => price.amountMinor)), reward.friendAmountMinor);
    if (amountMinor <= 0) return null;
    return { kind: 'available', firstOrderId: reward.firstOrderId, amountMinor, products: [...new Set(prices.map(price => price.productId))] } as const;
}

export async function preparePolarCustomerReferralCredit(
    polar: Pick<PolarReferralDiscountClient, 'createReferralDiscount'>,
    accountId: string,
    credit: NonNullable<Awaited<ReturnType<typeof readPolarCustomerReferralCreditWithReward>>>,
): Promise<string | null> {
    if (credit.kind === 'issued') return credit.discountId;
    const { firstOrderId, products, amountMinor } = credit;
    const created = await polar.createReferralDiscount(products, amountMinor, 'reward');
    const availableCredit = { ...availablePolarCredit, referrerId: accountId };
    const { count } = await db.customerReferralReward.updateMany({
        where: { ...availableCredit, firstOrderId, polarDiscountId: null },
        data: { polarDiscountId: created },
    });
    if (count === 1) return created;
    const winner = await db.customerReferralReward.findFirst({
        where: { ...availableCredit, firstOrderId },
        select: { polarDiscountId: true },
    });
    return winner?.polarDiscountId ?? null;
}

/** One earned credit can cover one invoice across the eligible monthly products. */
export async function readPolarCustomerReferralCredit(accountId: string, productId: string, config: PlansConfigV1) {
    return readPolarCustomerReferralCreditWithReward(productId, config, () =>
        db.customerReferralReward.findFirst({
            where: { ...availablePolarCredit, referrerId: accountId },
            orderBy: [{ earnedAt: 'asc' }, { firstOrderId: 'asc' }],
            select: { firstOrderId: true, friendAmountMinor: true, polarDiscountId: true },
        }),
    );
}

async function preparePolarReferralCreditForRenewal(
    polar: PolarReferralDiscountClient,
    accountId: string,
    config: PlansConfigV1,
    subscriptions: readonly PolarSubscription[],
    env: NodeJS.ProcessEnv,
    preloadedReward: AvailablePolarReferralReward,
): Promise<void> {
    const match = selectPolarAccountPlanSubscription(subscriptions, config, env, readVoicePacksConfig(env));
    if (match.status !== 'single') return;
    const subscription = match.subscription;
    const productId = subscription.product_id;
    if (!isMonthlySubscription(subscription) || subscription.status !== 'active' || subscription.cancel_at_period_end !== false
        || subscription.discount_id !== null || !productId || subscription.currency?.toLowerCase() !== 'usd') return;
    const credit = await readPolarCustomerReferralCreditWithReward(productId, config, async () => preloadedReward);
    if (!credit) return;
    const discountId = await preparePolarCustomerReferralCredit(polar, accountId, credit);
    if (discountId) await polar.setReferralDiscount(subscription.id, discountId);
}

export async function schedulePolarReferralCreditsForRenewal(
    polar: Partial<Pick<PolarClient, 'listSubscriptionsForRef' | keyof PolarReferralDiscountClient>>,
    config: PlansConfigV1,
    referrers: ReadonlyMap<string, readonly PolarSubscription[] | null>,
    env: NodeJS.ProcessEnv,
): Promise<void> {
    const listSubscriptionsForRef = polar.listSubscriptionsForRef;
    if (!listSubscriptionsForRef || !polar.createReferralDiscount || !polar.setReferralDiscount || referrers.size === 0) return;
    const discountClient = {
        createReferralDiscount: polar.createReferralDiscount,
        setReferralDiscount: polar.setReferralDiscount,
    };
    const earliestRewardByReferrer = new Map<string, AvailablePolarReferralReward>();
    for (const referrerIds of portableQueryChunks({ values: [...referrers.keys()], bindingsPerValue: 1, fixedBindings: 3 })) {
        const rows = await db.customerReferralReward.findMany({
            where: { ...availablePolarCredit, referrerId: { in: [...referrerIds] } },
            orderBy: [{ earnedAt: 'asc' }, { firstOrderId: 'asc' }],
            select: { referrerId: true, firstOrderId: true, friendAmountMinor: true, polarDiscountId: true },
        });
        for (const row of rows) {
            if (!earliestRewardByReferrer.has(row.referrerId)) {
                earliestRewardByReferrer.set(row.referrerId, row);
            }
        }
    }
    const referrerEntries = [...referrers.entries()].filter(([accountId]) => earliestRewardByReferrer.has(accountId));
    await runBoundedReferralCreditWorkers(referrerEntries, async ([accountId, knownSubscriptions]) => {
        const reward = earliestRewardByReferrer.get(accountId);
        if (!reward) return;
        try {
            const subscriptions = knownSubscriptions ?? await listSubscriptionsForRef(accountId);
            await preparePolarReferralCreditForRenewal(discountClient, accountId, config, subscriptions, env, reward);
        } catch (error) {
            if (!(error instanceof PolarRequestError)) throw error;
            log({ module: 'billing', level: 'warn' }, 'Polar referral credit remains available for a later invoice');
        }
    });
}

export async function schedulePlayReferralCredits(
    revenueCat: RevenueCatClient,
    config: PlansConfigV1,
    referrers: ReadonlyMap<string, RevenueCatSubscriber | null>,
    now: Date,
): Promise<void> {
    const deferPlaySubscription = revenueCat.deferPlaySubscription;
    if (!deferPlaySubscription || referrers.size === 0) return;
    const rewardsByReferrer = new Map<string, Readonly<{
        firstOrderId: string;
        friendAmountMinor: number;
        playDeferralProductId: string | null;
        playDeferralEndsAt: Date | null;
    }>[]>();
    for (const referrerIds of portableQueryChunks({ values: [...referrers.keys()], bindingsPerValue: 1, fixedBindings: 3 })) {
        const rows = await db.customerReferralReward.findMany({
            where: { referrerId: { in: [...referrerIds] }, state: 'qualified', appleCodeDigest: null, polarDiscountId: null },
            orderBy: [{ earnedAt: 'asc' }, { firstOrderId: 'asc' }],
            select: { referrerId: true, firstOrderId: true, friendAmountMinor: true, playDeferralProductId: true, playDeferralEndsAt: true },
        });
        for (const row of rows) {
            const rewards = rewardsByReferrer.get(row.referrerId);
            if (rewards) rewards.push(row);
            else rewardsByReferrer.set(row.referrerId, [row]);
        }
    }
    const referrerEntries = [...referrers.entries()].filter(([referrerId]) => rewardsByReferrer.has(referrerId));
    await runBoundedReferralCreditWorkers(referrerEntries, async ([referrerId, knownSubscriber]) => {
        const rewards = rewardsByReferrer.get(referrerId);
        if (!rewards) return;
        try {
            const subscriber = knownSubscriber ?? await revenueCat.readSubscriber(referrerId);
            const { plan } = deriveRevenueCatFacts(subscriber, config.plans, now);
            if (plan?.source !== 'play' || !plan.renews || plan.voiceBillingBlocked || !plan.endsAt) return;
            const productId = subscriber?.entitlements[plan.planId]?.product_identifier;
            const subscription = productId === undefined ? undefined : subscriber?.subscriptions[productId];
            const price = config.plans.find(({ id }) => id === plan.planId)?.prices.find(price =>
                readPlanStoreProductId(price, 'play_store') === productId && price.interval === 'month' && price.currency.toLowerCase() === 'usd');
            if (!productId || !subscription || subscription.ownership_type === 'FAMILY_SHARED' || !price || price.amountMinor <= 0) return;
            const currentExpiry = plan.endsAt.getTime();
            for (const reward of rewards) {
                const days = Math.floor(30 * customerReferralRewardValue(price.amountMinor, reward.friendAmountMinor) / price.amountMinor);
                if (days < 1) continue;
                let expiry = reward.playDeferralEndsAt;
                if (expiry) {
                    // A reservation for a different product or a past expiry remains unresolved.
                    if (reward.playDeferralProductId !== productId || currentExpiry > expiry.getTime()) continue;
                } else {
                    expiry = new Date(currentExpiry + days * MILLIS_PER_DAY);
                    const { count } = await db.customerReferralReward.updateMany({
                        where: { firstOrderId: reward.firstOrderId, state: 'qualified', appleCodeDigest: null, polarDiscountId: null, playDeferralEndsAt: null },
                        data: { playDeferralProductId: productId, playDeferralEndsAt: expiry },
                    });
                    if (count === 0) return;
                }
                // Retry the same absolute expiry. A provider response lost after
                // application is acknowledged by the next verified subscriber read.
                if (currentExpiry < expiry.getTime()) {
                    const updated = await deferPlaySubscription(referrerId, productId, expiry.getTime());
                    if (Date.parse(updated.subscriptions[productId]?.expires_date ?? '') !== expiry.getTime()) return;
                }
                await db.customerReferralReward.updateMany({
                    where: { firstOrderId: reward.firstOrderId, state: 'qualified', playDeferralEndsAt: expiry },
                    data: { state: 'applied', deliveredAt: now },
                });
                return;
            }
        } catch (error) {
            if (!(error instanceof RevenueCatRequestError)) throw error;
            log({ module: 'billing', level: 'warn' }, 'Play referral credit remains available for a later renewal');
        }
    });
}

/** Replayed webhooks can finish provider removal after the ledger has committed. */
export async function removeRevokedPolarReferralCredits(
    polar: Partial<Pick<PolarClient, 'listSubscriptionsForRef' | 'setReferralDiscount'>> | null | undefined,
    orderIds: readonly string[],
): Promise<void> {
    const listSubscriptionsForRef = polar?.listSubscriptionsForRef;
    const setReferralDiscount = polar?.setReferralDiscount;
    if (!listSubscriptionsForRef || !setReferralDiscount) return;
    for (const chunk of portableQueryChunks({ values: [...new Set(orderIds)], bindingsPerValue: 2, fixedBindings: 1 })) {
        const ids = [...chunk];
        const rewards = await db.customerReferralReward.findMany({
            where: { state: 'revoked', polarDiscountId: { not: null },
                OR: [{ firstOrderId: { in: ids } }, { renewalOrderId: { in: ids } }] },
            select: { referrerId: true, polarDiscountId: true },
        });
        await runBoundedReferralCreditWorkers(rewards, async ({ referrerId, polarDiscountId }) => {
            const subscriptions = await listSubscriptionsForRef(referrerId);
            const applied = subscriptions.find(subscription => subscription.discount_id === polarDiscountId);
            if (applied) await setReferralDiscount(applied.id, null);
        });
    }
}
