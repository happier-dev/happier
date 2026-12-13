import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { createTestAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

const disposablePostgres = process.env.HAPPIER_E2E_DB_PROVIDER === 'postgres'
    && Boolean(process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID);

describe.runIf(disposablePostgres)('Cloud intake across APIs', () => {
    it('refuses new checkout on both APIs once the final subscriber is committed, and keeps subscriber management', async () => {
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
            POLAR_SERVER: 'sandbox',
            NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import', polarFixture].filter(Boolean).join(' '),
        };
        const first = await startServerLight({ testDir: resolve(testDir, 'first'), dbProvider: 'postgres', extraEnv: apiEnv });
        try {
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

                async function expectPlusAvailability(token: string, full: boolean) {
                    await Promise.all([first, second].map(async api => {
                        const response = await fetchJson(api.baseUrl + '/v1/account/plan', {
                            headers: { authorization: `Bearer ${token}` },
                        });
                        expect(response.status).toBe(200);
                        expect(response.data).toMatchObject({
                            offers: { plans: expect.arrayContaining([expect.objectContaining({ id: 'plus', full })]) },
                        });
                    }));
                }

                vi.stubEnv('DATABASE_URL', first.databaseUrl);
                vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
                vi.stubEnv('HANDY_MASTER_SECRET', masterSecret);
                const { initDbPostgres, shutdownDbClient } = await import('../../../../apps/server/sources/storage/prisma');
                initDbPostgres();
                try {
                    const { inTx } = await import('../../../../apps/server/sources/storage/inTx');
                    const { writeSubscriberTermsInTx } = await import('../../../../apps/server/sources/app/billing/subscriberIntake');
                    await inTx(async tx => {
                        await writeSubscriberTermsInTx(tx, 'account', accountId, [{ planId: 'plus', endsAt: null }]);
                        await expectPlusAvailability(applicant.token, false);
                    });
                    await expectPlusAvailability(applicant.token, true);
                    await expectPlusAvailability(subscriber.token, false);
                    await Promise.all([first, second].map(async api => {
                        const refused = await fetchJson(api.baseUrl + '/v1/billing/checkout', {
                            method: 'POST',
                            headers: { authorization: `Bearer ${applicant.token}`, 'content-type': 'application/json' },
                            body: JSON.stringify({ product: 'plan:plus:month' }),
                        });
                        expect(refused.status).toBe(409);
                        expect(refused.data).toEqual({ error: 'plan_capacity_reached' });
                    }));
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
            await first.stop();
        }
    }, 480_000); // A cold two-API run exceeded the default slow-suite budget on nl3.
});
