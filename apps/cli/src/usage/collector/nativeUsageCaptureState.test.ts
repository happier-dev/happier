import { readFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { openProtectedSqliteDatabaseReaderSync } from '@/daemon/persistence/sqliteSync';
import type { LegacyNativeUsageCaptureState } from './nativeUsageCaptureState';
import { createNativeUsageCaptureStoreFixture as createNativeUsageCaptureStore } from './nativeUsageCaptureStore.testkit';
import { readCodexNativeAccounting } from '../../../../../packages/plugins/codex/src/agent/usage/nativeAccounting';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageNativeEventIngestBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createUsageObservationPublisher, NATIVE_USAGE_UPLOAD_WINDOW_ROWS } from '../createUsageObservationPublisher';
import { createNativeUsageCollector } from './nativeUsageCollector';
import { deriveNativeUsageAccountingIdentity, nativeUsageLinkKey } from './nativeUsageAccountingIdentity';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

const markerPublicationFailure = vi.hoisted(() => ({ path: undefined as string | undefined, renamed: false }));

vi.mock('node:fs/promises', async importOriginal => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...fs,
        async rename(...args: Parameters<typeof fs.rename>) {
            await fs.rename(...args);
            if (args[1] === markerPublicationFailure.path) markerPublicationFailure.renamed = true;
        },
        async lstat(...args: Parameters<typeof fs.lstat>) {
            if (args[0] === markerPublicationFailure.path && markerPublicationFailure.renamed) {
                markerPublicationFailure.renamed = false;
                throw Object.assign(new Error('marker verification failed after rename'), { code: 'EIO' });
            }
            return fs.lstat(...args);
        },
    };
});

