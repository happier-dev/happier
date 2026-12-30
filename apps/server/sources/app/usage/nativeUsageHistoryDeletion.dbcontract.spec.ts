import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageSourceDeleteResultV1Schema } from '@happier-dev/protocol/usage/usageSources';
import { createNativeUsageCollector } from '../../../../cli/src/usage/collector/nativeUsageCollector';
import { createNativeUsageCaptureStore } from '../../../../cli/src/usage/collector/nativeUsageCaptureState';
import { createUsageObservationPublisher } from '../../../../cli/src/usage/createUsageObservationPublisher';
import { readOrCreateDeviceLocalSecretStorage } from '../../../../cli/src/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '../../../../cli/src/daemon/executionBudget/ExecutionBudgetRegistry';
import { accountUsageRoutePaths } from '@/app/api/routes/account/accountUsageRoutePaths';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests, selectsField } from '@/testkit/observeSqliteRequests';
import { db } from '@/storage/db';
import { settleUsageCount } from './counted/usageCount';
import { queryUsageAnalytics } from './usageQueryService';
import { nativeUsageCoverageKey } from './nativeUsageSourceCoverage';

const deletePath = accountUsageRoutePaths.nativeHistoryDelete;
const singletonPath = accountUsageRoutePaths.analyticsEventsIngest;
const firstDay = Date.UTC(2026, 0, 1);
const secondDay = Date.UTC(2026, 0, 2);
const agent = { pluginId: 'happier.agent.pi', localId: 'pi' };
const observations = (offset: number) => [firstDay, secondDay].map((day, index) => {
    const id = `reply-${offset}-${index}`;
    return { nativeSessionId: id, inferenceId: id, observedAt: day + offset,
        observation: { provider: 'pi' as const, source: 'native', scope: 'turn_delta' as const, key: id, modelId: 'fixture',
            tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
            cost: null, contextUsedTokens: null, contextWindowTokens: null } };
});

