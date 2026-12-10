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
            await db.billingRevenueEntry.create({ data: {
                id: 'polar:order:overview-erased', accountId: null, provider: 'polar', kind: 'order', externalId: 'overview-erased',
                grossCents: 300, feeCents: 20, feeEstimated: false, netCents: 280, currency: 'usd',
                occurredAt: new Date('2026-02-05T12:00:00.000Z'),
            } });
            const overview = await app.inject({ method: 'POST', url: '/v1/home/economics/overview',
                headers: { 'x-test-user-id': owner.id }, payload: { fromDay: '2026-02-01', toDay: '2026-03-01' } });
            expect(overview.statusCode, overview.body).toBe(200);
            expect(overview.json().revenue).toEqual([
                { grossCents: 1500, feeCents: 20, netCents: 1480, currency: 'usd', feeEstimated: true },
            ]);
            expect(overview.body).not.toContain('accountId');
        } finally { await app.close(); }
    });

    it('exports measured zero separately from missing and partially measured costs', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const partial = await db.account.create({ data: { publicKey: randomUUID() } });
        const day = '2027-03-05';
        await db.accountDailyCostRollup.create({ data: {
            accountId: partial.id, dayKey: day, voiceCents: 0, storageCents: 3, totalCents: 3, measuredMask: 1,
        } });
        for (const accountId of [owner.id, partial.id]) {
            await db.billingRevenueEntry.create({ data: {
                id: `cost-availability:${accountId}`, accountId, provider: 'polar', kind: 'order', externalId: accountId,
                grossCents: 500, feeCents: 50, feeEstimated: false, netCents: 450, currency: 'usd',
                occurredAt: new Date(`${day}T12:00:00Z`),
            } });
        }
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        try {
            const response = await app.inject({
                method: 'POST', url: '/v1/home/economics/csv',
                headers: { 'x-test-user-id': owner.id }, payload: { fromDay: day, toDay: '2027-03-06' },
            });
            expect(response.statusCode, response.body).toBe(200);
            const cells = (accountId: string) => response.json().csv.split('\n')
                .find((line: string) => line.startsWith(`${accountId},`))?.split(',').slice(6, 16);
            expect(cells(owner.id)).toEqual(['', '', '', '', '', '', '', '', '', '']);
            expect(cells(partial.id)).toEqual(['0', '', '', '', '', '3', '', '', '3', '1']);
        } finally { await app.close(); }
    });

    it('exports unopened and erased history and authorizes edits to the versioned operator rates', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const unopened = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'admin' } });
        const occurredAt = new Date('2027-01-05T12:00:00.000Z');
        for (const [externalId, accountId] of [['unopened', unopened.id], ['erased', null]] as const) {
            await db.billingRevenueEntry.create({ data: {
                id: `polar:order:${externalId}`, accountId, provider: 'polar', kind: 'order', externalId,
                grossCents: 500, feeCents: 50, feeEstimated: false, netCents: 450, currency: 'usd', occurredAt,
            } });
        }
        const rates = { v: 1, voice: { inputPerMillionTokens: 2, cachedInputPerMillionTokens: 1,
            outputPerMillionTokens: 3, sttPerMinute: 4, ttsPerMillionCharacters: 5 }, storageUsdPerGiBMonth: 6 };
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        await app.ready();
        const request = (accountId: string, operation: string, payload: object) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`,
            headers: { 'x-test-user-id': accountId }, payload,
        });
        try {
            const period = { fromDay: '2027-01-01', toDay: '2027-02-01' };
            expect((await request(unopened.id, 'csv', period)).statusCode).toBe(403);
            const csv = await request(owner.id, 'csv', period);
            expect(csv.statusCode, csv.body).toBe(200);
            expect(csv.json().csv).toContain(`${unopened.id},usd,500,50,450`);
            expect(csv.json().csv.split('\n').some((row: string) => row.startsWith(',usd,500,50,450'))).toBe(true);
            const apply = { expectedVersion: null, rates };
            expect((await request(unopened.id, 'rates/apply', apply)).statusCode).toBe(403);
            const saved = await request(owner.id, 'rates/apply', apply);
            expect(saved.statusCode, saved.body).toBe(200);
            expect((await request(owner.id, 'rates/apply', apply)).statusCode).toBe(409);
            expect((await request(unopened.id, 'rates/read', {})).statusCode).toBe(403);
            expect((await request(owner.id, 'rates/read', {})).json()).toMatchObject({ versions: [{ version: 1, rates }] });
            expect(await db.homeAdministrationEvent.count({ where: { action: 'economics.rates.apply' } })).toBe(1);
        } finally { await app.close(); }
    });

    it('lets the Home owner enter and correct fixed and acquisition costs in the period and CSV', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'owner' } });
        const admin = await db.account.create({ data: { publicKey: randomUUID(), homeRole: 'admin' } });
        const app = createAuthenticatedTestApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: 'cloud' });
        const request = (operation: string, payload: object, accountId = owner.id) => app.inject({
            method: 'POST', url: `/v1/home/economics/${operation}`,
            headers: { 'x-test-user-id': accountId }, payload,
        });
        const monthKey = '2027-07';
        const cost = { id: randomUUID(), monthKey, category: 'Infrastructure', currency: 'usd', amountCents: 5000 };
        const acquisition = { ...cost, id: randomUUID(), category: 'Acquisition', amountCents: 2500 };
        const save = (entry: typeof cost, accountId?: string) =>
            request('fixed-costs/apply', { operation: 'set', entry }, accountId);
        const period = { fromDay: '2027-07-01', toDay: '2027-08-01' };
        try {
            expect((await save(cost, admin.id)).statusCode).toBe(403);
            expect((await save({ ...cost, monthKey: '2027-13' })).statusCode).toBe(400);
            expect((await save(cost)).statusCode).toBe(200);
            expect((await save(acquisition)).statusCode).toBe(200);
            expect((await save(acquisition)).statusCode).toBe(200);
            const revised = { ...acquisition, amountCents: 1250 };
            expect((await save(revised)).statusCode).toBe(200);
            const editable = await request('fixed-costs/read', { monthKey });
            expect(editable.statusCode).toBe(200);
            expect(editable.json().entries).toEqual(expect.arrayContaining([cost, revised]));
            expect(editable.json().entries).toHaveLength(2);
            expect((await request('overview', period)).json().fixedCosts).toEqual(expect.arrayContaining([
                { monthKey, category: cost.category, currency: 'usd', amountCents: 5000 },
                { monthKey, category: revised.category, currency: 'usd', amountCents: 1250 },
            ]));
            const csv = (await request('csv', period)).json().csv;
            expect(csv).toContain(`${monthKey},Acquisition,1250`);
            expect((await request('fixed-costs/apply', { operation: 'remove', id: revised.id })).statusCode).toBe(200);
            expect((await request('overview', period)).json().fixedCosts).toHaveLength(1);
        } finally { await app.close(); }
    });
});
