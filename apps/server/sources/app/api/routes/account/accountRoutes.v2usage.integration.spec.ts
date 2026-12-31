import { Session } from 'node:inspector/promises';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { EphemeralUpdateSchema } from "@happier-dev/protocol/updates";
import { eventRouter } from "@/app/events/eventRouter";

import { auth } from "@/app/auth/auth";
import { noteUsageWritten } from '@/app/usage/counted/noteUsageWritten';
import { finishUsageCountDiscovery, seedCountedUsageEvents } from '@/app/usage/counted/usageCount.testkit';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { USAGE_SUM_QUARTER_MS as quarterMs } from '@/app/usage/usageSum';
import { inTx } from '@/storage/inTx';
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createApiCorsOptions } from '../../api';
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { accountRoutes } from "./accountRoutes";
import { TransactionConflictExhaustedError, TransactionDeadlineExceededError } from "@/storage/transactionErrors";
import { normalizeUsageQuery, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import { UsageAnalyticsQueryBatchResponseSchema, UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createUsageAnalyticsBatchAdmission, formatUsageAnalyticsBatchAccept, type UsageAccountingBatchValue } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { request as requestHttp } from 'node:http';
import { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction, RouteOptions } from 'fastify';
import type { TransactionClient } from '@/storage/prisma';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

const databaseFault = vi.hoisted(() => ({ error: null as unknown,
    onSnapshot: null as ((reader: TransactionClient) => TransactionClient) | null }));
// Substitute only database adapters; transaction classification, routes and HTTP serialization stay real.
vi.mock("@/storage/db", async importOriginal => {
    const actual = await importOriginal<typeof import("@/storage/db")>();
    return { ...actual, db: new Proxy(actual.db, {
        get(target, key) {
            const value: unknown = Reflect.get(target, key);
            if (key !== "$transaction" || typeof value !== "function") return value;
            return (...args: unknown[]) => databaseFault.error ? Promise.reject(databaseFault.error) : Reflect.apply(value, target, args);
        },
    }) };
});
vi.mock("@/storage/prisma", async importOriginal => {
    const actual = await importOriginal<typeof import("@/storage/prisma")>();
    return { ...actual, withSqliteReadSnapshot: (...args: Parameters<typeof actual.withSqliteReadSnapshot>) => {
        if (databaseFault.error) throw databaseFault.error;
        return actual.withSqliteReadSnapshot(reader => {
            return args[0](databaseFault.onSnapshot?.(reader) ?? reader);
        }, args[1]);
    } };
});

const { emitEphemeral } = vi.hoisted(() => ({
    emitEphemeral: vi.fn(),
}));

vi.mock("@/utils/logging/log", () => ({ log: vi.fn() }));

describe("accountRoutes v2 usage", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-account-usage-", initAuth: true });
        await finishUsageCountDiscovery();
        // Spy after the real route graph initializes, preserving its payload builders.
        vi.spyOn(eventRouter, "emitEphemeral").mockImplementation(emitEphemeral);
    }, 120_000);

    afterAll(async () => {
        vi.restoreAllMocks();
        await harness.close();
    });

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        harness.resetEnv();
    });

    afterEach(async () => {
        databaseFault.error = null;
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.usageEvent.deleteMany(),
            () => db.usageReport.deleteMany(),
            () => db.session.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('reads accepted native import coverage for wide selectors in Account scope without a connected Machine', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-import-coverage' } });
        const other = await db.account.create({ data: { publicKey: 'native-import-coverage-other' } });
        const seed = (accountId: string, agentId: string, observedAt: number, createdAt: number,
            captureOrigin = 'native', source = 'native_log') =>
            db.usageEvent.create({ data: { accountId, machineId: 'offline', agentId, source,
                scope: 'turn_delta', observedAt: new Date(observedAt), createdAt: new Date(createdAt), metadata: { captureOrigin } } });
        await seed(account.id, 'claude', 100, 1_000);
        await seed(account.id, 'claude', 200, 1_100, 'native', 'native_log_tail');
        await seed(account.id, 'claude', 800, 1_900, 'runtime');
        await seed(account.id, 'codex', 300, 1_200);
        await seed(other.id, 'claude', 900, 2_000);
        const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const narrow = { agents: ['claude'], machines: ['offline'] };
        const wideSources = { ...narrow,
            sources: ['native_log', ...Array.from({ length: 940 }, (_, index) => `other-source-${index}`), 'native_log_tail'] };
        const wideAgents = { ...narrow, agents: ['claude', ...Array.from({ length: 941 }, (_, index) => `other-agent-${index}`)] };
        await withAuthenticatedTestApp(accountRoutes, async app => {
            for (const [label, payload] of [['narrow scope', narrow], ['wide source scope', wideSources], ['wide Agent scope', wideAgents]] as const) {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/sources/import-coverage',
                    headers: { authorization: `Bearer ${token}` }, payload });
                expect(response.statusCode, `${label}: ${response.body}`).toBe(200);
                expect(response.json()).toEqual({ imports: [{ machineId: 'offline', agentId: 'claude', recordCount: 2,
                    firstObservedAtMs: 100, lastObservedAtMs: 200, lastReceivedAtMs: 1_100 }] });
            }
        }, { authentication: 'real' });
    });

    it('keeps vendor API-equivalent provenance out of the authenticated Reported subtotal', async () => {
        const account = await db.account.create({ data: { publicKey: 'pk-usage-reported-bases' } });
        await seedCountedUsageEvents({ data: [
            { accountId: account.id, observedAt: new Date(100), agentId: 'claude', source: 'runtime',
                scope: 'turn_delta', inputTokens: 7, totalTokens: 7, reportedCostUsd: 2,
                costSource: 'provider_reported_api_equivalent' },
            { accountId: account.id, observedAt: new Date(200), agentId: 'codex', source: 'runtime',
                scope: 'turn_delta', inputTokens: 11, totalTokens: 11, reportedCostUsd: 1,
                costSource: 'provider_reported' },
        ] });
        await settleUsageCount(account.id);
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query',
                headers: { 'x-test-user-id': account.id }, payload: { costMode: 'reported' } });
            expect(response.statusCode).toBe(200);
            const result = UsageAnalyticsQueryResponseSchema.parse(response.json());
            expect(result.totals.cost).toMatchObject({ reportedUsd: 1, effectiveUsd: 1 });
            expect(result.costFacts).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: 'reported', amountUsd: 1, source: 'provider_reported' }),
                expect.objectContaining({ kind: 'api_equivalent', amountUsd: 2, source: 'provider_reported_api_equivalent' }),
            ]));
        });
    });

    it('subtracts cumulative money only from checkpoints of the same kind and currency', async () => {
        const account = await db.account.create({ data: { publicKey: 'pk-usage-reported-checkpoints' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-reported-checkpoints', metadata: '{}', agentState: '{}' } });
        const checkpoints = [
            [quarterMs, 10, 2, 'provider_reported_api_equivalent', 'USD'],
            [2 * quarterMs, 20, 3, 'provider_reported', 'USD'],
            [3 * quarterMs, 30, 5, 'provider_reported', 'EUR'],
            [4 * quarterMs, 40, 4, 'provider_reported', 'USD'],
        ] as const;
        await seedCountedUsageEvents({ data: checkpoints.map(([observedAt, totalTokens, reportedCostUsd, costSource, currency]) => ({
            accountId: account.id, sessionId: session.id, observedAt: new Date(observedAt), agentId: 'claude', source: 'runtime',
            scope: 'session_cumulative', isCumulative: true, inputTokens: totalTokens, totalTokens, reportedCostUsd, costSource, currency,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
        })) });
        await settleUsageCount(account.id);
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const query = async (startMs: number, endMs: number) => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query',
                    headers: { 'x-test-user-id': account.id }, payload: { costMode: 'reported', dateRange: { startMs, endMs } } });
                expect(response.statusCode).toBe(200);
                return UsageAnalyticsQueryResponseSchema.parse(response.json());
            };
            const first = await query(2 * quarterMs, 3 * quarterMs);
            expect(first.totals).toMatchObject({ tokens: { total: 10 }, cost: { reportedUsd: 3, effectiveUsd: 3, currency: 'USD' } });
            expect(first.coverage?.range.complete).toBe(true);
            expect((await query(3 * quarterMs, 4 * quarterMs)).totals.cost).toMatchObject({ reportedUsd: 5, effectiveUsd: 5, currency: 'EUR' });
            expect((await query(4 * quarterMs, 5 * quarterMs)).totals.cost).toMatchObject({ reportedUsd: 1, effectiveUsd: 1, currency: 'USD' });
        });
    });

    it('settles prior reported money exactly at a cumulative checkpoint', async () => {
        const account = await db.account.create({ data: { publicKey: 'pk-usage-reported-exact' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: 'usage-reported-exact', metadata: '{}', agentState: '{}',
        } });
        await seedCountedUsageEvents({ data: [
            { observedAt: new Date(quarterMs), scope: 'session_cumulative', isCumulative: true, totalTokens: 10, reportedCostUsd: 0.00004 },
            { observedAt: new Date(quarterMs + 1), scope: 'turn_delta', isCumulative: false, totalTokens: 5, reportedCostUsd: 0.00002 },
            { observedAt: new Date(2 * quarterMs), scope: 'session_cumulative', isCumulative: true, totalTokens: 20, reportedCostUsd: 0.00431 },
        ].map(reading => ({ ...reading, accountId: account.id, sessionId: session.id, agentId: 'claude', source: 'runtime',
            costSource: 'provider_reported', currency: 'USD',
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
        })) });
        await settleUsageCount(account.id);

        await withAuthenticatedTestApp(accountRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query',
                headers: { 'x-test-user-id': account.id },
                payload: { costMode: 'reported', dateRange: { startMs: 2 * quarterMs, endMs: 3 * quarterMs } } });
            expect(response.statusCode).toBe(200);
            const result = UsageAnalyticsQueryResponseSchema.parse(response.json());
            expect(result.totals).toMatchObject({ tokens: { total: 5 }, cost: { reportedUsd: 0.00425, effectiveUsd: 0.00425 } });
        });
    });

    it.each(['/v1/usage/query', '/v2/usage/query', '/v2/usage/query-batch'])(
        'serves the last counted Usage without advancing it through %s', async url => {
        const account = await db.account.create({ data: { publicKey: `pk-usage-lazy-${url}` } });
        const unrelated = await db.account.create({ data: { publicKey: `pk-usage-unvisited-${url}` } });
        await seedCountedUsageEvents({ data: { accountId: account.id, observedAt: new Date(100),
            agentId: 'codex', source: 'runtime', scope: 'turn_delta', inputTokens: 7, totalTokens: 7 } });
        await settleUsageCount(account.id);
        await seedCountedUsageEvents({ data: [
            { accountId: account.id, observedAt: new Date(200), agentId: 'codex', source: 'runtime',
                scope: 'turn_delta', inputTokens: 9, totalTokens: 9 },
            { accountId: unrelated.id, observedAt: new Date(100), agentId: 'codex', source: 'runtime',
                scope: 'turn_delta', inputTokens: 100, totalTokens: 100 },
        ] });
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const response = await app.inject({ method: 'POST', url,
                headers: { 'x-test-user-id': account.id },
                payload: url.endsWith('query-batch') ? { queries: [{}], contributionQueries: [] } : {} });
            expect(response.statusCode, response.body).toBe(200);
            const body = response.json();
            expect(url.endsWith('query-batch') ? body.results[0].value.totals.tokens.total
                : url.startsWith('/v1/') ? body.usage[0]?.tokens.total : body.totals.tokens.total).toBe(7);
            expect(await db.usageCounted.count({ where: { accountId: unrelated.id } })).toBe(0);
        });
    });

    it.each(['/v1/usage/query', '/v2/usage/query', '/v2/usage/query-batch'])(
        'does no row projection after the HTTP reader closes during capture through %s, and serves the next reader', async url => {
        const account = await db.account.create({ data: { publicKey: `pk-usage-aborted-${url}` }, select: { id: true } });
        await seedCountedUsageEvents({ data: [1, 2, 3].map(index => ({ accountId: account.id,
            observedAt: new Date(index), agentId: 'codex', source: 'runtime', scope: 'turn_delta', inputTokens: index, totalTokens: index })) });
        await settleUsageCount(account.id);
        let readStarted!: () => void;
        let readFailed!: (error: Error) => void;
        let releaseRead!: () => void;
        let readerClosed!: () => void;
        let handlerFinished!: () => void;
        const started = new Promise<void>((resolve, reject) => { readStarted = resolve; readFailed = reject; });
        const released = new Promise<void>(resolve => { releaseRead = resolve; });
        const closed = new Promise<void>(resolve => { readerClosed = resolve; });
        const finished = new Promise<void>(resolve => { handlerFinished = resolve; });
        let pause = true;
        let projectedRows = 0;
        let repliesAfterClose = 0;
        // Pause only the genuine persistence boundary. Real admission, accounting,
        // projection and HTTP lifecycle remain exercised beneath the route.
        databaseFault.onSnapshot = reader => new Proxy(reader, { get(target, key, receiver) {
            if (key !== '$queryRaw') return Reflect.get(target, key, receiver);
            return async (...args: Parameters<typeof target.$queryRaw>) => {
                const value: unknown = await target.$queryRaw(...args);
                const [query] = args;
                if (typeof query !== 'object' || !('sql' in query) || !Array.isArray(value)) return value;
                const sql = String(query.sql);
                if (!/\bUsageCounted\b/.test(sql) || !/\b0 AS shape\b/.test(sql)) return value;
                if (pause) { pause = false; readStarted(); await released; }
                return value.map(row => new Proxy(row, { get(value, property, valueReceiver) {
                    projectedRows++;
                    return Reflect.get(value, property, valueReceiver);
                } }));
            };
        } });
        try {
            await withAuthenticatedTestApp(app => {
                app.addHook('onRoute', (options: RouteOptions) => {
                    if (options.url !== url) return;
                    const handler = options.handler;
                    options.handler = async function (request, reply) {
                        try { return await handler.call(this, request, reply); }
                        finally { handlerFinished(); }
                    };
                });
                app.addHook('onRequest', (_request: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction) => {
                    reply.raw.once('close', readerClosed);
                    done();
                });
                app.addHook('onSend', async (_request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
                    if (reply.raw.destroyed) repliesAfterClose++;
                    handlerFinished();
                    return payload;
                });
                accountRoutes(app);
            }, async app => {
                const address: string = await app.listen({ host: '127.0.0.1', port: 0 });
                const payload = url.endsWith('query-batch') ? { queries: [{}], contributionQueries: [] } : {};
                const client = requestHttp(address + url, { method: 'POST', headers: {
                    'content-type': 'application/json', 'x-test-user-id': account.id,
                } }, response => {
                    response.resume();
                    readFailed(new Error(`HTTP ${response.statusCode} completed before the paused database read`));
                });
                client.on('error', () => {});
                client.end(JSON.stringify(payload));
                try {
                    await started;
                    client.destroy();
                    await closed;
                } finally { client.destroy(); releaseRead(); }
                await finished;
                expect(projectedRows).toBe(0);
                expect(repliesAfterClose).toBe(0);
                const next = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': account.id }, payload });
                expect(next.statusCode, next.body).toBe(200);
                expect(projectedRows).toBeGreaterThan(0);
                expect(url.endsWith('query-batch') ? next.json().results[0].value.totals.tokens.total
                    : url.startsWith('/v1/') ? next.json().usage[0].tokens.total : next.json().totals.tokens.total).toBe(6);
            });
        } finally { releaseRead(); databaseFault.onSnapshot = null; }
    });

    it.each(["/v1/usage/query", "/v2/usage/query"].flatMap(url => [
        { url, code: "database_transaction_timeout", failure: () => new TransactionDeadlineExceededError(new Error("private database detail"), "usage-query") },
        { url, code: "database_transaction_conflict_exhausted", failure: () => new TransactionConflictExhaustedError(new Error("private database detail")) },
    ]))("preserves terminal storage $code and recovery through $url", async ({ url, code, failure }) => {
        const account = await db.account.create({ data: { publicKey: `pk-query-deadline-${url}` }, select: { id: true } });
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const query = () => app.inject({ method: "POST", url,
                headers: { "x-test-user-id": account.id }, payload: {} });
            databaseFault.error = failure();
            const unavailable = await query();
            expect(unavailable.statusCode, unavailable.body).toBe(503);
            expect(unavailable.json()).toEqual({ error: code, statusCode: 503 });
            expect(unavailable.body).not.toContain("private");
            databaseFault.error = new Error("private unrelated failure");
            const unexpected = await query();
            expect(unexpected.statusCode).toBe(500);
            expect(unexpected.body).not.toContain("private");
            databaseFault.error = null;
            expect((await query()).statusCode).toBe(200);
        });
    });

    it('reports zero for empty model/Machine selections on scalar and batch routes', async () => {
        const account = await db.account.create({ data: { publicKey: 'qa-usage-acct-1030-empty', encryptionMode: 'plain' }, select: { id: true } });
        await seedCountedUsageEvents({ data: { accountId: account.id, observedAt: new Date(), agentId: 'codex',
            modelId: 'a-different-model', source: 'runtime', scope: 'turn_delta', inputTokens: 7, totalTokens: 7 } });
        await settleUsageCount(account.id);
        const common = { machines: ['ae694c29-6fe7-4324-b7d3-0bff5a8961e0'], breakdown: ['model'], includeQuotaHistory: false,
            includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false, timeZoneOffsetMinutes: 0 };
        const counters = ['qa-usage-acct-1030-counter-a', 'qa-usage-acct-1030-counter-b'];
        const input = [{ ...common, period: { relative: 'today' }, modelIds: counters }, { ...common, period: {}, modelIds: counters },
            { ...common, period: { relative: 'today' }, modelIds: ['qa-usage-acct-1030-model-a', 'qa-usage-acct-1030-model-b'] }];
        const queries = input.map(value => usageQueryToAnalyticsRequest(normalizeUsageQuery(value)));
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const unfiltered = await app.inject({ method: 'POST', url: '/v2/usage/query', headers, payload: {} });
            expect(unfiltered.json().totals.tokens.total).toBe(7);
            for (const query of queries) {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query', headers, payload: query });
                expect(response.statusCode, response.body).toBe(200);
                const value = UsageAnalyticsQueryResponseSchema.parse(response.json());
                expect(value.totals).toMatchObject({ eventCount: 0, tokens: { total: 0 } });
                expect(value.breakdowns?.model).toEqual([]);
            }
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch', headers, payload: { queries } });
            expect(response.statusCode, response.body).toBe(200);
            const batch = UsageAnalyticsQueryBatchResponseSchema.parse(response.json());
            expect(batch.results).toHaveLength(3);
            for (const row of batch.results) {
                expect(row).not.toHaveProperty('error');
                if ('value' in row) expect(row.value.totals).toMatchObject({ eventCount: 0, tokens: { total: 0 } });
            }
        });
    });

    it('allows cross-origin Usage batch reads with the negotiated NDJSON Accept header', async () => {
        const account = await db.account.create({ data: { publicKey: 'pk-usage-cors', encryptionMode: 'plain' }, select: { id: true } });
        const query = usageQueryToAnalyticsRequest(normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 } }));
        const origin = 'https://client.example.test';
        const url = '/v2/usage/query-batch';
        const requestedHeaders = ['accept', 'authorization', 'content-type'];
        await withAuthenticatedTestApp(app => {
            app.register(import('@fastify/cors'), createApiCorsOptions({}));
            accountRoutes(app);
        }, async app => {
            const preflight = await app.inject({ method: 'OPTIONS', url, headers: {
                origin,
                'access-control-request-method': 'POST',
                'access-control-request-headers': requestedHeaders.join(','),
            } });
            const coverage = new Session();
            coverage.connect();
            const measure = async <T>(run: () => PromiseLike<T>): Promise<T> => {
                try {
                    await coverage.post('Profiler.enable');
                    await coverage.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
                    const result = await run();
                    const { result: scripts } = await coverage.post('Profiler.takePreciseCoverage');
                    const entries = scripts.flatMap(script => script.functions.filter(fn =>
                        fn.functionName === 'getUsageAnalyticsQueryRequestKey'));
                    const keyCalls = entries.reduce((sum, fn) => sum + (fn.ranges[0]?.count ?? 0), 0);
                    expect(keyCalls).toBeGreaterThan(0);
                    expect(keyCalls).toBeLessThanOrEqual(13);
                    console.info('usage-b-l1 Home request key calls', keyCalls);
                    return result;
                } finally { coverage.disconnect(); }
            };
            const response = await measure(() => app.inject({ method: 'POST', url, headers: {
                origin,
                'x-test-user-id': account.id,
                'content-type': 'application/json',
                accept: formatUsageAnalyticsBatchAccept('work'),
            }, payload: { queries: [query], contributionQueries: [query] } }));

            expect(response.statusCode).toBe(200);
            expect(response.headers['access-control-allow-origin']).toBe('*');
            expect(response.headers['content-type']).toContain('application/x-ndjson');
            const chunks = response.body.trim().split('\n')
                .map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)));
            expect(chunks.flatMap(chunk => chunk.results)).toHaveLength(1);

            expect(preflight.statusCode).toBe(204);
            expect(preflight.headers['access-control-allow-origin']).toBe('*');
            expect(String(preflight.headers['access-control-allow-methods']).split(/,\s*/)).toContain('POST');
            expect(String(preflight.headers['access-control-allow-headers']).split(/,\s*/))
                .toEqual(expect.arrayContaining(requestedHeaders));
        });
    });

    it('delivers aggregate slices without raw rows and pages only explicitly requested contribution detail', async () => {
        const account = await db.account.create({ data: { publicKey: 'pk-usage-slice-delivery', encryptionMode: 'plain' }, select: { id: true } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-slice-delivery',
            encryptionMode: 'plain', metadata: '{}' }, select: { id: true } });
        const query = usageQueryToAnalyticsRequest(normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 },
            includeSessionEvidence: false, includeWorkEvidence: false, topLimit: 2, breakdown: ['agent'] }));
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            for (let index = 0; index < 5; index++) {
                const ingested = await app.inject({ method: 'POST', url: '/v2/usage-events', headers,
                    payload: { sessionId: session.id, turnId: `turn-${index}`, observedAt: 100 + index, agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
                        modelId: 'gpt-5.4', tokens: { input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 },
                        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } });
                expect(ingested.statusCode, ingested.body).toBe(200);
            }
            await settleUsageCount(account.id);
            const read = (contributionQueries: typeof query[], contributionOffset = 0) => app.inject({ method: 'POST',
                url: '/v2/usage/query-batch', headers, payload: { queries: [query], contributionQueries, contributionOffset } });
            const compact = await read([]);
            expect(compact.statusCode, compact.body).toBe(200);
            const summary = UsageAnalyticsQueryBatchResponseSchema.parse(compact.json());
            expect(summary.results[0]).toMatchObject({ value: { totals: { eventCount: 5, tokens: { total: 50 } } } });
            expect(summary.results[0]).not.toHaveProperty('value.contributions');
            expect(summary).not.toHaveProperty('contributionPages');
            const rows: string[] = [];
            let offset: number | null = 0;
            while (offset !== null) {
                const response = await read([query], offset);
                expect(response.statusCode, response.body).toBe(200);
                const body = response.json() as { contributionPages: { rows: { id: string }[]; offset: number;
                    totalCount: number; nextOffset: number | null }[]; results: unknown[] };
                expect(body.results[0]).not.toHaveProperty('value.contributions');
                const page = body.contributionPages[0]!;
                expect(page.totalCount).toBe(5);
                expect(page.offset).toBe(offset);
                expect(page.rows.length).toBeLessThanOrEqual(query.topLimit);
                rows.push(...page.rows.map(row => row.id));
                offset = page.nextOffset;
            }
            expect(rows).toHaveLength(5);
            expect(new Set(rows).size).toBe(5);
            const streamed = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { ...headers, accept: 'application/x-ndjson' }, payload: { queries: [query], contributionQueries: [query] } });
            expect(streamed.statusCode).toBe(200);
            const streamedBody: string = streamed.body;
            const chunks = streamedBody.trim().split('\n').map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)));
            expect(chunks.flatMap(chunk => chunk.results)).toHaveLength(1);
            const streamedPages = chunks.flatMap(chunk => chunk.contributionPages ?? []);
            expect(streamedPages).toHaveLength(1);
            expect(streamedPages[0]).toMatchObject({ query: { topLimit: query.topLimit }, offset: 0, totalCount: 5, nextOffset: null });
            expect(streamedPages[0]?.rows.map(row => row.id)).toEqual(rows);
            const aggregate = { ...query, topLimit: 3 };
            let rawReads = 0;
            let detailReads = 0;
            let detailRows = 0;
            const stop = observePrismaRequests(db, { after(request, rows) {
                const sql = request.rawSql ?? '';
                if (request.model === 'UsageEvent' || /\bUsageEvent\b/.test(sql)) rawReads++;
                const orderedCountedPage = /\bUsageCounted\b/.test(sql) && /\bORDER BY[\s\S]+\bLIMIT\b/.test(sql)
                    && sql.includes('AS "contributionId"');
                const loadedCountedRows = request.model === 'UsageCounted' && request.action === 'findMany';
                if (!orderedCountedPage && !loadedCountedRows) return;
                detailReads++;
                if (Array.isArray(rows)) detailRows += rows.filter(row => row && Object.hasOwn(row, 'inputTokens')).length;
            } });
            try {
                const mixed = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { ...headers, accept: formatUsageAnalyticsBatchAccept() },
                    payload: { queries: [query, aggregate], contributionQueries: [query] } });
                expect(mixed.statusCode, mixed.body).toBe(200);
                expect(rawReads, 'aggregate and detail slices read counted data').toBe(0);
                expect(detailRows, 'only requested contribution detail loads individual rows').toBe(5);
                expect(detailReads, 'one snapshot statement reads a page with no subsequent fetch by ID').toBe(1);
                const frames = mixed.body.trim().split('\n')
                    .map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)));
                expect(frames.slice(0, 3).map(frame => frame.results.map(result => result.query)))
                    .toEqual([[], [aggregate], [query]]);
                expect(frames.slice(0, 3).every(frame => frame.contributionPages === undefined)).toBe(true);
                expect(frames.slice(3).flatMap(frame => frame.contributionPages ?? []))
                    .toEqual(chunks.flatMap(frame => frame.contributionPages ?? []));
            } finally { stop(); }
            const priced = { ...query, includePriceCatalog: true };
            for (const media of ['application/json', 'application/x-ndjson']) {
                const prices = (version?: string) => app.inject({ method: 'POST',
                    url: `/v2/usage/query-batch${version ? `?priceCatalogVersion=${version}` : ''}`,
                    headers: { ...headers, accept: media }, payload: { queries: [priced], contributionQueries: [] } });
                const first = await prices();
                expect(first.statusCode).toBe(200);
                const firstLine = first.body.trim().split('\n')[0]!;
                const catalog = UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(firstLine)).priceCatalog;
                expect(catalog).toBeDefined();
                const digest = computeSha256HexDigest(createCanonicalJsonSigningInput(catalog));
                const repeated = await prices(digest);
                expect(repeated.statusCode).toBe(200);
                expect(repeated.headers['content-type']).toMatch(/;\s*price-catalog=(?:"retained"|retained)(?:;|$)/);
                expect(first.body.length - repeated.body.length).toBeGreaterThan(50_000);
                const changed = await prices('0'.repeat(64));
                expect(changed.statusCode).toBe(200);
                expect(changed.headers['content-type']).not.toContain('price-catalog=');
                const changedFirstLine = changed.body.trim().split('\n')[0]!;
                expect(UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(changedFirstLine)).priceCatalog).toEqual(catalog);
            }
            const workStream = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { ...headers, accept: 'application/x-ndjson; contribution-projection=work' },
                payload: { queries: [query], contributionQueries: [query] } });
            expect(workStream.statusCode).toBe(200);
            const workStreamBody: string = workStream.body;
            const workChunks = workStreamBody.trim().split('\n').map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)));
            const fullRows = chunks.flatMap(chunk => chunk.contributionPages?.flatMap(page => page.rows) ?? []);
            const workRows = workChunks.flatMap(chunk => chunk.contributionPages?.flatMap(page => page.rows) ?? []);
            expect(workRows).toEqual(fullRows.map(row => {
                const { context: _context, connectedAccount: _account, providerConnectionId: _connection,
                    providerAttribution: _attribution, providerSource: _source, ...work } = row;
                return work;
            }));
            expect(JSON.stringify(workRows).length).toBeLessThan(JSON.stringify(fullRows).length);
            const dictionaryStream = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { ...headers, accept: 'application/x-ndjson; contribution-projection=work; contribution-encoding=dictionary' },
                payload: { queries: [query], contributionQueries: [query] } });
            expect(dictionaryStream.statusCode).toBe(200);
            const dictionaryStreamBody: string = dictionaryStream.body;
            const dictionaryChunks = dictionaryStreamBody.trim().split('\n')
                .map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)));
            expect(dictionaryChunks).toEqual(workChunks);
            expect(dictionaryStream.body.length).toBeLessThan(workStream.body.length);
            const sharedStream = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { ...headers, accept: 'application/x-ndjson; contribution-projection=work; contribution-encoding=dictionary-v2' },
                payload: { queries: [query], contributionQueries: [query] } });
            expect(sharedStream.statusCode).toBe(200);
            const sharedChunks = sharedStream.body.trim().split('\n').map(line => JSON.parse(line));
            expect(sharedChunks.some(chunk => chunk.contributionPages?.some((page: { rows: Record<string, unknown> }) =>
                Object.hasOwn(page.rows, 'constants')))).toBe(true);
            expect(sharedChunks.map(chunk => UsageAnalyticsQueryBatchResponseSchema.parse(chunk))).toEqual(workChunks);
        });
    });

    it('keeps exact NDJSON detail counts and rows when a write lands during delivery', async () => {
        const account = await db.account.create({ data: { publicKey: 'pk-usage-counted-frames', encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-counted-frames', metadata: '{}' } });
        const query = usageQueryToAnalyticsRequest(normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 },
            includeSessionEvidence: false, includeWorkEvidence: false, includeSeries: false }));
        const event = (index: number) => ({ accountId: account.id, sessionId: session.id, observedAt: new Date(index + 1),
            agentId: 'claude', source: 'runtime', scope: 'turn_delta', turnId: `turn-${index}`, inputTokens: index + 1, totalTokens: index + 1 });
        await seedCountedUsageEvents({ data: Array.from({ length: 520 }, (_, index) => event(index)) });
        await settleUsageCount(account.id);
        let wroteDuringDelivery = false;
        await withAuthenticatedTestApp(app => {
            app.addHook('onSend', async (_request, _reply, payload: unknown) => {
                if (!(payload instanceof Readable)) return payload;
                return Readable.from((async function* () {
                    for await (const line of payload) {
                        if (!wroteDuringDelivery && typeof line === 'string') {
                            const frame = UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line));
                            if (frame.contributionPages?.length) {
                                await seedCountedUsageEvents({ data: event(520) });
                                await settleUsageCount(account.id);
                                wroteDuringDelivery = true;
                            }
                        }
                        yield line;
                    }
                })());
            });
            accountRoutes(app);
        }, async app => {
            const payload = { queries: [query], contributionQueries: [query] };
            const read = (accept: string) => app.inject({ method: 'POST', url: '/v2/usage/query-batch', payload,
                headers: { 'x-test-user-id': account.id, accept } });
            const json = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: query,
                headers: { 'x-test-user-id': account.id } });
            const streamed = await read(formatUsageAnalyticsBatchAccept());
            const inline = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                payload: { queries: [query], includeContributions: true }, headers: { 'x-test-user-id': account.id } });
            expect(inline.statusCode).toBe(400);
            expect(json.statusCode, json.body).toBe(200);
            expect(streamed.statusCode, streamed.body).toBe(200);
            const baseline = UsageAnalyticsQueryResponseSchema.parse(json.json());
            const frames = streamed.body.trim().split('\n')
                .map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)));
            const pages = frames.flatMap(frame => frame.contributionPages ?? []);
            expect(pages.map(page => [page.offset, page.totalCount, page.nextOffset, page.rows.length]))
                .toEqual([[0, 520, 256, 256], [256, 520, 512, 256], [512, 520, null, 8]]);
            expect(wroteDuringDelivery).toBe(true);
            expect(frames.flatMap(frame => frame.results).every(result =>
                'error' in result || result.value.contributions === undefined)).toBe(true);
            const admission = createUsageAnalyticsBatchAdmission(payload);
            const complete: UsageAccountingBatchValue[] = [];
            const publish: Parameters<typeof admission.accept>[2] = (_key, value, phase) => {
                if (phase !== 'summary') complete.push(value);
            };
            for (const frame of frames) admission.accept(frame, frames[0]?.priceCatalog, publish);
            admission.finish(publish);
            expect(complete).toEqual([expect.objectContaining({ contributions: baseline.contributions })]);
            expect(baseline.contributions).toHaveLength(520);
            const fresh = await read('application/json');
            expect(fresh.json().contributionPages[0].totalCount).toBe(521);
        });
    });

    it("keeps shared-session usage viewer-bound and retires the read when the grant is removed", async () => {
        const [owner, reader, outsider] = await Promise.all(["owner", "reader", "outsider"].map(role =>
            db.account.create({ data: { publicKey: `pk-usage-shared-${role}`, encryptionMode: "plain" }, select: { id: true } })));
        const session = await db.session.create({ data: { accountId: owner.id, tag: "usage-shared",
            encryptionMode: "plain", metadata: "{}" }, select: { id: true } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
            accountId: reader.id, accessLevel: "view", canApprovePermissions: false } });
        await seedCountedUsageEvents({ data: { accountId: owner.id, sessionId: session.id, observedAt: new Date(1000),
            agentId: "claude", source: "runtime", scope: "turn_delta", inputTokens: 10, totalTokens: 10 } });
        await settleUsageCount(owner.id);
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, content: { t: "plain", v: {} } } });
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const query = (accountId: string) => app.inject({ method: "POST", url: "/v2/usage/query",
                headers: { "content-type": "application/json", "x-test-user-id": accountId },
                payload: { filters: { sessionIds: [session.id] }, includeMessageStats: true, includeInsights: true } });
            expect((await query(owner.id)).json().totals.tokens.total).toBe(10);
            const shared = await query(reader.id);
            expect(shared.statusCode).toBe(200);
            expect(shared.json()).toMatchObject({ totals: { eventCount: 0, tokens: { total: 0 } },
                messageStats: { sessionCount: 0, messageCount: 0 } });
            const legacy = await app.inject({ method: "POST", url: "/v1/usage/query",
                headers: { "content-type": "application/json", "x-test-user-id": reader.id },
                payload: { sessionId: session.id } });
            expect(legacy.statusCode).toBe(200);
            expect(legacy.json().usage).toEqual([]);
            expect((await query(outsider.id)).statusCode).toBe(404);
            await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: session.id } });
            expect((await query(reader.id)).statusCode).toBe(404);
        });
    });

    it("uses a private Session replay baseline without publishing its coverage in shared Session usage", async () => {
        const [owner, viewer, outsider] = await Promise.all(["owner", "viewer", "outsider"].map(role =>
            db.account.create({ data: { publicKey: `pk-usage-replay-${role}`, encryptionMode: "plain" } })));
        const [privateSession, sharedSession] = await Promise.all(["private", "shared"].map(tag =>
            db.session.create({ data: { id: `CountedUsage-${tag}`, accountId: owner.id, tag, encryptionMode: "plain", metadata: "{}" } })));
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: sharedSession.id,
            createdByAccountId: owner.id, accountId: viewer.id, accessLevel: "view" } });
        const accounting = (path: 'native' | 'runtime', asOfMs: number, historyComplete: boolean) => ({
            path, status: 'available', asOfMs, historyComplete, nativeSessionId: 'continued-counter',
        });
        const common = { accountId: viewer.id, agentId: 'claude', scope: 'session_cumulative',
            isCumulative: true, machineId: 'usage-replay-machine', projectKey: 'usage-replay-project',
            outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
        const [privateReading] = await seedCountedUsageEvents({ data: { ...common, sessionId: privateSession.id, source: 'native',
            observedAt: new Date(100), inputTokens: 5, totalTokens: 5, modelId: 'private-model',
            metadata: { usageAccounting: accounting('native', 100, false) } } });
        const [visible] = await seedCountedUsageEvents({ data: { ...common, sessionId: sharedSession.id, source: 'runtime',
            observedAt: new Date(200), inputTokens: 12, totalTokens: 12, modelId: 'shared-model',
            reportedCostUsd: 1, metadata: { usageAccounting: accounting('runtime', 200, true) } } });
        await settleUsageCount(viewer.id);
        expect(await db.usageCounted.findMany({
            where: { accountId: viewer.id, contributionId: { not: null }, totalTokens: { not: null } },
            orderBy: { sessionId: 'asc' }, select: { sessionId: true, totalTokens: true },
        })).toEqual([
            { sessionId: privateSession.id, totalTokens: 5 }, { sessionId: sharedSession.id, totalTokens: 7 },
        ]);
        const [token, outsiderToken] = await Promise.all([viewer, outsider].map(person => auth.createToken(person.id,
            undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' })));
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const query = (filters?: { sessionIds?: string[]; projectKeys?: string[] }, bearer = token) => app.inject({
                method: "POST", url: "/v2/usage/query", headers: { authorization: `Bearer ${bearer}` },
                payload: { filters, breakdowns: ['model'] },
            });
            const response = await query({ sessionIds: [sharedSession.id] });
            expect(response.statusCode, response.body).toBe(200);
            expect((await query({ sessionIds: [privateSession.id] })).statusCode).toBe(404);
            expect((await query({ sessionIds: [sharedSession.id] }, outsiderToken)).statusCode).toBe(404);
            expect((await query({ sessionIds: [sharedSession.id.toLowerCase()] })).statusCode).toBe(404);
            expect((await query({ sessionIds: [sharedSession.id.toLowerCase()] }, outsiderToken)).statusCode).toBe(404);
            const result = UsageAnalyticsQueryResponseSchema.parse(response.json());
            expect(result.totals.tokens.total).toBe(7);
            expect(result.totals.cost.reportedUsd).toBe(1);
            expect(response.body).not.toContain('private-model');
            expect.soft(result.coverage?.sources).toEqual([
                expect.objectContaining({ source: 'runtime', eventCount: 1, asOfMs: 200, historyComplete: true }),
            ]);
            expect.soft(result.coverage?.reasons).not.toContain('incomplete_history');
            expect.soft(result.coverage?.range.complete).toBe(true);

            const readTotal = async (filters?: { projectKeys: string[] }) => {
                const response = await query(filters);
                expect(response.statusCode).toBe(200);
                return UsageAnalyticsQueryResponseSchema.parse(response.json());
            };
            const account = await readTotal();
            const project = await readTotal({ projectKeys: [common.projectKey] });
            expect(account.totals.tokens.total).toBe(12);
            expect(account.coverage?.sources.map(({ source, eventCount }) => ({ source, eventCount }))).toEqual([
                { source: 'native', eventCount: 1 }, { source: 'runtime', eventCount: 1 },
            ]);
            expect(project.totals).toEqual(account.totals);
            expect(project.coverage).toEqual(account.coverage);

            const batched = await app.inject({
                method: "POST", url: "/v2/usage/query-batch", headers: { authorization: `Bearer ${token}` },
                payload: { queries: [{ filters: { sessionIds: [sharedSession.id] }, breakdowns: ['model'] }] },
            });
            expect(batched.statusCode).toBe(200);
            expect(batched.json().results[0].value?.totals.tokens.total).toBe(7);
            expect(batched.json().results[0].value?.coverage).toEqual(result.coverage);
            expect.soft(batched.body).not.toContain(privateReading!.id);

            await seedCountedUsageEvents({ data: { ...common, sessionId: privateSession.id, source: 'native',
                observedAt: new Date(50), inputTokens: 8, totalTokens: 8, modelId: 'private-model',
                metadata: { usageAccounting: accounting('native', 50, true) } } });
            await settleUsageCount(viewer.id);
            const afterPrivateReset = await query({ sessionIds: [sharedSession.id] });
            expect(afterPrivateReset.statusCode).toBe(200);
            const resetResult = UsageAnalyticsQueryResponseSchema.parse(afterPrivateReset.json());
            expect(resetResult.totals.tokens.total).toBe(7);
            expect.soft(resetResult.coverage?.reasons).not.toContain('counter_discontinuity');
            expect.soft(resetResult.coverage?.range.complete).toBe(true);
            const resetAccount = await readTotal();
            expect(resetAccount.coverage?.reasons).toContain('counter_discontinuity');
            expect(resetAccount.coverage?.range.complete).toBe(false);

            await inTx(async tx => {
                const updated = await tx.usageEvent.update({ where: { id: visible!.id }, data: {
                    metadata: { usageAccounting: accounting('runtime', 200, false) },
                } });
                await noteUsageWritten(tx, viewer.id, [updated]);
            });
            await settleUsageCount(viewer.id);
            const partial = await query({ sessionIds: [sharedSession.id] });
            expect(partial.statusCode).toBe(200);
            const partialResult = UsageAnalyticsQueryResponseSchema.parse(partial.json());
            expect(partialResult.totals.tokens.total).toBe(7);
            expect(partialResult.coverage?.reasons).toContain('incomplete_history');
            expect(partialResult.coverage?.range.complete).toBe(false);
        }, { authentication: 'real' });
    });

    it("keeps adjacent v2 ranges disjoint while translating the retained inclusive v1 end", async () => {
        const account = await db.account.create({ data: { publicKey: "pk-query-boundary" }, select: { id: true } });
        const session = await db.session.create({ data: { accountId: account.id, tag: "query-boundary",
            encryptionMode: "e2ee", metadata: "ciphertext" }, select: { id: true } });
        await seedCountedUsageEvents({ data: [
            { observedAt: new Date(999), totalTokens: 5, inputTokens: 5 },
            { observedAt: new Date(1000), totalTokens: 10, inputTokens: 10 },
            { observedAt: new Date(2000), totalTokens: 20, inputTokens: 20 },
        ].map((event, index) => ({ ...event, accountId: account.id, sessionId: session.id, agentId: "claude", source: "runtime", turnId: `turn-${index}`,
            scope: "turn_delta", isCumulative: false })) });
        await settleUsageCount(account.id);
        await db.sessionMessage.createMany({ data: [999, 1000, 2000].map((instant, seq) => ({
            sessionId: session.id, seq: seq + 1, content: { t: "encrypted", c: "ciphertext" }, createdAt: new Date(instant),
        })) });
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const headers = { "content-type": "application/json", "x-test-user-id": account.id };
            const previous = await app.inject({ method: "POST", url: "/v2/usage/query", headers,
                payload: { filters: { sessionIds: [session.id] }, dateRange: { startMs: 0, endMs: 1000 }, includeMessageStats: true } });
            const current = await app.inject({ method: "POST", url: "/v2/usage/query", headers,
                payload: { filters: { sessionIds: [session.id] }, dateRange: { startMs: 1000, endMs: 2000 }, includeMessageStats: true } });
            expect(previous.statusCode).toBe(200);
            expect(current.statusCode).toBe(200);
            expect(previous.json().totals.tokens.total).toBe(5);
            expect(current.json().totals.tokens.total).toBe(10);
            expect(previous.json().messageStats.messageCount).toBe(1);
            expect(current.json().messageStats.messageCount).toBe(1);
            const batched = await app.inject({ method: 'POST', url: '/v2/usage/query-batch', headers,
                payload: { queries: [
                    { filters: { sessionIds: [session.id] }, dateRange: { startMs: 0, endMs: 1000 }, includeMessageStats: true },
                    { filters: { sessionIds: [session.id] }, dateRange: { startMs: 1000, endMs: 2000 }, includeMessageStats: true },
                    { filters: { sessionIds: ['unreadable-session'] }, dateRange: { startMs: 0, endMs: 2000 } },
                ] } });
            expect(batched.statusCode, batched.body).toBe(200);
            expect(batched.json().results.map((result: { value?: unknown; error?: string }) => result.value ?? result.error))
                .toEqual([expect.objectContaining({ totals: expect.objectContaining({ tokens: expect.objectContaining({ total: 5 }) }),
                    messageStats: { sessionCount: 1, messageCount: 1 } }),
                expect.objectContaining({ totals: expect.objectContaining({ tokens: expect.objectContaining({ total: 10 }) }),
                    messageStats: { sessionCount: 1, messageCount: 1 } }), 'not_found']);
            expect(batched.json()).not.toHaveProperty('priceCatalog');
            expect(batched.json().results[0].value).not.toHaveProperty('contributions');
            const legacy = await app.inject({ method: "POST", url: "/v1/usage/query", headers,
                payload: { sessionId: session.id, endTime: 1, groupBy: "day" } });
            expect(legacy.statusCode).toBe(200);
            expect(legacy.json().usage.map((bucket: { tokens: { total: number } }) => bucket.tokens.total)).toEqual([15]);
        });
    });

    it("queries authenticated period truth after baseline, model switch and correlated replay", async () => {
        const account = await db.account.create({ data: { publicKey: "pk-u0-authenticated-truth" }, select: { id: true } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: "u0-authenticated-truth", encryptionMode: "e2ee", metadata: "ciphertext",
        }, select: { id: true } });
        await withAuthenticatedTestApp(accountRoutes, async (app) => {
            const headers = { "content-type": "application/json", "x-test-user-id": account.id };
            const observations = [
                { observedAt: Date.parse("2026-07-01T10:00:00Z"), scope: "session_cumulative", modelId: "A", total: 100, source: "runtime" },
                { observedAt: Date.parse("2026-07-02T10:00:00Z"), scope: "turn_delta", modelId: "A", total: 10, source: "runtime", inferenceId: "a", turnId: "a" },
                { observedAt: Date.parse("2026-07-02T10:00:00Z"), scope: "turn_delta", modelId: "A", total: 10, source: "native", inferenceId: "a", turnId: "a" },
                { observedAt: Date.parse("2026-07-02T11:00:00Z"), scope: "turn_delta", modelId: "B", total: 10, source: "runtime", inferenceId: "b", turnId: "b" },
                { observedAt: Date.parse("2026-07-02T12:00:00Z"), scope: "session_final", modelId: "B", total: 120, source: "native" },
            ];
            for (const [index, observation] of observations.entries()) {
                const payload = {
                    sessionId: session.id, observedAt: observation.observedAt,
                    agentId: "codex", modelId: observation.modelId, source: observation.source,
                    scope: observation.scope, isCumulative: observation.scope !== "turn_delta",
                    externalKey: `u0-${index}`, turnId: observation.turnId,
                    tokens: { input: observation.total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: observation.total },
                    cost: { reportedUsd: 0, estimatedUsd: observation.total / 1000, costSource: "pricing_estimate", currency: "USD" },
                    metadata: { usageAccounting: { path: observation.source, status: "partial", inferenceId: observation.inferenceId } },
                };
                const result = await app.inject({ method: "POST", url: "/v2/usage-events", headers, payload });
                expect(result.statusCode).toBe(200);
                const replay = await app.inject({ method: "POST", url: "/v2/usage-events", headers, payload });
                expect(replay.statusCode).toBe(200);
                expect(replay.json()).toEqual(result.json());
            }
            await settleUsageCount(account.id);
            const query = await app.inject({ method: "POST", url: "/v2/usage/query", headers, payload: {
                dateRange: { startMs: Date.parse("2026-07-02T00:00:00Z"), endMs: Date.parse("2026-07-03T00:00:00Z") },
                filters: { sessionIds: [session.id] }, breakdowns: ["model", "source"], includeSeries: true,
            } });
            expect(query.statusCode).toBe(200);
            expect(query.json()).toMatchObject({ totals: { tokens: { total: 20 } },
                breakdowns: { model: expect.arrayContaining([
                    expect.objectContaining({ key: "A", tokens: expect.objectContaining({ total: 10 }) }),
                    expect.objectContaining({ key: "B", tokens: expect.objectContaining({ total: 10 }) }),
                ]) }, coverage: { status: "partial" },
            });
            const filtered = await app.inject({ method: "POST", url: "/v2/usage/query", headers, payload: {
                dateRange: { startMs: Date.parse("2026-07-02T00:00:00Z") },
                filters: { sessionIds: [session.id], modelIds: ["A"], sources: ["runtime"] },
            } });
            expect(filtered.statusCode).toBe(200);
            expect(filtered.json().totals.tokens.total).toBe(10);
            const legacy = await app.inject({ method: "POST", url: "/v1/usage/query", headers, payload: {
                sessionId: session.id, startTime: Date.parse("2026-07-02T00:00:00Z") / 1000,
                endTime: Date.parse("2026-07-03T00:00:00Z") / 1000, groupBy: "day",
            } });
            expect(legacy.statusCode).toBe(200);
            expect(legacy.json().usage.map((row: { tokens: { total: number } }) => row.tokens.total)).toEqual([20]);
            const unauthenticated = await app.inject({ method: "POST", url: "/v2/usage/query", payload: {} });
            expect(unauthenticated.statusCode).toBe(401);
        });
    });

    it("upserts usage report and emits ephemeral when sessionId is provided", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-account-usage-upsert" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-session",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            accountRoutes,
            async (app) => {
                const res = await app.inject({
                    method: "POST",
                    url: "/v2/usage-reports",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        key: "k1",
                        sessionId: session.id,
                        tokens: { total: 10, prompt: 5 },
                        cost: { total: 0.1 },
                    },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toMatchObject({
                    success: true,
                    reportId: expect.any(String),
                    createdAt: expect.any(Number),
                    updatedAt: expect.any(Number),
                });
            },
        );

        const stored = await db.usageReport.findUnique({
            where: {
                accountId_sessionId_key: {
                    accountId: account.id,
                    sessionId: session.id,
                    key: "k1",
                },
            },
            select: { id: true, data: true },
        });
        expect(stored).toEqual(
            expect.objectContaining({
                id: expect.any(String),
                data: { tokens: { total: 10, prompt: 5 }, cost: { total: 0.1 } },
            }),
        );
        await settleUsageCount(account.id);
        const deliveries = emitEphemeral.mock.calls.map(([delivery]) => ({
            ...delivery,
            payload: EphemeralUpdateSchema.parse(delivery.payload),
        }));
        expect(deliveries).toEqual([{
            userId: account.id,
            recipientFilter: { type: "user-scoped-only" },
            payload: { type: "usage", id: session.id, key: "k1", tokens: { total: 10, prompt: 5 },
                cost: { total: 0.1 }, timestamp: expect.any(Number), accountingChange: { sessionId: session.id },
                accountingChangeRecorded: true },
        }]);
        expect(await db.accountChange.count({
            where: { accountId: account.id, kind: 'account', entityId: USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1 },
        })).toBe(1);
    });

    it("returns 404 when sessionId does not belong to user", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-account-usage-missing-session" },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            accountRoutes,
            async (app) => {
                const res = await app.inject({
                    method: "POST",
                    url: "/v2/usage-reports",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: { key: "k1", sessionId: "missing-session", tokens: { total: 1 }, cost: { total: 1 } },
                });

                expect(res.statusCode).toBe(404);
                expect(res.json()).toEqual({ error: "Session not found" });
            },
        );

        expect(emitEphemeral).not.toHaveBeenCalled();
        expect(await db.usageReport.count()).toBe(0);
    });

    it("preserves legacy usage-report writes while exposing delta-based totals through v2 analytics", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-account-usage-legacy-bridge" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-legacy-bridge",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            accountRoutes,
            async (app) => {
                const first = await app.inject({
                    method: "POST",
                    url: "/v2/usage-reports",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        key: "legacy-k1",
                        sessionId: session.id,
                        tokens: { total: 10, input: 6, output: 4 },
                        cost: { total: 0.1 },
                    },
                });
                expect(first.statusCode).toBe(200);

                const second = await app.inject({
                    method: "POST",
                    url: "/v2/usage-reports",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        key: "legacy-k1",
                        sessionId: session.id,
                        tokens: { total: 15, input: 9, output: 6 },
                        cost: { total: 0.15 },
                    },
                });
                expect(second.statusCode).toBe(200);

                const delta = await db.usageEvent.findFirst({
                    where: { accountId: account.id, sessionId: session.id, totalTokens: 5 },
                    select: { reportedCostUsd: true },
                });
                expect(delta?.reportedCostUsd).toBe(0.05);

                await settleUsageCount(account.id);
                const query = await app.inject({
                    method: "POST",
                    url: "/v2/usage/query",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        filters: { sessionIds: [session.id] },
                        includeSeries: true,
                    },
                });

                expect(query.statusCode).toBe(200);
                expect(query.json()).toMatchObject({
                    v: 1,
                    totals: {
                        eventCount: 2,
                        tokens: { total: 15, input: 9, output: 6 },
                        cost: { reportedUsd: 0.15, estimatedUsd: null, currency: "USD" },
                    },
                });
            },
        );
    });

    it("treats decreased legacy cumulative snapshots as a fresh baseline delta", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-account-usage-legacy-reset" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-legacy-reset",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            accountRoutes,
            async (app) => {
                await app.inject({
                    method: "POST",
                    url: "/v2/usage-reports",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        key: "legacy-reset-k1",
                        sessionId: session.id,
                        tokens: { total: 20, input: 12, output: 8 },
                        cost: { total: 0.2 },
                    },
                });

                await app.inject({
                    method: "POST",
                    url: "/v2/usage-reports",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        key: "legacy-reset-k1",
                        sessionId: session.id,
                        tokens: { total: 5, input: 3, output: 2 },
                        cost: { total: 0.05 },
                    },
                });

                await settleUsageCount(account.id);
                const query = await app.inject({
                    method: "POST",
                    url: "/v2/usage/query",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        filters: { sessionIds: [session.id] },
                    },
                });

                expect(query.statusCode).toBe(200);
                expect(query.json()).toMatchObject({
                    totals: {
                        eventCount: 2,
                        tokens: { total: 25, input: 15, output: 10 },
                        cost: { reportedUsd: 0.25, estimatedUsd: null, currency: "USD" },
                    },
                });
            },
        );
    });

    it("accepts append-only usage events and returns structured v2 breakdowns", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-account-usage-events-v2" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-events-v2",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            accountRoutes,
            async (app) => {
                const ingest = await app.inject({
                    method: "POST",
                    url: "/v2/usage-events",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        sessionId: session.id,
                        observedAt: 1_714_000_000_000,
                        agentId: "claude",
                        backendMode: "remote",
                        modelId: "claude-sonnet-4-6",
                        projectKey: "project:abc",
                        workspaceId: "workspace-1",
                        machineId: "machine-1",
                        source: "claude_sdk",
                        scope: "turn_delta",
                        externalKey: "vendor-1",
                        turnId: "turn-1",
                        isCumulative: false,
                        tokens: {
                            input: 10,
                            output: 5,
                            reasoning: 0,
                            cacheRead: 0,
                            cacheWrite: 0,
                            total: 15,
                        },
                        cost: {
                            reportedUsd: 0.12,
                            estimatedUsd: 0,
                            currency: "USD",
                        },
                        context: {
                            usedTokens: 15,
                            windowTokens: 200000,
                        },
                    },
                });

                expect(ingest.statusCode).toBe(200);
                expect(ingest.json()).toMatchObject({
                    success: true,
                    eventId: expect.any(String),
                });
                const delivery = emitEphemeral.mock.calls[0]?.[0];
                expect(delivery).toMatchObject({
                    userId: account.id,
                    recipientFilter: { type: "user-scoped-only" },
                });
                expect(EphemeralUpdateSchema.parse(delivery?.payload)).toEqual({
                    type: "usage",
                    id: session.id,
                    key: "claude:claude-sonnet-4-6",
                    accountingChange: { sessionId: session.id, observedFromMs: 1_714_000_000_000 },
                    accountingChangeRecorded: true,
                    tokens: {
                        total: 15,
                        input: 10,
                        output: 5,
                        reasoning: 0,
                        cacheRead: 0,
                        cacheWrite: 0,
                    },
                    cost: {
                        total: 0.12,
                        reportedUsd: 0.12,
                        estimatedUsd: 0,
                    },
                    timestamp: expect.any(Number),
                });
                await settleUsageCount(account.id);
                expect(await db.accountChange.count({
                    where: { accountId: account.id, kind: 'account', entityId: USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1 },
                })).toBe(1);
                const query = await app.inject({
                    method: "POST",
                    url: "/v2/usage/query",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        breakdowns: ["agent", "model"],
                        filters: { sessionIds: [session.id], agentIds: ["claude"] },
                        includeSeries: true,
                    },
                });

                expect(query.statusCode).toBe(200);
                expect(query.json()).toMatchObject({
                    v: 1,
                    totals: {
                        eventCount: 1,
                        tokens: { total: 15 },
                        cost: { reportedUsd: 0.12, estimatedUsd: 0, currency: "USD" },
                    },
                    breakdowns: {
                        agent: [
                            expect.objectContaining({
                                key: "claude",
                                eventCount: 1,
                                tokens: expect.objectContaining({ total: 15 }),
                            }),
                        ],
                        model: [
                            expect.objectContaining({
                                key: "claude-sonnet-4-6",
                                eventCount: 1,
                                tokens: expect.objectContaining({ total: 15 }),
                            }),
                        ],
                    },
                });
            },
        );
    });

    it("returns additive insights, activity, leaders, and cost presentation for premium analytics queries", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-account-usage-events-premium" },
            select: { id: true },
        });
        const sessionA = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-events-premium-a",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });
        const sessionB = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-events-premium-b",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            accountRoutes,
            async (app) => {
                const events = [
                    {
                        sessionId: sessionA.id,
                        observedAt: Date.UTC(2024, 3, 25, 13, 0, 0),
                        agentId: "claude",
                        backendMode: "remote",
                        modelId: "claude-sonnet-4-6",
                        source: "claude_sdk",
                        externalKey: "premium-1",
                        tokens: { input: 12, output: 6, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 18 },
                        cost: { reportedUsd: 0.18, estimatedUsd: 0.11, invoiceUsd: 0.09, billingContext: "api_usage", costSource: "provider_reported", currency: "USD" },
                    },
                    {
                        sessionId: sessionB.id,
                        observedAt: Date.UTC(2024, 3, 26, 14, 0, 0),
                        agentId: "codex",
                        backendMode: "appServer",
                        modelId: "gpt-5-codex",
                        source: "codex_app_server",
                        externalKey: "premium-2",
                        tokens: { input: 20, output: 10, reasoning: 2, cacheRead: 3, cacheWrite: 0, total: 33 },
                        cost: { reportedUsd: 0, estimatedUsd: 0.21, invoiceUsd: 0, billingContext: "unknown", costSource: "pricing_estimate", currency: "USD" },
                    },
                ] as const;

                for (const event of events) {
                    const ingest = await app.inject({
                        method: "POST",
                        url: "/v2/usage-events",
                        headers: { "content-type": "application/json", "x-test-user-id": account.id },
                        payload: {
                            ...event,
                            projectKey: "project:premium",
                            workspaceId: "workspace-premium",
                            machineId: "machine-premium",
                            scope: "turn_delta",
                            turnId: null,
                            isCumulative: false,
                            context: {
                                usedTokens: event.tokens.total,
                                windowTokens: 200000,
                            },
                        },
                    });

                    expect(ingest.statusCode).toBe(200);
                }

                await settleUsageCount(account.id);
                const query = await app.inject({
                    method: "POST",
                    url: "/v2/usage/query",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        granularity: "day",
                        costMode: "estimated",
                        includeSeries: true,
                        includeInsights: true,
                        includeActivity: true,
                        includeLeaders: true,
                        includeModelTimeline: true,
                        includeMessageStats: true,
                        activityResolution: "both",
                        breakdowns: ["agent", "model", "session"],
                    },
                });

                expect(query.statusCode).toBe(200);
                const analytics = query.json();
                // Each Session used one model. Switching between Sessions is not a model change.
                expect(analytics.insights?.favoriteModelChangeCount).toBe(0);
                expect(analytics).toMatchObject({
                    v: 1,
                    totals: {
                        eventCount: 2,
                        tokens: { total: 51 },
                        cost: {
                            reportedUsd: 0.18,
                            estimatedUsd: 0.32,
                            invoiceUsd: 0.09,
                            currency: "USD",
                        },
                    },
                    insights: {
                        activeDays: 2,
                        longestStreakDays: 2,
                        sessionsUsed: 2,
                        modelsTried: 2,
                    },
                    activity: {
                        calendarDays: [
                            expect.objectContaining({ date: "2024-04-25", eventCount: 1 }),
                            expect.objectContaining({ date: "2024-04-26", eventCount: 1 }),
                        ],
                        weekdayHourBuckets: [
                            expect.objectContaining({ weekday: 4, hour: 13, eventCount: 1 }),
                            expect.objectContaining({ weekday: 5, hour: 14, eventCount: 1 }),
                        ],
                    },
                    leaders: {
                        agents: expect.arrayContaining([
                            expect.objectContaining({ key: "codex", eventCount: 1 }),
                            expect.objectContaining({ key: "claude", eventCount: 1 }),
                        ]),
                        engines: expect.arrayContaining([
                            expect.objectContaining({ key: "claude:remote", eventCount: 1 }),
                            expect.objectContaining({ key: "codex:appServer", eventCount: 1 }),
                        ]),
                    },
                    messageStats: {
                        sessionCount: 2,
                    },
                    costPresentation: {
                        mode: "estimated",
                        effectiveUsd: 0.32,
                        currency: "USD",
                    },
                });
            },
        );
    });
});
