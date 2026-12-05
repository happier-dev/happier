import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { registerHomeEconomicsRoutes } from './homeEconomicsRoutes';

describe('owner Economics period read on SQLite', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-economics-route-', initAuth: false, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('admits only an active Home owner and returns complete period totals without operator rates', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const admin = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'admin' } });
        await db.billingRevenueEntry.create({ data: {
            id: 'polar:order:route-fixture', accountId: owner.id, provider: 'polar', kind: 'order', externalId: 'route-fixture',
            grossCents: 1200, feeCents: 0, feeEstimated: true, netCents: 1200, currency: 'usd',
            occurredAt: new Date('2026-02-05T12:00:00.000Z'),
        } });
        const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, env);
        await app.ready();
        const read = async (accountId: string) => app.inject({ method: 'POST', url: '/v1/home/economics/period',
            headers: { 'x-test-user-id': accountId }, payload: { fromDay: '2026-02-01', toDay: '2026-03-01' } });
        try {
            expect((await read(admin.id)).statusCode).toBe(403);
            const response = await read(owner.id);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().revenue).toMatchObject([{ accountId: owner.id, grossCents: 1200, currency: 'usd' }]);
            expect(response.body).not.toContain('inputPerMillionTokens');
            expect(response.body).not.toContain('HAPPIER_COST_RATES');
        } finally { await app.close(); }
    });
});
