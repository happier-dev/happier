import { afterEach, describe, expect, it, vi } from 'vitest';
import { REQUESTER_MACHINE_NOTICE_PREFIX } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { SCM_REVIEWED_MARKS_KV_PREFIX } from '@happier-dev/protocol/scm/reviewedMarks';
import { USAGE_COACH_SUPPRESSIONS_KV_KEY } from '@happier-dev/protocol/usage/coach/coachActions';
import { buildUsageSourceDismissalsKvKey } from '@happier-dev/protocol/usage/usageSources';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => { await disposeHome?.(); disposeHome = undefined; });

type WakeHarness = {
    handleUpdate: (update: unknown) => Promise<void>;
    changesCursor: string | null;
    resumeInFlight: Promise<void> | null;
};

describe('syncEngine KV account-change wake suppression (B1 Root 2)', () => {
    it('suppresses redundant GET /v2/changes on already-pushed workspace KV updates without dropping unseen, non-workspace, or mixed wakes', async () => {
        const accountId = 'kv-wake-suppression';
        const requests: string[] = [];
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const restored = await restoreServerAccountForTest({
            serverUrl: 'https://kv-wake-suppression.test',
            accountId,
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                requests.push(path);
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (path === '/v2/cursor') return Response.json({ cursor: 5, changesFloor: 0 });
                if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 5 });
                return createEmptyAccountBootstrapHttpResponse(path, init);
            },
        });
        disposeHome = restored.dispose;
        const { sync } = await import('./syncEngine');
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const runtime = sync as unknown as WakeHarness;
        // Join the initial history acquisition before counting reads caused by a wake.
        await sync.resumeSync('manual');
        await waitForHomeGovernance(() => {
            expect(requests).toContain('/v2/changes');
            expect(runtime.changesCursor).toBe('5');
            expect(runtime.resumeInFlight).toBeNull();
        });
        const durableCursor = runtime.changesCursor;
        const wakes: unknown[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => wakes.push(event));

        try {
            requests.length = 0;

            // 1. Server pushes kv-batch-update for workspace:tabs:v1 at seq=20, followed by account-change wake at seq=20.
            await runtime.handleUpdate({
                id: 'kv-push-20', seq: 20, createdAt: 20,
                body: { t: 'kv-batch-update', changes: [{ key: 'workspace:tabs:v1', value: 'encoded', version: 2 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-20', seq: 20, createdAt: 20,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await new Promise(resolve => setTimeout(resolve, 60));
            expect(requests.filter(path => path === '/v2/changes')).toEqual([]);
            expect(wakes).toEqual([]);
            // Durable history cursor MUST NOT advance past unseen changes!
            expect(runtime.changesCursor).toBe(durableCursor);

            // 2. Unseen KV wake (seq=21 with NO prior kv-batch-update push) MUST trigger GET /v2/changes!
            await runtime.handleUpdate({
                id: 'kv-wake-21', seq: 21, createdAt: 21,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 3. Non-workspace KV batch (e.g., usage.coach or todo.index at seq=22) MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-22', seq: 22, createdAt: 22,
                body: { t: 'kv-batch-update', changes: [{ key: 'todo.index', value: 'encoded', version: 1 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-22', seq: 22, createdAt: 22,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 4. Mixed changeKinds (['kv', 'account']) at seq=23 MUST NOT be suppressed even if kv-batch-update ran at seq=23!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-23', seq: 23, createdAt: 23,
                body: { t: 'kv-batch-update', changes: [{ key: 'workspace:tabs:v1', value: 'encoded', version: 3 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-23', seq: 23, createdAt: 23,
                body: { t: 'account-change', changeKinds: ['kv', 'account'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 5. Feed-only workspace keys (usage-coach suppressions) MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-24', seq: 24, createdAt: 24,
                body: { t: 'kv-batch-update', changes: [{ key: USAGE_COACH_SUPPRESSIONS_KV_KEY, value: 'encoded', version: 1 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-24', seq: 24, createdAt: 24,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 6. Unknown future workspace:* keys MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-25', seq: 25, createdAt: 25,
                body: { t: 'kv-batch-update', changes: [{ key: 'workspace:future-key', value: 'encoded', version: 1 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-25', seq: 25, createdAt: 25,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 7. Partially malformed batch where readChanges drops an entry MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-26', seq: 26, createdAt: 26,
                body: {
                    t: 'kv-batch-update',
                    changes: [
                        { key: 'workspace:tabs:v1', value: 'encoded', version: 4 },
                        { key: USAGE_COACH_SUPPRESSIONS_KV_KEY, value: 123, version: 'bad' },
                    ],
                },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-26', seq: 26, createdAt: 26,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 8. Explicitly allow-listed push-delivered workspace KV prefixes suppress redundant GET /v2/changes.
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-27', seq: 27, createdAt: 27,
                body: {
                    t: 'kv-batch-update',
                    changes: [
                        { key: 'workspace:handoff-tabs:v1:dev-1:win-1', value: 'encoded', version: 1 },
                        { key: `${REQUESTER_MACHINE_NOTICE_PREFIX}machine-1`, value: 'encoded', version: 1 },
                        { key: `${SCM_REVIEWED_MARKS_KV_PREFIX}scope-1`, value: 'encoded', version: 1 },
                        { key: buildUsageSourceDismissalsKvKey('machine-1'), value: 'encoded', version: 1 },
                    ],
                },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-27', seq: 27, createdAt: 27,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await new Promise(resolve => setTimeout(resolve, 60));
            expect(requests.filter(path => path === '/v2/changes')).toEqual([]);
        } finally {
            unsubscribe();
        }
    });
});

it('reconciles 99, 100 and 101 Task keys with or without the value-bearing socket batch', async () => {
    const { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } = await import('@happier-dev/triage-protocol/v1');
    const { CHANGES_AFTER_CURSOR_HTTP_HEADER } = await import('@happier-dev/protocol/changes');
    const { createTodoItemV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
    const { executeInternalTaskAction } = await import('@happier-dev/protocol/todos/todoActionOperationsV1');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { registerActivePluginAccountDataChangeWatch } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
    const { createTodoAccountKvTransport } = await import('@/sync/domains/todos/todoAccountKvTransport');
    const { createServerFetchForActiveServer } = await import('@/sync/http/client');

    const accountId = 'task-kv-catch-up';
    const rows = new Map<string, { key: string; value: string; version: number }>();
    const row = (key: string, value: unknown, version: number) => ({
        key, value: Buffer.from(JSON.stringify({ t: 'plain', v: value })).toString('base64'), version,
    });
    rows.set('todo.keep', row('todo.keep', createTodoItemV1({ id: 'keep', title: 'Unchanged' }, 1), 0));
    rows.set('todo.index', row('todo.index', { undoneOrder: ['keep'], completedOrder: [] }, 0));
    let change: { kind: 'kv'; cursor: number; entityId: string; changedAt: number; hint: { keys: string[] } | { full: true } } | undefined;
    let fallbackPages = 0;
    let responseBytes = 0;
    const restored = await restoreServerAccountForTest({
        serverUrl: 'https://task-kv-catch-up.test',
        accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/cursor') return Response.json({ cursor: 5, changesFloor: 0 });
            if (path === '/v2/changes') {
                const after = Number(new Headers(init?.headers).get(CHANGES_AFTER_CURSOR_HTTP_HEADER) ?? url.searchParams.get('after') ?? 5);
                return Response.json(change && change.cursor > after
                    ? { changes: [change], nextCursor: change.cursor } : { changes: [], nextCursor: after });
            }
            if (path === '/v1/kv/bulk') {
                const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
                return Response.json({ values: keys.flatMap(key => rows.get(key) ?? []) });
            }
            if (path === '/v1/kv' && url.searchParams.get('prefix') === 'todo.') {
                fallbackPages++;
                const body = JSON.stringify({ items: [...rows.values()] });
                responseBytes += Buffer.byteLength(body);
                return new Response(body, { headers: { 'Content-Type': 'application/json' } });
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('./syncEngine');
    await sync.awaitBootstrapForegroundAcquisition();
    const runtime = sync as unknown as WakeHarness;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected restored Task Account');
    const requireCurrent = () => { if (!lifetime.isCurrent()) throw new Error('Task Account changed'); };
    const port = createTodoAccountKvTransport({ credentials: restored.credentials, request: createServerFetchForActiveServer(),
        requireCurrent, serverId: lifetime.scope.serverId });
    const readList = () => executeInternalTaskAction({ actionId: 'tasks.internal.list', input: {}, scope: lifetime.scope,
        requireCurrent, createId: () => { throw new Error('Listing Tasks cannot assign IDs'); }, port });
    const observe = vi.fn((_change: import('@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1').PluginAccountDataChangeV1 | undefined) => readList());
    const expectedOrder = ['keep'];
    const assertList = (result: Awaited<ReturnType<typeof readList>>) => {
        expect(result).toMatchObject({ status: 'ok', undoneOrder: expectedOrder,
            todos: expect.arrayContaining([expect.objectContaining({ id: 'keep', title: 'Unchanged', version: 0 })]) });
        if (result.status !== 'ok') throw new Error('Expected Task list');
        expect(result.todos.map(todo => todo.id).sort()).toEqual(expectedOrder.slice().sort());
    };
    assertList(await readList());
    const scenarios = [
        { keyCount: 101, delivered: true, demanding: false },
        ...[99, 100, 101].flatMap(keyCount => [true, false].map(delivered => ({ keyCount, delivered, demanding: true }))),
        { keyCount: 21, delivered: false, demanding: true },
        { keyCount: 251, delivered: false, demanding: true },
    ];
    for (const [index, { keyCount, delivered, demanding }] of scenarios.entries()) {
        const cursor = 20 + index;
        const tasks = Array.from({ length: keyCount - 1 }, (_, step) => {
            const id = `task-${index}-${step}`;
            expectedOrder.push(id);
            return row(`todo.${id}`, createTodoItemV1({ id, title: `Task ${step}` }, cursor), 0);
        });
        const mutations = [...tasks, row('todo.index', { undoneOrder: [...expectedOrder], completedOrder: [] }, index + 1)];
        for (const mutation of mutations) rows.set(mutation.key, mutation);
        change = { kind: 'kv', cursor, entityId: 'self', changedAt: cursor,
            hint: keyCount <= 100 ? { keys: mutations.map(mutation => mutation.key) } : { full: true } };
        const beforePages = fallbackPages;
        const beforeBytes = responseBytes;
        observe.mockClear();
        const watch = demanding ? registerActivePluginAccountDataChangeWatch({ pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
            selection: { kind: 'internalTasks' }, lifetime, onInvalidated: change => { void observe(change); } }) : undefined;
        try {
            if (delivered) await runtime.handleUpdate({ id: `batch-${cursor}`, seq: cursor, createdAt: cursor,
                body: { t: 'kv-batch-update', changes: mutations } });
            await runtime.handleUpdate({ id: `wake-${cursor}`, seq: cursor, createdAt: cursor,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] } });
            await waitForHomeGovernance(() => {
                expect(runtime.changesCursor).toBe(String(cursor));
                expect(observe).toHaveBeenCalledTimes(demanding ? 1 : 0);
            });
            if (demanding) {
                expect(observe).toHaveBeenCalledWith(keyCount <= 100
                    ? { kind: 'internalTasks', accountId, tasks: tasks.map(task => task.key.slice('todo.'.length)).sort()
                        .map(taskId => ({ ownerAccountId: accountId, taskId })) }
                    : undefined);
                assertList(await observe.mock.results[0]!.value);
                expect(fallbackPages - beforePages).toBe(1);
            } else {
                expect(fallbackPages - beforePages).toBe(0);
            }
            console.info('Task list catch-up', { keys: keyCount, delivered, demanding, fallbackPages: fallbackPages - beforePages,
                responseBytes: responseBytes - beforeBytes });
        } finally {
            watch?.dispose();
        }
    }
    assertList(await readList());
});
