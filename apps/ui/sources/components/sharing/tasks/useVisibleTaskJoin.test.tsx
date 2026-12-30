import 'fake-indexeddb/auto';
import * as React from 'react';
import { View } from 'react-native';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import type { TaskPersonTopProps } from '@happier-dev/plugin-ui/components';
import { ACTION_INVOKE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { InternalTaskAccessOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { SessionSpawnNewActionResultV1Schema, type SessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { createTodoItemV1, matchesTodoTakeReplayV1, transitionTodoClaimV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { act, createDeferred, pressTestInstanceAsync, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// The Session's own view is a whole screen with its own tests.
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => null }));

type ActionRequest = Parameters<FrontDoorActionExecute>;
const boundary = vi.hoisted(() => ({ execute: vi.fn<(...args: ActionRequest) => ReturnType<FrontDoorActionExecute>>() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    // Keep the App front door and substitute the two remote Action effects at its executor port.
    return { ...original, createFrontDoorActionExecute: () => original.createFrontDoorActionExecute({ execute: boundary.execute }) };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { useVisibleTaskJoin } = await import('./useVisibleTaskJoin');

const accountId = 'sam';
const taskId = 'review-task';
const machineId = 'sam-computer';
const sessionId = 'sam-task-session';
const group = { kind: 'group', teamId: 'design-team', groupId: 'reviewers' } as const;
const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
type TakeRequest = Parameters<Parameters<typeof useVisibleTaskJoin>[0]['takeAndDeliver']>[0];
type TakeResult =
    | { type: 'linkPending'; takeRefusal: 'task_version_conflict' }
    | { type: 'started'; sessionId: string };

afterEach(async () => {
    await standardCleanup();
    await homes.reset();
    boundary.execute.mockReset();
});

async function mountJoin(options: Readonly<{
    takeAndDeliver?: (input: TakeRequest) => Promise<TakeResult>;
    spawn?: (request: unknown, success: SessionSpawnNewActionResultV1) => ReturnType<FrontDoorActionExecute>;
    principals?: readonly PrincipalRefV1[];
    activeHome?: 'Task Home' | 'another Home';
    ownerAccountId?: string;
}> = {}) {
    installHomeGovernanceBoundaries(homes);
    const serverId = await homes.addHome({
        name: 'Task Join Home', serverUrl: 'https://task-join.test', accountId, currentAccount: true,
    });
    const scope = { serverId, accountId };
    const activeScope = options.activeHome === 'another Home'
        ? { serverId: await homes.addHome({
            name: 'Another Home', serverUrl: 'https://another-home.test', accountId: 'sam-elsewhere', currentAccount: true,
        }), accountId: 'sam-elsewhere' }
        : scope;
    let active = await activateStorageAccountScope(activeScope);
    onTestFinished(() => active.dispose());
    await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({
        id: machineId, accountId, machine: { activeAt: Date.now() },
    })]);
    const address = { serverId, sessionId };
    const born = SessionSpawnNewActionResultV1Schema.parse({
        type: 'success', disposition: 'created', sessionId,
        executionTarget: { serverId, machineId }, organizationPlacement: { sectionId: null, tagIds: [] },
        initialInput: { status: 'notRequested' },
    });
    const spawnRequests: unknown[] = [];
    const spawnContexts: unknown[] = [];
    const ownerAccountId = options.ownerAccountId ?? accountId;
    const access = InternalTaskAccessOutputSchema.parse({
        status: 'access', ownerAccountId, taskId, access: ownerAccountId === accountId ? 'owner' : 'edit',
        grants: (options.principals ?? [group]).map(principal => ({
            principal, accessLevel: 'view', createdByAccountId: accountId, createdAt: 1,
            display: { name: principal.kind === 'group' ? 'Reviewers' : 'A recipient' },
        })),
    });
    boundary.execute.mockImplementation(async (actionId, request, context) => {
        if (actionId === 'tasks.internal.grants') return { ok: true, result: access };
        if (actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) throw new Error(`Unexpected remote Action ${actionId}`);
        spawnRequests.push(request);
        spawnContexts.push(context);
        return options.spawn ? await options.spawn(request, born) : { ok: true, result: born };
    });
    const takeAndDeliver = vi.fn(options.takeAndDeliver ?? (async () => ({ type: 'started', sessionId } as const)));
    const taskRef = { scope, ownerAccountId, taskId };
    const hook = await renderHook((version: number) => useVisibleTaskJoin({
        taskRef, version, availability: 'available', takeAndDeliver,
    }), { initialProps: 1 });
    const preview = await hook.getCurrent().preview(target);
    expect(preview).toMatchObject({ kind: 'ready' });
    return { hook, preview, scope, address, spawnRequests, spawnContexts, takeAndDeliver,
        async switchAccount(nextAccountId: string) {
            active.dispose();
            await homes.switchAccount(serverId, nextAccountId, { currentAccount: true });
            active = await activateStorageAccountScope({ serverId, accountId: nextAccountId });
        },
    };
}

it('starts with the previewed group as viewers and no primary Team', async () => {
    const { hook, preview, address, spawnRequests } = await mountJoin();
    expect(preview).toMatchObject({ kind: 'ready', preview: { recipients: [{ principal: group, name: 'Reviewers' }] } });
    await expect(hook.getCurrent().start()).resolves.toMatchObject({ kind: 'entry', session: address });
    expect(spawnRequests).toEqual([expect.objectContaining({
        primaryTeamId: null,
        initialAccess: { grants: [{ subject: group, accessLevel: 'view', canApprovePermissions: false }] },
    })]);
});

it('starts and takes a Task on its own Home while another Home is active', async () => {
    const { hook, scope, address, spawnRequests, spawnContexts, takeAndDeliver } = await mountJoin({ activeHome: 'another Home' });
    expect(captureActiveServerAccountScopeLifetime()?.scope).not.toEqual(scope);

    await expect(hook.getCurrent().start()).resolves.toMatchObject({ kind: 'entry', session: address });
    expect(spawnRequests).toEqual([expect.objectContaining({
        executionTarget: { serverId: scope.serverId, machineId },
    })]);
    expect(spawnContexts).toEqual([expect.objectContaining({ serverId: scope.serverId, expectedAccountId: accountId })]);
    expect(takeAndDeliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ session: address, accountScope: scope }));
});

it.each(['version conflict', 'lost Take answer'] as const)('continues the same Session after a %s and a newer Task version', async fault => {
    const uncertain = fault === 'lost Take answer';
    let version = uncertain ? 1 : 2;
    let task = createTodoItemV1({ id: taskId, title: 'Review the task' }, 1);
    let claims = 0;
    const messages: string[] = [];
    const mounted = await mountJoin({ async takeAndDeliver({ session, expectedVersion, idempotencyKey }) {
        const attempt = { sessionId: session.sessionId };
        const exactTake = { key: idempotencyKey, requester: accountId, attempt };
        if (!matchesTodoTakeReplayV1({ ...exactTake, todo: task, version, expectedVersion })) {
            if (version !== expectedVersion) return { type: 'linkPending', takeRefusal: 'task_version_conflict' };
            const claimed = transitionTodoClaimV1(task, 'started', { kind: 'take', attemptBinding: attempt },
                undefined, { ready: true }, 2, 'home');
            if (!claimed.ok) throw new Error(claimed.reason);
            task = { ...claimed.todo, takeReceipt: { key: exactTake.key, requester: exactTake.requester } };
            version += 1;
            claims += 1;
            if (uncertain) throw Object.assign(new Error('The Take reply was lost'), { code: 'outcome_unknown' });
        }
        messages.push(session.sessionId);
        return { type: 'started', sessionId: session.sessionId };
    } });
    const { hook, address, spawnRequests, takeAndDeliver } = mounted;
    if (uncertain) {
        await expect(hook.getCurrent().start()).resolves.toMatchObject({ kind: 'failed', reason: 'outcome_unknown', session: address });
        // A later Task edit moves its version past the original Take's replay window.
        task = { ...task, title: 'Review the revised task' };
        version += 1;
        expect(claims).toBe(1);
    } else {
        await expect(hook.getCurrent().start()).resolves.toMatchObject({
            kind: 'entry', session: address, result: { type: 'linkPending', takeRefusal: 'task_version_conflict' },
        });
        expect(claims).toBe(0);
    }
    expect(messages).toEqual([]);
    await hook.rerender(version);

    await expect(hook.getCurrent().start()).resolves.toMatchObject({
        kind: 'entry', session: address, result: { type: 'started', sessionId },
    });
    expect(claims).toBe(1);
    expect(messages).toEqual([sessionId]);
    expect(spawnRequests).toHaveLength(1);
    const [first, retry] = takeAndDeliver.mock.calls.map(([request]) => request);
    expect(retry).toMatchObject({
        session: address, expectedVersion: uncertain ? 3 : 2, idempotencyKey: first?.idempotencyKey,
    });
});

async function mountPendingBirth() {
    const entered = createDeferred<void>();
    const resumed = createDeferred<void>();
    onTestFinished(() => resumed.resolve());
    const mounted = await mountJoin({ async spawn(_request, born) {
        entered.resolve();
        await resumed.promise;
        return { ok: true, result: born };
    } });
    const result = mounted.hook.getCurrent().start();
    await Promise.race([
        entered.promise,
        result.then(value => { throw new Error(`Birth did not enter the remote Action: ${JSON.stringify(value)}`); }),
    ]);
    return { ...mounted, result, settleBirth: () => resumed.resolve() };
}

it('finishes the admitted Take and delivery when the page unmounts during birth', async () => {
    const { hook, result, settleBirth, address, scope, takeAndDeliver } = await mountPendingBirth();
    await hook.unmount();
    settleBirth();

    await expect(result).resolves.toMatchObject({ kind: 'entry', session: address, result: { type: 'started' } });
    expect(takeAndDeliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        session: address, expectedVersion: 1, accountScope: scope,
    }));
});

