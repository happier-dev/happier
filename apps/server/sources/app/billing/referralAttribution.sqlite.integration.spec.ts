import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { billingRoutes } from './registerBillingRoutes';

const productId = '11111111-1111-4111-8111-111111111101';
const env = {
    POLAR_ACCESS_TOKEN: 'polar_oat_referral_test',
    POLAR_WEBHOOK_SECRET: 'whsec_referral_test',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 0, teams: null,
        supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd',
            presets: { monthly: [500], once: [500] }, polarProductIds: { once: productId } },
        plans: [{ id: 'pro', name: 'Pro', limits: { sessionRetentionDays: 90, subagentRetentionDays: 30,
            toolOutputRetentionDays: 30, pinnedSessions: 100, artifactStorageBytes: 1_000_000_000 },
        prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd', polarProductId: productId }] }],
    }),
};

describe('first-touch web subscription referral attribution', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-referral-' });
    }, 120_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => harness?.close());

    it('claims once per Account, keeps the first code, and sends it only on a web plan subscription', async () => {
        const checkouts: Array<Record<string, unknown>> = [];
        const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/subscriptions/' || path === '/v1/orders/') {
                return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            if (path !== '/v1/checkouts/') return new Response('{}', { status: 404 });
            checkouts.push(JSON.parse(String(init?.body)));
            return Response.json({ url: 'https://buy.polar.sh/referral-session' });
        });
        const app = createAuthenticatedTestApp();
        billingRoutes(app, { env, fetchImpl });
        const account = await db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { id: randomUUID(), encryptionMode: 'plain' } });
        const headers = { 'x-test-user-id': account.id };
        try {
            const claim = (accountId: string, referralCode: string) => app.inject({
                method: 'POST', url: '/v1/account/referral-attribution',
                headers: { 'x-test-user-id': accountId }, payload: { referralCode },
            });
            expect((await claim(account.id, 'first-cookie-id')).statusCode).toBe(200);
            expect((await claim(account.id, 'later-cookie-id')).statusCode).toBe(200);
            expect((await claim(other.id, 'other-cookie-id')).statusCode).toBe(200);
            expect((await db.accountReferralAttribution.findUnique({ where: { accountId: account.id } }))?.referralCode)
                .toBe('first-cookie-id');

            const checkout = (product: string, returnUrl = 'https://app.happier.dev/settings/plan') => app.inject({
                method: 'POST', url: '/v1/billing/checkout', headers: { ...headers, cookie: 'affonso_referral=third-cookie-id' },
                payload: { product, returnUrl },
            });
            expect((await checkout('plan:pro:month')).statusCode).toBe(200);
            expect(checkouts[0]?.metadata).toEqual({ reference_id: account.id, affonso_referral: 'first-cookie-id' });
            expect((await checkout('plan:pro:month', 'happier://settings/plan')).statusCode).toBe(200);
            expect(checkouts[1]?.metadata).toEqual({ reference_id: account.id });
            expect((await app.inject({ method: 'POST', url: '/v1/billing/checkout',
                headers: { ...headers, cookie: 'affonso_referral=third-cookie-id' },
                payload: { product: 'supporter:once', amountCents: 500,
                    returnUrl: 'https://app.happier.dev/settings/plan' },
            })).statusCode).toBe(200);
            expect(checkouts[2]?.metadata).toEqual({ reference_id: account.id });
        } finally {
            await app.close();
        }
    });
});
