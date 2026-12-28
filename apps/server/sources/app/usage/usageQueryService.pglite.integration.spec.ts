import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryBatchResponseSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import * as usageContracts from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { startUsageAnalyticsBatch } from './query/queryUsageAnalyticsBatch';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { prismaRuntime } from '@/storage/prisma';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from './usageSourceClassifier';
import { captureUsageAnalyticsInTx, projectUsageAnalytics, projectUsageAnalyticsAsync } from './usageQueryService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { loadRetainedLegacyUsageReports, loadUsageEventsForQuery } from './query/loadUsageEventsForQuery';
import { captureUsageModelPriceCatalog, USAGE_MODEL_PRICE_CACHE_KEY } from './usageModelPriceCatalog';
import { loadUsageMessageCountsBySessionInTx } from './query/loadUsageMessageStatsForQuery';
import { loadUsageAccountingRowsForQuery } from './query/loadUsageAccountingRowsForQuery';
import { prepareUsageAnalyticsSnapshot, projectUsageAnalyticsPopulation } from './query/projectUsageAnalyticsPopulation';
import { projectUsageCoverageEvidence } from './query/projectUsageCoverageEvidence';
import { captureUsageAnalyticsBatch, captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './query/readUsageAnalyticsBatch';
import { recordNativeUsageEventBatch } from './usageWriteService';
import { sweepUsageHistory } from './query/sweepUsageHistory';
import { UsageHistory } from './query/usageHistory';
import { UsageQueryTiming } from './query/usageQueryTiming';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

type EventReadCount = { reads: number; ormRows: number; rowCounts?: number[]; metadataRows?: number; bodyRows?: number };

/** Observe the real transaction's database results, leaving the query and projector intact. */
function countUsageEventReads(tx: Tx, count: EventReadCount): Tx {
    return new Proxy(tx, {
        get(target, property, receiver) {
            if (property === 'usageEvent') return new Proxy(target.usageEvent, {
                get(delegate, method, delegateReceiver) {
                    if (method !== 'findMany') return Reflect.get(delegate, method, delegateReceiver);
                    return async (...args: unknown[]) => {
                        const rows = await Reflect.apply(Reflect.get(delegate, method), delegate, args) as object[];
                        count.reads += 1;
                        count.ormRows += rows.length;
                        return rows;
                    };
                },
            });
            if (property === '$queryRaw') return async (...args: unknown[]) => {
                const rows = await Reflect.apply(Reflect.get(target, property), target, args) as object[];
                const input = args[0] as { strings?: readonly string[]; raw?: readonly string[] } | undefined;
                const statement = (input?.strings ?? input?.raw ?? []).join('');
                if (statement.includes('"UsageEvent"')) {
                    count.reads += 1;
                    count.rowCounts?.push(rows.length);
                    if (count.bodyRows === undefined && count.metadataRows === undefined) return rows;
                    for (const row of rows) {
                        const payload: unknown = Reflect.get(row, 'payload');
                        if (typeof payload !== 'string') continue;
                        const kind = JSON.parse(payload)[0];
                        if (count.bodyRows !== undefined && kind === 'body') count.bodyRows++;
                        if (count.metadataRows !== undefined && (kind === 'body' || kind === 'evidence')) count.metadataRows++;
                    }
                }
                return rows;
            };
            return Reflect.get(target, property, receiver);
        },
    });
}

function withUnorderedCoverageSources(value: UsageAnalyticsQueryResponse): UsageAnalyticsQueryResponse {
    if (!value.coverage) return value;
    return { ...value, coverage: { ...value.coverage, sources: [...value.coverage.sources]
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))) } };
}

