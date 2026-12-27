import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { inTx } from '@/storage/inTx';

import { getNativeReferralReceipt, settleAppleReferralCreditInTx } from './nativeReferralOffers';
import { billingRoutes } from './registerBillingRoutes';

const appleProductId = 'dev.happier.app.plus.monthly';
const upgradedAppleProductId = 'dev.happier.app.max.monthly';
const playProductId = 'plus:monthly';
const storeProductIds = { appStore: appleProductId, playStore: playProductId };

describe('native referral webhook product matching', () => {
    it.each([
        { store: 'APP_STORE', productId: appleProductId, otherProductId: playProductId, offerCode: 'apple-friend' },
        { store: 'PLAY_STORE', productId: playProductId, otherProductId: appleProductId, offerCode: 'play-friend' },
    ])('recognizes the $store receipt using its provider product id', ({ store, productId, otherProductId, offerCode }) => {
        const config = HAPPIER_CLOUD_PLANS_CATALOG_V1.config;
        const plans = { ...config, plans: config.plans.filter(plan => plan.id === 'plus').map(plan => ({
            ...plan, prices: plan.prices.map(price => ({ ...price, storeProductIds })),
        })) };
        const env = { HAPPIER_BILLING__NATIVE_REFERRAL_OFFERS: JSON.stringify({
            v: 1, play: { [playProductId]: { basePlanId: 'monthly', offerId: 'play-friend' } },
        }) };
        const event = {
            store, product_id: productId, offer_code: offerCode, type: 'INITIAL_PURCHASE',
            environment: 'PRODUCTION', is_family_share: false, original_transaction_id: 'first', transaction_id: 'first',
        };
        expect(getNativeReferralReceipt(event, env, plans)).toEqual({
            productId, chain: `${store}:first`, playFriendOffer: store === 'PLAY_STORE',
            appleOffer: store === 'APP_STORE' ? { productId, offerId: offerCode, transactionId: 'first' } : null,
        });
        expect(getNativeReferralReceipt({ ...event, product_id: otherProductId }, env, plans)).toBeNull();
    });
});

