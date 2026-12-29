import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { createSmtpAuthEmailDelivery, type AuthEmailSmtpEnvelope } from '@/app/auth/email/authEmailAdapters';
import { DEFAULT_PLAN_RETURN_URL } from '@/app/plans/planReturnUrl';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { startBillingReconciliationWorker } from './billingReconciliationWorker';
import { createPolarClient } from './polarClient';
import { reconcileBillingForRef } from './reconcileBilling';
import { deliverYearlyPlusRenewalNotice } from './yearlyPlusRenewal';

const dayMs = 86_400_000;
const yearlyProduct = '11111111-1111-4111-8111-111111111101';
const monthlyProduct = '11111111-1111-4111-8111-111111111102';
const env = { POLAR_ACCESS_TOKEN: 'sandbox-fixture', POLAR_SERVER: 'sandbox', HAPPIER_PLANS__CONFIG: JSON.stringify({
    v: 1, graceDays: 0, supporter: null, teams: null,
    plans: [{ id: 'plus', name: 'Plus', limits: { sessionRetentionDays: null, subagentRetentionDays: null,
        toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null }, prices: [
        { interval: 'month', amountMinor: 699, currency: 'usd', polarProductId: monthlyProduct },
    ] }],
}) };

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-yearly-renewal-' }); }, 120_000);
afterAll(async () => { await harness?.close(); });

it('sends and retries annual notices on the existing daily billing sweep and skips non-yearly renewals', async () => {
    const accounts = await Promise.all(['yearly', 'cancelled', 'switching', 'kept', 'monthly', 'too-late'].map(async kind => ({
        kind, account: await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
    })));
    const subscriptions = new Map(accounts.map(({ kind, account }) => [account.id, {
        id: `subscription-${kind}`, status: 'active', product_id: kind === 'monthly' ? monthlyProduct : yearlyProduct,
        recurring_interval: kind === 'monthly' ? 'month' : 'year', recurring_interval_count: 1,
        current_period_end: kind === 'too-late' ? '2027-01-13T00:00:00.000Z' : '2027-01-31T00:00:00.000Z',
        cancel_at_period_end: false,
        product: { metadata: { happier_kind: 'plus', happier_interval: kind === 'monthly' ? 'month' : 'year' } },
        customer: { external_id: account.id, email: `${kind}@example.test` },
        amount: 6900, currency: 'usd', pending_update: kind === 'switching' || kind === 'kept' ? { product_id: monthlyProduct } : null,
    }]));
    const subscriptionReads: string[] = [];
    let secondYearlyEndsAt = '2027-01-31T00:00:00.000Z';
    let secondYearlyPendingUpdate: { product_id: string } | null = null;
    const subscriptionsFor = (accountId: string) => {
        const subscription = subscriptions.get(accountId);
        if (!subscription) return [];
        const all = subscription.id === 'subscription-yearly' ? [subscription, {
            ...subscription, id: 'subscription-yearly-second', amount: 7900,
            current_period_end: secondYearlyEndsAt,
            customer: { ...subscription.customer, email: 'second-yearly@example.test' },
            pending_update: secondYearlyPendingUpdate,
        }] : [subscription];
        return all.map(item => ({ ...item, metadata: { reference_id: accountId } }));
    };
    const fetchImpl: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/v1/subscriptions/subscription-kept' && init?.method === 'PATCH') {
            expect(JSON.parse(String(init.body))).toEqual({ pending_update: null });
            const kept = [...subscriptions.values()].find(item => item.id === 'subscription-kept')!;
            kept.pending_update = null;
            throw new Error('The Keep response was lost after Polar applied it');
        }
        const accountId = url.searchParams.get('metadata[reference_id]');
        const productIds = url.searchParams.getAll('product_id');
        if (url.pathname === '/v1/subscriptions/' && accountId) subscriptionReads.push(accountId);
        const items = url.pathname !== '/v1/subscriptions/' ? [] : accountId ? subscriptionsFor(accountId)
            : [...subscriptions.keys()].flatMap(subscriptionsFor).filter(item => productIds.includes(item.product_id));
        return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
    };
    const polar = createPolarClient({ accessToken: 'sandbox-fixture', webhookSecret: null, baseUrl: 'https://sandbox-api.polar.sh' }, fetchImpl);
    const mails: AuthEmailSmtpEnvelope[] = [];
    let deliveryFails = true;
    const mailDelivery = createSmtpAuthEmailDelivery({
        config: { host: 'smtp.example.test', port: 587, secure: false, username: null, password: null,
            fromAddress: 'sender@example.test', fromName: 'Happier' },
        transport: { send: async mail => {
            if (deliveryFails) throw new Error('SMTP boundary unavailable');
            mails.push(mail);
        } },
    });
    const dailyPass = async (now: string) => {
        vi.setSystemTime(new Date(now));
        const tomorrow = new Date(Date.parse(now) + dayMs);
        const workerInput = { env, fetchImpl, mailDelivery };
        const worker = startBillingReconciliationWorker(workerInput);
        try {
            await vi.waitFor(async () => {
                const lock = await db.globalLock.findUnique({ where: { key: 'server.billing.daily-reconciliation' } });
                expect(lock?.expiresAt).toEqual(tomorrow);
            });
        } finally {
            await worker.stop();
        }
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
    try {
        for (const { account } of accounts) await reconcileBillingForRef(account.id, { env, polar });
        const [yearly, cancelled] = [...subscriptions.values()];
        const cancelledAccount = accounts.find(({ kind }) => kind === 'cancelled')!.account.id;
        const keptAccount = accounts.find(({ kind }) => kind === 'kept')!.account.id;
        const switchingAccount = accounts.find(({ kind }) => kind === 'switching')!.account.id;
        cancelled.cancel_at_period_end = true;
        await reconcileBillingForRef(cancelledAccount, { env, polar });
        await expect(polar.clearPendingSubscriptionUpdate('subscription-kept')).rejects.toThrow();
        subscriptionReads.length = 0;
        await dailyPass('2026-12-30T00:00:00.000Z');
        expect(subscriptionReads).toEqual([]);
        await dailyPass('2027-01-01T00:00:00.000Z');
        expect(mails).toEqual([]);

        deliveryFails = false;
        subscriptionReads.length = 0;
        await dailyPass('2027-01-02T00:00:00.000Z');
        expect(mails.map(mail => mail.to).sort()).toEqual(['kept@example.test', 'second-yearly@example.test', 'yearly@example.test']);
        expect(subscriptionReads.sort()).toEqual([accounts[0].account.id, keptAccount, switchingAccount].sort());
        const yearlyNotice = mails.find(mail => mail.to === 'yearly@example.test');
        expect(yearlyNotice?.text).toContain('$69.00');
        expect(yearlyNotice?.text).toContain('31 January 2027');
        expect(yearlyNotice?.html).toContain(DEFAULT_PLAN_RETURN_URL);

        subscriptionReads.length = 0;
        await dailyPass('2027-01-03T00:00:00.000Z');
        expect(subscriptionReads).toEqual([switchingAccount]);
        expect(mails).toHaveLength(3);

        yearly.current_period_end = '2028-01-31T00:00:00.000Z';
        secondYearlyEndsAt = '2028-01-30T00:00:00.000Z';
        vi.setSystemTime(new Date('2027-01-31T00:00:00.000Z'));
        await reconcileBillingForRef(accounts[0].account.id, { env, polar });
        await dailyPass('2027-12-31T00:00:00.000Z');
        expect(mails.slice(3).map(mail => mail.to)).toEqual(['second-yearly@example.test']);
        secondYearlyPendingUpdate = { product_id: monthlyProduct };
        await dailyPass('2028-01-01T00:00:00.000Z');
        expect(mails.slice(3).map(mail => mail.to)).toEqual(['second-yearly@example.test', 'yearly@example.test']);
        expect(mails[4].text).toContain('31 January 2028');

        // The payer keeps the same annual renewal in Polar.
        secondYearlyPendingUpdate = null;
        await dailyPass('2028-01-02T00:00:00.000Z');
        expect(mails.slice(3).map(mail => mail.to)).toEqual(['second-yearly@example.test', 'yearly@example.test']);
    } finally {
        vi.useRealTimers();
    }
});