it('reports an Account switch during birth and gives the replacement Account no Take or delivery', async () => {
    const { result, settleBirth, address, takeAndDeliver, switchAccount, scope } = await mountPendingBirth();
    const previous = captureActiveServerAccountScopeLifetime();
    expect(previous?.scope).toEqual(scope);
    await act(async () => { await switchAccount('pat'); });
    expect(previous?.isCurrent()).toBe(false);
    expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ ...scope, accountId: 'pat' });
    settleBirth();

    await expect(result).resolves.toMatchObject({ reason: 'action_account_scope_changed', session: address });
    expect(takeAndDeliver).not.toHaveBeenCalled();
});

it.each(['some', 'all'] as const)('omits %s recipients and replays an uncertain birth with the same reduced audience', async omittedCount => {
    const omitted = { kind: 'account', accountId: 'kai' } as const;
    const refusal = {
        type: 'error', code: 'session_access_subject_ineligible', retryable: false, ineligibleSubjects: [omitted],
    } as const;
    const remaining = omittedCount === 'some' ? [group] : [];
    const viewGrant = (subject: PrincipalRefV1) => ({ subject, accessLevel: 'view', canApprovePermissions: false });
    let births = 0;
    const { hook, preview, address, spawnRequests, takeAndDeliver } = await mountJoin({
        principals: [...remaining, omitted],
        async spawn(_request, born) {
            births += 1;
            if (births === 1) return {
                ok: false, errorCode: refusal.code, error: refusal.code, details: refusal,
            };
            if (births === 2) return {
                ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' },
            };
            return { ok: true, result: born };
        },
    });
    expect(preview).toMatchObject({
        kind: 'ready',
        preview: { recipients: expect.arrayContaining([{ principal: omitted, name: 'A recipient', readiness: expect.anything() }]) },
    });

    await expect(hook.getCurrent().start()).resolves.toMatchObject({ kind: 'failed', reason: 'outcome_unknown' });
    expect(takeAndDeliver).not.toHaveBeenCalled();
    expect(spawnRequests).toHaveLength(2);
    const [allRecipients, remainingRecipients] = spawnRequests as ReadonlyArray<{ creationKey: string; initialAccess: unknown }>;
    expect(allRecipients?.initialAccess).toEqual({ grants: [...remaining, omitted].map(viewGrant) });
    expect(remainingRecipients).toMatchObject({
        creationKey: expect.any(String),
        initialAccess: { grants: remaining.map(viewGrant) },
    });
    expect(remainingRecipients?.creationKey).not.toBe(allRecipients?.creationKey);
    const leftOut = [{ principal: omitted, name: 'A recipient', reason: 'session_access_subject_ineligible' }];
    await expect(hook.getCurrent().preview(target)).resolves.toMatchObject({
        kind: 'ready',
        preview: { recipients: remaining.map(principal => ({ principal, name: 'Reviewers' })), leftOut },
    });

    await expect(hook.getCurrent().start()).resolves.toMatchObject({ kind: 'entry', session: address, leftOut });
    expect(spawnRequests).toHaveLength(3);
    expect(spawnRequests[2]).toEqual(remainingRecipients);
    expect(takeAndDeliver).toHaveBeenCalledOnce();
});

