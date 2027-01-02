import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { seedCountedUsageEvents } from '@/app/usage/counted/usageCount.testkit';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { registerAccountUsageRoutes } from './registerAccountUsageRoutes';
import { registerNativeUsageCoverageRouteTests } from './nativeUsageCoverageRoute.testkit';
import { eventRouter } from '@/app/events/eventRouter';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { UsageEventIngestRequestSchema, UsageNativeEventIngestBatchResponseSchema, UsageAnalyticsQueryBatchResponseSchema, UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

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
        await harness.resetDbTables([
            () => db.usageEvent.deleteMany(), () => db.accessKey.deleteMany(), () => db.ephemeralRunnerActivation.deleteMany(),
            () => db.session.deleteMany(), () => db.machine.deleteMany(), () => db.account.deleteMany(),
        ]);
    });

    registerNativeUsageCoverageRouteTests();

    it('deduplicates detached runtime usage for the authenticated requester and rejects a body-supplied Account', async () => {
        const requester = await db.account.create({ data: { publicKey: 'finite-usage-requester' } });
        const installed = await db.account.create({ data: { publicKey: 'finite-usage-installed' } });
        const event = {
            subject: { kind: 'account_runtime', v: 1 },
            observedAt: 10, agentId: 'codex', source: 'deepsec-process', scope: 'turn_delta',
            externalKey: 'measured-observation', isCumulative: false,
            tokens: { input: 8, output: 4, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
            cost: { reportedUsd: 0.02, estimatedUsd: null, currency: 'USD' },
        };
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const post = (payload: object) => app.inject({ method: 'POST', url: '/v2/usage-events',
                headers: { 'x-test-user-id': requester.id }, payload });
            const first = await post(event);
            expect(first.statusCode).toBe(200);
            const receipt = first.json();
            expect(receipt).toEqual({ success: true, eventId: expect.any(String), createdAt: expect.any(Number) });
            const replay = await post(event);
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toEqual(receipt);
            const crossed = await post({ ...event, externalKey: 'crossed-observation',
                subject: { ...event.subject, accountId: installed.id } });
            expect(crossed.statusCode).toBe(400);
            await settleUsageCount(requester.id);
            const query = async (accountId: string) => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query',
                    headers: { 'x-test-user-id': accountId }, payload: {
                        dateRange: { startMs: 0, endMs: 20 }, filters: { agentIds: ['codex'] },
                    } });
                expect(response.statusCode).toBe(200);
                return UsageAnalyticsQueryResponseSchema.parse(response.json());
            };
            expect((await query(requester.id)).totals).toMatchObject({ eventCount: 1,
                tokens: { input: 8, output: 4, reasoning: null } });
            expect((await query(installed.id)).totals.eventCount).toBe(0);
            expect(await db.usageEvent.findMany({ select: { accountId: true, sessionId: true } }))
                .toEqual([{ accountId: requester.id, sessionId: null }]);
        });
    });

    it('joins eligible Work rows only for a client that accepts the represented count', async () => {
        const account = await db.account.create({ data: { publicKey: 'usage-joined-work' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'joined-work', metadata: 'ciphertext' } });
        await seedCountedUsageEvents({ data: [100, 3_600_200, 3_600_250].map(observedAtMs => ({
            accountId: account.id, sessionId: session.id, observedAt: new Date(observedAtMs),
            source: 'runtime', scope: 'turn_delta', isCumulative: false, turnId: 'joined-turn', agentId: 'codex',
            modelId: 'claude-haiku-4-5', inputTokens: 10, totalTokens: 10,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } },
        })) });
        await settleUsageCount(account.id);

        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const query = { dateRange: { startMs: 0, endMs: 3_600_300 } };
            const autopsy = { ...query, filters: { sessionIds: [session.id] } };
            const request = async (accept?: string) => {
                const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch',
                    headers: { 'x-test-user-id': account.id, ...(accept ? { accept } : {}) },
                    payload: { queries: [query, autopsy], contributionQueries: [query, autopsy] } });
                expect(response.statusCode).toBe(200);
                const chunks = accept?.startsWith('application/x-ndjson')
                    ? response.body.trim().split('\n').map(line => UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line)))
                    : [UsageAnalyticsQueryBatchResponseSchema.parse(response.json())];
                const pages = chunks.flatMap(chunk => chunk.contributionPages ?? []);
                return {
                    work: pages.find(page => !page.query.filters?.sessionIds?.length),
                    autopsy: pages.find(page => page.query.filters?.sessionIds?.length === 1),
                };
            };

            const [legacy, jsonWork] = await Promise.all([
                request('application/x-ndjson; contribution-projection=work; contribution-encoding=dictionary'),
                request('application/json; contribution-projection=work; joined-contributions=1'),
            ]);
            expect(legacy.work?.rows.map(row => [row.observedAtMs, row.tokens.total])).toEqual([[100, 10], [3_600_200, 20]]);
            expect(legacy.work?.rows.every(row => !Object.hasOwn(row, 'representedCount'))).toBe(true);
            for (const joined of [
                jsonWork,
                await request('application/x-ndjson; contribution-projection=work; joined-contributions=1; contribution-encoding=dictionary'),
                await request('application/x-ndjson; contribution-projection=work; joined-contributions=1; contribution-encoding=dictionary-v2'),
            ]) {
                expect.soft(joined.work).toMatchObject({ totalCount: 1, nextOffset: null,
                    rows: [{ id: legacy.work?.rows[0]?.id, observedAtMs: 3_600_200, representedCount: 2,
                        tokens: { total: 30 }, eventCount: 3 }] });
                expect.soft(joined.autopsy?.rows).toEqual(legacy.autopsy?.rows);
                expect.soft(joined.autopsy?.rows).toHaveLength(2);
            }
            const coach = await request('application/x-ndjson; contribution-projection=evidence; joined-contributions=1');
            const details = await request();
            for (const response of [coach, details]) {
                expect(response.work?.rows.map(row => row.tokens.total)).toEqual([10, 20]);
                expect(response.work?.rows.every(row => !Object.hasOwn(row, 'representedCount'))).toBe(true);
            }
        });
    });

    it.each(['json', 'ndjson', 'compact-json', 'compact-ndjson'])('reports duration-only batch phases with unchanged %s results', async format => {
        const account = await db.account.create({ data: { publicKey: `usage-timing-${format}` } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-timing', metadata: 'ciphertext' } });
        await seedCountedUsageEvents({ data: { accountId: account.id, sessionId: session.id, observedAt: new Date(100),
            source: 'runtime', scope: 'turn_delta', isCumulative: false, turnId: 'timed-turn', agentId: 'codex',
            modelId: 'claude-haiku-4-5', inputTokens: 10, totalTokens: 10, metadata: {
                usageAccounting: { path: 'runtime', status: 'available', historyComplete: true },
            } } });
        await settleUsageCount(account.id);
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
                expect(metric).toMatch(/^(auth|read|fold|price|project|serialize|beforeStream);dur=\d+(?:\.\d+)?$/);
                const [name, duration] = metric.split(';dur=');
                return [name, Number(duration)];
            }));
            const expectedPhases = ['auth', 'read', 'fold', 'price', 'project'];
            expectedPhases.push(format.endsWith('ndjson') ? 'beforeStream' : 'serialize');
            expect(Object.keys(phases)).toEqual(expectedPhases);
            for (const duration of Object.values(phases)) expect(duration).toBeGreaterThanOrEqual(0);
            expect(phases.fold, 'folding runs when the usage counter writes the counted rows').toBe(0);
            for (const phase of expectedPhases.filter(phase => phase === 'read' || phase === 'price' || phase === 'serialize')) {
                expect(phases[phase], phase).toBeGreaterThan(0);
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

            await db.$executeRaw`CREATE TRIGGER "reject_usage_fixture" BEFORE INSERT ON "UsageEvent"
                WHEN NEW."externalKey" = 'db-rejected' BEGIN SELECT RAISE(ABORT, 'fixture row refused'); END`;
            try {
                const rejected = await post([event('sql-prefix'), event('db-rejected'), event('sql-tail')]);
                expect(rejected.statusCode).toBe(200);
                expect(UsageNativeEventIngestBatchResponseSchema.parse(rejected.json()))
                    .toEqual({ acknowledgedCount: 1, failure: { status: 400, error: 'Usage event could not be stored' } });
                expect(await keys()).toEqual(['accepted', 'durable', 'sql-prefix']);
                const single = await app.inject({ method: 'POST', url: '/v2/usage-events',
                    headers: { 'x-test-user-id': account.id }, payload: event('db-rejected') });
                expect(single.statusCode).toBe(400);
                expect(single.json()).toEqual({ error: 'Usage event could not be stored' });
                expect((await post([event('sql-tail')])).json()).toEqual({ acknowledgedCount: 1 });
            } finally {
                await db.$executeRaw`DROP TRIGGER "reject_usage_fixture"`;
            }
            // Fail the durable counter handoff after UsageEvent insertion.
            await db.$executeRaw`CREATE TRIGGER "reject_usage_count_handoff" BEFORE INSERT ON "UsageCountedConversation"
                BEGIN SELECT RAISE(ABORT, 'fixture transaction refused'); END`;
            try {
                expect((await post([event('rolled-back')])).json()).toEqual({
                    acknowledgedCount: 0, failure: { status: 500, error: 'Failed to save usage event' },
                });
                expect(await keys()).toEqual(['accepted', 'durable', 'sql-prefix', 'sql-tail']);
            } finally {
                await db.$executeRaw`DROP TRIGGER "reject_usage_count_handoff"`;
            }
            const events = [event('accepted'), ...Array.from({ length: 64 }, (_, index) => event(`batch-${index}`))];
            const newer = { ...events[1], tokens: { ...events[1].tokens, input: 8, total: 8 }, accounting: { status: 'available', asOfMs: 20 } };
            const old = { ...events[1], accounting: { status: 'partial', asOfMs: 10 } };
            const countBatchReads = async (rows: unknown[]) => {
                let replayLookups = 0;
                let machineLookups = 0;
                const transactions = new Set<string | undefined>();
                const stop = observeSqliteRequests({ before(request) {
                    if (request.model === 'UsageEvent' && (request.action === 'findMany' || request.action === 'findFirst')) {
                        replayLookups++;
                        transactions.add(request.transactionId);
                    }
                    if (request.model === 'Machine' && (request.action === 'findMany' || request.action === 'findFirst')) {
                        machineLookups++;
                        transactions.add(request.transactionId);
                    }
                    if (request.model === 'UsageEvent' && (request.action === 'createOne' || request.action === 'updateOne')) {
                        transactions.add(request.transactionId);
                    }
                } });
                try {
                    const response = await post(rows);
                    expect({ replayLookups, machineLookups, transactions: transactions.size })
                        .toEqual({ replayLookups: 1, machineLookups: 1, transactions: 1 });
                    expect(transactions.has(undefined)).toBe(false);
                    return UsageNativeEventIngestBatchResponseSchema.parse(response.json());
                } finally {
                    stop();
                }
            };
            expect(await countBatchReads([event('accepted')])).toEqual({ acknowledgedCount: 1 });
            expect(await countBatchReads([...events, newer, old, {}, event('tail')])).toEqual({
                acknowledgedCount: events.length + 2, failure: { status: 400, error: 'Invalid parameters' },
            });
            expect(await keys()).toEqual([...events.map(row => row.externalKey), 'durable', 'sql-prefix', 'sql-tail'].sort());
            expect(await db.usageEvent.findFirst({ where: { accountId: account.id, externalKey: newer.externalKey } }))
                .toMatchObject({ totalTokens: 8 });
        });
    });

    it('stores a Codex running total past the 32-bit range beside the requests it covers, by day and model', async () => {
        const account = await db.account.create({ data: { publicKey: 'codex-mixed-accounting' } });
        const machine = await db.machine.create({ data: { id: 'codex-mixed-machine', accountId: account.id, metadata: 'ciphertext' } });
        const firstDay = Date.UTC(2026, 0, 1);
        const secondDay = Date.UTC(2026, 0, 2);
        // Codex's old token_count records report totals for the whole Session;
        // token_usage_record reports each inference, including its cached input.
        const event = (externalKey: string, observedAt: number, modelId: string, total: number, cumulative = false) => ({
            subject: { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: 'root', nativeSessionKey: 'mixed-rollout' },
            observedAt, agentId: 'codex', source: 'codex-native-accounting', modelId,
            scope: cumulative ? 'session_cumulative' : 'turn_delta', externalKey, isCumulative: cumulative,
            tokens: { input: total, output: 0, reasoning: 0, cacheRead: total, cacheWrite: 0, total },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            accounting: { status: 'available', inputIncludesCache: true, outputIncludesReasoning: true, asOfMs: observedAt,
                ...(cumulative ? {} : { responseKey: createHash('sha256').update(externalKey).digest('hex'), inferenceKey: externalKey }) },
        });
        const first = event('first-inference', firstDay + 100, 'gpt-5.3-codex', 150_000);
        const runningTotal = event('running-total', firstDay + 200, first.modelId, 2 ** 31, true);
        const next = event('second-inference', secondDay + 100, 'gpt-5.4', 190_000);
        [first, runningTotal, next].forEach(row => UsageEventIngestRequestSchema.parse(row));
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const post = (events: unknown[]) => app.inject({ method: 'POST', url: '/v2/usage-events/batch',
                headers, payload: { events } });
            const readKeys = () => db.usageEvent.findMany({
                where: { accountId: account.id }, orderBy: { externalKey: 'asc' }, select: { externalKey: true },
            });
            const events = [first, runningTotal, next];
            expect(UsageNativeEventIngestBatchResponseSchema.parse((await post(events)).json())).toEqual({ acknowledgedCount: 3 });
            expect((await post(events)).json()).toEqual({ acknowledgedCount: 3 });
            expect(await readKeys()).toEqual(events.map(({ externalKey }) => ({ externalKey })).sort((left, right) =>
                left.externalKey.localeCompare(right.externalKey)));

            await settleUsageCount(account.id);
            const response = await app.inject({ method: 'POST', url: '/v2/usage/query', headers, payload: {
                dateRange: { startMs: firstDay, endMs: Date.UTC(2026, 0, 3) }, granularity: 'day',
                includeSeries: true, breakdowns: ['model'],
            } });
            expect(response.statusCode).toBe(200);
            const usage = UsageAnalyticsQueryResponseSchema.parse(response.json());
            // The part of the running total no request explains is counted once, without a model.
            const unexplained = 2 ** 31 - 150_000;
            expect(usage.totals.tokens).toMatchObject({ total: 2 ** 31 + 190_000, cacheRead: 2 ** 31 + 190_000 });
            expect(usage.series?.map(bucket => [bucket.bucketStartMs, bucket.tokens.total])).toEqual([
                [firstDay, 2 ** 31], [secondDay, 190_000],
            ]);
            expect(usage.breakdowns?.model?.map(model => [model.key, model.tokens.total]).sort()).toEqual([
                ['gpt-5.3-codex', 150_000], ['gpt-5.4', 190_000], ['unknown', unexplained],
            ]);
        });
    });

    // Pause before the write transaction acquires the database. The former read
    // snapshot has completed here, and the deletion can commit normally.
    async function beforeBatchWrite<T>(remove: () => Promise<void>, ingest: () => Promise<T>): Promise<T> {
        // Observe the writer engine before BEGIN. Overriding db.$transaction
        // changes how Prisma's nested savepoint client inherits that method.
        const engine: { transaction: (...args: unknown[]) => Promise<unknown> } = Reflect.get(db, '_engine');
        const transaction = engine.transaction.bind(engine);
        let removed = false;
        const spy = vi.spyOn(engine, 'transaction').mockImplementation(async (...args) => {
            if (args[0] === 'start' && !removed) {
                removed = true;
                await remove();
            }
            return transaction(...args);
        });
        try {
            const result = await ingest();
            expect(removed).toBe(true);
            return result;
        } finally {
            spy.mockRestore();
        }
    }

    function nativeEvent(machineId: string, externalKey: string) {
        return {
            subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: 'root', nativeSessionKey: 'thread' },
            observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', externalKey, isCumulative: false,
            tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        };
    }

    it('only reads requested Runner witnesses and keeps the witnessed conversation out of native sums', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-runner-witness', encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: 'native-runner-witness-machine', accountId: account.id, metadata: '{}' } });
        const native = { ...nativeEvent(machine.id, 'native-turn'), observedAt: Date.UTC(2026, 11, 27),
            accounting: { status: 'available', inferenceKey: 'native-reply', nativeSessionKey: 'a'.repeat(64) } };
        const { agent } = native.subject;
        const thread = createHash('sha256').update(JSON.stringify([
            account.id, machine.id, agent.pluginId, agent.localId, native.accounting.nativeSessionKey,
        ])).digest('hex');
        await seedCountedUsageEvents({ data: [thread, thread.toUpperCase(), thread + ' ', 'unrelated'].map(nativeSessionKey => ({
            accountId: account.id, observedAt: new Date(native.observedAt), agentId: 'codex',
            source: 'runtime', scope: 'turn_delta', totalTokens: 1,
            metadata: { usageAccounting: { path: 'runtime', nativeSessionKey } },
        })) });
        const returnedThreads: unknown[] = [];
        const stop = observeSqliteRequests({ after({ rawSql }, result) {
            if (rawSql?.includes('SELECT DISTINCT') && rawSql.includes('nativeSessionKey') && Array.isArray(result)) {
                returnedThreads.push(...result);
            }
        } });
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const response = await app.inject({
                    method: 'POST', url: '/v2/usage-events/batch', headers: { 'x-test-user-id': account.id },
                    payload: { events: [native] },
                });
                expect(response.statusCode, response.body).toBe(200);
                expect(UsageNativeEventIngestBatchResponseSchema.parse(response.json()).acknowledgedCount).toBe(1);
            });
        } finally {
            stop();
        }
        expect(returnedThreads).toEqual([{ thread }]);
        expect(await db.usageEvent.findMany({ where: { accountId: account.id, source: native.source }, select: { externalKey: true } }))
            .toEqual([{ externalKey: native.externalKey }]);
    });

    it('refuses a late observation when Session teardown removes its Runner before the batch write', async () => {
        const account = await db.account.create({ data: { publicKey: 'runner-owner', encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'runner', metadata: '{}', encryptionMode: 'plain' } });
        const runner = await db.machine.create({ data: {
            id: 'runner', accountId: account.id, kind: 'ephemeral_session_runner',
            metadata: encodePlainMachineStoredContent({ v: 1 }),
            dataEncryptionKey: Uint8Array.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            installationId: 'runner-installation', installationPublicKey: new Uint8Array(32).fill(7),
        } });
        const machine = await db.machine.create({ data: { id: 'persistent', accountId: account.id, metadata: '{}' } });
        await inTx(async tx => expect(await createSessionMachineAccessKeyInTx(tx, {
            accountId: account.id, sessionId: session.id, machineId: runner.id, data: 'test-fixture',
        })).toMatchObject({ ok: true }));
        await db.ephemeralRunnerActivation.create({ data: {
            id: '00000000-0000-4000-8000-000000000013', creatorAccountId: account.id, creatorTokenEpoch: 0, draftId: 'runner-draft',
            sessionId: session.id, machineId: runner.id, state: 'materialized', workspacePolicy: 'choose_on_endpoint',
            activationExpiresAt: null, homeServerIdentityId: 'runner-home', activationSigningPublicKey: 'a'.repeat(43),
            authoringCommitment: 'b'.repeat(43), artifact: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: 'c'.repeat(64) },
            endpointFactsRecipient: { mode: 'plain', creatorAccountId: account.id },
        } });

        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await beforeBatchWrite(async () => {
                await expect(deleteOwnedSession({ reason: 'user_request', ownerAccountId: account.id, sessionId: session.id }))
                    .resolves.toEqual({ ok: true });
                expect(await db.machine.count({ where: { id: runner.id } })).toBe(0);
                expect(await db.accessKey.count({ where: { machineId: runner.id } })).toBe(0);
            }, () => app.inject({
                method: 'POST', url: '/v2/usage-events/batch', headers: { 'x-test-user-id': account.id },
                payload: { events: [nativeEvent(machine.id, 'prefix'), nativeEvent(runner.id, 'runner'), nativeEvent(machine.id, 'suffix')] },
            }));
            expect(response.statusCode).toBe(200);
            expect(await db.usageEvent.findMany({ where: { accountId: account.id }, select: { externalKey: true } }))
                .toEqual([{ externalKey: 'prefix' }]);
            expect(UsageNativeEventIngestBatchResponseSchema.parse(response.json()))
                .toEqual({ acknowledgedCount: 1, failure: { status: 404, error: 'Machine not found' } });
        });
    });

    it('persists a replay whose newer settlement was deleted before the batch write', async () => {
        const account = await db.account.create({ data: { publicKey: 'history-owner' } });
        const machine = await db.machine.create({ data: { id: 'history-machine', accountId: account.id, metadata: 'ciphertext' } });
        const event = nativeEvent(machine.id, 'replay');
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const post = (url: string, payload: object) => app.inject({
                method: 'POST', url, headers: { 'x-test-user-id': account.id }, payload,
            });
            const newer = { ...event, observedAt: event.observedAt + 1, tokens: { ...event.tokens, input: 2, total: 2 } };
            expect((await post('/v2/usage-events', newer)).statusCode).toBe(200);
            const response = await beforeBatchWrite(async () => {
                // This Home's own deletion waits for the import. Another Home process on the same database doesn't.
                expect(await db.usageEvent.deleteMany({ where: { accountId: account.id } })).toEqual({ count: 1 });
            }, () => post('/v2/usage-events/batch', { events: [event] }));
            expect(response.statusCode).toBe(200);
            expect(UsageNativeEventIngestBatchResponseSchema.parse(response.json())).toEqual({ acknowledgedCount: 1 });
            expect(await db.usageEvent.findMany({ where: { accountId: account.id }, select: { externalKey: true, totalTokens: true } }))
                .toEqual([{ externalKey: event.externalKey, totalTokens: 1 }]);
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
            const post = (payload: object, url = '/v2/usage-events') => app.inject({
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

    it('admits a linked runtime turn once and refuses attribution from another Account', async () => {
        const owner = await db.account.create({ data: { publicKey: 'linked-runtime-owner' } });
        const other = await db.account.create({ data: { publicKey: 'linked-runtime-other' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: 'linked-runtime', metadata: 'ciphertext' } });
        const turnId = 'linked-runtime-turn';
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId, status: 'completed', startedAt: 1n, updatedAt: 2n } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const post = (accountId: string) => app.inject({ method: 'POST', url: '/v2/usage-events',
                headers: { 'x-test-user-id': accountId }, payload: { sessionId: session.id, turnId, observedAt: 10,
                    agentId: 'codex', source: 'codex-runtime', scope: 'turn_delta', isCumulative: false,
                    tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
                    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } });
            let admissions = 0;
            const stop = observeSqliteRequests({ before(request) {
                if (request.model === 'Session' && request.action === 'findFirst'
                    && (request.args as { where?: { id?: string } }).where?.id === session.id) admissions++;
                if (request.model === 'SessionTurn' && request.action === 'findUnique'
                    && (request.args as { select?: { session?: { select?: { accountId?: boolean } } } })
                        .select?.session?.select?.accountId) admissions++;
            } });
            try {
                const foreign = await post(other.id);
                expect(foreign.statusCode).toBe(404);
                expect(foreign.json()).toEqual({ error: 'Session not found' });
                expect(await db.usageEvent.count({ where: { accountId: other.id } })).toBe(0);
                admissions = 0;
                const linked = await post(owner.id);
                expect(linked.statusCode, linked.body).toBe(200);
                expect(await db.usageEvent.count({ where: { accountId: owner.id, sessionId: session.id, turnId } })).toBe(1);
                expect(admissions, 'Session authority reads per request').toBe(1);
            } finally { stop(); }
        });
    });

    it('keeps an admitted Session link when a native inference replays without its Browse claim', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-copy-owner' } });
        const machine = await db.machine.create({ data: { id: 'native-copy-machine', accountId: account.id, metadata: 'ciphertext' } });
        const externalIdentityTag = `direct:v1:${'a'.repeat(64)}`;
        const session = await db.session.create({ data: { accountId: account.id, tag: 'claimed-native-log', metadata: 'ciphertext', externalIdentityTag } });
        const subject = { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
            sourceRootKey: 'claude-root', nativeSessionKey: 'copied-thread' };
        const event = { subject, externalKey: 'copied-inference', observedAt: 10, agentId: 'claude', source: 'claude-native',
            scope: 'turn_delta', isCumulative: false, tokens: { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
            accounting: { status: 'available', asOfMs: 10 }, cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' } };
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const post = (url: string, payload: object) => app.inject({ method: 'POST', url,
                headers: { 'x-test-user-id': account.id }, payload });
            const first = await post('/v2/usage-events/batch', { events: [{ ...event, nativeSessionLink: { sessionId: session.id, externalIdentityTag } }] });
            expect(first.statusCode).toBe(200);
            expect(first.json().acknowledgedCount).toBe(1);
            const accounting = async () => {
                const read = await post('/v2/usage/query-batch', { queries: [{}, { filters: { sessionIds: [session.id] } }] });
                expect(read.statusCode).toBe(200);
                return UsageAnalyticsQueryBatchResponseSchema.parse(read.json()).results.map(row => 'value' in row ? row.value.totals.tokens.total : null);
            };
            await settleUsageCount(account.id);
            expect(await accounting()).toEqual([12, 12]);
            const copy = { ...event, tokens: { ...event.tokens, input: 11, total: 13 }, accounting: { ...event.accounting, asOfMs: 20 } };
            const replay = await post('/v2/usage-events', copy);
            expect(replay.statusCode).toBe(200);
            await settleUsageCount(account.id);
            expect(await accounting()).toEqual([13, 13]);
            expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(1);

            await db.session.delete({ where: { id: session.id } });
            const afterDelete = await post('/v2/usage-events/batch', { events: [{ ...copy, accounting: { ...copy.accounting, asOfMs: 30 } }] });
            expect(afterDelete.statusCode).toBe(200);
            expect(afterDelete.json().acknowledgedCount).toBe(1);
            expect((await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id } })).sessionId).toBeNull();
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
            const post = (payload: object, userId = account.id, url = '/v2/usage-events') => app.inject({ method: 'POST', url, headers: { 'x-test-user-id': userId }, payload });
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
