import type { ExternalSessionsSource } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import type { UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import { UsageEventIngestRequestSchema, type UsageEventIngestRequest } from '@happier-dev/protocol';
import { USAGE_EVENT_INGEST_REFUSALS, USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageNativeEventIngestBatchRequestSchema, type UsageNativeSourceCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createPiExternalSessionsContribution } from '../../../../../packages/plugins/pi/src/agent/externalSessions/contribution';
import { createOpenCodeExternalSessionsContribution } from '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/external/contribution';
import { createClaudeExternalSessionsContribution } from '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/contribution';
import { createCodexExternalSessionsContribution } from '../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/contribution';
import type { AgentExternalSessionsManagedEndpointRead } from '@happier-dev/plugin-sdk/sessions/external';
import { createBoundedAgentExternalSessionsContribution } from '@/session/external/agentExternalSessionsInvocation';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { createManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { projectMachineWorkSummary } from '@/daemon/machines/machineWorkSummary';
import { createUsageObservationPublisher, NATIVE_USAGE_UPLOAD_WINDOW_ROWS } from '../createUsageObservationPublisher';
import { deriveNativeUsageAccountingIdentity } from './nativeUsageAccountingIdentity';
import { type NativeUsageCaptureSource, type LegacyNativeUsageCaptureSource } from './nativeUsageCaptureState';
import { createNativeUsageCaptureStoreFixture as createNativeUsageCaptureStore } from './nativeUsageCaptureStore.testkit';
import { createNativeUsageCollector } from './nativeUsageCollector';
import type { NativeUsageSourceDescriptor } from './nativeUsageSourceDiscovery';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { createExternalSessionObservationReconciler } from '@/api/session/external/leases/createExternalSessionObservationReconciler';
import { lookupClaimedExternalSessionIdentities } from '@/api/session/external/linking/externalSessionIdentity';
import { SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2 } from '@happier-dev/protocol/sessions/control/contract';

describe('consented native accounting collector', () => {
    it('confirms later requests and exposes the oversized cumulative row as a source error', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-storage-refusal-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const sourceId = 'codex';
        const oversizedTotal = 2 ** 31;
        const pending = [10, 20, 30, 40].map(observedAt => {
            const total = observedAt === 20 ? oversizedTotal : 12;
            return {
                nativeSessionId: 'thread', observedAt, inferenceId: `row-${observedAt}`,
                observation: {
                    provider: 'codex', source: 'native',
                    scope: total === oversizedTotal ? 'session_cumulative' as const : 'turn_delta' as const,
                    key: `row-${observedAt}`, modelId: 'model',
                    tokens: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total },
                    cost: null, contextUsedTokens: null, contextWindowTokens: null,
                },
            };
        });
        await store.seed({ v: 1, authority, sources: [{
            sourceId, sourceKey: directory, agent,
            source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory, supported: true,
            consented: true, cursor: 'saved', coverage: { complete: true }, pending,
        }] });
        const accepted: number[] = [];
        const refusal = USAGE_EVENT_INGEST_REFUSALS['event-storage-rejected'];
        const collector = createNativeUsageCollector({
            authority, storage, store, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: createUsageObservationPublisher({
                token: 'token', apiServerUrl: 'https://usage.invalid', emitUsageEvent: () => null,
                async postJson({ path, body }) {
                    expect(path).toBe(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH);
                    const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                    let acknowledgedCount = 0;
                    for (const raw of events) {
                        const event = UsageEventIngestRequestSchema.parse(raw);
                        if (event.tokens.total === oversizedTotal) {
                            expect(event.isCumulative).toBe(true);
                            return { ok: true, data: {
                                acknowledgedCount, failure: { status: refusal.status, error: refusal.body.error },
                            } };
                        }
                        accepted.push(event.observedAt);
                        acknowledgedCount++;
                    }
                    return { ok: true, data: { acknowledgedCount } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            await collector.flushPending();
            expect(accepted).toEqual([10, 30, 40]);
            expect((await collector.get(sourceId))[0]).toMatchObject({
                status: 'error', errorCode: 'event-storage-rejected', pendingCount: 1,
            });
            expect((await store.read()).sources[0]).toMatchObject({
                cursor: 'saved', pending: [pending[1]], error: 'event-storage-rejected',
            });
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('repeats what the Home should know after a reconnect without counting as work, and counts reading a changed history', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-reconnect-idle-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const source = { agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory, supported: true,
            cursor: 'saved', coverage: { complete: true }, coverageSequence: 1, pending: [] };
        await store.seed({ v: 1, authority, sources: [
            { ...source, sourceId: 'allowed', sourceKey: 'allowed', consented: true },
            { ...source, sourceId: 'stopped', sourceKey: 'stopped', consented: false },
        ] });
        const budgetRegistry = new ExecutionBudgetRegistry();
        const workAttribution = { ...authority, installationId: 'installation' };
        const guest = { accountId: 'guest-account', displayName: 'Guest' };
        let clock = 1_000;
        const activity = createManagedActivityInventory({ producers: [budgetRegistry.getLiveWorkProducer()], now: () => clock });
        const told: string[] = [];
        let historyChanged = () => {};
        let holdRead: Promise<void> | undefined;
        const collector = createNativeUsageCollector({
            authority, storage, store, budgetRegistry, workAttribution,
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => { await holdRead; return { ok: true, value: { outcome: 'unchanged' } }; },
            subscribeSource: async (_source, changed) => { historyChanged = () => changed(); return { dispose() {} }; },
            // The Home answers, but keeps no fact: the next connection says each one again.
            publishNativeBatch: async (_rows, _signal, _links, _held, fact) => {
                if (fact) told.push(`${fact.sourceRootKey}:${fact.status}`);
                await new Promise(resolve => setImmediate(resolve));
                return { acknowledgedCount: 0 };
            },
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            await collector.flushPending();
            const idle = await activity.readDecision();
            expect(idle).toEqual({ kind: 'idle', since: 1_000 });
            clock = 60_000;
            told.length = 0;
            await collector.retryPendingPublication();
            await vi.waitFor(() => expect(new Set(told)).toEqual(new Set(['allowed:complete', 'stopped:stopped'])));
            expect(await activity.readDecision()).toEqual(idle);

            const readSummary = async () => projectMachineWorkSummary({
                inventory: await activity.read(), target: workAttribution, custodianAccountId: authority.accountId,
                requesterIdentities: new Map([[guest.accountId, guest]]),
            });
            const guestSummary = { kind: 'current', requesters: [{ ...guest, sessions: 0, tasks: 1, terminals: 0 }] };
            const read = Promise.withResolvers<void>();
            holdRead = read.promise;
            budgetRegistry.tryAcquireExecutionRun('guest-run', undefined, { ...workAttribution, accountId: guest.accountId });
            try {
                expect(await readSummary()).toEqual(guestSummary);
                historyChanged();
                expect(await activity.readDecision()).toMatchObject({ kind: 'busy', reasons: expect.arrayContaining(['finite']) });
                expect(await readSummary()).toEqual(guestSummary);
            } finally {
                read.resolve();
                budgetRegistry.releaseExecutionRun('guest-run');
            }
            await collector.flushPending();
            await vi.waitFor(async () => expect(await activity.readDecision()).toEqual({ kind: 'idle', since: 60_000 }));
        } finally {
            activity.dispose();
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each([
        { waits: 'nothing', rows: 0 }, { waits: 'rows without a known Session', rows: 1 },
    ])('rests between two reads of a history that never stops changing, while $waits waits, and reads its last change', async ({ rows }) => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-busy-history-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const linked = deriveNativeUsageAccountingIdentity({ authority, storage, agent, sourceKey: 'busy', nativeSessionId: 'linked' }).nativeSessionKey!;
        const pending: LegacyNativeUsageCaptureSource['pending'] = Array.from({ length: rows }, () => ({
            nativeSessionId: 'waiting', inferenceId: 'waiting', observedAt: 1,
            observation: { provider: 'codex', source: 'native', scope: 'turn_delta', key: 'waiting', modelId: 'model',
                tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null } }));
        await store.seed({ v: 1, authority, sources: [{ sourceId: 'busy', sourceKey: 'busy', consented: true,
            agent,
            source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory, supported: true,
            cursor: 'saved', coverage: { complete: true }, coverageSequence: 1, pending,
            ...(rows ? { threadLinks: { [linked]: null } } : {}) }] });
        let historyChanged = () => {};
        let written = 0;
        let read = 0;
        let reading = 0;
        const slowly = async () => {
            const startedAt = performance.now();
            await new Promise(resolve => setTimeout(resolve, 30));
            reading += performance.now() - startedAt;
        };
        const collector = createNativeUsageCollector({
            authority, storage, budgetRegistry: new ExecutionBudgetRegistry(),
            store: { ...store, readPendingPage: async (...args) => { await slowly(); return await store.readPendingPage(...args); } },
            nativeSessionLinks: { waitForBackfill: async () => false, resolve: async () => ({ claims: new Map(), failed: false }) },
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => {
                read = written;
                await slowly();
                return { ok: true, value: { outcome: 'unchanged' } };
            },
            subscribeSource: async (_source, changed) => { historyChanged = () => changed(); return { dispose() {} }; },
            publishNativeBatch: async () => ({ acknowledgedCount: 0 }),
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            const startedAt = performance.now();
            while (performance.now() - startedAt < 1_000) {
                written++;
                historyChanged();
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            expect(reading / (performance.now() - startedAt)).toBeLessThan(0.25);
            await collector.flushPending();
            expect(read).toBe(written);
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('keeps already indexed Session answers when the next Home lookup fails', async () => {
        const limit = SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2;
        const tags = Array.from({ length: limit + 1 }, (_, index) => `fixture-tag-${index}`);
        let calls = 0;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
            calls++;
            if (calls > 1) throw new AxiosError('Lost lookup', 'ECONNRESET');
            expect(body).toEqual({ tags: tags.slice(0, limit), matchExternalIdentity: true });
            return { status: 200, data: { sessions: [], externalIdentities: [] } };
        });
        try {
            const result = await lookupClaimedExternalSessionIdentities({ token: 'fixture', tags, signal: new AbortController().signal });
            expect(result).toMatchObject({ failed: true, claims: new Map(tags.slice(0, limit).map(tag => [tag, null])) });
            expect(result.claims.has(tags[limit]!)).toBe(false);
        } finally { post.mockRestore(); }
    });

    it.each(['caller cancellation', 'collector disposal'] as const)('ends a cold source read on %s while custody is loading', async reason => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-cancelled-start-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const custody = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const collector = createNativeUsageCollector({ authority, storage, budgetRegistry: new ExecutionBudgetRegistry(),
            store: { ...custody, async load() { await held; return custody.load(); } },
            discoverSources: async () => [],
            resolveRoot: async () => { throw new Error('No source'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: async (batch) => {
                expect(batch).toHaveLength(0);
                return { acknowledgedCount: 0 };
            },
            deleteHistory: async () => { throw new Error('No source'); },
        });
        const caller = new AbortController();
        let observed: unknown;
        const read = collector.get(undefined, caller.signal).catch(error => { observed = error; });
        const sibling = collector.get();
        void sibling.catch(() => {});
        let dispose: Promise<void> | undefined;
        try {
            if (reason === 'caller cancellation') caller.abort();
            else dispose = collector.dispose();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(observed).toMatchObject({ message: 'usage_source_cancelled' });
            if (reason === 'caller cancellation') {
                release();
                await expect(sibling).resolves.toEqual([]);
            } else {
                await expect(sibling).rejects.toMatchObject({ message: 'usage_source_cancelled' });
            }
        } finally {
            release();
            await read;
            await sibling.catch(() => {});
            await (dispose ?? collector.dispose());
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each(['stop', 'scoped delete'] as const)('settles %s after the shared native observer cannot close', async effect => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-observer-close-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const source = { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' };
        const agent = { pluginId: 'happier.agent.opencode', localId: 'opencode' };
        const agentLifetime = new AbortController();
        const resource = { pluginId: agent.pluginId, agentLocalId: agent.localId, occurrenceId: 'test-occurrence',
            resourceKey: 'native-endpoint', retirementSignal: agentLifetime.signal };
        let failedCleanup = false;
        let observerSignal: AbortSignal | undefined;
        const reconciler = createExternalSessionObservationReconciler({ acquireObserver: async ({ signal }) => {
            observerSignal = signal;
            return { dispose() {
                if (failedCleanup) return;
                failedCleanup = true;
                throw new Error('Native observer failed to close');
            } };
        } });
        const dateRange = { startMs: 10, endMs: 20 };
        const deleted: unknown[] = [];
        const collector = createNativeUsageCollector({ authority, storage, store, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ agent, source, sourceKey: 'native-endpoint', root: null, supported: true }],
            resolveRoot: async () => { throw new Error('Root override is unavailable for this source'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async (capture, onChange, signal) => reconciler.registerAccountingSource({
                resource: { ...resource, retirementSignal: AbortSignal.any([signal, agentLifetime.signal]) },
                source: capture.source, changeObservation: 'observe_resource', onChange: () => onChange(),
            }),
            publishNativeBatch: async (batch) => {
                expect(batch).toHaveLength(0);
                return { acknowledgedCount: 0 };
            },
            deleteHistory: async (selected, range) => {
                deleted.push({ sourceId: selected.sourceId, range, consented: selected.consented });
                return { success: true, deletedEventCount: 2 };
            },
        });
        try {
            // A linked fallback uses the same generation resource without keeping
            // its physical observer running once the accounting demand is gone.
            await reconciler.reconcileLink({ resource,
                link: { sessionId: 'linked', linkGeneration: 'link-1', linkKey: 'native', changeObservation: 'observe_resource',
                    linkedSource: { source, remoteSessionId: 'native', linkData: {} } },
                demand: { passiveEvent: false, persistedPolicy: false, fallbackDemand: true }, onFacts: () => {},
            });
            const [selected] = await collector.discover();
            await collector.setConsent(selected.sourceId, true);
            await collector.flushPending();
            expect(observerSignal?.aborted).toBe(false);
            if (effect === 'stop') {
                await expect(collector.stop(selected.sourceId)).resolves.toMatchObject({ consent: 'disabled' });
                expect(deleted).toEqual([]);
            } else {
                await expect(collector.deleteHistory(selected.sourceId, dateRange)).resolves.toEqual({ success: true, deletedEventCount: 2 });
                expect(deleted).toEqual([{ sourceId: selected.sourceId, range: dateRange, consented: false }]);
            }
            expect((await store.read()).sources[0]?.consented).toBe(false);
            expect(failedCleanup).toBe(true);
            expect(observerSignal?.aborted).toBe(true);
            expect(agentLifetime.signal.aborted).toBe(false);
        } finally {
            await collector.dispose();
            await reconciler.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each(['replacement', 'discover', 'scoped delete', 'stop', 'consent'] as const)('keeps the old capture running when saving %s fails', async effect => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-root-replacement-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const durable = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const replacementRoot = join(directory, 'replacement');
        let rejectNextSave = false;
        let discoveredRoot = directory;
        let historyDeletes = 0;
        let reads = 0;
        let notify: (() => void) | undefined;
        const readRoots: (string | null)[] = [];
        const watchedRoots = new Set<string | null>();
        const descriptor = (root: string) => ({ agent: { pluginId: 'fixture.agent', localId: 'agent' },
            source: { kind: 'fixture' }, sourceKey: root, root, supported: true });
        const collector = createNativeUsageCollector({ authority, storage,
            store: { ...durable, async save(state, changes) {
                if (rejectNextSave) {
                    rejectNextSave = false;
                    throw new Error('Write failed');
                }
                await durable.save(state, changes);
            } },
            budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ ...descriptor(discoveredRoot), sourceKey: directory }],
            resolveRoot: async () => descriptor(replacementRoot),
            readAccounting: async (source) => { reads++; readRoots.push(source.root); return { ok: true, value: { outcome: 'unchanged' } }; },
            subscribeSource: async (source, onChange) => {
                notify = () => onChange();
                watchedRoots.add(source.root);
                return { dispose() { notify = undefined; watchedRoots.delete(source.root); } };
            },
            publishNativeBatch: async (batch) => {
                expect(batch).toHaveLength(0);
                return { acknowledgedCount: 0 };
            },
            deleteHistory: async () => { historyDeletes++; return { success: true, deletedEventCount: 0 }; },
        });
        try {
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            const readsBefore = reads;
            const change = () => {
                if (effect === 'discover') {
                    discoveredRoot = replacementRoot;
                    return collector.discover();
                }
                if (effect === 'scoped delete') return collector.deleteHistory(source.sourceId, { startMs: 10, endMs: 20 });
                if (effect === 'stop') return collector.stop(source.sourceId);
                if (effect === 'consent') return collector.setConsent(source.sourceId, false);
                return collector.setRoot(source.sourceId, replacementRoot);
            };
            rejectNextSave = true;
            await expect(change()).rejects.toMatchObject({
                message: 'native_usage_state_save_failed', cause: expect.objectContaining({ message: 'Write failed' }),
            });
            expect((await durable.read()).sources).toMatchObject([
                { sourceId: source.sourceId, root: directory, consented: true },
            ]);
            expect((await collector.get(source.sourceId))[0]?.consent).toBe('enabled');
            expect(historyDeletes).toBe(0);
            notify?.();
            await collector.flushPending();
            expect(reads).toBe(readsBefore + 1);

            if (effect === 'discover') {
                await expect(collector.discover()).resolves.toMatchObject([
                    { sourceId: source.sourceId, consent: 'enabled', root: { path: replacementRoot } },
                ]);
                return;
            }
            if (effect === 'scoped delete') {
                await expect(collector.deleteHistory(source.sourceId, { startMs: 10, endMs: 20 })).resolves.toMatchObject({ success: true });
                expect((await durable.read()).sources).toMatchObject([{ sourceId: source.sourceId, consented: false }]);
                expect(historyDeletes).toBe(1);
                expect(notify).toBeUndefined();
                return;
            }

            if (effect === 'stop' || effect === 'consent') {
                await expect(change()).resolves.toMatchObject({ consent: 'disabled' });
                expect((await durable.read()).sources).toMatchObject([{ sourceId: source.sourceId, consented: false }]);
                expect(notify).toBeUndefined();
                return;
            }

            const replacement = await collector.setRoot(source.sourceId, replacementRoot);
            // The person allowed this source: its new folder is read without asking again, the old one no longer.
            expect(replacement).toMatchObject({ consent: 'enabled', root: { path: replacementRoot } });
            expect((await durable.read()).sources).toMatchObject([
                { sourceId: source.sourceId, consented: false },
                { sourceId: replacement.sourceId, consented: true },
            ]);
            await collector.flushPending();
            expect(readRoots.at(-1)).toBe(replacementRoot);
            expect([...watchedRoots]).toEqual([replacementRoot]);
            // Naming the same folder again keeps it collecting.
            await expect(collector.setRoot(replacement.sourceId, replacementRoot)).resolves.toMatchObject({ consent: 'enabled' });
            expect([...watchedRoots]).toEqual([replacementRoot]);
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });

    it.each(['replay', 'unavailable', 'published', 'different refusal', 'reverse refusal', 'typed linked refusal', 'all generic', 'lookup failed', 'partial lookup'] as const)('settles ready Codex threads and other Agents across backfill: %s', async sibling => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-link-admission-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const codex = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const pi = { pluginId: 'happier.agent.pi', localId: 'pi' };
        const invalidSession = sibling === 'replay' || sibling === 'lookup failed' || sibling === 'partial lookup'
            || sibling === 'typed linked refusal' || sibling === 'all generic' ? null : sibling === 'reverse refusal' ? 'unresolved' : 'linked';
        const unsupportedTotal = sibling === 'reverse refusal' || sibling === 'typed linked refusal' || sibling === 'all generic' ? 11 : sibling === 'different refusal' ? 5 : null;
        const pending = (nativeSessionId: string, total: number): LegacyNativeUsageCaptureSource['pending'][number] => ({
            nativeSessionId, inferenceId: 'paid', observedAt: 10, observation: {
                provider: nativeSessionId === 'other-agent' ? pi.localId
                    : nativeSessionId === invalidSession ? 'wrong-agent' : codex.localId,
                source: 'native', scope: 'turn_delta', key: 'paid', modelId: 'model',
                tokens: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total },
                cost: null, contextUsedTokens: null, contextWindowTokens: null,
            },
        });
        const keyFor = (nativeSessionId: string) => deriveNativeUsageAccountingIdentity({
            authority, storage, agent: codex, sourceKey: 'codex-root', nativeSessionId,
        }).nativeSessionKey!;
        const piThreadKey = deriveNativeUsageAccountingIdentity({
            authority, storage, agent: pi, sourceKey: 'pi-root', nativeSessionId: 'other-agent',
        }).nativeSessionKey!;
        const linked = { sessionId: 'happier-session', externalIdentityTag: `direct:v1:${'a'.repeat(64)}` };
        await store.seed({ v: 1, authority, sources: [
            { sourceId: 'codex', sourceKey: 'codex-root', agent: codex,
                source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory,
                supported: true, consented: true, pending: [pending('unresolved', 5), pending('linked', 11), pending('absent', 13),
                    ...(sibling === 'partial lookup' ? [pending('unavailable', 17)] : [])],
                threadLinks: { [keyFor('linked')]: linked, [keyFor('absent')]: null,
                    ...(sibling === 'replay' ? { [keyFor('legacy')]: linked } : {}) } },
            { sourceId: 'pi', sourceKey: 'pi-root', agent: pi, source: { kind: 'piAgentDir', agentDir: directory },
                root: directory, supported: true, consented: true, pending: [pending('other-agent', 7)],
                threadLinks: { [piThreadKey]: null } },
        ] });
        let settle!: (ready: boolean) => void;
        let readiness = new Promise<boolean>(resolve => { settle = resolve; });
        const published: number[] = [];
        let lookups = 0;
        let settledSources = 0;
        const sourcesSettled = Promise.withResolvers<void>();
        let custodyWrites = 0;
        const collector = createNativeUsageCollector({ authority, storage, store: {
            ...store,
            async save(next, changes) {
                await store.save(next, changes);
                custodyWrites++;
            },
        }, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async () => ({ dispose() {} }),
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
            nativeSessionLinks: { waitForBackfill: () => readiness, async resolve(_source, threads) {
                lookups++;
                if (sibling === 'lookup failed') throw new Error('Fixture identity lookup failed');
                if (sibling === 'partial lookup') {
                    return { claims: new Map([[keyFor('unresolved'), null]]), failed: true };
                }
                return { claims: new Map([...threads.keys()].map(key => [key, null])), failed: false };
            } },
            onSourceChanged: () => {
                settledSources++;
                if (settledSources === 2) sourcesSettled.resolve();
            },
            publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://usage.invalid',
                emitUsageEvent: () => null,
                async postJson({ body, path }) {
                    if (path === '/v2/usage-events/batch') {
                        // This Home predates native batching. Its singleton
                        // refusal and acknowledged-prefix behavior stays intact.
                        throw Object.assign(new Error('Route not found'), { response: { status: 404 } });
                    }
                    // The mismatched request intentionally fails the ingest schema.
                    const { agentId, tokens } = body as Pick<UsageEventIngestRequest, 'agentId' | 'tokens'>;
                    const total = tokens.total ?? 0;
                    published.push(total);
                    const invalid = agentId === 'wrong-agent';
                    const untyped = (sibling === 'typed linked refusal' || sibling === 'all generic') && total === 11
                        || sibling === 'all generic' && total === 5;
                    const unavailable = sibling === 'typed linked refusal' && total === 5;
                    if (invalid || total === unsupportedTotal || untyped || unavailable) {
                        throw new AxiosError('Refused', undefined, undefined, undefined, {
                            status: invalid ? 400 : 404, statusText: 'Refused',
                            data: untyped ? {} : { error: invalid ? 'Invalid parameters' : 'Machine not found' },
                            headers: {}, config: { headers: new AxiosHeaders() },
                        });
                    }
                    return { ok: true };
                },
            }).publishNativeBatch,
        });
        try {
            await collector.initialize();
            const stoppedAtReady = ['reverse refusal', 'typed linked refusal', 'all generic'].includes(sibling);
            await expect.poll(() => [...published].sort((a, b) => a - b))
                .toEqual(stoppedAtReady ? [7, 11] : [7, 11, 13]);
            settle(sibling !== 'replay' && sibling !== 'unavailable');
            await sourcesSettled.promise;
            expect(settledSources).toBe(2);
            expect((await collector.get('pi'))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });

            if (stoppedAtReady) {
                expect(lookups).toBe(0);
                expect(published).not.toContain(5);
                expect((await collector.get('codex'))[0]).toMatchObject({
                    errorCode: sibling === 'reverse refusal' ? 'machine-not-found' : 'native_ingest_unsupported',
                    pendingCount: 3,
                });
                return;
            }
            if (sibling !== 'replay') {
                const expected = {
                    unavailable: ['invalid-params', 2, false],
                    published: ['invalid-params', 1, true],
                    'different refusal': ['machine-not-found', 2, true],
                    'lookup failed': ['native_session_link_lookup_failed', 1, false],
                    'partial lookup': ['native_session_link_lookup_failed', 1, true],
                } as const;
                const [errorCode, pendingCount, attemptedUnresolved] = expected[sibling as keyof typeof expected];
                expect(published.includes(5)).toBe(attemptedUnresolved);
                expect((await collector.get('codex'))[0]).toMatchObject({ status: 'error', errorCode, pendingCount });
                return;
            }
            expect((await collector.get('codex'))[0]).toMatchObject({ errorCode: 'native_session_link_backfill_unavailable', pendingCount: 1 });
            expect(lookups).toBe(0);
            const writesBeforeRetry = custodyWrites;
            await collector.retryPendingPublication();
            expect.soft(custodyWrites - writesBeforeRetry, 'an unchanged retry does not rewrite custody').toBe(0);
            readiness = Promise.resolve(true);
            await collector.flushPending();
            expect(published).toHaveLength(4);
            expect(published.at(-1)).toBe(5);
            expect(lookups).toBe(1);
            expect((await collector.get('codex'))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
            expect(await store.hasLinks('codex')).toBe(false);
        } finally {
            settle(false);
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each(['codex', 'claude'] as const)('seals a first %s claim and its accepted Project together before publishing', async provider => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-linked-project-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const custody = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const agent = { pluginId: `happier.agent.${provider}`, localId: provider };
        const witness = { rootPath: directory };
        const nativeSessionId = 'thread';
        const linked = { sessionId: 'happier-session', externalIdentityTag: `direct:v1:${'a'.repeat(64)}` };
        const threadKey = deriveNativeUsageAccountingIdentity({ authority, storage, agent, sourceKey: 'codex-root', nativeSessionId }).nativeSessionKey!;
        await custody.seed({ v: 1, authority, sources: [{ sourceId: 'codex', sourceKey: 'codex-root', agent,
            source: provider === 'codex' ? { kind: 'codexHome', home: 'user', homePath: directory }
                : { kind: 'claudeConfig', configDir: directory }, root: directory,
            supported: true, consented: true, pending: [{ nativeSessionId, inferenceId: 'paid', observedAt: 10, project: witness,
                observation: { provider, source: 'native', scope: 'turn_delta', key: 'paid', modelId: 'model',
                    tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                    cost: null, contextUsedTokens: null, contextWindowTokens: null } }] }] });
        let seals = 0;
        let sealsBeforePublish: number | undefined;
        const collector = createNativeUsageCollector({ authority, storage, budgetRegistry: new ExecutionBudgetRegistry(),
            store: { ...custody, async save(state, changes) { seals++; await custody.save(state, changes); } },
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async () => ({ dispose() {} }),
            beginProjectResolution: () => ({ page: () => async () => ({ projectKey: 'project' }) }),
            nativeSessionLinks: { waitForBackfill: async () => true,
                resolve: async (_source, threads) => ({ claims: new Map([...threads.keys()].map(key => [key, linked])), failed: false }),
            },
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
            publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://usage.invalid', emitUsageEvent: () => null,
                async postJson({ body }) {
                    const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                    if (!events.length) return { ok: true, data: { acknowledgedCount: 0 } };
                    const accepted = (await custody.read()).sources[0];
                    expect(accepted).toMatchObject({ threadLinks: { [threadKey]: linked }, pending: [{ projectKey: 'project' }] });
                    expect(accepted.pending[0]).not.toHaveProperty('project');
                    expect(events).toMatchObject([{ projectKey: 'project', nativeSessionLink: linked, tokens: { total: 5 } }]);
                    sealsBeforePublish = seals;
                    return { ok: true, data: { acknowledgedCount: 1 } };
                },
            }).publishNativeBatch,
        });
        try {
            await collector.initialize();
            await collector.flushPending();
            expect((await custody.read()).sources[0].pending).toEqual([]);
            expect(sealsBeforePublish).toBe(1);
            expect(seals).toBe(2);
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });

    it.each([
        [400, 'Invalid parameters', 'invalid-params'],
        [403, 'credential_scope_denied', 'credential_scope_denied'],
        [404, 'Machine not found', 'machine-not-found'],
    ] as const)('keeps a typed native publish refusal and its pending observation in source status: %s %s', async (status, refused, code) => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-publish-refusal-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const descriptor = { agent: { pluginId: 'qa.usage-inventory-proof', localId: 'fixture' },
            source: { kind: 'usage-author-fixture' }, sourceKey: directory, root: directory, supported: true };
        const collector = createNativeUsageCollector({ authority, storage, store, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [descriptor], resolveRoot: async () => descriptor,
            readAccounting: async () => ({ ok: true, value: { outcome: 'advanced', nextCursor: 'one',
                coverage: { complete: true }, observations: [{ nativeSessionId: 'native', inferenceId: 'one', observedAt: 10,
                    observation: { provider: 'usage-author-fixture', source: 'usage-author-fixture', scope: 'turn_delta',
                        key: 'one', modelId: 'model', tokens: { input: 7, output: 5, total: 12,
                            cacheRead: null, cacheWrite: null, reasoning: null },
                        cost: null, contextUsedTokens: null, contextWindowTokens: null } }] } }),
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://usage.invalid',
                emitUsageEvent: () => null,
                async postJson({ body }) {
                    const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                    if (!events.length) return { ok: true, data: { acknowledgedCount: 0 } };
                    expect(events).toMatchObject([{ agentId: 'usage-author-fixture', subject: { agent: descriptor.agent } }]);
                    if (status === 403) throw new AxiosError('Refused', undefined, undefined, undefined, {
                        status, statusText: 'Refused', data: { error: refused }, headers: {}, config: { headers: new AxiosHeaders() },
                    });
                    return { ok: true, data: { acknowledgedCount: 0, failure: { status, error: refused } } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            expect((await collector.get(source.sourceId))[0]).toMatchObject({
                status: 'error', errorCode: code, coverage: 'complete', pendingCount: 1,
            });
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });

    it('keeps an unresolved Project in custody while publishing the independent row', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-usage-project-outcome-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const pending = [10, 20].map(observedAt => ({ nativeSessionId: 'native', observedAt, inferenceId: `row-${observedAt}`,
            ...(observedAt === 10 ? { project: { rootPath: directory } } : {}),
            observation: { provider: 'codex', source: 'native', scope: 'turn_delta' as const,
                key: `row-${observedAt}`, modelId: 'model', tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null } }));
        await store.seed({ v: 1, authority, sources: [{ sourceId: 'codex', sourceKey: directory, agent,
            source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory, supported: true,
            consented: true, cursor: 'saved', pending }] });
        const readAccounting = vi.fn(async () => ({ ok: true, value: { outcome: 'unchanged' } } as const));
        const publishNativeBatch = vi.fn(async (rows: readonly { observedAt?: number }[]) => ({ acknowledgedCount: rows.length }));
        const collector = createNativeUsageCollector({ authority, storage, store, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            beginProjectResolution: () => ({ page: () => async () => { throw new AxiosError('Lost Project acknowledgement', 'ECONNRESET'); } }),
            readAccounting, publishNativeBatch, subscribeSource: async () => ({ dispose() {} }),
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            await collector.flushPending();
            expect(publishNativeBatch.mock.calls.flatMap(([rows]) => rows.map(row => row.observedAt))).toEqual([20]);
            expect((await store.read()).sources[0]).toMatchObject({ cursor: 'saved', pending: [pending[0]], error: 'native_project_identity_unavailable' });
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });

    it.each([
        { state: 'saved sequence', coverageSequence: 1, expectedSaves: 0 },
        { state: 'upgrade without a sequence', coverageSequence: undefined, expectedSaves: 1 },
    ])('yields and ends one pass per wake when every row in the durable backlog is held ($state)', async ({ coverageSequence, expectedSaves }) => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-usage-held-backlog-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const sourceId = deriveNativeUsageAccountingIdentity({ authority, storage, agent, sourceKey: directory }).sourceRootKey;
        const rowCount = NATIVE_USAGE_UPLOAD_WINDOW_ROWS * 2 + 1;
        const error = 'native_project_identity_unavailable';
        const project = { rootPath: directory };
        const coverage = { complete: true };
        const observations: LegacyNativeUsageCaptureSource['pending'] = Array.from({ length: rowCount }, (_, index) => ({
            nativeSessionId: 'thread', inferenceId: `held-${index}`, observedAt: index, project,
            observation: { provider: 'codex', source: 'native', scope: 'turn_delta', key: `held-${index}`, modelId: 'model',
                tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null },
        }));
        await store.seed({ v: 1, authority, sources: [{ sourceId, sourceKey: directory, agent,
            source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory, supported: true,
            consented: true, cursor: 'saved', coverage,
            ...(coverageSequence === undefined ? {} : { coverageSequence }), error, pending: observations }] });
        const save = vi.fn(store.save);
        const turns: Promise<void>[] = [];
        let yielded = 0;
        let linkLookups = 0;
        let wake!: () => void;
        const postJson = vi.fn(async ({ body }: { body: unknown }) => {
            const batch = UsageNativeEventIngestBatchRequestSchema.parse(body);
            expect(batch.events).toEqual([]);
            expect(batch.sourceCoverage).toMatchObject({ status: 'partial' });
            return { ok: true as const, data: { acknowledgedCount: 0 } };
        });
        const collector = createNativeUsageCollector({ authority, storage, store: { ...store, save }, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async (_source, onChange) => {
                wake = onChange;
                return { dispose() {} };
            },
            beginProjectResolution: () => {
                turns.push(new Promise<void>(resolve => setImmediate(() => { yielded++; resolve(); })));
                return { page: () => async () => { throw new AxiosError('Project lookup unavailable', 'ECONNRESET'); } };
            },
            nativeSessionLinks: {
                waitForBackfill: async () => true,
                resolve: async (_source, threads) => {
                    linkLookups++;
                    return { claims: new Map([...threads.keys()].map(key => [key, null])), failed: false };
                },
            },
            publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://usage.invalid',
                emitUsageEvent: () => null, postJson }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            await collector.flushPending();
            expect({ passes: turns.length, linkLookups, yielded }).toEqual({ passes: 1, linkLookups: 3, yielded: 1 });
            expect(save).toHaveBeenCalledTimes(expectedSaves);
            expect(postJson).toHaveBeenCalledTimes(1);
            wake();
            await collector.flushPending();
            expect({ passes: turns.length, linkLookups, yielded }).toEqual({ passes: 2, linkLookups: 6, yielded: 2 });
            expect(save).toHaveBeenCalledTimes(expectedSaves);
            expect(postJson).toHaveBeenCalledTimes(1);
            expect((await collector.get(sourceId))[0]).toMatchObject({ errorCode: error, pendingCount: rowCount });
            const [persisted] = (await store.read()).sources;
            expect(persisted).toMatchObject({ cursor: 'saved' });
            expect(persisted?.coverageSequence).toBeGreaterThanOrEqual(1);
            if (coverageSequence !== undefined) expect(persisted?.coverageSequence).toBe(coverageSequence);
            const sent = UsageNativeEventIngestBatchRequestSchema.parse(postJson.mock.calls[0]?.[0].body);
            expect(sent.sourceCoverage?.sequence).toBe(persisted?.coverageSequence);
            expect(persisted?.pending).toHaveLength(rowCount);
            expect(persisted?.pending.at(-1)).toEqual(observations.at(-1));
        } finally {
            await Promise.all(turns);
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    }, 30_000);

    it.each([1, 100_000])('settles a read with %i retained rows waiting for a missing Session claim', async rowCount => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-usage-unresolved-session-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const sourceId = deriveNativeUsageAccountingIdentity({ authority, storage, agent, sourceKey: directory }).sourceRootKey;
        const row = (index: number): LegacyNativeUsageCaptureSource['pending'][number] => ({
            nativeSessionId: 'unresolved', inferenceId: `row-${index}`, observedAt: index,
            observation: { provider: 'codex', source: 'native', scope: 'turn_delta', key: `row-${index}`, modelId: 'model',
                tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null },
        });
        const appended = Array.from({ length: 3 }, (_, page) => row(rowCount + page));
        await store.seed({ v: 1, authority,
            sources: [{ sourceId, sourceKey: directory, agent, source: { kind: 'codexHome', home: 'user', homePath: directory },
                root: directory, supported: true, consented: true, cursor: '0',
                coverage: { complete: false, reason: 'reading' }, coverageSequence: 1, error: 'native_session_link_unresolved',
                pending: Array.from({ length: rowCount }, (_, index) => row(index)) }] });
        let resolveLink = false;
        let eventLoopTurn = false;
        let turn: Promise<void> | undefined;
        const resolve = vi.fn<NonNullable<Parameters<typeof createNativeUsageCollector>[0]['nativeSessionLinks']>['resolve']>(async (_source, threads) => {
            turn ??= new Promise<void>(done => setImmediate(() => { eventLoopTurn = true; done(); }));
            return { claims: new Map(resolveLink ? [...threads.keys()].map(key => [key, null]) : []), failed: false };
        });
        const publishNativeBatch = vi.fn<Parameters<typeof createNativeUsageCollector>[0]['publishNativeBatch']>(async rows =>
            ({ acknowledgedCount: rows.length, coverageConfirmed: true }));
        let reads = 0;
        const collector = createNativeUsageCollector({
            authority, storage, store,
            budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async (source) => {
                const page = Number(source.cursor);
                reads++;
                const observation = appended[page];
                if (!observation) return { ok: true, value: { outcome: 'unchanged' } };
                return { ok: true, value: { outcome: 'advanced', nextCursor: String(page + 1), observations: [observation],
                    coverage: page === 2 ? { complete: true } : { complete: false, reason: 'reading' } } };
            },
            subscribeSource: async () => ({ dispose() {} }),
            nativeSessionLinks: { waitForBackfill: async () => true, resolve },
            publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            await collector.flushPending();
            expect(eventLoopTurn).toBe(true);
            expect(reads).toBe(3);
            expect((await store.load()).sources[0]).toMatchObject({
                cursor: '3', pendingCount: rowCount + appended.length, error: 'native_session_link_unresolved',
            });
            const appendedKeys = appended.map(({ nativeSessionId, inferenceId }) =>
                deriveNativeUsageAccountingIdentity({ authority, storage, agent, sourceKey: directory, nativeSessionId, inferenceId }).externalKey!);
            const persisted = await store.findPending(sourceId, new Set(appendedKeys));
            expect(appendedKeys.map(key => persisted.get(key)?.row)).toEqual(appended);
            expect(resolve).toHaveBeenCalledTimes(1);
            expect(resolve.mock.calls[0]?.[1].size).toBe(1);
            expect(publishNativeBatch.mock.calls.map(([rows, , , , fact]) => [rows.length, fact?.status])).toEqual([[0, 'partial']]);
            if (rowCount === 1) {
                resolveLink = true;
                await collector.retryPendingPublication();
                expect(resolve).toHaveBeenCalledTimes(2);
                const published = publishNativeBatch.mock.calls.slice(1).flatMap(([rows]) => rows.map(row => row.observedAt));
                expect(published).toEqual([0, ...appended.map(row => row.observedAt)]);
                expect((await store.load()).sources[0]).toMatchObject({ cursor: '3', pendingCount: 0 });
            }
        } finally {
            await turn;
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    }, 120_000);

    it('excludes confirmed rows from the Sources count while their local checkpoint cannot be saved', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-usage-unwritten-checkpoint-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const custody = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const pending = [10, 20, 30, 40, 50].map(observedAt => ({ nativeSessionId: 'thread', observedAt, inferenceId: `row-${observedAt}`,
            observation: { provider: 'codex', source: 'native', scope: 'turn_delta' as const,
                key: `row-${observedAt}`, modelId: 'model', tokens: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null } }));
        await custody.seed({ v: 1, authority, sources: [{ sourceId: 'codex', sourceKey: directory, agent,
            source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory, supported: true,
            consented: true, cursor: 'saved', coverage: { complete: true }, pending }] });
        let canCheckpoint = false;
        let failedWrites = 0;
        const attempts: number[][] = [];
        const facts: UsageNativeSourceCoverage['status'][] = [];
        const onSourceChanged = vi.fn();
        const collector = createNativeUsageCollector({ authority, storage, budgetRegistry: new ExecutionBudgetRegistry(), onSourceChanged,
            store: { ...custody, async save(state, changes) {
                if (!canCheckpoint) {
                    failedWrites++;
                    throw Object.assign(new Error('Disk is full'), { code: 'ENOSPC' });
                }
                await custody.save(state, changes);
            } },
            discoverSources: async () => [], resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://usage.invalid', emitUsageEvent: () => null,
                async postJson({ path, body }) {
                    if (path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                        const { events, sourceCoverage } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                        if (sourceCoverage) facts.push(sourceCoverage.status);
                        if (!events.length) return { ok: true, data: { acknowledgedCount: 0 } };
                        if (!canCheckpoint && attempts.length) throw new Error('Connection lost after the prefix');
                        attempts.push(events.map(row => UsageEventIngestRequestSchema.parse(row).observedAt));
                        return canCheckpoint
                            ? { ok: true, data: { acknowledgedCount: events.length } }
                            : { ok: true, data: { acknowledgedCount: 2, failure: { status: 400, error: 'Invalid parameters' } } };
                    }
                    attempts.push([UsageEventIngestRequestSchema.parse(body).observedAt]);
                    return { ok: true };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            await collector.flushPending();
            expect((await collector.get('codex'))[0]).toMatchObject({ errorCode: 'native_ingest_checkpoint_failed', pendingCount: 3 });
            expect(failedWrites).toBe(1);
            expect(onSourceChanged).toHaveBeenCalled();
            expect((await custody.read()).sources[0]).toMatchObject({ cursor: 'saved', pending });
            expect(facts).toEqual([]);
            canCheckpoint = true;
            await collector.retryPendingPublication();
            expect((await collector.get('codex'))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
            expect((await custody.read()).sources[0]).toMatchObject({ cursor: 'saved', pending: [] });
            expect(attempts).toEqual([[10, 20, 30, 40, 50], [30, 40, 50]]);
            expect(facts).toEqual(['partial', 'complete']);
        } finally {
            canCheckpoint = true;
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each(['advancing read', 'quiet recovery', 'Codex recovery', 'independent subjects', 'many refusals', 'source_replaced', 'gap_or_cursor_expired'] as const)(
        'drains eligible rows while keeping a refused row through %s', async scenario => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-head-retry-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const codex = scenario === 'Codex recovery';
        const descriptor: NativeUsageSourceDescriptor = { agent: codex ? { pluginId: 'happier.agent.codex', localId: 'codex' }
            : { pluginId: 'qa.usage-inventory-proof', localId: 'fixture' },
            source: codex ? { kind: 'codexHome', home: 'user', homePath: directory }
                : { kind: 'usage-author-fixture' }, sourceKey: directory, root: directory, supported: true };
        const identity = (nativeSessionId?: string) => deriveNativeUsageAccountingIdentity({
            authority, storage, agent: descriptor.agent, sourceKey: descriptor.sourceKey, ...(nativeSessionId ? { nativeSessionId } : {}),
        });
        const sourceId = identity().sourceRootKey;
        const row = (observedAt: number, nativeSessionId = 'ready'): LegacyNativeUsageCaptureSource['pending'][number] => ({
            nativeSessionId, inferenceId: String(observedAt), observedAt,
            observation: { provider: codex ? 'codex' : 'fixture', source: 'native', scope: 'turn_delta',
                key: String(observedAt), modelId: 'model', tokens: { input: 7, output: 5, total: 12,
                    cacheRead: null, cacheWrite: null, reasoning: null },
                cost: null, contextUsedTokens: null, contextWindowTokens: null },
        });
        const refusals = scenario === 'many refusals' ? Array.from({ length: NATIVE_USAGE_UPLOAD_WINDOW_ROWS - 1 }, (_, index) => row(100 + index)) : [];
        await store.seed({ v: 1, authority, sources: [{
            ...descriptor, sourceId, consented: true, error: 'event-storage-rejected',
            cursor: 'saved-frontier',
            pending: [row(10), row(20), row(30, scenario === 'independent subjects' ? 'independent' : 'ready'), ...refusals],
            ...(codex ? { threadLinks: { [identity('ready').nativeSessionKey!]: null } } : {}),
        }] });
        const budgetRegistry = new ExecutionBudgetRegistry();
        const work = budgetRegistry.getLiveWorkProducer();
        let wake!: () => void;
        let observations: LegacyNativeUsageCaptureSource['pending'] = [];
        const settle = async () => {
            const inventory = await work.read();
            await Promise.all(inventory.items.map(item => item.ownerRef));
        };
        let refusing = true;
        let requests = 0;
        const offeredWindows = new Set<readonly unknown[]>();
        const recordPublicationWindows = (publish: ReturnType<typeof createUsageObservationPublisher>['publishNativeBatch']) =>
            (...args: Parameters<typeof publish>) => {
                offeredWindows.add(args[0]);
                return publish(...args);
            };
        const replacement = scenario === 'source_replaced' || scenario === 'gap_or_cursor_expired' ? scenario : undefined;
        let changedFile = false;
        const replayed: number[] = [];
        const coverageStatuses: string[] = [];
        const accepted = new Map<number, string | null | undefined>();
        const collector = createNativeUsageCollector({ authority, storage, store, budgetRegistry,
            discoverSources: async () => [descriptor], resolveRoot: async () => descriptor,
            readAccounting: async source => ({ ok: true, value: replacement && changedFile && source.cursor === 'saved-frontier'
                ? { outcome: replacement }
                : observations.length ? { outcome: 'advanced', nextCursor: 'next', observations, coverage: { complete: true } }
                    : { outcome: 'unchanged' } }),
            subscribeSource: async (_source, onChange) => {
                wake = onChange;
                return { dispose() {} };
            },
            ...(codex ? { nativeSessionLinks: {
                waitForBackfill: async () => true,
                resolve: async (_source, threads) => ({ claims: new Map([...threads.keys()].map(key => [key, null])), failed: false }),
            } } : {}),
            publishNativeBatch: recordPublicationWindows(createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://usage.invalid',
                emitUsageEvent: () => null,
                async postJson({ body, path }) {
                    const batch = path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH
                        ? UsageNativeEventIngestBatchRequestSchema.parse(body) : undefined;
                    const events = batch?.events ?? [body];
                    if (batch?.sourceCoverage) coverageStatuses.push(batch.sourceCoverage.status);
                    if (events.length) requests++;
                    let acknowledgedCount = 0;
                    for (const raw of events) {
                        const event = UsageEventIngestRequestSchema.parse(raw);
                        if (refusing && (event.observedAt === 10 || event.observedAt >= 100)) {
                            if (path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) return { ok: true, data: {
                                acknowledgedCount, failure: { status: 400, error: 'Usage event could not be stored' },
                            } };
                            throw new AxiosError('Refused', undefined, undefined, undefined, {
                                status: 400, statusText: 'Refused', data: { error: 'Usage event could not be stored' },
                                headers: {}, config: { headers: new AxiosHeaders() },
                            });
                        }
                        if (accepted.has(event.observedAt)) {
                            expect(replacement).toBeDefined();
                            expect(event.externalKey).toBe(accepted.get(event.observedAt));
                            replayed.push(event.observedAt);
                        }
                        accepted.set(event.observedAt, event.externalKey);
                        acknowledgedCount++;
                    }
                    return { ok: true, data: { acknowledgedCount } };
                },
            }).publishNativeBatch),
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await collector.initialize();
            await settle();
            expect([...accepted.keys()]).toEqual([20, 30]);
            if (scenario === 'many refusals') {
                // Row-local refusals advance within the offered upload window. Each retry can
                // inspect the remainder without constructing another window of request references.
                const offeredRows = [...offeredWindows].reduce((total, window) => total + window.length, 0);
                expect(offeredRows).toBeLessThanOrEqual(refusals.length + 3);
                const firstWake = requests;
                observations = [row(40)];
                wake();
                await settle();
                observations = [];
                wake();
                await settle();
                expect(requests - firstWake).toBe(1);
                expect([...accepted.keys()]).toEqual([20, 30, 40]);
                expect((await store.read()).sources[0].pending).toHaveLength(NATIVE_USAGE_UPLOAD_WINDOW_ROWS);
                refusing = false;
                await collector.retryPendingPublication();
                expect([...accepted.keys()]).toEqual([20, 30, 40, 10, ...refusals.map(value => value.observedAt)]);
                expect((await store.read()).sources[0].pending).toEqual([]);
                return;
            }
            expect((await store.read()).sources[0]).toMatchObject({
                cursor: 'saved-frontier', error: 'event-storage-rejected', pending: [expect.objectContaining({ observedAt: 10 })],
            });
            if (replacement) {
                changedFile = true;
                observations = [row(20), row(30), row(40)];
                wake();
                await settle();
                expect(replayed).toEqual([20, 30]);
                expect([...accepted.keys()]).toEqual([20, 30, 40]);
                expect(coverageStatuses.at(-1)).toBe('partial');
                expect((await store.read()).sources[0]).toMatchObject({ cursor: 'next', coverage: { complete: true }, pending: [expect.objectContaining({ observedAt: 10 })] });
                refusing = false;
                await collector.retryPendingPublication();
                expect(coverageStatuses.at(-1)).toBe('complete');
                return;
            }
            if (scenario === 'independent subjects') {
                wake();
                await settle();
                expect([...accepted.keys()]).toEqual([20, 30]);
                return;
            }
            if (scenario === 'advancing read') {
                observations = [row(40)];
                wake();
                await settle();
                expect([...accepted.keys()]).toEqual([20, 30, 40]);
                expect((await store.read()).sources[0]).toMatchObject({
                    cursor: 'next', error: 'event-storage-rejected', pending: [expect.objectContaining({ observedAt: 10 })],
                });
                return;
            }

            refusing = false;
            await collector.retryPendingPublication();
            if (codex) observations = [row(40, 'new-link'), row(50, 'new-link')];
            wake();
            await settle();
            expect([...accepted.keys()]).toEqual(codex ? [20, 30, 10, 40, 50] : [20, 30, 10]);
            expect((await collector.get(sourceId))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
            expect((await store.read()).sources[0].pending).toEqual([]);
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    }, 120_000);

    it('stops a source whose record shape the Home does not know until the next connection, and delivers the others', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-older-home-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const descriptor = (name: string) => ({ agent: { pluginId: `qa.${name}`, localId: name }, source: { kind: 'usage-author-fixture', name },
            sourceKey: join(directory, name), root: join(directory, name), supported: true });
        let rows = 3;
        const wakes: Array<() => void> = [];
        let homeKnowsField = false;
        const offered: string[][] = [];
        const accepted: string[] = [];
        const collector = createNativeUsageCollector({ authority, storage, store, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [descriptor('newer'), descriptor('plain')], resolveRoot: async () => { throw new Error('Not used'); },
            readAccounting: async source => {
                const newer = source.agent.localId === 'newer';
                const count = newer ? rows : 2;
                if (source.cursor === String(count)) return { ok: true, value: { outcome: 'unchanged' } };
                return { ok: true, value: { outcome: 'advanced', nextCursor: String(count), coverage: { complete: true },
                    observations: Array.from({ length: count }, (_, index) => ({ nativeSessionId: 'native', inferenceId: `${source.agent.localId}-${index}`, observedAt: index + 1,
                        // The first record has no hour-long write, so the older Home still takes it.
                        accounting: { inputIncludesCache: false, ...(newer && index > 0 ? { longCacheWriteTokens: 1 } : {}) },
                        observation: { provider: source.agent.localId, source: 'native', scope: 'turn_delta' as const, key: `${source.agent.localId}-${index}`,
                            modelId: 'model', tokens: { input: 7, output: 5, total: 13, cacheRead: 0, cacheWrite: 1, reasoning: null },
                            cost: null, contextUsedTokens: null, contextWindowTokens: null } })) } };
            },
            subscribeSource: async (_source, onChange) => { wakes.push(onChange); return { dispose() {} }; },
            publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://usage.invalid', emitUsageEvent: () => null,
                postJson: async ({ body }) => {
                    const events = UsageNativeEventIngestBatchRequestSchema.parse(body).events.map(event => UsageEventIngestRequestSchema.parse(event));
                    const names = events.map(event => `${event.subject?.kind === 'native' ? event.subject.agent.localId : ''}-${event.observedAt}`);
                    if (names.length) offered.push(names);
                    // The source's file changes while its refused request is still open.
                    if (names[0]?.startsWith('newer') && rows === 3) {
                        rows = 4;
                        wakes.forEach(wake => wake());
                        await new Promise<void>(resolve => setImmediate(resolve));
                    }
                    const refusedAt = homeKnowsField ? -1 : events.findIndex(event => event.accounting?.longCacheWriteTokens !== undefined);
                    const kept = refusedAt < 0 ? names : names.slice(0, refusedAt);
                    accepted.push(...kept);
                    return { ok: true, data: { acknowledgedCount: kept.length,
                        ...(refusedAt < 0 ? {} : { failure: { status: 400, error: 'Invalid parameters' } }) } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            const sources = await collector.discover();
            for (const source of sources) await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            const newer = sources.find(source => source.agent.localId === 'newer')!.sourceId;
            const toNewer = () => offered.filter(names => names[0]!.startsWith('newer'));
            expect(toNewer()).toEqual([['newer-1', 'newer-2', 'newer-3']]);
            expect([...accepted].sort()).toEqual(['newer-1', 'plain-1', 'plain-2']);
            expect((await collector.get(newer))[0]).toMatchObject({ status: 'error', errorCode: 'native_ingest_home_update_required' });

            // Another file change on the same connection adds to the queue without offering it again.
            rows = 5;
            wakes.forEach(wake => wake());
            await collector.flushPending();
            expect(toNewer()).toHaveLength(1);
            const { pendingCount } = (await collector.get(newer))[0]!;
            expect(pendingCount).toBeGreaterThanOrEqual(3);

            // Still the older Home after a reconnect: one more try. Then the updated Home takes everything once.
            await collector.retryPendingPublication();
            await collector.flushPending();
            expect(toNewer()).toHaveLength(2);
            homeKnowsField = true;
            await collector.retryPendingPublication();
            await collector.flushPending();
            expect((await collector.get(newer))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
            expect([...new Set(accepted)].sort()).toEqual(['newer-1', 'newer-2', 'newer-3', 'newer-4', 'newer-5', 'plain-1', 'plain-2']);
            for (const name of ['newer-2', 'newer-3', 'newer-4', 'newer-5']) expect(accepted.filter(entry => entry === name)).toHaveLength(1);
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('wakes mounted readers once after a disabled source root changes durably', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-root-push-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const descriptor = (root: string) => ({ agent: { pluginId: 'fixture.agent', localId: 'agent' },
            source: { kind: 'fixture', root }, sourceKey: root, root, supported: true });
        const observed: Promise<unknown>[] = [];
        const collector = createNativeUsageCollector({ authority, storage, store,
            budgetRegistry: new ExecutionBudgetRegistry(), discoverSources: async () => [descriptor(directory)],
            resolveRoot: async (_source, root) => descriptor(root ?? directory),
            readAccounting: async () => { throw new Error('Disabled source must not harvest'); },
            subscribeSource: async () => { throw new Error('Disabled source must not watch'); },
            publishNativeBatch: async () => { throw new Error('Disabled source must not publish accounting'); },
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
            onSourceChanged: () => { observed.push(store.load()); },
        });
        try {
            const [source] = await collector.discover();
            const baselineWakes = observed.length;
            const changed = await collector.setRoot(source.sourceId, join(directory, 'replacement'));
            expect(observed).toHaveLength(baselineWakes + 1);
            expect((await Promise.all(observed)).at(-1)).toMatchObject({ sources: [
                { sourceId: source.sourceId, consented: false },
                { sourceId: changed.sourceId, root: join(directory, 'replacement'), consented: false },
            ] });
            expect(await collector.get()).toContainEqual(changed);
            await collector.get();
            await collector.setRoot(changed.sourceId, join(directory, 'replacement'));
            expect(observed).toHaveLength(baselineWakes + 1);
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
    it.each(['Stop', 'Delete history'] as const)('wakes mounted readers after %s durably disables the source', async action => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-stop-push-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const notices: Promise<boolean | undefined>[] = [];
        const collector = createNativeUsageCollector({ authority, storage, store,
            budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ agent: { pluginId: 'fixture.agent', localId: 'agent' },
                source: { kind: 'fixture' }, sourceKey: 'root', root: directory, supported: true }],
            resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: async (batch) => {
                expect(batch).toHaveLength(0);
                return { acknowledgedCount: 0 };
            },
            deleteHistory: async () => {
                if (action === 'Stop') throw new Error('Stop must not delete history');
                return { success: true, deletedEventCount: 0 };
            },
            onSourceChanged: () => { notices.push(store.load().then(({ sources }) => sources[0]?.consented)); },
        });
        try {
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            const enabledNotices = await Promise.all(notices);
            expect(enabledNotices.at(-1)).toBe(true);
            const disable = action === 'Stop' ? () => collector.stop(source.sourceId) : () => collector.deleteHistory(source.sourceId);
            await disable();
            expect((await collector.get(source.sourceId))[0].consent).toBe('disabled');
            expect(await Promise.all(notices)).toEqual([...enabledNotices, false]);
            await disable();
            expect(await Promise.all(notices)).toEqual([...enabledNotices, false]);
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
    it('reactivates a consented source when its watch boundary retires without a metadata change', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-retirement-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        let boundary = new AbortController();
        const watches: { signal: AbortSignal; disposed: boolean }[] = [];
        let reads = 0;
        const collector = createNativeUsageCollector({ authority, storage, store,
            budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ agent: { pluginId: 'fixture.agent', localId: 'agent' },
                source: { kind: 'fixture' }, sourceKey: 'root', root: directory, supported: true }],
            resolveRoot: async () => { throw new Error('No root edit'); },
            readAccounting: async () => { reads += 1; return { ok: true, value: { outcome: 'unchanged' } }; },
            // Plugin occurrence retirement and the OS watcher are the external boundaries.
            subscribeSource: async (_source, _change, signal) => {
                const watch = { signal, disposed: false }; watches.push(watch);
                return { retirementSignal: boundary.signal, dispose() { watch.disposed = true; } };
            },
            publishNativeBatch: async (batch) => {
                expect(batch).toHaveLength(0);
                return { acknowledgedCount: 0 };
            },
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            await collector.discover();
            expect(watches).toHaveLength(1);
            expect(reads).toBe(1);
            boundary.abort(); boundary = new AbortController();
            await collector.discover();
            await collector.flushPending();
            expect(watches).toHaveLength(2);
            expect(watches[0]).toMatchObject({ disposed: true });
            expect(watches[0].signal.aborted).toBe(true);
            expect(watches[1].signal.aborted).toBe(false);
            expect(reads).toBe(2);
            expect((await collector.get(source.sourceId))[0].consent).toBe('enabled');
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
    it('reads a failed source at once when it is looked for, although a change to it waits for its rest', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-failed-rest-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        let readable = false;
        let changed: () => void = () => {};
        const collector = createNativeUsageCollector({ authority, storage, store,
            budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ agent: { pluginId: 'fixture.agent', localId: 'agent' },
                source: { kind: 'fixture' }, sourceKey: 'root', root: directory, supported: true }],
            resolveRoot: async () => { throw new Error('No root edit'); },
            // The Agent's server is the external boundary: it refuses only after a wait, so the next read rests far longer.
            readAccounting: async () => {
                if (readable) return { ok: true, value: { outcome: 'unchanged' } };
                await delay(1_000);
                changed();
                return { ok: true, value: { outcome: 'read_failed' } };
            },
            subscribeSource: async (_source, onChange) => { changed = () => onChange(undefined, undefined); return { dispose() {} }; },
            publishNativeBatch: async () => ({ acknowledgedCount: 0 }),
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        const view = async (sourceId: string) => (await collector.get(sourceId))[0];
        try {
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await vi.waitFor(async () => expect(await view(source.sourceId)).toMatchObject({ status: 'error', errorCode: 'read_failed' }), { timeout: 3_000 });
            readable = true;
            await collector.discover();
            await vi.waitFor(async () => expect(await view(source.sourceId))
                .toMatchObject({ status: 'ready', latestImport: { status: 'complete' } }), { timeout: 3_000 });
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });

    it('reads an allowed source again when it is looked for after its reading failed', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-failed-read-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        let readable = false;
        let reads = 0;
        const collector = createNativeUsageCollector({ authority, storage, store,
            budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ agent: { pluginId: 'fixture.agent', localId: 'agent' },
                source: { kind: 'fixture' }, sourceKey: 'root', root: directory, supported: true }],
            resolveRoot: async () => { throw new Error('No root edit'); },
            // The Agent's reader over a folder whose permissions change is the external boundary.
            readAccounting: async () => {
                reads += 1;
                return { ok: true, value: { outcome: readable ? 'unchanged' : 'read_failed' } };
            },
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: async () => ({ acknowledgedCount: 0 }),
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            expect((await collector.get(source.sourceId))[0]).toMatchObject({ status: 'error', errorCode: 'read_failed', consent: 'enabled' });
            readable = true;
            await collector.discover();
            await vi.waitFor(async () => expect((await collector.get(source.sourceId))[0])
                .toMatchObject({ status: 'ready', consent: 'enabled', latestImport: { status: 'complete' } }));
            const settled = reads;
            await collector.discover();
            await collector.flushPending();
            expect(reads).toBe(settled);
        } finally { await collector.dispose(); await rm(directory, { recursive: true, force: true }); }
    });
    it('corrects imported Claude history once after its declaration changes and keeps the source complete', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-claude-declaration-'));
        const projectDir = join(directory, 'projects', 'project');
        await mkdir(projectDir, { recursive: true });
        await writeFile(join(projectDir, 'native-session.jsonl'), ['first', 'second'].map(id => `${JSON.stringify({ type: 'assistant',
            sessionId: 'native-session', uuid: `record-${id}`, timestamp: '2026-01-01T00:00:00.000Z', message: { id, model: 'claude-sonnet-4-5',
                usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 30,
                    cache_creation: { ephemeral_1h_input_tokens: 20, ephemeral_5m_input_tokens: 10 } } } })}\n`).join(''));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const contribution = createClaudeExternalSessionsContribution({ env: { NODE_ENV: 'test', CLAUDE_CONFIG_DIR: directory } });
        let published: UsageEventIngestRequest[] = [];
        let coverage: string[] = [];
        const start = (predecessor: boolean) => createNativeUsageCollector({ store, storage, authority, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                source: { kind: 'claudeConfig', configDir: directory }, sourceKey: directory, root: directory, supported: true }],
            resolveRoot: async () => { throw new Error('Not used'); },
            readAccounting: async (source, signal) => {
                const result = await contribution.readAccounting!({ source: source.source, cursor: source.cursor, ...createExternalSessionsInvocationFixture(signal) });
                if (!predecessor || !result.ok || result.value.outcome !== 'advanced') return result;
                // The previous reader saved the same cursor without naming a declaration.
                const { projection: _projection, ...cursor } = JSON.parse(Buffer.from(result.value.nextCursor, 'base64url').toString());
                return { ...result, value: { ...result.value, nextCursor: Buffer.from(JSON.stringify(cursor)).toString('base64url') } };
            },
            // Only the OS watcher and HTTP transport boundaries are replaced.
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'token', apiServerUrl: 'https://server.test',
                postJson: async request => {
                    const batch = UsageNativeEventIngestBatchRequestSchema.parse(request.body);
                    published.push(...batch.events.map(event => UsageEventIngestRequestSchema.parse(event)));
                    if (batch.sourceCoverage) coverage.push(batch.sourceCoverage.status);
                    return { ok: true, data: { acknowledgedCount: batch.events.length } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        let collector = start(true);
        try {
            const [source] = await collector.discover();
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            const keys = published.map(event => event.externalKey);
            expect(coverage.at(-1)).toBe('complete');
            await collector.dispose();

            published = [];
            coverage = [];
            collector = start(false);
            await collector.flushPending();
            expect(published.map(event => event.externalKey)).toEqual(keys);
            for (const { accounting } of published) {
                expect(accounting).toMatchObject({ status: 'available', historyComplete: true, outputIncludesReasoning: true, longCacheWriteTokens: 20 });
            }
            expect(coverage.at(-1)).toBe('complete');
            expect((await store.read()).sources[0].coverage).toEqual({ complete: true });

            published = [];
            await collector.discover();
            await collector.flushPending();
            expect(published).toEqual([]);
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it.each([
        // The names the readers before this one saved with their position; Codex saved none.
        { agent: 'claude', savedProjection: 'reasoning-in-output,hour-long-cache-writes' },
        { agent: 'codex', savedProjection: undefined },
    ] as const)('reads a deleted $agent history again from the beginning, although an earlier reader stopped in the middle', async ({ agent, savedProjection }) => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-reread-'));
        const isClaude = agent === 'claude';
        const file = join(directory, isClaude ? 'projects/project/native-session.jsonl' : 'sessions/rollout-native-session.jsonl');
        const usage = { input_tokens: 10, output_tokens: 2 };
        const reply = (id: string, timestamp = '2026-01-01T00:00:00.000Z') => JSON.stringify(isClaude
            ? { type: 'assistant', sessionId: 'native-session', uuid: `record-${id}`, timestamp, message: { id, model: 'claude-sonnet-4-5', usage } }
            : { type: 'token_usage_record', timestamp, payload: { thread_id: 'native-session', response_id: id, model: 'gpt-5.4', usage } }) + '\n';
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, `${isClaude ? '' : JSON.stringify({ type: 'session_meta', timestamp: '2026-01-01T00:00:00.000Z', payload: { id: 'native-session' } }) + '\n'}${reply('first')}`);
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const source: ExternalSessionsSource = isClaude ? { kind: 'claudeConfig', configDir: directory } : { kind: 'codexHome', home: 'user', homePath: directory };
        const contribution = isClaude ? createClaudeExternalSessionsContribution({ env: { NODE_ENV: 'test', CLAUDE_CONFIG_DIR: directory } })
            : createCodexExternalSessionsContribution({ env: { NODE_ENV: 'test', CODEX_HOME: directory } });
        const home = new Map<string, number>();
        let isHomeReachable = true;
        let fileChanged = () => {};
        const start = (isEarlierReader: boolean) => createNativeUsageCollector({ store, storage, authority, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [{ agent: { pluginId: `happier.agent.${agent}`, localId: agent }, source, sourceKey: directory, root: directory, supported: true }],
            resolveRoot: async () => { throw new Error('Not used'); },
            readAccounting: async (candidate, signal) => {
                const result = await contribution.readAccounting!({ source: candidate.source, cursor: candidate.cursor, ...createExternalSessionsInvocationFixture(signal) });
                if (!isEarlierReader || !result.ok || result.value.outcome !== 'advanced') return result;
                const cursor = { ...JSON.parse(Buffer.from(result.value.nextCursor, 'base64url').toString()), projection: savedProjection };
                // It also counted each reply a second time, as earlier readers did with copied ones.
                const observations = result.value.observations.flatMap(row => [row, { ...row, inferenceId: `copy-${row.inferenceId}`,
                    observation: { ...row.observation, key: `copy-${row.observation.key}` } }]);
                return { ...result, value: { ...result.value, observations, nextCursor: Buffer.from(JSON.stringify(cursor)).toString('base64url') } };
            },
            // Only the OS watcher and HTTP transport boundaries are replaced.
            subscribeSource: async (_source, onChange) => { fileChanged = () => onChange(); return { dispose() {} }; },
            publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'token', apiServerUrl: 'https://server.test',
                postJson: async request => {
                    if (!isHomeReachable) throw new Error('HTTP transport unavailable');
                    const { events } = UsageNativeEventIngestBatchRequestSchema.parse(request.body);
                    for (const event of events) {
                        const { externalKey } = UsageEventIngestRequestSchema.parse(event);
                        if (!externalKey) throw new Error('Expected the replay identity of a native row');
                        home.set(externalKey, (home.get(externalKey) ?? 0) + 1);
                    }
                    return { ok: true, data: { acknowledgedCount: events.length } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => { home.clear(); return { success: true, deletedEventCount: 1 }; },
        });
        let collector = start(true);
        try {
            const [{ sourceId }] = await collector.discover();
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            const [firstReply] = home.keys();
            expect(home.size).toBe(2);
            isHomeReachable = false;
            await appendFile(file, reply('waiting', '2026-02-01T00:00:00.000Z'));
            fileChanged();
            await collector.flushPending();
            await collector.setConsent(sourceId, false);
            await collector.dispose();
            isHomeReachable = true;
            await appendFile(file, reply('second'));

            collector = start(false);
            const pendingCount = async () => (await collector.get(sourceId))[0]!.pendingCount;
            // A deleted date range leaves later records waiting; deleting without one removes them too.
            await collector.deleteHistory(sourceId, { startMs: Date.parse('2026-01-01T00:00:00.000Z'), endMs: Date.parse('2026-01-02T00:00:00.000Z') });
            expect(await pendingCount()).toBe(2);
            await collector.deleteHistory(sourceId);
            expect(await pendingCount()).toBe(0);
            expect(home.size).toBe(0);
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            expect([...home.values()]).toEqual([1, 1, 1]);
            expect(home.has(firstReply!)).toBe(true);
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('tells the Home that a Codex history is whole, and still not which models a running total holds', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-running-totals-'));
        const usage = { input_tokens: 10, output_tokens: 2 };
        await mkdir(join(directory, 'sessions'));
        await writeFile(join(directory, 'sessions', 'rollout-native-session.jsonl'), [
            { type: 'session_meta', payload: { id: 'native-session' } },
            { type: 'turn_context', payload: { turn_id: 'turn', model: 'gpt-5.4' } },
            { type: 'token_usage_record', payload: { thread_id: 'native-session', response_id: 'reply', model: 'gpt-5.4', usage } },
            { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } },
        ].map((record, index) => JSON.stringify({ ...record, timestamp: `2026-01-01T00:00:0${index}.000Z` }) + '\n').join(''));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const contribution = createCodexExternalSessionsContribution({ env: { NODE_ENV: 'test', CODEX_HOME: directory } });
        const events: UsageEventIngestRequest[] = [];
        const facts: string[] = [];
        const collector = createNativeUsageCollector({ storage, authority, budgetRegistry: new ExecutionBudgetRegistry(),
            store: createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage }),
            discoverSources: async () => [{ agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                source: { kind: 'codexHome', home: 'user', homePath: directory }, sourceKey: directory, root: directory, supported: true }],
            resolveRoot: async () => { throw new Error('Not used'); },
            readAccounting: async (source, signal) => contribution.readAccounting!({ source: source.source, cursor: source.cursor, ...createExternalSessionsInvocationFixture(signal) }),
            // Only the OS watcher and HTTP transport boundaries are replaced.
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'token', apiServerUrl: 'https://server.test',
                postJson: async request => {
                    const batch = UsageNativeEventIngestBatchRequestSchema.parse(request.body);
                    events.push(...batch.events.map(event => UsageEventIngestRequestSchema.parse(event)));
                    if (batch.sourceCoverage) facts.push(batch.sourceCoverage.status);
                    return { ok: true, data: { acknowledgedCount: batch.events.length } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            const [{ sourceId }] = await collector.discover();
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            expect(facts.at(-1)).toBe('complete');
            expect(events.map(({ scope, accounting }) => [scope, accounting?.status, accounting?.historyComplete]))
                .toEqual([['turn_delta', 'available', true], ['session_cumulative', 'partial', false]]);
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it.each(['everything', 'one day', 'one day whose file is gone', 'nothing yet when the daemon dies'] as const)('reads the whole history again once it is allowed after deleting %s', async deleted => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-delete-reread-'));
        const file = join(directory, 'sessions', 'rollout-native-session.jsonl');
        const line = (type: string, timestamp: string, payload: object) => JSON.stringify({ type, timestamp, payload }) + '\n';
        const reply = (id: string, timestamp: string) => line('token_usage_record', timestamp,
            { thread_id: 'native-session', response_id: id, model: 'gpt-5.4', usage: { input_tokens: 10, output_tokens: 2 } });
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, line('session_meta', '2026-01-01T00:00:00.000Z', { id: 'native-session' })
            + reply('first', '2026-01-01T10:00:00.000Z') + reply('second', '2026-01-01T11:00:00.000Z') + reply('third', '2026-01-02T10:00:00.000Z'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const source: ExternalSessionsSource = { kind: 'codexHome', home: 'user', homePath: directory };
        const contribution = createCodexExternalSessionsContribution({ env: { NODE_ENV: 'test', CODEX_HOME: directory } });
        const home = new Map<string, number>();
        const deletionAsked = Promise.withResolvers<void>();
        let sent: string[] = [];
        let saves = 0;
        let isHomeReachable = true;
        let fileChanged = () => {};
        const start = () => {
            const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
            return createNativeUsageCollector({ store: { ...store, save: (...change) => { saves++; return store.save(...change); } }, storage, authority,
                budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [{ agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, source, sourceKey: directory, root: directory, supported: true }],
                resolveRoot: async () => { throw new Error('Not used'); },
                readAccounting: async (candidate, signal) =>
                    contribution.readAccounting!({ source: candidate.source, cursor: candidate.cursor, ...createExternalSessionsInvocationFixture(signal) }),
                // Only the OS watcher and the Home behind HTTP are replaced.
                subscribeSource: async (_source, onChange) => { fileChanged = () => onChange(); return { dispose() {} }; },
                publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'token', apiServerUrl: 'https://server.test',
                    postJson: async request => {
                        if (!isHomeReachable) throw new Error('HTTP transport unavailable');
                        const events = UsageNativeEventIngestBatchRequestSchema.parse(request.body).events.map(event => UsageEventIngestRequestSchema.parse(event));
                        for (const { externalKey, observedAt } of events) { sent.push(externalKey!); home.set(externalKey!, observedAt!); }
                        return { ok: true, data: { acknowledgedCount: events.length } };
                    },
                }).publishNativeBatch,
                deleteHistory: async (_source, range) => {
                    deletionAsked.resolve();
                    if (deleted === 'nothing yet when the daemon dies') return new Promise(() => {});
                    const gone = [...home].filter(([, at]) => at >= (range?.startMs ?? 0) && at <= (range?.endMs ?? Infinity));
                    for (const [key] of gone) home.delete(key);
                    return { success: true, deletedEventCount: gone.length };
                },
            });
        };
        const first = start();
        let collector = first;
        try {
            const [{ sourceId }] = await collector.discover();
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            expect(home.size).toBe(3);
            const pendingCount = async () => (await collector.get(sourceId))[0]!.pendingCount;
            const isOneDay = deleted.startsWith('one day');
            if (isOneDay) {
                // One more record of each day still waits on the computer.
                isHomeReachable = false;
                await appendFile(file, reply('fourth', '2026-01-01T12:00:00.000Z') + reply('fifth', '2026-01-02T12:00:00.000Z'));
                fileChanged();
                await collector.flushPending();
                expect(await pendingCount()).toBe(2);
                isHomeReachable = true;
            }
            const range = isOneDay ? { startMs: Date.parse('2026-01-01T00:00:00.000Z'), endMs: Date.parse('2026-01-01T23:59:59.999Z') } : undefined;
            const deletion = collector.deleteHistory(sourceId, range);
            await deletionAsked.promise;
            if (deleted === 'nothing yet when the daemon dies') collector = start();
            else {
                await deletion;
                // A long history is deleted in many calls. Only the first has something to save.
                await collector.flushPending();
                const savesBefore = saves;
                await collector.deleteHistory(sourceId, range);
                await collector.flushPending();
                if (!isOneDay) expect(saves).toBe(savesBefore);
            }
            // The record of the other day goes on waiting.
            expect(await pendingCount()).toBe(isOneDay ? 1 : 0);
            sent = [];
            await collector.discover();
            await collector.flushPending();
            expect(sent).toEqual([]);
            expect(home.size).toBe({ everything: 0, 'one day': 1, 'one day whose file is gone': 1, 'nothing yet when the daemon dies': 3 }[deleted]);
            // It was read, so it isn't offered as a new source. The Home that refused a record stays the reason shown.
            expect((await collector.get(sourceId))[0]).toMatchObject({ consent: 'disabled', status: isOneDay ? 'error' : 'stopped' });

            const isFileGone = deleted === 'one day whose file is gone';
            if (isFileGone) await rm(file);
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            const time = (day: number, hour: number) => Date.UTC(2026, 0, day, hour);
            expect([...home.values()].toSorted()).toEqual([...isFileGone ? [] : [time(1, 10), time(1, 11), ...isOneDay ? [time(1, 12)] : []],
                time(2, 10), ...isOneDay ? [time(2, 12)] : []]);
            expect(new Set(sent).size).toBe(isFileGone ? 1 : isOneDay ? 5 : 3);
            expect((await collector.get(sourceId))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
        } finally {
            await collector.dispose();
            await first.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('keeps Claude record replay identity separate from witnessed inference correlation', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-claude-correlation-'));
        let collector: ReturnType<typeof createNativeUsageCollector> | undefined;
        try {
            const projectDir = join(directory, 'projects', 'project');
            await mkdir(projectDir, { recursive: true });
            await writeFile(join(projectDir, 'native-session.jsonl'), [
                { uuid: 'record-without-inference' }, { uuid: 'record-with-inference', inferenceId: 'actual-message-id' },
            ].map(({ uuid, inferenceId }) => JSON.stringify({ type: 'assistant', sessionId: 'native-session', uuid,
                timestamp: '2026-01-01T00:00:00.000Z', message: {
                    ...(inferenceId ? { id: inferenceId } : {}), model: 'claude-sonnet-4-20250514',
                    usage: { input_tokens: 10, output_tokens: 2 }, content: [{ type: 'text', text: 'PRIVATE_TRANSCRIPT' }],
                } }) + '\n').join(''));
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
            const contribution = createClaudeExternalSessionsContribution({ env: { NODE_ENV: 'test', CLAUDE_CONFIG_DIR: directory } });
            const published: unknown[] = [];
            let failTransport = true;
            collector = createNativeUsageCollector({ store, storage, authority,
                budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [{ agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                    source: { kind: 'claudeConfig', configDir: directory }, sourceKey: directory, root: directory, supported: true }],
                resolveRoot: async () => { throw new Error('Not used'); },
                readAccounting: async (source, signal) => {
                    if (!contribution.readAccounting) throw new Error('Accounting facet absent');
                    return contribution.readAccounting({ source: source.source, cursor: source.cursor, ...createExternalSessionsInvocationFixture(signal) });
                },
                // Only the OS watcher and HTTP transport boundaries are replaced.
                subscribeSource: async () => ({ dispose() {} }),
                publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'token', apiServerUrl: 'https://server.test',
                    postJson: async request => {
                        const events = request.path === '/v2/usage-events/batch'
                            ? (request.body as { events: UsageEventIngestRequest[] }).events : [request.body];
                        published.push(...events);
                        if (failTransport) throw new Error('HTTP transport unavailable');
                        return { ok: true, data: { acknowledgedCount: events.length } };
                    },
                }).publishNativeBatch,
                deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
            });
            const [source] = await collector.discover();
            expect(source.externalSessionSource).toEqual({ kind: 'claudeConfig', configDir: directory });
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            expect((await store.read()).sources[0].pending).toMatchObject([
                { observation: { key: 'record-without-inference' } }, { inferenceId: 'actual-message-id' },
            ]);
            const initial = UsageEventIngestRequestSchema.parse(published[0]);
            expect(initial.externalKey).toEqual(expect.any(String));
            expect(initial.accounting).not.toHaveProperty('inferenceKey');
            expect(initial.accounting).toMatchObject({ status: 'partial', historyComplete: false });
            const failedAttempts = published.length;
            failTransport = false;
            await collector.flushPending();
            expect(published).toHaveLength(failedAttempts + 2);
            const replay = UsageEventIngestRequestSchema.parse(published[failedAttempts]);
            const witnessed = UsageEventIngestRequestSchema.parse(published[failedAttempts + 1]);
            expect(replay.externalKey).toBe(initial.externalKey);
            expect(replay.subject).toEqual(initial.subject);
            expect(replay.accounting).not.toHaveProperty('inferenceKey');
            expect(witnessed.accounting?.inferenceKey).toBe(witnessed.externalKey);
            expect(witnessed.accounting?.inferenceKey).not.toBe('actual-message-id');
            expect(witnessed.externalKey).not.toBe(initial.externalKey);
            expect(witnessed.subject?.nativeSessionKey).toBe(initial.subject?.nativeSessionKey);
            expect(JSON.stringify(published)).not.toContain('PRIVATE_TRANSCRIPT');
            expect((await store.read()).sources[0].pending).toEqual([]);
            await collector.flushPending();
            expect(published).toHaveLength(failedAttempts + 2);
        } finally {
            await collector?.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('tells the Home once that a source was stopped, as soon as it can be told', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-unread-stop-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        let readable = false;
        let supported = true;
        let offline = false;
        const facts: { status: string; sequence: number }[] = [];
        const collector = createNativeUsageCollector({ authority, storage, budgetRegistry: new ExecutionBudgetRegistry(),
            store: createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage }),
            discoverSources: async () => [{ agent: { pluginId: 'qa.unread', localId: 'fixture' }, source: { kind: 'usage-author-fixture' },
                sourceKey: directory, root: directory, supported }],
            resolveRoot: async () => { throw new Error('Not used'); },
            readAccounting: async () => ({ ok: true, value: readable
                ? { outcome: 'advanced', nextCursor: 'read', observations: [], coverage: { complete: true } } : { outcome: 'source_unavailable' } }),
            subscribeSource: async () => ({ dispose() {} }),
            publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'token', apiServerUrl: 'https://server.test',
                postJson: async request => {
                    if (offline) throw new Error('HTTP transport unavailable');
                    const { status, sequence } = UsageNativeEventIngestBatchRequestSchema.parse(request.body).sourceCoverage!;
                    facts.push({ status, sequence });
                    return { ok: true, data: { acknowledgedCount: 0 } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            const [{ sourceId }] = await collector.discover();
            await collector.flushPending();
            expect(facts).toEqual([]);
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            expect(facts.map(fact => fact.status)).toEqual(['partial']);

            offline = true;
            await collector.stop(sourceId);
            await collector.flushPending();
            offline = false;
            await collector.flushPending();
            await collector.flushPending();
            expect(facts).toEqual([facts[0], { status: 'stopped', sequence: facts[0]!.sequence }]);

            // Allowed again it reports again, after the stop.
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            expect(facts.at(-1)!.status).toBe('partial');
            expect(facts.at(-1)!.sequence).toBeGreaterThan(facts[0]!.sequence);
            await collector.stop(sourceId);
            readable = true;
            await collector.setConsent(sourceId, true);
            await collector.flushPending();
            expect(facts.at(-1)!.status).toBe('complete');

            // Still allowed, but its reader is gone: the Home no longer counts it as read to its end.
            supported = false;
            await collector.discover();
            await collector.flushPending();
            expect(facts.at(-1)!.status).toBe('partial');
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
    it.each(['settlement', 'stop_initial_backfill', 'invalidate_empty', 'invalidate_paid'] as const)('preserves exact accounting lifecycle during %s', async mode => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-settlement-'));
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
            let output = 5;
            let historicalOutput = 5;
            let appendedOutput: number | undefined;
            let failMessageRead = false;
            const messageReads: string[] = [];
            let messageBytes = 0;
            const sessions = mode === 'settlement' ? Array.from({ length: 20 }, (_, i) => ({
                id: i === 0 ? 'native-session' : `history-${i}`, time: { updated: 1767225600100 },
            })) : [{ id: 'native-session', time: { updated: 1767225600100 } }];
            let readEntered = () => {};
            let releaseRead = () => {};
            const entered = new Promise<void>(resolve => { readEntered = resolve; });
            const released = new Promise<void>(resolve => { releaseRead = resolve; });
            let readSignal: AbortSignal | undefined;
            const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
                const path = new URL(pathAndQuery, 'http://test').pathname;
                if (failMessageRead && path === '/session/native-session/message') {
                    return { ok: false, status: 500, statusText: 'Failed', headers: {}, body: null };
                }
                if (mode !== 'settlement' && path === '/session/native-session/message') {
                    readEntered(); await released;
                }
                const sessionId = path.match(/^\/session\/([^/]+)\/message$/)?.[1];
                const exact = path.match(/^\/session\/([^/]+)\/message\/([^/]+)$/);
                const paid = (session: string, id: string, tokens: number) => ({ info: { id, sessionID: session,
                    role: 'assistant', modelID: 'model', cost: 0.25, time: { created: 1767225600000, completed: 1767225600200 },
                    tokens: { input: 10, output: tokens, reasoning: 2, cache: { read: 3, write: 4 } } }, parts: [] });
                const response = path === '/api/info' ? new Response('Not Found', { status: 404 })
                    : new Response(JSON.stringify(path === '/global/health' ? { healthy: true, version: '1.2.20' }
                        : path === '/experimental/session' || path === '/session' ? sessions
                        : path.match(/^\/session\/([^/]+)$/) ? sessions.find(session => path === `/session/${session.id}`)
                        : exact ? paid(exact[1], exact[2], exact[2] === 'appended' ? appendedOutput! : output)
                        : sessionId && mode !== 'invalidate_empty' ? [
                            paid(sessionId, 'paid', sessionId === 'native-session' ? output : sessionId === 'history-1' ? historicalOutput : 5),
                            ...(sessionId === 'native-session' && appendedOutput !== undefined ? [paid(sessionId, 'appended', appendedOutput)] : []),
                        ] : []),
                    { headers: { 'content-type': 'application/json' } });
                if (sessionId) {
                    messageReads.push(sessionId);
                    const bytes = Buffer.byteLength(await response.clone().text());
                    messageBytes += bytes;
                }
                if (exact) messageReads.push(`${exact[1]}/${exact[2]}`);
                return { ok: response.ok, status: response.status, statusText: response.statusText,
                    headers: Object.fromEntries(response.headers.entries()), body: response.body };
            };
            const contribution = createBoundedAgentExternalSessionsContribution({
                contribution: createOpenCodeExternalSessionsContribution({ env: { NODE_ENV: 'test' } }),
                identity: { pluginId: 'happier.agent.opencode', agentId: 'opencode', occurrenceId: 'test-occurrence',
                    contributionQualifiedId: 'happier.agent.opencode/agents/opencode',
                    sourceCustody: { kind: 'development', registeredRootId: 'test-source-root' } },
                isCurrent: () => true, retirementSignal: new AbortController().signal,
                managedEndpointRead: async ({ signal }) => { readSignal = signal; return managedEndpointRead; },
                createInvocationExec: async () => createUnavailablePluginServices().exec,
            });
            let observerInput: Parameters<Parameters<typeof createExternalSessionObservationReconciler>[0]['acquireObserver']>[0] | undefined;
            const reconciler = createExternalSessionObservationReconciler({ acquireObserver: async input => {
                observerInput = input;
                return { dispose() {} };
            } });
            const budgetRegistry = new ExecutionBudgetRegistry();
            const releaseOtherWork = budgetRegistry.retainFiniteTask(new Promise<void>(() => {}));
            const publishedViews: Promise<unknown>[] = [];
            const collector = createNativeUsageCollector({ store, storage, authority,
                budgetRegistry,
                onSourceChanged: () => { publishedViews.push(collector.get()); },
                discoverSources: async () => [{ agent: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
                    source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' }, sourceKey: 'endpoint', root: null, supported: true }],
                resolveRoot: async () => { throw new Error('Not used'); },
                readAccounting: async (source, signal, changedNativeSessionIds, _changedFiles, changedNativeInferences) => {
                    if (!contribution.readAccounting) throw new Error('Accounting facet absent');
                    const request = { source: source.source, cursor: source.cursor, signal, changedNativeSessionIds, changedNativeInferences };
                    return contribution.readAccounting(request);
                },
                subscribeSource: async (_source, callback) => {
                    return reconciler.registerAccountingSource({ resource: { pluginId: 'happier.agent.opencode', agentLocalId: 'opencode',
                        occurrenceId: 'test-occurrence', resourceKey: 'test-resource' }, source: _source.source, changeObservation: 'observe_resource',
                        onChange: change => callback(change.changedNativeSessionIds, change.changedNativeInferences),
                    });
                },
                publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://server.test',
                    emitUsageEvent: () => null, postJson: async ({ body, path }) => {
                        if (!mode.startsWith('invalidate_')) {
                            if (path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) return { ok: true, data: {
                                acknowledgedCount: 0, failure: { status: 400, error: 'Invalid parameters' },
                            } };
                            throw new AxiosError('Refused', undefined, undefined, undefined, {
                                status: 400, statusText: 'Refused', data: { error: 'Invalid parameters' },
                                headers: {}, config: { headers: new AxiosHeaders() },
                            });
                        }
                        return { ok: true, data: path === '/v2/usage-events/batch'
                            ? { acknowledgedCount: (body as { events: unknown[] }).events.length } : undefined };
                    },
                }).publishNativeBatch,
                deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
            });
            const [source] = await collector.discover();
            if (mode.startsWith('invalidate_')) {
                try {
                    await collector.setConsent(source.sourceId, true);
                    await entered;
                    expect((await collector.get())[0].status).toBe('reading');
                    const started = [expect.objectContaining({
                        status: 'reading', latestImport: expect.objectContaining({ status: 'reading', sessionCount: 0 }),
                    })];
                    expect(await Promise.all(publishedViews)).toEqual([started]);
                    releaseRead();
                    await collector.flushPending();
                    const progress = mode === 'invalidate_paid' ? [[expect.objectContaining({
                        status: 'reading', latestImport: expect.objectContaining({ status: 'reading', sessionCount: 1 }),
                    })]] : [];
                    expect(await Promise.all(publishedViews)).toEqual([started, ...progress, [expect.objectContaining({
                        status: 'ready', pendingCount: 0,
                    })]]);
                    expect((await store.read()).sources[0]?.latestImport).toMatchObject({
                        status: 'complete', sessionCount: mode === 'invalidate_paid' ? 1 : 0,
                    });
                    expect((await budgetRegistry.getLiveWorkProducer().read()).items).toHaveLength(1);
                } finally { releaseRead(); releaseOtherWork(); await collector.dispose(); }
                return;
            }
            releaseOtherWork();
            if (mode === 'stop_initial_backfill') {
                const consenting = collector.setConsent(source.sourceId, true);
                await entered;
                const stopping = collector.stop(source.sourceId);
                try {
                    await expect.poll(() => readSignal?.aborted).toBe(true);
                    expect((await store.read()).sources[0]?.consented).toBe(false);
                } finally { releaseRead(); await consenting; await stopping; await collector.dispose(); }
                expect((await store.read()).sources[0]).toMatchObject({ consented: false, pending: [] });
                expect(await Promise.all(publishedViews)).toEqual([
                    [expect.objectContaining({
                        consent: 'enabled', status: 'reading',
                        latestImport: expect.objectContaining({ status: 'reading', sessionCount: 0 }),
                    })],
                    [expect.objectContaining({
                        consent: 'disabled', status: 'found', pendingCount: 0, asOfMs: null,
                        latestImport: expect.objectContaining({ status: 'failed', errorCode: 'cancelled' }),
                    })],
                ]);
                return;
            }
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            expect((await store.read()).sources[0].pending).toHaveLength(20);
            expect((await store.read()).sources[0].pending[0]).toMatchObject({ inferenceId: 'paid', observation: { tokens: { output: 5 } } });
            expect(messageReads).toHaveLength(20);
            const initialBytes = messageBytes;
            messageReads.length = 0; messageBytes = 0;
            await collector.flushPending();
            expect({ messageReads, messageBytes }).toEqual({ messageReads: [], messageBytes: 0 });
            output = 6;
            observerInput!.requestTranscriptRefresh('unlinked-native-key', 'native-session');
            await collector.flushPending();
            expect(messageReads).toEqual(['native-session']);
            expect(messageBytes).toBeGreaterThan(0);
            expect(messageBytes).toBeLessThan(initialBytes / 10);
            expect((await store.read()).sources[0].pending).toHaveLength(20);
            expect((await store.read()).sources[0].pending[0]).toMatchObject({ inferenceId: 'paid', observedAt: 1767225600200,
                observation: { tokens: { output: 6 } } });
            messageReads.length = 0; messageBytes = 0;
            output = 7; historicalOutput = 6;
            observerInput!.requestTranscriptRefresh('unlinked-native-key', 'native-session');
            observerInput!.requestTranscriptRefresh('another-unlinked-key', 'history-1');
            await collector.flushPending();
            expect(messageReads).toEqual(['native-session', 'history-1']);
            expect((await store.read()).sources[0].pending.slice(0, 2)).toMatchObject([
                { nativeSessionId: 'native-session', observation: { tokens: { output: 7 } } },
                { nativeSessionId: 'history-1', observation: { tokens: { output: 6 } } },
            ]);
            // A failed correlated read makes the frontier uncertain. A later
            // different-Session event must recover the missed settlement too.
            output = 8; failMessageRead = true;
            observerInput!.requestTranscriptRefresh('unlinked-native-key', 'native-session');
            await collector.flushPending();
            expect((await store.read()).sources[0].error).toBe('read_failed');
            failMessageRead = false; messageReads.length = 0;
            observerInput!.requestTranscriptRefresh('another-unlinked-key', 'history-1');
            await collector.flushPending();
            expect(messageReads).toHaveLength(20);
            expect((await store.read()).sources[0].pending[0]).toMatchObject({ nativeSessionId: 'native-session', observation: { tokens: { output: 8 } } });
            messageReads.length = 0;
            output = 9; appendedOutput = 10;
            const paidCorrection = { accountingInferenceId: 'paid' };
            const paidAppend = { accountingInferenceId: 'appended' };
            observerInput!.requestTranscriptRefresh('unlinked-native-key', 'native-session', paidCorrection);
            observerInput!.requestTranscriptRefresh('unlinked-native-key', 'native-session', paidAppend);
            await collector.flushPending();
            expect(messageReads.sort()).toEqual(['native-session/appended', 'native-session/paid']);
            expect((await store.read()).sources[0].pending).toEqual(expect.arrayContaining([
                expect.objectContaining({ nativeSessionId: 'native-session', inferenceId: 'paid', observation: expect.objectContaining({ tokens: expect.objectContaining({ output: 9 }) }) }),
                expect.objectContaining({ nativeSessionId: 'native-session', inferenceId: 'appended', observation: expect.objectContaining({ tokens: expect.objectContaining({ output: 10 }) }) }),
            ]));
            messageReads.length = 0;
            historicalOutput = 11;
            observerInput!.requestReconcile();
            observerInput!.requestTranscriptRefresh('unlinked-native-key', 'native-session', paidAppend);
            await collector.flushPending();
            expect(messageReads).toHaveLength(20);
            expect((await store.read()).sources[0].pending[1]).toMatchObject({ nativeSessionId: 'history-1', observation: { tokens: { output: 11 } } });
            await collector.dispose();
            await reconciler.dispose();
        } finally { await rm(directory, { recursive: true, force: true }); }
    });
    it('keeps unavailable publication in sealed custody, replays after restart without its input, and retires stopped demand', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-collector-'));
        try {
            const agentDir = join(directory, 'agent');
            const nativeDir = join(agentDir, 'sessions', '--project--');
            await mkdir(nativeDir, { recursive: true });
            const file = join(nativeDir, 'session.jsonl');
            const paid = (id: string, observedAt = 1767225601000) => JSON.stringify({ type: 'message', id, parentId: null,
                timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', model: 'model', provider: 'provider',
                    timestamp: observedAt, usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 },
                    content: [{ type: 'text', text: 'private prompt must never escape' }] } }) + '\n';
            await writeFile(file, JSON.stringify({ type: 'session', version: 3, id: 'native-session', timestamp: '2026-01-01T00:00:00.000Z' }) + '\n');
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: 'home', accountId: 'plain-account', machineId: 'machine' };
            const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
            const contribution = createPiExternalSessionsContribution({ env: { NODE_ENV: 'test', PI_CODING_AGENT_DIR: agentDir } });
            let supported = false;
            const published: unknown[] = [];
            const publisher = createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://server.test',
                emitUsageEvent: () => null,
                postJson: async ({ path, body }) => {
                    if (!supported) throw Object.assign(new Error('Not found'), { response: { status: 404 } });
                    if (path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                        const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                        published.push(...events);
                        return { ok: true, data: { acknowledgedCount: events.length } };
                    }
                    published.push(body);
                    return { ok: true };
                },
            });
            let readCount = 0;
            let demandCount = 0;
            let subscriptions = 0;
            let disposals = 0;
            let custodyWrites = 0;
            let wakes = 0;
            let rootKind: 'default' | 'configured' = 'default';
            let discoveredFileCount = 1;
            let additionalSource = false;
            let accountingSources: string[] | undefined = ['native'];
            let onChange = () => {};
            const deps = { store: { ...store, save: async (...args: Parameters<typeof store.save>) => {
                custodyWrites++;
                await store.save(...args);
            } }, authority, storage, publishNativeBatch: publisher.publishNativeBatch,
                onSourceChanged: () => { wakes++; },
                budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [{ agent: { pluginId: 'happier.agent.pi', localId: 'pi' }, source: { kind: 'piAgentDir', agentDir }, sourceKey: agentDir, root: agentDir, supported: true, rootKind, discoveredFileCount,
                    ...(accountingSources ? { accountingSources: [...accountingSources] } : {}) },
                    ...(additionalSource ? [{ agent: { pluginId: 'happier.agent.pi', localId: 'pi' },
                        source: { kind: 'piAgentDir', agentDir: `${agentDir}-other` }, sourceKey: `${agentDir}-other`, root: `${agentDir}-other`, supported: false }] : [])],
                resolveRoot: async () => { throw new Error('Not used'); },
                readAccounting: async (source: NativeUsageCaptureSource, signal: AbortSignal) => {
                    readCount++;
                    if (!contribution.readAccounting) throw new Error('Accounting facet absent');
                    return contribution.readAccounting({ source: source.source, cursor: source.cursor, ...createExternalSessionsInvocationFixture(signal) });
                },
                // Real OS watcher boundary; no internal collector/codec/publisher behavior is mocked.
                subscribeSource: async (_source: unknown, callback: () => void) => {
                    demandCount++; subscriptions++; onChange = callback;
                    return { dispose() { demandCount--; disposals++; } };
                },
                deleteHistory: async () => ({ success: true as const, deletedEventCount: 0 }),
            };
            const collector = createNativeUsageCollector(deps);
            await collector.initialize();
            const [discovered] = await collector.discover();
            expect(readCount).toBe(0);
            expect(demandCount).toBe(0);
            await collector.setConsent(discovered.sourceId, true);
            await collector.flushPending();
            expect((await collector.get(discovered.sourceId))[0].asOfMs).toBeNull();
            expect((await store.read()).sources[0].pending).toEqual([]);
            const settledView = await collector.get(discovered.sourceId);
            const beforeNoUsage = { reads: readCount, wakes };
            for (let write = 0; write < 5; write++) {
                await appendFile(file, JSON.stringify({ type: 'message', id: `user-${write}`, parentId: null,
                    timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'hello' } }) + '\n');
                onChange();
                await collector.flushPending();
                expect(await collector.get(discovered.sourceId)).toEqual(settledView);
            }
            expect({ reads: readCount - beforeNoUsage.reads, wakes: wakes - beforeNoUsage.wakes }).toEqual({ reads: 5, wakes: 0 });
            const settledCosts = { reads: readCount, writes: custodyWrites, subscriptions, disposals, wakes };
            for (let refresh = 0; refresh < 3; refresh++) {
                discoveredFileCount++;
                expect((await collector.discover())[0].discoveredFileCount).toBe(discoveredFileCount);
            }
            expect({ reads: readCount, writes: custodyWrites, subscriptions, disposals, wakes }).toEqual(settledCosts);
            additionalSource = true;
            expect(await collector.discover()).toHaveLength(2);
            expect({ reads: readCount, writes: custodyWrites, subscriptions, disposals, wakes }).toEqual({
                ...settledCosts, writes: settledCosts.writes + 1,
            });
            rootKind = 'configured';
            accountingSources = undefined;
            expect((await collector.discover())[0].root.kind).toBe('configured');
            expect((await collector.get(discovered.sourceId))[0]).not.toHaveProperty('accountingSources');
            await collector.flushPending();
            expect({ reads: readCount, writes: custodyWrites, subscriptions, disposals }).toEqual({
                // Discovering the changed root and saving the observed accounting frontier.
                reads: settledCosts.reads + 1, writes: settledCosts.writes + 2,
                subscriptions: settledCosts.subscriptions + 1, disposals: settledCosts.disposals + 1,
            });
            expect(wakes).toBeGreaterThan(settledCosts.wakes);
            expect((await store.read()).sources[0].rootKind).toBe('configured');
            await appendFile(file, paid('inference-one', 0));
            onChange();
            await collector.flushPending();
            expect((await collector.get(discovered.sourceId))[0].asOfMs).toBe(0);
            expect((await store.read()).sources[0]).toMatchObject({ consented: true, cursor: expect.any(String), pending: [{ inferenceId: 'inference-one' }] });
            expect(published).toHaveLength(0);
            expect(demandCount).toBe(1);
            await appendFile(file, paid('appended-inference'));
            onChange();
            await collector.flushPending();
            expect((await store.read()).sources[0].pending.map(row => row.inferenceId)).toEqual(['inference-one', 'appended-inference']);
            await rm(file);
            const readsAtIdle = readCount;
            await collector.flushPending();
            expect(readCount).toBe(readsAtIdle);
            await collector.dispose();
            supported = true;
            const restarted = createNativeUsageCollector(deps);
            await restarted.initialize();
            await restarted.flushPending();
            expect(published).toHaveLength(2);
            await rename(agentDir, `${agentDir}-unavailable`);
            onChange();
            await restarted.flushPending();
            expect((await restarted.get(discovered.sourceId))[0].status).toBe('unavailable');
            await rename(`${agentDir}-unavailable`, agentDir);
            onChange();
            await restarted.flushPending();
            expect((await restarted.get(discovered.sourceId))[0].status).toBe('ready');
            const body = UsageEventIngestRequestSchema.parse(published[0]);
            expect(body).toMatchObject({ subject: { kind: 'native', machineId: 'machine' }, tokens: { total: 12 },
                accounting: { inputIncludesCache: false, outputIncludesReasoning: true } });
            expect(body.sessionId).toBeUndefined();
            expect(JSON.stringify(body)).not.toContain('private prompt');
            expect(JSON.stringify(body)).not.toContain(agentDir);
            expect(JSON.stringify(body)).not.toContain('native-session');
            expect((await store.read()).sources[0].pending).toEqual([]);
            await restarted.flushPending();
            expect(published).toHaveLength(2);
            await restarted.setConsent(discovered.sourceId, false);
            const readsAtStop = readCount;
            await appendFile(file, paid('inference-two'));
            onChange();
            await restarted.flushPending();
            expect(readCount).toBe(readsAtStop);
            expect(published).toHaveLength(2);
            expect(demandCount).toBe(0);
            await restarted.dispose();
        } finally { await rm(directory, { recursive: true, force: true }); }
    });
    it.each(['delete', 'delete_refused', 'invalid_root', 'unavailable_pending'] as const)('source effect %s preserves the authorized lifetime and pending boundary', async effect => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-delete-'));
        try {
            await mkdir(join(directory, 'sessions'));
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
            await store.seed({ v: 1, authority, sources: [{
                sourceId: 'root', sourceKey: 'source', agent: { pluginId: 'happier.agent.pi', localId: 'pi' },
                source: { kind: 'piAgentDir', agentDir: directory }, root: directory, supported: effect !== 'unavailable_pending', consented: true,
                pending: [{ nativeSessionId: 'native', inferenceId: 'paid', observedAt: 10, observation: {
                    provider: 'pi', source: 'native', scope: 'turn_delta', key: 'paid', modelId: 'model',
                    tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                    cost: null, contextUsedTokens: null, contextWindowTokens: null,
                } }],
            }] });
            const contribution = createPiExternalSessionsContribution({ env: { NODE_ENV: 'test', PI_CODING_AGENT_DIR: directory } });
            let demands = 0;
            let deletes = 0;
            const published: unknown[] = [];
            const collector = createNativeUsageCollector({ store, storage, authority,
                budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [], resolveRoot: async (source, root) => {
                    const resolved = await contribution.resolveSource({ source: { ...source.source, agentDir: root ?? directory },
                        ...createExternalSessionsInvocationFixture(new AbortController().signal) });
                    if (!resolved.ok) throw new Error('usage_source_root_invalid');
                    return { agent: source.agent, source: resolved.value.source, sourceKey: root ?? directory, root: root ?? directory, supported: true };
                },
                readAccounting: async (source, signal) => {
                    if (!contribution.readAccounting) throw new Error('Accounting absent');
                    return contribution.readAccounting({ source: source.source, cursor: source.cursor, ...createExternalSessionsInvocationFixture(signal) });
                },
                subscribeSource: async () => { demands++; return { dispose() { demands--; } }; },
                publishNativeBatch: createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://server.test', emitUsageEvent: () => null,
                    postJson: async ({ path, body }) => {
                        if (effect !== 'unavailable_pending') throw Object.assign(new Error('Not found'), { response: { status: 404 } });
                        const events = path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH
                            ? UsageNativeEventIngestBatchRequestSchema.parse(body).events : [body];
                        published.push(...events);
                        return { ok: true, data: { acknowledgedCount: events.length } };
                    },
                }).publishNativeBatch,
                deleteHistory: async (_source, range) => {
                    expect(range).toEqual({ startMs: 10, endMs: 10 });
                    // Explicit deletion retires local pending before outward HTTP success.
                    expect((await store.read()).sources[0].pending).toEqual([]);
                    deletes++;
                    if (effect === 'delete_refused') throw Object.assign(new Error('Machine not found'), { response: { status: 404 } });
                    return { success: true, deletedEventCount: 1 };
                },
            });
            await collector.initialize();
            await collector.flushPending();
            if (effect === 'unavailable_pending') {
                expect((await store.read()).sources[0].pending).toEqual([]);
                expect(published).toHaveLength(1);
                expect(UsageEventIngestRequestSchema.parse(published[0])).toMatchObject({
                    subject: { kind: 'native' }, tokens: { total: 5 },
                });
                expect(demands).toBe(0);
                await collector.flushPending();
                expect(published).toHaveLength(1);
            } else if (effect === 'delete' || effect === 'delete_refused') {
                expect((await store.read()).sources[0].pending).toHaveLength(1);
                const settlement = collector.deleteHistory('root', { startMs: 10, endMs: 10 });
                if (effect === 'delete_refused') {
                    await expect(settlement).resolves.toMatchObject({
                        ok: false, errorCode: 'machine-not-found', details: { consent: 'disabled', discardedPendingCount: 1 },
                    });
                } else await expect(settlement).resolves.toEqual({ success: true, deletedEventCount: 1 });
                expect((await store.read()).sources[0].pending).toEqual([]);
                expect((await store.read()).sources[0].consented).toBe(false);
                expect(demands).toBe(0);
                expect(deletes).toBe(1);
                await collector.flushPending();
                expect(demands).toBe(0);
            } else {
                await expect(collector.setRoot('root', '\0')).rejects.toThrow();
                expect((await store.read()).sources[0]).toMatchObject({ consented: true, pending: [{ inferenceId: 'paid' }] });
                expect(demands).toBe(1);
                expect(deletes).toBe(0);
            }
            await collector.dispose();
        } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it('publishes and drains each paginated backfill page before reading the next without narrowing continuation frontiers', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-paged-backfill-'));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const baseStore = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        const pages = 7;
        const emptyPage = 2;
        const perPage = 25;
        let peakPending = 0;
        let stateWrites = 0;
        let totalPendingSaved = 0;
        let firstPublishAtPage = -1;
        const notices: Promise<UsageSourceV1['latestImport']>[] = [];
        const seenChangedFiles: Array<readonly string[] | undefined> = [];
        const coverageSent: Array<{ sequence: number; status: string }> = [];
        let loseCompletion = false;
        let wake: () => void = () => { throw new Error('No watcher attached'); };
        let publishedCount = 0;
        let pageRead = 0;
        let unreadFiles: readonly string[] | undefined = [join(directory, 'initial.jsonl')];
        const collector = createNativeUsageCollector({
            authority, storage, budgetRegistry: new ExecutionBudgetRegistry(),
            store: {
                ...baseStore,
                async save(state, changes) {
                    stateWrites++;
                    const pendingCount = state.sources.reduce((sum, src) => sum + src.pendingCount, 0);
                    totalPendingSaved += pendingCount;
                    if (pendingCount > peakPending) peakPending = pendingCount;
                    await baseStore.save(state, changes);
                },
            },
            onSourceChanged: () => { notices.push(collector.get().then(([source]) => source.latestImport)); },
            discoverSources: async () => [{
                agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                source: { kind: 'claudeProjects', root: directory }, sourceKey: directory, root: directory, supported: true,
            }],
            resolveRoot: async () => { throw new Error('unused'); },
            readAccounting: async (source, _signal, _changedIds, changedFiles) => {
                seenChangedFiles.push(changedFiles);
                const page = Number(source.cursor ?? '0');
                if (page >= pages) return { ok: true, value: { outcome: 'unchanged' } };
                pageRead = page + 1;
                // Simulate a file watcher event arriving during page 1 so continuation must ignore it.
                if (page === 0) unreadFiles = [join(directory, 'mid-backfill.jsonl')];
                const observations = Array.from({ length: page === emptyPage ? 0 : perPage }, (_, i) => ({
                    nativeSessionId: `session-${page}`,
                    inferenceId: `inf-${page}-${i}`,
                    observedAt: 1_000 + page * perPage + i,
                    observation: {
                        provider: 'claude', source: 'native', scope: 'turn_delta' as const,
                        key: `inf-${page}-${i}`, modelId: 'claude-sonnet-4-6',
                        tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
                        cost: null, contextUsedTokens: null, contextWindowTokens: null,
                    },
                }));
                return {
                    ok: true,
                    value: {
                        outcome: 'advanced',
                        observations,
                        nextCursor: String(page + 1),
                        coverage: page < pages - 1 ? { complete: false, reason: 'reading' } : { complete: true },
                    },
                };
            },
            subscribeSource: async (_source, onChange) => {
                wake = onChange;
                return {
                    readObservation: () => {
                        const files = unreadFiles;
                        unreadFiles = undefined;
                        return files ? { changedFiles: files } : {};
                    },
                    dispose() {},
                };
            },
            publishNativeBatch: async (batch, _signal, _checkpointFallback, _startIndex, fact) => {
                if (fact) {
                    const checkpoint = (await baseStore.read())?.sources[0];
                    expect(Reflect.get(checkpoint ?? {}, 'coverageSequence')).toBe(fact.sequence);
                    if (fact.status === 'complete') {
                        expect(checkpoint?.pending).toHaveLength(batch.length);
                        expect(checkpoint?.coverage?.complete).toBe(true);
                    } else expect(fact.status).toBe('partial');
                    coverageSent.push(fact);
                    if (fact.status === 'complete' && loseCompletion) {
                        return { acknowledgedCount: 0, failure: { status: 'failed' } };
                    }
                }
                if (batch.length && firstPublishAtPage < 0) firstPublishAtPage = pageRead;
                publishedCount += batch.length;
                return { acknowledgedCount: batch.length, ...(fact ? { coverageConfirmed: true as const } : {}) };
            },
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            const [source] = await collector.discover();
            stateWrites = 0;
            totalPendingSaved = 0;
            peakPending = 0;
            await collector.setConsent(source.sourceId, true);
            await collector.flushPending();
            expect(publishedCount).toBe((pages - 1) * perPage);
            expect.soft(coverageSent.map(fact => fact.status)).toEqual([
                ...Array(pages - 2).fill('partial'), 'complete',
            ]);
            expect.soft(coverageSent.at(-1)?.sequence).toBeGreaterThan(coverageSent[0]?.sequence ?? 0);
            // Consent, one capture per page, one acknowledgement per nonempty page, and import settlement.
            expect.soft(stateWrites).toBe(1 + pages + (pages - 1) + 1);
            expect(firstPublishAtPage).toBe(1);
            expect(peakPending).toBeLessThanOrEqual(perPage);
            expect(totalPendingSaved).toBeLessThanOrEqual(pages * perPage);
            expect(seenChangedFiles[0]).toEqual([join(directory, 'initial.jsonl')]);
            expect(seenChangedFiles.slice(1)).toEqual(Array(pages - 1).fill(undefined));
            const progress = await Promise.all(notices);
            expect(progress[0]).toMatchObject({ status: 'reading', sessionCount: 0 });
            expect(progress.at(-1)).toMatchObject({ status: 'complete', sessionCount: pages - 1 });
            const observedSessions = progress.map(value => value?.sessionCount ?? -1);
            expect(observedSessions).toEqual([...observedSessions].sort((a, b) => a - b));
            expect((await collector.get(source.sourceId))[0]).toMatchObject({
                status: 'ready', coverage: 'complete', pendingCount: 0,
            });
            const settledWrites = stateWrites;
            const failedFact = coverageSent.at(-1);
            const beforeReconnect = coverageSent.length;
            loseCompletion = true;
            await collector.retryPendingPublication();
            loseCompletion = false;
            await collector.retryPendingPublication();
            expect(coverageSent.slice(beforeReconnect)).toEqual([failedFact, failedFact]);
            expect(stateWrites).toBe(settledWrites);
            wake();
            await collector.flushPending();
            expect(coverageSent).toHaveLength(beforeReconnect + 2);
            expect(stateWrites).toBe(settledWrites);
            await collector.stop(source.sourceId);
            expect(coverageSent).toHaveLength(beforeReconnect + 2);
        } finally {
            await Promise.allSettled(notices);
            // Stop tells the Home in the background and then saves; the folder goes only afterwards.
            await collector.flushPending();
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
