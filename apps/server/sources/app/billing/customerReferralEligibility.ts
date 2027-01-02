import {
    NATIVE_PLAN_STORES_V1, readPlanStoreProductId, type PlansConfigV1,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { db, isPrismaErrorCode } from '@/storage/db';

import { readCustomerReferral } from './accountReferralAttribution';
import { isPolarOrderOfCustomer, provePolarCustomer } from './polarCheckoutReceipt';
import { PolarRequestError, type PolarClient, type PolarOrder, type PolarReferralDiscountClient, type PolarSubscription, type PolarTeamClient } from './polarClient';
import { resolvePolarBillingProductKind } from './polarProductFacts';

export function hasCustomerReferralPrice(config: PlansConfigV1 | null): boolean {
    return config?.plans.some(plan => plan.prices.some(price => price.interval === 'month'
        && price.currency.toLowerCase() === 'usd' && price.amountMinor > 0 && Boolean(price.polarProductId))) === true;
}

export async function readNewPayingCustomerStatus(
    polar: Pick<PolarClient, 'listOrdersForRef' | 'listSubscriptionsForRef'>, accountId: string, config: PlansConfigV1,
    knownSubscriptions?: readonly PolarSubscription[],
): Promise<'existing' | 'new'> {
    const planIds = new Set(config.plans.map(({ id }) => id));
    const planPrices = config.plans.flatMap(({ prices }) => prices);
    const storeProducts = [...new Set(planPrices.flatMap(price => NATIVE_PLAN_STORES_V1.flatMap(store => {
        const productId = readPlanStoreProductId(price, store);
        return productId ? [productId] : [];
    })))];
    const [account, priorStorePurchase, teamDiscount, orders, subscriptions] = await Promise.all([
        db.account.findUnique({ where: { id: accountId }, select: { plan: true, planSource: true } }),
        storeProducts.length ? db.billingRevenueEntry.findFirst({
            where: { accountId, provider: 'revenuecat', kind: 'purchase', grossCents: { gt: 0 }, featureKey: { in: storeProducts } },
            select: { id: true },
        }) : null,
        db.polarCustomerReferralDiscount.findFirst({
            where: { accountId, settledOrderId: { not: null }, scope: { startsWith: 'team:' } },
            select: { discountId: true },
        }),
        polar.listOrdersForRef(accountId),
        // The Account's own subscriptions prove a reused Polar customer's earlier plan orders.
        knownSubscriptions ?? polar.listSubscriptionsForRef(accountId),
    ]);
    if (!account || priorStorePurchase || teamDiscount || (account.plan && ['polar', 'app_store', 'play'].includes(account.planSource ?? ''))) return 'existing';
    const customer = provePolarCustomer(accountId, { subscriptions, orders });
    return orders.some(order => isPolarOrderOfCustomer(customer, order) && isPriorPaidOrder(order)
        && planIds.has(resolvePolarBillingProductKind(order, config.plans) ?? '')) ? 'existing' : 'new';
}

function isPriorPaidOrder(order: PolarOrder): boolean {
    return (order.paid === true || ['paid', 'partially_refunded', 'refunded'].includes(order.status))
        && (order.net_amount ?? 0) > 0;
}

export type PolarCustomerFirstMonthClient = Pick<PolarClient, 'listOrdersForRef' | 'listSubscriptionsForRef'>
    & Pick<PolarReferralDiscountClient, 'createReferralDiscount'>
    & Pick<PolarTeamClient, 'listOrdersForTeam'>;

type FirstMonthInput = Readonly<{ accountId: string; productId: string; amountMinor: number; currency: string; teamId?: string }>;

export async function readPolarCustomerFirstMonthDiscount(
    polar: PolarCustomerFirstMonthClient,
    config: PlansConfigV1,
    input: FirstMonthInput,
    knownSubscriptions?: readonly PolarSubscription[],
) {
    if (input.currency.toLowerCase() !== 'usd' || input.amountMinor <= 1) return;
    const referral = await readCustomerReferral(input.accountId);
    if (!referral) return;
    try {
        if (await readNewPayingCustomerStatus(polar, input.accountId, config, knownSubscriptions) !== 'new') return;
        if (input.teamId) {
            if (!polar.listOrdersForTeam) throw new PolarRequestError('Cannot verify Team payment history', null);
            const orders = await polar.listOrdersForTeam(input.teamId);
            if (orders.some(isPriorPaidOrder)) return;
        }
    } catch (error) {
        if (!(error instanceof PolarRequestError)) throw error;
        return { kind: 'unavailable', error } as const;
    }

    return { kind: 'eligible', key: {
        accountId: input.accountId, productId: input.productId,
        amountMinor: Math.min(1_000, Math.floor(input.amountMinor / 2)),
        scope: input.teamId ? `team:${input.teamId}` : 'personal',
    } } as const;
}

export async function preparePolarCustomerFirstMonthDiscount(
    polar: PolarCustomerFirstMonthClient,
    config: PlansConfigV1,
    input: FirstMonthInput,
): Promise<string | undefined> {
    const discount = await readPolarCustomerFirstMonthDiscount(polar, config, input);
    if (!discount) return;
    if (discount.kind === 'unavailable') throw discount.error;
    return materializePolarCustomerFirstMonthDiscount(polar, discount.key);
}

export async function materializePolarCustomerFirstMonthDiscount(
    polar: Pick<PolarReferralDiscountClient, 'createReferralDiscount'>,
    key: Extract<Awaited<ReturnType<typeof readPolarCustomerFirstMonthDiscount>>, { kind: 'eligible' }>['key'],
): Promise<string> {
    const find = () => db.polarCustomerReferralDiscount.findUnique({
        where: { accountId_productId_amountMinor_scope: key }, select: { discountId: true },
    });
    const existing = await find();
    if (existing) return existing.discountId;
    const discountId = await polar.createReferralDiscount([key.productId], key.amountMinor, 'first_month');
    try {
        await db.polarCustomerReferralDiscount.create({ data: { discountId, ...key } });
        return discountId;
    } catch (error) {
        if (!isPrismaErrorCode(error, 'P2002')) throw error;
        const winner = await find();
        if (!winner) throw error;
        return winner.discountId;
    }
}
