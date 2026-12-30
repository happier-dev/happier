import { renderHook } from '@/dev/testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { TaskResourceMutateRequestV1Schema, TaskResourceV1Schema, TaskResourcesListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';

const homes = createHomeGovernanceHarness();
// HTTP, credentials, disconnected sockets and native dialogs are host boundaries.
// Executor construction, Action admission and Task storage adapters remain real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => { vi.restoreAllMocks(); await homes.reset(); });

describe('mounted host Task reads through the Account executor', () => {
    it('constructs the Account executor and retains linked Tasks across list and detail reads', async () => {
        const serverUrl = 'https://mounted-task-actions.test';
        const serverId = await homes.addHome({ name: 'Mounted Task Home', serverUrl, accountId: 'owner', currentAccount: true });
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        if (!credentials) throw new Error('Expected test Account credentials');
        await restoreConnectionToActiveServer(credentials);
        const task = TaskResourceV1Schema.parse({ ownerAccountId: 'owner', taskId: 'linked', access: 'owner',
            encryptionMode: 'plain', encryptedDataKey: null, version: 1,
            content: { t: 'plain', v: { id: 'linked', title: 'Retained Session task', done: false, createdAt: 1, updatedAt: 1,
                linkedSessions: { stopped: { title: 'Stopped Session', linkedAt: 1,
                    session: { serverId, accountId: 'owner', sessionId: 'stopped-session' } } } } } });
        homes.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: [task] }) });
        homes.answer(serverId, 'GET /v1/tasks/owner/linked', { body: task });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        const executor = createDefaultActionExecutor();
        const context = { serverId, surface: 'ui' as const, actionCaller: { kind: 'host' as const } };
        const expected = { id: 'linked', title: 'Retained Session task',
            linkedSessions: { stopped: { title: 'Stopped Session', linkedAt: 1,
                session: { serverId, accountId: 'owner', sessionId: 'stopped-session' } } } };
        const listed = await executor.execute('tasks.internal.list', {}, context);
        expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true,
            result: { status: 'ok', todos: [expected] } });
        const detail = await executor.execute('tasks.internal.read', { taskId: 'linked' }, context);
        expect(detail, JSON.stringify(detail)).toMatchObject({ ok: true,
            result: { status: 'applied', todo: expected } });
    });
});

