import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordVerifiedPolarOrdersInTx } from '@/app/billing/revenueLedger';
import { inTx } from '@/storage/inTx';
import { db, initDbMysql, initDbPostgres } from '@/storage/db';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { materializeDailyAccountCosts, measuredStorageCost, measuredVoice } from './operatorCosts';
import { readOperatorEconomicsAnalysis } from './operatorEconomicsAnalysis';
import { buildOperatorEconomicsCsv } from './operatorEconomicsCsv';
import { readOperatorEconomicsOverview, readOperatorEconomicsPeriod } from './operatorEconomicsRead';

const provider = String(process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? 'sqlite').toLowerCase();

describe.skipIf(provider !== 'postgres' && provider !== 'postgresql' && provider !== 'mysql' && provider !== 'sqlite')(
    'operator Economics portability', () => {
        const voicePayloadQueries: string[] = [];
        let sqlite: LightSqliteHarness | undefined;
        let stopObservingSqlite: (() => void) | undefined;
        const recordVoicePayloadQuery = (query: string) => {
            if (/\bSELECT\b/i.test(query) && query.includes('"VoiceConversation"') && query.includes('"providerUsage"')) {
                voicePayloadQueries.push(query);
            }
        };
        beforeAll(async () => {
            if (provider === 'sqlite') {
                sqlite = await createLightSqliteHarness({
                    tempDirPrefix: 'happier-economics-contract-',
                });
                // Observe the separate read-snapshot client as well as the writer.
                stopObservingSqlite = observeSqliteRequests({ after({ action, args, model }, result) {
                    if (action === 'queryRaw' && typeof args === 'object' && args !== null
                        && 'query' in args && typeof args.query === 'string') {
                        recordVoicePayloadQuery(args.query);
                    }
                    if (model === 'VoiceConversation' && action === 'findMany' && Array.isArray(result)
                        && result.some(row => row && 'providerUsage' in row)) {
                        voicePayloadQueries.push('VoiceConversation.findMany');
                    }
                } });
                return;
            }
            if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
            if (provider === 'mysql') await initDbMysql();
            else initDbPostgres({ onDriverStatement: recordDriverStatements(({ query }) => {
                recordVoicePayloadQuery(query);
            }) });
            await db.$connect();
        });
        afterAll(async () => {
            stopObservingSqlite?.();
            if (sqlite) await sqlite.close();
            else if (provider !== 'sqlite') await db.$disconnect();
        });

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
                const cold = await readOperatorEconomicsPeriod(
                    '2026-02-01', '2026-03-01', account.id);
                expect(cold.revenue).toMatchObject([{ accountId: account.id, grossCents: 1200, netCents: 1150 }]);
                expect(cold.costs).toMatchObject([{ accountId: account.id, voiceCents: 125 }]);
                await db.account.delete({ where: { id: account.id } });
                expect((await db.billingRevenueEntry.findUniqueOrThrow({ where: { id } })).accountId).toBeNull();
                expect((await readOperatorEconomicsPeriod(
                    '2026-02-01', '2026-03-01', account.id)).revenue).toEqual([]);
            } finally {
                await db.billingRevenueEntry.deleteMany({ where: { id } });
                await db.accountDailyCostRollup.deleteMany({ where: { accountId: account.id } });
                await db.account.deleteMany({ where: { id: account.id } });
            }
        });

        it('keeps measured zero distinct from a payer with no daily snapshots', async () => {
            const suffix = randomUUID();
            const day = '2026-03-05';
            const next = '2026-03-06';
            const measured = await db.account.create({ data: { publicKey: `measured-${suffix}` } });
            const missing = await db.account.create({ data: { publicKey: `missing-${suffix}` } });
            const accountIds = [measured.id, missing.id];
            const measuredMask = measuredVoice | measuredStorageCost;
            try {
                await db.accountDailyCostRollup.create({ data: { accountId: measured.id, dayKey: day, measuredMask } });
                expect((await readOperatorEconomicsOverview(day, next)).costs).toMatchObject({ totalCents: 0, measuredMask });
                await db.billingRevenueEntry.create({ data: {
                    id: `missing-${suffix}`, accountId: missing.id, provider: 'polar', kind: 'order',
                    externalId: suffix, grossCents: 100, feeCents: 100, feeEstimated: false, netCents: 0,
                    currency: 'usd', occurredAt: new Date(`${day}T12:00:00Z`),
                } });
                expect(await readOperatorEconomicsOverview(day, next)).toMatchObject({
                    accountsWithPositiveRevenue: 1, costs: { totalCents: 0, measuredMask: 0 },
                });
            } finally {
                await db.billingRevenueEntry.deleteMany({ where: { accountId: missing.id } });
                await db.accountDailyCostRollup.deleteMany({ where: { accountId: measured.id } });
                await db.account.deleteMany({ where: { id: { in: accountIds } } });
            }
        });

        it('counts signups with no ledger rows and retains annual payment-plan attribution', async () => {
            const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
            const createdAt = new Date('2042-06-02T00:00:00Z');
            const [paid, free] = await Promise.all([createdAt, createdAt].map(signup =>
                db.account.create({ data: { publicKey: randomUUID(), plan: 'pro', createdAt: signup } })));
            const accountIds = [paid.id, free.id];
            try {
                if (provider === 'sqlite') {
                    // Migrated SQLite schemas have used this date encoding in DEFAULT CURRENT_TIMESTAMP.
                    await db.$executeRaw`UPDATE "Account" SET "createdAt" = ${'2042-06-02 00:00:00'} WHERE "id" = ${free.id}`;
                }
                const orderId = randomUUID();
                await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [{
                    id: orderId, customer_id: paid.id, customer: { external_id: paid.id },
                    metadata: { reference_id: paid.id }, paid: true, status: 'paid',
                    subscription_id: randomUUID(), net_amount: 12000, currency: 'usd',
                    created_at: '2042-07-01T00:00:00Z',
                    product: { metadata: { happier_kind: 'plus', happier_interval: 'year' } },
                    items: [{ amount: 12000, start_timestamp: '2042-07-01T00:00:00Z', end_timestamp: '2043-07-01T00:00:00Z' }],
                }], paid.id, env));
                const unconverted = await readOperatorEconomicsAnalysis({
                    view: 'cohorts', fromDay: '2042-06-01', toDay: '2042-07-01',
                }, env);
                expect(unconverted.groups).toEqual(expect.arrayContaining([expect.objectContaining({
                    key: '2042-06', signupAccounts: 2, convertedAccounts: 0, churnedAccounts: 0,
                })]));
                await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [{
                    id: randomUUID(), customer_id: paid.id, customer: { external_id: paid.id },
                    metadata: { reference_id: paid.id }, paid: true, status: 'paid',
                    net_amount: 300, currency: 'usd', created_at: '2042-08-05T00:00:00Z',
                    product: { metadata: { happier_kind: 'pro' } },
                }], paid.id, env));
                const input = { fromDay: '2042-08-01', toDay: '2042-09-01' };
                const converted = await readOperatorEconomicsAnalysis({ view: 'cohorts', ...input }, env);
                expect(converted.groups).toEqual(expect.arrayContaining([expect.objectContaining({
                    key: '2042-06', signupAccounts: 2, convertedAccounts: 1, churnedAccounts: null,
                    revenue: [expect.objectContaining({ currency: 'usd', grossCents: 1300 })],
                })]));
                const byPlan = await readOperatorEconomicsAnalysis({ view: 'byPlan', ...input }, env);
                expect(byPlan.groups).toEqual(expect.arrayContaining([
                    expect.objectContaining({
                        key: 'plus', attribution: 'paymentPlan',
                        revenue: [expect.objectContaining({ currency: 'usd', grossCents: 1000 })],
                    }),
                    expect.objectContaining({
                        key: 'pro', attribution: 'paymentPlan',
                        revenue: [expect.objectContaining({ currency: 'usd', grossCents: 300 })],
                    }),
                ]));
            } finally {
                await db.billingRevenueEntry.deleteMany({ where: { accountId: { in: accountIds } } });
                await db.account.deleteMany({ where: { id: { in: accountIds } } });
            }
        });

        it('reads Voice payloads for cold or changed days and keeps costs aligned across reads', async () => {
            const account = await db.account.create({ data: { publicKey: `cold-voice-${randomUUID()}` } });
            await db.operatorCostRateVersion.upsert({ where: { version: 1 }, create: {
                version: 1, rates: { v: 1, voice: {
                    inputPerMillionTokens: 2, cachedInputPerMillionTokens: 0.5,
                    outputPerMillionTokens: 8, sttPerMinute: 0.2, ttsPerMillionCharacters: 10,
                }, storageUsdPerGiBMonth: 1 },
            }, update: {} });
            const first = '2026-02-06';
            const next = '2026-02-07';
            const zeroCostAccount = await db.account.create({ data: { publicKey: `zero-voice-${randomUUID()}` } });
            const ids = [account.id, zeroCostAccount.id];
            const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
                sttAudioBytes: 48_000 * 60, ttsCharacters: 0, llmUsageIncomplete: false };
            function settle(accountId: string, createdAt: string, sttAudioBytes: number | null) {
                return db.voiceConversation.create({ data: {
                    accountId, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
                    createdAt: new Date(`${first}T${createdAt}Z`),
                    ...(sttAudioBytes === null ? {} : { providerUsage: { ...usage, sttAudioBytes } }),
                } });
            }
            try {
                await settle(account.id, '12:00:00.000', usage.sttAudioBytes);
                await settle(zeroCostAccount.id, '12:00:00.000', 0);
                await settle(zeroCostAccount.id, '13:00:00.000', null);
                // Legacy rollups have unknown Voice coverage and must be corrected.
                await db.accountDailyCostRollup.create({ data: {
                    accountId: account.id, dayKey: first, voiceCents: 7, totalCents: 7, measuredMask: 1,
                } });
                expect((await readOperatorEconomicsOverview(first, next)).costs?.voiceCents).toBe(20);
                if (provider !== 'mysql') expect(voicePayloadQueries.length).toBeGreaterThan(0);

                const zeroDay = { accountId_dayKey: { accountId: zeroCostAccount.id, dayKey: first } };
                expect(await db.accountDailyCostRollup.findUnique({ where: zeroDay })).toBeNull();
                await materializeDailyAccountCosts({ HAPPIER_PLANS__CONFIG: 'cloud' }, first);
                const zeroSnapshot = await db.accountDailyCostRollup.findUniqueOrThrow({ where: zeroDay });
                expect(zeroSnapshot).toMatchObject({
                    voiceCents: 0, voiceConversationCount: 2, totalCents: 0,
                });
                expect(zeroSnapshot.measuredMask & measuredVoice).toBe(0);
                expect((await readOperatorEconomicsOverview(first, next)).costs?.voiceCents).toBe(20);
                voicePayloadQueries.length = 0;
                expect((await readOperatorEconomicsOverview(first, next)).costs?.voiceCents).toBe(20);
                if (provider !== 'mysql') expect.soft(voicePayloadQueries).toHaveLength(0);

                // A commit after the scan can carry an earlier date than its previous snapshot.
                voicePayloadQueries.length = 0;
                await settle(account.id, '11:59:00.000', usage.sttAudioBytes);
                expect((await readOperatorEconomicsOverview(first, next)).costs?.voiceCents).toBe(40);
                if (provider !== 'mysql') expect(voicePayloadQueries.length).toBeGreaterThan(0);
                expect((await readOperatorEconomicsPeriod(first, next, account.id)).costs)
                    .toMatchObject([{ accountId: account.id, voiceCents: 40 }]);
                const [zeroCost] = (await readOperatorEconomicsPeriod(first, next, zeroCostAccount.id)).costs;
                expect(zeroCost).toMatchObject({ accountId: zeroCostAccount.id, voiceCents: 0 });
                expect(zeroCost && (zeroCost.measuredMask & measuredVoice)).toBe(0);
                const csv = buildOperatorEconomicsCsv(await readOperatorEconomicsPeriod(first, next));
                expect(csv.split(/\r?\n/).find(row => row.startsWith(`${account.id},`))?.split(',')[6]).toBe('40');
                expect(csv.split(/\r?\n/).find(row => row.startsWith(`${zeroCostAccount.id},`))?.split(',')[6]).toBe('');
            } finally {
                await db.accountDailyCostRollup.deleteMany({ where: { accountId: { in: ids } } });
                await db.account.deleteMany({ where: { id: { in: ids } } });
            }
        });
    },
);