describe('native customer referral offers', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-native-referrals-' });
    }, 120_000);
    afterAll(async () => harness?.close());

    it.each([
        { reason: 'undersized reward', olderAmount: 699, withdrawn: false, code: 'FIXTUREPROUPGRADE' },
        { reason: 'expired code of the same offer', olderAmount: 1900, withdrawn: true, code: 'FIXTUREPROCURRENT' },
    ])('issues and reopens the next Apple reward after an older $reason', async ({ olderAmount, withdrawn, code }) => {
        const { id: referrerId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const productId = 'dev.happier.app.pro.monthly';
        const config = HAPPIER_CLOUD_PLANS_CATALOG_V1.config;
        const plans = config.plans.map(plan => plan.id === 'pro' ? {
            ...plan, prices: plan.prices.map(price => ({
                ...price, storeProductIds: { appStore: productId, playStore: 'pro:monthly' },
            })),
        } : plan);
        const offers = (offerId: string, codes: string[]) => JSON.stringify({
            v: 1, apple: { appId: '0000000000', lowStock: 0, products: {}, rewards: { [productId]: { offerId, codes } } },
        });
        const env = {
            REVENUECAT_SECRET_KEY: 'revenuecat_native_referral_fixture',
            REVENUECAT_WEBHOOK_AUTH: 'Bearer fixture-revenuecat-webhook',
            HAPPIER_PLANS__CONFIG: JSON.stringify({ ...config, plans }),
        };
        const openHome = (nativeOffers: string) => {
            const home = createAuthenticatedTestApp();
            billingRoutes(home, { env: { ...env, HAPPIER_BILLING__NATIVE_REFERRAL_OFFERS: nativeOffers }, fetchImpl: async (input) => {
                if (new URL(String(input)).pathname !== `/v1/subscribers/${referrerId}`) return new Response(null, { status: 404 });
                return Response.json({ subscriber: {
                    entitlements: {}, non_subscriptions: {},
                    subscriptions: { [productId]: {
                        store: 'app_store', is_sandbox: false, purchase_date: '2025-01-01T00:00:00Z', expires_date: null,
                    } },
                } });
            } });
            return home;
        };
        let app = openHome(offers('fixture-pro-current', [code, `${code}SPARE`]));
        const claim = async () => {
            const response = await app.inject({
                method: 'POST', url: '/v1/billing/referral-offer',
                payload: { purpose: 'reward', store: 'app_store' }, headers: { 'x-test-user-id': referrerId },
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        try {
            const older = await db.customerReferralReward.create({ data: {
                firstOrderId: randomUUID(), referrer: { connect: { id: referrerId } },
                state: 'qualified', friendAmountMinor: olderAmount,
                earnedAt: new Date('2025-01-01'),
                ...(withdrawn ? { appleCode: { create: {
                    digest: createHash('sha256').update('FIXTUREWITHDRAWN').digest('hex'),
                    productId, offerId: 'fixture-pro-current', issuedAt: new Date('2025-01-01'),
                } } } : {}),
            } });
            expect(await claim()).toEqual({ kind: 'none' });
            const newer = await db.customerReferralReward.create({ data: {
                firstOrderId: randomUUID(), referrerId, state: 'qualified', friendAmountMinor: 1900,
                earnedAt: new Date('2025-01-02'),
            } });
            const expected = { kind: 'apple_offer_code', appId: '0000000000', code };
            expect(await claim()).toEqual(expected);
            expect(await claim()).toEqual(expected);
            await expect(db.customerReferralReward.findMany({
                where: { referrerId }, orderBy: { earnedAt: 'asc' },
                select: { firstOrderId: true, state: true, appleCodeDigest: true },
            })).resolves.toEqual([
                { firstOrderId: older.firstOrderId, state: 'qualified', appleCodeDigest: older.appleCodeDigest },
                { firstOrderId: newer.firstOrderId, state: 'qualified', appleCodeDigest: createHash('sha256').update(code).digest('hex') },
            ]);

            // Apple reports the offer, not the code: the redeemed one is the code this person was given last.
            for (let delivery = 0; delivery < 2; delivery++) {
                await inTx(tx => settleAppleReferralCreditInTx(tx, referrerId,
                    { productId, offerId: 'fixture-pro-current', transactionId: `redeemed-${code}` }, new Date()));
            }
            await expect(db.customerReferralReward.findMany({
                where: { referrerId }, orderBy: { earnedAt: 'asc' }, select: { state: true },
            })).resolves.toEqual([{ state: 'qualified' }, { state: 'applied' }]);
            await db.customerReferralReward.create({ data: {
                firstOrderId: randomUUID(), referrerId, state: 'qualified', friendAmountMinor: 1900, earnedAt: new Date('2025-01-03'),
            } });
            // Apple lets one person redeem an offer once: the next reward waits for another offer.
            expect(await claim()).toEqual({ kind: 'none' });
            await app.close();
            app = openHome(offers('fixture-pro-next', [`${code}NEXT`]));
            expect(await claim()).toEqual({ ...expected, code: `${code}NEXT` });
        } finally {
            await app.close();
        }
    });

    it('assigns the one Apple code once, falls back on empty stock, and selects the configured Play offer', async () => {
        const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const [referrer, appleFirst, appleSecond, play, unclaimed, paidInStore, appleReferrer, playReferrer, playFriend] = await Promise.all([
            account(), account(), account(), account(), account(), account(), account(), account(), account(),
        ]);
        const limits = { sessionRetentionDays: 90, subagentRetentionDays: 30,
            toolOutputRetentionDays: 30, pinnedSessions: 100, artifactStorageBytes: 1_000_000_000 };
        const env = {
            POLAR_ACCESS_TOKEN: 'polar_oat_native_referral_fixture',
            REVENUECAT_SECRET_KEY: 'revenuecat_native_referral_fixture',
            REVENUECAT_WEBHOOK_AUTH: 'Bearer fixture-revenuecat-webhook',
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, teams: null, supporter: null,
                plans: [
                    { id: 'plus', name: 'Plus', limits, prices: [{ interval: 'month', amountMinor: 599, currency: 'usd',
                        polarProductId: '11111111-1111-4111-8111-111111111101', storeProductIds }] },
                    { id: 'max', name: 'Max', limits, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd',
                        storeProductIds: { appStore: upgradedAppleProductId, playStore: 'max:monthly' } }] },
                ],
            }),
            HAPPIER_BILLING__NATIVE_REFERRAL_OFFERS: JSON.stringify({
                v: 1,
                apple: { appId: '0000000000', lowStock: 1, products: {
                    [appleProductId]: { offerId: 'fixture-friend-apple', codes: ['FIXTUREFIRSTMONTH'] },
                }, rewards: {
                    [appleProductId]: { offerId: 'fixture-earned-apple', codes: ['FIXTUREEARNEDMONTH'] },
                    [upgradedAppleProductId]: { offerId: 'fixture-earned-upgrade', codes: ['FIXTUREEARNEDUPGRADE'], discountMinor: 599 },
                } },
                play: { [playProductId]: { basePlanId: 'monthly', offerId: 'fixture-friend-play' } },
            }),
        };
        const rewardDiscountId = randomUUID();
        const subscriptionId = randomUUID();
        const polarProductId = '11111111-1111-4111-8111-111111111101';
        let subscription = {
            id: subscriptionId, product_id: polarProductId, status: 'active', recurring_interval: 'month',
            currency: 'usd', cancel_at_period_end: false, discount_id: null as string | null,
            current_period_end: new Date(Date.now() + 20 * 86_400_000).toISOString(),
            metadata: { reference_id: appleReferrer.id }, product: { metadata: { happier_kind: 'plus' } },
        };
        let rejectDiscountRemoval = false;
        let polarAttachments = 0;
        const dayMs = 86_400_000;
        const playInitialExpiry = Date.now() + 10 * dayMs;
        let playExpiry = playInitialExpiry;
        const playDeferrals: number[] = [];
        let referrerAppleProductId = appleProductId;
        const playSubscriber = () => {
            const expiresDate = new Date(playExpiry).toISOString();
            const purchaseDate = new Date(playInitialExpiry - 30 * dayMs).toISOString();
            return { subscriber: {
                entitlements: { plus: { product_identifier: playProductId, expires_date: expiresDate, purchase_date: purchaseDate } },
                subscriptions: { [playProductId]: {
                    store: 'play_store', expires_date: expiresDate, purchase_date: purchaseDate, is_sandbox: false,
                } },
                non_subscriptions: {},
            } };
        };
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/discounts/' && init?.method === 'POST') return Response.json({ id: rewardDiscountId });
            if (url.pathname === `/v1/subscriptions/${subscriptionId}` && init?.method === 'PATCH') {
                const { discount_id } = JSON.parse(String(init.body));
                if (rejectDiscountRemoval && discount_id === null) return new Response(null, { status: 503 });
                if (discount_id !== null) polarAttachments += 1;
                subscription = { ...subscription, discount_id };
                return Response.json(subscription);
            }
            if (url.pathname === '/v1/orders/' || url.pathname === '/v1/subscriptions/') {
                const items = url.pathname === '/v1/subscriptions/' && url.searchParams.get('metadata[reference_id]') === appleReferrer.id
                    ? [subscription] : [];
                return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            if (url.pathname === `/v1/subscribers/${playReferrer.id}`) return Response.json(playSubscriber());
            if (url.pathname === `/v1/subscribers/${playReferrer.id}/subscriptions/${encodeURIComponent(playProductId)}/defer`
                && init?.method === 'POST') {
                const { expiry_time_ms } = JSON.parse(String(init.body));
                playDeferrals.push(expiry_time_ms);
                playExpiry = expiry_time_ms;
                return Response.json(playSubscriber());
            }
            if (url.pathname === `/v1/subscribers/${paidInStore.id}`) return Response.json({ subscriber: {
                entitlements: {}, non_subscriptions: {},
                subscriptions: { [appleProductId]: {
                    store: 'app_store', is_sandbox: false, purchase_date: '2025-01-01T00:00:00Z',
                    expires_date: '2025-02-01T00:00:00Z', refunded_at: null,
                } },
            } });
            if (url.pathname === `/v1/subscribers/${referrer.id}`) return Response.json({ subscriber: {
                entitlements: {}, non_subscriptions: {},
                subscriptions: { [referrerAppleProductId]: {
                    store: 'app_store', is_sandbox: false, purchase_date: '2025-01-01T00:00:00Z',
                    expires_date: '2025-02-01T00:00:00Z', refunded_at: null,
                } },
            } });
            return new Response(null, { status: 404 });
        } });
        const post = (accountId: string, url: string, payload: object) => app.inject({
            method: 'POST', url, payload, headers: { 'x-test-user-id': accountId },
        });
        const offer = (accountId: string, store: 'app_store' | 'play_store') => post(accountId, '/v1/billing/referral-offer', {
            planId: 'plus', store,
        });
        const claimAppleReward = (accountId: string) => post(accountId, '/v1/billing/referral-offer', {
            purpose: 'reward', store: 'app_store',
        });
        const notify = async (event: object, status = 200) => {
            const response = await app.inject({
                method: 'POST', url: '/v1/billing/revenuecat', payload: { event },
                headers: { authorization: 'Bearer fixture-revenuecat-webhook' },
            });
            expect(response.statusCode, response.body).toBe(status);
        };
        try {
            const unearned = await claimAppleReward(referrer.id);
            expect(unearned.statusCode, unearned.body).toBe(200);
            expect(unearned.json()).toEqual({ kind: 'none' });
            const machine = await app.inject({
                method: 'POST', url: '/v1/billing/referral-offer',
                payload: { purpose: 'reward', store: 'app_store' },
                headers: { 'x-test-user-id': referrer.id, 'x-test-auth-token-kind': 'api_token' },
            });
            expect(machine.statusCode, machine.body).toBe(403);
            const link = await post(referrer.id, '/v1/account/referral-link', {});
            expect(link.statusCode, link.body).toBe(200);
            for (const id of [appleSecond.id, play.id, paidInStore.id]) {
                const claim = await post(id, '/v1/account/referral-code', { referralCode: link.json().code });
                expect(claim.statusCode, claim.body).toBe(200);
            }
            const refreshReferrer = await post(appleReferrer.id, '/v1/billing/refresh', {});
            expect(refreshReferrer.statusCode).toBe(200);
            await expect(db.account.findUniqueOrThrow({ where: { id: appleReferrer.id }, select: { planSource: true } }))
                .resolves.toEqual({ planSource: 'polar' });
            const appleLink = await post(appleReferrer.id, '/v1/account/referral-link', {});
            expect(appleLink.statusCode, appleLink.body).toBe(200);
            const appleClaim = await post(appleFirst.id, '/v1/account/referral-code', { referralCode: appleLink.json().code });
            expect(appleClaim.statusCode, appleClaim.body).toBe(200);
            const first = await offer(appleFirst.id, 'app_store');
            expect(first.statusCode, first.body).toBe(200);
            expect(first.headers['cache-control']).toBe('no-store');
            expect(first.json()).toEqual({ kind: 'apple_offer_code', appId: '0000000000', code: 'FIXTUREFIRSTMONTH' });
            expect((await offer(appleFirst.id, 'app_store')).json()).toEqual(first.json());
            expect((await offer(appleSecond.id, 'app_store')).json()).toEqual({ kind: 'web_discount' });
            expect((await offer(unclaimed.id, 'app_store')).json()).toEqual({ kind: 'none' });
            expect((await offer(paidInStore.id, 'play_store')).json()).toEqual({ kind: 'none' });
            const applePurchaseAt = Date.now() + 1_000;
            const appleReceipt = {
                app_user_id: appleFirst.id, original_transaction_id: 'apple-first',
                product_id: appleProductId, environment: 'PRODUCTION', store: 'APP_STORE',
                is_family_share: false, currency: 'USD',
            };
            await notify({ ...appleReceipt, id: 'apple-payment-1', type: 'INITIAL_PURCHASE',
                transaction_id: 'apple-first', purchased_at_ms: applePurchaseAt,
                price_in_purchased_currency: 2.99, offer_code: 'fixture-friend-apple' });
            const appleRenewal = { ...appleReceipt, id: 'apple-payment-2', type: 'RENEWAL',
                transaction_id: 'apple-renewal', purchased_at_ms: applePurchaseAt + 30 * 86_400_000,
                price_in_purchased_currency: 5.99 };
            const appleRewards = () => db.customerReferralReward.findMany({ where: { referrerId: appleReferrer.id } });
            const appleRefund = { ...appleRenewal, type: 'CANCELLATION', id: 'apple-refund', cancel_reason: 'CUSTOMER_SUPPORT',
                price_in_purchased_currency: -5.99, event_timestamp_ms: appleRenewal.purchased_at_ms + 1_000 };
            await notify(appleRefund);
            const refundEntry = () => db.billingRevenueEntry.findUniqueOrThrow({ where: { id: 'revenuecat:event:apple-refund' } });
            await expect(refundEntry()).resolves.toMatchObject({ relatedEntryId: null, grossCents: -599 });
            await notify(appleRenewal);
            await expect(appleRewards()).resolves.toEqual([expect.objectContaining({ state: 'pending', renewalOrderId: null })]);
            await expect(refundEntry()).resolves.toMatchObject({ relatedEntryId: 'revenuecat:event:apple-payment-2', grossCents: -599 });
            await notify(appleRefund);
            await expect(appleRewards()).resolves.toEqual([expect.objectContaining({ state: 'pending', renewalOrderId: null })]);
            const reversal = { ...appleRenewal, type: 'REFUND_REVERSED', id: 'apple-refund-reversed',
                event_timestamp_ms: appleRenewal.purchased_at_ms + 2_000 };
            await notify(reversal);
            await expect(appleRewards()).resolves.toEqual([expect.objectContaining({ state: 'qualified', friendAmountMinor: 599 })]);
            expect(subscription.discount_id).toBe(rewardDiscountId);
            await notify(reversal);
            expect(subscription.discount_id).toBe(rewardDiscountId);
            expect(polarAttachments).toBe(1);

            const laterRefund = { ...appleRefund, id: 'apple-refund-again', event_timestamp_ms: appleRenewal.purchased_at_ms + 3_000 };
            rejectDiscountRemoval = true;
            await notify(laterRefund, 502);
            await expect(appleRewards()).resolves.toEqual([expect.objectContaining({ state: 'revoked', deliveredAt: null })]);
            expect(subscription.discount_id).toBe(rewardDiscountId);
            rejectDiscountRemoval = false;
            await notify(laterRefund);
            expect(subscription.discount_id).toBeNull();
            await notify({ ...reversal, id: 'apple-refund-reversed-again', event_timestamp_ms: appleRenewal.purchased_at_ms + 4_000 });
            await notify(laterRefund);
            await expect(appleRewards()).resolves.toEqual([expect.objectContaining({ state: 'qualified', friendAmountMinor: 599 })]);
            await db.account.delete({ where: { id: appleFirst.id } });
            expect((await offer(appleSecond.id, 'app_store')).json()).toEqual({ kind: 'web_discount' });
            expect((await offer(play.id, 'play_store')).json()).toEqual({
                kind: 'play_offer', productId: playProductId, basePlanId: 'monthly', offerId: 'fixture-friend-play',
            });
            const firstPaidAt = Date.now() + 1_000;
            const nativeReceipt = {
                app_user_id: play.id, original_transaction_id: 'fixture-play-purchase-1',
                product_id: playProductId, environment: 'PRODUCTION', store: 'PLAY_STORE',
                is_family_share: false, currency: 'USD',
            };
            const firstReceipt = {
                ...nativeReceipt, id: 'fixture-payment-1', type: 'INITIAL_PURCHASE',
                transaction_id: 'fixture-play-purchase-1', purchased_at_ms: firstPaidAt,
                price_in_purchased_currency: 2.99, offer_code: 'fixture-friend-play',
            };
            const renewal = {
                ...nativeReceipt, id: 'fixture-payment-2', type: 'RENEWAL',
                transaction_id: 'fixture-play-purchase-2', purchased_at_ms: firstPaidAt + 30 * 86_400_000,
                price_in_purchased_currency: 5.99,
            };
            const playRefresh = await post(playReferrer.id, '/v1/billing/refresh', {});
            expect(playRefresh.statusCode).toBe(200);
            await expect(db.account.findUniqueOrThrow({ where: { id: playReferrer.id }, select: { planSource: true } }))
                .resolves.toEqual({ planSource: 'play' });
            const playLink = await post(playReferrer.id, '/v1/account/referral-link', {});
            expect(playLink.statusCode).toBe(200);
            const playClaim = await post(playFriend.id, '/v1/account/referral-code', { referralCode: playLink.json().code });
            expect(playClaim.statusCode).toBe(200);
            const playFriendRenewal = {
                ...renewal, app_user_id: playFriend.id, id: 'play-friend-renewal',
                original_transaction_id: 'play-friend-first', transaction_id: 'play-friend-renewal',
            };
            await notify({ ...firstReceipt, app_user_id: playFriend.id, id: 'play-friend-first',
                original_transaction_id: 'play-friend-first', transaction_id: 'play-friend-first' });
            expect(playDeferrals).toEqual([]);
            const oldPlayReward = await db.customerReferralReward.create({ data: {
                firstOrderId: randomUUID(), referrerId: playReferrer.id, state: 'qualified',
                earnedAt: new Date(playInitialExpiry - 60 * dayMs), friendAmountMinor: 599,
                playDeferralProductId: 'previous:monthly', playDeferralEndsAt: new Date(playInitialExpiry + 30 * dayMs),
            } });
            await notify(playFriendRenewal);
            await notify(playFriendRenewal);
            expect(playDeferrals).toEqual([playInitialExpiry + 30 * dayMs]);
            await expect(db.customerReferralReward.findMany({
                where: { referrerId: playReferrer.id }, orderBy: { earnedAt: 'asc' },
            })).resolves.toEqual([
                oldPlayReward,
                expect.objectContaining({ state: 'applied', deliveredAt: expect.any(Date) }),
            ]);

            const rewards = () => db.customerReferralReward.findMany({ where: { referrerId: referrer.id } });
            await notify({ ...renewal, id: 'fixture-unrelated-2', original_transaction_id: 'fixture-other-chain' });
            await notify(firstReceipt);
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'pending', deliveredAt: null })]);
            await notify(renewal);
            await notify(renewal);
            await expect(rewards()).resolves.toEqual([expect.objectContaining({
                state: 'qualified', friendAmountMinor: 599, deliveredAt: null,
            })]);
            expect((await claimAppleReward(unclaimed.id)).json()).toEqual({ kind: 'none' });
            const appleReward = await claimAppleReward(referrer.id);
            expect(appleReward.statusCode, appleReward.body).toBe(200);
            expect(appleReward.json()).toEqual({ kind: 'apple_offer_code', appId: '0000000000', code: 'FIXTUREEARNEDMONTH' });
            expect((await claimAppleReward(referrer.id)).json()).toEqual(appleReward.json());
            const allocations = () => db.appleReferralCodeAllocation.findMany({
                where: { reward: { referrerId: referrer.id } },
                select: { productId: true, offerId: true, issuedAt: true },
            });
            const issued = await allocations();
            expect(issued).toEqual([{ productId: appleProductId, offerId: 'fixture-earned-apple', issuedAt: expect.any(Date) }]);
            // Dismissing the sheet leaves the reward issued. The subscriber now has a different monthly tier.
            referrerAppleProductId = upgradedAppleProductId;
            const replay = await claimAppleReward(referrer.id);
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toEqual(appleReward.json());
            await expect(allocations()).resolves.toEqual(issued);

            const freeMonth = {
                id: 'fixture-apple-earned-payment', app_user_id: referrer.id, type: 'RENEWAL',
                original_transaction_id: 'fixture-apple-original', transaction_id: 'fixture-apple-earned-payment',
                product_id: appleProductId, environment: 'PRODUCTION', store: 'APP_STORE', is_family_share: false,
                purchased_at_ms: Date.now() + 1_000, currency: 'USD', price_in_purchased_currency: 0,
            };
            await notify({ ...freeMonth, id: 'fixture-unrelated-apple', offer_code: 'fixture-friend-apple' });
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'qualified', deliveredAt: null })]);
            await notify({ ...freeMonth, offer_code: 'fixture-earned-apple' });
            await notify({ ...freeMonth, offer_code: 'fixture-earned-apple' });
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'applied', deliveredAt: expect.any(Date) })]);
            expect((await claimAppleReward(referrer.id)).json()).toEqual({ kind: 'none' });
        } finally {
            await app.close();
        }
    });
});
