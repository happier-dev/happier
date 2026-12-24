import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from '@/storage/inTx';
import { expect, it, vi } from 'vitest';

import { decodePackedUsageAccountingRows, readPackedUsageAccountingRows } from './loadUsageAccountingRowsForQuery';
import { usageEventSelect, usageReportSelect } from './loadUsageEventsForQuery';

it('reuses packed row layouts across body and report rows', () => {
    const body = Object.keys(usageEventSelect).filter(key => key !== 'observedAt' && key !== 'createdAt');
    const report = Object.keys(usageReportSelect).filter(key => key !== 'createdAt' && key !== 'updatedAt');
    const now = new Date(7);
    const packed = Array.from({ length: 60 }, (_, index) => {
        const kind = index % 2 === 0 ? 'body' : 'report';
        const fields = kind === 'body' ? body : report;
        const values = fields.map(field => {
            if (field === 'id') return `row-${index}`;
            if (field === 'key') return 'report-key';
            if (field === 'data') return { tokens: { total: 14 } };
            if (field === 'inputTokens') return 14;
            return null;
        });
        return {
            payload: JSON.stringify([kind, ...values]),
            observedAt: kind === 'report' ? null : now,
            createdAt: now,
            reportUpdatedAt: kind === 'report' ? now : null,
        };
    });
    const shapes = vi.spyOn(Object, 'fromEntries');
    let result: ReturnType<ReturnType<typeof decodePackedUsageAccountingRows>['next']>;
    let shapeBuilds: number;
    try {
        result = decodePackedUsageAccountingRows(packed, Infinity).next();
        shapeBuilds = shapes.mock.calls.length;
    } finally {
        shapes.mockRestore();
    }
    if (!result.done) throw new Error('Expected the unsliced accounting result');
    expect(shapeBuilds).toBeLessThanOrEqual(2);
    expect(result.value.map(row => row.id)).toEqual(packed.map((_, index) => `row-${index}`));
    expect(result.value.slice(0, 2)).toMatchObject([
        { captureKind: 'body', inputTokens: 14, observedAt: now },
        { captureKind: 'report', reportKey: 'report-key', reportUpdatedAt: now },
    ]);
});

it('retains exact imported accounting and later retention coverage in one read without transferring ingestion keys', async () => {
    const postgres = new PGlite();
    const eventCount = 128;
    const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } });
    try {
        await postgres.exec('BEGIN READ ONLY');
        const capture = async (externalKeyWidth: number, sessionId?: string) => {
            let statements = 0;
            const tx = {
                $queryRaw: async (sql: Prisma.Sql) => {
                    statements++;
                    // Define the stored fixture as a read-only relation. Exercise the
                    // production PostgreSQL statement and packed decoder unchanged.
                    const eventFields = new Set([...Object.keys(usageEventSelect), 'externalKey']);
                    const columns = [...eventFields].map(field => {
                        const value = ({
                            id: "'native-' || n", agentId: "'codex'", source: "'codex-native-accounting'",
                            sessionId: "CASE WHEN n = 0 THEN 'session-0' WHEN n = 1 THEN 'session-1' ELSE 'session-2' END",
                            observedAt: "CASE WHEN n = 0 THEN TIMESTAMP '1970-01-01 00:00:00.220' ELSE TIMESTAMP '1970-01-01 00:00:00.150' END",
                            createdAt: "TIMESTAMP '1970-01-01 00:00:00.151'",
                            externalKey: "repeat('a', " + externalKeyWidth + ") || n",
                            requestCount: '1', totalTokens: '7', scope: "CASE WHEN n = 0 THEN 'retention_boundary' ELSE 'session_cumulative' END",
                            isCumulative: 'true', currency: "'USD'",
                            metadata: "jsonb_build_object('usageAccounting', jsonb_build_object('path', 'native', 'nativeSessionKey', 'source-' || n))"
                                + " || CASE WHEN n = 0 THEN jsonb_build_object('retentionAffectedSinceMs', 130) ELSE '{}'::jsonb END",
                        } as Record<string, string>)[field] ?? 'NULL::text';
                        return `${value} AS "${field}"`;
                    });
                    const fixture = `"UsageEvent" AS (
                        SELECT 'fixture-account'::text AS "accountId", ${columns.join(', ')}
                        FROM generate_series(0, ${eventCount}) n
                    ), "UsageReport" AS (
                        SELECT NULL::text AS "id", NULL::text AS "accountId", NULL::text AS "sessionId",
                            NULL::text AS "key", NULL::jsonb AS "data", NULL::timestamp AS "createdAt",
                            NULL::timestamp AS "updatedAt" WHERE false
                    ), "UsageAccountingProjection" AS (
                        SELECT NULL::text AS "accountId", NULL::text AS "kind", NULL::text AS "recordKey",
                            NULL::text AS "payload" WHERE false
                    ), "Machine" AS (
                        SELECT NULL::text AS "accountId", NULL::text AS "id", NULL::timestamp AS "revokedAt",
                            NULL::text AS "replacedByMachineId" WHERE false
                    )`;
                    return (await postgres.query(sql.text.replace(/^\s*WITH /, `WITH ${fixture}, `), sql.values)).rows;
                },
            } as unknown as Tx;
            const packed = await readPackedUsageAccountingRows(tx, 'fixture-account', [sessionId === undefined ? request
                : UsageAnalyticsQueryRequestSchema.parse({ ...request, filters: { sessionIds: [sessionId] } })]);
            const decoded = decodePackedUsageAccountingRows(packed, Infinity).next();
            if (!decoded.done) throw new Error('Expected the unsliced accounting result');
            return { rows: decoded.value, statements, bytes: packed.reduce((sum, row) => sum + Buffer.byteLength(row.payload), 0) };
        };
        const shortKey = await capture(16);
        const longKey = await capture(128);
        expect(longKey.statements).toBe(1);
        expect(shortKey.statements).toBe(1);
        const marker = longKey.rows.find(row => row.id === 'native-0');
        expect(marker).toMatchObject({ captureKind: 'body', scope: 'retention_boundary',
            metadata: { retentionAffectedSinceMs: 130 } });
        const bodies = longKey.rows.filter(row => row.id !== 'native-0');
        expect(bodies).toHaveLength(eventCount);
        expect(bodies.every(row => row.captureKind === 'body' && row.totalTokens === 7)).toBe(true);
        expect(longKey.bytes).toBe(shortKey.bytes);
        expect(longKey.rows).toEqual(shortKey.rows);
        const scoped = await capture(16, 'session-0');
        expect(scoped.statements).toBe(1);
        expect(scoped.rows.map(row => row.id)).toEqual(['native-0']);
        const unrelated = await capture(16, 'session-2');
        expect(unrelated.rows.some(row => row.id === 'native-0')).toBe(false);
    } finally {
        await postgres.close();
    }
}, 30_000);
