import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { finishUsageCountDiscovery, querySettledUsage, seedCountedUsageEvents, seedCountedUsageReport } from './counted/usageCount.testkit';
import { noteUsageWritten } from './counted/noteUsageWritten';
import { settleUsageCount } from './counted/usageCount';
import { usageCountEventIdentitySelect } from './counted/usageCountedSubject';
import { captureUsageAnalyticsBatch, captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from './query/readUsageAnalyticsBatch';
import { USAGE_MODEL_PRICE_CACHE_KEY } from './usageModelPriceCatalog';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from './usageSourceClassifier';
import { recordNativeUsageEventBatch } from './usageWriteService';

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
        await finishUsageCountDiscovery();
    }, 120_000);

    afterAll(async () => {
        try { await shutdownDbClient(); } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('uses same-instant cumulative history as the baseline for a later quarter', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'older-pages', encryptionMode: 'plain', metadata: '{}' } });
        const seed = { accountId, sessionId, agentId: 'codex', source: 'codex_app_server', scope: 'session_cumulative', isCumulative: true };
        const quarter = 900_000;
        await seedCountedUsageEvents({ data: [
            ...Array.from({ length: 1_200 }, (_, index) => ({ ...seed, id: `${accountId}-${String(1_199 - index).padStart(4, '0')}`,
                observedAt: new Date(500), createdAt: new Date(501 + index), totalTokens: index + 1 })),
            { ...seed, observedAt: new Date(quarter + 2_000), createdAt: new Date(quarter + 2_000), totalTokens: 1_207 },
        ] });
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: quarter, endMs: 2 * quarter } });
        expect((await querySettledUsage(accountId, query)).totals.tokens.total).toBe(7);
    });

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

    it('serves 53 Accounting slices including a filtered view in one HTTP response', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await seedCountedUsageEvents({ data: { accountId: account.id, observedAt: new Date(100),
            agentId: 'codex', machineId: 'today-machine', source: 'runtime', scope: 'turn_delta', totalTokens: 7 } });
        await settleUsageCount(account.id);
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
        });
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

    it('accepts historical string metadata in the HTTP batch', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await seedCountedUsageEvents({ data: Array.from({ length: 32 }, (_, index) => {
            const metadata = { usageAccounting: { path: 'native', status: 'available', historyComplete: true, asOfMs: 100 + index } };
            return {
                accountId: account.id, observedAt: new Date(100 + index), source: 'native',
                scope: 'turn_delta', agentId: 'codex', totalTokens: 1,
                metadata: index === 0 ? JSON.stringify(metadata) : metadata,
            };
        }) });
        await settleUsageCount(account.id);
        const query = { dateRange: { startMs: 100, endMs: 200 }, includeSeries: false };
        const body = { queries: [query, { ...query, includeSeries: true },
            { ...query, dateRange: { startMs: 100, endMs: 116 } }], contributionQueries: [] };
        await withAuthenticatedTestApp(app => registerAccountUsageRoutes(app), async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { 'x-test-user-id': account.id }, payload: body });
            expect(response.statusCode, response.body).toBe(200);
            const batch = UsageAnalyticsQueryBatchResponseSchema.parse(response.json());
            expect(batch.results.map(row => 'value' in row ? row.value.totals.tokens.total : row.error))
                .toEqual([32, 32, 16]);
        });
    });

    it('folds both stored spellings of a bundled Agent across the requested window', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        const base = { accountId: account.id, sessionId: session.id, source: 'runtime',
            scope: 'session_cumulative', isCumulative: true, modelId: 'mixed-routing-price', backendMode: 'app-server',
            costSource: 'provider_reported', currency: 'USD' } as const;
        const quarter = 900_000;
        await seedCountedUsageEvents({ data: [
            { ...base, agentId: 'codex', observedAt: new Date(100), inputTokens: 10, totalTokens: 10, reportedCostUsd: 0.1 },
            { ...base, agentId: 'happier.agent.codex/codex', observedAt: new Date(quarter + 200),
                inputTokens: 16, totalTokens: 16, reportedCostUsd: 0.16 },
            { ...base, agentId: 'acme.agent/codex', observedAt: new Date(quarter + 210), backendMode: 'acme-engine',
                inputTokens: 3, totalTokens: 3, reportedCostUsd: 0.03 },
        ] });
        await settleUsageCount(account.id);
        await withAuthenticatedTestApp(app => registerAccountUsageRoutes(app), async app => {
            const query = { dateRange: { startMs: quarter, endMs: 2 * quarter }, breakdowns: ['agent', 'backendMode'] };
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

    it('uses the earlier opaque-stream baseline in a later-day Accounting read', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const startMs = Date.UTC(2026, 6, 1);
        const later = Date.UTC(2026, 6, 2);
        const nativeSessionKey = 'a'.repeat(64);
        await seedCountedUsageEvents({ data: [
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
        expect((await querySettledUsage(account.id, request)).totals.tokens.total).toBe(50);
    });

    it('subtracts earlier linked usage from a released report in a later-day read', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        const start = Date.UTC(2026, 6, 1);
        const later = Date.UTC(2026, 6, 2);
        const cutoff = new Date(later + 10);
        await seedCountedUsageReport({ data: { accountId: account.id, sessionId: session.id, key: 'released',
            createdAt: cutoff, updatedAt: cutoff, data: { tokens: { input: 100, total: 100 }, cost: { total: 3 } } } });
        await seedCountedUsageEvents({ data: [[start + 10, 20], [later + 20, 30]].map(([observedAt, total]) => ({
            accountId: account.id, sessionId: session.id, agentId: 'codex', source: 'runtime', scope: 'turn_delta',
            observedAt: new Date(observedAt), inputTokens: total, totalTokens: total,
        })) });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: later, endMs: later + 100 } });
        expect((await querySettledUsage(account.id, request)).totals.tokens.total).toBe(110);
    });

    it('preserves nullable measurements through PostgreSQL row transport and known-only aggregation', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const unknown = { accountId: account.id, observedAt: new Date(100), agentId: 'codex', source: 'runtime',
            scope: 'turn_delta', inputTokens: null, outputTokens: null, reasoningTokens: null, cacheReadTokens: null,
            cacheWriteTokens: null, totalTokens: null, reportedCostUsd: null, estimatedCostUsd: null, invoiceCostUsd: null,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } };
        await seedCountedUsageEvents({ data: unknown });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs: 200 } });
        const read = () => querySettledUsage(account.id, request);
        expect((await read()).totals.tokens.total).toBeNull();
        await seedCountedUsageEvents({ data: { ...unknown, observedAt: new Date(101), inputTokens: 8, outputTokens: 2,
            reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 10, reportedCostUsd: 0.25,
            costSource: 'provider_reported' } });
        const mixed = await read();
        expect(mixed.totals.tokens.total).toBe(10);
        expect(mixed.coverage?.status).toBe('partial');
        expect(mixed.coverage?.reasons).toContain('unknown_token_categories');
    });

    it('uses half-open bounds in a non-UTC transaction, scoped to the requesting Account', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const other = await db.account.create({ data: { publicKey: randomUUID() } });
        const event = (accountId: string, observedAtMs: number, inputTokens: number, source = 'runtime') => ({
            accountId, observedAt: new Date(observedAtMs), agentId: 'claude',
            source, scope: 'turn_delta', inputTokens, totalTokens: inputTokens,
        });
        await seedCountedUsageEvents({ data: [
            event(account.id, 100, 1),
            event(account.id, 175, 2),
            event(account.id, 249, 3),
            event(account.id, 250, 4),
            event(account.id, 251, 5),
            event(account.id, 210, 6, TEAM_CREDENTIAL_ONLY_USAGE_SOURCES[0]),
            event(other.id, 215, 7),
        ] });
        await settleUsageCount(account.id);
        const queries = [
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 175, endMs: 250 }, includeSeries: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { endMs: 100 } }),
        ];
        const snapshot = await inReadSnapshot(async tx => {
            await tx.$executeRaw`SET LOCAL TIME ZONE 'Europe/Amsterdam'`;
            return captureUsageAnalyticsBatchInTx(tx, account.id, queries);
        });
        const { results } = await projectUsageAnalyticsBatch(snapshot, queries, false);
        expect(results).toMatchObject([
            { value: { totals: { tokens: { total: 5 } } } },
            { value: { totals: { tokens: { total: 0 } } } },
        ]);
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
        const quarter = 900_000;
        await seedCountedUsageEvents({ data: [
            event('candidate-native-baseline', 100, JSON.stringify({ accountingSubject: subject }), 100, true, session.id),
            event('candidate-native-current', quarter + 200, { accountingSubject: subject }, 110, true, session.id),
            event('candidate-fallback-baseline', 100, { usageAccounting: { nativeSessionId: ' \uFEFFfallback\u2003 ' } }, 40, true),
            event('candidate-fallback-current', quarter + 200, JSON.stringify({ usageAccounting: { nativeSessionId: 'fallback' } }), 45, true),
            event('candidate-malformed', 100, '{invalid json', 999),
            event('candidate-unrelated', 100, { accountingSubject: { ...subject, sourceRootKey: 'another root' } }, 999, false, session.id),
        ] });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: quarter, endMs: 2 * quarter },
            includeSeries: true, includeActivity: true, breakdowns: ['source'] });
        expect((await querySettledUsage(account.id, request)).totals.tokens.total).toBe(15);
    });

    it('updates retained reports and mixed-source totals as historical measurements change', async () => {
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
        await seedCountedUsageEvents({ data: [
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
        for (const [session, tokens] of [[legacy, 7], [competing, 80_000]] as const) {
            await seedCountedUsageReport({ data: {
                accountId: account.id, sessionId: session.id, key: 'v02-accounting',
                data: { tokens: { total: tokens, input: tokens }, cost: { total: 0.07 } },
                createdAt: new Date(start - 3 * day), updatedAt: new Date(start + 3 * day),
            } });
        }
        const request = (startMs: number, endMs: number, sessionId?: string) => UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs, endMs }, filters: sessionId ? { sessionIds: [sessionId] } : undefined,
            breakdowns: ['model', 'source'], includeActivity: true, includeSeries: true, includePriceCatalog: true,
            includeMessageStats: false,
        });
        const read = (query: ReturnType<typeof request>) => querySettledUsage(account.id, query);

        const detail = request(start, end);
        const first = await read(detail);
        // Linked modern observations before the report's cutoff consume its residual.
        expect(first.totals.tokens.total).toBe(80_039);
        expect((await read(request(start, end, competing.id))).totals.tokens.total).toBe(80_000);
        expect(first.coverage?.sources?.length).toBeGreaterThan(0);
        expect((await read(request(start, end, legacy.id))).totals.tokens.total).toBe(7);
        expect((await read(request(end - day, end))).totals.tokens.total).toBe(0);
        expect((await read(request(start - 10 * day, start - day))).totals.tokens.total).toBe(100);
        expect((await read(request(start - 20 * day, start - 10 * day))).totals.tokens.total).toBe(0);

        await inTx(async tx => {
            const updated = await tx.usageEvent.update({ where: { id: 'window-reference-overlap-runtime' },
                data: { inputTokens: 8, totalTokens: 8, reportedCostUsd: 0.08 }, select: usageCountEventIdentitySelect });
            await noteUsageWritten(tx, account.id, [updated]);
        });
        const corrected = await read(detail);
        expect(corrected.totals.tokens.total).toBe(first.totals.tokens.total);
        await seedCountedUsageEvents({ data: cumulative('late-anchor', start - day, 105, 'before-restart', 8, 'before-reset') });
        const withLateAnchor = await read(detail);
        expect(withLateAnchor.totals.tokens.total).toBe((corrected.totals.tokens.total ?? 0) - 5);
        expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: account.id, sessionId: deleted.id }))
            .toEqual({ ok: true });
        const afterDeletion = await read(detail);
        expect(afterDeletion.totals.tokens.total).toBe(withLateAnchor.totals.tokens.total);
        expect((await read(request(start, end, deleted.id))).totals.tokens.total).toBe(0);

        const activity = { ...detail, includeMessageStats: true, includeInsights: true,
            includeModelTimeline: true, includeLeaders: true };
        const noMessages = await read(activity);
        expect(noMessages.messageStats?.messageCount).toBe(0);
        await db.sessionMessage.create({ data: { sessionId: competing.id, seq: 1, content: { t: 'encrypted', c: 'fixture' },
            createdAt: new Date(start + 5 * day) } });
        expect((await read(activity)).messageStats?.messageCount).toBe(1);

        applyEnvValues({ HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED: 'true' });
        const catalog = (inputUsdPerMillion: number) => JSON.stringify({ v: 1,
            models: { 'synthetic-priced': { inputUsdPerMillion, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: Date.now(),
                revision: 'differential-catalog', fetchStatus: 'ready' } });
        try {
            await db.simpleCache.create({ data: { key: USAGE_MODEL_PRICE_CACHE_KEY, value: catalog(2) } });
            const priceQuery = { ...detail, costMode: 'api_equivalent' as const };
            const beforeTariff = await read(priceQuery);
            await db.simpleCache.update({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY }, data: { value: catalog(3) } });
            expect((await read(priceQuery)).costPresentation?.effectiveUsd)
                .not.toBe(beforeTariff.costPresentation?.effectiveUsd);
        } finally {
            await db.simpleCache.deleteMany({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY } });
            applyEnvValues({ HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED: 'false' });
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
        await seedCountedUsageEvents({ data: [
            ...(['partial', 'unknown'] as const).flatMap((status, index) => [1, 2].map(copy => ({
                ...history, id: `${account.id}-native-${index}-${copy}`,
                metadata: { accountingSubject: subject, usageAccounting: { path: 'native', status } },
            }))),
            { ...history, sessionId: null, agentId: 'codex', projectKey: 'other-project', source: 'codex-native-accounting',
                observedAt: new Date(900_002), metadata: { usageAccounting: { path: 'native', status: 'available' } } },
        ] });
        const queries = [{ sessionIds: [session.id] }, { projectKeys: [history.projectKey] }, { agentIds: [history.agentId] }]
            .map(filters => UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 900_000, endMs: 1_800_000 }, filters }));
        await settleUsageCount(account.id);
        const snapshot = await captureUsageAnalyticsBatch(account.id, queries);
        const { results } = await projectUsageAnalyticsBatch(snapshot, queries, false);
        expect(results).toHaveLength(queries.length);
        for (const result of results) {
            expect(result).toMatchObject({ value: { coverage: { sources: [] } } });
        }
    });
});
