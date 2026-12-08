import { describe, expect, it } from 'vitest';
import type { DatabaseCaptureCostMetadataV1 } from '@happier-dev/database-protocol';
import type { DaemonDatabase, DaemonDatabaseRow, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { captureMigrations, createCaptureStore } from './capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

const genAiUsage: DatabaseCaptureCostMetadataV1 = {
    provider: 'openai',
    modelId: 'gpt-4o',
    requestedModel: 'gpt-4o',
    operation: 'chat',
    tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
    tokenCategories: null,
    reportedCost: { amount: 0.01, currency: 'USD' },
};

describe('capture request ancestry SQLite cost contracts', () => {
    it('materializes requestSpans and captureEvidence via selectedTraceIds without rescanning or re-sorting requestSpanVersions', async () => {
        const sqlite = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(sqlite.db);
            const captured: Array<{ sql: string; params: readonly DaemonDatabaseValue[] }> = [];
            const wrappedDb: DaemonDatabase = {
                ...sqlite.db,
                async query<T extends DaemonDatabaseRow>(sql: string, params: readonly DaemonDatabaseValue[] = []) {
                    captured.push({ sql, params });
                    return sqlite.db.query<T>(sql, params);
                },
            };
            const store = createCaptureStore(wrappedDb, () => {});
            const worktree = 'checkout:ancestry-plan';

            // Populate 50 unrelated traces plus 3 target traces with nested server spans, cycles,
            // orphan spans with a server parent, duplicate span versions, wire+OTLP paired queries,
            // and unlinked queries.
            const events: Parameters<typeof store.write>[0][number][] = [];
            for (let i = 0; i < 50; i++) {
                events.push({
                    id: `bg:${i}`, worktree, kind: 'span', source: 'otlp', at: 100 + i,
                    traceId: `bg-trace:${i}`, spanId: 'bg-root', spanKind: 2,
                    serviceName: 'bg', endpointMethod: 'GET', endpointRoute: '/bg', durationMs: 5,
                });
            }
            events.push(
                // Trace 1: nested server spans (outer -> mid -> inner -> leaf), paired wire+OTLP query, unlinked query
                { id: 't1:outer', worktree, kind: 'span', source: 'otlp', at: 1000, traceId: 't1', spanId: 'outer', spanKind: 2, serviceName: 'api', endpointMethod: 'GET', endpointRoute: '/outer', durationMs: 100, httpStatusCode: 200 },
                { id: 't1:mid', worktree, kind: 'span', source: 'otlp', at: 1001, traceId: 't1', spanId: 'mid', parentSpanId: 'outer', spanKind: 1, durationMs: 80 },
                { id: 't1:inner', worktree, kind: 'span', source: 'otlp', at: 1002, traceId: 't1', spanId: 'inner', parentSpanId: 'mid', spanKind: 2, serviceName: 'api', endpointMethod: 'POST', endpointRoute: '/inner', durationMs: 50, httpStatusCode: 500 },
                { id: 't1:inner-dup', worktree, kind: 'span', source: 'otlp', at: 1003, traceId: 't1', spanId: 'inner', parentSpanId: 'mid', spanKind: 2, serviceName: 'api', endpointMethod: 'POST', endpointRoute: '/inner', durationMs: 999, httpStatusCode: 201 },
                { id: 't1:leaf', worktree, kind: 'span', source: 'otlp', at: 1004, traceId: 't1', spanId: 'leaf', parentSpanId: 'inner', spanKind: 3, durationMs: 20, genAi: genAiUsage },
                // Paired wire+OTLP query on mid (wire timing 12ms wins, app parentSpanId 'mid' attributes to outer)
                { id: 't1:q-wire', worktree, kind: 'query', source: 'wire', at: 1005, traceId: 't1', spanId: 'qspan-1', executionIdentity: 'exec-1', durationMs: 12 },
                { id: 't1:q-otlp', worktree, kind: 'query', source: 'otlp', at: 1006, traceId: 't1', spanId: 'qspan-1', parentSpanId: 'mid', executionIdentity: 'exec-1', durationMs: 99 },
                // Unlinked query directly on leaf (attributes to inner, NOT outer)
                { id: 't1:q-leaf', worktree, kind: 'query', source: 'wire', at: 1007, traceId: 't1', spanId: 'leaf', durationMs: 7 },
                // Orphan span in requestSpans (broken parent) whose query carries knownParentSpanId='outer':
                // must NOT wrongly fall back to outer because its own span exists in requestSpans.
                { id: 't1:orphan', worktree, kind: 'span', source: 'otlp', at: 1008, traceId: 't1', spanId: 'orphan', parentSpanId: 'missing', spanKind: 1, durationMs: 5 },
                { id: 't1:q-orphan', worktree, kind: 'query', source: 'wire', at: 1009, traceId: 't1', spanId: 'orphan', parentSpanId: 'outer', durationMs: 33 },
                // Cycle without server span: must terminate cleanly with 0 attribution.
                { id: 't2:a', worktree, kind: 'span', source: 'otlp', at: 1010, traceId: 't2', spanId: 'a', parentSpanId: 'b', spanKind: 1, durationMs: 5 },
                { id: 't2:b', worktree, kind: 'span', source: 'otlp', at: 1011, traceId: 't2', spanId: 'b', parentSpanId: 'a', spanKind: 1, durationMs: 5 },
                { id: 't2:q-cyc', worktree, kind: 'query', source: 'wire', at: 1012, traceId: 't2', spanId: 'a', durationMs: 44 },
                // Exception occurrence attached to leaf span (resolves to inner server span: status 500, duration 50)
                { id: 'exc-inner', worktree, kind: 'exception', origin: 'span', fingerprint: 'fp-1', at: 1015, traceId: 't1', spanId: 'leaf', type: 'Error', message: 'boom', detail: { exception: { message: 'boom' } } },
            );
            await store.write(events);

            // 1. Verify endpoints() semantic parity + EXPLAIN QUERY PLAN
            captured.length = 0;
            const endpoints = await store.endpoints({ worktree, limit: 10, endpoint: undefined });
            const outer = endpoints.find(row => row.route === '/outer');
            const inner = endpoints.find(row => row.route === '/inner');
            expect(outer?.databaseTimeMs).toBe(12);
            expect(inner?.databaseTimeMs).toBe(7);

            const endpointsPlan = (await sqlite.db.query<{ detail: string }>(
                `EXPLAIN QUERY PLAN ${captured[0]!.sql}`, captured[0]!.params,
            )).map(row => row.detail);
            // captureEvidence must be materialized via indexed lookup on captureTrace (worktree=? AND traceId=?)
            expect(endpointsPlan.some(line => line.includes('MATERIALIZE captureEvidence'))).toBe(true);
            expect(endpointsPlan.some(line => line.includes('MATERIALIZE requestSpans'))).toBe(true);
            expect(endpointsPlan.some(line => line.includes('MATERIALIZE resolvedSpanRequests'))).toBe(true);
            expect(endpointsPlan.some(line => line.includes('USING INDEX captureTrace (worktree=? AND traceId=?)'))).toBe(true);

            // 2. Verify exceptionOccurrences() semantic parity + no duplicate requestSpanVersions sort
            captured.length = 0;
            const occurrences = await store.exceptionOccurrences({ worktree, fingerprint: 'fp-1', limit: 10 });
            expect(occurrences.items).toHaveLength(1);
            expect(occurrences.items[0]).toMatchObject({ id: 'exc-inner', httpStatusCode: 500, durationMs: 50 });

            const excPlan = (await sqlite.db.query<{ detail: string }>(
                `EXPLAIN QUERY PLAN ${captured[0]!.sql}`, captured[0]!.params,
            )).map(row => row.detail);
            expect(excPlan.some(line => line.includes('MATERIALIZE resolvedSpanRequests'))).toBe(true);
            expect(excPlan.filter(line => line.includes('requestSpanVersions')).length).toBeLessThanOrEqual(2);
            expect(excPlan.some(line => line.includes('USING INDEX captureTrace (worktree=? AND traceId=?)'))).toBe(true);

            // 3. Verify costOperands({ groupByRoute: true }) semantic parity + plan
            captured.length = 0;
            const costs = await store.costOperands({ worktree, since: 0, until: 2000, groupByRoute: true });
            expect(costs).toHaveLength(1);
            expect(costs[0]).toMatchObject({ callCount: 1, route: { method: 'POST', path: '/inner' } });

            const costPlan = (await sqlite.db.query<{ detail: string }>(
                `EXPLAIN QUERY PLAN ${captured[0]!.sql}`, captured[0]!.params,
            )).map(row => row.detail);
            expect(costPlan.some(line => line.includes('MATERIALIZE resolvedSpanRequests'))).toBe(true);
            expect(costPlan.filter(line => line.includes('requestSpanVersions')).length).toBeLessThanOrEqual(2);
            expect(costPlan.some(line => line.includes('USING INDEX captureTrace (worktree=? AND traceId=?)'))).toBe(true);
        } finally {
            sqlite.close();
        }
    });

    it('attributes 300 traces with deep span chains and 10 queries/trace in linear time without O(Q*D) recursion blowup', async () => {
        const sqlite = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(sqlite.db);
            const store = createCaptureStore(sqlite.db, () => {});
            const worktree = 'checkout:scale-300';
            const events: Parameters<typeof store.write>[0][number][] = [];
            const traces = 300;
            const depth = 5;
            const queriesPerTrace = 10;
            for (let t = 0; t < traces; t++) {
                const traceId = `tr-${t}`;
                const route = `/items/${t % 5}`;
                events.push({
                    id: `${traceId}:s0`, worktree, kind: 'span', source: 'otlp', at: 1000 + t,
                    traceId, spanId: 's0', spanKind: 2, serviceName: 'api',
                    endpointMethod: 'GET', endpointRoute: route, durationMs: 50,
                });
                for (let d = 1; d < depth; d++) {
                    events.push({
                        id: `${traceId}:s${d}`, worktree, kind: 'span', source: 'otlp', at: 1000 + t,
                        traceId, spanId: `s${d}`, parentSpanId: `s${d - 1}`, spanKind: 1, durationMs: 10,
                    });
                }
                for (let q = 0; q < queriesPerTrace; q++) {
                    events.push({
                        id: `${traceId}:q${q}`, worktree, kind: 'query', source: 'wire', at: 1000 + t,
                        traceId, spanId: `s${depth - 1}`, durationMs: 2,
                    });
                }
            }
            await store.write(events);

            const start = performance.now();
            const rows = await store.endpoints({ worktree, limit: 10 });
            const elapsedMs = performance.now() - start;

            expect(rows).toHaveLength(5);
            for (const row of rows) {
                expect(row.requestCount).toBe(traces / 5);
                expect(row.databaseTimeMs).toBe((traces / 5) * queriesPerTrace * 2);
            }
            // Old bottom-up unmaterialized plan takes ~1,000ms+ here; top-down materialized plan takes <100ms.
            expect(elapsedMs).toBeLessThan(400);
        } finally {
            sqlite.close();
        }
    });
});
