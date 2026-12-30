import 'fake-indexeddb/auto';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { InternalTaskAccessOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { SessionSpawnNewActionResultV1Schema, type SessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { createTodoItemV1, matchesTodoTakeReplayV1, transitionTodoClaimV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { act, createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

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
    const access = InternalTaskAccessOutputSchema.parse({
        status: 'access', ownerAccountId: accountId, taskId, access: 'owner',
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
    const taskRef = { scope, ownerAccountId: accountId, taskId };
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
                undefined, { ready: true }, 2);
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