describe('Usage analytics PostgreSQL event transport', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-usage-read-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally { await database.close(); }
        applyEnvValues({ HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir, HAPPIER_SERVER_LIGHT_DATA_DIR: root });
        session = await openPgliteMigrationSession(process.env, { purpose: 'usage-event-transport-test' });
        applyEnvValues({ HAPPIER_DB_PROVIDER: 'postgres', HAPPY_DB_PROVIDER: 'postgres', DATABASE_URL: session.databaseUrl,
            HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED: 'false' });
        initDbPostgres();
        await db.$connect();
    }, 120_000);

    afterAll(async () => {
        try { await shutdownDbClient(); } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('finds linked older rows in one search even when they share an instant, preserving the replay order', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'older-pages', encryptionMode: 'plain', metadata: '{}' } });
        const seed = { accountId, sessionId, agentId: 'codex', source: 'codex_app_server', scope: 'session_cumulative', isCumulative: true };
        await db.usageEvent.createMany({ data: [
            ...Array.from({ length: 1_200 }, (_, index) => ({ ...seed, id: `${accountId}-${String(1_199 - index).padStart(4, '0')}`,
                observedAt: new Date(500), createdAt: new Date(501 + index), totalTokens: index + 1 })),
            { ...seed, observedAt: new Date(2_000), createdAt: new Date(2_000), totalTokens: 1_207 },
        ] });
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1_900, endMs: 2_100 } });
        const history = new UsageHistory([{ query, timeZoneOffsetsMinutes: [0], single: true, modelOrder: false }]);
        const count: EventReadCount = { reads: 0, ormRows: 0, rowCounts: [] };
        const native = await sweepUsageHistory(read => inReadSnapshot(tx => read(countUsageEventReads(tx, count))), accountId, [query], history);
        const steps = history.project(native, () => false);
        let next = steps.next();
        while (!next.done) next = steps.next();
        expect.soft([...next.value[0]!.totalContributions].map(row => row.tokens.total)).toEqual([7]);
        // One search finds all of them, in two portions.
        expect(count.rowCounts).toEqual([2]);
    });

    // First: the next test replaces `db.$transaction`, after which a savepoint opens on the client instead.
    it('leaves the Home free to answer others while it stores a full batch of history', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        const events = Array.from({ length: 1_024 }, (_, index) => ({
            subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                sourceRootKey: 'root', nativeSessionKey: `session-${index % 20}` },
            machineId, agentId: 'claude', source: 'claude-native', scope: 'turn_delta', externalKey: `history-${index}`,
            observedAt: 100 + index, isCumulative: false,
            tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
            cost: { reportedUsd: null, estimatedUsd: 0.01, currency: 'USD' },
        } satisfies Parameters<typeof recordNativeUsageEventBatch>[1][number]));
        const startedAt = performance.now();
        let previous = startedAt;
        let longestBlock = 0;
        const turn = () => {
            const now = performance.now();
            longestBlock = Math.max(longestBlock, now - previous);
            previous = now;
        };
        const timer = setInterval(turn, 1);
        try {
            expect(await recordNativeUsageEventBatch(account.id, events, () => false, events.length)).toEqual({ acknowledgedCount: 1_024 });
        } finally { clearInterval(timer); }
        turn();
        // A share of the whole write, so a slower computer gives the same answer.
        expect(longestBlock / (performance.now() - startedAt)).toBeLessThan(0.25);
        expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(1_024);
    });

    it('settles resent history without rewriting records that did not change', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        const agent = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const events = (source: { status: 'partial' | 'available'; historyComplete: boolean; asOfMs: number }, changedInput = 1) =>
            Array.from({ length: 40 }, (_, index) => ({
                subject: { kind: 'native', machineId, agent, sourceRootKey: 'root', nativeSessionKey: 'session' },
                machineId, agentId: 'claude', source: 'claude-native', scope: 'turn_delta', externalKey: `resent-${index}`,
                observedAt: 100 + index, isCumulative: false,
                tokens: { input: index ? 1 : changedInput, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: index ? 1 : changedInput },
                cost: { reportedUsd: null, estimatedUsd: 0.01, currency: 'USD' },
                accounting: { ...source, inferenceKey: `resent-${index}` },
            } satisfies Parameters<typeof recordNativeUsageEventBatch>[1][number]));
        const send = (rows: Parameters<typeof recordNativeUsageEventBatch>[1], sequence: number) => recordNativeUsageEventBatch(account.id, rows, () => false,
            rows.length, { machineId, agent, sourceRootKey: 'root', sequence, status: 'partial' });
        const stored = () => db.usageEvent.findMany({ where: { accountId: account.id, externalKey: { startsWith: 'resent-' }, isCumulative: false },
            orderBy: { observedAt: 'asc' }, select: { updatedAt: true, inputTokens: true } });

        expect(await send(events({ status: 'partial', historyComplete: false, asOfMs: 200 }), 1)).toEqual({ acknowledgedCount: 40 });
        const first = await stored();
        // The confirmation was lost, and the computer read further before it sent the same records again.
        expect(await send(events({ status: 'available', historyComplete: true, asOfMs: 900 }), 2)).toEqual({ acknowledgedCount: 40 });
        expect(await stored()).toEqual(first);
        expect(await send(events({ status: 'available', historyComplete: true, asOfMs: 901 }, 7), 3)).toEqual({ acknowledgedCount: 40 });
        const corrected = await stored();
        expect(corrected[0]!.inputTokens).toBe(7);
        expect(corrected.slice(1)).toEqual(first.slice(1));

        // A running total means something else once its source was read to the end, so that change is stored.
        const total = (historyComplete: boolean) => events({ status: historyComplete ? 'available' : 'partial', historyComplete, asOfMs: 900 })
            .slice(0, 1).map(row => ({ ...row, scope: 'session_cumulative' as const, isCumulative: true, externalKey: 'resent-total' }));
        await send(total(false), 4);
        await send(total(true), 5);
        expect(await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id, externalKey: 'resent-total' }, select: { metadata: true } }))
            .toMatchObject({ metadata: { usageAccounting: { historyComplete: true } } });
    });

    it('captures 53 accounting slices including filtered TODAY without acquiring an interactive PostgreSQL transaction', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.usageEvent.create({ data: { accountId: account.id, observedAt: new Date(100),
            agentId: 'codex', machineId: 'today-machine', source: 'runtime', scope: 'turn_delta', totalTokens: 7 } });
        // Observe the real persistent boundary; all route, capture, and projection logic stays real.
        const transaction = db.$transaction;
        // db forwards to the real client through a Proxy without own descriptors.
        let accountingReadsInTransaction = 0;
        const acquire = vi.fn(async (read: (tx: Tx) => Promise<unknown>, options?: Parameters<typeof transaction>[1]) =>
            transaction(tx => read(new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== '$queryRaw') return Reflect.get(target, property, receiver);
                    return async (...args: unknown[]) => {
                        const query = args[0] as { strings?: readonly string[] };
                        if (query.strings?.join('').includes('"UsageEvent"')) accountingReadsInTransaction++;
                        return Reflect.apply(target.$queryRaw, target, args);
                    };
                },
            })), options));
        // This database-boundary observer handles the interactive overload used by the real snapshot owner.
        db.$transaction = acquire as unknown as typeof db.$transaction;
        try {
            await withAuthenticatedTestApp(app => registerAccountUsageRoutes(app), async app => {
                const queries = [...Array.from({ length: 51 }, (_, index) => ({
                    dateRange: { startMs: 0, endMs: 200 + index }, includeSeries: false,
                })),
                { dateRange: { startMs: 0, endMs: 51_840_000 }, includeSeries: false },
                { dateRange: { startMs: 0, endMs: 51_840_000 }, includeSeries: false,
                    filters: { machineIds: ['today-machine'] } }];
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { 'x-test-user-id': account.id }, payload: { queries, contributionQueries: queries } });
                expect(response.statusCode, response.body).toBe(200);
                const batch = UsageAnalyticsQueryBatchResponseSchema.parse(response.json());
                expect(batch.results).toHaveLength(53);
                expect(batch.results.every(row => 'value' in row && row.value.totals.tokens.total === 7)).toBe(true);
                expect(accountingReadsInTransaction).toBe(0);
                expect(acquire).not.toHaveBeenCalled();
            });
        } finally { db.$transaction = transaction; }
    });

    it('counts an allowed source of a current Machine that is not read to its end as missing usage', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        const agent = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const missing = async (filters?: { machineIds?: string[]; agentIds?: string[]; sessionIds?: string[] }) => {
            const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 }, ...(filters ? { filters } : {}) });
            const { results } = await projectUsageAnalyticsBatch(await captureUsageAnalyticsBatch(account.id, [query]), [query], false);
            const result = results[0]!;
            if (!('value' in result)) throw new Error('Usage query failed');
            return result.value.coverage?.reasons.includes('incomplete_history');
        };
        expect(await missing()).toBe(false);
        await recordNativeUsageEventBatch(account.id, [], () => false, 0, { machineId, agent, sourceRootKey: 'root', sequence: 1, status: 'partial' });
        expect(await missing()).toBe(true);
        expect(await missing({ machineIds: [machineId], agentIds: ['claude'] })).toBe(true);
        expect(await missing({ agentIds: ['codex'] })).toBe(false);
        expect(await missing({ sessionIds: ['session'] })).toBe(false);
        await db.machine.update({ where: { id: machineId }, data: { revokedAt: new Date() } });
        expect(await missing()).toBe(false);
    });

    it('checks the reader between packed Accounting decode slices and stops decoding after cancellation', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const prefix = 'capture-slice-fixture-';
        const rowCount = 10;
        await db.usageEvent.createMany({ data: Array.from({ length: rowCount }, (_, index) => ({
            id: prefix + index, accountId: account.id, observedAt: new Date(100 + index),
            source: 'runtime', scope: 'turn_delta', agentId: 'codex', totalTokens: 1,
        })) });
        const request = UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs: 100, endMs: 200 }, includeSeries: false, includeMessageStats: false,
        });
        // Logical time advances only on a real packed-row decode. This
        // exercises the existing 20ms budget without depending on host speed.
        let decoded = 0;
        const parse = JSON.parse;
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => decoded * 5);
        const decode = vi.spyOn(JSON, 'parse').mockImplementation((...args: Parameters<typeof JSON.parse>) => {
            const value: unknown = parse(...args);
            if (Array.isArray(value) && value[0] === 'body' && typeof value[1] === 'string'
                && value[1].startsWith(prefix)) decoded++;
            return value;
        });
        try {
            const checks: number[] = [];
            const result = await captureUsageAnalyticsBatch(account.id, [request], () => { checks.push(decoded); return false; });
            expect(result.snapshots.values().next().value?.rows).toHaveLength(rowCount);
            const completedRows = decoded;
            const betweenSlices = [...new Set(checks.filter(count => count > 0 && count < rowCount))];

            decoded = 0;
            await expect(captureUsageAnalyticsBatch(account.id, [request], () => decoded >= 4))
                .rejects.toThrow('Usage reader closed');
            expect({ completedRows, betweenSlices, cancelledRows: decoded }).toEqual({
                completedRows: rowCount, betweenSlices: [4, 8], cancelledRows: 4,
            });
        } finally {
            decode.mockRestore();
            clock.mockRestore();
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('decodes stored JSON objects once per captured row across a batch and preserves historical string metadata', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const prefix = 'packed-metadata-fixture-';
        const metadata = (kind: 'object' | 'historical', at: number) => ({
            packedMetadataFixture: kind,
            usageAccounting: { path: 'native', status: 'available', historyComplete: true, asOfMs: at },
        });
        const rowCount = 32;
        await db.usageEvent.createMany({ data: Array.from({ length: rowCount }, (_, index) => ({
            id: prefix + index, accountId: account.id, observedAt: new Date(100 + index),
            source: 'native', scope: 'turn_delta', agentId: 'codex', totalTokens: 1,
            metadata: index === 0 ? JSON.stringify(metadata('historical', 100)) : metadata('object', 100 + index),
        })) });
        const query = { dateRange: { startMs: 100, endMs: 200 }, includeSeries: false };
        const body = { queries: [query, { ...query, includeSeries: true },
            { ...query, dateRange: { startMs: 100, endMs: 116 } }], contributionQueries: [] };
        const cost = { eventRows: 0, objectMetadataDecodes: 0, historicalMetadataDecodes: 0 };
        const stop = observePrismaRequests(db, { after(request, rows) {
            if (request.model === 'UsageEvent' && request.action === 'findMany' && Array.isArray(rows)) {
                cost.eventRows += rows.filter(row => typeof row?.id === 'string' && row.id.startsWith(prefix)).length;
            }
        } });
        const parse = JSON.parse;
        const observe = vi.spyOn(JSON, 'parse').mockImplementation((...args: Parameters<typeof JSON.parse>) => {
            const decoded: unknown = parse(...args);
            if (typeof decoded === 'object' && decoded !== null && 'packedMetadataFixture' in decoded) {
                if (decoded.packedMetadataFixture === 'object') cost.objectMetadataDecodes++;
                if (decoded.packedMetadataFixture === 'historical') cost.historicalMetadataDecodes++;
            }
            return decoded;
        });
        try {
            await withAuthenticatedTestApp(app => registerAccountUsageRoutes(app), async app => {
                const read = () => app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { 'x-test-user-id': account.id }, payload: body });
                const response = await read();
                observe.mockRestore();
                stop();
                expect(response.statusCode).toBe(200);
                const batch = UsageAnalyticsQueryBatchResponseSchema.parse(response.json());
                expect(batch.results.map(row => 'value' in row ? row.value.totals.tokens.total : row.error))
                    .toEqual([32, 32, 16]);
                // Rows stored by older writers still enter the canonical parser as text.
                // Changing only their stored representation must preserve the full response.
                await Promise.all(Array.from({ length: rowCount - 1 }, (_, offset) => {
                    const index = offset + 1;
                    return db.usageEvent.update({ where: { id: prefix + index },
                        data: { metadata: JSON.stringify(metadata('object', 100 + index)) } });
                }));
                const historical = await read();
                expect(historical.body).toBe(response.body);
                // The PostgreSQL adapter decodes object metadata while the Usage reader decodes historical string metadata.
                expect(cost, 'fetch and decode each event once for all slices')
                    .toEqual({ eventRows: rowCount, objectMetadataDecodes: rowCount - 1, historicalMetadataDecodes: 1 });
            });
        } finally {
            observe.mockRestore();
            stop();
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('folds both stored spellings of a bundled Agent across the requested window', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        const base = { accountId: account.id, sessionId: session.id, source: 'runtime',
            scope: 'session_cumulative', isCumulative: true, modelId: 'mixed-routing-price', backendMode: 'app-server',
            costSource: 'provider_reported', currency: 'USD' } as const;
        await db.usageEvent.createMany({ data: [
            { ...base, agentId: 'codex', observedAt: new Date(100), inputTokens: 10, totalTokens: 10, reportedCostUsd: 0.1 },
            { ...base, agentId: 'happier.agent.codex/codex', observedAt: new Date(200),
                inputTokens: 16, totalTokens: 16, reportedCostUsd: 0.16 },
            { ...base, agentId: 'acme.agent/codex', observedAt: new Date(210), backendMode: 'acme-engine',
                inputTokens: 3, totalTokens: 3, reportedCostUsd: 0.03 },
        ] });
        await withAuthenticatedTestApp(app => registerAccountUsageRoutes(app), async app => {
            const query = { dateRange: { startMs: 200, endMs: 300 }, breakdowns: ['agent', 'backendMode'] };
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { 'x-test-user-id': account.id }, payload: {
                    queries: [query], contributionQueries: [query],
                } });
            expect(response.statusCode, response.body).toBe(200);
            const batch = UsageAnalyticsQueryBatchResponseSchema.parse(response.json());
            const first = batch.results[0];
            if (!first || !('value' in first)) throw new Error('Expected accounting result');
            const value = first.value;
            expect(value.totals.tokens.total).toBe(9);
            expect(value.totals.cost.reportedUsd).toBeCloseTo(0.09);
            expect(value.breakdowns?.agent?.map(row => [row.key, row.tokens.total])).toEqual([['codex', 6], ['acme.agent/codex', 3]]);
            expect(value.breakdowns?.backendMode?.map(row => [row.key, row.tokens.total])).toEqual([['app-server', 6], ['acme-engine', 3]]);
            expect(batch.contributionPages?.[0]?.rows).toHaveLength(2);
        });
    });

    it('hydrates earlier contributions for an opaque stream in a later-day Accounting read', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const startMs = Date.UTC(2026, 6, 1);
        const later = Date.UTC(2026, 6, 2);
        const nativeSessionKey = 'a'.repeat(64);
        await db.usageEvent.createMany({ data: [
            { accountId: account.id, observedAt: new Date(startMs + 10), agentId: 'codex', source: 'native',
                scope: 'session_cumulative', isCumulative: true, totalTokens: 100,
                metadata: { usageAccounting: { path: 'native', nativeSessionKey, historyComplete: true } } },
            { accountId: account.id, observedAt: new Date(later + 10), agentId: 'codex', source: 'runtime',
                scope: 'turn_delta', totalTokens: 50,
                metadata: { usageAccounting: { path: 'runtime', nativeSessionKey } } },
            { accountId: account.id, observedAt: new Date(later + 20), agentId: 'codex', source: 'native',
                scope: 'session_cumulative', isCumulative: true, totalTokens: 150,
                metadata: { usageAccounting: { path: 'native', nativeSessionKey, historyComplete: true } } },
        ] });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: later, endMs: later + 100 } });
        const result = await inTx(tx => captureUsageAnalyticsInTx(tx, account.id, request), { readOnly: true });
        expect(projectUsageAnalytics(result, request).totals.tokens.total).toBe(50);
    });

    it('hydrates the linked modern prefix for a released report in a later-day read', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        const start = Date.UTC(2026, 6, 1);
        const later = Date.UTC(2026, 6, 2);
        const cutoff = new Date(later + 10);
        await db.usageReport.create({ data: { accountId: account.id, sessionId: session.id, key: 'released',
            createdAt: cutoff, updatedAt: cutoff, data: { tokens: { input: 100, total: 100 }, cost: { total: 3 } } } });
        await db.usageEvent.createMany({ data: [[start + 10, 20], [later + 20, 30]].map(([observedAt, total]) => ({
            accountId: account.id, sessionId: session.id, agentId: 'codex', source: 'runtime', scope: 'turn_delta',
            observedAt: new Date(observedAt), inputTokens: total, totalTokens: total,
        })) });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: later, endMs: later + 100 } });
        const captured = await inTx(tx => captureUsageAnalyticsInTx(tx, account.id, request), { readOnly: true });
        expect(projectUsageAnalytics(captured, request).totals.tokens.total).toBe(110);
    });

    it('keeps same-population detail in one accounting capture for compact and detail sibling demands', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.usageEvent.create({ data: { accountId: account.id, observedAt: new Date(100),
            agentId: 'codex', source: 'runtime', scope: 'turn_delta', totalTokens: 7 } });
        const activity = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 },
            granularity: 'day', includeActivity: true, includeSeries: false });
        const detail = UsageAnalyticsQueryRequestSchema.parse({ ...activity, includeActivity: false, includeSeries: true });
        const transaction = db.$transaction;
        let normalAccountingReadsInTransaction = 0;
        const acquire = vi.fn(async (read: (tx: Tx) => Promise<unknown>, options?: Parameters<typeof transaction>[1]) =>
            transaction(tx => read(new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== '$queryRaw') return Reflect.get(target, property, receiver);
                    return async (...args: unknown[]) => {
                        const query = args[0] as { strings?: readonly string[] };
                        if (query.strings?.join('').includes('"captureKind"')) normalAccountingReadsInTransaction++;
                        return Reflect.apply(target.$queryRaw, target, args);
                    };
                },
            })), options));
        // This database-boundary observer handles the interactive overload used by the real snapshot owner.
        db.$transaction = acquire as unknown as typeof db.$transaction;
        try {
            const shared = await captureUsageAnalyticsBatch(account.id, [activity, detail]);
            const sharedSnapshots = [...shared.snapshots.values()];
            expect(sharedSnapshots[0]!.rows).toBe(sharedSnapshots[1]!.rows);
            const otherCompact = { ...activity, timeZoneOffsetMinutes: 60 };
            const compactSiblings = await captureUsageAnalyticsBatch(account.id, [activity, otherCompact]);
            const compactSnapshots = [...compactSiblings.snapshots.values()];
            expect(compactSnapshots[0]!.rows).toBe(compactSnapshots[1]!.rows);
            const distinct = { ...detail, dateRange: { startMs: 50, endMs: 200 } };
            const distinctDemands = await captureUsageAnalyticsBatch(account.id, [activity, distinct]);
            const distinctSnapshots = [...distinctDemands.snapshots.values()];
            expect(distinctSnapshots).toHaveLength(2);
            expect(distinctSnapshots[0]!.rows).toBe(distinctSnapshots[1]!.rows);
            expect(normalAccountingReadsInTransaction).toBe(0);
            expect(projectUsageAnalytics(sharedSnapshots[1]!, detail).totals.tokens.total).toBe(7);
            expect(projectUsageAnalytics(distinctSnapshots[1]!, distinct).totals.tokens.total).toBe(7);
        } finally { db.$transaction = transaction; }
    });

    it('preserves nullable measurements through PostgreSQL row transport and known-only aggregation', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const unknown = { accountId: account.id, observedAt: new Date(100), agentId: 'codex', source: 'runtime',
            scope: 'turn_delta', inputTokens: null, outputTokens: null, reasoningTokens: null, cacheReadTokens: null,
            cacheWriteTokens: null, totalTokens: null, reportedCostUsd: null, estimatedCostUsd: null, invoiceCostUsd: null,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } };
        await db.usageEvent.create({ data: unknown });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 } });
        const read = () => inTx(async tx => captureUsageAnalyticsInTx(tx, account.id, request), { readOnly: true });
        const first = await read();
        expect(first.rows[0]?.totalTokens).toBeNull();
        expect(projectUsageAnalytics(first, request).totals.tokens.total).toBeNull();
        await db.usageEvent.create({ data: { ...unknown, observedAt: new Date(101), inputTokens: 8, outputTokens: 2,
            reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 10, reportedCostUsd: 0.25,
            costSource: 'provider_reported' } });
        const mixed = projectUsageAnalytics(await read(), request);
        expect(mixed.totals.tokens.total).toBe(10);
        expect(mixed.coverage?.status).toBe('partial');
        expect(mixed.coverage?.reasons).toContain('unknown_token_categories');
    });

    it('preserves typed rows and projected results across replay, source, Account and half-open bounds', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        const subject = { kind: 'native', machineId: 'machine', agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
            sourceRootKey: 'root', nativeSessionKey: 'native' };
        const event = (id: string, accountId: string, observedAtMs: number, overrides: Record<string, unknown> = {}) => ({
            id, accountId, observedAt: new Date(observedAtMs), createdAt: new Date(observedAtMs + 1), agentId: 'claude',
            source: 'runtime', scope: 'turn_delta', inputTokens: 10, totalTokens: 10, estimatedCostUsd: 0.1,
            metadata: { accountingSubject: subject, usageAccounting: { path: 'runtime', status: 'available',
                historyComplete: true, inferenceId: id } }, ...overrides,
        });
        await db.usageEvent.createMany({ data: [
            event('before-replay', account.id, 100, { metadata: { accountingSubject: subject,
                usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, inferenceId: 'replay' } } }),
            event('baseline', account.id, 150, { scope: 'session_cumulative', isCumulative: true,
                inputTokens: 100, totalTokens: 100, metadata: { accountingSubject: subject } }),
            event('native-replay', account.id, 200, { source: 'native', metadata: JSON.stringify({ accountingSubject: subject,
                usageAccounting: { path: 'native', status: 'available', historyComplete: true, inferenceId: 'replay' } }) }),
            event('before-end', account.id, 249, { metadata: null, costBreakdown: '{"inputUsd":0.025}',
                billingContext: 'direct_paid', costSource: 'pricing_estimate' }),
            event('at-end', account.id, 250),
            event('after-end', account.id, 251),
            event('excluded-team', account.id, 210, { source: TEAM_CREDENTIAL_ONLY_USAGE_SOURCES[0] }),
            event('other-account', other.id, 215),
        ] });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 175, endMs: 250 },
            includeSeries: true, includeActivity: true, breakdowns: ['source'], includeInsights: false });
        const count: EventReadCount = { reads: 0, ormRows: 0 };
        const { rows, baseline } = await inTx(async tx => {
            // A non-UTC session must not shift the timestamp-without-time-zone predicate.
            await tx.$executeRaw`SET LOCAL TIME ZONE 'Europe/Amsterdam'`;
            const rows = await loadUsageEventsForQuery(countUsageEventReads(tx, count), account.id, request);
            const baseline = await tx.usageEvent.findMany({ where: { accountId: account.id,
                observedAt: { lt: new Date(request.dateRange!.endMs!) },
                source: { notIn: [...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES] } }, orderBy: { observedAt: 'asc' } });
            return { rows, baseline };
        }, { readOnly: true, isolationLevel: 'Serializable' });
        expect(rows.map(row => row.id)).toEqual(['before-replay', 'baseline', 'native-replay', 'before-end']);
        const decodedMetadata = (value: unknown): unknown => typeof value === 'string' ? JSON.parse(value) : value;
        expect(rows.map(row => ({ ...row, metadata: decodedMetadata(row.metadata) })))
            .toEqual(baseline.map(row => Object.fromEntries(Object.keys(rows[0]!).map(key => [key,
                key === 'metadata' ? decodedMetadata(row.metadata) : Reflect.get(row, key)]))));
        expect(rows.slice(0, 3).every(row => typeof row.metadata === 'string'), 'leave PostgreSQL metadata opaque until commit').toBe(true);
        expect(count).toEqual({ reads: 1, ormRows: 0 });
        const ordinaryCount: EventReadCount = { reads: 0, ormRows: 0 };
        const captured = await inTx(tx => captureUsageAnalyticsInTx(countUsageEventReads(tx, ordinaryCount), account.id, request),
            { readOnly: true, isolationLevel: 'Serializable' });
        const scalarSnapshot = { ...captured, rows: baseline };
        expect(projectUsageAnalytics(captured, request)).toEqual(projectUsageAnalytics(scalarSnapshot, request, undefined,
            projectUsageAnalyticsPopulation(scalarSnapshot, request)));
        expect(ordinaryCount).toEqual({ reads: 1, ormRows: 0 });
        const emptyCount: EventReadCount = { reads: 0, ormRows: 0 };
        const empty = await inTx(tx => captureUsageAnalyticsInTx(countUsageEventReads(tx, emptyCount),
            account.id, UsageAnalyticsQueryRequestSchema.parse({ dateRange: { endMs: 100 } })),
        { readOnly: true, isolationLevel: 'Serializable' });
        expect(empty.rows).toEqual([]);
        expect(emptyCount).toEqual({ reads: 1, ormRows: 0 });
        // An empty population is known zero; the nonempty unknown-only control above stays null.
        expect(projectUsageAnalytics(empty, UsageAnalyticsQueryRequestSchema.parse({ dateRange: { endMs: 100 } }))
            .totals.tokens.total).toBe(0);
    });

    it('keeps opaque native competitors, fallback baselines and malformed historical metadata coherent', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: account.id,
            tag: 'candidate-attribution', encryptionMode: 'e2ee', metadata: 'ciphertext' } });
        const subject = { kind: 'native', machineId: ' machine ',
            agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
            sourceRootKey: ' root ', nativeSessionKey: ' native ' };
        const event = (id: string, at: number, metadata: Prisma.InputJsonValue, tokens: number,
            cumulative = false, sessionId: string | null = null) => ({
            id, accountId: account.id, observedAt: new Date(at), createdAt: new Date(at),
            agentId: 'claude', machineId: 'machine', source: 'native', metadata, sessionId,
            scope: cumulative ? 'session_cumulative' : 'turn_delta', isCumulative: cumulative,
            inputTokens: tokens, totalTokens: tokens,
        });
        await db.usageEvent.createMany({ data: [
            event('candidate-native-baseline', 100, JSON.stringify({ accountingSubject: subject }), 100, true, session.id),
            event('candidate-native-current', 200, { accountingSubject: subject }, 110, true, session.id),
            event('candidate-fallback-baseline', 100, { usageAccounting: { nativeSessionId: ' \uFEFFfallback\u2003 ' } }, 40, true),
            event('candidate-fallback-current', 200, JSON.stringify({ usageAccounting: { nativeSessionId: 'fallback' } }), 45, true),
            event('candidate-malformed', 100, '{invalid json', 999),
            event('candidate-unrelated', 100, { accountingSubject: { ...subject, sourceRootKey: 'another root' } }, 999, false, session.id),
        ] });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 175, endMs: 250 },
            includeSeries: true, includeActivity: true, breakdowns: ['source'] });
        const captured = await inTx(tx => captureUsageAnalyticsInTx(tx, account.id, request),
            { readOnly: true, isolationLevel: 'Serializable' });
        expect(prepareUsageAnalyticsSnapshot(captured, request).rows,
            'canonical admission excludes conservative SQL competitors sharing Session attribution').toHaveLength(4);
        const control = { ...captured, rows: await inTx(tx => loadUsageEventsForQuery(tx, account.id, request)),
            rawEvidenceRows: undefined, evidenceRows: undefined, replayContext: undefined, normalizedEvidenceById: undefined };
        expect(projectUsageAnalytics(captured, request)).toEqual(projectUsageAnalytics(control, request));
        expect(projectUsageAnalytics(captured, request).totals.tokens.total).toBe(15);
    });

    it('keeps candidate work proportional to unique histories when window and subject branches overlap', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const subject = { kind: 'native', machineId: 'machine',
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: 'root', nativeSessionKey: 'native' };
        const rows = Array.from({ length: 16 }, (_, index) => ({
            id: `candidate-overlap-${index}`,
            accountId: account.id,
            observedAt: new Date(200 + index),
            createdAt: new Date(200 + index),
            agentId: 'codex', machineId: 'machine', source: 'native', metadata: { accountingSubject: subject },
            scope: 'session_cumulative', isCumulative: true,
            inputTokens: index + 1, totalTokens: index + 1,
        }));
        await db.usageEvent.createMany({ data: [
            { id: 'candidate-overlap-baseline', accountId: account.id, observedAt: new Date(100), createdAt: new Date(100),
                agentId: 'codex', machineId: 'machine', source: 'native', metadata: { accountingSubject: subject },
                scope: 'session_cumulative', isCumulative: true, inputTokens: 1, totalTokens: 1 },
            ...rows,
        ] });
        let candidateSql: Prisma.Sql | undefined;
        try {
            const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 200, endMs: 300 } });
            const captured = await inTx(tx => captureUsageAnalyticsInTx(new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== '$queryRaw') return Reflect.get(target, property, receiver);
                    return async (...args: unknown[]) => {
                        const input = args[0] as { strings?: readonly string[]; raw?: readonly string[] } | undefined;
                        const statement = input?.strings ?? input?.raw ?? [];
                        if (statement.some(part => part.includes('), candidates AS MATERIALIZED'))) candidateSql = args[0] as Prisma.Sql;
                        return Reflect.apply(target.$queryRaw, target, args);
                    };
                },
            }), account.id, request),
                { readOnly: true, isolationLevel: 'Serializable' });
            expect(captured.rows).toHaveLength(17);
            expect(candidateSql).toBeDefined();
            if (!candidateSql) return;
            type PlanNode = { 'Node Type'?: string; 'Subplan Name'?: string; 'Actual Rows'?: number; Filter?: string; Plans?: PlanNode[] };
            const [plan] = await db.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                prismaRuntime.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${candidateSql}`);
            const find = (node: PlanNode, type: string): PlanNode | undefined =>
                node['Node Type'] === type ? node : node.Plans?.map(child => find(child, type)).find(Boolean);
            // PREPARE retains parameters: EXPLAIN GENERIC_PLAN through Prisma's
            // bound-query protocol substitutes values before PostgreSQL plans it.
            const literal = (value: unknown): string => {
                if (typeof value === 'string') return `E'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
                if (Array.isArray(value)) return `ARRAY[${value.map(literal).join(',')}]::text[]`;
                if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
                throw new Error('Candidate fixture binds text, text arrays, and safe integers only');
            };
            const statement = candidateSql;
            const generic = await inTx(async tx => {
                await tx.$executeRawUnsafe('SET LOCAL plan_cache_mode=force_generic_plan');
                await tx.$executeRawUnsafe(`PREPARE usage_candidate_cost AS ${statement.text}`);
                try {
                    return await tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                        `EXPLAIN (ANALYZE, FORMAT JSON) EXECUTE usage_candidate_cost(${statement.values.map(literal).join(',')})`);
                } finally { await tx.$executeRawUnsafe('DEALLOCATE usage_candidate_cost'); }
            }, { readOnly: true, isolationLevel: 'Serializable' });
            const unindexedArrayFilters = (node: PlanNode): number =>
                (node.Filter && /\bANY\s*\(\s*\$\d+/.test(node.Filter) ? 1 : 0)
                + (node.Plans ?? []).reduce((count, child) => count + unindexedArrayFilters(child), 0);
            expect(unindexedArrayFilters(generic[0]?.['QUERY PLAN']?.[0]?.Plan ?? {}),
                'generic plans must not compare each history row with the entire parameter array').toBe(0);
            const append = find(plan?.['QUERY PLAN']?.[0]?.Plan ?? {}, 'Append');
            expect(append?.['Actual Rows'], 'candidate branches must not re-emit admitted window rows').toBeLessThanOrEqual(17);
            const findHistory = (node: PlanNode): PlanNode | undefined =>
                node['Subplan Name'] === 'CTE candidates' ? node : node.Plans?.map(findHistory).find(Boolean);
            for (const value of [plan, generic[0]]) {
                const history = findHistory(value?.['QUERY PLAN']?.[0]?.Plan ?? {});
                expect(history?.['Actual Rows'], 'admitted window rows bypass historical metadata materialization in both plan modes').toBe(1);
            }
        } finally {
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('preserves full replay with flat decode and admission work as unrelated history grows', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const prefix = 'accounting-window-work-';
        const request = UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs: 1_000, endMs: 2_000 },
            filters: { machineIds: ['selected-machine'] },
            breakdowns: ['model'], includeMessageStats: false,
        });
        const event = (index: number, at: number, machineId: string, totalTokens: number) => ({
            id: prefix + index, accountId: account.id, observedAt: new Date(at), createdAt: new Date(at),
            source: 'native', scope: 'session_cumulative', isCumulative: true, agentId: 'codex',
            machineId, modelId: 'counted-model', inputTokens: totalTokens, totalTokens,
            metadata: {
                captureCountMarker: prefix,
                accountingSubject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'counted-root', nativeSessionKey: machineId },
                usageAccounting: { path: 'native', status: 'available', historyComplete: true },
            },
        });
        const required = [
            event(0, 900, 'selected-machine', 100),
            event(1, 1_000, 'selected-machine', 103),
            event(2, 1_250, 'selected-machine', 106),
            event(3, 1_500, 'selected-machine', 110),
        ];
        const historySize = 256;
        await db.usageEvent.createMany({ data: required });

        async function measure() {
            let packedDecodes = 0;
            let admissions = 0;
            const parse = JSON.parse;
            const readMetadata = usageContracts.readUsageAccountingMetadata;
            const decode = vi.spyOn(JSON, 'parse').mockImplementation((...args: Parameters<typeof JSON.parse>) => {
                const value: unknown = parse(...args);
                if (Array.isArray(value) && (value[0] === 'body' || value[0] === 'evidence')
                    && typeof value[1] === 'string' && value[1].startsWith(prefix)) packedDecodes++;
                return value;
            });
            const admit = vi.spyOn(usageContracts, 'readUsageAccountingMetadata').mockImplementation(metadata => {
                if (metadata && typeof metadata === 'object' && Reflect.get(metadata, 'captureCountMarker') === prefix) admissions++;
                return readMetadata(metadata);
            });
            try {
                const captured = await inTx(tx => captureUsageAnalyticsInTx(tx, account.id, request), { readOnly: true });
                const value = await projectUsageAnalyticsAsync(captured, request);
                return { value, work: { packedDecodes, admissions } };
            } finally {
                decode.mockRestore();
                admit.mockRestore();
            }
        }

        const small = await measure();
        await db.usageEvent.createMany({ data: Array.from({ length: historySize }, (_, index) =>
            event(index + required.length, index + 1, 'unrelated-machine', index + 1)) });
        const large = await measure();
        const fullReplay = await inTx(async tx => ({
            rows: await loadUsageEventsForQuery(tx, account.id, request),
            legacyReports: await loadRetainedLegacyUsageReports(tx, account.id, request),
            priceCatalog: await captureUsageModelPriceCatalog(tx),
            messageCountsBySession: undefined,
        }), { readOnly: true, isolationLevel: 'Serializable' });
        const reference = await projectUsageAnalyticsAsync(fullReplay, request);
        expect(reference.totals.tokens.total).toBe(10);
        expect(small.value).toEqual(reference);
        expect(large.value).toEqual(reference);

        expect(small.work).toEqual({ packedDecodes: 4, admissions: 4 });
        expect(large.work).toEqual(small.work);
    });

    it('matches full Accounting replay over retained reports, mixed sources and mutable history', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const day = 86_400_000;
        const end = Date.UTC(2026, 8, 1);
        const start = end - 90 * day;
        const createSession = (tag: string) => db.session.create({ data: {
            accountId: account.id, tag, encryptionMode: 'e2ee', metadata: 'fixture',
        } });
        const [legacy, competing, deleted] = await Promise.all([
            createSession('retained-report'), createSession('competing-report'), createSession('deleted-usage'),
        ]);
        const subject = { kind: 'native', machineId: 'replay-machine',
            agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, sourceRootKey: 'replay-root', nativeSessionKey: 'replay-native' };
        const facts = (source: 'runtime' | 'native', subjectKey: string, options: Prisma.InputJsonObject = {}) => ({
            accountingSubject: { ...subject, nativeSessionKey: subjectKey },
            usageAccounting: { path: source, status: 'available', historyComplete: true, ...options },
        });
        const event = (key: string, at: number, overrides: Partial<Prisma.UsageEventCreateManyInput> = {}) => ({
            id: 'window-reference-' + key, accountId: account.id, observedAt: new Date(at), createdAt: new Date(at),
            source: 'runtime', scope: 'turn_delta', agentId: 'claude', modelId: 'synthetic-priced',
            machineId: subject.machineId, inputTokens: 5, outputTokens: 0, reasoningTokens: 0,
            cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 5,
            reportedCostUsd: 0.05, costSource: 'provider_reported',
            metadata: facts('runtime', key), ...overrides,
        });
        const cumulative = (key: string, at: number, tokens: number, runtime: string, sequence: number, epoch: string) =>
            event(key, at, { scope: 'session_cumulative', isCumulative: true, inputTokens: tokens, totalTokens: tokens,
                reportedCostUsd: tokens / 100, metadata: facts('runtime', 'persistent-counter', {
                    counterEpoch: epoch, runtimeEventOrder: { runtimeIncarnationId: runtime, sequence },
                }) });
        await db.usageEvent.createMany({ data: [
            cumulative('old-runtime-anchor', start - 2 * day, 100, 'before-restart', 7, 'before-reset'),
            event('before-detail-boundary', start - 1),
            cumulative('new-runtime', start, 118, 'after-restart', 1, 'before-reset'),
            cumulative('reset', start + day, 4, 'after-restart', 2, 'after-reset'),
            event('overlap-runtime', start + 2 * day, { sessionId: competing.id,
                metadata: facts('runtime', 'overlap', { inferenceId: 'one-inference',
                    runtimeEventOrder: { runtimeIncarnationId: 'same-runtime', sequence: 3 } }) }),
            event('overlap-native', start + 2 * day + 1, { source: 'native', sessionId: competing.id,
                inputTokens: 9_000, totalTokens: 9_000, metadata: JSON.stringify(facts('native', 'overlap', {
                    inferenceId: 'one-inference',
                })) }),
            event('unpriced', end - 5 * day, { modelId: 'synthetic-unpriced', reportedCostUsd: null, costSource: null }),
            event('unknown', end - 4 * day, { modelId: 'synthetic-unpriced', inputTokens: null,
                totalTokens: null, reportedCostUsd: null, costSource: null }),
            event('deleted-session', end - 3 * day, { sessionId: deleted.id }),
            event('team', end - 2 * day, { source: TEAM_CREDENTIAL_ONLY_USAGE_SOURCES[0], totalTokens: 50_000 }),
            event('exclusive-end', end, { totalTokens: 50_000 }),
        ] });
        await db.usageReport.createMany({ data: [legacy, competing].map((session, index) => ({
            accountId: account.id, sessionId: session.id, key: 'v02-accounting',
            data: { tokens: { total: index ? 80_000 : 7, input: index ? 80_000 : 7 }, cost: { total: 0.07 } },
            createdAt: new Date(start - 3 * day), updatedAt: new Date(start + 3 * day),
        })) });
        const request = (startMs: number, endMs: number, sessionId?: string) => UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs, endMs }, filters: sessionId ? { sessionIds: [sessionId] } : undefined,
            breakdowns: ['model', 'source'], includeActivity: true, includeSeries: true, includePriceCatalog: true,
            includeMessageStats: false,
        });
        async function compare(query: ReturnType<typeof request>) {
            const { candidate, reference } = await inTx(async tx => ({
                candidate: await captureUsageAnalyticsInTx(tx, account.id, query),
                // Use the entire retained prefix independently of candidate-body or scope selection.
                reference: {
                    rows: await loadUsageEventsForQuery(tx, account.id, query),
                    legacyReports: await loadRetainedLegacyUsageReports(tx, account.id, query),
                    priceCatalog: await captureUsageModelPriceCatalog(tx),
                    messageCountsBySession: query.includeMessageStats || query.includeInsights
                        ? await loadUsageMessageCountsBySessionInTx(tx, account.id, query) : undefined,
                },
            }), { readOnly: true, isolationLevel: 'Serializable' });
            const referenceAnswer = await projectUsageAnalyticsAsync(reference, query);
            const candidateAnswer = await projectUsageAnalyticsAsync(candidate, query);
            expect(withUnorderedCoverageSources(candidateAnswer)).toEqual(withUnorderedCoverageSources(referenceAnswer));

            const input = usageContracts.UsageAnalyticsQueryBatchRequestSchema.parse({
                queries: [query], contributionQueries: [query], sessionQueries: [query],
            });
            const single = new Set([usageContracts.getUsageAnalyticsQueryRequestKey(query)]);
            const previous = await projectUsageAnalyticsBatch(await captureUsageAnalyticsBatch(account.id, [query], undefined, single),
                [query], true, true, undefined, input);
            const expected = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(previous, input, true));
            const running = startUsageAnalyticsBatch(account.id, input, input.queries, () => false);
            const actual = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(await running.result, input, true, undefined, running.pageSources));
            expect(JSON.parse(JSON.stringify(actual.contributionPages))).toEqual(JSON.parse(JSON.stringify(expected.contributionPages)));
            const comparable = (batch: typeof actual) => batch.results.map(result => 'value' in result ? {
                totals: result.value.totals, coverage: result.value.coverage, series: result.value.series,
                breakdowns: result.value.breakdowns, sessionIds: result.value.sessionIds, sessionMembership: result.value.sessionMembership,
                summary: result.value.summary,
            } : result);
            expect(JSON.parse(JSON.stringify(comparable(actual)))).toEqual(JSON.parse(JSON.stringify(comparable(expected))));
            return referenceAnswer;
        }

        const detail = request(start, end);
        const first = await compare(detail);
        // Linked modern observations before the report's cutoff consume its residual.
        expect(first.totals.tokens.total).toBe(80_039);
        expect((await compare(request(start, end, competing.id))).totals.tokens.total).toBe(80_000);
        expect(first.coverage?.sources?.length).toBeGreaterThan(0);
        expect((await compare(request(start, end, legacy.id))).totals.tokens.total).toBe(7);
        expect((await compare(request(end - day, end))).totals.tokens.total).toBe(0);
        expect((await compare(request(start - 10 * day, start - day))).totals.tokens.total).toBe(100);
        expect((await compare(request(start - 20 * day, start - 10 * day))).totals.tokens.total).toBe(0);

        await db.usageEvent.update({ where: { id: 'window-reference-overlap-runtime' },
            data: { inputTokens: 8, totalTokens: 8, reportedCostUsd: 0.08 } });
        const corrected = await compare(detail);
        expect(corrected.totals.tokens.total).toBe(first.totals.tokens.total);
        await db.usageEvent.create({ data: cumulative('late-anchor', start - day, 105, 'before-restart', 8, 'before-reset') });
        const withLateAnchor = await compare(detail);
        expect(withLateAnchor.totals.tokens.total).toBe((corrected.totals.tokens.total ?? 0) - 5);
        await db.session.delete({ where: { id: deleted.id } });
        const afterDeletion = await compare(detail);
        expect(afterDeletion.totals.tokens.total).toBe(withLateAnchor.totals.tokens.total);
        expect((await compare(request(start, end, deleted.id))).totals.tokens.total).toBe(0);

        // Preserve sparse category and cost baselines, decreasing counters in
        // one epoch, settlement, and a later snapshot from the same subject.
        const sparse = (key: string, at: number, values: Partial<Prisma.UsageEventCreateManyInput>) =>
            event(key, at, { scope: 'session_cumulative', isCumulative: true, source: 'native',
                metadata: facts('native', 'sparse-native-no-Session', { counterEpoch: 'same-epoch' }), ...values });
        await db.usageEvent.createMany({ data: [
            sparse('sparse-baseline', start - day, { inputTokens: 45, outputTokens: 5, totalTokens: 50 }),
            sparse('sparse-snapshot', start + day, { inputTokens: null, outputTokens: 8, totalTokens: 53,
                reportedCostUsd: null }),
            sparse('decrease-reset', start + 2 * day, { inputTokens: 1, outputTokens: null, totalTokens: 1 }),
            sparse('native-final', start + 3 * day, { scope: 'session_final', inputTokens: 7, totalTokens: 7 }),
            sparse('native-post-final', start + 4 * day, { inputTokens: 20, totalTokens: 20 }),
            event('delayed-duplicate', start + 5 * day, { sessionId: competing.id, inputTokens: 6, totalTokens: 6,
                metadata: facts('runtime', 'overlap', { inferenceId: 'one-inference',
                    runtimeEventOrder: { runtimeIncarnationId: 'same-runtime', sequence: 1 } }) }),
        ] });
        await compare(detail);
        await compare({ ...detail, dateRange: { startMs: start + day, endMs: end + day } });
        await db.usageEvent.deleteMany({ where: { accountId: account.id, observedAt: { lt: new Date(start) } } });
        await compare(detail);
        const historicalCoverage = await compare(request(end - day, end));
        expect(historicalCoverage.coverage?.sources.length).toBeGreaterThan(0);

        const activity = { ...detail, includeMessageStats: true, includeInsights: true,
            includeModelTimeline: true, includeLeaders: true };
        const noMessages = await compare(activity);
        expect(noMessages.messageStats?.messageCount).toBe(0);
        await db.sessionMessage.create({ data: { sessionId: competing.id, seq: 1, content: { t: 'encrypted', c: 'fixture' },
            createdAt: new Date(start + 5 * day) } });
        expect((await compare(activity)).messageStats?.messageCount).toBe(1);

        applyEnvValues({ HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED: 'true' });
        const catalog = (inputUsdPerMillion: number) => JSON.stringify({ v: 1,
            models: { 'synthetic-priced': { inputUsdPerMillion, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: Date.now(),
                revision: 'differential-catalog', fetchStatus: 'ready' } });
        try {
            await db.simpleCache.create({ data: { key: USAGE_MODEL_PRICE_CACHE_KEY, value: catalog(2) } });
            const priceQuery = { ...detail, costMode: 'api_equivalent' as const };
            const beforeTariff = await compare(priceQuery);
            await db.simpleCache.update({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY }, data: { value: catalog(3) } });
            expect((await compare(priceQuery)).costPresentation?.effectiveUsd)
                .not.toBe(beforeTariff.costPresentation?.effectiveUsd);
        } finally {
            await db.simpleCache.deleteMany({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY } });
            applyEnvValues({ HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED: 'false' });
        }
    });

    it('keeps bounded coverage witnesses ordered with hash aggregation on and off', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: 'coverage-order', encryptionMode: 'plain', metadata: '{}',
        } });
        const event = { accountId: account.id, agentId: 'claude', scope: 'turn_delta', totalTokens: 1 };
        const candidate = (suffix: string, observedMs: number, createdMs: number, status: 'available' | 'partial' | 'unknown',
            sessionId?: string) => ({
            ...event, id: `${account.id}-${suffix}`, source: suffix, sessionId,
            observedAt: new Date(observedMs), createdAt: new Date(createdMs),
            metadata: { usageAccounting: { path: 'native', status, historyComplete: status === 'available' } },
        });
        await db.usageEvent.createMany({ data: [
            candidate('z-window', 1_100, 1_105, 'unknown', session.id),
            candidate('l-window', 1_200, 1_220, 'available'),
            candidate('m-window', 1_200, 1_210, 'partial'),
            candidate('a-window', 1_200, 1_210, 'available'),
            candidate('h-candidate', 500, 500, 'available', session.id),
            { ...event, source: 'old-only', observedAt: new Date(10) },
            { ...event, source: 'old-only', observedAt: new Date(20) },
        ] });
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1_000, endMs: 3_000 } });
        for (const hashAgg of ['on', 'off'] as const) {
            const rows = await inReadSnapshot(async tx => {
                await tx.$executeRaw(prismaRuntime.sql`SET LOCAL enable_hashagg = ${prismaRuntime.raw(hashAgg)}`);
                return loadUsageAccountingRowsForQuery(tx, account.id, [query]);
            });
            const witnesses = rows.filter(row => row.captureKind === 'body');
            const coverage = projectUsageCoverageEvidence(witnesses);

            expect.soft({
                sources: coverage.sources.map(({ source, eventCount }) => [source, eventCount]),
                reasons: coverage.reasons,
            }, `enable_hashagg = ${hashAgg}`).toEqual({
                sources: [
                    ['h-candidate', 1], ['z-window', 1], ['a-window', 1], ['m-window', 1], ['l-window', 1],
                ],
                reasons: ['incomplete_history', 'unknown_source'],
            });

            // A later witness for the same source must not displace its earlier
            // witness, even if a historical representative arrives first.
            const later = { ...witnesses.find(row => row.source === 'z-window')!,
                id: `${account.id}-later-z`, observedAt: new Date(2_000), createdAt: new Date(2_000) };
            const reordered = projectUsageCoverageEvidence([later, ...witnesses.reverse()]);
            expect.soft(reordered.reasons, `reordered enable_hashagg = ${hashAgg}`)
                .toEqual(['incomplete_history', 'unknown_source']);
            expect.soft(reordered.sources.map(({ source, eventCount }) => [source, eventCount]),
                `reordered enable_hashagg = ${hashAgg}`).toEqual([
                ['h-candidate', 1], ['z-window', 2], ['a-window', 1], ['m-window', 1], ['l-window', 1],
            ]);
        }
    });

    it('excludes independent earlier native subjects under Session, project and agent filters', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: 'grouped-native', encryptionMode: 'plain', metadata: '{}',
        } });
        const subject = { kind: 'native', machineId: 'claude-machine',
            agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, sourceRootKey: 'coverage-root',
            nativeSessionKey: 'coverage-native', linkedSessionId: session.id };
        const history = { accountId: account.id, sessionId: session.id, agentId: 'claude', machineId: subject.machineId,
            projectKey: 'coverage-project', source: 'native:claude', scope: 'turn_delta',
            observedAt: new Date(10), createdAt: new Date(10), totalTokens: 1 };
        await db.usageEvent.createMany({ data: [
            ...(['partial', 'unknown'] as const).flatMap((status, index) => [1, 2].map(copy => ({
                ...history, id: `${account.id}-native-${index}-${copy}`,
                metadata: { accountingSubject: subject, usageAccounting: { path: 'native', status } },
            }))),
            { ...history, sessionId: null, agentId: 'codex', projectKey: 'other-project', source: 'codex-native-accounting',
                observedAt: new Date(2_000), metadata: { usageAccounting: { path: 'native', status: 'available' } } },
        ] });
        const queries = [{ sessionIds: [session.id] }, { projectKeys: [history.projectKey] }, { agentIds: [history.agentId] }]
            .map(filters => UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1_000, endMs: 3_000 }, filters }));
        const snapshot = await inTx(tx => captureUsageAnalyticsBatchInTx(tx, account.id, queries), { readOnly: true });
        const { results } = await projectUsageAnalyticsBatch(snapshot, queries, false);
        expect(results).toHaveLength(queries.length);
        for (const result of results) {
            expect(result).toMatchObject({ value: { coverage: { sources: [] } } });
        }
    });

    it('reduces unrelated Session history and matches full-body results for two windows', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const sessionId = (index: number) => `${account.id}-session-${index}`;
        await db.session.createMany({ data: Array.from({ length: 3_044 }, (_, index) => ({
            id: sessionId(index), tag: sessionId(index), accountId: account.id, encryptionMode: 'plain', metadata: '{}',
        })) });
        await db.$executeRaw`
            INSERT INTO "UsageEvent" ("id", "accountId", "sessionId", "machineId", "observedAt", "agentId",
                "source", "scope", "inputTokens", "totalTokens", "metadata", "updatedAt")
            SELECT ${account.id} || '-event-' || n, ${account.id},
                ${account.id} || '-session-' || fixture.session_index,
                'machine-' || (fixture.session_index % 74),
                CASE WHEN n <= 100000 THEN timestamp '1970-01-01' + n * interval '1 millisecond'
                    ELSE timestamp '1970-01-01' + n * interval '1 millisecond' + interval '1 day' END,
                'codex', 'runtime', 'turn_delta', 1, 1,
                '{"usageAccounting":{"path":"runtime","status":"available","historyComplete":true}}'::jsonb, now()
            FROM generate_series(1, 106868) AS n
            CROSS JOIN LATERAL (SELECT CASE WHEN n <= 100000 THEN n % 3042 ELSE n % 16 END AS session_index) fixture`;
        const earlierStart = 86_400_000;
        const earlierEnd = earlierStart + 105_000;
        const laterStart = earlierStart + 86_400_000;
        const laterEnd = laterStart + 100;
        // Two adjacent cumulative bodies straddle a window start, an opaque
        // native stream carries a baseline, and a released report overlaps
        // linked modern history in the other window.
        const modern = { accountId: account.id, agentId: 'codex', source: 'runtime', scope: 'turn_delta' };
        const native = { ...modern, source: 'native', scope: 'session_cumulative', isCumulative: true,
            metadata: { usageAccounting: { path: 'native', nativeSessionKey: 'a'.repeat(64), historyComplete: true } } };
        await db.usageEvent.createMany({ data: [
            { ...modern, sessionId: sessionId(3_042), scope: 'session_cumulative', isCumulative: true,
                observedAt: new Date(earlierStart - 1), inputTokens: 10, totalTokens: 10 },
            { ...modern, sessionId: sessionId(3_042), scope: 'session_cumulative', isCumulative: true,
                observedAt: new Date(earlierStart), inputTokens: 15, totalTokens: 15 },
            { ...native, observedAt: new Date(earlierStart - 1), inputTokens: 30, totalTokens: 30 },
            { ...native, observedAt: new Date(laterStart + 1), inputTokens: 60, totalTokens: 60 },
            { ...modern, sessionId: sessionId(3_043), observedAt: new Date(earlierEnd + 1), inputTokens: 20, totalTokens: 20 },
            { ...modern, sessionId: sessionId(3_043), observedAt: new Date(laterStart + 20), inputTokens: 30, totalTokens: 30 },
        ] });
        const cutoff = new Date(laterStart + 10);
        await db.usageReport.create({ data: { accountId: account.id, sessionId: sessionId(3_043), key: 'released',
            createdAt: cutoff, updatedAt: cutoff, data: { tokens: { input: 100, total: 100 }, cost: { total: 3 } } } });

        const queries = [
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: earlierStart, endMs: earlierEnd }, includeActivity: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: laterStart, endMs: laterEnd }, includeActivity: true }),
        ];
        const count: EventReadCount = { reads: 0, ormRows: 0, rowCounts: [] };
        const readStartedAt = performance.now();
        const snapshot = await inTx(tx => captureUsageAnalyticsBatchInTx(countUsageEventReads(tx, count), account.id, queries),
            { readOnly: true, isolationLevel: 'Serializable' });
        const readMs = performance.now() - readStartedAt;
        const timing = new UsageQueryTiming();
        const result = await projectUsageAnalyticsBatch(snapshot, queries, true, false, timing);
        console.info(JSON.stringify({ kind: 'usage-session-history', statements: count.reads,
            rows: count.rowCounts, readMs, foldMs: timing.durations.fold }));

        const unbounded = UsageAnalyticsQueryRequestSchema.parse({});
        const full = await inTx(tx => captureUsageAnalyticsBatchInTx(tx, account.id, [...queries, unbounded]),
            { readOnly: true, isolationLevel: 'Serializable' });
        expect(result.results.every(row => 'value' in row)).toBe(true);
        const reference = await projectUsageAnalyticsBatch(full, queries, true);
        // The unbounded storage plan can encounter sources in a different
        // order. The three-event test checks the bounded order directly.
        const comparable = (batch: typeof result) => ({ ...batch, results: batch.results.map(row =>
            'value' in row ? { ...row, value: withUnorderedCoverageSources(row.value) } : row) });
        expect(comparable(result)).toEqual(comparable(reference));
        expect(count).toMatchObject({ reads: 1, ormRows: 0 });
        // The 16 active Sessions have 527 earlier bodies and 6,868 recent
        // rows. The remaining captures are six mixed bodies and one report.
        expect(count.rowCounts).toEqual([527 + 6_868 + 6 + 1]);
    });

    it('reads full bodies for demanded histories and omits unrelated coverage', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.$executeRaw`INSERT INTO "UsageEvent" ("id", "accountId", "observedAt", "agentId", "source", "scope",
            "inputTokens", "totalTokens", "estimatedCostUsd", "updatedAt")
            SELECT 'scale-' || n::text, ${account.id}, to_timestamp(n) AT TIME ZONE 'UTC', 'codex', 'runtime',
                'turn_delta', 1, 1, 0.01, now() FROM generate_series(1, 101518) AS n`;
        await db.$executeRawUnsafe('ANALYZE "UsageEvent"');
        const request = UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs: 68017_000, endMs: 101519_000 },
        });
        const count: EventReadCount = { reads: 0, ormRows: 0, rowCounts: [], metadataRows: 0, bodyRows: 0 };
        const captured = await inTx(tx => captureUsageAnalyticsInTx(countUsageEventReads(tx, count),
            account.id, request), { readOnly: true, isolationLevel: 'Serializable' });
        expect(count.bodyRows).toBe(33_502);
        expect(captured.rows).toHaveLength(33_502);
        expect(prepareUsageAnalyticsSnapshot(captured, request).rows).toHaveLength(33_502);
        const baselineRows = await inTx(tx => loadUsageEventsForQuery(tx, account.id, request),
            { readOnly: true, isolationLevel: 'Serializable' });
        expect(baselineRows).toHaveLength(101_518);
        expect(projectUsageAnalytics(captured, request)).toEqual(projectUsageAnalytics({
            rows: baselineRows, legacyReports: captured.legacyReports, priceCatalog: captured.priceCatalog,
            messageCountsBySession: undefined,
        }, request));
        expect(count).toMatchObject({ reads: 1, ormRows: 0, rowCounts: [33_502], metadataRows: 33_502, bodyRows: 33_502 });
    });
});
