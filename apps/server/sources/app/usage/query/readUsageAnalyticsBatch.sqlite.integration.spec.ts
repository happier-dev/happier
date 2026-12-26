import { assertUsageMessageCountReadCost } from './usageReadCost.testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prismaClientConstruction';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { captureUsageAnalyticsBatch, captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';
import { startUsageAnalyticsBatch } from './queryUsageAnalyticsBatch';

describe('SQLite usage accounting batch capture', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-usage-batch-capture-' });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('keeps narrow publication reads scoped per range and preserves broad results', () => assertUsageMessageCountReadCost('sqlite'));

    it('keeps bounded SQLite reads flat as unrelated history grows', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const seed = (first: number, last: number, observedAt: number, source: string) => db.$executeRaw`
            WITH RECURSIVE n(i) AS (SELECT ${first} UNION ALL SELECT i+1 FROM n WHERE i < ${last})
            INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "createdAt", "updatedAt", "agentId", "source", "scope",
                "inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens")
            SELECT ${account.id} || '-' || i, ${account.id}, ${observedAt}, ${observedAt}, ${observedAt}, 'codex', ${source},
                'turn_delta', 1, 0, 0, 0, 0, 1 FROM n`;
        await seed(1, 49_000, 50, 'old-runtime');
        await seed(146_732, 146_732, 150, 'runtime');
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } });
        let reads = 0;
        let events = 0;
        const stop = observePrismaRequests(db, { after(request, rows) {
            if (request.model !== 'UsageEvent' || request.action !== 'findMany' || !Array.isArray(rows)) return;
            reads++;
            events += rows.length;
        } });
        try {
            const read = async () => {
                reads = events = 0;
                const capture = await db.$transaction(tx => captureUsageAnalyticsBatchInTx(tx, account.id, [query]));
                const { results: [result] } = await projectUsageAnalyticsBatch(capture, [query], false);
                if (!result || !('value' in result)) throw new Error('Expected bounded accounting');
                return { reads, events, sources: result.value.coverage?.sources, tokens: result.value.totals.tokens.total };
            };
            const before = await read();
            await seed(49_001, 146_731, 50, 'old-runtime');
            const after = await read();
            console.info(JSON.stringify({ kind: 'usage-range-sqlite', before, after }));
            expect(after).toEqual(before);
            expect(after.events).toBe(1);
            expect(after.tokens).toBe(1);
            expect(after.sources).toEqual([expect.objectContaining({ source: 'runtime', eventCount: 1 })]);
        } finally {
            stop();
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('reads a whole period once, and only the admitted rows by identity for Session-scoped reads', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const url = process.env.DATABASE_URL;
        if (!url) throw new Error('SQLite harness did not supply its scratch database');
        const client = await createDbMaintenanceClient('sqlite', url, { log: [{ emit: 'event', level: 'query' }] });
        const statements: Array<{ query: string; params: string }> = [];
        onDbClientQuery(client, event => {
            if (event.query.startsWith('SELECT') && event.query.includes('UsageEvent')) statements.push(event);
        });
        try {
            const sessions = await Promise.all(['first', 'second'].map(tag => db.session.create({
                data: { accountId: account.id, tag, encryptionMode: 'plain', metadata: '{}' }, select: { id: true },
            })));
            const rows = Array.from({ length: 1_200 }, (_, index) => ({
                id: `${account.id}-${index}`, accountId: account.id, observedAt: new Date(10_000 + index),
                sessionId: sessions[index % 2]!.id, agentId: 'codex', source: 'runtime', scope: 'turn_delta',
                modelId: 'gpt-5.2', inputTokens: 1, totalTokens: 1,
                reportedCostUsd: (index % 10 + 1) / 100, currency: 'USD', costSource: 'provider_reported',
            }));
            await db.usageEvent.createMany({ data: rows });
            const run = async (sessionIds?: string[]) => {
                statements.length = 0;
                const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 10_000, endMs: 11_200 }, includeSeries: false,
                    filters: sessionIds ? { sessionIds } : undefined });
                const queries = [query, { ...query, includeSeries: true }, { ...query, breakdowns: ['agent'] }]
                    .map(value => UsageAnalyticsQueryRequestSchema.parse(value));
                const batch = await client.$transaction(tx => captureUsageAnalyticsBatchInTx(tx, account.id, queries));
                const snapshot = batch.snapshots.get(getUsageAnalyticsQueryRequestKey(query));
                const bodies = statements.filter(statement => statement.query.includes('inputTokens'));
                const evidenceReads = statements.length - bodies.length;
                const explain = await Promise.all(bodies.map(async statement => {
                    const params: unknown = JSON.parse(statement.params);
                    if (!Array.isArray(params)) throw new Error('Expected SQLite statement bind array');
                    const plan = await client.$queryRawUnsafe<Array<{ detail: string }>>(`EXPLAIN QUERY PLAN ${statement.query}`, ...params);
                    return plan.map(step => step.detail);
                }));
                console.info(JSON.stringify({ kind: 'usage-accounting-batch-capture', bodyRows: snapshot?.rows.length,
                    bodyReads: bodies.length, evidenceReads, explain }));
                const projected = await projectUsageAnalyticsBatch(batch, queries, false);
                const values = projected.results.map(result => {
                    if (!('value' in result)) throw new Error(`Usage projection failed: ${result.error}`);
                    return result.value;
                });
                const expected = sessionIds ? rows.length / sessions.length : rows.length;
                expect(values.map(value => value.totals.tokens.total)).toEqual([expected, expected, expected]);
                expect(values[1]?.series).toEqual(expect.arrayContaining([expect.objectContaining({ tokens: expect.objectContaining({ total: expected }) })]));
                expect(values[2]?.breakdowns?.agent).toEqual([expect.objectContaining({ key: 'codex',
                    tokens: expect.objectContaining({ total: expected }) })]);
                const input = UsageAnalyticsQueryBatchRequestSchema.parse({
                    queries: [query], contributionQueries: [query], sessionQueries: [query],
                });
                const single = new Set([getUsageAnalyticsQueryRequestKey(query)]);
                const previous = await captureUsageAnalyticsBatch(account.id, [query], undefined, single);
                const rich = await projectUsageAnalyticsBatch(previous, [query], true, true, undefined, input);
                const reference = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(rich, input, true));
                const running = startUsageAnalyticsBatch(account.id, input, input.queries, () => false);
                const delivered = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(await running.result,
                    input, true, undefined, running.pageSources));
                expect(JSON.parse(JSON.stringify(delivered))).toEqual(JSON.parse(JSON.stringify(reference)));
                return { snapshot, bodies, evidenceReads, explain };
            };
            const all = await run();
            expect(all.snapshot?.rows.map(row => row.id)).toEqual(rows.map(row => row.id));
            // The period's rows are read whole; the other reads find older rows only.
            expect(all.evidenceReads).toBe(3);
            expect(all.bodies).toHaveLength(1);
            expect(all.explain.flat().join(' ')).toMatch(/UsageEvent.*observedAt[<>]/u);

            const filtered = await run([sessions[0]!.id]);
            expect(filtered.snapshot?.rows.map(row => row.id)).toEqual(rows.filter(row => row.sessionId === sessions[0]!.id).map(row => row.id));
            expect(filtered.evidenceReads).toBe(4);
            expect(filtered.bodies).toHaveLength(1);
            expect(filtered.bodies[0]?.query).toMatch(/\bid["\x60]\s+IN\s*\(/u);
        } finally {
            await client.$disconnect();
        }
    });
});
