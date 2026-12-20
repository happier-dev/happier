import { assertUsageMessageCountReadCost } from './usageReadCost.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';
import { usageEventSelect } from './loadUsageEventsForQuery';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Usage batch capture read cost on PostgreSQL', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL)
            throw new Error('Requires the disposable PostgreSQL DB-contract owner');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(shutdownDbClient);

    it('keeps narrow publication reads scoped per range and preserves broad results', () => assertUsageMessageCountReadCost('postgres'));
    it('transfers grouped historical coverage with the selected 30-day bodies', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        try {
            const query = UsageAnalyticsQueryRequestSchema.parse({
                dateRange: { startMs: Date.UTC(2026, 0, 1), endMs: Date.UTC(2026, 0, 31) },
            });
            await db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
                    "inputTokens", "totalTokens", "metadata", "updatedAt")
                SELECT ${account.id} || '-' || n, ${account.id},
                    CASE WHEN n <= 49000 THEN timestamp '2025-11-01' + n * interval '1 second'
                    ELSE timestamp '2026-01-01' + (n - 49000) * interval '1 second' END,
                    'codex', 'runtime', 'turn_delta', 1, 1,
                    jsonb_build_object('usageAccounting',
                        CASE WHEN n <= 49000 THEN '{"path":"runtime","status":"partial","historyComplete":false}'::jsonb
                        ELSE '{"path":"runtime","status":"available","historyComplete":true}'::jsonb END,
                        'diagnostics', repeat('d', 512), 'eventKey', n),
                    now()
                FROM generate_series(1, 50000) AS n`;
            await db.$executeRawUnsafe('ANALYZE "UsageEvent"');
            const counts = { statements: 0, rows: 0, bytes: 0 };
            let statement: ReturnType<typeof prismaRuntime.sql> | undefined;
            const snapshot = await inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== '$queryRaw') return Reflect.get(target, property, receiver);
                    return async (...args: unknown[]) => {
                        const rows: unknown = await Reflect.apply(target.$queryRaw, target, args);
                        if (Array.isArray(rows) && typeof rows[0]?.payload === 'string') {
                            statement = args[0] as ReturnType<typeof prismaRuntime.sql>;
                            counts.statements++;
                            counts.rows += rows.length;
                            for (const row of rows) counts.bytes += Buffer.byteLength(row.payload);
                        }
                        return rows;
                    };
                },
            }) as Tx, account.id, [query]));
            if (!statement) throw new Error('The packed SQL statement did not execute');
            const explain = await db.$queryRaw<Array<{ 'QUERY PLAN': string }>>(prismaRuntime.sql`
                EXPLAIN (ANALYZE, BUFFERS) ${statement}`);
            console.info(JSON.stringify({ kind: 'usage-50k-postgres', ...counts,
                explain: explain.map(row => row['QUERY PLAN']) }));
            const { results: [result] } = await projectUsageAnalyticsBatch(snapshot, [query], false);
            if (!result || !('value' in result)) throw new Error('Usage query failed');
            expect(result.value.totals.tokens.total).toBe(1000);
            expect(result.value.coverage?.sources).toEqual(expect.arrayContaining([
                expect.objectContaining({ source: 'runtime', status: 'partial', eventCount: 49000 }),
                expect.objectContaining({ source: 'runtime', status: 'available', eventCount: 1000 }),
            ]));
            expect(result.value.coverage?.reasons).toContain('incomplete_history');
            // A co-captured unlimited demand exercises the independent full-body
            // accounting path for the same public result, including coverage.
            const unlimited = UsageAnalyticsQueryRequestSchema.parse({});
            const reference = await inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(tx, account.id, [query, unlimited]));
            const normalizeCoverageOrder = (batch: Awaited<ReturnType<typeof projectUsageAnalyticsBatch>>) =>
                batch.results.map(row => 'value' in row && row.value.coverage ? { ...row, value: {
                    ...row.value, coverage: { ...row.value.coverage,
                        reasons: [...row.value.coverage.reasons].sort(),
                        sources: [...row.value.coverage.sources].sort((a, b) =>
                            JSON.stringify(a).localeCompare(JSON.stringify(b))),
                    },
                } } : row);
            const full = await projectUsageAnalyticsBatch(reference, [query], false);
            expect(normalizeCoverageOrder({ v: 1, results: [result] })).toEqual(normalizeCoverageOrder(full));
            expect(counts.statements).toBe(1);
            expect(counts.rows, 'old history should cross storage once per evidence group').toBe(1001);
        } finally {
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('reads covered history once and retains selective hydration when the window changes', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        // The diagnosed Account's 90D query returned this many rows in both evidence and body reads.
        const eventCount = 74_212;
        const prefix = randomUUID();
        try {
            await db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
                    "inputTokens", "totalTokens", "metadata", "updatedAt")
                SELECT ${prefix} || '-' || n, ${account.id}, CAST('1970-01-01T00:00:00.150Z' AS timestamp),
                    'codex', 'runtime', 'turn_delta', 1, 1,
                    '{"usageAccounting":{"path":"runtime","status":"available","historyComplete":true}}'::jsonb, now()
                FROM generate_series(1, ${eventCount}::int) AS n`;
            // Non-personal events must not turn a fully covered personal window into a historical scan.
            await db.usageEvent.create({ data: { accountId: account.id, observedAt: new Date(50), agentId: 'codex',
                source: TEAM_CREDENTIAL_ONLY_USAGE_SOURCES[0], scope: 'turn_delta', totalTokens: 999 } });
            // Bulk fixture insertion must expose its actual cardinality to the
            // planner before measuring the accounting read's row contract.
            await db.$executeRawUnsafe('ANALYZE "UsageEvent"');
            const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 },
                includeActivity: true, includeInsights: false, includeMessageStats: false });
            const capture = async (startMs: number) => {
                const cost = { evidenceRows: 0, bodyRows: 0, bodyMetadataRows: 0 };
                const metadataIndex = 1 + Object.keys(usageEventSelect)
                    .filter(key => key !== 'observedAt' && key !== 'createdAt').indexOf('metadata');
                const request = { ...query, dateRange: { startMs, endMs: 200 } };
                const snapshot = await inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(new Proxy(tx, {
                    get(target, property, receiver) {
                        if (property !== '$queryRaw') return Reflect.get(target, property, receiver);
                        // Observe the real persistent boundary; selection and accounting remain real.
                        return async (...args: unknown[]) => {
                            const rows: unknown = await Reflect.apply(target.$queryRaw, target, args);
                            if (Array.isArray(rows) && rows[0] && Object.hasOwn(rows[0], 'observedAt')) {
                                for (const row of rows) {
                                    if (typeof row !== 'object' || row === null) continue;
                                    const payload: unknown[] | undefined = typeof Reflect.get(row, 'payload') === 'string'
                                        ? JSON.parse(Reflect.get(row, 'payload')) : undefined;
                                    const kind = payload?.[0] ?? Reflect.get(row, 'captureKind');
                                    if (kind === 'body') {
                                        cost.bodyRows++;
                                        if ((payload ? payload[metadataIndex] : Reflect.get(row, 'metadata')) != null) cost.bodyMetadataRows++;
                                    } else if (kind === 'evidence') cost.evidenceRows++;
                                }
                            }
                            return rows;
                        };
                    },
                }) as Tx, account.id, [request]));
                const result = await projectUsageAnalyticsBatch(snapshot, [request], false);
                return { cost, result };
            };
            const covered = await capture(100);
            expect(covered.cost, 'a covering window must not transfer the same event history twice')
                .toEqual({ evidenceRows: 0, bodyRows: eventCount, bodyMetadataRows: eventCount });
            const coveredResult = covered.result.results[0]!;
            if (!('value' in coveredResult)) throw new Error('Covered Usage query failed');
            expect(coveredResult.value.totals.tokens.total).toBe(eventCount);

            await db.usageEvent.create({ data: { accountId: account.id, observedAt: new Date(50), agentId: 'codex',
                source: 'historical', scope: 'turn_delta', inputTokens: 7, totalTokens: 7 } });
            const nativeMetadata = { usageAccounting: { path: 'native', status: 'available',
                historyComplete: true, nativeSessionId: 'required-history' } };
            await db.usageEvent.createMany({ data: [50, 150].map((at, index) => ({
                accountId: account.id, observedAt: new Date(at), agentId: 'codex', source: 'native',
                scope: 'session_cumulative', isCumulative: true,
                inputTokens: index ? 120 : 100, totalTokens: index ? 120 : 100, metadata: nativeMetadata,
            })) });
            const windowed = await capture(100);
            const windowedResult = windowed.result.results[0]!;
            if (!('value' in windowedResult)) throw new Error('Windowed Usage query failed');
            expect(windowedResult.value.totals.tokens.total,
                'native metadata must retain the historical cumulative baseline after body hydration').toBe(eventCount + 20);
            expect(windowedResult.value.coverage?.sources.some(source => source.source === 'historical')).toBe(true);
            expect(windowed.cost, 'one tagged row carries each body or thin evidence without transferring metadata twice')
                .toEqual({ evidenceRows: 1, bodyRows: eventCount + 2, bodyMetadataRows: eventCount + 2 });

            const narrow = await capture(160);
            const narrowResult = narrow.result.results[0]!;
            if (!('value' in narrowResult)) throw new Error('Narrow Usage query failed');
            // No event falls inside the narrow window. An empty measured sum
            // is zero; only an event with an unknown measurement contributes null.
            expect(narrowResult.value.totals.tokens.total).toBe(0);
            expect(narrowResult.value.coverage?.sources).toHaveLength(3);
            expect(narrowResult.value.coverage?.sources).toEqual(expect.arrayContaining([
                expect.objectContaining({ source: 'runtime', eventCount }),
                expect.objectContaining({ source: 'historical', eventCount: 1 }),
                expect.objectContaining({ source: 'native', eventCount: 2 }),
            ]));
            expect(narrow.cost, 'the narrow window transfers one coverage row per source and no bodies')
                .toEqual({ evidenceRows: 3, bodyRows: 0, bodyMetadataRows: 0 });
        } finally {
            await db.account.delete({ where: { id: account.id } });
        }
    });
});
