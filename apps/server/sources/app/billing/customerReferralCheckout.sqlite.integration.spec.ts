import { createHmac, randomUUID } from 'node:crypto';
import { CustomerReferralClaimResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { billingRoutes } from './registerBillingRoutes';

const plusProductId = '11111111-1111-4111-8111-111111111101';
const plusYearlyProductId = '11111111-1111-4111-8111-111111111103';
const maxProductId = '11111111-1111-4111-8111-111111111102';
const playProductId = 'plus:monthly';
const teamProductId = '11111111-1111-4111-8111-111111111104';
const limits = { sessionRetentionDays: 90, subagentRetentionDays: 30, toolOutputRetentionDays: 30,
    pinnedSessions: 100, artifactStorageBytes: 1_000_000_000 };
const env = {
    POLAR_ACCESS_TOKEN: 'polar_oat_referral_test',
    POLAR_WEBHOOK_SECRET: 'whsec_referral_test',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 0, teams: null, supporter: null,
        plans: [
            { id: 'plus', name: 'Plus', limits, prices: [
                { interval: 'month', amountMinor: 699, currency: 'usd', polarProductId: plusProductId,
                    storeProductIds: { appStore: 'dev.happier.app.plus.monthly', playStore: playProductId } },
                { interval: 'year', amountMinor: 6_900, currency: 'usd', polarProductId: plusYearlyProductId },
            ] },
            { id: 'max', name: 'Max', limits, prices: [{ interval: 'month', amountMinor: 4900, currency: 'usd', polarProductId: maxProductId }] },
        ],
    }),
};

