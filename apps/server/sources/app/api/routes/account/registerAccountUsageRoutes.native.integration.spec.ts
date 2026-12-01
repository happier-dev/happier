import type { FastifyRequest } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountUsageRoutes } from './registerAccountUsageRoutes';
import { eventRouter } from '@/app/events/eventRouter';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { UsageNativeEventIngestBatchResponseSchema, UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

// Event delivery is the process-external boundary; admission and SQLite storage stay real.
vi.mock('@/utils/logging/log', () => ({ log: vi.fn() }));

describe('native usage HTTP admission', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(() => {});
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-native-usage-', initAuth: false });
    }, 120_000);
    afterAll(async () => {
        await harness.close();
        vi.mocked(eventRouter.emitEphemeral).mockRestore();
    });
    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([() => db.usageEvent.deleteMany(), () => db.session.deleteMany(), () => db.machine.deleteMany(), () => db.account.deleteMany()]);
    });

    it.each(['json', 'ndjson', 'compact-json', 'compact-ndjson'])('reports duration-only batch phases with unchanged %s results', async format => {
        const account = await db.account.create({ data: { publicKey: `usage-timing-${format}` } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-timing', metadata: 'ciphertext' } });
        await db.usageEvent.create({ data: { accountId: account.id, sessionId: session.id, observedAt: new Date(100),
            source: 'runtime', scope: 'turn_delta', isCumulative: false, turnId: 'timed-turn', agentId: 'codex',
            modelId: 'claude-haiku-4-5', inputTokens: 10, totalTokens: 10, metadata: {
                usageAccounting: { path: 'runtime', status: 'available', historyComplete: true },
            } } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                headers: { 'x-test-user-id': account.id, ...(format.endsWith('ndjson') ? { accept: 'application/x-ndjson' } : {}) },
                payload: { queries: [{ dateRange: { startMs: 0, endMs: 200 }, includeSeries: true }],
                    ...(format.startsWith('compact') ? { contributionQueries: [], sessionQueries: [] } : {}) } });
            expect(response.statusCode).toBe(200);
            const responseBody: string = response.body;
            const chunks = format.endsWith('ndjson')
                ? responseBody.trim().split('\n').map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)))
                : [UsageAnalyticsQueryBatchResponseSchema.parse(response.json())];
            const result = chunks.flatMap(chunk => chunk.results).find(result => 'value' in result);
            if (!result || !('value' in result)) throw new Error('Expected an admitted accounting answer');
            expect(result.value.totals.tokens.total).toBe(10);
            const header = response.headers['server-timing'];
            expect(typeof header).toBe('string');
            const phases = Object.fromEntries(String(header).split(', ').map(metric => {
                expect(metric).toMatch(/^(auth|read|fold|price|project|serialize);dur=\d+(?:\.\d+)?$/);
                const [name, duration] = metric.split(';dur=');
                return [name, Number(duration)];
            }));
            const expectedPhases = ['auth', 'read', 'fold', 'price', 'project'];
            if (!format.endsWith('ndjson')) expectedPhases.push('serialize');
            expect(Object.keys(phases)).toEqual(expectedPhases);
            for (const duration of Object.values(phases)) expect(duration).toBeGreaterThanOrEqual(0);
            for (const phase of expectedPhases.filter(phase => phase !== 'auth' && phase !== 'project')) {
                expect(phases[phase]).toBeGreaterThan(0);
            }
        });
    });

    it('acknowledges the committed native prefix and replays without double-counting', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-usage-batch-owner' } });
        const other = await db.account.create({ data: { publicKey: 'native-usage-batch-other' } });
        const machine = await db.machine.create({ data: { id: 'native-batch-machine', accountId: account.id, metadata: 'ciphertext' } });
        const unowned = await db.machine.create({ data: { id: 'native-batch-unowned', accountId: other.id, metadata: 'ciphertext' } });
        const event = (externalKey: string, machineId = machine.id) => ({
            subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'root', nativeSessionKey: 'thread' },
            observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', externalKey, isCumulative: false,
            tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        });
        const keys = async () => (await db.usageEvent.findMany({ where: { accountId: account.id } })).map(row => row.externalKey).sort();
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const post = (events: unknown[]) => app.inject({ method: 'POST', url: '/v2/usage-events/batch',
                headers: { 'x-test-user-id': account.id }, payload: { events } });
            const first = await post([event('accepted'), event('forbidden', unowned.id), event('tail')]);
            expect(first.statusCode).toBe(200);
            expect(first.json()).toEqual({ acknowledgedCount: 1, failure: { status: 404, error: 'Machine not found' } });
            expect(await keys()).toEqual(['accepted']);
            const laterDbError = await post([event('durable'), { ...event('bad-date'), observedAt: 8_640_000_000_000_001 }, event('tail')]);
            expect(laterDbError.statusCode).toBe(200);
            expect(laterDbError.json()).toEqual({ acknowledgedCount: 1, failure: { status: 500, error: 'Failed to save usage event' } });
            expect(await keys()).toEqual(['accepted', 'durable']);
            const events = [event('accepted'), ...Array.from({ length: 64 }, (_, index) => event(`batch-${index}`))];
            const newer = { ...events[1], tokens: { ...events[1].tokens, input: 8, total: 8 }, accounting: { status: 'available', asOfMs: 20 } };
            const old = { ...events[1], accounting: { status: 'partial', asOfMs: 10 } };
            let replayLookups = 0;
            let machineLookups = 0;
            const stop = observeSqliteRequests({ before(request) {
                if (request.model === 'UsageEvent' && (request.action === 'findMany' || request.action === 'findFirst')) replayLookups++;
                if (request.model === 'Machine' && (request.action === 'findMany' || request.action === 'findFirst')) machineLookups++;
            } });
            try {
                const replay = await post([...events, newer, old, {}, event('tail')]);
                expect(UsageNativeEventIngestBatchResponseSchema.parse(replay.json())).toEqual({
                    acknowledgedCount: events.length + 2, failure: { status: 400, error: 'Invalid parameters' },
                });
            } finally { stop(); }
            expect(await keys()).toEqual([...events.map(row => row.externalKey), 'durable'].sort());
            expect(await db.usageEvent.findFirst({ where: { accountId: account.id, externalKey: newer.externalKey } }))
                .toMatchObject({ totalTokens: 8 });
            console.log(JSON.stringify({ boundary: 'native-batch-replay-reads', rows: events.length + 2, replayLookups, machineLookups }));
            expect({ replayLookups, machineLookups }).toEqual({ replayLookups: 1, machineLookups: 1 });
        });
    });

    it('keeps a newer native settlement when a delayed batch replays the same key', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-replay-order' } });
        const machine = await db.machine.create({ data: { id: 'native-order-machine', accountId: account.id, metadata: 'ciphertext' } });
        const original = {
            subject: { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: 'root', nativeSessionKey: 'thread' },
            observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', externalKey: 'inference', isCumulative: false,
            tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            accounting: { status: 'partial', asOfMs: 10 },
        };
        let enterBatch!: () => void;
        let releaseBatch!: () => void;
        const entered = new Promise<void>(resolve => { enterBatch = resolve; });
        const held = new Promise<void>(resolve => { releaseBatch = resolve; });
        await withAuthenticatedTestApp(app => {
            app.addHook('preHandler', async (request: FastifyRequest) => {
                if (request.url !== '/v2/usage-events/batch') return;
                enterBatch();
                await held;
            });
            registerAccountUsageRoutes(app);
        }, async app => {
            const post = (payload: unknown, url = '/v2/usage-events') => app.inject({
                method: 'POST', url, headers: { 'x-test-user-id': account.id }, payload,
            });
            const delayed = post({ events: [original] }, '/v2/usage-events/batch');
            try {
                await Promise.race([entered, delayed.then(response => {
                    throw new Error(`Batch completed before the gate: ${response.statusCode}`);
                })]);
                const replay = await post(original);
                expect(replay.statusCode).toBe(200);
                const settlement = await post({ ...original, tokens: { ...original.tokens, input: 8, total: 8 },
                    cost: { ...original.cost, reportedUsd: 0.1 }, accounting: { status: 'available', asOfMs: 20 } });
                expect(settlement.statusCode).toBe(200);
                expect(await db.usageEvent.findMany({ where: { accountId: account.id } }))
                    .toMatchObject([{ totalTokens: 8, reportedCostUsd: 0.1 }]);
            } finally {
                releaseBatch();
                await delayed;
            }
            const result = await delayed;
            expect(result.statusCode).toBe(200);
            expect(UsageNativeEventIngestBatchResponseSchema.parse(result.json())).toEqual({ acknowledgedCount: 1 });
            expect(await db.usageEvent.findMany({ where: { accountId: account.id } }))
                .toMatchObject([{ totalTokens: 8, reportedCostUsd: 0.1 }]);
        });
    });

    it('deletes only the authenticated native root/range while keeping runtime witness history', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-route-account' } });
        const other = await db.account.create({ data: { publicKey: 'native-route-other' } });
        await db.machine.create({ data: { id: 'native-route-machine', accountId: account.id, metadata: 'ciphertext' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'native-route-session', metadata: 'ciphertext' } });
        const subject = { kind: 'native', machineId: 'native-route-machine', agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'root-1', nativeSessionKey: 'native-1' };
        const base = { observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', isCumulative: false, tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 }, cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } };
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async (app) => {
            const post = (payload: unknown, userId = account.id, url = '/v2/usage-events') => app.inject({ method: 'POST', url, headers: { 'x-test-user-id': userId }, payload });
            const unwitnessed = await post({ ...base, subject: { ...subject, linkedSessionId: session.id }, externalKey: 'unwitnessed' });
            expect(unwitnessed.statusCode).toBe(400);
            expect(unwitnessed.json()).toEqual({ error: 'Native Session link not found' });
            const missingMachine = await post({ ...base, subject: { ...subject, machineId: 'missing' }, externalKey: 'missing-machine' });
            expect(missingMachine.statusCode).toBe(404);
            expect(missingMachine.json()).toEqual({ error: 'Machine not found' });
            const runtime = await post({ ...base, sessionId: session.id, machineId: subject.machineId, externalKey: 'shared', metadata: { accountingSubject: subject, usageAccounting: { path: 'runtime', status: 'available', inferenceId: 'shared-inference' } } });
            expect(runtime.statusCode).toBe(200);
            expect((await post({ ...base, subject: { ...subject, sourceRootKey: 'wrong-root', linkedSessionId: session.id }, externalKey: 'wrong-link' })).statusCode).toBe(400);
            const native = await post({ ...base, subject: { ...subject, linkedSessionId: session.id }, externalKey: 'shared', accounting: { status: 'available', inferenceKey: 'shared-inference' } });
            expect(native.statusCode).toBe(200);
            expect((await post({ ...base, subject, externalKey: 'earlier', observedAt: 5 })).statusCode).toBe(200);
            expect((await post({ ...base, subject: { ...subject, sourceRootKey: 'root-2' }, externalKey: 'other-root' })).statusCode).toBe(200);
            const deletion = { machineId: subject.machineId, sourceRootKey: 'root-1', dateRange: { startMs: 10, endMs: 11 } };
            const path = '/v2/usage-events/delete-native-history';
            expect((await post(deletion, other.id, path)).statusCode).toBe(404);
            const deleted = await post(deletion, account.id, path);
            expect(deleted.statusCode).toBe(200);
            expect(deleted.json()).toEqual({ success: true, deletedEventCount: 1 });
            const wake = vi.mocked(eventRouter.emitEphemeral).mock.calls.at(-1)?.[0];
            expect(wake).toMatchObject({ userId: account.id, recipientFilter: { type: 'user-scoped-only' }, payload: { type: 'usage', id: null, key: 'native_history_deleted' } });
            expect(EphemeralUpdateSchema.safeParse(wake?.payload).success).toBe(true);
            expect((await post(deletion, account.id, path)).json()).toEqual({ success: true, deletedEventCount: 0 });
        });
        const rows = await db.usageEvent.findMany({ where: { accountId: account.id } });
        expect(rows.map((row) => row.externalKey).sort()).toEqual(['earlier', 'other-root', 'shared']);
        expect(rows.find((row) => row.externalKey === 'shared')?.sessionId).toBe(session.id);
    });
});