it('preserves the typed birth refusal when the Home supplies no ineligible subjects', async () => {
    const { hook, spawnRequests, takeAndDeliver } = await mountJoin({
        async spawn() {
            return {
                ok: false,
                errorCode: 'session_access_subject_ineligible',
                error: 'session_access_subject_ineligible',
                details: { type: 'error', code: 'session_access_subject_ineligible', retryable: false },
            };
        },
    });

    await expect(hook.getCurrent().start()).resolves.toMatchObject({
        kind: 'failed', reason: 'session_access_subject_ineligible',
    });
    expect(spawnRequests).toHaveLength(1);
    expect(takeAndDeliver).not.toHaveBeenCalled();
});

it('stays on the answer and retries the same visible Session after the claim reply is lost', async () => {
    const ownerAccountId = 'nora';
    const { scope, spawnRequests } = await mountJoin({ ownerAccountId });
    const ask = { to: accountId, by: ownerAccountId, at: 1 };
    const applied = { ...ask, answer: 'taken' as const };
    const address = { serverId: scope.serverId, sessionId };
    const writes: string[] = [];
    const action = { pluginId: 'happier.triage', localId: 'sessions/start-entry-v1' };
    let claimKey: string | null = null;
    const takeAndDeliver: NonNullable<TaskPersonTopProps['takeAndDeliver']> = async input => {
        await input.executeAction(action, {
            session: { ...input.session }, expectedVersion: input.expectedVersion, idempotencyKey: input.idempotencyKey,
        });
        return { kind: 'taken' };
    };
    const remote = boundary.execute.getMockImplementation()!;
    boundary.execute.mockImplementation(async (id, value, context) => {
        if (id === 'tasks.internal.edit') {
            expect(value).toMatchObject({ ownerAccountId, taskId, expectedVersion: 4, ask: 'take' });
            writes.push('answer');
            return { ok: true, result: { status: 'applied', scope, todo: {
                ...createTodoItemV1({ id: taskId, title: 'Review the task' }, 1),
                version: 5, state: 'started', owner: accountId, ask: applied,
            } } };
        }
        if (id === ACTION_INVOKE_ACTION_ID_V1) {
            expect(value).toMatchObject({ action, input: { session: address, expectedVersion: claimKey ? 6 : 5 } });
            expect(context).toMatchObject({ surface: 'ui', authority: 'present_user', expectedAccountId: accountId, serverId: scope.serverId });
            const input = (value as { input: { idempotencyKey: string } }).input;
            if (claimKey === null) {
                claimKey = input.idempotencyKey;
                writes.push('claim');
                return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
            }
            expect(input.idempotencyKey).toBe(claimKey);
            writes.push('message');
            return { ok: true, result: null };
        }
        if (id === SESSION_SPAWN_NEW_ACTION_ID_V1) writes.push('birth');
        return remote(id, value, context);
    });
    const { useTaskPersonTop } = await import('./useTaskPersonTop');
    const props = { taskRef: { scope, ownerAccountId, taskId }, title: 'Review the task', ask,
        version: 4, done: false, canEdit: true, hasAgentClaim: false, onFoot() {}, takeAndDeliver };
    const page = await renderHook(useTaskPersonTop, { initialProps: props });
    expect(writes).toEqual([]);
    await vi.waitFor(() => expect(page.getCurrent().agents.some(agent => agent.agentId === 'codex')).toBe(true));
    await act(async () => { await page.getCurrent().openWork.choose('codex'); });
    expect(page.getCurrent().openWork.state).toMatchObject({ kind: 'ready' });
    expect(writes).toEqual([]);
    await act(async () => {
        await expect(page.getCurrent().openWork.take()).resolves.toMatchObject({ kind: 'notTaken', reason: 'outcome_unknown', session: address });
    });
    await page.rerender({ ...props, version: 6, ask: applied, hasAgentClaim: true });
    expect(page.getCurrent().person?.kind).toBe('asked');
    await act(async () => { await expect(page.getCurrent().openWork.take()).resolves.toEqual({ kind: 'taken' }); });
    expect(writes).toEqual(['birth', 'answer', 'claim', 'message']);
    expect(spawnRequests).toEqual([expect.objectContaining({ initialAccess: { grants: [
        { subject: { kind: 'account', accountId: ownerAccountId }, accessLevel: 'view', canApprovePermissions: false },
        { subject: group, accessLevel: 'view', canApprovePermissions: false },
    ] } })]);
});