it("notifies the payer of a reused Polar customer whose external ID names an earlier Account", async () => {
    const [account, previous] = await Promise.all([1, 2].map(() =>
        db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
    const subscription = {
        id: `subscription-${randomUUID()}`, status: 'active', product_id: yearlyProduct, recurring_interval: 'year',
        recurring_interval_count: 1, current_period_end: new Date(Date.now() + 20 * dayMs).toISOString(),
        cancel_at_period_end: false, product: { metadata: { happier_kind: 'plus', happier_interval: 'year' } },
        customer_id: 'reused-customer', customer: { external_id: previous.id, email: 'payer@example.test' },
        metadata: { reference_id: account.id }, amount: 6900, currency: 'usd',
    };
    const polar = createPolarClient({ accessToken: 'sandbox-fixture', webhookSecret: null, baseUrl: 'https://sandbox-api.polar.sh' },
        async input => {
            const url = new URL(String(input));
            const items = url.pathname === '/v1/subscriptions/' && url.searchParams.get('metadata[reference_id]') === account.id
                ? [subscription] : [];
            return Response.json({ items, pagination: { max_page: 1, total_count: items.length } });
        });
    const mails: AuthEmailSmtpEnvelope[] = [];
    const mailDelivery = createSmtpAuthEmailDelivery({
        config: { host: 'smtp.example.test', port: 587, secure: false, username: null, password: null,
            fromAddress: 'sender@example.test', fromName: 'Happier' },
        transport: { send: async mail => { mails.push(mail); } },
    });
    await reconcileBillingForRef(account.id, { env, polar, onVerifiedYearlyRenewalReadback: (accountId, subscriptions, config) =>
        deliverYearlyPlusRenewalNotice({ accountId, subscriptions, config, mailDelivery }) });
    expect(mails.map(mail => mail.to)).toEqual(['payer@example.test']);
    await reconcileBillingForRef(account.id, { env, polar, onVerifiedYearlyRenewalReadback: (accountId, subscriptions, config) =>
        deliverYearlyPlusRenewalNotice({ accountId, subscriptions, config, mailDelivery }) });
    expect(mails).toHaveLength(1);
});
