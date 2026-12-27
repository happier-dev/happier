import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { materializeDailyAccountCosts } from './operatorCosts';
import { readOperatorEconomicsPeriod } from './operatorEconomicsRead';
import { buildOperatorEconomicsCsv } from './operatorEconomicsCsv';

const cloudEnv = {
    HAPPIER_PLANS__CONFIG: 'cloud',
    HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: {
        inputPerMillionTokens: 2, cachedInputPerMillionTokens: 0.5,
        outputPerMillionTokens: 8, sttPerMinute: 0.2, ttsPerMillionCharacters: 10,
    }, storageUsdPerGiBMonth: 1 }),
};

describe('monthly storage booking', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-operator-cost-', initAuth: false, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('books cumulative monthly storage cents once per day at the effective rate', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const marker = `backup-vault.b2-attached.v1:${account.id}`;
        const rates = JSON.parse(cloudEnv.HAPPIER_COST_RATES__CONFIG);
        await db.operatorCostRateVersion.createMany({ data: [
            { version: 30, rates: { ...rates, storageUsdPerGiBMonth: 0.03 }, createdAt: new Date('2028-04-01') },
            { version: 31, rates: { ...rates, storageUsdPerGiBMonth: 0.01 }, createdAt: new Date('2028-04-28') },
            { version: 32, rates: { ...rates, storageUsdPerGiBMonth: 0.29 }, createdAt: new Date('2028-06-01') },
            { version: 33, rates: { ...rates, storageUsdPerGiBMonth: 0 }, createdAt: new Date('2028-07-01') },
            { version: 34, rates: { ...rates, storageUsdPerGiBMonth: 30 }, createdAt: new Date('2028-07-11T12:00:00Z') },
            { version: 35, rates: { ...rates, storageUsdPerGiBMonth: 0 }, createdAt: new Date('2028-07-13T12:00:00Z') },
        ] });
        await db.simpleCache.create({ data: { key: marker, value: '1' } });
        const env = { ...cloudEnv, HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
            v: 1, endpoint: 'https://api.backblazeb2.com', region: 'us-west-004', bucket: 'fixture',
            bucketId: 'fixture-bucket', applicationKeyId: 'fixture-id', applicationKey: 'fixture-key',
        }) };
        const fetchImpl: typeof fetch = async input => {
            if (new URL(String(input)).pathname.endsWith('/b2_authorize_account')) return Response.json({
                accountId: 'fixture-account', authorizationToken: 'fixture-token',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
            });
            return Response.json({
                files: [{ fileName: `accounts/${account.id}/vault/one`, fileId: 'fixture-file', action: 'upload',
                    contentLength: 2 ** 30 }],
                nextFileName: null, nextFileId: null,
            });
        };
        try {
            for (let day = 1; day <= 30; day++) {
                await materializeDailyAccountCosts(env, `2028-04-${String(day).padStart(2, '0')}`, fetchImpl);
            }
            await materializeDailyAccountCosts(env, '2028-04-25', fetchImpl);
            await materializeDailyAccountCosts(env, '2028-05-01', fetchImpl);
            const booked = await db.accountDailyCostRollup.findMany({
                where: { accountId: account.id, storageCents: { not: 0 } },
                orderBy: { dayKey: 'asc' }, select: { dayKey: true, storageCents: true },
            });
            expect(booked).toEqual(['2028-04-05', '2028-04-15', '2028-04-25']
                .map(dayKey => ({ dayKey, storageCents: 1 })));
            const period = await readOperatorEconomicsPeriod('2028-04-01', '2028-05-01', account.id);
            expect(period.costs).toMatchObject([{ accountId: account.id, storageCents: 3, totalCents: 3 }]);
            const csvRow = buildOperatorEconomicsCsv(period).split('\n').find(line => line.startsWith(`${account.id},`));
            expect(csvRow?.split(',')[11]).toBe('3');

            for (let day = 1; day <= 15; day++) {
                await materializeDailyAccountCosts(env, `2028-06-${String(day).padStart(2, '0')}`, fetchImpl);
            }
            const halfMonth = await readOperatorEconomicsPeriod('2028-06-01', '2028-06-16', account.id);
            expect(halfMonth.costs).toMatchObject([{ accountId: account.id, storageCents: 15, totalCents: 15 }]);

            for (let day = 1; day <= 14; day++) {
                await materializeDailyAccountCosts(env, `2028-07-${String(day).padStart(2, '0')}`, fetchImpl);
            }
            expect(await materializeDailyAccountCosts(env, '2028-07-11', fetchImpl)).toBe(0);
            expect(await materializeDailyAccountCosts(env, '2028-07-13', fetchImpl)).toBe(0);
            expect(await db.accountDailyCostRollup.findMany({
                where: { accountId: account.id, dayKey: { gte: '2028-07-01' }, storageCents: { not: 0 } },
                orderBy: { dayKey: 'asc' }, select: { dayKey: true, storageCents: true },
            })).toEqual([
                { dayKey: '2028-07-11', storageCents: 50 },
                { dayKey: '2028-07-12', storageCents: 100 },
                { dayKey: '2028-07-13', storageCents: 50 },
            ]);
            const cutover = await readOperatorEconomicsPeriod('2028-07-01', '2028-07-15', account.id);
            expect(cutover.costs).toMatchObject([{ accountId: account.id, storageCents: 200, totalCents: 200 }]);
            const cutoverCsvRow = buildOperatorEconomicsCsv(cutover).split('\n').find(line => line.startsWith(`${account.id},`));
            expect(cutoverCsvRow?.split(',')[11]).toBe('200');
        } finally {
            await db.simpleCache.delete({ where: { key: marker } });
            await db.operatorCostRateVersion.deleteMany({ where: { version: { in: [30, 31, 32, 33, 34, 35] } } });
        }
    });
});
