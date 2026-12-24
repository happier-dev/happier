import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { createTestAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

// The Server keeps its own compiler alias program; only this structural port crosses it.
const serverStoragePath = '../../../../apps/server/sources/storage/prisma';
const billingWorkerPath = '../../../../apps/server/sources/app/billing/billingReconciliationWorker';
const globalLockPath = '../../../../apps/server/sources/storage/globalLock';

const disposablePostgres = process.env.HAPPIER_E2E_DB_PROVIDER === 'postgres'
    && Boolean(process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID);

describe.runIf(disposablePostgres)('Cloud intake across APIs', () => {
    it('recovers the final subscriber on both APIs after a failed webhook and keeps subscriber management', async () => {
        const testDir = createRunDirs({ runLabel: 'cloud-subscriber-capacity' }).testDir('plus');
        const masterSecret = randomUUID();
        const catalog = HAPPIER_CLOUD_PLANS_CATALOG_V1.config;
        const config = {
            ...catalog,
            plans: catalog.plans.map(plan => plan.id === 'plus'
                ? { ...plan, prices: plan.prices.map(price => ({ ...price, polarProductId: randomUUID() })) }
                : plan),
        };
        const polarFixture = new URL('./cloudSubscriberCapacity.polar.preload.mjs', import.meta.url).href;
        const signingKey = Buffer.from(randomUUID());
        const checkoutId = randomUUID();
        const checkoutUrl = 'https://billing.example.test/checkout';
        const checkouts: Array<{ products: string[]; external_customer_id: string; metadata: { reference_id: string } }> = [];
        const discoveredProductFilters: string[][] = [];
        const accountSubscriptionReads: string[] = [];
        let failProviderReads = false;
        let paid = false;
        const fixtureServer = createServer(async (request, response) => {
            const url = new URL(request.url ?? '/', 'http://localhost');
            const send = (body: object, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
            if (request.method === 'POST' && url.pathname === '/v1/checkouts/') {
                const chunks: Buffer[] = [];
                for await (const chunk of request) chunks.push(chunk);
                checkouts.push(JSON.parse(Buffer.concat(chunks).toString()));
                return send({ id: checkoutId, url: checkoutUrl });
            }
            if (request.method === 'POST' && url.pathname === '/v1/customer-sessions/') {
                return send({ customer_portal_url: 'https://billing.example.test/portal' });
            }
            if (request.method === 'GET' && url.pathname === '/v1/subscriptions/') {
                if (failProviderReads) return send({ error: 'unavailable' }, 503);
                const account = url.searchParams.get('metadata[reference_id]');
                const products = url.searchParams.getAll('product_id');
                if (account) accountSubscriptionReads.push(account);
                if (products.length > 0) discoveredProductFilters.push(products);
                const [checkout] = checkouts;
                const product = checkout?.products[0];
                const items = paid && checkout && product
                    && (account === checkout.metadata.reference_id || products.includes(product)) ? [{
                        id: 'paid-plus', status: 'active', product_id: product, recurring_interval: 'month',
                        recurring_interval_count: 1, started_at: new Date().toISOString(),
                        current_period_end: new Date(Date.now() + 30 * 86_400_000).toISOString(),
                        metadata: checkout.metadata, customer: { external_id: checkout.external_customer_id },
                    }] : [];
                return send({ items, pagination: { total_count: items.length, max_page: 1 } });
            }
            if (request.method === 'GET' && url.pathname === '/v1/orders/') {
                return send({ items: [], pagination: { total_count: 0, max_page: 1 } });
            }
            return send({ error: 'unexpected_provider_request' }, 501);
        });
        fixtureServer.listen(0, '127.0.0.1');
        await once(fixtureServer, 'listening');
        const address = fixtureServer.address();
        if (!address || typeof address === 'string') throw new Error('Expected the local Polar fixture address');
        const fixtureOrigin = `http://127.0.0.1:${address.port}`;
        const apiEnv = {
            HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
            HANDY_MASTER_SECRET: masterSecret,
            HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: { id: 'intake', secret: randomUUID() }, previous: [] }),
            SERVER_ROLE: 'api',
            HAPPIER_HOME_IROH_MODE: 'disabled',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
            HAPPIER_FEATURE_PLANS__ENABLED: 'true',
            HAPPIER_PLANS__CONFIG: JSON.stringify(config),
            HAPPIER_PLANS__OVERRIDES: JSON.stringify({ v: 1, active: { subscriberCaps: { plans: { plus: 1 } } } }),
            POLAR_ACCESS_TOKEN: 'subscriber-capacity-fixture',
            POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString('base64')}`,
            POLAR_SERVER: 'sandbox',
            HAPPIER_TEST_POLAR_FIXTURE_ORIGIN: fixtureOrigin,
            NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import', polarFixture].filter(Boolean).join(' '),
        };
        let firstServer: Awaited<ReturnType<typeof startServerLight>> | undefined;
        try {
            const first = firstServer = await startServerLight({ testDir: resolve(testDir, 'first'), dbProvider: 'postgres', extraEnv: apiEnv });
            if (!first.databaseUrl) throw new Error('Expected the disposable PostgreSQL database');
            const second = await startServerLight({ testDir: resolve(testDir, 'second'), dbProvider: 'postgres', extraEnv: {
                ...apiEnv,
                DATABASE_URL: first.databaseUrl,
                HAPPIER_CANONICAL_SERVER_URL: first.baseUrl,
                HAPPIER_DB_CONTRACT_CONTAINER_ID: undefined,
                HAPPIER_DB_CONTRACT_TEMPLATE_URL: undefined,
            } });
            try {
                expect(second.databaseUrl === first.databaseUrl).toBe(true);
                const subscriber = await createTestAuth(first.baseUrl, { allowPlain: true });
                const applicant = await createTestAuth(second.baseUrl, { allowPlain: true });
                const profile = await fetchJson<{ id: string }>(first.baseUrl + '/v1/account/profile', {
                    headers: { authorization: `Bearer ${subscriber.token}` },
                });
                expect(profile.status).toBe(200);
                const { id: accountId } = profile.data;
                expect(accountId).toBeTruthy();

                async function expectPlusAvailability(token: string, full: boolean, subscribed = false) {
                    await Promise.all([first, second].map(async api => {
                        const response = await fetchJson(api.baseUrl + '/v1/account/plan', {
                            headers: { authorization: `Bearer ${token}` },
                        });
                        expect(response.status).toBe(200);
                        expect(response.data).toMatchObject({
                            plan: subscribed ? expect.objectContaining({ id: 'plus', via: 'account', source: 'polar' }) : null,
                            offers: { plans: expect.arrayContaining([expect.objectContaining({ id: 'plus', full })]) },
                        });
                    }));
                }

                vi.stubEnv('DATABASE_URL', first.databaseUrl);
                vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
                vi.stubEnv('HANDY_MASTER_SECRET', masterSecret);
                const { initDbPostgres, shutdownDbClient } = await import(serverStoragePath) as {
                    initDbPostgres(): void; shutdownDbClient(): Promise<void>;
                };
                initDbPostgres();
                try {
                    const checkout = await fetchJson(first.baseUrl + '/v1/billing/checkout', {
                        method: 'POST',
                        headers: { authorization: `Bearer ${subscriber.token}`, 'content-type': 'application/json' },
                        body: JSON.stringify({ product: 'plan:plus:month' }),
                    });
                    expect(checkout.status).toBe(200);
                    expect(checkout.data).toMatchObject({ checkoutId, url: checkoutUrl });
                    expect(checkouts).toEqual([expect.objectContaining({
                        external_customer_id: accountId, metadata: { reference_id: accountId },
                    })]);
                    paid = true;
                    failProviderReads = true;
                    const body = JSON.stringify({ type: 'subscription.created', data: { metadata: checkouts[0].metadata } });
                    const webhookId = randomUUID();
                    const timestamp = String(Math.floor(Date.now() / 1000));
                    const signature = createHmac('sha256', signingKey).update(`${webhookId}.${timestamp}.${body}`).digest('base64');
                    const webhook = await fetchJson(second.baseUrl + '/v1/billing/polar', {
                        method: 'POST', body, headers: {
                            'content-type': 'application/json', 'webhook-id': webhookId, 'webhook-timestamp': timestamp,
                            'webhook-signature': `v1,${signature}`,
                        },
                    });
                    expect(webhook.status).toBe(502);
                    expect(webhook.data).toEqual({ error: 'provider_unavailable' });
                    await expectPlusAvailability(applicant.token, false);
                    await expectPlusAvailability(subscriber.token, false);

                    failProviderReads = false;
                    const { startBillingReconciliationWorker } = await import(billingWorkerPath) as {
                        startBillingReconciliationWorker(input: Readonly<{ env: NodeJS.ProcessEnv; fetchImpl: typeof fetch }>): { stop(): Promise<void> };
                    };
                    const { readGlobalLockExpiryMs } = await import(globalLockPath) as {
                        readGlobalLockExpiryMs(key: string): Promise<number | null>;
                    };
                    const utcDayMs = 86_400_000;
                    const nextUtcDay = (Math.floor(Date.now() / utcDayMs) + 1) * utcDayMs;
                    async function runSweep(sealedUntil: number) {
                        const worker = startBillingReconciliationWorker({ env: { ...apiEnv, NODE_ENV: 'test' }, fetchImpl: (input, init) => {
                            const url = new URL(String(input));
                            expect(url.hostname).toBe('sandbox-api.polar.sh');
                            return fetch(new URL(url.pathname + url.search, fixtureOrigin), init);
                        } });
                        try {
                            await vi.waitFor(async () => {
                                expect(await readGlobalLockExpiryMs('server.billing.daily-reconciliation')).toBe(sealedUntil);
                            }, { timeout: 15_000, interval: 100 });
                        } finally {
                            await worker.stop();
                        }
                    }
                    accountSubscriptionReads.length = 0;
                    await runSweep(nextUtcDay);
                    expect(discoveredProductFilters.filter(ids => ids.includes(checkouts[0].products[0]))).toHaveLength(1);
                    expect(accountSubscriptionReads).toEqual([accountId]);
                    await expectPlusAvailability(applicant.token, true);
                    await expectPlusAvailability(subscriber.token, false, true);

                    accountSubscriptionReads.length = 0;
                    discoveredProductFilters.length = 0;
                    vi.useFakeTimers({ toFake: ['Date'] });
                    try {
                        vi.setSystemTime(nextUtcDay + 1);
                        await runSweep(nextUtcDay + utcDayMs);
                    } finally {
                        vi.useRealTimers();
                    }
                    expect(discoveredProductFilters.filter(ids => ids.includes(checkouts[0].products[0]))).toHaveLength(1);
                    expect(accountSubscriptionReads).toHaveLength(0);

                    await Promise.all([first, second].map(async api => {
                        const refused = await fetchJson(api.baseUrl + '/v1/billing/checkout', {
                            method: 'POST',
                            headers: { authorization: `Bearer ${applicant.token}`, 'content-type': 'application/json' },
                            body: JSON.stringify({ product: 'plan:plus:month' }),
                        });
                        expect(refused.status).toBe(409);
                        expect(refused.data).toEqual({ error: 'plan_capacity_reached' });
                    }));
                    expect(checkouts).toHaveLength(1);
                    const portal = await fetchJson(second.baseUrl + '/v1/billing/portal', {
                        method: 'POST', headers: { authorization: `Bearer ${subscriber.token}` },
                    });
                    expect(portal.status).toBe(200);
                    expect(portal.data).toEqual({ url: 'https://billing.example.test/portal' });
                } finally {
                    await shutdownDbClient().finally(() => vi.unstubAllEnvs());
                }
            } finally {
                await second.stop();
            }
        } finally {
            try {
                await firstServer?.stop();
            } finally {
                fixtureServer.close();
            }
        }
    }, 480_000); // A cold two-API run exceeded the default slow-suite budget on nl3.
});
