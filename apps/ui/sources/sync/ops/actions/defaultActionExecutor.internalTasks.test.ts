import { renderHook } from '@/dev/testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { NotificationsNotifyMeInputV1Schema } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { TaskResourceMutateRequestV1Schema, TaskResourceSelectionV1Schema, TaskResourceV1Schema, TaskResourcesListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';

import { digestTodoWorkerSessionIdV1, TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectLegacySessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { encodeV2SessionListCursorV1 } from '@happier-dev/protocol/sessions/listing/cursor';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { V2SessionListRowSchema } from '@happier-dev/protocol/sessions/control/contract';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { SessionPendingMessageComposerAdmissionPrepareRequestV1Schema } from '@happier-dev/protocol/sessions/userMessageRpc';

import { createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';

const homes = createHomeGovernanceHarness();
const sessionRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')>(),
    sessionRpcWithServerAccountScope: sessionRpc,
}));
// HTTP, credentials, disconnected sockets and native dialogs are host boundaries.
// Executor construction, Action admission and Task storage adapters remain real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
installHomeGovernanceBoundaries({ ...homes, request: createSessionReadBatchFetchBoundary(homes.request) });
installDisconnectedServerSocketBoundary();
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { enqueuePendingMessageV2 } = await import('@/sync/engine/pending/pendingQueueV2');
const { findPendingOutboxMessage } = await import('@/sync/domains/state/pendingOutboxPersistence');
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

async function spendingHome(withLead = false, response: 'pause' | 'tell' | 'ask' = 'pause', formerWorker?: string, leadHistory?: Record<string, unknown>, pieceHistory: Record<string, unknown> = {}) {
    const serverUrl = 'https://task-spending.test';
    const serverId = await homes.addHome({ name: 'Task Spending Home', serverUrl, accountId: 'owner', serverIdentityId: 'srv_task_spending', currentAccount: true });
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Expected test Account credentials');
    await restoreConnectionToActiveServer(credentials);
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = captureActiveServerAccountScopeLifetime()?.scope;
    if (!scope) throw new Error('Expected the mounted Task Account');
    function task(id: string, fields: Record<string, unknown>) {
        return TaskResourceV1Schema.parse({ ownerAccountId: 'owner', taskId: id, access: 'owner', encryptionMode: 'plain',
            encryptedDataKey: null, version: 1,
            content: { t: 'plain', v: { id, title: id, done: false, createdAt: 1, updatedAt: 1, ...fields } } });
    }
    let job = task('job', { group: true, ...(withLead ? {
        createdBy: 'owner',
        planOrigin: { sessionId: 'original-lead', source: { kind: 'message', id: 'plan' }, digest: 'saved-plan' },
    } : {}), ...leadHistory, workSpendingLimit: {
        amount: '10', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response,
    } });
    const piece = task('piece', { parentId: 'job',
        ...(formerWorker ? { formerWorkers: [digestTodoWorkerSessionIdV1(formerWorker)] } : {}),
        linkedSessions: { report: { title: 'Report', linkedAt: 1,
        session: { ...scope, sessionId: 'report' } } }, ...pieceHistory });
    homes.answer(serverId, 'GET /v1/tasks', { select: (_input, { url }) => {
        const rawSelection = new URL(url).searchParams.get('selection');
        if (rawSelection === null) return { body: TaskResourcesListResponseV1Schema.parse({ tasks: [job, piece] }) };
        const selection = TaskResourceSelectionV1Schema.parse(JSON.parse(rawSelection));
        const tasks = [job, piece].filter(task => selection.tasks.some(address =>
            address.ownerAccountId === task.ownerAccountId && address.taskId === task.taskId));
        return { body: TaskResourcesListResponseV1Schema.parse({ tasks, selectionApplied: true }) };
    } });
    homes.answer(serverId, 'GET /v1/tasks/owner/job', { select: () => ({ body: job }) });
    homes.answer(serverId, 'GET /v1/tasks/owner/piece', { body: piece });
    homes.answer(serverId, 'PUT /v1/tasks/owner/job', { select: input => {
        const mutation = TaskResourceMutateRequestV1Schema.parse(input);
        if (mutation.expectedVersion !== job.version) return { status: 409, body: { error: 'version_conflict' } };
        job = TaskResourceV1Schema.parse({ ...job, content: mutation.content, version: job.version + 1 });
        return { body: job };
    } });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    let rankedSessions = formerWorker ? [formerWorker, 'report'] : [];
    let incompleteRanking = false;
    let tokensFor = (_ids: readonly string[]) => 5;
    const totals = (tokens: number) => ({ eventCount: 1,
        tokens: { input: tokens, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: tokens },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } });
    homes.answer(serverId, 'POST /v2/usage/query', { select: input => {
        const query = UsageAnalyticsQueryRequestSchema.parse(input);
        const tokens = tokensFor(query.filters?.sessionIds ?? []);
        const ranked = query.breakdowns?.includes('session')
            ? rankedSessions.map(key => ({ key, ...totals(tokensFor([key])) })) : undefined;
        return { body: UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: totals(tokens),
            ...(ranked ? { breakdowns: { session: ranked } } : {}),
            coverage: { status: ranked && incompleteRanking ? 'partial' : 'complete',
                reasons: ranked && incompleteRanking ? ['missing_baseline'] : [], missingDimensions: [],
                ranked: ranked ? [{ dimension: 'session', complete: true, totalEntries: ranked.length, returnedEntries: ranked.length }] : [],
                range: { ...query.dateRange, complete: true }, sources: [] },
        }) };
    } });
    return { serverId, setTokens: (next: number) => { tokensFor = () => next; },
        setSessionTokens: (usage: Record<string, number>, { incomplete = false, foreign = [] }: {
            incomplete?: boolean; foreign?: string[];
        } = {}) => {
            tokensFor = ids => ids.reduce((total, id) => total + (usage[id] ?? 0), 0);
            rankedSessions = Object.keys(usage).filter(id => !foreign.includes(id));
            incompleteRanking = incomplete;
        } };
}