describe('selected Task return acceptance', () => {
    it.each([
        { count: 2, mode: 'plain' }, { count: 20, mode: 'plain' },
        { count: 2, mode: 'e2ee' }, { count: 20, mode: 'e2ee' },
    ] as const)('shares one selection read for $count $mode returns and retries only a failed edition', async ({ count, mode }) => {
        const serverUrl = 'https://selected-task-returns.test';
        const accountId = 'reviewer';
        const secret = new Uint8Array(32).fill(17);
        const accountCredentials = mode === 'e2ee'
            ? { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') }
            : undefined;
        const serverId = await homes.addHome({ name: 'Selected Task Home', serverUrl, accountId, currentAccount: true,
            accountEncryptionMode: mode, credentials: accountCredentials });
        if (mode === 'e2ee') homes.answer(serverId, '/v1/account/encryption/currentness', {
            body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        });
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        if (!credentials) throw new Error('Expected test Account credentials');
        await restoreConnectionToActiveServer(credentials);

        const attempt = { sessionId: 'worker', runId: 'delivered-run' };
        const items = Array.from({ length: count === 2 ? count : count - 1 }, (_, index) => ({
            ownerAccountId: 'colleague', taskId: `task-${index}`, expectedVersion: 1, returnVersion: 1,
        }));
        // A Task id may exist under a different owner. Only the addressed one may settle.
        const privateItem = { ownerAccountId: 'another-account', taskId: 'task-0', expectedVersion: 1, returnVersion: 1 };
        const selected = count === 2 ? items : [...items, privateItem];
        const rows = new Map(await Promise.all(items.map(async ({ ownerAccountId, taskId }, index) => {
            const todo = { id: taskId, title: 'Returned work', done: false, state: 'ready_for_review',
                createdAt: 1, updatedAt: 1, settledClaim: { attempt, expectedVersion: 0 } };
            const task = { ownerAccountId, taskId, access: 'edit', encryptionMode: mode, version: index === 0 ? 2 : 1 };
            if (mode === 'plain') return [taskId, TaskResourceV1Schema.parse({
                ...task, encryptedDataKey: null, content: { t: 'plain', v: todo },
            })] as const;
            const { sync } = await import('@/sync/sync');
            const { createUiTaskResourceCrypto } = await import('@/sync/encryption/taskResourceCrypto');
            const encryption = sync.encryption;
            if (!encryption) throw new Error('Expected restored E2EE Account');
            const crypto = createUiTaskResourceCrypto(encryption, { serverId, accountId });
            const key = crypto.randomBytes(32);
            const encryptedDataKey = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'task' }), 'base64');
            return [taskId, TaskResourceV1Schema.parse({
                ...task, encryptedDataKey, content: { t: 'encrypted', k: 'task', c: await crypto.seal(todo, key) },
            })] as const;
        })));
        homes.answer(serverId, 'GET /v1/tasks', { select: (_input, request) => {
            const selection = new URL(request.url).searchParams.get('selection');
            expect(selection).not.toBeNull();
            const { tasks } = JSON.parse(selection!) as { tasks: Array<Pick<typeof privateItem, 'ownerAccountId' | 'taskId'>> };
            return { body: { selectionApplied: true, tasks: tasks.flatMap(({ ownerAccountId, taskId }) => {
                const task = rows.get(taskId);
                return task?.ownerAccountId === ownerAccountId ? [task] : [];
            }) } };
        } });
        for (const { ownerAccountId, taskId } of items) {
            homes.answer(serverId, `GET /v1/tasks/${ownerAccountId}/${taskId}`, { select: () => ({ body: rows.get(taskId) }) });
            homes.answer(serverId, `PUT /v1/tasks/${ownerAccountId}/${taskId}`, { select: input => {
                const current = rows.get(taskId)!;
                const write = TaskResourceMutateRequestV1Schema.parse(input);
                if (write.expectedVersion !== current.version) return { status: 409, body: { error: 'task_version_conflict' } };
                const updated = TaskResourceV1Schema.parse({ ...current, version: current.version + 1, content: write.content });
                rows.set(taskId, updated);
                return { body: updated };
            } });
        }
        homes.answer(serverId, 'GET /v1/tasks/another-account/task-0', { status: 404, body: { error: 'task_not_found' } });

        const hook = await renderHook(() => useMountedActionExecution(serverId));
        try {
            expect(hook.getCurrent().ready).toBe(true);
            const { binding, acceptSelectedTaskReturns: accept } = hook.getCurrent();
            if (!binding) throw new Error('Expected captured Home binding');
            const results = await accept(binding, selected);
            expect(results).toHaveLength(selected.length);
            expect(results[0]).toMatchObject({ item: items[0], result: { ok: false, errorCode: 'task_version_conflict' } });
            if (count === 20) {
                expect(results.at(-1)).toMatchObject({ item: privateItem, result: {
                    ok: true, result: { status: 'refused', reason: 'task_not_found' },
                } });
            }
            for (const [index, resolved] of results.slice(1, items.length).entries()) {
                expect(resolved).toMatchObject({ item: items[index + 1], result: { ok: true, result: { todo: {
                    id: items[index + 1]?.taskId, state: 'completed', returnAcceptances: [
                        { returnVersion: 1, attempt, acceptedBy: { kind: 'person', accountId: 'reviewer' } },
                    ],
                } } } });
            }
            const taskReads = () => homes.requests.filter(({ method, path }) => method === 'GET' && path.startsWith('/v1/tasks'));
            expect(taskReads().filter(({ path }) => path.startsWith('/v1/tasks?selection='))).toHaveLength(1);
            expect(taskReads().filter(({ path }) => path.startsWith('/v1/tasks/colleague/'))).toHaveLength(0);

            const failed = results[0]!.item;
            const retried = { ...failed, expectedVersion: 2 };
            expect(await accept(binding, [retried])).toMatchObject([{ item: retried, result: { ok: true, result: { todo: {
                state: 'completed', returnAcceptances: [{ returnVersion: 1 }],
            } } } }]);
            expect(homes.requests.filter(({ method, path }) => method === 'PUT' && path.startsWith('/v1/tasks/'))
                .map(({ path }) => path)).toEqual([...items.slice(1), failed].map(item => `/v1/tasks/${item.ownerAccountId}/${item.taskId}`));
        } finally {
            await hook.unmount();
        }
    });
});
