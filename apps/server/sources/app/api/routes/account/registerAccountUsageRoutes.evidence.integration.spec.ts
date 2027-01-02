import { randomUUID } from 'node:crypto';
import { request as requestHttp } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { UsageAnalyticsQueryBatchResponseSchema, type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { enableMonitoring } from '@/app/api/utils/enableMonitoring';
import { logger } from '@/utils/logging/log';
import { db } from '@/storage/db';
import { seedCountedUsageFacts as seedCountedFacts } from '@/testkit/countedUsageFacts';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests, pauseSqliteRequest } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountUsageRoutes } from './registerAccountUsageRoutes';

const query = { granularity: 'day', includeSeries: true };
const payload = { queries: [query], contributionQueries: [query], sessionQueries: [query] };
const acceptEvidence = 'application/x-ndjson; contribution-projection=evidence';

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

    it('records final phase timings after a streamed Usage response has been sent', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await seedCountedFacts(account.id, 'outside', [{ id: 'streamed-timing', observedAtMs: 1 }]);
        const originalFlag = process.env.HAPPIER_WEB_LATENCY_TRACE;
        const originalLevel = logger.level;
        const records: { phase: string; elapsedMs: number; requestId: string }[] = [];
        process.env.HAPPIER_WEB_LATENCY_TRACE = '1';
        logger.level = 'debug';
        const debug = vi.spyOn(logger, 'debug').mockImplementation((fields: unknown) => {
            if (typeof fields === 'object' && fields !== null && 'phase' in fields
                && typeof fields.phase === 'string' && fields.phase.startsWith('usage.query-batch.')
                && 'elapsedMs' in fields && typeof fields.elapsedMs === 'number'
                && 'requestId' in fields && typeof fields.requestId === 'string') {
                records.push({ phase: fields.phase, elapsedMs: fields.elapsedMs, requestId: fields.requestId });
            }
        });
        try {
            await withAuthenticatedTestApp(app => {
                enableMonitoring(app);
                app.addHook('onSend', async () => { expect(records).toEqual([]); });
                registerAccountUsageRoutes(app);
            }, async app => {
                const address = await app.listen({ host: '127.0.0.1', port: 0 });
                const response = await fetch(address + '/v2/usage/query-batch', { method: 'POST',
                    headers: { 'x-test-user-id': account.id, accept: acceptEvidence, 'content-type': 'application/json' },
                    body: JSON.stringify(payload) });
                expect(response.status).toBe(200);
                const frames = (await response.text()).trim().split('\n').map(parseLine);
                expect(frames.flatMap(frame => frame.results)).toMatchObject([{ value: { totals: { eventCount: 1 } } }]);
                expect(records.map(record => record.phase)).toEqual(['read', 'fold', 'price', 'project', 'delivery']
                    .map(phase => `usage.query-batch.${phase}`));
                expect(response.headers.get('x-request-id')).toBeTruthy();
                expect(new Set(records.map(record => record.requestId))).toEqual(new Set([response.headers.get('x-request-id')]));
                expect(records.every(record => Number.isFinite(record.elapsedMs) && record.elapsedMs >= 0)).toBe(true);
                expect(records.find(record => record.phase === 'usage.query-batch.project')?.elapsedMs).toBeGreaterThan(0);
                expect(records.at(-1)?.elapsedMs).toBeGreaterThan(0);
            });
        } finally {
            debug.mockRestore();
            logger.level = originalLevel;
            if (originalFlag === undefined) delete process.env.HAPPIER_WEB_LATENCY_TRACE;
            else process.env.HAPPIER_WEB_LATENCY_TRACE = originalFlag;
        }
    });

    it('sends the full summary and zero detail records for a large outside history', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const outside = Array.from({ length: 513 }, (_, i) => ({ id: `outside-${i}`, observedAtMs: (i + 1) * 900_000 }));
        await seedCountedFacts(account.id, 'outside', outside);
        expect(await db.usageCounted.count({ where: { accountId: account.id } })).toBe(outside.length);
        let detailRowsFromDatabase = 0;
        let chartSeeks = 0;
        const chartRowsPerStatement: number[] = [];
        const chartTimeBoundsPerStatement: number[] = [];
        const dayMs = 86_400_000;
        const datedQuery = { ...query, dateRange: { startMs: 0, endMs: 5 * dayMs + 36 * 900_000 } };
        const stop = observeSqliteRequests({ after(request, result) {
            if (!Array.isArray(result)) return;
            if (isDetailSelect(request)) detailRowsFromDatabase += result.length;
            if (request.rawSql?.trimStart().startsWith('SELECT CAST(f."observedAt" AS INTEGER) AS "observedMs"')
                && request.rawSql.includes('ORDER BY f."observedAt" LIMIT 1')) chartSeeks += 1;
            if (request.rawSql?.includes('"usageGroups"')) {
                const chartRows = result.filter(row => Number(row.shape) === 1).length;
                if (chartRows) {
                    chartRowsPerStatement.push(chartRows);
                    // SQLite chooses the first index bound for each side. Repeating the original
                    // date range here makes each chart statement walk the whole period.
                    chartTimeBoundsPerStatement.push([...request.rawSql.matchAll(/f\."observedAt"\s*(?:>=|<)\s*\?/g)].length);
                }
            }
        } });
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { 'x-test-user-id': account.id, accept: acceptEvidence },
                    payload: { queries: [datedQuery], contributionQueries: [datedQuery], sessionQueries: [datedQuery] } });
                expect(response.statusCode).toBe(200);
                const frames = response.body.trim().split('\n').map(parseLine);
                expect(frames.flatMap(frame => frame.results)).toMatchObject([{ value: { totals: {
                    eventCount: outside.length, tokens: { total: outside.length * 3 },
                } } }]);
                const summary = frames.flatMap(frame => frame.results)[0];
                expect.soft(summary).toMatchObject({ value: { summary: { execution: { groups: [{
                    execution: 'outside', tokens: outside.length * 3,
                    buckets: [95, 96, 96, 96, 96, 34].map((facts, day) => ({ bucketStartMs: day * dayMs,
                        bucketEndMs: (day + 1) * dayMs, tokens: facts * 3 })),
                }] } } } });
                expect.soft(frames.flatMap(frame => frame.contributionPages ?? [])).toMatchObject([{ totalCount: 0, rows: [] }]);
                expect(detailRowsFromDatabase).toBe(0);
                expect(chartSeeks).toBe(0);
                expect(chartRowsPerStatement).toEqual([1, 1, 1, 1, 1, 1]);
                expect(chartTimeBoundsPerStatement).toEqual([2, 2, 2, 2, 2, 2]);
            });
        } finally { stop(); }
    });

    it('returns a complete Session breakdown for 1,000 Sessions with Usage', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const sessions = Array.from({ length: 1_000 }, (_, i) => ({
            id: `usage-scale-${i}`, accountId: account.id, tag: `scale-${i}`, metadata: '{}',
        }));
        await db.session.createMany({ data: sessions });
        await seedCountedFacts(account.id, 'happier', sessions.map(({ id }, index) => ({
            id, sessionId: id, observedAtMs: (index + 1) * 900_000,
        })));
        // Counted history can carry an id even when Session access can no longer admit it.
        await db.session.delete({ where: { id: sessions.at(-1)!.id } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const read = async (options: object) => {
                const started = performance.now();
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { 'x-test-user-id': account.id }, payload: { queries: [{ granularity: 'day', includeSeries: false, ...options }] } });
                const elapsedMs = performance.now() - started;
                expect(response.statusCode, response.body).toBe(200);
                return { elapsedMs, bytes: Buffer.byteLength(response.body),
                    result: UsageAnalyticsQueryBatchResponseSchema.parse(response.json()).results[0] };
            };
            const scoped = { filters: { sessionIds: sessions.slice(0, 3).map(({ id }) => id) } };
            const all = { breakdowns: ['session'], topLimit: Number.MAX_SAFE_INTEGER };
            const warmScoped = await read(scoped);
            const warmAll = await read(all);
            expect(warmScoped.result).toMatchObject({ value: { totals: { tokens: { total: 9 } } } });
            const samples = [];
            for (let i = 0; i < 5; i++) {
                const narrow = await read(scoped);
                const broad = await read(all);
                samples.push({ scopedMs: narrow.elapsedMs, breakdownMs: broad.elapsedMs, scopedBytes: narrow.bytes, breakdownBytes: broad.bytes });
            }
            console.info('Former worker Usage route (SQLite, 3 / 1000 Sessions)', JSON.stringify(samples));
            expect(warmAll.result).toMatchObject({ value: { coverage: { ranked: expect.arrayContaining([
                { dimension: 'session', complete: true, totalEntries: 1_000, returnedEntries: 1_000 },
            ]) } } });
            const rows = warmAll.result && 'value' in warmAll.result ? warmAll.result.value.breakdowns?.session : undefined;
            expect(rows).toHaveLength(1_000);
            expect(new Set(rows?.map(row => row.key))).toEqual(new Set(sessions.map(session => session.id)));
        });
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

    it('slices counted context acquisition without changing the latest values', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const dayMs = 86_400_000;
        const size = 4_103;
        await seedCountedFacts(account.id, 'outside', Array.from({ length: size }, (_, i) =>
            ({ id: 'context-' + i, observedAtMs: i < 2_500 ? 100 : dayMs + 100 })));
        await db.$executeRaw`
            UPDATE "UsageCounted" SET "contextCreatedAt" = "createdAt", "contextOrderId" = "contributionId",
                "contextUsedTokens" = CASE WHEN "observedAt" < ${dayMs} THEN 10 ELSE 20 END,
                "contextWindowTokens" = CASE WHEN "observedAt" < ${dayMs} THEN 100 ELSE 200 END
            WHERE "accountId" = ${account.id}`;
        const pageSizes: number[] = [];
        const stop = observeSqliteRequests({ after({ rawSql }, result) {
            if (rawSql?.includes('AS "contextId"') && Array.isArray(result)) pageSizes.push(result.length);
        } });
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { 'x-test-user-id': account.id }, payload: { queries: [query] } });
                expect(response.statusCode).toBe(200);
                expect(parseLine(response.body).results).toMatchObject([{ value: {
                    totals: { eventCount: size, context: { usedTokens: 20, windowTokens: 200 } },
                    series: [{ context: { usedTokens: 10, windowTokens: 100 } },
                        { context: { usedTokens: 20, windowTokens: 200 } }],
                } }]);
                expect(pageSizes).toEqual([2048, 2048, 7]);
            });
        } finally { stop(); }
    });

    it('stops counted detail after the socket closes during a page', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const size = 4_103;
        await seedCountedFacts(account.id, 'outside', Array.from({ length: size }, (_, i) =>
            ({ id: 'disconnect-' + i, observedAtMs: i })));
        let pages = 0;
        const closed = Promise.withResolvers<void>();
        const reached = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const stop = observeSqliteRequests({ async after(request) {
            if (!isDetailSelect(request) || ++pages !== 1) return;
            reached.resolve();
            await release.promise;
        } });
        try {
            await withAuthenticatedTestApp(app => {
                app.addHook('onRequest', (_request, reply, done) => {
                    reply.raw.once('close', closed.resolve);
                    done();
                });
                registerAccountUsageRoutes(app);
            }, async app => {
                const address = await app.listen({ host: '127.0.0.1', port: 0 });
                const client = requestHttp(address + '/v2/usage/query-batch', { method: 'POST', headers: {
                    'content-type': 'application/json', 'x-test-user-id': account.id, accept: 'application/x-ndjson',
                } }, response => response.resume());
                client.on('error', () => {});
                client.end(JSON.stringify(payload));
                try {
                    await reached.promise;
                    client.destroy();
                    await closed.promise;
                } finally {
                    client.destroy();
                    release.resolve();
                }
            });
            expect(pages).toBe(1);
        } finally { release.resolve(); stop(); }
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
