import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageAnalyticsQueryBatchResponseSchema, type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests, pauseSqliteRequest } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountUsageRoutes } from './registerAccountUsageRoutes';

const query = { granularity: 'day', includeSeries: true };
const payload = { queries: [query], contributionQueries: [query], sessionQueries: [query] };
const acceptEvidence = 'application/x-ndjson; contribution-projection=evidence';

async function seedCountedFacts(accountId: string, execution: 'outside' | 'happier',
    rows: ReadonlyArray<{ id: string; observedAtMs: number; sessionId?: string; turnId?: string }>) {
    const { usageCountedAmountMask, usageCountedSourceIdentity } = await import('@/app/usage/counted/usageCountedRow');
    const conversation = await db.usageCountedConversation.create({ data: {
        accountId, id: randomUUID(), generation: randomUUID(), subject: '[]', written: 1, counted: 1, firstCount: false,
    } });
    const path = execution === 'outside' ? 'native' : 'runtime';
    const facts = rows.map(row => ({ accountId, conversationId: conversation.id, contributionId: row.id,
        observedAt: new Date(row.observedAtMs), createdAt: new Date(row.observedAtMs), lastAt: new Date(row.observedAtMs),
        inputTokens: 3, totalTokens: 3, events: 1, contributions: 1, estimatedPicoUsd: 100_000_000_000n,
        sessionId: row.sessionId, turnId: row.turnId }));
    const dimensions = { path, execution, publicEligible: false, currency: 'USD', modelId: 'claude-haiku-4-5', agentId: 'codex' };
    const first = { ...facts[0]!, ...dimensions };
    const amountMask = usageCountedAmountMask(first);
    const source = await db.usageCountedSource.create({ data: { accountId, ...dimensions,
        identity: usageCountedSourceIdentity(first, amountMask), amountMask } });
    await db.usageCounted.createMany({ data: facts.map(row => ({ ...row, sourceId: source.id })) });
}

const isDetailSelect = ({ rawSql }: { rawSql?: string }) => rawSql?.includes('AS "contributionId"') === true
    && rawSql.includes('ORDER BY') && rawSql.includes('"UsageCounted"');

function parseLine(line: string): UsageAnalyticsQueryBatchResponse {
    return UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line));
}