describe('customer referral admission and first-month checkout', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-customer-referral-' }); }, 120_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => harness?.close());

    it('requires an unpaid legacy attribution to be validated again and ignores an unsolicited cookie', async () => {
        const [buyer, unclaimed, affiliateAccount] = await Promise.all([0, 1, 2].map(() =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
        // Omitting source mirrors rows that existed before source attribution was introduced.
        await db.accountReferralAttribution.create({ data: { accountId: buyer.id, referralCode: 'old-unverified-code' } });
        const seenCheckout: unknown[] = [];
        const affiliate = { tracking_id: 'approved-partner', partnership_status: 'APPROVED', email: 'partner@example.test' };
        await db.accountEmail.create({ data: {
            accountId: affiliateAccount.id, normalizedEmail: affiliate.email, address: 'Partner@example.test',
        } });
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname === 'api.affonso.io' && url.pathname === '/v1/affiliates') {
                return Response.json({ success: true, data: [affiliate], pagination: { hasNextPage: false } });
            }
            if (url.hostname === 'api.affonso.io' && url.pathname === '/v1/clicks') {
                expect(JSON.parse(String(init?.body))).toMatchObject({ trackingId: affiliate.tracking_id });
                return Response.json({ success: true, data: { id: 'clk_accepted' } });
            }
            if (url.pathname === '/v1/orders/' || url.pathname === '/v1/subscriptions/') {
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            if (url.pathname === '/v1/checkouts/') {
                seenCheckout.push(JSON.parse(String(init?.body)));
                return Response.json({ url: 'https://buy.polar.sh/affiliate' });
            }
            return new Response(null, { status: 404 });
        };
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env: { ...env, AFFONSO_API_KEY: 'affonso_test' }, fetchImpl });
        const post = (accountId: string, url: string, payload: object) => app.inject({
            method: 'POST', url, payload,
            headers: { 'x-test-user-id': accountId, cookie: 'affonso_referral=not-validated' },
        });
        const checkout = (accountId: string) => post(accountId, '/v1/billing/checkout', {
            product: 'plan:plus:month', returnUrl: 'https://app.happier.dev/settings/plan',
        });
        try {
            expect((await checkout(buyer.id)).statusCode).toBe(200);
            expect(seenCheckout.shift()).toEqual(expect.objectContaining({ metadata: { reference_id: buyer.id } }));
            expect((await post(buyer.id, '/v1/account/referral-code', { referralCode: 'not-approved' })).statusCode).toBe(404);
            expect((await post(affiliateAccount.id, '/v1/account/referral-code', { referralCode: affiliate.tracking_id })).statusCode).toBe(404);
            expect((await post(buyer.id, '/v1/account/referral-code', { referralCode: affiliate.tracking_id })).statusCode).toBe(200);
            expect((await checkout(unclaimed.id)).statusCode).toBe(200);
            expect((await checkout(buyer.id)).statusCode).toBe(200);
            expect(seenCheckout).toEqual([
                expect.objectContaining({ metadata: { reference_id: unclaimed.id } }),
                expect.objectContaining({
                    allow_discount_codes: false, metadata: { reference_id: buyer.id, affonso_referral: 'clk_accepted' },
                }),
            ]);
        } finally {
            await app.close();
        }
    });

    it.each(['polar', 'play'] as const)('records both Personal and Team first-month quotes and awards the Team renewal through %s', async planSource => {
        const discountId = randomUUID();
        const rewardDiscountId = randomUUID();
        const personalDiscountId = randomUUID();
        const [referrer, owner, teammate] = await Promise.all([0, 1, 2].map(() =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
        await db.account.update({ where: { id: referrer.id }, data: { plan: 'plus', planSource } });
        const team = await db.team.create({ data: { name: 'Referred Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: teammate.id, role: 'member' },
        ] });
        await db.accountEmail.create({ data: { accountId: owner.id, address: 'owner@example.test', normalizedEmail: 'owner@example.test' } });
        const signingKey = Buffer.from('report75-team-referral');
        const teamEnv = {
            ...env,
            ...(planSource === 'play' ? { REVENUECAT_SECRET_KEY: 'test-secret' } : {}),
            POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString('base64')}`,
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                ...JSON.parse(env.HAPPIER_PLANS__CONFIG),
                teams: {
                    freeSeats: 3, limitsFromPlanId: 'plus', polarProductId: teamProductId,
                    seatPrices: [{ interval: 'month', amountMinor: 1200, currency: 'usd' }],
                },
            }),
        };
        const discounts: unknown[] = [];
        const checkouts: unknown[] = [];
        const orders: unknown[] = [];
        const personalOrders: unknown[] = [];
        const subscriptionId = randomUUID();
        const referrerSubscriptionId = randomUUID();
        let referrerSubscription = {
            id: referrerSubscriptionId, status: 'active', product_id: plusProductId,
            recurring_interval: 'month', currency: 'usd', discount_id: null as string | null,
            cancel_at_period_end: false,
        };
        const scheduledCredits: unknown[] = [];
        const dayMs = 86_400_000;
        const initialExpiry = Date.now() + 10 * dayMs;
        let playExpiry = initialExpiry;
        const playDeferrals: number[] = [];
        const app = createAuthenticatedTestApp();
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (url.hostname === 'api.revenuecat.com') {
                const subscriber = `/v1/subscribers/${referrer.id}`;
                if (path === `${subscriber}/subscriptions/${encodeURIComponent(playProductId)}/defer` && init?.method === 'POST') {
                    playExpiry = JSON.parse(String(init.body)).expiry_time_ms;
                    playDeferrals.push(playExpiry);
                } else if (path !== subscriber) {
                    return new Response(null, { status: 404 });
                }
                return Response.json({ subscriber: {
                    entitlements: { plus: { product_identifier: playProductId } },
                    subscriptions: { [playProductId]: {
                        purchase_date: new Date(initialExpiry - 30 * dayMs).toISOString(),
                        expires_date: new Date(playExpiry).toISOString(), store: 'play_store', is_sandbox: false,
                    } },
                    non_subscriptions: {},
                } });
            }
            if (path === '/v1/orders/' || path === '/v1/subscriptions/') {
                const items = path === '/v1/orders/'
                    ? url.searchParams.get('metadata[team_id]') === team.id ? orders
                        : url.searchParams.get('metadata[reference_id]') === owner.id ? personalOrders : []
                    : url.searchParams.get('metadata[reference_id]') === referrer.id ? [referrerSubscription] : [];
                return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            if (path === '/v1/discounts/') {
                discounts.push(JSON.parse(String(init?.body)));
                return Response.json({ id: [discountId, personalDiscountId, rewardDiscountId][discounts.length - 1] });
            }
            if (path === `/v1/subscriptions/${referrerSubscriptionId}` && init?.method === 'PATCH') {
                const credit = JSON.parse(String(init.body));
                scheduledCredits.push(credit);
                referrerSubscription = { ...referrerSubscription, ...credit };
                return Response.json(referrerSubscription);
            }
            if (path === '/v1/customers/' && init?.method === 'POST') return Response.json({ id: 'team-customer' });
            if (path === '/v1/checkouts/') {
                checkouts.push(JSON.parse(String(init?.body)));
                return Response.json({ url: 'https://buy.polar.sh/team-referral' });
            }
            return new Response(null, { status: 404 });
        });
        billingRoutes(app, { env: teamEnv, fetchImpl });
        const post = (accountId: string, url: string, payload: object = {}) => app.inject({
            method: 'POST', url, payload,
            headers: { 'x-test-user-id': accountId, origin: 'https://cloud.happier.dev', cookie: 'affonso_referral=unused' },
        });
        const sendUpdate = async (metadata: Record<string, string>) => {
            const body = JSON.stringify({ type: 'subscription.updated', data: { metadata } });
            const messageId = randomUUID();
            const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = createHmac('sha256', signingKey).update(`${messageId}.${timestamp}.${body}`).digest('base64');
            const reply = await app.inject({
                method: 'POST', url: '/v1/billing/polar', payload: body,
                headers: {
                    'content-type': 'application/json', 'webhook-id': messageId,
                    'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}`,
                },
            });
            expect(reply.statusCode, reply.body).toBe(200);
        };
        const paidOrder = (billing_reason: string, created_at: string) => ({
            id: randomUUID(), product_id: teamProductId, subscription_id: subscriptionId, billing_reason, created_at,
            status: 'paid', paid: true, net_amount: 2_400, currency: 'usd', metadata: { team_id: team.id },
            product: { metadata: { happier_kind: 'team' } },
        });
        try {
            const link = await post(referrer.id, '/v1/account/referral-link');
            expect(link.statusCode, link.body).toBe(200);
            expect((await post(owner.id, '/v1/account/referral-code', { referralCode: link.json().code })).statusCode).toBe(200);
            const checkout = await post(owner.id, `/v1/teams/${team.id}/billing/checkout`);
            expect(checkout.statusCode, checkout.body).toBe(200);
            expect(discounts).toEqual([expect.objectContaining({
                duration: 'once', amounts: { usd: 1000 }, products: [teamProductId], max_redemptions: 1,
            })]);
            expect(checkouts).toEqual([expect.objectContaining({
                products: [teamProductId], units: 2, discount_id: discountId,
                metadata: { team_id: team.id, billing_account_id: owner.id },
            })]);
            const personal = await post(owner.id, '/v1/billing/checkout', {
                product: 'plan:plus:month', returnUrl: 'https://app.happier.dev/settings/plan',
            });
            expect(personal.statusCode, personal.body).toBe(200);
            expect(checkouts[1]).toMatchObject({ products: [plusProductId], discount_id: personalDiscountId });
            const rewards = () => db.customerReferralReward.findMany({ where: { referrerId: referrer.id } });
            const firstOrder = { ...paidOrder('subscription_create', '2026-09-10T00:00:00Z'), discount_id: discountId, net_amount: 1_400 };
            orders.push(firstOrder);
            const personalOrder = {
                ...firstOrder, id: randomUUID(), product_id: plusProductId, subscription_id: randomUUID(),
                discount_id: personalDiscountId, net_amount: 350, customer: { external_id: owner.id },
                metadata: { reference_id: owner.id }, product: { metadata: { happier_kind: 'plus' } },
            };
            await sendUpdate({ team_id: team.id });
            const laterCheckout = await post(owner.id, '/v1/billing/checkout', {
                product: 'plan:plus:month', returnUrl: 'https://app.happier.dev/settings/plan',
            });
            expect(laterCheckout.statusCode, laterCheckout.body).toBe(200);
            expect(checkouts[2]).not.toHaveProperty('discount_id');
            personalOrders.push(personalOrder);
            await sendUpdate({ reference_id: owner.id });
            await expect(rewards()).resolves.toEqual(expect.arrayContaining([
                expect.objectContaining({ firstOrderId: firstOrder.id, state: 'pending', deliveredAt: null }),
                expect.objectContaining({ firstOrderId: personalOrder.id, state: 'pending', deliveredAt: null }),
            ]));
            const teamRenewal = paidOrder('subscription_cycle', '2026-10-10T00:00:00Z');
            orders.push(teamRenewal);
            await sendUpdate({ team_id: team.id });
            await sendUpdate({ team_id: team.id });
            expect(await rewards()).toHaveLength(2);
            await expect(rewards()).resolves.toEqual(expect.arrayContaining([
                expect.objectContaining({
                    firstOrderId: firstOrder.id, friendAmountMinor: 2_400,
                    ...(planSource === 'play' ? { state: 'applied', deliveredAt: expect.any(Date) } : { state: 'qualified', deliveredAt: null }),
                }),
                expect.objectContaining({ firstOrderId: personalOrder.id, state: 'pending', deliveredAt: null }),
            ]));
            if (planSource === 'play') {
                expect(playDeferrals).toEqual([initialExpiry + 30 * dayMs]);
                expect(scheduledCredits).toEqual([]);
                expect(discounts).toHaveLength(2);
                return;
            }
            expect(discounts).toHaveLength(3);
            expect(discounts[2]).toMatchObject({ amounts: { usd: 1_900 }, products: expect.arrayContaining([plusProductId, maxProductId]), max_redemptions: 1 });
            expect(scheduledCredits).toEqual([{ discount_id: rewardDiscountId }]);

            orders[1] = { ...teamRenewal, status: 'refunded', refunded_amount: teamRenewal.net_amount };
            await sendUpdate({ team_id: team.id });
            await sendUpdate({ team_id: team.id });
            await expect(db.customerReferralReward.findUnique({ where: { firstOrderId: firstOrder.id } }))
                .resolves.toMatchObject({ state: 'revoked', deliveredAt: null });
            expect(scheduledCredits).toEqual([{ discount_id: rewardDiscountId }, { discount_id: null }]);
        } finally {
            await app.close();
        }
    });

    it('admits cross-Account first touch once and applies the capped discount instead of affiliate credit', async () => {
        const discountId = randomUUID();
        const checkouts: Array<Record<string, unknown>> = [];
        const discounts: Array<Record<string, unknown>> = [];
        const secondDiscountId = randomUUID();
        let providerUnavailable = false;
        const pastOrders = new Map<string, Record<string, unknown>>();
        const pastSubscriptions = new Map<string, Record<string, unknown>>();
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/subscriptions/' || path === '/v1/orders/') {
                const ref = url.searchParams.get('metadata[reference_id]') ?? '';
                if (providerUnavailable) return new Response(null, { status: 503 });
                const order = (path === '/v1/orders/' ? pastOrders : pastSubscriptions).get(ref);
                const items = order ? [order] : [];
                return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            if (path === '/v1/discounts/') {
                discounts.push(JSON.parse(String(init?.body)));
                return Response.json({ id: discounts.length === 1 ? discountId : secondDiscountId });
            }
            if (path !== '/v1/checkouts/') return new Response('{}', { status: 404 });
            checkouts.push(JSON.parse(String(init?.body)));
            return Response.json({ url: 'https://buy.polar.sh/customer-referral' });
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        const account = () => db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } });
        const [referrer, friend, affiliateFirst, returning, reusedCustomer] = await Promise.all([account(), account(), account(), account(), account()]);
        const request = (accountId: string, url: string, payload: object, cookie?: string) => app.inject({
            method: 'POST', url, payload, headers: { 'x-test-user-id': accountId, ...(cookie ? { cookie } : {}) },
        });
        const claim = (accountId: string, referralCode: string) => request(accountId, '/v1/account/referral-code', { referralCode });
        const checkout = (accountId: string, product: string, returnUrl = 'https://app.happier.dev/settings/plan') => request(accountId, '/v1/billing/checkout', {
            product, returnUrl,
        }, 'affonso_referral=trusted-browser-first-touch');
        const quote = (accountId: string, interval: 'month' | 'year') => app.inject({
            method: 'GET', url: '/v1/billing/plan-switch/estimate',
            query: { product: `plan:plus:${interval}`, checkoutReturnUrl: 'https://app.happier.dev/settings/plan' },
            headers: { 'x-test-user-id': accountId },
        });
        try {
            const link = await request(referrer.id, '/v1/account/referral-link', {});
            expect(link.statusCode, link.body).toBe(200);
            const { code, url } = link.json();
            expect(new URL(url).searchParams.get('via')).toBe(code);
            expect((await request(referrer.id, '/v1/account/referral-link', {})).json()).toEqual({ code, url });
            expect((await claim(referrer.id, code)).statusCode).toBe(404);
            expect((await claim(friend.id, code)).statusCode).toBe(200);
            await expect(db.accountReferralAttribution.findUnique({ where: { accountId: friend.id } }))
                .resolves.toMatchObject({ referralCode: code, source: 'customer' });
            const monthly = await quote(friend.id, 'month');
            expect(monthly.statusCode, monthly.body).toBe(200);
            expect(monthly.json()).toMatchObject({ checkout: { amountMinor: 350, currency: 'usd' } });
            expect(discounts).toHaveLength(0);
            const yearly = await quote(friend.id, 'year');
            expect(yearly.statusCode, yearly.body).toBe(200);
            expect(yearly.json()).toMatchObject({ checkout: null });
            expect((await checkout(friend.id, 'plan:plus:year')).statusCode).toBe(200);
            const yearlyCheckout = checkouts.pop();
            expect(yearlyCheckout).toMatchObject({ products: [plusYearlyProductId] });
            expect(yearlyCheckout).not.toHaveProperty('discount_id');
            expect(discounts).toHaveLength(0);
            const nativeCheckoutStart = fetchImpl.mock.calls.length;
            expect((await checkout(friend.id, 'plan:max:month', 'happier:///settings/plan')).statusCode).toBe(200);
            const subscriptionRefsSince = (start: number) => fetchImpl.mock.calls.slice(start)
                .map(([input]) => new URL(String(input)))
                .filter(url => url.pathname === '/v1/subscriptions/')
                .map(url => url.searchParams.get('metadata[reference_id]'));
            expect.soft(subscriptionRefsSince(nativeCheckoutStart)).toEqual([friend.id]);
            expect(checkouts[0]).toMatchObject({
                discount_id: discountId, success_url: 'https://cloud.happier.dev/settings/plan',
                metadata: { reference_id: friend.id },
            });
            const webCheckoutStart = fetchImpl.mock.calls.length;
            expect((await checkout(friend.id, 'plan:plus:month')).statusCode).toBe(200);
            expect.soft(subscriptionRefsSince(webCheckoutStart)).toEqual([friend.id]);
            expect(discounts).toEqual([
                expect.objectContaining({ duration: 'once', type: 'fixed', amounts: { usd: 1000 }, products: [maxProductId], max_redemptions: 1 }),
                expect.objectContaining({ duration: 'once', type: 'fixed', amounts: { usd: 349 }, products: [plusProductId], max_redemptions: 1 }),
            ]);
            expect(checkouts[1]).toMatchObject({ discount_id: secondDiscountId });
            expect(monthly.json().checkout.amountMinor).toBe(699 - (discounts[1]?.amounts as { usd: number }).usd);
            expect((await checkout(friend.id, 'plan:max:month')).statusCode).toBe(200);
            expect(checkouts[2]).toMatchObject({ discount_id: discountId });
            expect(discounts).toHaveLength(2);
            expect(checkouts[0]).toMatchObject({ discount_id: discountId, metadata: { reference_id: friend.id } });
            expect(checkouts[0]?.metadata).not.toHaveProperty('affonso_referral');

            await db.accountReferralAttribution.create({ data: { accountId: affiliateFirst.id, source: 'affiliate', referralCode: 'trusted-browser-first-touch' } });
            expect((await checkout(affiliateFirst.id, 'plan:plus:month')).statusCode).toBe(200);
            expect((await claim(affiliateFirst.id, code)).statusCode).toBe(409);
            expect((await checkout(affiliateFirst.id, 'plan:plus:month')).statusCode).toBe(200);
            expect(checkouts[3]).not.toHaveProperty('discount_id');
            expect(checkouts[3]?.metadata).toMatchObject({ affonso_referral: 'trusted-browser-first-touch' });
            expect((await quote(affiliateFirst.id, 'month')).json()).toMatchObject({ checkout: null });

            pastOrders.set(returning.id, {
                id: randomUUID(), customer: { external_id: returning.id }, product_id: plusProductId,
                created_at: '2026-01-01T00:00:00Z', status: 'paid', paid: true, net_amount: 599, currency: 'usd',
            });
            expect((await claim(returning.id, code)).statusCode).toBe(404);
            // Polar reused the earlier Account's customer: its subscription, not the stale external ID, proves the payer.
            pastOrders.set(reusedCustomer.id, { ...pastOrders.get(returning.id), id: randomUUID(), customer_id: 'reused-customer' });
            pastSubscriptions.set(reusedCustomer.id, { id: randomUUID(), status: 'canceled', customer_id: 'reused-customer',
                metadata: { reference_id: reusedCustomer.id } });
            expect((await claim(reusedCustomer.id, code)).statusCode).toBe(404);
            expect((await checkout(returning.id, 'plan:plus:month')).statusCode).toBe(200);
            expect(checkouts[5]).not.toHaveProperty('discount_id');

            fetchImpl.mockClear();
            providerUnavailable = true;
            const afterLostAnswer = await claim(friend.id, code);
            expect(afterLostAnswer.statusCode, afterLostAnswer.body).toBe(200);
            expect(CustomerReferralClaimResultV1Schema.parse(afterLostAnswer.json())).toEqual({ ok: true });
            expect((await claim(friend.id, randomUUID())).statusCode).toBe(409);
            expect((await quote(friend.id, 'month')).json()).toMatchObject({ checkout: { friendDiscountAtCheckout: true } });
            expect((await quote(returning.id, 'month')).json()).toMatchObject({ checkout: null });
            providerUnavailable = false;
            pastOrders.set(friend.id, { ...pastOrders.get(returning.id), customer: { external_id: friend.id } });
            const afterPurchase = await claim(friend.id, code);
            expect(afterPurchase.statusCode, afterPurchase.body).toBe(200);
            expect(CustomerReferralClaimResultV1Schema.parse(afterPurchase.json())).toEqual({ ok: true });
            expect((await quote(friend.id, 'month')).json()).toMatchObject({ checkout: null });

            const reusedSubscription = { ...pastSubscriptions.get(reusedCustomer.id), metadata: { reference_id: friend.id } };
            pastOrders.set(friend.id, pastOrders.get(reusedCustomer.id)!);
            pastSubscriptions.set(friend.id, reusedSubscription);
            const returningCheckoutStart = fetchImpl.mock.calls.length;
            expect((await checkout(friend.id, 'plan:plus:month')).statusCode).toBe(200);
            expect.soft(subscriptionRefsSince(returningCheckoutStart)).toEqual([friend.id]);
            expect(checkouts.at(-1)).not.toHaveProperty('discount_id');

            pastSubscriptions.set(friend.id, { ...reusedSubscription, status: 'active', product_id: plusProductId });
            const activeCheckoutStart = fetchImpl.mock.calls.length;
            const active = await checkout(friend.id, 'plan:plus:month');
            expect(active.statusCode, active.body).toBe(409);
            expect(active.json()).toEqual({ error: 'polar_subscription_active' });
            expect(subscriptionRefsSince(activeCheckoutStart)).toEqual([friend.id]);
            expect(discounts).toHaveLength(2);
        } finally {
            await app.close();
        }
    });
});