const usageBatches = () => homes.requests.filter(({ path }) => path.split('?')[0] === '/v2/usage/query-batch');
const readySelection = { admitStarts: [{ taskId: 'piece' }] };
const readyPiece = { id: 'piece', readiness: { ready: true } };
const heldPiece = { id: 'piece', readiness: { ready: false, reason: 'on_hold' } };

async function dispatchFromTriage(executor: ReturnType<typeof createDefaultActionExecutor>, serverId: string) {
    const { dispatchPluginSurfaceAction } = await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const actionAccountLifetime = captureActiveServerAccountScopeLifetime();
    if (!actionAccountLifetime) throw new Error('Expected a current mounted Account');
    const pluginId = 'happier.triage';
    const contributionLocalId = 'triage';
    return dispatchPluginSurfaceAction({ action: 'tasks.internal.list', input: readySelection,
        callerPluginId: pluginId, callerContributionLocalId: contributionLocalId,
        callerBinding: { pluginId, contributionLocalId, occurrenceId: 'mounted-triage' },
        activeMountedUi: true, actionAccountLifetime, callerPageOrigin: { kind: 'account' },
        hostAction: { execute: executor.execute, context: { serverId, surface: 'ui', actionCaller: { kind: 'host' } } },
    });
}

it('holds over-limit work when Ready dispatches from a mounted Triage page', async () => {
    const { serverId, setTokens } = await spendingHome();
    setTokens(15);
    const executor = createDefaultActionExecutor();
    const listed = await dispatchFromTriage(executor, serverId);
    expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true,
        result: { status: 'ok', todos: expect.arrayContaining([expect.objectContaining({ ...heldPiece, readiness: expect.objectContaining(heldPiece.readiness) })]) } });
    await expect(executor.execute('tasks.internal.read', { taskId: 'job' }, { serverId, surface: 'ui', actionCaller: { kind: 'host' } }))
        .resolves.toMatchObject({ ok: true, result: { status: 'applied', todo: { hold: { at: expect.any(Number) } } } });
});