describe('native Usage history deletion through the collector and Home', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-history-home-', initAuth: true });
    });
    afterAll(async () => { await harness?.close(); });

    it.each(['whole source', 'date range', 'singleton fallback'] as const)('settles deletion with a lost import acknowledgement (%s)', async scope => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-history-collector-'));
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const writeHeld = Promise.withResolvers<void>();
        const releaseWrite = Promise.withResolvers<void>();
        const uploadClosed = Promise.withResolvers<void>();
        const deleteEntered = Promise.withResolvers<void>();
        const deleteHeld = Promise.withResolvers<void>();
        const releaseDelete = Promise.withResolvers<void>();
        const lateEntered = Promise.withResolvers<void>();
        const lateClosed = Promise.withResolvers<void>();
        const lateHandled = Promise.withResolvers<void>();
        let pauseWrite = false;
        let trackSingleton = false;
        const isLateUpload = (request: { url: string; headers: { [key: string]: unknown } }) =>
            request.headers['x-test-late'] === '1' || (trackSingleton && request.url === singletonPath);
        app.addHook('onRequest', async (request, reply) => {
            if (request.url === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH && pauseWrite) {
                reply.raw.once('close', () => { if (!reply.raw.writableFinished) uploadClosed.resolve(); });
            }
            if (isLateUpload(request)) {
                reply.raw.once('close', () => { if (!reply.raw.writableFinished) lateClosed.resolve(); });
            }
        });
        app.addHook('onRoute', route => {
            const handle = route.handler;
            if (route.url === deletePath) {
                route.handler = function (request, reply) {
                    deleteEntered.resolve();
                    return handle.call(this, request, reply);
                };
            }
            // Tighten only the batch transport so the publisher itself follows its HTTP 413 fallback.
            if (scope === 'singleton fallback' && route.url === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) route.bodyLimit = 400;
            if (route.url === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH || route.url === singletonPath) {
                route.handler = async function (request, reply) {
                    const trackLate = isLateUpload(request);
                    if (trackLate) lateEntered.resolve();
                    try { return await handle.call(this, request, reply); }
                    finally { if (trackLate) lateHandled.resolve(); }
                };
            }
        });
        await registerAccountUsageRoutes(app);
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const authority = { serverId: 'test-home', accountId: account.id, machineId };
        const late = new AbortController();
        let collector: ReturnType<typeof createNativeUsageCollector> | undefined;
        let pendingDelete: ReturnType<ReturnType<typeof createNativeUsageCollector>['deleteHistory']> | undefined;
        let stopping: ReturnType<ReturnType<typeof createNativeUsageCollector>['stop']> | undefined;
        let unobserve: (() => void) | undefined;
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
            const post = (path: string, body: unknown, signal?: AbortSignal) => fetch(`${origin}${path}`, {
                method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
                    ...(signal ? { 'x-test-late': '1' } : {}) },
                body: JSON.stringify(body), signal,
            });
            const deleteHistory = async (sourceRootKey: string, dateRange?: { startMs?: number; endMs?: number }) =>
                UsageSourceDeleteResultV1Schema.parse(await (await post(deletePath, { machineId, sourceRootKey, dateRange })).json());
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
            const publisher = createUsageObservationPublisher({ token, apiServerUrl: origin, emitUsageEvent: () => null });
            let onSourceChange: (() => void) | undefined;
            let offset = 100;
            collector = createNativeUsageCollector({ store, storage, authority, budgetRegistry: new ExecutionBudgetRegistry(),
                // The CLI's own types resolve differently from the Server package; the collector validates this row.
                discoverSources: async () => [{ agent, sourceKey: directory, root: directory, supported: true,
                    source: { kind: 'piAgentDir', agentDir: directory } } as never],
                resolveRoot: async () => { throw new Error('No root change in this journey'); },
                readAccounting: async () => ({ ok: true, value: { outcome: 'advanced', nextCursor: String(offset),
                    coverage: { complete: true }, observations: observations(offset) } }),
                subscribeSource: async (_source, notify) => { onSourceChange = notify; return { dispose() {} }; },
                publishNativeBatch: publisher.publishNativeBatch,
                deleteHistory: (source, dateRange) => deleteHistory(source.sourceId, dateRange),
            });
            const usageQuery = UsageAnalyticsQueryRequestSchema.parse({
                dateRange: { startMs: firstDay, endMs: secondDay + 86_399_999 },
            });
            const countedTokens = async () => {
                await settleUsageCount(account.id);
                return (await queryUsageAnalytics(account.id, usageQuery, undefined, false)).totals.tokens.total;
            };
            expect(await countedTokens()).toBe(0);
            const [source] = await collector.discover();
            await collector.setConsent(source!.sourceId, true);
            await collector.flushPending();
            const times = async () => (await db.usageEvent.findMany({ where: { accountId: account.id },
                orderBy: { observedAt: 'asc' }, select: { observedAt: true } })).map(row => row.observedAt.getTime());
            expect(await times()).toEqual([firstDay + 100, secondDay + 100]);
            expect(await countedTokens()).toBe(10);

            let writerPaused = false;
            let deletionPaused = false;
            unobserve = observePrismaRequests(db, { async before(request) {
                if (!request.transactionId || request.model !== 'UsageEvent') return;
                if (pauseWrite && !writerPaused && ['createMany', 'createOne'].includes(request.action)) {
                    writerPaused = true;
                    writeHeld.resolve();
                    await releaseWrite.promise;
                }
                if (!deletionPaused && request.action === 'findMany' && selectsField(request, 'metadata')) {
                    deletionPaused = true;
                    deleteHeld.resolve();
                    // Hold deletion until the next import has disconnected.
                    await releaseDelete.promise;
                }
            } });
            if (scope === 'singleton fallback') {
                pendingDelete = deleteHistory(source!.sourceId);
                await deleteHeld.promise;
                trackSingleton = true;
                offset = 200;
                onSourceChange!();
                await lateEntered.promise;
                stopping = collector.stop(source!.sourceId);
                await lateClosed.promise;
                releaseDelete.resolve();
                expect(await pendingDelete).toEqual({ success: true, deletedEventCount: 2 });
                await lateHandled.promise;
                await stopping;
                expect(await times(), 'the disconnected singleton restored deleted history').toEqual([]);
                expect(await countedTokens()).toBe(0);
                return;
            }
            pauseWrite = true;
            offset = 200;
            onSourceChange!();
            await writeHeld.promise;
            const dateRange = scope === 'date range' ? { startMs: firstDay, endMs: secondDay - 1 } : undefined;
            pendingDelete = collector.deleteHistory(source!.sourceId, dateRange);
            await Promise.all([uploadClosed.promise, deleteEntered.promise]);
            // PostgreSQL used to read the deletion page while the insert was held. SQLite's writer
            // queue already prevents that, so let its delete proceed once the insert is released.
            const passedWriter = await Promise.race([deleteHeld.promise.then(() => true), wait(250, false)]);
            const deletion = { success: true, deletedEventCount: scope === 'whole source' ? 4 : 2 };
            if (passedWriter) {
                releaseDelete.resolve();
                expect(await pendingDelete, 'deletion overtook the already admitted import').toEqual(deletion);
            }
            releaseWrite.resolve();
            await deleteHeld.promise;

            const sourceCoverage = { machineId, agent, sourceRootKey: source!.sourceId, status: 'partial' as const, sequence: Date.now() + 1_000 };
            const lateUpload = post(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, { events: [], sourceCoverage }, late.signal).catch(error => error);
            await lateEntered.promise;
            late.abort();
            await lateClosed.promise;
            expect(await lateUpload).toMatchObject({ name: 'AbortError' });
            releaseDelete.resolve();
            expect(await pendingDelete).toEqual(deletion);
            await lateHandled.promise;
            await collector.flushPending();
            expect(await times()).toEqual(scope === 'whole source' ? [] : [secondDay + 100, secondDay + 200]);
            expect(await countedTokens()).toBe(scope === 'whole source' ? 0 : 10);
            const fact = await db.usageAccountingProjection.findUnique({ where: { recordKey: nativeUsageCoverageKey(account.id, sourceCoverage) } });
            expect(fact?.validFromMs, 'the disconnected request restored source coverage').not.toBe(BigInt(sourceCoverage.sequence));
        } finally {
            late.abort();
            releaseWrite.resolve();
            releaseDelete.resolve();
            await pendingDelete?.catch(() => {});
            await stopping?.catch(() => {});
            unobserve?.();
            await collector?.dispose();
            await app.close();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
