import { createHash } from 'node:crypto';
import { readPlanStoreProductId, type NativePlanStoreV1, type NativeReferralOfferV1, type PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { z } from 'zod/mini';

import { db, isPrismaErrorCode } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { log } from '@/utils/logging/log';

import { readCustomerReferral } from './accountReferralAttribution';
import { BILLING_SERVER_CONFIG } from './billingServerConfig';
import { readNewPayingCustomerStatus } from './customerReferralEligibility';
import { customerReferralRewardValue } from './customerReferralRewards';
import type { PolarClient } from './polarClient';
import type { RevenueCatClient, RevenueCatWebhookEvent } from './revenueCatClient';

const token = z.string().check(z.minLength(1));
const appleCode = z.string().check(z.regex(/^[A-Z0-9]+$/));
const applePool = z.strictObject({ offerId: token, codes: z.array(appleCode) });
const nativeOffersConfig = z.strictObject({
    v: z.literal(1),
    apple: z.optional(z.strictObject({
        appId: z.string().check(z.regex(/^\d+$/)),
        lowStock: z.int().check(z.nonnegative()),
        products: z.record(token, applePool),
        rewards: z.optional(z.record(token, z.strictObject({
            ...applePool.shape, discountMinor: z.optional(z.int().check(z.positive())),
        }))),
    })),
    play: z.optional(z.record(token, z.strictObject({ basePlanId: token, offerId: token }))),
});

export function readNativeReferralOffers(env: NodeJS.ProcessEnv) {
    const raw = readServerConfig(env, BILLING_SERVER_CONFIG.HAPPIER_BILLING__NATIVE_REFERRAL_OFFERS);
    if (!raw) return null;
    try {
        const catalog = nativeOffersConfig.parse(JSON.parse(raw));
        const firstOffers = Object.values(catalog.apple?.products ?? {});
        const rewardOffers = Object.values(catalog.apple?.rewards ?? {});
        const firstCodes = new Set(firstOffers.flatMap(pool => pool.codes));
        const firstOfferIds = new Set(firstOffers.map(pool => pool.offerId));
        if (rewardOffers.some(pool => firstOfferIds.has(pool.offerId) || pool.codes.some(code => firstCodes.has(code)))) {
            throw new Error('Apple referral pools must be distinct');
        }
        return catalog;
    } catch {
        log({ module: 'billing', level: 'error' }, 'Invalid native referral offer configuration');
        return null;
    }
}

export async function resolveNativeReferralOffer(input: Readonly<{
    accountId: string;
    planId: string;
    store: NativePlanStoreV1;
    plans: PlansConfigV1;
    catalog: z.infer<typeof nativeOffersConfig>;
    polar: Pick<PolarClient, 'listOrdersForRef' | 'listSubscriptionsForRef'>;
    revenueCat: RevenueCatClient;
}>): Promise<NativeReferralOfferV1> {
    const price = input.plans.plans.find(plan => plan.id === input.planId)?.prices.find(candidate =>
        candidate.interval === 'month' && candidate.currency.toLowerCase() === 'usd' && candidate.amountMinor > 1);
    const productId = price && readPlanStoreProductId(price, input.store);
    if (!productId || !await readCustomerReferral(input.accountId)) return { kind: 'none' };
    const [status, subscriber] = await Promise.all([
        readNewPayingCustomerStatus(input.polar, input.accountId, input.plans),
        input.revenueCat.readSubscriber(input.accountId),
    ]);
    if (status !== 'new' || Object.entries(subscriber?.subscriptions ?? {}).some(([id, entry]) => {
        const { store } = entry;
        if (entry.is_sandbox || (store !== 'app_store' && store !== 'play_store')) return false;
        return input.plans.plans.some(plan => plan.prices.some(price => {
            const configuredId = readPlanStoreProductId(price, store);
            return configuredId === id || (store === 'play_store' && configuredId === id.split(':')[0]);
        }));
    })) return { kind: 'none' };
    if (input.store === 'play_store') {
        const offer = input.catalog.play?.[productId];
        return offer ? { kind: 'play_offer', productId, ...offer } : { kind: 'none' };
    }
    const apple = input.catalog.apple;
    const pool = apple?.products[productId];
    if (!apple || !pool) return { kind: 'none' };
    const code = await allocateAppleCode(input.accountId, productId, pool, apple.lowStock);
    if (code) return { kind: 'apple_offer_code', appId: apple.appId, code };
    return price.polarProductId ? { kind: 'web_discount' } : { kind: 'none' };
}

type ApplePool = z.infer<typeof applePool>;

function codeByDigest(codes: readonly string[]) {
    return new Map(codes.map(code => [createHash('sha256').update(code).digest('hex'), code] as const));
}

async function availableAppleCodes(store: Pick<Tx, 'appleReferralCodeAllocation'>, pool: Map<string, string>) {
    const claimed = new Set<string>();
    for (const digests of portableQueryChunks({ values: [...pool.keys()], bindingsPerValue: 1 })) {
        const rows = await store.appleReferralCodeAllocation.findMany({
            where: { digest: { in: [...digests] } }, select: { digest: true },
        });
        for (const row of rows) claimed.add(row.digest);
    }
    return [...pool].filter(([digest]) => !claimed.has(digest));
}

function reportCodeStock(remaining: number, lowStock: number) {
    if (remaining < 0) log({ module: 'billing', level: 'warn' }, 'Apple referral offer stock depleted');
    else if (remaining <= lowStock) log({ module: 'billing', level: 'warn' }, 'Apple referral offer stock reached its replenishment threshold');
}

async function allocateAppleCode(accountId: string, productId: string, pool: ApplePool, lowStock: number): Promise<string | null> {
    const byDigest = codeByDigest(pool.codes);
    const findAssigned = () => db.appleReferralCodeAllocation.findUnique({ where: { accountId }, select: { digest: true } });
    const assigned = await findAssigned();
    if (assigned) return byDigest.get(assigned.digest) ?? null;
    const available = await availableAppleCodes(db, byDigest);
    for (const [digest, code] of available) {
        try {
            await db.appleReferralCodeAllocation.create({ data: { digest, accountId, productId, offerId: pool.offerId } });
        } catch (error) {
            if (!isPrismaErrorCode(error, 'P2002')) throw error;
            const winner = await findAssigned();
            if (winner) return byDigest.get(winner.digest) ?? null;
            continue;
        }
        reportCodeStock(available.length - 1, lowStock);
        return code;
    }
    reportCodeStock(-1, lowStock);
    return null;
}

export async function resolveAppleReferralReward(input: Readonly<{
    accountId: string;
    plans: PlansConfigV1;
    catalog: z.infer<typeof nativeOffersConfig>;
    revenueCat: RevenueCatClient;
}>): Promise<NativeReferralOfferV1> {
    const apple = input.catalog.apple;
    if (!apple?.rewards) return { kind: 'none' };
    const pools = apple.rewards;
    const scope = { referrerId: input.accountId, state: 'qualified', polarDiscountId: null, playDeferralEndsAt: null };
    const readRewards = (store: Pick<Tx, 'customerReferralReward'>) => store.customerReferralReward.findMany({
        where: scope, orderBy: [{ earnedAt: 'asc' }, { firstOrderId: 'asc' }],
        select: { firstOrderId: true, friendAmountMinor: true, appleCode: { select: { digest: true, productId: true, offerId: true } } },
    });
    const readIssuedCode = (rewards: Awaited<ReturnType<typeof readRewards>>): string | null => {
        for (const { appleCode } of rewards) {
            if (!appleCode) continue;
            const issuedPool = pools[appleCode.productId];
            if (issuedPool?.offerId !== appleCode.offerId) continue;
            const code = codeByDigest(issuedPool.codes).get(appleCode.digest);
            if (code) return code;
        }
        return null;
    };
    const toOffer = (code: string | null): NativeReferralOfferV1 =>
        code ? { kind: 'apple_offer_code', appId: apple.appId, code } : { kind: 'none' };
    const rewards = await readRewards(db);
    const issued = readIssuedCode(rewards);
    if (issued) return toOffer(issued);
    if (rewards.every(reward => reward.appleCode)) return { kind: 'none' };

    const subscriber = await input.revenueCat.readSubscriber(input.accountId);
    const prices = new Map(input.plans.plans.flatMap(plan => plan.prices).flatMap(price => {
        const productId = readPlanStoreProductId(price, 'app_store');
        return price.interval === 'month' && price.currency.toLowerCase() === 'usd' && productId
            ? [[productId, price.amountMinor] as const] : [];
    }));
    const subscriptions = Object.entries(subscriber?.subscriptions ?? {}).filter(([productId, entry]) =>
        prices.has(productId) && entry.store === 'app_store' && !entry.is_sandbox && !entry.refunded_at
        && entry.ownership_type !== 'FAMILY_SHARED');
    subscriptions.sort(([, a], [, b]) => Date.parse(b.purchase_date ?? '') - Date.parse(a.purchase_date ?? ''));
    const productId = subscriptions[0]?.[0];
    const planAmountMinor = productId === undefined ? undefined : prices.get(productId);
    if (!productId || !planAmountMinor) return { kind: 'none' };
    const pool = pools[productId];
    if (!pool) return { kind: 'none' };
    const byDigest = codeByDigest(pool.codes);
    const amount = pool.discountMinor ?? planAmountMinor;
    try {
        const code = await inTx(async tx => {
            const rewards = await readRewards(tx);
            const issued = readIssuedCode(rewards);
            if (issued) return issued;
            const reward = rewards.find(candidate =>
                !candidate.appleCode && amount <= customerReferralRewardValue(planAmountMinor, candidate.friendAmountMinor));
            if (!reward) return null;
            // Apple lets one person redeem one code of an offer, so another code of it would be refused.
            if (await tx.customerReferralReward.count({ where: { referrerId: input.accountId, appleRedemptionTransactionId: { not: null },
                appleCode: { productId, offerId: pool.offerId } } })) return null;
            const available = await availableAppleCodes(tx, byDigest);
            const first = available[0];
            if (!first) {
                reportCodeStock(-1, apple.lowStock);
                return null;
            }
            const [digest, code] = first;
            await tx.customerReferralReward.update({
                where: { firstOrderId: reward.firstOrderId, AND: [scope, { appleCodeDigest: null }] },
                data: { appleCode: { create: { digest, productId, offerId: pool.offerId } } },
            });
            reportCodeStock(available.length - 1, apple.lowStock);
            return code;
        }, { isolationLevel: 'Serializable' });
        return toOffer(code);
    } catch (error) {
        if (!isPrismaErrorCode(error, 'P2002') && !isPrismaErrorCode(error, 'P2025')) throw error;
        return { kind: 'none' };
    }
}

type AppleOfferReceipt = Readonly<{ productId: string; offerId: string; transactionId: string }>;

export function getNativeReferralReceipt(event: RevenueCatWebhookEvent, env: NodeJS.ProcessEnv, plans: PlansConfigV1) {
    if (event.environment !== 'PRODUCTION' || event.is_family_share !== false
        || (event.type !== 'INITIAL_PURCHASE' && event.type !== 'RENEWAL')
        || (event.store !== 'APP_STORE' && event.store !== 'PLAY_STORE')
        || !event.product_id || !event.original_transaction_id || !event.transaction_id) return null;

    const store = event.store === 'PLAY_STORE' ? 'play_store' : 'app_store';
    const catalog = store === 'play_store' ? readNativeReferralOffers(env)?.play : undefined;
    const monthlyProducts = plans.plans.flatMap(plan => plan.prices.flatMap(price => {
        const productId = readPlanStoreProductId(price, store);
        return price.interval === 'month' && productId ? [productId] : [];
    }));
    const productId = monthlyProducts.find(id => id === event.product_id) ?? monthlyProducts.find(id =>
        catalog?.[id]?.basePlanId && event.product_id === `${id}:${catalog[id].basePlanId}`);
    if (!productId) return null;
    const play = catalog?.[productId];
    return {
        chain: `${event.store}:${event.original_transaction_id}`,
        appleOffer: event.store === 'APP_STORE' && event.offer_code
            ? { productId, offerId: event.offer_code, transactionId: event.transaction_id } : null,
        playFriendOffer: Boolean(play && play.offerId === event.offer_code),
        productId,
    };
}

export async function settleAppleReferralCreditInTx(
    tx: Tx, referrerId: string, receipt: AppleOfferReceipt, purchasedAt: Date,
): Promise<void> {
    const transactionId = receipt.transactionId;
    if (await tx.customerReferralReward.findUnique({ where: { appleRedemptionTransactionId: transactionId },
        select: { firstOrderId: true } })) return;
    const match = await tx.customerReferralReward.findFirst({
        where: { referrerId, state: 'qualified', appleCode: {
            productId: receipt.productId, offerId: receipt.offerId, issuedAt: { lte: purchasedAt },
        } },
        // An older code of the same offer has left the pool: only then is a new one issued.
        orderBy: { appleCode: { issuedAt: 'desc' } },
        select: { firstOrderId: true },
    });
    if (match) await tx.customerReferralReward.updateMany({
        where: { firstOrderId: match.firstOrderId, state: 'qualified' },
        data: { state: 'applied', deliveredAt: purchasedAt, appleRedemptionTransactionId: transactionId },
    });
}