it('names the new Session when the asker has taken the request back, with no claim or message', async () => {
    const { scope, address, spawnRequests } = await mountJoin({ ownerAccountId: 'nora' });
    const ask = { to: accountId, by: 'nora', at: 1 };
    const afterWithdrawal = vi.fn(async () => ({ kind: 'taken' as const }));
    const remote = boundary.execute.getMockImplementation()!;
    boundary.execute.mockImplementation(async (id, value, context) => {
        if (id === 'tasks.internal.edit') return { ok: true, result: { status: 'refused', reason: 'task_ask_not_open' } };
        return remote(id, value, context);
    });
    const { useTaskPersonTop } = await import('./useTaskPersonTop');
    const page = await renderHook(useTaskPersonTop, { initialProps: {
        taskRef: { scope, ownerAccountId: 'nora', taskId }, title: 'Review the task', ask,
        version: 4, done: false, canEdit: true, hasAgentClaim: false, onFoot() {}, takeAndDeliver: afterWithdrawal,
    } });
    await vi.waitFor(() => expect(page.getCurrent().agents.some(agent => agent.agentId === 'codex')).toBe(true));
    await act(async () => { await page.getCurrent().openWork.choose('codex'); });
    await act(async () => {
        await expect(page.getCurrent().openWork.take()).resolves.toEqual({ kind: 'notTaken', reason: 'task_ask_not_open', session: address });
    });
    expect(spawnRequests).toHaveLength(1);
    expect(afterWithdrawal).not.toHaveBeenCalled();
});


