import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db, initDbMysql, initDbPostgres } from '@/storage/db';
import { readOperatorEconomicsPeriod } from './operatorEconomicsRead';

const provider = String(process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? '').toLowerCase();

describe.skipIf(provider !== 'postgres' && provider !== 'postgresql' && provider !== 'mysql')(
    'operator Economics portability', () => {
        beforeAll(async () => {
            if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
            if (provider === 'mysql') await initDbMysql();
            else initDbPostgres();
            await db.$connect();
        });
        afterAll(async () => { await db.$disconnect(); });

        it('queries indexed period movements and preserves anonymized revenue and daily costs', async () => {
            const suffix = randomUUID();
            const account = await db.account.create({ data: { publicKey: `economics-${suffix}` } });
            const id = `polar:order:${suffix}`;
            await db.billingRevenueEntry.create({ data: {
                id, accountId: account.id, provider: 'polar', kind: 'order', externalId: suffix,
                grossCents: 1200, feeCents: 50, feeEstimated: false, netCents: 1150, currency: 'usd',
                occurredAt: new Date('2026-02-05T12:00:00.000Z'),
            } });
            await db.accountDailyCostRollup.create({ data: {
                accountId: account.id, dayKey: '2026-02-05', voiceCents: 125, totalCents: 125, measuredMask: 1,
            } });
            try {
                const cold = await readOperatorEconomicsPeriod({ HAPPIER_PLANS__CONFIG: 'cloud' },
                    '2026-02-01', '2026-03-01', account.id);
                expect(cold.revenue).toMatchObject([{ accountId: account.id, grossCents: 1200, netCents: 1150 }]);
                expect(cold.costs).toMatchObject([{ accountId: account.id, voiceCents: 125 }]);
                await db.account.delete({ where: { id: account.id } });
                expect((await db.billingRevenueEntry.findUniqueOrThrow({ where: { id } })).accountId).toBeNull();
                expect((await readOperatorEconomicsPeriod({ HAPPIER_PLANS__CONFIG: 'cloud' },
                    '2026-02-01', '2026-03-01', account.id)).revenue).toEqual([]);
            } finally {
                await db.billingRevenueEntry.deleteMany({ where: { id } });
                await db.accountDailyCostRollup.deleteMany({ where: { accountId: account.id } });
                await db.account.deleteMany({ where: { id: account.id } });
            }
        });
    },
);
