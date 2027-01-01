import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerHomeEconomicsRoutes } from '@/app/economics/homeEconomicsRoutes';
import { readOperatorEconomicsOverview } from '@/app/economics/operatorEconomicsRead';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { billingRoutes } from './registerBillingRoutes';
import { matchRevenueCatTransferredPlanGrantsInTx, recordRevenueCatEvent, recordVerifiedPolarOrdersInTx, recordVerifiedPolarRefund, recordVerifiedPolarTeamOrders } from './revenueLedger';

const signingKey = Buffer.from('revenue-ledger-polar-fixture-key');

describe('verified revenue movements on SQLite', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-revenue-ledger-', initAuth: false, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('records each verified refund once in its own period and retains anonymized amounts after erasure', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const order = {
            id: randomUUID(), status: 'paid', paid: true, product_id: randomUUID(),
            net_amount: 1200, applied_balance_amount: 0, refunded_amount: 0, currency: 'usd',
            created_at: '2026-01-05T12:00:00.000Z', subscription_id: randomUUID(), billing_reason: 'subscription_cycle',
            metadata: { reference_id: account.id }, customer: { external_id: account.id },
        };
        const secondOrder = { ...order, id: randomUUID(), net_amount: 1400,
            platform_fee_amount: 123, platform_fee_currency: 'eur',
            created_at: '2026-02-05T12:00:00.000Z' };
        let providerOrder: typeof order & Partial<Pick<typeof secondOrder, 'platform_fee_amount' | 'platform_fee_currency'>> = order;
        const fetchImpl: typeof fetch = async input => {
            const url = new URL(String(input));
            if (url.pathname === `/v1/orders/${order.id}`) return Response.json(providerOrder);
            const items = url.pathname === '/v1/orders/' ? [providerOrder, secondOrder] : [];
            return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        };
        const app = createAuthenticatedTestApp();
        const env = {
            HAPPIER_PLANS__CONFIG: 'cloud', POLAR_ACCESS_TOKEN: 'fixture',
            POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString('base64')}`,
        };
        billingRoutes(app, { env, fetchImpl });
        await app.ready();
        const deliver = async (type: string, data: object) => {
            const body = JSON.stringify({ type, data });
            const id = randomUUID();
            const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = createHmac('sha256', signingKey).update(`${id}.${timestamp}.${body}`).digest('base64');
            return app.inject({ method: 'POST', url: '/v1/billing/polar', payload: body, headers: {
                'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp,
                'webhook-signature': `v1,${signature}`,
            } });
        };
        try {
            expect((await deliver('order.paid', { id: order.id, metadata: order.metadata })).statusCode).toBe(200);
            providerOrder = { ...order, platform_fee_amount: 135, platform_fee_currency: 'usd' };
            expect((await deliver('order.paid', { id: order.id, metadata: order.metadata })).statusCode).toBe(200);
            await expect(db.billingRevenueEntry.findUnique({ where: { id: `polar:order:${order.id}` } }))
                .resolves.toMatchObject({ feeCents: 135, feeEstimated: false, netCents: 1065 });
            await expect(db.billingRevenueEntry.findUnique({ where: { id: `polar:order:${secondOrder.id}` } }))
                .resolves.toMatchObject({ feeCents: 0, feeEstimated: true, netCents: 1400 });
            for (const [id, amount, createdAt] of [
                ['refund-jan', 300, '2026-01-15T12:00:00.000Z'],
                ['refund-feb', 200, '2026-02-02T12:00:00.000Z'],
            ] as const) {
                const refund = { id, order_id: order.id, status: 'succeeded', amount, currency: 'usd', created_at: createdAt,
                    ...(id === 'refund-jan' ? { dispute: { id: 'dispute-jan' },
                        modified_at: '2026-01-16T12:00:00.000Z' } : {}) };
                expect((await deliver('refund.created', refund)).statusCode).toBe(200);
                if (id !== 'refund-jan') expect((await deliver('refund.updated', refund)).statusCode).toBe(200);
            }
            expect((await deliver('dispute.updated', { id: 'dispute-jan', order_id: order.id, status: 'lost',
                amount: 300, currency: 'usd', modified_at: '2026-01-16T12:00:00.000Z' })).statusCode).toBe(200);
            const transitioningRefund = { id: 'refund-transition', order_id: order.id,
                amount: 100, currency: 'usd', created_at: '2026-01-29T12:00:00.000Z',
                modified_at: '2026-02-03T12:00:00.000Z' };
            expect((await deliver('refund.created', { ...transitioningRefund, status: 'pending' })).statusCode).toBe(200);
            expect((await deliver('refund.updated', { ...transitioningRefund, status: 'succeeded' })).statusCode).toBe(200);
            const entries = await db.billingRevenueEntry.findMany({ where: { accountId: account.id }, orderBy: { occurredAt: 'asc' } });
            expect(entries.map(entry => [entry.id, entry.grossCents, entry.occurredAt.toISOString(), entry.relatedEntryId])).toEqual([
                [`polar:order:${order.id}`, 1200, order.created_at, null],
                ['polar:refund:refund-jan', -300, '2026-01-15T12:00:00.000Z', `polar:order:${order.id}`],
                ['polar:dispute:dispute-jan:lost', 0, '2026-01-16T12:00:00.000Z', `polar:order:${order.id}`],
                ['polar:refund:refund-feb', -200, '2026-02-02T12:00:00.000Z', `polar:order:${order.id}`],
                ['polar:refund:refund-transition', -100, '2026-02-03T12:00:00.000Z', `polar:order:${order.id}`],
                [`polar:order:${secondOrder.id}`, 1400, secondOrder.created_at, null],
            ]);
            const januaryRefunds = await db.billingRevenueEntry.aggregate({ where: { accountId: account.id,
                kind: 'refund', occurredAt: { gte: new Date('2026-01-01'), lt: new Date('2026-02-01') } },
                _sum: { grossCents: true } });
            const februaryRefunds = await db.billingRevenueEntry.aggregate({ where: { accountId: account.id,
                kind: 'refund', occurredAt: { gte: new Date('2026-02-01'), lt: new Date('2026-03-01') } },
                _sum: { grossCents: true } });
            expect([januaryRefunds._sum.grossCents, februaryRefunds._sum.grossCents]).toEqual([-300, -300]);
            await db.account.delete({ where: { id: account.id } });
            const reversedAt = '2026-03-03T12:00:00.000Z';
            const reversal = { ...transitioningRefund, status: 'failed', modified_at: reversedAt };
            for (const event of [reversal, reversal, {
                ...reversal, id: 'refund-feb', amount: 200, status: 'canceled', created_at: '2026-02-02T12:00:00.000Z',
            }, { ...reversal, id: 'never-succeeded' }]) {
                expect((await deliver('refund.updated', event)).statusCode).toBe(200);
            }
            const retained = await db.billingRevenueEntry.findMany({ where: {
                provider: 'polar', externalId: { not: 'never-succeeded' } },
                orderBy: [{ occurredAt: 'asc' }, { grossCents: 'asc' }],
                select: { accountId: true, grossCents: true, netCents: true, occurredAt: true, relatedEntryId: true } });
            expect(retained.map(entry => entry.accountId)).toEqual(Array(8).fill(null));
            expect(retained.map(entry => entry.grossCents)).toEqual([1200, -300, 0, -200, -100, 1400, 100, 200]);
            expect(retained.filter(entry => entry.occurredAt.toISOString() === reversedAt)
                .map(entry => [entry.netCents, entry.relatedEntryId])).toEqual([
                [100, 'polar:refund:refund-transition'],
                [200, 'polar:refund:refund-feb'],
            ]);

            // A refund meant to prevent a dispute failed: the money leaves once, with the lost dispute, in every order of arrival.
            for (const [index, { sequence, cents }] of [
                { sequence: ['refund', 'failed', 'lost'], cents: -300 }, { sequence: ['refund', 'lost', 'failed'], cents: -300 },
                { sequence: ['lost', 'refund', 'failed'], cents: -300 }, { sequence: ['failed', 'refund', 'lost'], cents: -300 },
                { sequence: ['refund', 'lost', 'second', 'failed'], cents: -300 },
                { sequence: ['refund', 'lost', 'won', 'failed'], cents: 0 }, { sequence: ['lost', 'won', 'refund', 'failed'], cents: 0 },
            ].entries()) {
                const disputeId = `dispute-prevented-${index}`;
                const prevention = { id: `prevention-${index}`, order_id: order.id, amount: 300, currency: 'usd', status: 'succeeded',
                    created_at: '2026-03-10T12:00:00.000Z', dispute: { id: disputeId } };
                const events: Record<string, [string, object]> = {
                    refund: ['refund.created', prevention],
                    second: ['refund.created', { ...prevention, id: `prevention-second-${index}` }],
                    failed: ['refund.updated', { ...prevention, status: 'failed', modified_at: '2026-03-11T12:00:00.000Z' }],
                    lost: ['dispute.updated', { id: disputeId, order_id: order.id, status: 'lost', amount: 300, currency: 'usd',
                        modified_at: '2026-03-12T12:00:00.000Z' }],
                    won: ['dispute.updated', { id: disputeId, order_id: order.id, status: 'won', amount: 300, currency: 'usd',
                        modified_at: '2026-03-13T12:00:00.000Z' }],
                };
                for (const step of [...sequence, ...sequence]) expect((await deliver(...events[step]!)).statusCode).toBe(200);
                const { _sum } = await db.billingRevenueEntry.aggregate({ _sum: { grossCents: true, netCents: true },
                    where: { externalId: { in: [prevention.id, `prevention-second-${index}`, disputeId] } } });
                expect.soft(_sum, sequence.join(', ')).toEqual({ grossCents: cents, netCents: cents });
            }

            const lateDebit = { ...reversal, id: 'late-debit', amount: 150, status: 'succeeded',
                created_at: '2026-02-20T12:00:00.000Z' };
            const earlyReversalAt = '2026-04-04T12:00:00.000Z';
            const earlyReversal = { ...lateDebit, status: 'canceled', modified_at: earlyReversalAt };
            expect((await deliver('refund.updated', earlyReversal)).statusCode).toBe(200);
            expect(await readOperatorEconomicsOverview('2026-04-01', '2026-05-01')).toMatchObject({
                revenue: [], periodStatus: { open: false, pendingRevenue: true },
            });
            for (const [type, event] of [['refund.created', lateDebit],
                ['refund.created', lateDebit], ['refund.updated', earlyReversal]] as const) {
                expect((await deliver(type, event)).statusCode).toBe(200);
                if (event === lateDebit) {
                    // Settling the late debit must not depend on a second delivery of the reversal.
                    const amounts = await db.billingRevenueEntry.findMany({ where: { externalId: lateDebit.id },
                        orderBy: { occurredAt: 'asc' }, select: { netCents: true, occurredAt: true } });
                    expect(amounts.map(entry => [entry.netCents, entry.occurredAt.toISOString()])).toEqual([
                        [-150, lateDebit.created_at], [150, earlyReversalAt],
                    ]);
                }
            }
            const settled = await readOperatorEconomicsOverview('2026-04-01', '2026-05-01');
            expect(settled.revenue).toEqual([{ currency: 'usd', grossCents: 150, feeCents: 0, netCents: 150, feeEstimated: true }]);
            expect(settled).not.toHaveProperty('periodStatus');

            const lostAt = '2026-03-30T12:00:00.000Z';
            const wonAt = '2026-04-02T12:00:00.000Z';
            const monthlyNet = async () => Promise.all([
                readOperatorEconomicsOverview('2026-03-01', '2026-04-01'),
                readOperatorEconomicsOverview('2026-04-01', '2026-04-03'),
            ]).then(months => months.map(month => month.revenue.find(row => row.currency === 'usd')?.netCents ?? 0));
            for (const [sequence, net] of [
                [['won'], [0, 0]],
                [['lost'], [-300, 0]],
                [['lost', 'won'], [-300, 300]],
                [['won', 'lost'], [-300, 300]],
                [['stale-win', 'lost'], [-300, 0]],
                [['lost', 'stale-win'], [-300, 0]],
            ] as const) {
                const previous = await monthlyNet();
                const dispute = { id: randomUUID(), order_id: order.id, amount: 300, currency: 'usd' };
                for (let delivery = 0; delivery < 2; delivery++) {
                    for (const status of sequence) {
                        const result = await deliver('dispute.updated', {
                            ...dispute, status: status === 'stale-win' ? 'won' : status,
                            modified_at: status === 'stale-win' ? '2026-03-29T12:00:00.000Z' : status === 'lost' ? lostAt : wonAt,
                        });
                        expect(result.statusCode, result.body).toBe(200);
                    }
                    expect.soft(await monthlyNet(), `${sequence.join(', ')} delivery ${delivery + 1}`)
                        .toEqual(previous.map((amount, index) => amount + net[index]!));
                }
            }

            const now = new Date();
            const currentMonth = now.toISOString().slice(0, 7);
            const nextDay = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
            expect(await readOperatorEconomicsOverview(`${currentMonth}-01`, nextDay)).toMatchObject({
                periodStatus: { open: true, pendingRevenue: false },
            });
        } finally { await app.close(); }
    });

    it('attributes a reused-customer order to the payer its customer proof names', async () => {
        const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
        const [payer, buyer, other] = await Promise.all([1, 2, 3].map(() => db.account.create({ data: { publicKey: randomUUID() } })));
        const teamId = randomUUID();
        const order = (id: string, metadata: Record<string, string>, kind?: string, customerId = 'reused-polar-customer') => ({
            id, status: 'paid', paid: true, product_id: randomUUID(), net_amount: 2400, currency: 'usd',
            created_at: '2026-03-05T12:00:00.000Z', subscription_id: randomUUID(), billing_reason: 'subscription_cycle',
            metadata, customer_id: customerId, customer: { external_id: `team:${randomUUID()}` },
            ...(kind ? { product: { metadata: { happier_kind: kind } } } : {}),
        });
        // A ref's proof: the customers its signed checkout or its own subscriptions name.
        const proof = (externalCustomerId: string) => ({ externalCustomerId, customerIds: new Set(['reused-polar-customer']) });
        const teamOrder = order(randomUUID(), { team_id: teamId, billing_account_id: payer.id }, 'team');
        const unprovenTeamOrder = order(randomUUID(), { team_id: teamId, billing_account_id: payer.id }, 'team', 'another-customer');
        const accountOrder = order(randomUUID(), { reference_id: buyer.id });
        const entry = (id: string) => db.billingRevenueEntry.findUnique({ where: { id: `polar:order:${id}` }, select: { accountId: true } });

        // Without a proof only the stale external ID is known, so the order is recorded without a payer.
        await recordVerifiedPolarTeamOrders(teamId, [teamOrder, unprovenTeamOrder], env);
        await expect(entry(teamOrder.id)).resolves.toEqual({ accountId: null });
        const refund = {
            id: randomUUID(), order_id: teamOrder.id, status: 'succeeded' as const,
            amount: 300, currency: 'usd', created_at: '2026-03-06T12:00:00.000Z',
        };
        const reversal = { ...refund, status: 'failed' as const, modified_at: '2026-03-07T12:00:00.000Z' };
        const correctionEntries = () => db.billingRevenueEntry.findMany({
            where: { externalId: refund.id }, orderBy: { grossCents: 'asc' },
            select: { accountId: true, grossCents: true },
        });
        await recordVerifiedPolarRefund(teamOrder, refund, 'refund.created', env);
        await recordVerifiedPolarRefund(teamOrder, reversal, 'refund.updated', env);
        const anonymous = [{ accountId: null, grossCents: -300 }, { accountId: null, grossCents: 300 }];
        expect(await correctionEntries()).toEqual(anonymous);

        await recordVerifiedPolarTeamOrders(teamId, [teamOrder, unprovenTeamOrder], env, undefined, proof(`team:${teamId}`));
        await expect(entry(teamOrder.id)).resolves.toEqual({ accountId: payer.id });
        const attributed = anonymous.map(row => ({ ...row, accountId: payer.id }));
        expect(await correctionEntries()).toEqual(attributed);
        await recordVerifiedPolarRefund(teamOrder, refund, 'refund.created', env);
        expect(await correctionEntries()).toEqual(attributed);
        await db.account.delete({ where: { id: payer.id } });
        await recordVerifiedPolarTeamOrders(teamId, [teamOrder, unprovenTeamOrder], env, undefined, proof(`team:${teamId}`));
        await expect(entry(teamOrder.id)).resolves.toEqual({ accountId: null });
        expect(await correctionEntries()).toEqual(anonymous);
        await expect(entry(unprovenTeamOrder.id)).resolves.toEqual({ accountId: null });

        await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [accountOrder], buyer.id, env));
        await expect(entry(accountOrder.id)).resolves.toBeNull();
        await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [accountOrder], other.id, env, proof(other.id)));
        await expect(entry(accountOrder.id)).resolves.toBeNull();
        await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [accountOrder], buyer.id, env, proof(buyer.id)));
        await expect(entry(accountOrder.id)).resolves.toEqual({ accountId: buyer.id });
    });

    it('records a verified RevenueCat purchase when the Home only has base limits', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const eventId = randomUUID();
        const purchasedAt = new Date('2026-03-01T12:00:00.000Z');

        await recordRevenueCatEvent({
            id: eventId, type: 'INITIAL_PURCHASE', app_user_id: account.id,
            transaction_id: eventId, original_transaction_id: eventId,
            environment: 'PRODUCTION', store: 'APP_STORE', is_family_share: false,
            product_id: 'uncatalogued-product', currency: 'USD', price_in_purchased_currency: 2.99,
            purchased_at_ms: purchasedAt.getTime(),
        }, { HAPPIER_SESSION_PINS__MAX: '20' });

        await expect(db.billingRevenueEntry.findUnique({ where: { id: `revenuecat:event:${eventId}` } }))
            .resolves.toMatchObject({ accountId: account.id, grossCents: 299, nativeReferralChain: null });
    });

    it('uses the exact Store chain to find an endpoint grant refund and its first paid renewal', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const dates = [new Date('2025-06-11'), new Date('2025-07-11'), new Date('2025-08-11')] as const;
        const [first, renewal, latest] = dates;
        const transactions = [randomUUID(), randomUUID(), randomUUID()] as const;
        const product = 'dev.happier.app.plus.monthly';
        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify({
            v: 1, graceDays: 90, supporter: null, teams: null,
            plans: [{
                id: 'plus', name: 'Plus',
                limits: { sessionRetentionDays: 365, subagentRetentionDays: 30,
                    toolOutputRetentionDays: null, pinnedSessions: 4, artifactStorageBytes: null },
                prices: [{ interval: 'month', amountMinor: 400, currency: 'usd', storeProductId: product }],
            }],
        }) };
        const purchase = async (date: Date, transaction: string, original: string, type = 'RENEWAL') => {
            await recordRevenueCatEvent({
                id: randomUUID(), type, app_user_id: account.id, transaction_id: transaction, original_transaction_id: original,
                environment: 'PRODUCTION', store: 'APP_STORE', is_family_share: false, product_id: product,
                currency: 'USD', price_in_purchased_currency: type === 'CANCELLATION' ? -4 : 4,
                ...(type === 'CANCELLATION' ? { cancel_reason: 'CUSTOMER_SUPPORT' } : {}),
                purchased_at_ms: date.getTime(), event_timestamp_ms: latest.getTime(),
            }, env);
        };
        await purchase(first, transactions[0], transactions[0], 'INITIAL_PURCHASE');
        await purchase(renewal, transactions[1], transactions[0]);
        await purchase(latest, transactions[2], transactions[0]);
        const unrelated = randomUUID();
        await purchase(first, unrelated, unrelated, 'INITIAL_PURCHASE');
        await purchase(first, transactions[0], transactions[0], 'CANCELLATION');

        const range = { store: 'APP_STORE', productId: product, latestTransactionId: transactions[2],
            firstPurchaseAt: first, latestPurchaseAt: latest } as const;
        await expect(inTx(tx => matchRevenueCatTransferredPlanGrantsInTx(tx, range, first, latest)))
            .resolves.toEqual({ kind: 'matched', history: { earliestPaidAt: renewal, grantRefunded: true } });
        await expect(inTx(tx => matchRevenueCatTransferredPlanGrantsInTx(tx, { ...range, latestTransactionId: randomUUID() }, first, latest)))
            .resolves.toEqual({ kind: 'matched' });
    });

    it('keeps charged RevenueCat renewals sharing a transaction distinct and links a refund by purchase time', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const env = { HAPPIER_PLANS__CONFIG: 'cloud', REVENUECAT_SECRET_KEY: 'fixture',
            REVENUECAT_WEBHOOK_AUTH: 'Bearer revenue-ledger-fixture' };
        const fetchImpl: typeof fetch = async () => Response.json({ subscriber: {
            entitlements: {}, subscriptions: {}, non_subscriptions: {},
        } });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        registerHomeEconomicsRoutes(app, env);
        await app.ready();
        const send = async (event: object) => app.inject({ method: 'POST', url: '/v1/billing/revenuecat',
            headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH }, payload: { event } });
        const readEconomics = async (operation: 'overview' | 'period', fromDay: string, toDay: string) => {
            const response = await app.inject({
                method: 'POST', url: `/v1/home/economics/${operation}`,
                headers: { 'x-test-user-id': account.id },
                payload: { fromDay, toDay, ...(operation === 'period' ? { accountId: account.id } : {}) },
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const firstAt = Date.parse('2026-01-05T12:00:00.000Z');
        const secondAt = Date.parse('2026-02-05T12:00:00.000Z');
        const base = { app_user_id: account.id, transaction_id: 'same-transaction',
            original_transaction_id: 'original-series', currency: 'USD', environment: 'PRODUCTION' };
        const secondRefund = { ...base, id: 'refund-two', type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT',
            price_in_purchased_currency: -3.99, purchased_at_ms: secondAt,
            event_timestamp_ms: Date.parse('2026-02-10T12:00:00.000Z') };
        const refundKey = { id: 'revenuecat:event:refund-two' };
        const readRefund = () => db.billingRevenueEntry.findUniqueOrThrow({ where: refundKey });
        try {
            expect((await send(secondRefund)).statusCode).toBe(200);
            expect((await send({ ...base, id: 'renewal-one', type: 'RENEWAL',
                price_in_purchased_currency: 2.99, commission_percentage: 0.3, tax_percentage: 0.05,
                purchased_at_ms: firstAt, event_timestamp_ms: firstAt })).statusCode).toBe(200);
            await expect(readRefund()).resolves.toMatchObject({ relatedEntryId: null });
            const pending = { open: false, pendingRevenue: true };
            for (const operation of ['overview', 'period'] as const) {
                expect(await readEconomics(operation, '2026-02-10', '2026-02-11')).toMatchObject({
                    revenue: [{ currency: 'usd', grossCents: -399, netCents: -399 }],
                    periodStatus: pending,
                });
            }
            expect(await readEconomics('overview', '2026-02-11', '2026-02-12')).not.toHaveProperty('periodStatus');
            expect((await send({ ...base, id: 'renewal-two', type: 'RENEWAL',
                price_in_purchased_currency: 3.99, purchased_at_ms: secondAt, event_timestamp_ms: secondAt })).statusCode).toBe(200);
            await expect(readRefund()).resolves.toMatchObject({ relatedEntryId: 'revenuecat:event:renewal-two' });
            for (const operation of ['overview', 'period'] as const) {
                const settled = await readEconomics(operation, '2026-02-10', '2026-02-11');
                expect(settled.revenue).toMatchObject([{ currency: 'usd', grossCents: -399, netCents: -399 }]);
                expect(settled).not.toHaveProperty('periodStatus');
            }
            // Before the migration, an early refund had no linked charge or stored purchase timestamp.
            await db.billingRevenueEntry.update({ where: refundKey, data: { relatedEntryId: null, providerPurchasedAt: null } });
            expect((await send(secondRefund)).statusCode).toBe(200);
            expect((await send({ ...base, id: 'refund-unlinked', transaction_id: 'missing-purchase',
                type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT',
                price_in_purchased_currency: -1.99, purchased_at_ms: firstAt,
                event_timestamp_ms: Date.parse('2026-02-11T12:00:00.000Z') })).statusCode).toBe(200);
            const entries = await db.billingRevenueEntry.findMany({ where: { accountId: account.id }, orderBy: { id: 'asc' } });
            expect(entries.find(entry => entry.externalId === 'renewal-one'))
                .toMatchObject({ feeCents: 105, feeEstimated: true, netCents: 194 });
            expect(entries.find(entry => entry.externalId === 'renewal-two'))
                .toMatchObject({ feeCents: 0, feeEstimated: true, netCents: 399 });
            expect(entries.map(entry => [entry.id, entry.grossCents, entry.relatedEntryId])).toEqual([
                ['revenuecat:event:refund-two', -399, 'revenuecat:event:renewal-two'],
                ['revenuecat:event:refund-unlinked', -199, null],
                ['revenuecat:event:renewal-one', 299, null],
                ['revenuecat:event:renewal-two', 399, null],
            ]);

            const reversalPurchaseAt = Date.parse('2026-06-05T12:00:00.000Z');
            const reversal = { ...base, id: randomUUID(), transaction_id: randomUUID(), type: 'REFUND_REVERSED',
                price_in_purchased_currency: 3.99, purchased_at_ms: reversalPurchaseAt,
                event_timestamp_ms: Date.parse('2026-06-10T12:00:00.000Z') };
            expect((await send(reversal)).statusCode).toBe(200);
            expect(await readEconomics('period', '2026-06-10', '2026-06-11')).toMatchObject({
                revenue: [{ currency: 'usd', grossCents: 399, netCents: 399 }], periodStatus: pending,
            });
            expect((await send({ ...reversal, id: randomUUID(), type: 'RENEWAL',
                event_timestamp_ms: reversalPurchaseAt })).statusCode).toBe(200);
            expect((await send(reversal)).statusCode).toBe(200);
            const settledReversal = await readEconomics('period', '2026-06-10', '2026-06-11');
            expect(settledReversal.revenue).toMatchObject([{ currency: 'usd', grossCents: 399, netCents: 399 }]);
            expect(settledReversal).not.toHaveProperty('periodStatus');

            for (const refundArrivesFirst of [true, false]) {
                const transaction_id = randomUUID();
                const renewal = (id: string, purchased_at_ms: number) => ({
                    ...base, id, transaction_id, type: 'RENEWAL', price_in_purchased_currency: 3.99,
                    purchased_at_ms, event_timestamp_ms: purchased_at_ms,
                });
                const first = renewal(randomUUID(), firstAt);
                const second = renewal(randomUUID(), secondAt);
                const refund = { ...secondRefund, id: randomUUID(), transaction_id, purchased_at_ms: undefined };
                expect((await send(first)).statusCode).toBe(200);
                if (refundArrivesFirst) expect((await send(refund)).statusCode).toBe(200);
                expect((await send(second)).statusCode).toBe(200);
                if (!refundArrivesFirst) expect((await send(refund)).statusCode).toBe(200);
                const readCorrection = () => db.billingRevenueEntry.findUniqueOrThrow({
                    where: { id: `revenuecat:event:${refund.id}` },
                });
                await expect(readCorrection()).resolves.toMatchObject({ relatedEntryId: null, grossCents: -399 });
                for (let replay = 0; replay < 2; replay++) {
                    expect((await send({ ...refund, purchased_at_ms: secondAt })).statusCode).toBe(200);
                    await expect(readCorrection()).resolves.toMatchObject({
                        relatedEntryId: `revenuecat:event:${second.id}`, grossCents: -399,
                    });
                }
            }
        } finally { await app.close(); }
    });
});
