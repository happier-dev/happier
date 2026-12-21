import { assertUsageMessageCountReadCost } from './usageReadCost.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '../usageSourceClassifier';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';
import { captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';
import { usageEventSelect } from './loadUsageEventsForQuery';

type UsageEventPlanNodeSummary = {
    nodeType: string;
    indexName?: string;
    indexCond?: string;
    actualRows: number;
    rowsRemovedByFilter: number;
    actualLoops: number;
    visits: number;
    sharedHitBlocks: number;
    sharedReadBlocks: number;
};

function countEventVisits(plan: unknown): number {
    if (typeof plan !== 'object' || plan === null) return 0;
    const visits = Reflect.get(plan, 'Relation Name') === 'UsageEvent'
        ? (Number(Reflect.get(plan, 'Actual Rows')) + Number(Reflect.get(plan, 'Rows Removed by Filter') ?? 0))
            * Number(Reflect.get(plan, 'Actual Loops')) : 0;
    return visits + Object.values(plan).reduce<number>((sum, child) => sum + countEventVisits(child), 0);
}

function summarizeUsageEventPlan(explain: ReadonlyArray<{ 'QUERY PLAN': unknown }>): {
    executionTimeMs: number | null;
    visits: number;
    scans: UsageEventPlanNodeSummary[];
} {
    const scans: UsageEventPlanNodeSummary[] = [];
    const collect = (node: unknown): void => {
        if (Array.isArray(node)) {
            for (const item of node) collect(item);
            return;
        }
        if (typeof node !== 'object' || node === null) return;
        if (Reflect.get(node, 'Relation Name') === 'UsageEvent') {
            const actualRows = Number(Reflect.get(node, 'Actual Rows') ?? 0);
            const rowsRemovedByFilter = Number(Reflect.get(node, 'Rows Removed by Filter') ?? 0);
            const actualLoops = Number(Reflect.get(node, 'Actual Loops') ?? 0);
            const indexName = Reflect.get(node, 'Index Name');
            const indexCond = Reflect.get(node, 'Index Cond');
            scans.push({
                nodeType: String(Reflect.get(node, 'Node Type') ?? 'unknown'),
                ...(typeof indexName === 'string' ? { indexName } : {}),
                ...(typeof indexCond === 'string' ? { indexCond } : {}),
                actualRows,
                rowsRemovedByFilter,
                actualLoops,
                visits: (actualRows + rowsRemovedByFilter) * actualLoops,
                sharedHitBlocks: Number(Reflect.get(node, 'Shared Hit Blocks') ?? 0),
                sharedReadBlocks: Number(Reflect.get(node, 'Shared Read Blocks') ?? 0),
            });
        }
        for (const child of Object.values(node)) collect(child);
    };
    collect(explain);
    const root = Array.isArray(explain[0]?.['QUERY PLAN']) ? explain[0]['QUERY PLAN'][0] : undefined;
    const rawTime = root && typeof root === 'object' ? Reflect.get(root, 'Execution Time') : undefined;
    const executionTimeMs = typeof rawTime === 'number' ? rawTime : null;
    return {
        executionTimeMs,
        visits: countEventVisits(explain),
        scans,
    };
}

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Usage batch capture read cost on PostgreSQL', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL)
            throw new Error('Requires the disposable PostgreSQL DB-contract owner');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(shutdownDbClient);

    it('keeps narrow publication reads scoped per range and preserves broad results', () => assertUsageMessageCountReadCost('postgres'));
    it('keeps coverage and storage reads scoped to the requested 30-day window', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        try {
            const query = UsageAnalyticsQueryRequestSchema.parse({
                dateRange: { startMs: Date.UTC(2026, 0, 1), endMs: Date.UTC(2026, 0, 31) },
            });
            const seed = async (start: number, end: number, outside: boolean) => db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
                    "inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "metadata", "updatedAt")
                SELECT ${account.id} || '-' || n, ${account.id},
                    CASE WHEN ${outside} THEN timestamp '2025-11-01' + n * interval '1 second'
                    ELSE timestamp '2026-01-01' + n * interval '1 second' END,
                    'codex', 'runtime', 'turn_delta', 1, 0, 0, 0, 0, 1,
                    jsonb_build_object('usageAccounting',
                        CASE WHEN ${outside} THEN '{"path":"runtime","status":"partial","historyComplete":false}'::jsonb
                        ELSE '{"path":"runtime","status":"available","historyComplete":true}'::jsonb END,
                        'diagnostics', repeat('d', 512), 'eventKey', n), now()
                FROM generate_series(${start}::int, ${end}::int) AS n`;
            await seed(1, 49000, true);
            await seed(146732, 147731, false);
            const read = async () => {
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
                const explain = await db.$queryRaw<Array<{ 'QUERY PLAN': unknown }>>(prismaRuntime.sql`
                    EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`);
                const visits = countEventVisits(explain);
                const { results: [result] } = await projectUsageAnalyticsBatch(snapshot, [query], false);
                if (!result || !('value' in result)) throw new Error('Usage query failed');
                return { result, counts, visits };
            };
            const small = await read();
            await seed(49001, 146731, true);
            const large = await read();
            const { result, counts } = large;
            console.info(JSON.stringify({ kind: 'usage-range-postgres', small: small.visits, large: large.visits, ...counts }));
            expect(large.visits).toBe(small.visits);
            expect(large.visits).toBe(1000);
            expect(result.value.totals.tokens.total).toBe(1000);
            expect(result.value.coverage?.sources).toEqual([
                expect.objectContaining({ source: 'runtime', status: 'available', eventCount: 1000 }),
            ]);
            expect(result.value.coverage?.range.complete).toBe(true);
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
            expect(counts.rows).toBe(1000);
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
            expect(windowedResult.value.coverage?.sources.some(source => source.source === 'historical')).toBe(false);
            expect(windowedResult.value.coverage?.sources.find(source => source.source === 'native')?.eventCount).toBe(2);
            expect(windowed.cost, 'one tagged row carries each replay body')
                .toEqual({ evidenceRows: 0, bodyRows: eventCount + 2, bodyMetadataRows: eventCount + 2 });

            await db.usageEvent.createMany({ data: [70, 80, 90].map((at, index) => ({
                accountId: account.id, observedAt: new Date(at), agentId: 'codex', source: 'native',
                scope: 'session_cumulative', isCumulative: true, inputTokens: 105 + index * 5,
                totalTokens: 105 + index * 5, metadata: nativeMetadata,
            })) });
            const grown = await capture(100);
            const grownResult = grown.result.results[0]!;
            if (!('value' in grownResult)) throw new Error('Replay query failed');
            expect(grownResult.value.totals.tokens.total).toBe(eventCount + 5);
            expect(grownResult.value.coverage?.sources.find(source => source.source === 'native')?.eventCount).toBe(5);
            expect(grown.cost.bodyRows).toBe(eventCount + 5);

            const narrow = await capture(160);
            const narrowResult = narrow.result.results[0]!;
            if (!('value' in narrowResult)) throw new Error('Narrow Usage query failed');
            // No event falls inside the narrow window. An empty measured sum
            // is zero; only an event with an unknown measurement contributes null.
            expect(narrowResult.value.totals.tokens.total).toBe(0);
            expect(narrowResult.value.coverage?.sources).toEqual([]);
            expect(narrow.cost).toEqual({ evidenceRows: 0, bodyRows: 0, bodyMetadataRows: 0 });
        } finally {
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('keeps past-window retention_boundary lookups flat as post-window UsageEvent rows grow from 25k to 100k', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const retentionId = `${account.id}-retention-boundary`;
        try {
            const query = UsageAnalyticsQueryRequestSchema.parse({
                dateRange: { startMs: Date.UTC(2026, 0, 1), endMs: Date.UTC(2026, 0, 31) },
            });
            await db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
                    "inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "metadata", "updatedAt")
                SELECT ${account.id} || '-window-' || n, ${account.id},
                    timestamp '2026-01-01' + n * interval '1 second',
                    'codex', 'runtime', 'turn_delta', 1, 0, 0, 0, 0, 1,
                    '{"usageAccounting":{"path":"runtime","status":"available","historyComplete":true}}'::jsonb, now()
                FROM generate_series(1, 1000) AS n`;
            await db.usageEvent.create({
                data: {
                    id: retentionId,
                    accountId: account.id,
                    observedAt: new Date(Date.UTC(2026, 1, 15)),
                    agentId: 'codex',
                    source: 'codex-native',
                    scope: usageRetentionBoundaryScope,
                    totalTokens: 0,
                    metadata: { retentionAffectedSinceMs: Date.UTC(2026, 0, 15) },
                },
            });
            const seedPostWindow = (start: number, end: number) => db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
                    "inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "metadata", "updatedAt")
                SELECT ${account.id} || '-post-' || n, ${account.id},
                    timestamp '2026-02-01' + n * interval '1 second',
                    'codex', 'runtime', 'turn_delta', 1, 0, 0, 0, 0, 1,
                    jsonb_build_object('usageAccounting', '{"path":"runtime","status":"available","historyComplete":true}'::jsonb,
                        'diagnostics', repeat('p', 256), 'eventKey', n), now()
                FROM generate_series(${start}::int, ${end}::int) AS n`;
            const read = async () => {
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
                const capturedIds = ([...snapshot.snapshots.values()][0]?.rows ?? []).map(row => row.id).sort();
                const explain = await db.$queryRaw<Array<{ 'QUERY PLAN': unknown }>>(prismaRuntime.sql`
                    EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`);
                const plan = summarizeUsageEventPlan(explain);
                const { results: [result] } = await projectUsageAnalyticsBatch(snapshot, [query], false);
                if (!result || !('value' in result)) throw new Error('Usage query failed');
                return { result, counts, capturedIds, visits: plan.visits, plan };
            };

            await seedPostWindow(1, 25_000);
            const small = await read();
            await seedPostWindow(25_001, 100_000);
            const large = await read();

            console.info(JSON.stringify({
                kind: 'usage-retention-boundary-postgres',
                small: small.plan,
                large: large.plan,
                counts: large.counts,
            }));
            expect(large.counts.statements).toBe(1);
            expect(large.counts.rows).toBe(1_001);
            expect(large.capturedIds).toContain(retentionId);
            expect(large.capturedIds).toEqual(small.capturedIds);
            expect(large.result.value.totals.tokens.total).toBe(1_000);
            expect(large.visits).toBeLessThanOrEqual(small.visits + 10);
        } finally {
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('keeps native-identity, producer-key and legacy string overlap lookups flat as prior UsageEvent rows grow from 25k to 100k', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const matchingPriorObjectId = `${account.id}-prior-match-object`;
        const matchingPriorLegacyStringId = `${account.id}-prior-match-legacy-string`;
        const windowKey0 = `${'a'.repeat(60)}0000`;
        try {
            const query = UsageAnalyticsQueryRequestSchema.parse({
                dateRange: { startMs: Date.UTC(2026, 0, 1), endMs: Date.UTC(2026, 0, 31) },
            });
            await db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
                    "inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "metadata", "updatedAt")
                SELECT ${account.id} || '-window-' || n, ${account.id},
                    timestamp '2026-01-01' + n * interval '1 second',
                    'codex', 'codex-native', 'turn_delta', 1, 0, 0, 0, 0, 1,
                    jsonb_build_object(
                        'accountingSubject', jsonb_build_object(
                            'kind', 'native',
                            'machineId', 'machine-active',
                            'agent', jsonb_build_object('pluginId', 'happier.agent.codex', 'localId', 'codex'),
                            'sourceRootKey', 'root-active',
                            'nativeSessionKey', 'window-thread-' || (n % 20)
                        ),
                        'usageAccounting', CASE
                            WHEN (n % 2) = 0 THEN jsonb_build_object(
                                'path', 'native',
                                'status', 'available',
                                'historyComplete', true,
                                'nativeSessionKey', repeat('a', 60) || lpad((n % 20)::text, 4, '0')
                            )
                            ELSE jsonb_build_object(
                                'path', 'native',
                                'status', 'available',
                                'historyComplete', true,
                                'nativeSessionId', 'window-prod-' || (n % 20)
                            )
                        END
                    ), now()
                FROM generate_series(1, 1000) AS n`;
            await db.usageEvent.createMany({
                data: [
                    {
                        id: matchingPriorObjectId,
                        accountId: account.id,
                        observedAt: new Date(Date.UTC(2025, 11, 15)),
                        agentId: 'codex',
                        source: 'codex-native',
                        scope: 'turn_delta',
                        inputTokens: 7,
                        totalTokens: 7,
                        metadata: {
                            accountingSubject: {
                                kind: 'native',
                                machineId: 'machine-active',
                                agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                                sourceRootKey: 'root-active',
                                nativeSessionKey: 'window-thread-0',
                            },
                            usageAccounting: {
                                path: 'native',
                                status: 'available',
                                historyComplete: true,
                                nativeSessionKey: windowKey0,
                            },
                        },
                    },
                    {
                        id: matchingPriorLegacyStringId,
                        accountId: account.id,
                        observedAt: new Date(Date.UTC(2025, 11, 16)),
                        agentId: 'codex',
                        source: 'codex-native',
                        scope: 'turn_delta',
                        inputTokens: 13,
                        totalTokens: 13,
                        metadata: JSON.stringify({
                            usageAccounting: {
                                path: 'native',
                                status: 'available',
                                historyComplete: true,
                                nativeSessionId: 'window_prod_1',
                            },
                        }),
                    },
                ],
            });
            const seedPriorNoise = (start: number, end: number) => db.$executeRaw`
                INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
                    "inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "metadata", "updatedAt")
                SELECT ${account.id} || '-prior-noise-' || n, ${account.id},
                    timestamp '2025-11-01' + n * interval '1 second',
                    'codex', 'codex-native', 'turn_delta', 1, 0, 0, 0, 0, 1,
                    jsonb_build_object(
                        'accountingSubject', jsonb_build_object(
                            'kind', 'native',
                            'machineId', 'machine-prior',
                            'agent', jsonb_build_object('pluginId', 'happier.agent.codex', 'localId', 'codex'),
                            'sourceRootKey', 'root-0-prior',
                            'nativeSessionKey', 'aaa-prior-thread-' || (n / 10)
                        ),
                        'usageAccounting', CASE
                            WHEN (n % 2) = 0 THEN jsonb_build_object(
                                'path', 'native',
                                'status', 'available',
                                'historyComplete', true,
                                'nativeSessionKey', repeat('b', 56) || lpad((n / 10)::text, 8, '0')
                            )
                            ELSE jsonb_build_object(
                                'path', 'native',
                                'status', 'available',
                                'historyComplete', true,
                                'nativeSessionId', 'prior-prod-' || (n / 10)
                            )
                        END,
                        'diagnostics', repeat('n', 256)
                    ), now()
                FROM generate_series(${start}::int, ${end}::int) AS n`;
            const read = async () => {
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
                const capturedIds = ([...snapshot.snapshots.values()][0]?.rows ?? []).map(row => row.id).sort();
                const explain = await db.$queryRaw<Array<{ 'QUERY PLAN': unknown }>>(prismaRuntime.sql`
                    EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`);
                const plan = summarizeUsageEventPlan(explain);
                const { results: [result] } = await projectUsageAnalyticsBatch(snapshot, [query], false);
                if (!result || !('value' in result)) throw new Error('Usage query failed');
                return { result, counts, capturedIds, visits: plan.visits, plan };
            };

            await seedPriorNoise(1, 25_000);
            const small = await read();
            await seedPriorNoise(25_001, 100_000);
            const large = await read();

            console.info(JSON.stringify({
                kind: 'usage-native-overlap-postgres',
                small: small.plan,
                large: large.plan,
                counts: large.counts,
            }));
            expect(large.counts.statements).toBe(1);
            expect(large.counts.rows).toBe(1_002);
            expect(large.capturedIds).toHaveLength(1_002);
            expect(large.capturedIds).toContain(matchingPriorObjectId);
            expect(large.capturedIds).toContain(matchingPriorLegacyStringId);
            expect(large.capturedIds.some(id => id.startsWith(`${account.id}-prior-noise-`))).toBe(false);
            expect(large.capturedIds).toEqual(small.capturedIds);
            expect(large.result.value.totals.tokens.total).toBe(1_000);
            expect(large.visits).toBeLessThanOrEqual(small.visits + 10);
        } finally {
            await db.account.delete({ where: { id: account.id } });
        }
    });
});