it.each([
    { response: 'tell', entry: 'App' },
    { response: 'ask', entry: 'App' },
    { response: 'tell', entry: 'Triage' },
    { response: 'ask', entry: 'Triage' },
] as const)('delivers the spending $response notice from $entry', async ({ response, entry }) => {
    const { serverId, setTokens } = await spendingHome(false, response);
    const serverIdentityId = 'srv_task_spending';
    const accountId = 'owner';
    const machine = createMachineFixture({ id: 'notice-machine', activeAt: Date.now(), storageMode: 'plain',
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
    await publishMachineInventoryForTest({ serverId, accountId }, [machine]);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(5));
    const installationId = 'notice-installation';
    const machineRow = { ...createPlainMachineRowFixture({ id: machine.id, accountId, machine }), installationId,
        installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), revokedAt: null, replacedByMachineId: null,
        dataEncryptionKey: null, runnerContentKeyBinding: null };
    homes.answer(serverId, '/v1/machines', { body: [machineRow] });
    homes.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: machineRow } });
    const actionId = 'notifications.notify_me';
    homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: raw => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
        return { body: { v: 1, token: 'notification-root',
            installationRecipient: installationRecipientAnswerFixture(installation, installationId),
            binding: { accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId, machineId: machine.id,
                installationId, custodianAccountId: accountId, accountEncryptionMode: 'plain', actionId,
                requestId: envelope.requestId, target: envelope.target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
    } });
    const delivered: Array<ReturnType<typeof NotificationsNotifyMeInputV1Schema.parse>> = [];
    const daemon = createActionExecutor(createActionExecutorBoundaryFixture({
        notificationsNotifyMe: async input => {
            delivered.push(NotificationsNotifyMeInputV1Schema.parse(input));
            return { attemptedChannels: 1, deliveredChannels: 1 };
        },
    }));
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: async raw => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
        const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
            purpose: { kind: 'external_action' }, machineId: machine.id, installationId, serverIdentityId,
            installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
        expect(opened?.invocation).toMatchObject({ caller: { kind: 'host' }, authority: 'present_user', surface: 'ui' });
        if (!opened?.invocation || opened.invocation.caller.kind !== 'host') throw new Error('Expected an authenticated host notice');
        if (request.envelope.v !== 1) throw new Error('Expected a plain Account notice envelope');
        const execution = await daemon.execute(actionId, request.envelope.input, {
            surface: opened.invocation.surface, authority: opened.invocation.authority,
            actionCaller: opened.invocation.caller, serverId, runtimeAccountId: accountId,
        });
        return { body: { v: 1, actionId, requestId: request.envelope.requestId, execution } };
    } });
    setTokens(15);
    const executor = createDefaultActionExecutor();
    const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    const ready = entry === 'Triage' ? await dispatchFromTriage(executor, serverId)
        : await executor.execute('tasks.internal.list', readySelection, context);
    expect(ready).toMatchObject({ ok: true, result: { status: 'ok', todos: [
        expect.objectContaining(response === 'ask' ? { ...heldPiece, readiness: expect.objectContaining(heldPiece.readiness) } : readyPiece),
    ] } });
    expect(delivered, JSON.stringify(homes.requestsFor(`/v1/actions/${actionId}`))).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ message: expect.stringContaining('job') });
    if (response === 'ask') {
        expect(delivered[0]?.allowTaskWork).toEqual({ taskId: 'job', expectedVersion: 2 });
    } else {
        expect(delivered[0]).not.toHaveProperty('allowTaskWork');
    }
});

it('refreshes Usage for a second Ready admission without a Usage invalidation', async () => {
    const { serverId, setTokens } = await spendingHome();
    const executor = createDefaultActionExecutor();
    const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    const before = usageBatches().length;
    await expect(executor.execute('tasks.internal.list', {}, context)).resolves.toMatchObject({ ok: true,
        result: { status: 'ok', todos: expect.arrayContaining([expect.objectContaining(readyPiece)]) } });
    expect(usageBatches()).toHaveLength(before);
    const first = await executor.execute('tasks.internal.list', readySelection, context);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true,
        result: { status: 'ok', todos: expect.arrayContaining([expect.objectContaining(readyPiece)]) } });
    expect(usageBatches(), homes.requests.map(({ method, path }) => method + " " + path).join("\n")).toHaveLength(before + 1);
    setTokens(15);
    const second = await executor.execute('tasks.internal.list', readySelection, context);
    expect(second, JSON.stringify(second)).toMatchObject({ ok: true,
        result: { status: 'ok', todos: expect.arrayContaining([expect.objectContaining({ ...heldPiece, readiness: expect.objectContaining(heldPiece.readiness) })]) } });
    expect(usageBatches()).toHaveLength(before + 2);
});

