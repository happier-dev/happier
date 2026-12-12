import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { billingRoutes } from './registerBillingRoutes';

const productId = '11111111-1111-4111-8111-111111111101';
const yearlyProductId = '11111111-1111-4111-8111-111111111102';
const plusProductId = '11111111-1111-4111-8111-111111111103';
const env = {
    POLAR_ACCESS_TOKEN: 'polar_oat_referral_test',
    POLAR_WEBHOOK_SECRET: 'whsec_referral_test',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 0, teams: null,
        supporter: { suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd',
            presets: { monthly: [500], once: [500] }, polarProductIds: { once: productId } },
        plans: [{ id: 'pro', name: 'Pro', limits: { sessionRetentionDays: 90, subagentRetentionDays: 30,
            toolOutputRetentionDays: 30, pinnedSessions: 100, artifactStorageBytes: 1_000_000_000 },
        prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd', polarProductId: productId }] },
        { id: 'plus', name: 'Plus', limits: { sessionRetentionDays: 90, subagentRetentionDays: 30,
            toolOutputRetentionDays: 30, pinnedSessions: 100, artifactStorageBytes: 1_000_000_000 },
        prices: [{ interval: 'month', amountMinor: 699, currency: 'usd', polarProductId: plusProductId },
            { interval: 'year', amountMinor: 6900, currency: 'usd', polarProductId: yearlyProductId }] }],
    }),
};

describe('first-touch web subscription referral attribution', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-referral-' });
    }, 120_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => harness?.close());

    it('keeps one verified code and sends it only on a web plan subscription within 90 days', async () => {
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
        try {
            const address = await app.listen({ host: '127.0.0.1', port: 0 });
            const post = (accountId: string, path: string, payload: unknown, cookie?: string) => fetch(`${address}${path}`, {
                method: 'POST',
                headers: { 'x-test-user-id': accountId, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
                body: JSON.stringify(payload),
            });
            expect((await post(other.id, '/v1/account/referral-attribution', { referralCode: randomUUID() })).status).toBe(404);
            await expect(db.accountReferralAttribution.findUnique({ where: { accountId: other.id } })).resolves.toBeNull();

            expect((await post(other.id, '/v1/billing/checkout', {
                product: 'plan:pro:month', returnUrl: 'https://app.happier.dev/settings/plan',
            }, 'affonso_referral=unverified-click')).status).toBe(200);
            expect(checkouts.shift()?.metadata).toEqual({ reference_id: other.id });
            await expect(db.accountReferralAttribution.findUnique({ where: { accountId: other.id } })).resolves.toBeNull();

            const checkout = (product: string, returnUrl = 'https://app.happier.dev/settings/plan', cookie?: string) =>
                post(account.id, '/v1/billing/checkout', { product, returnUrl }, cookie);
            await db.accountReferralAttribution.create({
                data: { accountId: account.id, source: 'affiliate', referralCode: 'verified-first-touch-id' },
            });

            expect((await checkout('plan:pro:month', undefined, 'affonso_referral=later-cookie-id')).status).toBe(200);
            expect(checkouts[0]?.metadata).toEqual({ reference_id: account.id, affonso_referral: 'verified-first-touch-id' });
            expect((await checkout('plan:pro:month', 'happier://settings/plan')).status).toBe(200);
            expect(checkouts[1]?.metadata).toEqual({ reference_id: account.id });
            expect((await post(account.id, '/v1/billing/checkout', { product: 'supporter:once', amountCents: 500,
                returnUrl: 'https://app.happier.dev/settings/plan' })).status).toBe(200);
            expect(checkouts[2]?.metadata).toEqual({ reference_id: account.id });

            const dayMs = 24 * 60 * 60 * 1000;
            const setClaimAge = (days: number) => db.accountReferralAttribution.update({
                where: { accountId: account.id },
                data: { createdAt: new Date(Date.now() - days * dayMs) },
            });
            await setClaimAge(89);
            expect((await checkout('plan:pro:month')).status).toBe(200);
            expect(checkouts[3]?.metadata).toEqual({ reference_id: account.id, affonso_referral: 'verified-first-touch-id' });
            await setClaimAge(91);
            expect((await checkout('plan:pro:month')).status).toBe(200);
            expect(checkouts[4]?.metadata).toEqual({ reference_id: account.id });

            await setClaimAge(1);
            expect((await checkout('plan:plus:month')).status).toBe(200);
            expect((await checkout('plan:plus:year')).status).toBe(200);
            const verifiedAttribution = { reference_id: account.id, affonso_referral: 'verified-first-touch-id' };
            expect(checkouts.slice(5)).toEqual([plusProductId, yearlyProductId].map(id => ({
                products: [id], external_customer_id: account.id, success_url: 'https://app.happier.dev/settings/plan',
                metadata: verifiedAttribution, allow_discount_codes: false,
            })));
        } finally {
            await app.close();
        }
    });
});
