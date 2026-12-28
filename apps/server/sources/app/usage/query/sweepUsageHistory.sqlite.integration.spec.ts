import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { queryUsageAnalytics } from '../usageQueryService';
import { deleteSessionTree } from '@/app/session/delete/deleteSessionTree';
import { recordLegacyUsageReport } from '../usageWriteService';
import { sweepUsageHistory } from './sweepUsageHistory';
import { UsageHistory } from './usageHistory';

describe('the usage history of a period', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => { harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-usage-history-' }); }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('reads a long period in portions and counts every record once', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        // Twelve records share each instant, so portions end inside of one.
        await db.usageEvent.createMany({ data: Array.from({ length: 3_000 }, (_, index) => ({ accountId,
            observedAt: new Date(1_000_000 + Math.floor(index / 12)), agentId: 'codex', source: 'codex_app_server', scope: 'turn_delta', totalTokens: 1 })) });
        let most = 0;
        const stop = observePrismaRequests(db, { after(request, rows) {
            if (request.model === 'UsageEvent' && Array.isArray(rows)) most = Math.max(most, rows.length);
        } });
        try {
            const { totals } = await queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1_000_000, endMs: 2_000_000 } }));
            expect(totals).toMatchObject({ eventCount: 3_000, tokens: { total: 3_000 } });
        } finally { stop(); }
        expect(most).toBeLessThanOrEqual(1_000);
    });

    it('reads released reports in portions, of long Sessions, of many Sessions and without one, and counts every key once', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessions = Array.from({ length: 1_200 }, (_, index) => `reports-${index}`);
        await db.session.createMany({ data: sessions.map(id => ({ id, accountId, tag: id, encryptionMode: 'plain', metadata: '{}' })) });
        const report = (sessionId: string | null, key: string, at: number, total = 1) => ({ accountId, sessionId, key,
            createdAt: new Date(at), updatedAt: new Date(at), data: { tokens: { total }, cost: { total: 0 } } });
        await db.usageReport.createMany({ data: [
            ...Array.from({ length: 2_500 }, (_, index) => report(sessions[5]!, `long-${index}`, 1_000_000 + index)),
            ...sessions.map((id, index) => report(id, 'only', 1_000_000 + index)),
            ...Array.from({ length: 1_500 }, (_, index) => report(null, `none-${index}`, 1_000_000 + index)),
            // The same key again without a Session: the newest one stands, on whichever side of a portion it is.
            ...Array.from({ length: 1_500 }, (_, index) => report(null, `none-${index}`, 900_000 + index, 100)),
            report(null, 'later', 2_000_000),
        ] });
        let most = 0;
        const stop = observePrismaRequests(db, { after(request, rows) {
            if (request.model === 'UsageReport' && Array.isArray(rows)) most = Math.max(most, rows.length);
        } });
        try {
            const { totals } = await queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 2_000_000 } }));
            expect(totals).toMatchObject({ eventCount: 5_200, tokens: { total: 5_200 } });
        } finally { stop(); }
        expect(most).toBe(1_000);
    });

    it('uses the newest report of a repeated Session-less key before each period ends', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.usageReport.createMany({ data: [1, 2, 3].map(total => ({ accountId, key: 'repeated',
            updatedAt: new Date(total * 100), data: { tokens: { total }, cost: { total: 0 } } })) });
        const queries = [150, 250, 350].map(endMs =>
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs } }));
        const history = new UsageHistory(queries.map(query => ({ query, timeZoneOffsetsMinutes: [0], single: false, modelOrder: false })));
        const native = await sweepUsageHistory(read => inReadSnapshot(read), accountId, queries, history);
        const steps = history.project(native, () => false);
        let next = steps.next();
        while (!next.done) next = steps.next();
        expect(next.value.map(({ totalContributions }) =>
            [...totalContributions].reduce((sum, row) => sum + (row.tokens.total ?? 0), 0))).toEqual([1, 2, 3]);
    });

    it.each(['retained', 'recorded', 'new'])('counts a %s report that is written between any two portions in its old or its new form', async kind => {
        const written = Date.now() - 100_000;
        const seen = new Set<string>();
        for (let writeAfter = 1, reads = Infinity; writeAfter <= reads; writeAfter++) {
            const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
            const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'reported', encryptionMode: 'plain', metadata: '{}' } });
            const record = (total: number) => recordLegacyUsageReport({ accountId, sessionId, key: 'key', tokens: { total }, cost: { total: 0 } });
            // An older release kept only the report. This one also writes records that tell the same.
            if (kind === 'retained') await db.usageReport.create({ data: { accountId, sessionId, key: 'key', data: { tokens: { total: 5 }, cost: { total: 0 } } } });
            if (kind === 'recorded') await record(5);
            await db.usageReport.updateMany({ where: { accountId }, data: { updatedAt: new Date(written) } });
            await db.usageEvent.updateMany({ where: { accountId }, data: { observedAt: new Date(written) } });
            // The records after the report fill a portion of their own.
            await db.usageEvent.createMany({ data: Array.from({ length: 1_100 }, (_, index) => ({ accountId, observedAt: new Date(written + 1 + index),
                agentId: 'codex', source: 'codex_app_server', scope: 'turn_delta', totalTokens: 0 })) });
            const now = kind === 'new' ? 0 : 5;
            // One period ends before the write, the other one after it.
            const queries = [written + 50_000, written + 1_000_000].map(endMs => UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: written - 1_000, endMs } }));
            const history = new UsageHistory(queries.map(query => ({ query, timeZoneOffsetsMinutes: [0], single: false, modelOrder: false })));
            reads = 0;
            await sweepUsageHistory(async read => {
                const rows = await inReadSnapshot(read);
                if (++reads === writeAfter) await record(9);
                return rows;
            }, accountId, queries, history);
            const steps = history.project(undefined, () => false);
            let next = steps.next();
            while (!next.done) next = steps.next();
            const [before, after] = next.value.map(({ totalContributions }) => [...totalContributions].reduce((sum, row) => sum + (row.tokens.total ?? 0), 0));
            expect({ writeAfter, before }).toEqual({ writeAfter, before: now });
            expect([now, 9], `written after read ${writeAfter}`).toContain(after);
            seen.add(String(after));
        }
        // The write really fell on both sides of what tells it.
        expect([...seen].sort()).toEqual([String(kind === 'new' ? 0 : 5), '9']);
    }, 120_000);

    it('keeps an older report without a Session when a deleted Session used the same key later', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'deleted', encryptionMode: 'plain', metadata: '{}' } });
        const at = new Date(Date.now() - 100_000);
        await db.usageReport.create({ data: { accountId, key: 'key', createdAt: at, updatedAt: at, data: { tokens: { total: 5 }, cost: { total: 0 } } } });
        await recordLegacyUsageReport({ accountId, sessionId, key: 'key', tokens: { total: 7 }, cost: { total: 0 } });
        await inTx(tx => deleteSessionTree(tx, { sessionId, sessionUpdatedAt: new Date(), actorAccountId: accountId, reason: 'user_request' }));
        const { totals } = await queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: at.getTime() - 1, endMs: Date.now() + 1_000 } }));
        expect(totals.tokens.total).toBe(12);
    });

    it('names the records of the whole conversation that a report of the period belongs to', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'reported', encryptionMode: 'plain', metadata: '{}' } });
        const record = (at: number, session: string | null) => ({ accountId, sessionId: session, observedAt: new Date(at), agentId: 'codex',
            source: 'codex_app_server', scope: 'turn_delta', totalTokens: 1,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', asOfMs: at, nativeSessionKey: 'a'.repeat(64), inferenceId: String(at).padStart(64, '0') } } });
        // The oldest record does not say yet which Session the conversation became.
        await db.usageEvent.createMany({ data: [record(100, null), record(200, sessionId), record(300, null)] });
        await db.usageReport.create({ data: { accountId, sessionId, key: 'key', data: { tokens: { total: 5 }, cost: { total: 0 } } } });
        const { updatedAt } = await db.usageReport.findFirstOrThrow({ where: { accountId } });
        const { coverage } = await queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs: updatedAt.getTime() - 1_000, endMs: updatedAt.getTime() + 1_000 } }));
        expect(coverage?.sources.find(({ source }) => source === 'codex_app_server')?.eventCount).toBe(3);
    });

    it('uses the later context reading when a joined group straddles a same-millisecond reading', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'ctx', encryptionMode: 'plain', metadata: '{}' } });
        const at = Date.UTC(2026, 10, 20, 12);
        const event = (id: string, modelId: string, atOffset: number, createdOffset: number, contextUsedTokens: number) => ({
            id, accountId, sessionId, modelId, agentId: 'codex', source: 'codex-app-server-token-usage', scope: 'turn_delta',
            observedAt: new Date(at + atOffset), createdAt: new Date(at + createdOffset), contextUsedTokens, contextWindowTokens: 200_000,
            totalTokens: 10, turnId: id,
        });
        await db.usageEvent.createMany({ data: [event('first', 'gpt-5.4', 3000, 3000, 10),
            event('middle', 'gpt-5.3-codex', 3000, 3001, 2000), event('last', 'gpt-5.4', 3000, 3002, 3000)] });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: at, endMs: at + 5000 } });
        const { totals, series } = await queryUsageAnalytics(accountId, request, undefined, false);
        expect.soft(totals.context?.usedTokens).toBe(3_000);
        expect.soft(series?.[0]?.context?.usedTokens).toBe(3_000);
    });

    it.each([2, 20])('loads only the requested Session beside %i sibling reports and events', async siblings => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const createSession = (tag: string) => db.session.create({ data: { accountId, tag, encryptionMode: 'plain', metadata: '{}' } });
        const target = await createSession('target');
        const other = await createSession('other');
        const at = Date.UTC(2026, 10, 20, 12);
        await db.usageEvent.createMany({ data: [
            ...Array.from({ length: siblings }, (_, i) => ({ accountId, sessionId: other.id, observedAt: new Date(at + i),
                agentId: 'codex', source: 'codex-app-server-token-usage', scope: 'turn_delta', totalTokens: 10, turnId: 'other-' + i })),
            { accountId, sessionId: target.id, observedAt: new Date(at + siblings), agentId: 'codex', source: 'codex-app-server-token-usage',
                scope: 'turn_delta', totalTokens: 7, turnId: 'target' },
        ] });
        await db.usageReport.createMany({ data: Array.from({ length: siblings }, (_, i) => ({ accountId, sessionId: other.id,
            key: 'other-' + i, updatedAt: new Date(at + i), data: { tokens: { total: 10 }, cost: { total: 0 } } })) });
        let otherReports = 0;
        let otherEvents = 0;
        const stop = observePrismaRequests(db, { after(request, result) {
            if (!Array.isArray(result)) return;
            for (const row of result) {
                if (row.sessionId !== other.id) continue;
                if (request.model === 'UsageReport' && 'data' in row) otherReports++;
                if (request.model === 'UsageEvent' && 'totalTokens' in row) otherEvents++;
            }
        } });
        try {
            const query = UsageAnalyticsQueryRequestSchema.parse({ filters: { sessionIds: [target.id] } });
            const { totals } = await queryUsageAnalytics(accountId, query, undefined, false);
            expect(totals.tokens.total).toBe(7);
            expect({ otherReports, otherEvents }).toEqual({ otherReports: 0, otherEvents: 0 });
        } finally { stop(); }
    });

    it('loads the Session’s older replay peer and skips a different producer with the same lookup key', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'peer', encryptionMode: 'plain', metadata: '{}' } });
        const row = (id: string, sessionId: string | null, observedAt: number, totalTokens: number, nativeSessionId: string) => ({
            id, accountId, sessionId, totalTokens, inputTokens: totalTokens, observedAt: new Date(observedAt),
            agentId: 'claude', source: 'native', scope: 'session_cumulative', isCumulative: true,
            metadata: { usageAccounting: { path: 'native', status: 'available', nativeSessionId } },
        });
        await db.usageEvent.createMany({ data: [
            row(`${accountId}-older`, null, 100, 5, 'runner-one'),
            row(`${accountId}-unrelated`, null, 110, 30, 'runnerone'),
            row(`${accountId}-current`, sessionId, 200, 12, 'runner-one'),
        ] });
        const bodies: string[] = [];
        const stop = observePrismaRequests(db, { after(request, result) {
            if (request.model !== 'UsageEvent' || !Array.isArray(result)) return;
            for (const row of result) if ('totalTokens' in row) bodies.push(row.id);
        } });
        try {
            const query = UsageAnalyticsQueryRequestSchema.parse({
                dateRange: { startMs: 150, endMs: 250 }, filters: { sessionIds: [sessionId] },
            });
            const { totals } = await queryUsageAnalytics(accountId, query, undefined, false);
            expect(totals.tokens.total).toBe(7);
            expect(bodies.sort()).toEqual([`${accountId}-current`, `${accountId}-older`]);
        } finally { stop(); }
    });

});
