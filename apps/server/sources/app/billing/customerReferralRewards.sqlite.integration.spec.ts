import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH, PlansConfigV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { registerAccountPlanRoute } from '@/app/plans/registerAccountPlanRoute';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

import { materializePolarCustomerFirstMonthDiscount } from './customerReferralEligibility';
import { billingRoutes } from './registerBillingRoutes';
import { schedulePolarReferralCreditsForRenewal } from './customerReferralRewards';

const productId = '11111111-1111-4111-8111-111111111102';
const teamProductId = '11111111-1111-4111-8111-111111111104';
const plusProductId = '11111111-1111-4111-8111-111111111103';
const playProductId = 'max:monthly';
const dayMs = 86_400_000;
const webhookKey = Buffer.from('customer-referral-reward-test');
const env = {
    POLAR_ACCESS_TOKEN: 'polar_oat_referral_test',
    POLAR_WEBHOOK_SECRET: `whsec_${webhookKey.toString('base64')}`,
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 0, teams: null, supporter: null,
        plans: [{ id: 'max', name: 'Max', limits: {
            sessionRetentionDays: 90, subagentRetentionDays: 30, toolOutputRetentionDays: 30,
            pinnedSessions: 100, artifactStorageBytes: 1_000_000_000,
        }, prices: [{ interval: 'month', amountMinor: 4_900, currency: 'usd', polarProductId: productId,
            storeProductIds: { appStore: 'dev.happier.app.max.monthly', playStore: playProductId } }] }, {
            id: 'plus', name: 'Plus', limits: {
                sessionRetentionDays: 90, subagentRetentionDays: 30, toolOutputRetentionDays: 30,
                pinnedSessions: 100, artifactStorageBytes: 1_000_000_000,
            }, prices: [{ interval: 'month', amountMinor: 599, currency: 'usd', polarProductId: plusProductId }],
        }],
    }),
};

