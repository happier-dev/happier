import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { queryUsageAnalytics } from '../usageQueryService';
import { noteUsageWritten } from '../counted/noteUsageWritten';
import { settleUsageCount } from '../counted/usageCount';
import { discoverFirstUsageCountPage, initializeUsageCount } from '../counted/usageCountProgress';
import { assertUsageMessageCountReadCost } from './usageReadCost.testkit';

const mysql = process.env.HAPPIER_DB_PROVIDER === 'mysql';

beforeAll(async () => {
    const disposableUrl = mysql ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !disposableUrl || process.env.DATABASE_URL !== disposableUrl) {
        throw new Error('Requires the disposable DB-contract container');
    }
    if (mysql) await initDbMysql();
    else initDbPostgres();
    await db.$connect();
});
afterAll(shutdownDbClient);

it('reads grouped counted money, clock offsets, evidence, and ordered Insights through the normal query', async () => {
    const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    try {
        const first = Date.parse('2026-09-10T23:15:00Z');
        const { id: sessionId } = await db.session.create({
            data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 1 },
        });
        const { id: parallelSessionId } = await db.session.create({
            data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 1 },
        });
        const rows = ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'gpt-5-mini'].map((modelId, index) => {
            const observedAt = new Date(first + index * 900_000);
            return {
                id: randomUUID(), accountId, sessionId, observedAt, createdAt: observedAt, agentId: 'codex', source: 'runtime',
                scope: 'turn_delta', turnId: 'turn-' + index, modelId, inputTokens: index === 0 ? null : index + 1,
                outputTokens: 0, totalTokens: index + 1, reportedCostUsd: (index + 1) / 10, currency: 'USD',
                costSource: 'provider_reported', contextUsedTokens: 20 + index, contextWindowTokens: 100,
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: observedAt.getTime() } },
            };
        });
        const parallelRows = rows.map((row, index) => {
            const observedAt = new Date(row.observedAt.getTime() + 500);
            return { ...row, id: randomUUID(), sessionId: parallelSessionId, observedAt, createdAt: observedAt,
                modelId: 'gpt-5.2', turnId: 'parallel-' + index };
        });
        const allRows = [...rows, ...parallelRows];
        await db.$transaction(async tx => {
            await tx.usageEvent.createMany({ data: allRows });
            await noteUsageWritten(tx, accountId, allRows);
        });
        await db.sessionMessage.create({ data: { sessionId, seq: 1, content: { t: 'plain', v: {} }, createdAt: new Date(first) } });
        const request = UsageAnalyticsQueryRequestSchema.parse({
            filters: { sessionIds: [sessionId] }, includeSeries: true, includeInsights: true, includeMessageStats: true,
            breakdowns: ['model'], timeZoneOffsetMinutes: 45,
            dateRange: { startMs: first, endMs: first + 3 * 900_000 },
        });
        await settleUsageCount(accountId, [sessionId]);
        const pending = await queryUsageAnalytics(accountId, request);
        expect(pending.coverage?.reasons).toContain('incomplete_history');
        expect(pending.coverage?.range.complete).toBe(false);
        await initializeUsageCount();
        while (await discoverFirstUsageCountPage()) { /* Drain discovery. */ }
        await settleUsageCount(accountId);
        const result = await queryUsageAnalytics(accountId, request);
        expect(result.totals).toMatchObject({ eventCount: 3, tokens: { total: 6, input: 5, output: 0 }, cost: { reportedUsd: 0.6 } });
        expect(result.coverage?.sources).toMatchObject([{ source: 'runtime', path: 'runtime', status: 'available', eventCount: 3,
            historyComplete: true, asOfMs: rows[2]!.observedAt.getTime() }]);
        expect(result.coverage?.reasons).not.toContain('incomplete_history');
        expect(result.series?.map(bucket => bucket.tokens.total)).toEqual([6]);
        expect(result.messageStats).toEqual({ sessionCount: 1, messageCount: 1 });
        expect(result.insights?.favoriteModelChangeCount).toBe(1);
        expect(result.contributions?.map(contribution => contribution.tokens.total)).toEqual([1, 2, 3]);
        const both = await queryUsageAnalytics(accountId, { ...request, filters: undefined });
        expect(both.totals).toMatchObject({ eventCount: 6, tokens: { total: 12 }, cost: { reportedUsd: 1.2 } });
        expect(both.series?.map(bucket => bucket.tokens.total)).toEqual([12]);
        // The parallel Session keeps its model. Interleaving conversations does not switch either model.
        expect(both.insights?.favoriteModelChangeCount).toBe(1);
        const empty = await queryUsageAnalytics(accountId, { ...request, filters: { sessionIds: ['unknown'] } });
        expect(empty.totals.eventCount).toBe(0);
    } finally {
        await db.$transaction([
            db.sessionMessage.deleteMany({ where: { session: { accountId } } }),
            db.session.deleteMany({ where: { accountId } }),
            db.account.delete({ where: { id: accountId } }),
        ]);
    }
});

if (!mysql) it('queries published messages only for the counted Sessions in each range', () => assertUsageMessageCountReadCost('postgres'));