describe('counted Usage evidence delivery', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'usage-counted-evidence-', initAuth: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('sends the full summary and zero detail records for a large outside history', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const outside = Array.from({ length: 513 }, (_, i) => ({ id: `outside-${i}`, observedAtMs: (i + 1) * 900_000 }));
        await seedCountedFacts(account.id, 'outside', outside);
        expect(await db.usageCounted.count({ where: { accountId: account.id } })).toBe(outside.length);
        let detailRowsFromDatabase = 0;
        const stop = observeSqliteRequests({ after(request, result) {
            if (isDetailSelect(request) && Array.isArray(result)) detailRowsFromDatabase += result.length;
        } });
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { 'x-test-user-id': account.id, accept: acceptEvidence }, payload });
                expect(response.statusCode).toBe(200);
                const frames = response.body.trim().split('\n').map(parseLine);
                expect(frames.flatMap(frame => frame.results)).toMatchObject([{ value: { totals: {
                    eventCount: outside.length, tokens: { total: outside.length * 3 },
                } } }]);
                const summary = frames.flatMap(frame => frame.results)[0];
                const dayMs = 86_400_000;
                expect.soft(summary).toMatchObject({ value: { summary: { execution: { groups: [{
                    execution: 'outside', tokens: outside.length * 3,
                    buckets: [95, 96, 96, 96, 96, 34].map((facts, day) => ({ bucketStartMs: day * dayMs,
                        bucketEndMs: (day + 1) * dayMs, tokens: facts * 3 })),
                }] } } } });
                expect.soft(frames.flatMap(frame => frame.contributionPages ?? [])).toMatchObject([{ totalCount: 0, rows: [] }]);
                expect(detailRowsFromDatabase).toBe(0);
            });
        } finally { stop(); }
    });

    it('keeps the accounting buckets for Coach evidence when ordinary series are disabled', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await seedCountedFacts(account.id, 'outside', [{ id: 'outside', observedAtMs: 3_780_000 }]);
        const noSeries = { granularity: 'hour', includeSeries: false, timeZoneOffsetMinutes: 30 };
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { 'x-test-user-id': account.id, accept: acceptEvidence },
                payload: { queries: [noSeries], contributionQueries: [noSeries] } });
            expect(response.statusCode).toBe(200);
            expect(response.body.trim().split('\n').flatMap(line => parseLine(line).results)).toMatchObject([{ value: {
                summary: { execution: { groups: [{ execution: 'outside', buckets: [{
                    bucketStartMs: 1_800_000, bucketEndMs: 5_400_000, tokens: 3,
                }] }] } },
            } }]);
        });
    });

    it('streams the summary during the detail read and keeps only exact Session-turn evidence', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const firstSession = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: 'ciphertext' } });
        const anotherSession = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: 'ciphertext' } });
        const sessionWithoutTurn = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: 'ciphertext' } });
        await seedCountedFacts(account.id, 'outside', [{ id: 'outside', observedAtMs: 100 },
            { id: 'turn-only', observedAtMs: 200, turnId: 'turn' }]);
        await seedCountedFacts(account.id, 'happier', [{ id: 'session-only', observedAtMs: 300, sessionId: sessionWithoutTurn.id },
            { id: 'first', observedAtMs: 400, sessionId: firstSession.id, turnId: 'turn' },
            { id: 'second', observedAtMs: 500, sessionId: firstSession.id, turnId: 'turn' },
            { id: 'another', observedAtMs: 600, sessionId: anotherSession.id, turnId: 'turn' }]);

        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const pause = pauseSqliteRequest(isDetailSelect);
            const chunks: UsageAnalyticsQueryBatchResponse[] = [];
            const abort = new AbortController();
            const read = async (address: string) => {
                const response = await fetch(address + '/v2/usage/query-batch', { method: 'POST', signal: abort.signal,
                    headers: { 'content-type': 'application/json', 'x-test-user-id': account.id, accept: acceptEvidence }, body: JSON.stringify(payload) });
                expect(response.status).toBe(200);
                const decoder = new TextDecoder();
                let pending = '';
                for await (const bytes of response.body!) {
                    const lines = (pending + decoder.decode(bytes, { stream: true })).split('\n');
                    pending = lines.pop()!;
                    chunks.push(...lines.map(parseLine));
                }
                expect(pending + decoder.decode()).toBe('');
            };
            const response = read(await app.listen({ host: '127.0.0.1', port: 0 }));
            void response.catch(() => {});
            try {
                await Promise.race([pause.reached, response.then(() => { throw new Error('Detail reader did not reach SQLite'); })]);
                await expect.poll(() => chunks.flatMap(chunk => chunk.results), { timeout: 1_500 })
                    .toMatchObject([{ value: { totals: { eventCount: 6, tokens: { total: 18 } } } }]);
                expect(chunks.flatMap(frame => frame.contributionPages ?? [])).toHaveLength(0);
                pause.release();
                await response;
                const pages = chunks.flatMap(chunk => chunk.contributionPages ?? []);
                expect(pages).toMatchObject([{ totalCount: 3, nextOffset: null }]);
                expect(pages.flatMap(page => page.rows).map(row => [row.id, row.sessionId, row.turnId, row.tokens.total, row.cost.estimatedUsd]))
                    .toEqual([['first', firstSession.id, 'turn', 3, 0.1], ['second', firstSession.id, 'turn', 3, 0.1],
                        ['another', anotherSession.id, 'turn', 3, 0.1]]);
            } finally {
                pause.restore();
                abort.abort();
                await response.catch(() => {});
            }
            const exact = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { 'x-test-user-id': account.id }, payload });
            expect(exact.statusCode).toBe(200);
            const unfiltered = UsageAnalyticsQueryBatchResponseSchema.parse(exact.json());
            expect(unfiltered.contributionPages?.[0]?.rows.map(row => row.id))
                .toEqual(['outside', 'turn-only', 'session-only', 'first', 'second', 'another']);
            const evidenceResult = chunks.flatMap(frame => frame.results);
            expect(evidenceResult).toEqual(unfiltered.results);
            expect(evidenceResult).toMatchObject([{ value: {
                sessionIds: [firstSession.id, anotherSession.id, sessionWithoutTurn.id].sort(),
                sessionMembership: { turns: expect.arrayContaining([
                    { sessionId: firstSession.id, turnId: 'turn', executions: ['happier'] },
                    { sessionId: anotherSession.id, turnId: 'turn', executions: ['happier'] },
                ]) },
            } }]);
        });
    });
});