describe('native accounting capture custody', () => {
    it('can retry the first save from a fresh store after its SQLite transaction rolls back', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-usage-first-save-retry-'));
        try {
            const path = join(directory, 'capture.sealed');
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const failing = createNativeUsageCaptureStore({ path, authority, storage: {
                ...storage,
                sealJson() { throw new Error('device key unavailable before first commit'); },
            } });
            const initial = await failing.load();
            const state = { ...initial, sources: [{ sourceId: 'root', sourceKey: directory,
                agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory,
                supported: true, consented: false, pendingCount: 0 }] };
            await expect(failing.save(state)).rejects.toThrow('device key unavailable before first commit');
            await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
            const rolledBack = openProtectedSqliteDatabaseReaderSync(`${path}.sqlite`);
            try {
                expect(rolledBack.prepare('SELECT name FROM sqlite_schema').all()).toEqual([]);
            } finally { rolledBack.close(); }
            const restarted = createNativeUsageCaptureStore({ path, authority, storage });
            await expect(restarted.load()).resolves.toEqual(initial);
            await restarted.save(state);
            expect(await createNativeUsageCaptureStore({ path, authority, storage }).load()).toEqual(state);
        } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it('seals the same incremental bytes for one new observation regardless of retained pending rows', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-usage-incremental-'));
        try {
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const deviceStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            let sealedBytes = 0;
            let openedPendingRowsOrLinks = 0;
            const storage = {
                ...deviceStorage,
                openJson(input: Parameters<typeof deviceStorage.openJson>[0]) {
                    const value = deviceStorage.openJson(input);
                    if (input.purpose === 'usage_accounting_capture' && value && typeof value === 'object'
                        && ('row' in value || 'key' in value)) {
                        openedPendingRowsOrLinks++;
                    }
                    return value;
                },
                sealJson(input: Parameters<typeof deviceStorage.sealJson>[0]) {
                    const ciphertext = deviceStorage.sealJson(input);
                    if (input.purpose === 'usage_accounting_capture') sealedBytes += Buffer.byteLength(ciphertext);
                    return ciphertext;
                },
            };
            const observation = (identity: string) => ({
                nativeSessionId: 'native-session', inferenceId: identity, observedAt: 10,
                observation: { provider: 'claude', source: 'native', scope: 'turn_delta', key: identity, modelId: 'model',
                    tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                    cost: null, contextUsedTokens: null, contextWindowTokens: null },
            } satisfies LegacyNativeUsageCaptureState['sources'][number]['pending'][number]);
            const appended = observation('new-observation');

            async function appendAfterReopen(count: number) {
                const path = join(directory, `capture-${count}.sealed`);
                const createStore = () => createNativeUsageCaptureStore({ path, authority, storage });
                const agent = { pluginId: 'happier.agent.claude', localId: 'claude' };
                const sourceKey = 'private-root';
                const sessionKey = deriveNativeUsageAccountingIdentity({ authority, storage, agent, sourceKey,
                    nativeSessionId: appended.nativeSessionId }).nativeSessionKey!;
                const initial = { v: 1, authority, sources: [{
                    sourceId: 'opaque-root', agent, sourceKey,
                    source: { kind: 'claudeConfig', configDir: directory }, root: directory,
                    supported: true, consented: true, cursor: 'old-cursor',
                    threadLinks: { [sessionKey]: null },
                    pending: Array.from({ length: count }, (_, index) => observation(String(index).padStart(6, '0'))),
                }] } satisfies LegacyNativeUsageCaptureState;
                await createStore().seed(initial);
                const writer = createStore();
                openedPendingRowsOrLinks = 0;
                const loaded = await writer.load();
                expect(openedPendingRowsOrLinks).toBe(0);
                const source = loaded.sources[0]!;
                expect(source.pendingCount).toBe(count);
                expect((await writer.readPendingPage(source.sourceId)).at(0)?.row).toEqual(initial.sources[0]!.pending[0]);
                source.cursor = 'new-cursor';
                source.pendingCount++;
                const externalKey = deriveNativeUsageAccountingIdentity({ authority, storage, agent: source.agent,
                    sourceKey: source.sourceKey, nativeSessionId: appended.nativeSessionId, inferenceId: appended.inferenceId }).externalKey!;
                sealedBytes = 0;
                await writer.save(loaded, { sourceId: source.sourceId, write: [{ externalKey, row: appended }] });
                const appendBytes = sealedBytes;
                expect((await createStore().read()).sources).toEqual([{ ...initial.sources[0]!, cursor: 'new-cursor',
                    pending: [...initial.sources[0]!.pending, appended] }]);
                return appendBytes;
            }

            const smallPendingAppend = await appendAfterReopen(8);
            const largePendingAppend = await appendAfterReopen(2_048);
            expect(smallPendingAppend).toBeGreaterThan(0);
            expect(largePendingAppend).toBe(smallPendingAppend);
        } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it('saves attribution before sending each page and preserves the unsent page after cancellation', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-usage-page-custody-'));
        const path = join(directory, 'capture.sealed');
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const source = { kind: 'codexHome', home: 'user', homePath: directory } as const;
        const rowCount = NATIVE_USAGE_UPLOAD_WINDOW_ROWS + 2;
        const observations = Array.from({ length: rowCount }, (_, observedAt) => ({
            nativeSessionId: observedAt === 0 ? 'first-page-only' : 'shared-across-pages', inferenceId: `row-${observedAt}`, observedAt,
            project: { rootPath: directory },
            observation: { provider: 'codex', source: 'native', scope: 'turn_delta' as const,
                key: `row-${observedAt}`, modelId: 'model',
                tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 2 },
                cost: null, contextUsedTokens: null, contextWindowTokens: null },
        }));
        const createStore = () => createNativeUsageCaptureStore({ path, authority, storage });
        const store = createStore();
        const linkKeys = observations.slice(0, 2).map(row => deriveNativeUsageAccountingIdentity({ authority, storage,
            agent, sourceKey: directory, nativeSessionId: row.nativeSessionId }).nativeSessionKey!);
        let sends = 0;
        let cancel: Promise<void> | undefined;
        const storedDuringSend: Array<{ count: number; projectKey?: string; links: string[] }> = [];
        const collector = createNativeUsageCollector({
            authority, storage, store, budgetRegistry: new ExecutionBudgetRegistry(),
            discoverSources: async () => [],
            resolveRoot: async () => { throw new Error('No root edit requested'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async () => ({ dispose() {} }),
            beginProjectResolution: () => ({ page: () => async () => ({ projectKey: 'resolved-project' }) }),
            nativeSessionLinks: {
                waitForBackfill: async () => true,
                resolve: async (_source, threads) => ({ failed: false, claims: new Map([...threads].map(([key, thread]) => [key, {
                    sessionId: thread.nativeSessionId, externalIdentityTag: `direct:v1:${'a'.repeat(64)}`,
                }])) }),
            },
            publishNativeBatch: createUsageObservationPublisher({
                token: 'synthetic-token', apiServerUrl: 'https://capture.test', emitUsageEvent: () => null,
                async postJson({ body }) {
                    const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                    if (!events.length) return { ok: true, data: { acknowledgedCount: 0 } };
                    sends++;
                    const reopened = createStore();
                    const [visible] = (await reopened.load()).sources;
                    const [firstPending] = await reopened.readPendingPage(visible!.sourceId);
                    const links = await reopened.findLinks(visible!.sourceId, linkKeys);
                    storedDuringSend.push({ count: visible!.pendingCount, projectKey: firstPending?.row.projectKey,
                        links: [...links.values()].map(value => value!.sessionId) });
                    if (sends === 2) {
                        cancel = collector.dispose();
                        throw new Error('Cancelled transport');
                    }
                    return { ok: true, data: { acknowledgedCount: events.length } };
                },
            }).publishNativeBatch,
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await store.seed({ v: 1, authority, sources: [{
                sourceId: 'codex-root', sourceKey: directory, agent, source, root: directory, supported: true,
                consented: true, pending: observations,
            }] });
            await collector.initialize();
            await collector.flushPending();
            await cancel;
            expect(storedDuringSend).toEqual([
                { count: rowCount, projectKey: 'resolved-project', links: ['first-page-only', 'shared-across-pages'] },
                { count: 2, projectKey: 'resolved-project', links: ['shared-across-pages'] },
            ]);
            expect((await createStore().read()).sources[0]!.pending.map(row => row.observedAt))
                .toEqual([NATIVE_USAGE_UPLOAD_WINDOW_ROWS, NATIVE_USAGE_UPLOAD_WINDOW_ROWS + 1]);
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('opens no waiting row while Session identities are not ready, however often the history changes', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-usage-waiting-'));
        const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const store = createNativeUsageCaptureStore({ path: join(directory, 'capture.sealed'), authority, storage });
        let opened = 0;
        let ready = false;
        let changed!: () => void;
        const sent: number[] = [];
        const collector = createNativeUsageCollector({
            authority, storage, budgetRegistry: new ExecutionBudgetRegistry(),
            store: { ...store, async readPendingPage(sourceId, after) {
                const page = await store.readPendingPage(sourceId, after);
                opened += page.length;
                return page;
            } },
            discoverSources: async () => [],
            resolveRoot: async () => { throw new Error('No root edit requested'); },
            readAccounting: async () => ({ ok: true, value: { outcome: 'unchanged' } }),
            subscribeSource: async (_source, onChange) => { changed = () => onChange(); return { dispose() {} }; },
            nativeSessionLinks: {
                waitForBackfill: async () => ready,
                resolve: async (_source, threads) => ({ failed: false, claims: new Map([...threads.keys()].map(key => [key, null])) }),
            },
            publishNativeBatch: async rows => { sent.push(rows.length); return { acknowledgedCount: rows.length }; },
            deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
        });
        try {
            await store.seed({ v: 1, authority, sources: [{
                sourceId: 'root', sourceKey: directory, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                source: { kind: 'codexHome', home: 'user', homePath: directory }, root: directory, supported: true, consented: true,
                pending: Array.from({ length: NATIVE_USAGE_UPLOAD_WINDOW_ROWS }, (_, observedAt) => ({
                    nativeSessionId: 'conversation', inferenceId: `row-${observedAt}`, observedAt,
                    observation: { provider: 'codex', source: 'native', scope: 'turn_delta' as const,
                        key: `row-${observedAt}`, modelId: 'model',
                        tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 2 },
                        cost: null, contextUsedTokens: null, contextWindowTokens: null },
                })),
            }] });
            await collector.initialize();
            for (let change = 0; change < 5; change++) {
                changed();
                await collector.flushPending();
            }
            expect(opened).toBe(0);
            expect((await collector.get('root'))[0]).toMatchObject({
                errorCode: 'native_session_link_backfill_unavailable', pendingCount: NATIVE_USAGE_UPLOAD_WINDOW_ROWS });

            ready = true;
            await collector.retryPendingPublication();
            await collector.flushPending();
            expect(sent.reduce((total, count) => total + count, 0)).toBe(NATIVE_USAGE_UPLOAD_WINDOW_ROWS);
            expect((await collector.get('root'))[0]).toMatchObject({ status: 'ready', pendingCount: 0 });
        } finally {
            await collector.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('persists priced Codex reader observations and replays one ingest from the retained cursor', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-codex-priced-custody-'));
        try {
            const sessions = join(directory, 'sessions');
            await mkdir(sessions);
            await writeFile(join(sessions, 'rollout.jsonl'), JSON.stringify({
                type: 'token_usage_record', timestamp: '2026-10-31T00:00:00.000Z',
                payload: { thread_id: 'native-codex', response_id: 'priced-response', model: 'gpt-5',
                    usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 3,
                            reasoning_output_tokens: 2, cache_write_input_tokens: 0 } },
            }) + '\n');
            const source = { kind: 'codexHome', home: 'user', homePath: directory } as const;
            const request = { source, signal: new AbortController().signal,
                exec: createUnavailablePluginServices().exec,
                managedEndpointRead: async () => { throw new Error('File-backed fixture'); },
                ripgrep: { run: async () => { throw new Error('File-backed accounting has no content search'); } },
            };
            const result = await readCodexNativeAccounting(request, source, { CODEX_HOME: directory });
            if (!result.ok || result.value.outcome !== 'advanced') throw new Error('Expected priced native accounting');
            const read = result.value;
            expect(read.observations).toHaveLength(1);
            const observedCost = read.observations[0]!.observation.cost;
            expect(observedCost?.estimatedUsd).toBeGreaterThan(0);
            expect(observedCost?.breakdown?.cacheSavingsUsd).toBeGreaterThan(0);
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const path = join(directory, 'capture.sealed');
            const state = { v: 1, authority, sources: [{
                sourceId: 'codex-root', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                source, sourceKey: 'native-root', root: sessions, supported: true, consented: true,
                cursor: read.nextCursor, pending: [...read.observations],
            }] } satisfies LegacyNativeUsageCaptureState;
            await createNativeUsageCaptureStore({ path, authority, storage }).seed(state);
            const retained = await createNativeUsageCaptureStore({ path, authority, storage }).read();
            expect(retained.sources[0]!.pending[0]!.observation.cost).toEqual(JSON.parse(JSON.stringify(observedCost)));
            expect(await readCodexNativeAccounting({ ...request, cursor: retained.sources[0]!.cursor }, source,
                { CODEX_HOME: directory })).toEqual({ ok: true, value: { outcome: 'unchanged' } });
            const posted: unknown[] = [];
            const store = createNativeUsageCaptureStore({ path, authority, storage });
            const collector = createNativeUsageCollector({ authority, storage, store,
                budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [],
                resolveRoot: async () => { throw new Error('No root edit requested'); },
                readAccounting: (captured, signal) => readCodexNativeAccounting({ ...request, cursor: captured.cursor, signal }, source, { CODEX_HOME: directory }),
                // Only the OS watcher and HTTP boundary are substituted.
                subscribeSource: async () => ({ dispose() {} }),
                publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'synthetic-token', apiServerUrl: 'https://capture.test',
                    postJson: async request => {
                        if (request.path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                            const { events } = UsageNativeEventIngestBatchRequestSchema.parse(request.body);
                            expect(events).toHaveLength(0);
                            return { ok: true, data: { acknowledgedCount: 0 } };
                        }
                        expect((await store.read()).sources[0]!.pending).toHaveLength(1);
                        posted.push(request.body);
                        return { ok: true };
                    },
                }).publishNativeBatch,
                deleteHistory: async () => { throw new Error('No deletion requested'); },
            });
            try {
                await collector.initialize();
                await collector.flushPending();
                expect(posted).toHaveLength(1);
                expect(UsageEventIngestRequestSchema.parse(posted[0])).toMatchObject({ subject: { kind: 'native' },
                    tokens: read.observations[0]!.observation.tokens, cost: JSON.parse(JSON.stringify(observedCost)) });
                expect((await store.read()).sources[0]!.pending).toHaveLength(0);
                await collector.flushPending();
                expect(posted).toHaveLength(1);
            } finally { await collector.dispose(); }

        } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it('replays the same Codex event and cumulative checkpoint after local custody is removed', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-codex-priced-custody-'));
        try {
            const sessions = join(directory, 'sessions');
            await mkdir(sessions);
            await writeFile(join(sessions, 'rollout.jsonl'), [
                { type: 'session_meta', payload: { id: 'native-codex' } },
                { type: 'token_usage_record', timestamp: '2026-10-31T00:00:00.000Z',
                    payload: { thread_id: 'native-codex', response_id: 'priced-response', model: 'gpt-5',
                        usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 3,
                            reasoning_output_tokens: 2, cache_write_input_tokens: 0 } } },
                { type: 'event_msg', timestamp: '2026-10-31T00:01:00.000Z',
                    payload: { type: 'token_count', info: { total_token_usage: {
                        input_tokens: 20, output_tokens: 10, cached_input_tokens: 3, reasoning_output_tokens: 2, total_tokens: 30,
                    } } } },
            ].map(row => JSON.stringify(row)).join('\n') + '\n');
            const source = { kind: 'codexHome', home: 'user', homePath: directory } as const;
            const request = { source, signal: new AbortController().signal,
                exec: createUnavailablePluginServices().exec,
                managedEndpointRead: async () => { throw new Error('File-backed fixture'); },
                ripgrep: { run: async () => { throw new Error('File-backed accounting has no content search'); } },
            };
            const result = await readCodexNativeAccounting(request, source, { CODEX_HOME: directory });
            if (!result.ok || result.value.outcome !== 'advanced') throw new Error('Expected priced native accounting');
            const read = result.value;
            expect(read.observations.map(row => row.observation.scope)).toEqual(['turn_delta', 'session_cumulative']);
            const observedCost = read.observations[0]!.observation.cost;
            expect(observedCost?.estimatedUsd).toBeGreaterThan(0);
            expect(observedCost?.breakdown?.cacheSavingsUsd).toBeGreaterThan(0);
            const keyPath = join(directory, 'device.key');
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: keyPath });
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const path = join(directory, 'capture.sealed');
            const descriptor = {
                agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                source, sourceKey: 'native-root', root: sessions, supported: true,
            } as const;
            const state = { v: 1, authority, sources: [{
                ...descriptor, sourceId: deriveNativeUsageAccountingIdentity({ ...descriptor, authority, storage }).sourceRootKey,
                consented: true,
                cursor: read.nextCursor, pending: [...read.observations],
            }] } satisfies LegacyNativeUsageCaptureState;
            await createNativeUsageCaptureStore({ path, authority, storage }).seed(state);
            const retained = await createNativeUsageCaptureStore({ path, authority, storage }).read();
            expect(retained.sources[0]!.pending[0]!.observation.cost).toEqual(JSON.parse(JSON.stringify(observedCost)));
            expect(await readCodexNativeAccounting({ ...request, cursor: retained.sources[0]!.cursor }, source,
                { CODEX_HOME: directory })).toEqual({ ok: true, value: { outcome: 'unchanged' } });
            const posted: Array<ReturnType<typeof UsageEventIngestRequestSchema.parse>> = [];
            const makeCollector = (storage: Awaited<ReturnType<typeof readOrCreateDeviceLocalSecretStorage>>) => {
                const store = createNativeUsageCaptureStore({ path, authority, storage });
                const collector = createNativeUsageCollector({ authority, storage, store,
                    budgetRegistry: new ExecutionBudgetRegistry(),
                    discoverSources: async () => [descriptor],
                    resolveRoot: async () => { throw new Error('No root edit requested'); },
                    readAccounting: (captured, signal) => readCodexNativeAccounting({ ...request, cursor: captured.cursor, signal }, source, { CODEX_HOME: directory }),
                    // Only the OS watcher and HTTP boundary are substituted.
                    subscribeSource: async () => ({ dispose() {} }),
                    publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'synthetic-token', apiServerUrl: 'https://capture.test',
                        postJson: async request => {
                            if (request.path === USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                                const { events } = UsageNativeEventIngestBatchRequestSchema.parse(request.body);
                                if (events.length) expect((await store.read()).sources[0]!.pending).toHaveLength(2);
                                posted.push(...events.map(event => UsageEventIngestRequestSchema.parse(event)));
                                return { ok: true, data: { acknowledgedCount: events.length } };
                            }
                            expect((await store.read()).sources[0]!.pending).toHaveLength(2);
                            posted.push(UsageEventIngestRequestSchema.parse(request.body));
                            return { ok: true };
                        },
                    }).publishNativeBatch,
                    deleteHistory: async () => { throw new Error('No deletion requested'); },
                });
                return { store, collector };
            };
            const { store, collector } = makeCollector(storage);
            try {
                await collector.initialize();
                await collector.flushPending();
                expect(posted).toHaveLength(2);
                expect(posted[0]).toMatchObject({ subject: { kind: 'native' },
                    tokens: read.observations[0]!.observation.tokens, cost: JSON.parse(JSON.stringify(observedCost)) });
                expect((await store.read()).sources[0]!.pending).toHaveLength(0);
                await collector.flushPending();
                expect(posted).toHaveLength(2);
            } finally { await collector.dispose(); }

            await rm(path);
            await rm(`${path}.sqlite`);
            const fresh = makeCollector(await readOrCreateDeviceLocalSecretStorage({ path: keyPath }));
            try {
                const [source] = await fresh.collector.discover();
                expect(source?.consent).toBe('disabled');
                await fresh.collector.setConsent(source!.sourceId, true);
                await fresh.collector.flushPending();
                const persistedIdentity = ({ subject, externalKey, scope, observedAt, tokens }: typeof posted[number]) =>
                    ({ subject, externalKey, scope, observedAt, tokens });
                expect(posted.slice(2).map(persistedIdentity)).toEqual(posted.slice(0, 2).map(persistedIdentity));
                expect((await fresh.store.read()).sources[0]!.pending).toHaveLength(0);
            } finally { await fresh.collector.dispose(); }
        } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it('saves new rows at once, but how far a running source was read only every ten minutes and when it stops', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-codex-read-position-'));
        const clock = vi.spyOn(performance, 'now');
        try {
            const sessions = join(directory, 'sessions');
            const log = join(sessions, 'rollout.jsonl');
            await mkdir(sessions);
            let replies = 0;
            const reply = () => appendFile(log, JSON.stringify({ type: 'token_usage_record', timestamp: '2026-10-31T00:00:00.000Z',
                payload: { thread_id: 'native-codex', response_id: `reply-${++replies}`, model: 'gpt-5',
                    usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 3, reasoning_output_tokens: 2, cache_write_input_tokens: 0 } } }) + '\n');
            const source = { kind: 'codexHome', home: 'user', homePath: directory } as const;
            const request = { source, exec: createUnavailablePluginServices().exec,
                managedEndpointRead: async () => { throw new Error('File-backed fixture'); },
                ripgrep: { run: async () => { throw new Error('File-backed accounting has no content search'); } },
            };
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const path = join(directory, 'capture.sealed');
            const accepted: string[] = [];
            let reachable = true;
            const start = async () => {
                let onChange = () => {};
                const collector = createNativeUsageCollector({ authority, storage, store: createNativeUsageCaptureStore({ path, authority, storage }),
                    budgetRegistry: new ExecutionBudgetRegistry(),
                    discoverSources: async () => [{ agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, source, sourceKey: 'native-root', root: sessions, supported: true }],
                    resolveRoot: async () => { throw new Error('No root edit requested'); },
                    readAccounting: (captured, signal) => readCodexNativeAccounting({ ...request, cursor: captured.cursor, signal }, source, { CODEX_HOME: directory }),
                    // Only the OS watcher, the clock and the HTTP boundary are substituted.
                    subscribeSource: async (_source, changed) => { onChange = changed; return { dispose() {} }; },
                    publishNativeBatch: createUsageObservationPublisher({ emitUsageEvent: () => null, token: 'synthetic-token', apiServerUrl: 'https://capture.test',
                        postJson: async ({ body }) => {
                            if (!reachable) throw Object.assign(new Error('Unavailable'), { response: { status: 503 } });
                            const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
                            accepted.push(...events.map(event => UsageEventIngestRequestSchema.parse(event).externalKey!));
                            return { ok: true, data: { acknowledgedCount: events.length } };
                        },
                    }).publishNativeBatch,
                    deleteHistory: async () => { throw new Error('No deletion requested'); },
                });
                await collector.initialize();
                await collector.flushPending();
                return { ...collector, async writeReply() { await reply(); onChange(); await collector.flushPending(); } };
            };
            /** What a daemon would find that starts now. */
            const saved = async () => {
                const { cursor, pendingCount, consented } = (await createNativeUsageCaptureStore({ path, authority, storage }).load()).sources[0]!;
                return { cursor, pendingCount, consented };
            };

            await reply();
            const crashed = await start();
            const [{ sourceId }] = await crashed.discover();
            await crashed.setConsent(sourceId, true);
            await crashed.flushPending();
            const imported = await saved();
            expect(imported).toEqual({ cursor: expect.any(String), pendingCount: 0, consented: true });

            await crashed.writeReply();
            expect(await saved()).toEqual(imported);
            reachable = false;
            await crashed.writeReply();
            expect(await saved()).toEqual({ ...imported, pendingCount: 1 });
            expect(new Set(accepted).size).toBe(2);

            // This daemon is gone without a word. The next one sends the waiting row and then reads both again.
            reachable = true;
            const next = await start();
            expect((await next.get(sourceId))[0]).toMatchObject({ pendingCount: 0, status: 'ready' });
            expect(accepted).toHaveLength(5);
            expect(new Set(accepted).size).toBe(3);

            let now = performance.now() + 600_000;
            clock.mockImplementation(() => now);
            await next.writeReply();
            const tenMinutesLater = await saved();
            expect(tenMinutesLater.cursor).not.toBe(imported.cursor);

            await next.writeReply();
            expect(await saved()).toEqual(tenMinutesLater);
            now += 600_001;
            // The Agent is quiet. A reconnect to the Home is enough to save it.
            await next.retryPendingPublication();
            const quiet = await saved();
            expect(quiet.cursor).not.toBe(tenMinutesLater.cursor);

            await next.writeReply();
            expect(await saved()).toEqual(quiet);
            await next.dispose();
            const ended = await saved();
            expect(ended.cursor).not.toBe(quiet.cursor);

            const last = await start();
            await last.writeReply();
            await last.writeReply();
            const running = await saved();
            await last.stop(sourceId);
            const stopped = await saved();
            expect(stopped).toEqual({ cursor: expect.any(String), pendingCount: 0, consented: false });
            expect(stopped.cursor).not.toBe(running.cursor);
            expect(accepted).toHaveLength(replies + 2);
            await last.dispose();
            await crashed.dispose();
        } finally {
            clock.mockRestore();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('retains normalized pending and its cursor across restart using device-only custody', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-native-usage-custody-'));
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const authority = { serverId: 'home', accountId: 'plain-account', machineId: 'machine' };
            const path = join(directory, 'capture.sealed');
            const store = createNativeUsageCaptureStore({ path, authority, storage });
            const projectId = '-Users-fixture-private-usage-project';
            const agent = { pluginId: 'happier.agent.claude', localId: 'claude' };
            const sourceKey = 'private-root';
            const nativeSessionId = 'native-session';
            const sessionKey = deriveNativeUsageAccountingIdentity({ authority, storage, agent, sourceKey, nativeSessionId }).nativeSessionKey!;
            const linkKey = nativeUsageLinkKey(sessionKey, { projectId });
            const state = { v: 1, authority, sources: [{
                sourceId: 'opaque-root', agent,
                threadLinks: { [linkKey]: null },
                source: { kind: 'claudeConfig', configDir: directory }, sourceKey, root: directory,
                supported: true, consented: true, cursor: 'completed-record-1', pending: [{
                    nativeSessionId, observedAt: 10, sessionSourceFields: { projectId },
                    observation: { provider: 'claude', source: 'native', scope: 'turn_delta', key: 'inference', modelId: 'model',
                        tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 5 },
                        cost: null, contextUsedTokens: null, contextWindowTokens: null },
                }],
            }] } satisfies LegacyNativeUsageCaptureState;
            const retainedState = { ...state, retiredCaptureMode: 'native', authority: { ...authority, retiredAuthority: true },
                sources: state.sources.map(source => ({ ...source, retiredSource: true,
                    agent: { ...source.agent, retiredAgent: true }, source: { ...source.source, retiredRoot: true },
                    pending: source.pending.map(pending => ({ ...pending, retiredPending: true,
                        observation: { ...pending.observation, retiredObservation: true,
                            tokens: { ...pending.observation.tokens, retiredTokens: 1 } } })) })) };
            const legacyBytes = storage.sealJson({ purpose: 'usage_accounting_capture', value: retainedState });
            await writeFile(path, legacyBytes, { mode: 0o600 });
            const blockedWrite = createNativeUsageCaptureStore({ path, authority, storage: {
                ...storage,
                sealJson(input) {
                    const value = input.value;
                    if (input.purpose === 'usage_accounting_capture' && value && typeof value === 'object' && 'row' in value) {
                        throw new Error('device storage failed before commit');
                    }
                    return storage.sealJson(input);
                },
            } });
            await expect(blockedWrite.load()).rejects.toThrow('device storage failed before commit');
            expect(await readFile(path, 'utf8')).toBe(legacyBytes);
            const interrupted = createNativeUsageCaptureStore({ path, authority, storage: {
                ...storage,
                openJson(input) {
                    const value = storage.openJson(input);
                    if (value && typeof value === 'object' && 'v' in value && value.v === 2) {
                        // A second SQLite connection only sees the imported pending row after commit.
                        const committed = openProtectedSqliteDatabaseReaderSync(`${path}.sqlite`);
                        try {
                            expect(committed.prepare('SELECT COUNT(*) AS count FROM capture_pending').get())
                                .toMatchObject({ count: 1 });
                        } finally { committed.close(); }
                        expect(readFileSync(path, 'utf8')).toBe(legacyBytes);
                        throw new Error('device key unavailable during reopen');
                    }
                    return value;
                },
            } });
            await expect(interrupted.load()).rejects.toThrow('device key unavailable during reopen');
            expect(await readFile(path, 'utf8')).toBe(legacyBytes);
            markerPublicationFailure.path = path;
            try {
                await expect(store.load()).rejects.toThrow('marker verification failed after rename');
                await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
                await expect(createNativeUsageCaptureStore({ path, storage, authority: { ...authority, accountId: 'other' } }).load())
                    .rejects.toThrow(/authority/);
                await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
            } finally {
                markerPublicationFailure.path = undefined;
                markerPublicationFailure.renamed = false;
            }
            const restarted = createNativeUsageCaptureStore({ path, authority, storage });
            // Provider-native source JSON is opaque custody, unlike the typed capture fields.
            const openedState = { ...state, sources: state.sources.map(source => ({ ...source,
                source: { ...source.source, retiredRoot: true } })) };
            expect(await restarted.read()).toEqual(openedState);
            expect(await store.read()).toEqual(openedState);
            const retainedBytes = await readFile(path, 'utf8');
            expect(retainedBytes).not.toEqual(legacyBytes);
            expect(retainedBytes).not.toContain('native-session');
            expect(retainedBytes).not.toContain(directory);
            const rowFile = await readFile(`${path}.sqlite`);
            expect(rowFile.includes('native-session')).toBe(false);
            expect(rowFile.includes(directory)).toBe(false);
            expect(rowFile.includes(projectId)).toBe(false);
            const metadata = await restarted.load();
            const sourceAfterMigration = metadata.sources[0]!;
            const pending = await restarted.readPendingPage(sourceAfterMigration.sourceId);
            const invalidObservation = { ...pending[0]!.row, observedAt: -1 };
            const changed = { ...metadata, sources: [{ ...sourceAfterMigration, cursor: 'unsaved-cursor', pendingCount: 2 }] };
            await expect(restarted.save(changed, { sourceId: sourceAfterMigration.sourceId,
                write: [{ externalKey: null, row: invalidObservation }] })).rejects.toThrow();
            expect(await store.read()).toEqual(openedState);
            await restarted.save({ ...metadata, sources: [{ ...sourceAfterMigration, pendingCount: 0 }] },
                { sourceId: sourceAfterMigration.sourceId, remove: new Set(pending.map(entry => entry.ordinal)) });
            const { threadLinks: _links, ...sourceAfterDrain } = openedState.sources[0]!;
            expect(await store.read()).toEqual({ ...openedState,
                sources: [{ ...sourceAfterDrain, pending: [] }] });
            await expect(createNativeUsageCaptureStore({ path, storage, authority: { ...authority, accountId: 'other' } }).load())
                .rejects.toThrow(/authority/);
            await writeFile(path, 'corrupt-custody', { mode: 0o600 });
            await expect(restarted.load()).rejects.toThrow();
        } finally { await rm(directory, { recursive: true, force: true }); }
    });
});