it('pauses using Account Usage for a former worker outside the linked Sessions', async () => {
    const { serverId, setSessionTokens } = await spendingHome(false, 'pause', 'former');
    setSessionTokens({ report: 1, former: 9 });
    const executor = createDefaultActionExecutor();
    const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    const before = usageBatches().length;
    const result = await executor.execute('tasks.internal.list', readySelection, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'ok', todos: [
        expect.objectContaining({ ...heldPiece, readiness: expect.objectContaining(heldPiece.readiness) }),
    ] } });
    const batches = usageBatches().slice(before).map(batch => UsageAnalyticsQueryBatchRequestSchema.parse(batch.input).queries[0]);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ breakdowns: ['session'] });
    expect(batches[0]?.filters?.sessionIds).toBeUndefined();
});

function reportRow(id: string, level: 'owner' | 'view', archived = false, manager?: string) {
    return V2SessionListRowSchema.parse({
        id, seq: 1, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        ...(archived ? { archivedAt: 1 } : {}),
        ...(manager ? { manager: { sessionId: manager } } : {}),
        encryptionMode: 'plain', metadataVersion: 1, metadataLayoutVersion: 1, agentStateVersion: 1, dataEncryptionKey: null,
        documents: 'omitted', metadataAudience: level === 'owner' ? 'owner' : 'shared',
        agentStateDocument: level === 'owner' ? 'omitted' : 'redacted',
        effectiveAccess: { v: 1, level, sources: level === 'owner' ? [{ kind: 'owner' }] : [{ kind: 'direct', shareId: 'report-share' }],
            capabilities: projectLegacySessionAccessCapabilitiesV1({ level }) },
        responsibleAccountId: null, responsibleAccount: null, viewer: createSessionViewerFixture(),
    });
}

it.each([false, true])('counts both leads and their piece workers after a handover (returned to the original: %s)', async returned => {
    const { serverId, setSessionTokens } = await spendingHome(true, 'pause', 'second-page');
    setSessionTokens({ lead: 2, 'original-lead': 1, report: 1, archived: 2, 'second-page': 4, 'different-account': 100 }, { foreign: ['different-account'] });
    const cursor = encodeV2SessionListCursorV1('report');
    homes.answer(serverId, 'POST /v2/sessions/query', { select: input => {
        const query = SessionListQueryV1Schema.parse(input);
        const nextCursor = query.storage === 'active' && !query.cursor ? cursor : null;
        const all = query.storage === 'archived' ? [reportRow('archived', 'owner', true, 'original-lead')]
            : query.cursor ? [reportRow('second-page', 'owner', false, 'report')]
                : [reportRow('lead', 'owner'), reportRow('original-lead', 'owner'), reportRow('report', 'owner', false, 'lead'),
                    reportRow('different-account', 'view', false, 'lead')];
        const sessions = query.underSessionId === 'lead' ? all.filter(row => row.id !== 'original-lead' && row.id !== 'archived')
            : query.underSessionId === 'original-lead' ? all.filter(row => ['original-lead', 'archived'].includes(row.id)) : all;
        return { body: SessionListQueryResponseV1Schema.parse({ sessions, hasNext: nextCursor !== null, nextCursor,
            attentionNextCursor: null, attentionHasNext: false }) };
    } });
    const executor = createDefaultActionExecutor();
    const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    const replacement = createSessionFixture({ id: 'lead', encryptionMode: 'plain', access: createSessionAccessFixture('owner') });
    homes.answer(serverId, '/v2/sessions/lead', { body: createPlainSessionByIdResponseFixture(replacement) });
    const handover = await executor.execute('tasks.internal.edit', {
        taskId: 'job', expectedVersion: 1, expectedLeadSessionId: 'original-lead',
        fields: { assignee: { kind: 'session', sessionId: 'lead' } },
    }, context);
    expect(handover, JSON.stringify(handover)).toMatchObject({ ok: true, result: { status: 'applied', todo: { savedLeadSessionId: 'lead' } } });
    if (returned) {
        const original = createSessionFixture({ id: 'original-lead', encryptionMode: 'plain', access: createSessionAccessFixture('owner') });
        homes.answer(serverId, '/v2/sessions/original-lead', { body: createPlainSessionByIdResponseFixture(original) });
        const handback = await executor.execute('tasks.internal.edit', {
            taskId: 'job', expectedVersion: 2, expectedLeadSessionId: 'lead',
            fields: { assignee: { kind: 'session', sessionId: 'original-lead' } },
        }, context);
        expect(handback).toMatchObject({ ok: true, result: { status: 'applied', todo: { savedLeadSessionId: 'original-lead' } } });
    }
    const result = await executor.execute('tasks.internal.list', readySelection, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'ok', todos: [heldPiece] } });
    expect(usageBatches()).toHaveLength(1);
    const reads = homes.requestsFor('/v2/sessions/query').map(({ input }) => {
        const { underSessionId, storage, cursor } = SessionListQueryV1Schema.parse(input);
        expect(cursor).toBeUndefined();
        return `${underSessionId}:${storage}`;
    });
    expect(reads.sort()).toEqual(returned ? ['original-lead:active', 'original-lead:archived']
        : ['lead:active', 'lead:archived', 'original-lead:active', 'original-lead:archived']);
});