it('keeps the second agent when the first preview replies late', async () => {
    const { scope, spawnRequests } = await mountJoin();
    const remote = boundary.execute.getMockImplementation()!;
    const lag = createDeferred<void>();
    const firstStarted = createDeferred<void>();
    onTestFinished(() => lag.resolve());
    let reads = 0;
    boundary.execute.mockImplementation(async (id, value, context) => {
        if (id === 'tasks.internal.grants' && ++reads === 1) {
            firstStarted.resolve();
            await lag.promise;
        }
        return remote(id, value, context);
    });
    const { useTaskPersonTop } = await import('./useTaskPersonTop');
    const page = await renderHook(useTaskPersonTop, { initialProps: {
        taskRef: { scope, ownerAccountId: accountId, taskId }, title: 'Review the task',
        ask: { to: accountId, by: 'nora', at: 1 }, version: 4, done: false,
        canEdit: true, hasAgentClaim: false, onFoot() {},
        async takeAndDeliver() { return { kind: 'taken' as const }; },
    } });
    await vi.waitFor(() => expect(page.getCurrent().agents.some(agent => agent.agentId === 'codex')).toBe(true));
    const agents = page.getCurrent().agents;
    const second = agents.find(agent => agent.agentId !== 'codex');
    expect(second).toBeDefined();
    await act(async () => {
        const first = page.getCurrent().openWork.choose('codex');
        await firstStarted.promise;
        await page.getCurrent().openWork.choose(second!.agentId);
        lag.resolve();
        await first;
    });
    const state = page.getCurrent().openWork.state;
    expect(state.kind).toBe('ready');
    if (state.kind !== 'ready') throw new Error('Second Agent did not have a preview');
    expect(state.preview.target).not.toEqual(target);
    expect(spawnRequests).toEqual([]);
});

