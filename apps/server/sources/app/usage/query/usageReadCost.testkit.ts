import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';

import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { noteUsageWritten } from '../counted/noteUsageWritten';
import { settleUsageCount } from '../counted/usageCount';
import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prismaClientConstruction';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';

export async function assertColdUsageSessionEvidenceReadCost() {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const other = await db.account.create({ data: { encryptionMode: 'plain' } });
    const make = (accountId: string, at: number) => ({
        accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        createdAt: new Date(at), updatedAt: new Date(at), lastActiveAt: new Date(at),
    });
    const { id } = await db.session.create({ data: make(owner.id, 250) });
    const shared = await db.session.create({ data: make(other.id, 250) });
    await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: shared.id,
        accountId: owner.id, createdByAccountId: other.id, accessLevel: 'view' } });
    await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
        let statements = 0;
        let sessionRows = 0;
        const stop = observePrismaRequests(db, { after(request, rows) {
            if (request.model === 'Session' || request.action === 'queryRaw') statements++;
            if (request.model === 'Session' && Array.isArray(rows)) sessionRows += rows.length;
        } });
        try {
            const read = async () => {
                statements = sessionRows = 0;
                const response = await app.inject({ method: 'POST', url: '/v2/usage/session-evidence',
                    headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { nowMs: 400, requests: [{ query: normalizeUsageQuery({
                        period: { startMs: 200, endMs: 400 }, includeWorkEvidence: false,
                    }) }] } });
                expect(response.statusCode).toBe(200);
                expect(response.json().requests[0].sessionIds.sort()).toEqual([id, shared.id].sort());
                return { statements, sessionRows };
            };
            const before = await read();
            await db.session.createMany({ data: [
                ...Array.from({ length: 1_100 }, () => make(owner.id, 10)),
                ...Array.from({ length: 10 }, () => make(other.id, 250)),
            ] });
            const padded = await read();
            console.info(JSON.stringify({ boundary: 'cold-usage-session-evidence', before, padded }));
            expect(before.statements).toBeGreaterThan(0);
            expect(padded.statements).toBeLessThanOrEqual(before.statements);
            expect(padded.sessionRows).toBe(before.sessionRows);
        } finally { stop(); }
    });
}

export async function assertUsageMessageCountReadCost(provider: 'sqlite' | 'postgres') {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('Test harness did not supply its scratch database');
    const client = await createDbMaintenanceClient(provider, url, { log: [{ emit: 'event', level: 'query' }] });
    let publicationReads = 0;
    let messageReads = 0;
    let messagePublicationJoins = 0;
    onDbClientQuery(client, ({ query }) => {
        if (query.startsWith('SELECT') && query.includes('acceptedThroughServerSeq')) publicationReads++;
        if (query.startsWith('SELECT') && query.includes('GROUP BY') && query.includes('SessionMessage')) {
            messageReads++;
            if (/\bJOIN\s+(?:"[^"]+"\.)?"Session"(?=\s|$)/i.test(query)) messagePublicationJoins++;
        }
    });
    const seed = async (ids: string[]) => {
        await db.session.createMany({ data: ids.map(id => ({ id, accountId: account.id, tag: id,
            encryptionMode: 'plain', metadata: '{}', seq: 2,
            currentStorageState: 'server_partial', acceptedThroughServerSeq: 1 })) });
        await db.$transaction(async tx => {
            const rows = ids.map(sessionId => ({
                id: randomUUID(), accountId: account.id, sessionId, observedAt: new Date(150), agentId: 'codex',
                source: 'codex_app_server', scope: 'turn_delta', totalTokens: 1,
            }));
            await tx.usageEvent.createMany({ data: rows });
            await noteUsageWritten(tx, account.id, rows);
        });
        await settleUsageCount(account.id);
        await db.sessionMessage.createMany({ data: ids.flatMap(sessionId => [1, 2].map(seq => ({
            sessionId, seq, content: { t: 'plain', v: {} }, createdAt: new Date(175),
        }))) });
    };
    const sessionId = account.id + '-named';
    const narrow = UsageAnalyticsQueryRequestSchema.parse({ includeMessageStats: true,
        dateRange: { startMs: 100, endMs: 200 }, filters: { sessionIds: [sessionId] } });
    const overlapping = { ...narrow, dateRange: { startMs: 140, endMs: 210 } };
    const outsideEvidence = { ...narrow, dateRange: { startMs: 165, endMs: 210 } };
    const broad = { ...narrow, filters: { sessionIds: [] } };
    const capture = async (queries: typeof narrow[]) => {
        publicationReads = messageReads = messagePublicationJoins = 0;
        const snapshot = await client.$transaction(tx => captureUsageAnalyticsBatchInTx(tx, account.id, queries));
        const stats = { publicationReads, messageReads, messagePublicationJoins };
        const counts = queries.map(query => snapshot.snapshots.get(getUsageAnalyticsQueryRequestKey(query))?.messageCountsBySession);
        const { results } = await projectUsageAnalyticsBatch(snapshot, queries, false);
        const messageStats = results.map(result => {
            if (!('value' in result)) throw new Error('Usage message-count projection failed');
            return result.value.messageStats;
        });
        return { counts, results, messageStats, stats };
    };
    try {
        await seed([sessionId]);
        const before = await capture([narrow, overlapping, outsideEvidence]);
        const unrelated = Array.from({ length: 510 }, (_, index) => account.id + '-other-' + index);
        await seed(unrelated);
        const after = await capture([narrow, overlapping, outsideEvidence]);
        expect(after.messageStats).toEqual(before.messageStats);
        console.info(JSON.stringify({ boundary: 'usage-message-counts', provider, before: before.stats, after: after.stats }));
        const expected = new Map([[sessionId, 1]]);
        expect(after.counts).toEqual([expected, expected, new Map()]);
        expect(after.messageStats.map(stats => stats?.messageCount)).toEqual([1, 1, 0]);
        expect(after.stats).toEqual({ publicationReads: 2, messageReads: 2, messagePublicationJoins: 0 });
        expect(after.stats).toEqual(before.stats);
        const mixed = await capture([narrow, overlapping, outsideEvidence, broad]);
        const broadOnly = await capture([broad]);
        expect(mixed.results).toEqual([...after.results, ...broadOnly.results]);
        expect(mixed.counts.at(-1)?.size).toBe(1 + unrelated.length);
        if (provider === 'postgres') {
            expect(broadOnly.stats.messageReads, 'PostgreSQL counts all published sessions in one statement').toBe(1);
        }
    } finally {
        await client.$disconnect();
    }
}
