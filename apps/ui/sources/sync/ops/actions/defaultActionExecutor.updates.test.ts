import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { UpdatesSnapshotResultSchema } from '@happier-dev/protocol/actions/updatesActionFamily';
import { act } from 'react-test-renderer';
import { createMachineFixture, createPlainMachineRowFixture, flushHookEffects, renderHook } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { UpdateItem } from '@/updates/items/updateItem';
import type { UpdatesGroup } from '@/updates/buildMachineUpdateGroups';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createUiApprovalRequest, installOwnMachineApprovalReplayBoundary } from '@/dev/testkit/harness/approvalInbox';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    vi.spyOn(socket, 'emitWithAck').mockResolvedValue({ ok: true, result: {} });
});

const rpc = vi.hoisted(() => vi.fn());
// Only the daemon network boundary is replaced; admission, selectors, batch and update owners run.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unused = () => { throw new Error('Updates reached unrelated Session envelope API'); };
    return { createSessionDataKeyEnvelopeClient: unused, readSessionDataKeyEnvelopeCollectionPage: unused,
        prepareSessionDataKeyEnvelopesForScope: unused, prepareSessionDataKeyEnvelopesDetached: unused };
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { registerUpdatesActionOwner } = await import('@/updates/updatesActionRuntime');
const { runMachineItemUpdate, readMachineUpdateRuns, observeMachineUpdateRun } = await import('@/updates/machineUpdateRuns');
const { useUpdatesContentModel } = await import('@/updates/useUpdatesContentModel');
const { storage } = await import('@/sync/domains/state/storageStore');
const initialStorage = storage.getState();
let unregister: (() => void) | undefined;
let webLocks: ReturnType<typeof installWebLockManagerMock>;
beforeEach(async () => {
    webLocks = installWebLockManagerMock();
    await homes.reset(); rpc.mockReset();
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(homes.request);
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    await loadSyncSingletonForTests();
});
afterEach(async () => {
    unregister?.(); unregister = undefined;
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    await homes.reset();
    const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    resetRuntimeFetch();
    webLocks.restore(); standardCleanup(); storage.setState(initialStorage, true);
});

const cli: UpdateItem = {
    id: 'studio:happier-cli', subject: { kind: 'happier-cli' }, machineId: 'studio', title: 'Happier CLI',
    currentVersion: '1.0.0', latestVersion: '1.1.0', state: 'available', progressPercent: null, step: null,
    managedBy: 'happier', action: { kind: 'run', verb: 'update' }, failure: null, skipped: false,
};

async function installOwner() {
    const serverUrl = 'https://updates-action.test';
    const serverId = await homes.addHome({ name: 'Updates', serverUrl, serverIdentityId: 'srv_updates_action', accountId: 'alice', currentAccount: true });
    await installOwnMachineApprovalReplayBoundary({ harness: homes, serverId, accountId: 'alice', machineId: 'studio' });
    const approvalActions = ['updates.batch.start', 'machines.cli.update', 'machines.capabilities.install'] as const;
    await homes.requireUiApproval(serverId, approvalActions);
    homes.answer(serverId, '/v2/cursor', { body: { cursor: '0' } });
    const token = homes.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Expected Updates Account credential fixture');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer({ token });
    // Publish the Account policy after restoration has applied its Settings
    // baseline, so bootstrap cannot overwrite the fixture's Ask-first policy.
    await homes.requireUiApproval(serverId, approvalActions);
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Expected applied Updates Account runtime');
    expect(scope).toEqual({ serverId: 'srv_updates_action', accountId: 'alice' });
    let items: readonly UpdateItem[] = [cli];
    const groups = (): UpdatesGroup[] => [{ id: 'machine:studio', kind: 'machine', machineId: 'studio', machineName: 'Studio',
        online: true, lastSeenAt: null, items }];
    const check = vi.fn(async () => {});
    unregister = registerUpdatesActionOwner(() => ({ scope, groups: groups(), check,
        executeItem: async item => { await runMachineItemUpdate(item, { scope }); } }));
    rpc.mockImplementation(async ({ method }) => {
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {} };
        // The Machine admits its own CLI update; its row then says how it ended.
        if (method === RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE) return { status: 'accepted' };
        if (method !== RPC_METHODS.CAPABILITIES_INVOKE) throw new Error(`Unexpected Updates RPC: ${method}`);
        return { ok: true, result: {} };
    });
    return { scope, check, replaceItems: (next: readonly UpdateItem[]) => { items = next; } };
}
const starts = () => rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.CAPABILITIES_INVOKE
    || request.method === RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE);

