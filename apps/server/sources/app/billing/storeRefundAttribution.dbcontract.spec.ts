import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerHomeEconomicsRoutes } from '@/app/economics/homeEconomicsRoutes';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { billingRoutes } from './registerBillingRoutes';

describe('Store refund attribution', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'happier-store-refund-', initAuth: false, initEncrypt: true,
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['charge first', 'refund first'])('books a Store refund to the original payer with %s', async arrival => {
        const delayedCharge = arrival === 'refund first';
        const payer = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const holder = await db.account.create({ data: { publicKey: randomUUID() } });
        const purchasedAt = new Date('2026-03-05T12:00:00Z');
        const expiresAt = '2026-04-05T12:00:00Z';
        const product = 'dev.happier.app.plus.monthly';
        const subscriber = {
            entitlements: { plus: { product_identifier: product, expires_date: expiresAt, purchase_date: purchasedAt.toISOString() } },
            subscriptions: { [product]: {
                purchase_date: purchasedAt.toISOString(), original_purchase_date: purchasedAt.toISOString(),
                expires_date: expiresAt, store: 'app_store', is_sandbox: false,
            } },
            non_subscriptions: {},
        };
        let productHolder = payer.id;
        const fetchImpl: typeof fetch = async input => {
            const url = new URL(String(input));
            const id = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
            return url.hostname === 'api.revenuecat.com' && id === productHolder
                ? Response.json({ subscriber }) : new Response(null, { status: 404 });
        };
        const env = {
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90, teams: null, supporter: null,
                plans: [{
                    id: 'plus', name: 'Happier Plus',
                    limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null, pinnedSessions: 4, artifactStorageBytes: null },
                    prices: [{ interval: 'month', amountMinor: 400, currency: 'usd', storeProductId: product }],
                }],
            }),
            REVENUECAT_SECRET_KEY: 'test-secret',
            REVENUECAT_WEBHOOK_AUTH: 'Bearer store-refund-fixture',
        };
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        registerHomeEconomicsRoutes(app, env);
        const send = async (event: object) => {
            const response = await app.inject({
                method: 'POST', url: '/v1/billing/revenuecat',
                headers: { authorization: env.REVENUECAT_WEBHOOK_AUTH }, payload: { event },
            });
            expect(response.statusCode, response.body).toBe(200);
        };
        const purchase = (app_user_id: string, type: 'INITIAL_PURCHASE' | 'NON_RENEWING_PURCHASE', price: number) => ({
            app_user_id, type, id: randomUUID(), transaction_id: randomUUID(), product_id: product,
            environment: 'PRODUCTION', store: 'APP_STORE', currency: 'USD', price_in_purchased_currency: price,
            purchased_at_ms: purchasedAt.getTime(), event_timestamp_ms: purchasedAt.getTime(),
        });
        const readMovement = (id: string) => db.billingRevenueEntry.findUniqueOrThrow({
            where: { id: `revenuecat:event:${id}` },
        });
        const balance = async (accountId: string) => {
            const response = await app.inject({
                method: 'POST', url: '/v1/home/economics/period',
                headers: { 'x-test-user-id': payer.id },
                payload: { fromDay: '2026-03-01', toDay: '2026-04-01', accountId },
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json<{ revenue: { currency: string; grossCents: number }[] }>()
                .revenue.find(row => row.currency === 'usd')?.grossCents ?? 0;
        };
        const refund = (charge: ReturnType<typeof purchase>) => ({
            ...charge, id: randomUUID(), type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT',
            app_user_id: holder.id, price_in_purchased_currency: -charge.price_in_purchased_currency,
            event_timestamp_ms: Date.now(),
        });
        const moved = purchase(payer.id, 'INITIAL_PURCHASE', 4);
        const payerOther = purchase(payer.id, 'NON_RENEWING_PURCHASE', 7);
        const holderOther = purchase(holder.id, 'NON_RENEWING_PURCHASE', 11);

        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(purchasedAt);
            await send(delayedCharge ? { ...moved, price_in_purchased_currency: undefined } : moved);
            await send(payerOther);
            await send(holderOther);
            const payerOtherBefore = await readMovement(payerOther.id);
            const holderOtherBefore = await readMovement(holderOther.id);
            const original = await db.supporterRecord.findUniqueOrThrow({ where: { accountId: payer.id } });
            expect(original.number).toBeGreaterThan(0);
            expect(await balance(payer.id)).toBe(delayedCharge ? 700 : 1100);
            expect(await balance(holder.id)).toBe(1100);

            vi.setSystemTime(new Date('2026-03-15T12:00:00Z'));
            productHolder = holder.id;
            await send({
                type: 'TRANSFER', environment: 'PRODUCTION',
                transferred_from: [payer.id], transferred_to: [holder.id],
            });
            expect(await db.supporterRecord.findUnique({ where: { accountId: holder.id } }))
                .toMatchObject({ id: original.id, number: original.number });
            expect(await db.supporterRecord.findUnique({ where: { accountId: payer.id } })).toBeNull();

            const movedRefund = refund(moved);
            await send(movedRefund);
            if (delayedCharge) {
                expect(await readMovement(movedRefund.id)).toMatchObject({ relatedEntryId: null });
                await send(moved);
            }
            const movedBefore = await readMovement(moved.id);
            expect(movedBefore.accountId).toBe(payer.id);
            expect(await readMovement(movedRefund.id)).toMatchObject({
                accountId: payer.id, relatedEntryId: movedBefore.id, grossCents: -400,
            });
            expect(await balance(payer.id)).toBe(700);
            expect(await balance(holder.id)).toBe(1100);
            const bookedRefund = await readMovement(movedRefund.id);
            await send(movedRefund);
            expect(await readMovement(movedRefund.id)).toEqual(bookedRefund);

            const holderRefund = refund(holderOther);
            await send(holderRefund);
            expect(await readMovement(holderRefund.id)).toMatchObject({
                accountId: holder.id, relatedEntryId: holderOtherBefore.id, grossCents: -1100,
            });
            expect(await balance(payer.id)).toBe(700);
            expect(await balance(holder.id)).toBe(0);
            expect(await readMovement(moved.id)).toEqual(movedBefore);
            expect(await readMovement(payerOther.id)).toEqual(payerOtherBefore);
            expect(await readMovement(holderOther.id)).toEqual(holderOtherBefore);
        } finally {
            vi.useRealTimers();
            await app.close();
        }
    });
});