it('reads once who can follow for each choice on the page, and then lets the person take it', async () => {
    const { scope } = await mountJoin();
    const remote = boundary.execute.getMockImplementation()!;
    let reads = 0;
    boundary.execute.mockImplementation(async (id, value, context) => {
        if (id === 'tasks.internal.grants') reads += 1;
        return remote(id, value, context);
    });
    const { useTaskPersonTop } = await import('./useTaskPersonTop');
    const { TaskPersonView } = await import('./TaskPersonView');
    const openSharing = () => {};
    /** As on the Task's page: a new foot draws the whole page again. */
    function Page() {
        const [foot, setFoot] = React.useState<React.ReactNode | null>(null);
        const { person, agents, agentId, openWork } = useTaskPersonTop({
            taskRef: { scope, ownerAccountId: accountId, taskId }, title: 'Review the task',
            ask: { to: accountId, by: 'nora', at: 1 }, version: 4, done: false,
            canEdit: true, hasAgentClaim: false, onFoot: setFoot,
            async takeAndDeliver() { return { kind: 'taken' }; },
        });
        return <>
            {person === null ? null : <TaskPersonView person={person} name="Nora" title="Review the task" serverId={scope.serverId}
                face={() => null} viewerFace={() => null} agents={agents} agentId={agentId} onAnswer={async () => true} onWrite={() => {}}
                open={openWork} followersOf={() => []} onFoot={setFoot}
                work={{ worker: { kind: 'closed' }, followers: null, followersUnread: false, sharedWithOthers: false, losesView: [],
                    onLeave: async () => true, onStopSharing: async () => true, onShareAgain: async () => true, onOpen: () => {}, onSharing: openSharing }} />}
            <View testID="page-foot">{foot}</View>
        </>;
    }
    const screen = await renderScreen(<Page />);
    const canTake = () => {
        const take = screen.findHostByTestId('task-person:take')!.props;
        return !(take.disabled ?? take['aria-disabled']);
    };
    await vi.waitFor(() => expect(screen.findHostByTestId('task-person:manner:open')).toBeTruthy());
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

    await pressTestInstanceAsync(screen.findHostByTestId('task-person:manner:open'));
    await settle();
    await vi.waitFor(() => expect(canTake()).toBe(true));
    await settle();
    expect(reads).toBe(1);

    await pressTestInstanceAsync(screen.findHostByTestId('task-person:manner:own'));
    await pressTestInstanceAsync(screen.findHostByTestId('task-person:manner:open'));
    await vi.waitFor(() => expect(canTake()).toBe(true));
    await settle();
    expect(reads).toBe(2);
});