describe('Updates Actions through current UI update owners', () => {
    it('checks for updates once from an app press without asking', async () => {
        const { scope, check } = await installOwner();
        const presentUserActionConfirmation = vi.fn(async () => false);
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation });
        const result = await executor.execute('updates.check', {}, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: scope.serverId, expectedAccountId: scope.accountId,
        });
        expect(result).toMatchObject({ ok: true });
        expect(check).toHaveBeenCalledOnce();
        expect(presentUserActionConfirmation).not.toHaveBeenCalled();
    });
    it('reads the mounted model, admits a selected batch, and stops after the in-flight machine task', async () => {
        const { scope } = await installOwner();
        unregister?.(); unregister = undefined;
        const base = createMachineFixture();
        const machine = createMachineFixture({ id: 'studio', activeAt: Date.now(), storageMode: 'plain', metadata: {
            ...base.metadata!, happyCliVersion: '0.2.12', cliUpdate: { currentVersion: '0.2.12', latestVersion: '0.2.13',
                channel: 'stable', installSource: 'managed', updateCommand: 'happier self update', canUpdateRemotely: true,
                lastUpdate: null },
        } });
        const row = { ...createPlainMachineRowFixture({ id: machine.id, accountId: scope.accountId, machine }),
            installationId: `${machine.id}-installation` };
        homes.answer(scope.serverId, '/v1/machines', { body: [row] });
        homes.answer(scope.serverId, `GET /v1/machines/${machine.id}`, { body: { machine: row } });
        await publishMachineInventoryForTest(scope, [machine]);
        let releaseUpdate!: () => void;
        const pendingUpdate = new Promise<void>(resolve => { releaseUpdate = resolve; });
        let enterUpdate!: () => void;
        const updateEntered = new Promise<void>(resolve => { enterUpdate = resolve; });
        const normalRpc = rpc.getMockImplementation()!;
        rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE) {
                enterUpdate(); await pendingUpdate;
            }
            return normalRpc(request);
        });
        const hook = await renderHook(() => useUpdatesContentModel());
        try {
            await flushHookEffects();
            const executor = createDefaultActionExecutor();
            const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
            const readSnapshot = async () => {
                const response = await executor.execute('updates.get', {}, context);
                if (!response.ok) throw new Error(response.errorCode);
                return UpdatesSnapshotResultSchema.parse(response.result);
            };
            const item = (await readSnapshot()).groups.find(group => group.groupId === 'machine:studio')?.items
                .find(row => row.itemId === 'studio:happier-cli');
            expect(item).toMatchObject({ state: 'available', batchEligible: true, subject: { kind: 'happier-cli' } });
            const artifactId = await createUiApprovalRequest({ serverId: scope.serverId, actionId: 'updates.batch.start',
                actionInput: { groupId: 'machine:studio', itemIds: [item!.itemId] }, actionRequestId: 'updates-stop' });
            expect(starts()).toEqual([]);
            const replay = executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
            expect(await Promise.race([
                updateEntered.then(() => ({ kind: 'dispatched' as const })),
                replay.then(result => ({ kind: 'settled' as const, result })),
            ])).toEqual({ kind: 'dispatched' });
            expect((await readSnapshot()).batch).toMatchObject({ done: 0, total: 1, stopping: false });
            expect(await executor.execute('updates.batch.stop', {}, context)).toEqual({ ok: true, result: { status: 'requested' } });
            expect((await readSnapshot()).batch?.stopping).toBe(true);
            releaseUpdate();
            expect(await replay).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { status: 'requested' } } } });
            expect(starts().map(([request]) => [request.serverId, request.accountId, request.machineId, request.method]))
                .toEqual([[scope.serverId, scope.accountId, machine.id, RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE]]);
        } finally { releaseUpdate(); await act(() => hook.unmount()); }
    });
    it.each([false, true])('waits for the admitted Agent job before restarting the CLI (Stop: %s)', async (stop) => {
        const { scope, replaceItems } = await installOwner();
        const agent: UpdateItem = { ...cli, id: 'studio:agent-cli:codex', subject: { kind: 'agent-cli', agentId: 'codex' } };
        replaceItems([cli, agent]);

        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const release = createDeferred<void>();
        const observing = createDeferred<void>();
        const jobId = 'agent-update-job';
        const completed = {
            ok: true, steps: [], progress: [], events: [], nextCursor: 0, done: true,
            outcome: { kind: 'succeeded', version: '1.1.0' },
        };
        const boundary = rpc.getMockImplementation()!;
        rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START) return { ok: true, jobId };
            if (request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST) return { ok: true, jobs: [] };
            if (request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_READ) {
                expect(request.payload.jobId).toBe(jobId);
                observing.resolve();
                await release.promise;
                return completed;
            }
            return boundary(request);
        });
        homes.answer(scope.serverId, '/v1/actions/machines.agents.install.status', { select: async body => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(request.input).toMatchObject({ machineId: 'studio', jobId });
            observing.resolve();
            await release.promise;
            return { body: { v: 1, actionId: 'machines.agents.install.status', requestId: request.requestId,
                execution: { ok: true, result: completed } } };
        } });

        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        const artifactId = await createUiApprovalRequest({
            serverId: scope.serverId, actionId: 'updates.batch.start',
            actionInput: { groupId: stop ? 'machine:studio' : null, itemIds: [cli.id, agent.id] },
            actionRequestId: 'agent-update-batch',
        });
        const replay = executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
        const snapshot = () => executor.execute('updates.get', {}, context);
        try {
            expect(await Promise.race([
                observing.promise.then(() => 'observing'),
                replay.then(result => ({ settled: result })),
            ])).toBe('observing');
            expect(await snapshot()).toMatchObject({ ok: true, result: { batch: { done: 0, total: 2, stopping: false } } });
            expect(starts()).toEqual([]);
            if (stop) {
                expect(await executor.execute('updates.batch.stop', {}, context)).toMatchObject({ ok: true });
                expect(await snapshot()).toMatchObject({ ok: true, result: { batch: { done: 0, total: 2, stopping: true } } });
            }
        } finally {
            release.resolve();
            await replay;
        }
        expect(await replay).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        expect(await snapshot()).toMatchObject({ ok: true, result: { batch: null } });
        expect(rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START)).toHaveLength(1);
        expect(starts().map(([request]) => request.method)).toEqual(stop ? [] : [RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE]);
    });

    it('keeps a helper update and its batch busy through the fresh daemon facts', async () => {
        const { scope } = await installOwner();
        const helper: UpdateItem = { ...cli, id: 'studio:installable:gh', subject: { kind: 'installable', key: 'gh' } };
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        let entered!: () => void;
        const reading = new Promise<void>(resolve => { entered = resolve; });
        const boundary = rpc.getMockImplementation()!;
        rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) { entered(); await pending; }
            return boundary(request);
        });
        const { runUpdateBatch, readUpdateBatch } = await import('@/updates/machineUpdateRuns');
        const completion = runUpdateBatch(scope, [helper], item => runMachineItemUpdate(item, { scope }));
        await reading;
        const during = observeMachineUpdateRun(readMachineUpdateRuns(scope), helper.id).running;
        const batch = readUpdateBatch(scope);
        release(); await completion;
        expect(during).toBe(true);
        expect(batch).toEqual({ done: 0, total: 1, stopping: false });
    });

    it('reads exact current selectors and refuses an unmounted owner', async () => {
        const { scope } = await installOwner();
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        expect(await executor.execute('updates.get', {}, context)).toMatchObject({ ok: true, result: {
            groups: [{ groupId: 'machine:studio', target: { kind: 'machine', machineId: 'studio' }, items: [{
                itemId: cli.id, subject: { kind: 'happier-cli' }, currentVersion: cli.currentVersion,
                latestVersion: cli.latestVersion, action: 'update', batchEligible: true,
            }] }], batch: null,
        } });
        unregister?.(); unregister = undefined;
        expect(await executor.execute('updates.get', {}, context)).toMatchObject({ ok: false, errorCode: 'update_target_unavailable' });
        expect(starts()).toEqual([]);
    });
    it('projects helper progress only after approval dispatch and retains its real failure for retry', async () => {
        const { scope, replaceItems } = await installOwner();
        const helper: UpdateItem = { ...cli, id: 'studio:installable:gh', subject: { kind: 'installable', key: 'gh' } };
        replaceItems([helper]);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        const artifactId = await createUiApprovalRequest({ serverId: scope.serverId, actionId: 'machines.capabilities.install',
            actionInput: { machineId: 'studio', capabilityId: 'dep.gh', method: 'upgrade' }, actionRequestId: 'updates-helper' });
        expect(observeMachineUpdateRun(readMachineUpdateRuns(scope), helper.id).running).toBe(false);
        expect(starts()).toEqual([]);
        let release!: () => void;
        const installing = new Promise<void>(resolve => { release = resolve; });
        let entered!: () => void;
        const dispatched = new Promise<void>(resolve => { entered = resolve; });
        const boundary = rpc.getMockImplementation()!;
        rpc.mockImplementation(async request => {
            if (request.payload?.method === 'upgrade') {
                entered(); await installing;
                return { ok: false, error: { code: 'update-not-verified', message: 'Update failed.' }, logPath: '/logs/update.log' };
            }
            return boundary(request);
        });
        const replay = executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
        const admission = await Promise.race([
            dispatched.then(() => ({ kind: 'dispatched' as const })),
            replay.then(result => ({ kind: 'settled' as const, result })),
        ]);
        expect(admission).toEqual({ kind: 'dispatched' });
        expect(observeMachineUpdateRun(readMachineUpdateRuns(scope), helper.id)).toMatchObject({ running: true });
        release();
        await replay;
        expect(observeMachineUpdateRun(readMachineUpdateRuns(scope), helper.id)).toMatchObject({
            running: false, errorMessage: 'Update failed.', logPath: '/logs/update.log',
        });
    });
    it('settles an approved Tool upgrade through the daemon when the mounted row has changed', async () => {
        const { scope, replaceItems } = await installOwner();
        const helper: UpdateItem = { ...cli, id: 'studio:installable:gh', subject: { kind: 'installable', key: 'gh' },
            state: 'upToDate', action: { kind: 'none' } };
        replaceItems([helper]);
        const executor = createDefaultActionExecutor();
        const actionInput = { machineId: 'studio', capabilityId: 'dep.gh', method: 'upgrade' };
        const artifactId = await createUiApprovalRequest({ serverId: scope.serverId, actionId: 'machines.capabilities.install',
            actionInput, actionRequestId: 'updates-helper-stale-row' });
        const decide = { artifactId, decision: 'approve' };
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        const agent = { ...context, surface: 'agent', authority: 'account_automation' } as const;
        expect(await executor.execute('machines.capabilities.install', actionInput, { ...agent, expectedAccountId: 'other' }))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(starts()).toEqual([]);
        expect(await executor.execute('approval.request.decide', decide, context)).toMatchObject({
            ok: true, result: { status: 'executed', execution: { ok: true, result: { supported: true, response: { ok: true } } } },
        });
        expect(starts().map(([request]) => request.payload)).toEqual([{ id: 'dep.gh', method: 'upgrade' }]);
        await homes.setActionPolicy(scope.serverId, 'machines.capabilities.install', 'agent', 'allowed');
        expect(await executor.execute('machines.capabilities.install', actionInput, agent)).toMatchObject({
            ok: true, result: { supported: true, response: { ok: true } },
        });
        expect(starts().map(([request]) => request.payload)).toEqual([
            { id: 'dep.gh', method: 'upgrade' }, { id: 'dep.gh', method: 'upgrade' },
        ]);
    });
    it('keeps an explicit update proposal free of effects, then replays its exact target through the existing remote updater', async () => {
        const { scope } = await installOwner();
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        const artifactId = await createUiApprovalRequest({ serverId: scope.serverId, actionId: 'machines.cli.update',
            actionInput: { target: { kind: 'machine', machineId: 'studio' } }, actionRequestId: 'updates-cli' });
        expect(starts()).toEqual([]);
        expect(await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context))
            .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { status: 'requested' } } } });
        expect(starts().map(([request]) => [request.serverId, request.accountId, request.machineId, request.method]))
            .toEqual([[scope.serverId, 'alice', 'studio', RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE]]);
    });

    it('refuses withdrawn or foreign targets after approval without starting an updater', async () => {
        const { scope, replaceItems } = await installOwner();
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        const artifactId = await createUiApprovalRequest({ serverId: scope.serverId, actionId: 'updates.batch.start',
            actionInput: { groupId: 'machine:studio', itemIds: [cli.id] }, actionRequestId: 'updates-withdrawn' });
        replaceItems([{ ...cli, state: 'upToDate', action: { kind: 'none' } }]);
        expect(await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context))
            .toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'update_target_unavailable' } } });
        const foreignArtifactId = await createUiApprovalRequest({ serverId: scope.serverId, actionId: 'machines.cli.update',
            actionInput: { target: { kind: 'machine', machineId: 'other' } }, actionRequestId: 'updates-foreign' });
        expect(starts()).toEqual([]);
        expect(await executor.execute('approval.request.decide', { artifactId: foreignArtifactId, decision: 'approve' }, context))
            .toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'update_target_unavailable' } } });
        expect(starts()).toEqual([]);
    });

    it('uses the existing helper-before-CLI batch order and refuses a caller-authored row', async () => {
        const { scope, replaceItems } = await installOwner();
        const helper: UpdateItem = { ...cli, id: 'studio:installable:gh', subject: { kind: 'installable', key: 'gh' } };
        replaceItems([cli, helper]);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        const invalid = await executor.execute('updates.batch.start', { groupId: 'machine:studio', itemIds: ['made-up'] }, context);
        expect(invalid).toMatchObject({ ok: false, errorCode: 'update_target_unavailable' });
        expect(starts()).toEqual([]);
        const artifactId = await createUiApprovalRequest({ serverId: scope.serverId, actionId: 'updates.batch.start',
            actionInput: { groupId: 'machine:studio', itemIds: [cli.id, helper.id] }, actionRequestId: 'updates-order' });
        expect(starts()).toEqual([]);
        expect(await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, context))
            .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { status: 'requested' } } } });
        expect(starts().map(([request]) => request.payload.method ?? request.method)).toEqual(['upgrade', RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE]);
    });
});