it.each([
    { history: 'A → Sam', second: false, deleted: false },
    { history: 'A → B → Sam', second: true, deleted: false },
    { history: 'A → deleted B → Sam', second: true, deleted: true },
])('counts owner usage after $history through the origin subtree and Usage', async ({ second, deleted }) => {
    const { serverId, setSessionTokens } = await spendingHome(true, 'pause', undefined, {
        assignee: { kind: 'session', sessionId: 'sam-lead' },
        owner: 'sam',
        formerWorkers: ['original-lead', ...(second ? ['second-lead'] : [])].map(digestTodoWorkerSessionIdV1),
    }, {
        formerWorkers: ['sam-helper', ...(second ? ['second-helper'] : [])].map(digestTodoWorkerSessionIdV1),
    });
    homes.answer(serverId, 'POST /v2/sessions/query', { select: input => {
        const query = SessionListQueryV1Schema.parse(input);
        const sessions = query.storage === 'archived' ? []
            : query.underSessionId === 'original-lead'
                ? [reportRow('original-lead', 'owner'), reportRow('first-helper', 'owner', false, 'original-lead')]
                : query.underSessionId === 'sam-lead' ? [] : [
                    reportRow('original-lead', 'owner'), reportRow('first-helper', 'owner', false, 'original-lead'),
                    ...(second && !deleted ? [reportRow('second-lead', 'owner')] : []),
                    reportRow('second-helper', 'owner', false, 'second-lead'), reportRow('outside-piece', 'owner', false, 'second-lead'),
                    reportRow('sam-lead', 'view'), reportRow('sam-helper', 'view', false, 'sam-lead'),
                ];
        return { body: SessionListQueryResponseV1Schema.parse({ sessions, hasNext: false, nextCursor: null,
            attentionNextCursor: null, attentionHasNext: false }) };
    } });
    const usage = { 'original-lead': 2, 'first-helper': second && !deleted ? 3 : second ? 5 : 7,
        'sam-lead': 50, 'sam-helper': 50,
        ...(second ? { 'second-helper': 2, 'outside-piece': 50 } : {}),
        ...(second && !deleted ? { 'second-lead': 2 } : {}) };
    const executor = createDefaultActionExecutor();
    const context = { serverId, surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    const selection = () => executor.execute('tasks.internal.list', readySelection, context);
    const usageOptions = { foreign: ['sam-lead', 'sam-helper'], incomplete: deleted };
    setSessionTokens(usage, usageOptions);
    const ready = await selection();
    expect.soft(ready).toMatchObject({ ok: true, result: { status: 'ok', todos: [readyPiece] } });
    setSessionTokens({ ...usage, 'original-lead': 3 }, usageOptions);
    const held = await selection();
    expect.soft(held).toMatchObject({ ok: true, result: { status: 'ok', todos: [heldPiece] } });
    const sessionReads = homes.requestsFor('/v2/sessions/query').map(({ input }) => {
        const query = SessionListQueryV1Schema.parse(input);
        return [query.underSessionId, query.storage].join(':');
    });
    expect.soft(sessionReads.sort()).toEqual(['original-lead:active', 'original-lead:active', 'original-lead:archived', 'original-lead:archived']);
    const usageReads = usageBatches().map(({ input }) => UsageAnalyticsQueryBatchRequestSchema.parse(input).queries[0]);
    expect(usageReads.map(query => query?.filters?.sessionIds)).toEqual(deleted
        ? [undefined, ['first-helper', 'original-lead', 'second-helper'], undefined, ['first-helper', 'original-lead', 'second-helper']]
        : [undefined, undefined]);
});

it('queues an exact Account Task before the App has loaded its lent Machine and rejoins the first send', async () => {
    const serverUrl = 'https://guest-task-composer.test';
    const serverId = await homes.addHome({ name: 'Guest Task Home', serverUrl, accountId: 'guest', currentAccount: true });
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Expected test Account credentials');
    await restoreConnectionToActiveServer(credentials);
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected test Account scope');
    const targetMachineId = 'lent-machine';
    homes.answer(serverId, 'POST /v1/machines/read-batch', { body: {
        results: [{
            machineId: targetMachineId, status: 'found',
            machine: createPlainSharedMachineRowFixture({ id: targetMachineId, custodianAccountId: 'lender' }),
        }],
    } });
    const task = TaskResourceV1Schema.parse({
        ownerAccountId: 'guest', taskId: 'attached', access: 'owner',
        encryptionMode: 'plain', encryptedDataKey: null, version: 1,
        content: { t: 'plain', v: {
            id: 'attached', title: 'The exact Task title', notes: 'The exact Task notes',
            done: false, createdAt: 1, updatedAt: 1,
        } },
    });
    homes.answer(serverId, 'GET /v1/tasks/guest/attached', { body: task });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    sessionRpc.mockImplementation(({ payload }: { payload: unknown }) => {
        const { text, structuredInput } = SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.parse(payload);
        return { ok: true, text, structuredInput, stagedMediaHandles: [] };
    });

    const sessionId = 'lent-session';
    const session = createSessionFixture({ id: sessionId, serverId });
    if (!session.metadata) throw new Error('Expected Session owner metadata');
    const input = {
        sessionId,
        session: { ...session, metadata: { ...session.metadata, machineId: targetMachineId } },
        accountLifetime,
        outboxScope: accountLifetime.scope,
        serverWireMode: 'pending_input_v5' as const,
        text: 'Here is the attached Task',
        encryption: null,
        retainForRetry: true as const,
        resumeWhenAvailable: false,
        request: async () => { throw new Error('Retain for retry does not submit to Home'); },
        metaOverrides: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { v: 1, composerAttachments: [{
            v: 1,
            instanceId: 'task-attachment',
            attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
            key: 'attached-task',
            value: {
                v: 1,
                entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('attached') },
                sourceInstance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: '00000000-0000-4000-8000-000000000001' },
            },
            presentation: { label: 'Stale chip label', typeLabel: 'Task' },
        }] } },
    };
    const readQueuedContext = async (localId: string): Promise<string | undefined> => {
        const outbox = await findPendingOutboxMessage(sessionId, localId, accountLifetime.scope);
        if (!outbox) throw new Error('Expected the App to retain the Pending outbox request');
        const { content } = readRecord(JSON.parse(outbox.request.body));
        const { meta } = readRecord(readRecord(content).v);
        return readHappierStructuredInputV1FromMeta(meta)?.composerAttachments?.[0]?.presentation?.dispatchContext;
    };
    const localId = 'guest-message';
    await expect(enqueuePendingMessageV2({ ...input, localId })).resolves.toMatchObject({ localId, accepted: false });
    expect(await readQueuedContext(localId)).toMatch(/The exact Task title[\s\S]*The exact Task notes/);

    if (task.content.t !== 'plain') throw new Error('Expected a plain Task fixture');
    const todo = TodoItemV1StoredSchema.parse(task.content.v);
    homes.answer(serverId, 'GET /v1/tasks/guest/attached', { body: {
        ...task, content: { t: 'plain', v: { ...todo, title: 'The updated Task title' } },
    } });
    await expect(enqueuePendingMessageV2({ ...input, localId })).resolves.toMatchObject({ localId, accepted: false });
    expect(await readQueuedContext(localId)).toMatch(/The exact Task title[\s\S]*The exact Task notes/);
    const newLocalId = 'guest-message-new';
    await expect(enqueuePendingMessageV2({ ...input, localId: newLocalId })).resolves.toMatchObject({ localId: newLocalId, accepted: false });
    expect(await readQueuedContext(newLocalId)).toMatch(/The updated Task title[\s\S]*The exact Task notes/);
});