describe('settled customer referral rewards', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => { harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-referral-reward-' }); }, 120_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => harness?.close());

    it('reads Polar subscriptions only for referrers with available renewal credits', async () => {
        const [rewarded, unrewarded] = await Promise.all([
            db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain', plan: 'max', planSource: 'polar' } }),
            db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain', plan: 'max', planSource: 'polar' } }),
        ]);
        const firstOrderId = randomUUID();
        await db.customerReferralReward.create({ data: {
            firstOrderId, referrerId: rewarded.id, state: 'qualified', friendAmountMinor: 3_900, earnedAt: new Date(),
        } });
        const subscriptionId = randomUUID();
        const discountId = randomUUID();
        const listSubscriptionsForRef = vi.fn(async (_accountId: string) => [{
            id: subscriptionId, product_id: productId, status: 'active', recurring_interval: 'month',
            currency: 'usd', cancel_at_period_end: false, discount_id: null,
        }]);
        const setReferralDiscount = vi.fn(async (_subscriptionId: string, _discountId: string | null) => {});
        await schedulePolarReferralCreditsForRenewal({
            listSubscriptionsForRef, createReferralDiscount: async () => discountId, setReferralDiscount,
        }, PlansConfigV1Schema.parse(JSON.parse(env.HAPPIER_PLANS__CONFIG)), new Map([
            [unrewarded.id, null], [rewarded.id, null],
        ]), env);

        expect(setReferralDiscount.mock.calls).toEqual([[subscriptionId, discountId]]);
        await expect(db.customerReferralReward.findUnique({ where: { firstOrderId } }))
            .resolves.toMatchObject({ polarDiscountId: discountId, state: 'qualified' });
        expect(listSubscriptionsForRef.mock.calls).toEqual([[rewarded.id]]);
    });

    it('applies the oldest available Play reward after the subscription has renewed beyond an earlier deferral', async () => {
        const referrer = await db.account.create({ data: { encryptionMode: 'plain', plan: 'max', planSource: 'play' } });
        const now = Date.now();
        const currentExpiry = now + 20 * dayMs;
        const older = await db.customerReferralReward.create({ data: {
            firstOrderId: randomUUID(), referrerId: referrer.id, state: 'qualified', friendAmountMinor: 3900,
            earnedAt: new Date(now - 60 * dayMs), playDeferralProductId: playProductId,
            playDeferralEndsAt: new Date(currentExpiry - 30 * dayMs),
        } });
        const [next, later] = await Promise.all([2, 1].map(daysAgo => db.customerReferralReward.create({ data: {
            firstOrderId: randomUUID(), referrerId: referrer.id, state: 'qualified', friendAmountMinor: 3900,
            earnedAt: new Date(now - daysAgo * dayMs),
        } })));
        const deferrals: number[] = [];
        let expiresAt = currentExpiry;
        const subscriberPath = `/v1/subscribers/${referrer.id}`;
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env: { ...env, REVENUECAT_SECRET_KEY: 'test-secret' }, fetchImpl: async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname !== 'api.revenuecat.com') {
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            if (url.pathname === `${subscriberPath}/subscriptions/${encodeURIComponent(playProductId)}/defer` && init?.method === 'POST') {
                expiresAt = JSON.parse(String(init.body)).expiry_time_ms;
                deferrals.push(expiresAt);
            } else if (url.pathname !== subscriberPath) {
                return new Response(null, { status: 404 });
            }
            return Response.json({ subscriber: {
                entitlements: { max: { product_identifier: playProductId } },
                subscriptions: { [playProductId]: {
                    purchase_date: new Date(currentExpiry - 30 * dayMs).toISOString(),
                    expires_date: new Date(expiresAt).toISOString(), store: 'play_store', is_sandbox: false,
                } },
                non_subscriptions: {},
            } });
        } });
        try {
            const response = await app.inject({
                method: 'POST', url: '/v1/billing/refresh', payload: {}, headers: { 'x-test-user-id': referrer.id },
            });
            expect(response.statusCode).toBe(200);
            const target = currentExpiry + 11 * dayMs;
            expect(deferrals).toEqual([target]);
            await expect(db.customerReferralReward.findMany({
                where: { referrerId: referrer.id }, orderBy: { earnedAt: 'asc' },
            })).resolves.toEqual([
                older,
                { ...next, state: 'applied', deliveredAt: expect.any(Date),
                    playDeferralProductId: playProductId, playDeferralEndsAt: new Date(target) },
                later,
            ]);
        } finally {
            await app.close();
        }
    });

    it.each([
        { source: 'app_store', scenario: 'revokes an unused reward on a full refund', dispute: false },
        { source: 'app_store', scenario: 'revokes an unused reward on a lost dispute', dispute: true },
        { source: 'app_store', scenario: 'keeps an unused reward when a newer win arrives first', dispute: true, correction: 'win-first' },
        { source: 'app_store', scenario: 'restores an unused reward after a later dispute win', dispute: true, correction: 'loss-first' },
        { source: 'polar', scenario: 'keeps a Polar credit until an invoice is eligible', dispute: false },
        { source: 'polar', scenario: 'removes its unused Polar credit after a lost dispute', dispute: true },
        { source: 'polar', scenario: 'removes its unused Polar credit on refund readback', dispute: false, refundReadback: true },
        { source: 'play', scenario: 'defers Play once when RevenueCat loses the response', dispute: false },
        { source: 'play', scenario: 'excludes a renewal first disclosed by a lost dispute', dispute: true, lossFirst: true },
        { source: 'play', scenario: 'excludes a renewal first disclosed by a full refund', dispute: false, lossFirst: true },
        { source: 'play', scenario: 'excludes a Team renewal first disclosed by a lost dispute', dispute: true, lossFirst: true, team: true },
        { source: null, scenario: 'keeps a credit until the referrer starts a paid subscription', dispute: false },
        { source: null, scenario: 'allows the twelfth reward across calendar years', dispute: false, priorRewards: 11 },
        { source: null, scenario: 'expires the thirteenth reward within the calendar year', dispute: false, priorRewards: 12 },
        { source: null, scenario: 'earns from a reused Polar customer its subscription proves', dispute: false, reusedCustomer: true },
    ])('$scenario after the second settled month', async ({ source, dispute, refundReadback, priorRewards, reusedCustomer, lossFirst, team, correction }) => {
        const paidEndsAt = new Date(Date.now() + 10 * dayMs);
        const [referrer, friend, previous] = await Promise.all([
            db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain', plan: source ? 'max' : null, planSource: source, planEndsAt: source ? paidEndsAt : null, planRenews: source === 'polar' } }),
            db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } }),
            db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } }),
        ]);
        const teamId = team ? (await db.team.create({ data: { name: 'Referred Team' } })).id : null;
        if (teamId) await db.teamMembership.create({ data: { teamId, accountId: friend.id, role: 'owner' } });
        const billedProduct = teamId ? teamProductId : productId;
        const metadata = teamId ? { team_id: teamId, billing_account_id: friend.id } : { reference_id: friend.id };
        // Polar reused the earlier Account's customer by email; its external ID still names that Account.
        const friendCustomer = reusedCustomer
            ? { customer_id: 'reused-customer', customer: { external_id: previous.id } }
            : { customer: { external_id: teamId ? `team:${teamId}` : friend.id } };
        const subscriptionId = randomUUID();
        const discountId = randomUUID();
        const creditId = randomUUID();
        const orders: Array<Record<string, unknown>> = [];
        let subscription: Record<string, unknown> | null = null;
        const referrerOrders: Array<Record<string, unknown>> = [];
        const referrerSubscriptionId = randomUUID();
        const scheduledCredits: unknown[] = [];
        const newCheckouts: unknown[] = [];
        const discounts: unknown[] = [];
        const playDeferrals: unknown[] = [];
        let playExpiry = paidEndsAt;
        let referrerSubscription: Record<string, unknown> | null = null;
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.hostname === 'api.revenuecat.com') {
                if (url.pathname === `/v1/subscribers/${referrer.id}/subscriptions/${encodeURIComponent(playProductId)}/defer`) {
                    const body = JSON.parse(String(init?.body));
                    playDeferrals.push(body);
                    playExpiry = new Date(body.expiry_time_ms);
                    return new Response(null, { status: 503 });
                }
                if (url.pathname !== `/v1/subscribers/${referrer.id}`) return new Response(null, { status: 404 });
                return Response.json({ subscriber: {
                    entitlements: { max: { product_identifier: playProductId } },
                    subscriptions: { [playProductId]: {
                        purchase_date: new Date(paidEndsAt.getTime() - 30 * dayMs).toISOString(),
                        expires_date: playExpiry.toISOString(), store: 'play_store', is_sandbox: false,
                    } },
                    non_subscriptions: {},
                } });
            }
            if (url.pathname === '/v1/discounts/') {
                discounts.push(JSON.parse(String(init?.body)));
                return Response.json({ id: discounts.length === 1 ? discountId : creditId });
            }
            if (url.pathname === `/v1/discounts/${creditId}` && !init?.method) {
                return Response.json({ type: 'fixed', duration: 'once', amounts: { usd: 1_900 },
                    products: [{ id: productId }, { id: plusProductId }] });
            }
            if (url.pathname.startsWith('/v1/discounts/') && init?.method === 'PATCH') {
                return new Response(null, { status: 409 });
            }
            if (url.pathname === '/v1/checkouts/') {
                newCheckouts.push(JSON.parse(String(init?.body)));
                return Response.json({ url: 'https://buy.polar.sh/customer-referral' });
            }
            if (url.pathname === `/v1/subscriptions/${referrerSubscriptionId}` && init?.method === 'PATCH') {
                const body = JSON.parse(String(init.body));
                scheduledCredits.push(body);
                referrerSubscription = { ...referrerSubscription, ...body };
                return Response.json(referrerSubscription);
            }
            const exactOrder = orders.find(({ id }) => url.pathname === `/v1/orders/${id}`);
            if (exactOrder) return Response.json(exactOrder);
            const friendRead = url.searchParams.get('metadata[reference_id]') === friend.id
                || (teamId !== null && url.searchParams.get('metadata[team_id]') === teamId);
            const items = friendRead
                ? url.pathname === '/v1/orders/' ? orders : subscription ? [subscription] : []
                : url.pathname === '/v1/orders/' ? referrerOrders : referrerSubscription ? [referrerSubscription] : [];
            return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
        };
        const app = createAuthenticatedTestApp();
        const plans = PlansConfigV1Schema.parse(JSON.parse(env.HAPPIER_PLANS__CONFIG));
        if (teamId) {
            plans.teams = { freeSeats: 3, limitsFromPlanId: 'max', polarProductId: teamProductId,
                seatPrices: [{ interval: 'month', amountMinor: 4_900, currency: 'usd' }] };
        }
        const billingEnv = { ...env, HAPPIER_PLANS__CONFIG: JSON.stringify(plans),
            ...(source === 'play' ? { REVENUECAT_SECRET_KEY: 'test-secret' } : {}) };
        billingRoutes(app, { env: billingEnv, fetchImpl });
        if (source === 'app_store') {
            for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
            registerAccountPlanRoute(app);
        }
        const post = (accountId: string, url: string, payload: object = {}) => app.inject({
            method: 'POST', url, payload, headers: { 'x-test-user-id': accountId },
        });
        const rewards = () => db.customerReferralReward.findMany({ where: { referrerId: referrer.id } });
        const grants = () => db.planGrant.findMany({ where: { accountId: referrer.id } });
        const paidOrder = (billing_reason: string, elapsedDays: number, overrides = {}) => ({
            id: randomUUID(), created_at: new Date(Date.now() - elapsedDays * dayMs).toISOString(),
            product_id: billedProduct, subscription_id: subscriptionId, billing_reason,
            status: 'paid', paid: true, net_amount: 3_900, currency: 'usd',
            refunded_amount: 0, metadata, ...friendCustomer,
            product: { metadata: { happier_kind: teamId ? 'team' : 'max' } }, ...overrides,
        });
        const signedWebhook = (type: string, data: object, id = randomUUID()) => {
            const body = JSON.stringify({ type, data });
            const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = createHmac('sha256', webhookKey).update(`${id}.${timestamp}.${body}`).digest('base64');
            return { method: 'POST', url: '/v1/billing/polar', payload: body, headers: {
                'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp,
                'webhook-signature': `v1,${signature}`,
            } } as const;
        };
        const refreshAsFriend = async () => {
            const result = teamId
                ? await app.inject(signedWebhook('subscription.updated', { metadata }))
                : await post(friend.id, '/v1/billing/refresh');
            expect(result.statusCode, result.body).toBe(200);
        };
        const sendLoss = async (order: ReturnType<typeof paidOrder>, type: 'dispute.updated' | 'refund.created') => {
            const id = randomUUID();
            const at = new Date().toISOString();
            const request = signedWebhook(type, {
                id, order_id: order.id, currency: 'usd', amount: order.net_amount,
                ...(type === 'dispute.updated' ? { status: 'lost', modified_at: at } : { status: 'succeeded', created_at: at }),
            }, id);
            const first = await app.inject(request);
            expect(first.statusCode, first.body).toBe(200);
            const replay = await app.inject(request);
            expect(replay.statusCode, replay.body).toBe(200);
            return id;
        };
        const loseDispute = (order: ReturnType<typeof paidOrder>) => sendLoss(order, 'dispute.updated');
        try {
            const code = (await post(referrer.id, '/v1/account/referral-link')).json().code;
            expect((await post(friend.id, '/v1/account/referral-code', { referralCode: code })).statusCode).toBe(200);
            if (teamId) {
                await materializePolarCustomerFirstMonthDiscount({ createReferralDiscount: async () => discountId }, {
                    accountId: friend.id, scope: `team:${teamId}`, productId: billedProduct, amountMinor: 1_000,
                });
            } else {
                const checkout = await post(friend.id, '/v1/billing/checkout', {
                    product: 'plan:max:month', returnUrl: 'https://app.happier.dev/settings/plan',
                });
                expect(checkout.statusCode, checkout.body).toBe(200);
            }
            subscription = {
                id: subscriptionId, status: 'active', recurring_interval: 'month', product_id: billedProduct, currency: 'usd',
                current_period_end: new Date(Date.now() + 20 * dayMs).toISOString(), cancel_at_period_end: false,
                metadata, product: { metadata: { happier_kind: teamId ? 'team' : 'max' } },
                ...(teamId ? { ...friendCustomer, units: 1 } : {}),
                ...(reusedCustomer ? { customer_id: friendCustomer.customer_id } : {}),
            };
            const initialOrder = paidOrder('subscription_create', 33, { discount_id: discountId });
            orders.push(initialOrder);
            await refreshAsFriend();
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'pending', deliveredAt: null })]);
            orders.push(paidOrder('subscription_update', 20));
            orders.push(paidOrder('subscription_cycle', 3, { status: 'refunded', refunded_amount: 3_900 }));
            await refreshAsFriend();
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'pending', deliveredAt: null })]);
            const renewal = paidOrder('subscription_cycle', 2);
            if (priorRewards !== undefined) {
                const year = new Date(renewal.created_at).getUTCFullYear();
                await db.customerReferralReward.createMany({ data: [
                    ...Array.from({ length: priorRewards }, () => ({
                        firstOrderId: randomUUID(), referrerId: referrer.id, state: 'applied', earnedAt: new Date(Date.UTC(year, 0, 1)),
                    })),
                    { firstOrderId: randomUUID(), referrerId: referrer.id, state: 'applied', earnedAt: new Date(Date.UTC(year - 1, 0, 1)) },
                    { firstOrderId: randomUUID(), referrerId: referrer.id, state: 'revoked', earnedAt: new Date(Date.UTC(year, 0, 1)) },
                ] });
            }
            orders.push(renewal);
            let qualifyingRenewal = renewal;
            if (lossFirst) {
                const loss = await sendLoss(renewal, dispute ? 'dispute.updated' : 'refund.created');
                await refreshAsFriend();
                const movements = await db.billingRevenueEntry.findMany({
                    where: { provider: 'polar', externalId: loss, relatedEntryId: `polar:order:${renewal.id}` },
                });
                expect(movements).toEqual([expect.objectContaining({ grossCents: -renewal.net_amount })]);
                expect(playDeferrals).toEqual([]);
                await expect(rewards()).resolves.toEqual([expect.objectContaining({
                    state: 'pending', renewalOrderId: null, deliveredAt: null,
                })]);
                qualifyingRenewal = paidOrder('subscription_cycle', 1);
                orders.push(qualifyingRenewal);
            }
            await refreshAsFriend();
            await refreshAsFriend();
            if (priorRewards !== undefined) {
                await expect(db.customerReferralReward.findUnique({ where: { firstOrderId: initialOrder.id } }))
                    .resolves.toMatchObject({ state: priorRewards === 12 ? 'expired' : 'qualified', renewalOrderId: renewal.id });
                return;
            }
            if (source === 'app_store') {
                await expect(grants()).resolves.toEqual([]);
                await expect(rewards()).resolves.toEqual([expect.objectContaining({
                    state: 'qualified', deliveredAt: null, polarDiscountId: null,
                })]);
                const notice = await app.inject({
                    method: 'GET', url: '/v1/account/plan?includeQuota=1',
                    headers: { 'x-test-user-id': referrer.id },
                });
                expect(notice.statusCode, notice.body).toBe(200);
                expect(notice.json()).not.toHaveProperty('referralExtension');
                if (correction) {
                    const id = randomUUID();
                    const amount = renewal.net_amount;
                    const deliver = async (status: 'won' | 'lost') => {
                        const modified_at = new Date(Date.now() - (status === 'lost' ? dayMs : 0)).toISOString();
                        const result = await app.inject(signedWebhook('dispute.updated', {
                            id, order_id: renewal.id, amount, status, currency: 'usd', modified_at,
                        }));
                        expect(result.statusCode, result.body).toBe(200);
                    };
                    const steps = correction === 'win-first' ? ['won', 'lost'] as const : ['lost', 'won'] as const;
                    await deliver(steps[0]);
                    await expect(rewards()).resolves.toEqual([expect.objectContaining({
                        state: steps[0] === 'lost' ? 'revoked' : 'qualified', deliveredAt: null,
                    })]);
                    await deliver(steps[1]);
                    const qualified = [expect.objectContaining({ state: 'qualified', renewalOrderId: renewal.id, deliveredAt: null })];
                    await expect(rewards()).resolves.toEqual(qualified);
                    for (const status of steps) await deliver(status);
                    await refreshAsFriend();
                    await expect(rewards()).resolves.toEqual(qualified);
                    if (correction === 'loss-first') {
                        const refund = { id: randomUUID(), order_id: renewal.id, amount, currency: 'usd',
                            created_at: new Date().toISOString() };
                        const withdrawn = await app.inject(signedWebhook('refund.created', { ...refund, status: 'succeeded' }));
                        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                        const restored = await app.inject(signedWebhook('refund.updated', {
                            ...refund, status: 'failed', modified_at: new Date().toISOString(),
                        }));
                        expect(restored.statusCode, restored.body).toBe(200);
                        await refreshAsFriend();
                        await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'revoked', deliveredAt: null })]);
                    }
                    return;
                }
                if (dispute) {
                    await loseDispute(renewal);
                } else {
                    orders[orders.length - 1] = { ...renewal, status: 'refunded', refunded_amount: renewal.net_amount };
                    await refreshAsFriend();
                }
                await refreshAsFriend();
                await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'revoked', deliveredAt: null })]);
                return;
            }
            const refreshReferrer = async () => {
                const result = await post(referrer.id, '/v1/billing/refresh');
                expect(result.statusCode, result.body).toBe(200);
            };
            if (source === 'play') {
                expect(playDeferrals).toEqual([{ expiry_time_ms: paidEndsAt.getTime() + 11 * dayMs }]);
                await expect(rewards()).resolves.toEqual([expect.objectContaining({
                    state: 'qualified', renewalOrderId: qualifyingRenewal.id, deliveredAt: null,
                })]);
                await refreshReferrer();
                await refreshReferrer();
                expect(playDeferrals).toHaveLength(1);
                await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'applied', deliveredAt: expect.any(Date) })]);
                return;
            }
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ deliveredAt: null })]);
            if (source === 'polar') {
                referrerSubscription = { ...subscription, id: referrerSubscriptionId, discount_id: randomUUID(), metadata: { reference_id: referrer.id } };
                await refreshReferrer();
                expect(scheduledCredits).toEqual([]);
                referrerSubscription.discount_id = null;
                await refreshReferrer();
                await refreshReferrer();
                expect(scheduledCredits).toEqual([{ discount_id: creditId }]);
            } else {
                const quote = (product: string) => app.inject({
                    method: 'GET', url: ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH,
                    query: { product, checkoutReturnUrl: 'https://app.happier.dev/settings/plan' },
                    headers: { 'x-test-user-id': referrer.id },
                });
                const before = await quote('plan:max:month');
                expect(before.statusCode, before.body).toBe(200);
                expect(before.json()).toMatchObject({ checkout: { amountMinor: 3_000, currency: 'usd' } });
                expect(discounts).toHaveLength(1);
                const firstCheckout = await post(referrer.id, '/v1/billing/checkout', { product: 'plan:max:month', returnUrl: 'https://app.happier.dev/settings/plan' });
                expect(firstCheckout.statusCode, firstCheckout.body).toBe(200);
                expect(newCheckouts.at(-1)).toMatchObject({ discount_id: creditId, products: [productId] });
                const issued = await quote('plan:plus:month');
                expect(issued.statusCode, issued.body).toBe(200);
                expect(issued.json()).toMatchObject({ checkout: { amountMinor: 0, currency: 'usd' } });
                const alternate = await post(referrer.id, '/v1/billing/checkout', {
                    product: 'plan:plus:month', returnUrl: 'https://app.happier.dev/settings/plan',
                });
                expect(alternate.statusCode, alternate.body).toBe(200);
                expect(newCheckouts.at(-1)).toMatchObject({ discount_id: creditId, products: [plusProductId] });
            }
            expect(discounts.at(-1)).toMatchObject({ amounts: { usd: 1_900 }, type: 'fixed', duration: 'once', max_redemptions: 1 });
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ deliveredAt: null })]);
            if (source === 'polar' && (dispute || refundReadback)) {
                if (dispute) {
                    await loseDispute(renewal);
                } else {
                    orders[orders.length - 1] = { ...renewal, status: 'refunded', refunded_amount: renewal.net_amount };
                    await refreshAsFriend();
                    await refreshAsFriend();
                }
                await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'revoked', deliveredAt: null })]);
                expect(scheduledCredits).toEqual([{ discount_id: creditId }, { discount_id: null }]);
                return;
            }
            referrerOrders.push(paidOrder(source === 'polar' ? 'subscription_cycle' : 'subscription_create', 0, {
                subscription_id: referrerSubscriptionId, discount_id: creditId,
                customer: { external_id: referrer.id }, metadata: { reference_id: referrer.id },
            }));
            await refreshReferrer();
            await expect(rewards()).resolves.toEqual([expect.objectContaining({ state: 'applied', deliveredAt: expect.any(Date) })]);
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it.each([
        { status: 'paid', refunded_amount: 0 },
        { status: 'partially_refunded', refunded_amount: 500 },
    ])("applies a reused Polar customer's referral credit from the invoice that redeemed it ($status)", async refund => {
        const [referrer, previous] = await Promise.all([
            db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain', plan: 'max', planSource: 'polar' } }),
            db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } }),
        ]);
        const creditId = randomUUID();
        const firstOrderId = randomUUID();
        await db.customerReferralReward.create({ data: {
            firstOrderId, referrerId: referrer.id, state: 'qualified', friendAmountMinor: 3_900, earnedAt: new Date(), polarDiscountId: creditId,
        } });
        const subscriptionId = randomUUID();
        const reused = { customer_id: 'reused-customer', customer: { external_id: previous.id } };
        const subscription = { id: subscriptionId, status: 'active', recurring_interval: 'month', product_id: productId, currency: 'usd',
            current_period_end: new Date(Date.now() + 20 * dayMs).toISOString(), cancel_at_period_end: false, discount_id: null,
            metadata: { reference_id: referrer.id }, product: { metadata: { happier_kind: 'max' } }, ...reused };
        const invoice = { id: randomUUID(), created_at: new Date().toISOString(), product_id: productId, subscription_id: subscriptionId,
            billing_reason: 'subscription_cycle', paid: true, net_amount: 3_000, currency: 'usd', ...refund,
            discount_id: creditId, metadata: { reference_id: referrer.id }, product: { metadata: { happier_kind: 'max' } }, ...reused };
        const fetchImpl: typeof fetch = async input => {
            const url = new URL(String(input));
            const ownRef = url.searchParams.get('metadata[reference_id]') === referrer.id;
            const items = !ownRef ? [] : url.pathname === '/v1/orders/' ? [invoice] : url.pathname === '/v1/subscriptions/' ? [subscription] : [];
            return Response.json({ items, pagination: { total_count: items.length, max_page: 1 } });
        };
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        try {
            const refreshed = await app.inject({ method: 'POST', url: '/v1/billing/refresh', payload: {}, headers: { 'x-test-user-id': referrer.id } });
            expect(refreshed.statusCode, refreshed.body).toBe(200);
            await expect(db.customerReferralReward.findUnique({ where: { firstOrderId } }))
                .resolves.toMatchObject({ state: 'applied', deliveredAt: expect.any(Date) });
        } finally {
            await app.close();
        }
    });
});
