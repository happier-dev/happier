import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';
import { EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 } from '@happier-dev/protocol/execution/runs/activityV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { notifyExecutionRunActivityFromUpdate, notifyExecutionRunActivityReconnect } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { useMachineExecutionRuns, type MachineExecutionRunsInput } from './useMachineExecutionRuns';
import { MachineWorkingCountsProvider } from '@/components/machines/work/machineWorkingCounts';
import { MachineWorkHereSection } from '@/components/machines/page/MachineWorkHereSection';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const workflowRunListActions = await import('@/sync/domains/workflows/workflowRunListActions');
await import('@/sync/ops/actions/defaultActionExecutor');
const servedHomes: Awaited<ReturnType<typeof serveActionHomes>>[] = [];

const rpc = vi.hoisted(() => vi.fn());
// Daemon transport is the system boundary. The Action executor, policy, output
// schema and machine-qualified activity delivery remain real beneath the hook.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));

function run(status: DaemonExecutionRunEntry['status'] = 'running'): DaemonExecutionRunEntry {
    return { pid: 123, happySessionId: null, runId: 'run-one', callId: 'call-one', sidechainId: 'side-one',
        intent: 'review', backendTarget: { kind: 'backend', backendId: 'claude' },
        runClass: 'bounded', ioMode: 'request_response', retentionPolicy: 'ephemeral',
        status, startedAtMs: 100, updatedAtMs: 100, display: { title: 'Review storefront' } };
}

async function home() {
    const machine = createHydratedPlainMachineFixture({ id: 'machine-one', accountId: 'alice', machine: { activeAt: Date.now() } });
    const served = await serveActionHomes({ homes: [{ key: 'main', serverUrl: 'https://machine-run-hook.test', accountId: 'alice', currentAccount: true }],
        route: request => {
            const currentMachine = createPlainMachineRowFixture({ id: machine.id, accountId: request.accountId ?? 'alice',
                machine: { ...machine, access: undefined } });
            if (request.path === '/v1/machines') return Response.json([currentMachine]);
            if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body, id => id === machine.id ? currentMachine : null);
            if (request.path === `/v1/machines/${machine.id}`) return Response.json({ machine: currentMachine });
            return undefined;
        } });
    servedHomes.push(served);
    await sync.awaitBootstrapForegroundAcquisition();
    await publishMachineInventoryForTest({ serverId: served.homes.main!.id, accountId: 'alice' }, [machine]);
    return served;
}

afterEach(async () => { standardCleanup(); for (const served of servedHomes.splice(0)) await served.dispose(); rpc.mockReset(); vi.restoreAllMocks(); });

describe('useMachineExecutionRuns', () => {
    it('keeps Stop available for the latest Run when showing finished Runs on a Machine', async () => {
        const served = await home();
        const machine = createHydratedPlainMachineFixture({ id: 'machine-one', accountId: 'alice', machine: { activeAt: Date.now() } });
        const serverId = served.homes.main!.id;
        const finished = Array.from({ length: 20 }, (_, index) => ({ ...run('succeeded'), runId: `done-${index}` }));
        const live = { ...run(), startedAtMs: 200, updatedAtMs: 200 };
        rpc.mockResolvedValue({ runs: [...finished, live] });
        const { MachineRunsSection } = await import('@/components/machines/runs/MachineRunsSection');
        const { ExecutionRunRow } = await import('@/components/sessions/runs/ExecutionRunRow');
        const { Switch } = await import('@/components/ui/forms/Switch');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl(served.homes.main!.serverUrl);
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MachineRunsSection machine={machine} serverId={serverId}
                online isServerSwitching={false} refreshKey={0} />
        </InjectedAuthProvider>);
        const rows = () => screen.findAllByType(ExecutionRunRow);
        await vi.waitFor(() => expect(rows().map(row => row.props.run.runId)).toEqual([live.runId]));

        await act(async () => screen.findByType(Switch).props.onValueChange(true));
        expect(rows().find(row => row.props.run.runId === live.runId)?.props.rightAccessory).toBeTruthy();
        expect(rows()).toHaveLength(21);
    });

    it('reads once on open, stays idle on unrelated activity, and reads current runs on machine activity and reconnect', async () => {
        const served = await home();
        rpc.mockResolvedValue({ runs: [run()] });
        const serverId = served.homes.main!.id;
        const input: MachineExecutionRunsInput = { accountScope: createServerAccountScope(serverId, 'alice'), machineId: 'machine-one', enabled: true };
        const hook = await renderHook((props: MachineExecutionRunsInput) => useMachineExecutionRuns(props), { initialProps: input });
        await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('loaded'));
        expect(hook.getCurrent().state.runs[0]?.status).toBe('running');
        const reads = () => rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST).length;
        expect(reads()).toBe(1);
        for (let index = 0; index < 100; index++) {
            notifyExecutionRunActivityFromUpdate(serverId, { type: 'execution-run-updated', machineId: 'other-machine', runId: 'other-run' });
            notifyExecutionRunActivityFromUpdate('other-home', { type: 'execution-run-updated', machineId: 'machine-one', runId: 'run-one' });
        }
        await flushHookEffects();
        expect(reads()).toBe(1);
        for (let index = 0; index < 3; index++) {
            await act(async () => { notifyExecutionRunActivityFromUpdate(serverId, {
                type: EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1, machineId: 'machine-one', runId: 'run-one',
            }); });
            await flushHookEffects();
            expect(reads()).toBe(1);
        }
        rpc.mockResolvedValue({ runs: [run('succeeded')] });
        await act(async () => { notifyExecutionRunActivityFromUpdate(serverId, { type: 'execution-run-updated', machineId: 'machine-one', runId: 'run-one' }); });
        await vi.waitFor(() => expect(hook.getCurrent().state.runs[0]?.status).toBe('succeeded'));
        expect(reads()).toBe(2);
        rpc.mockResolvedValue({ runs: [] });
        await act(async () => { notifyExecutionRunActivityReconnect(serverId); });
        await vi.waitFor(() => expect(hook.getCurrent().state.runs).toEqual([]));
        expect(reads()).toBe(3);
        await hook.rerender({ ...input, enabled: false });
        notifyExecutionRunActivityReconnect(serverId);
        await flushHookEffects();
        expect(reads()).toBe(3);
        rpc.mockResolvedValue({ runs: [run()] });
        await hook.rerender(input);
        await vi.waitFor(() => expect(hook.getCurrent().state.runs[0]?.status).toBe('running'));
        expect(reads()).toBe(4);
        await hook.unmount();
        notifyExecutionRunActivityReconnect(serverId);
        await flushHookEffects();
        expect(reads()).toBe(4);
    });

    it('retains the last good rows on refresh failure and discards another machine’s rows on retarget', async () => {
        const served = await home();
        rpc.mockResolvedValue({ runs: [run()] });
        const input: MachineExecutionRunsInput = { accountScope: createServerAccountScope(served.homes.main!.id, 'alice'), machineId: 'machine-one', enabled: true };
        const hook = await renderHook((props: MachineExecutionRunsInput) => useMachineExecutionRuns(props), { initialProps: input });
        await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('loaded'));
        const rows = hook.getCurrent().state.runs;
        rpc.mockRejectedValue(new RpcError('Daemon is unavailable', 'RPC_FORBIDDEN'));
        await act(async () => { hook.getCurrent().refresh(); });
        await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('error'));
        expect(hook.getCurrent().state.runs).toBe(rows);
        expect(hook.getCurrent().state).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
        await hook.rerender({ ...input, machineId: 'other-machine', enabled: false });
        expect(hook.getCurrent().state.runs).toEqual([]);
    });

    it('updates the visible Work here row from the daemon’s actual Run facts', async () => {
        const served = await home();
        const serverId = served.homes.main!.id;
        rpc.mockResolvedValue({ runs: [run()] });
        const screen = await renderScreen(<MachineWorkingCountsProvider>
            <MachineWorkHereSection machineId="machine-one" serverId={serverId}
                accountScope={createServerAccountScope(serverId, 'alice')} online isServerSwitching={false} />
        </MachineWorkingCountsProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Review storefront'));
        rpc.mockRejectedValue(new RpcError('Run access was refused', 'RPC_FORBIDDEN'));
        await act(async () => { notifyExecutionRunActivityReconnect(serverId); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Run access was refused'));
        expect(screen.getTextContent()).toContain('Review storefront');
        rpc.mockResolvedValue({ runs: [run('succeeded')] });
        await act(async () => { notifyExecutionRunActivityFromUpdate(serverId,
            { type: 'execution-run-updated', machineId: 'machine-one', runId: 'run-one' }); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('localServices.pane.nothingRunning'));
        expect(screen.getTextContent()).not.toContain('Review storefront');
        rpc.mockRejectedValue(new RpcError('Run access was refused', 'RPC_FORBIDDEN'));
        await act(async () => { notifyExecutionRunActivityReconnect(serverId); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Run access was refused'));
    });

    it.each([true, false])('names the viewer’s newest active Workflow in the Work here row (online %s)', async (online) => {
        const served = await home();
        const serverId = served.homes.main!.id;
        rpc.mockResolvedValue({ runs: [] });
        const runs = [createWorkflowRunSummaryFixture({ id: 'nightly', state: 'running', machineId: 'machine-one', ownerAccountId: 'alice' })];
        vi.spyOn(workflowRunListActions, 'listWorkflowRuns').mockResolvedValue({ runs, nextCursor: undefined,
            metadataByRunId: { nightly: { kind: 'available', value: { title: 'Nightly e2e' } } } });
        const screen = await renderScreen(<MachineWorkingCountsProvider>
            <MachineWorkHereSection machineId="machine-one" serverId={serverId}
                accountScope={createServerAccountScope(serverId, 'alice')} online={online} isServerSwitching={false} />
        </MachineWorkingCountsProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Nightly e2e · workflows.runState.running'));
        if (online) await vi.waitFor(() => expect(rpc).toHaveBeenCalled());
        await flushHookEffects();
        expect(screen.getTextContent()).not.toContain('localServices.pane.nothingRunning');
    });

    it('clears retained Run titles when another Account opens the same machine and role without remounting', async () => {
        const served = await home();
        const serverId = served.homes.main!.id;
        rpc.mockResolvedValue({ runs: [{ ...run(), display: { title: 'Alice private review' } }] });
        const input = { machineId: 'machine-one', enabled: true,
            accountScope: createServerAccountScope(serverId, 'alice') };
        const hook = await renderHook((props: typeof input) => useMachineExecutionRuns(props), { initialProps: input });
        await vi.waitFor(() => expect(hook.getCurrent().state.runs[0]?.display).toMatchObject({ title: 'Alice private review' }));
        const nextRuns = createDeferred<{ runs: DaemonExecutionRunEntry[] }>();
        rpc.mockReturnValue(nextRuns.promise);
        await act(async () => { await served.switchAccount('main', 'bob'); });
        await hook.rerender({ ...input, accountScope: createServerAccountScope(serverId, 'bob') });
        try {
            expect(hook.getCurrent().state.runs).toEqual([]);
        } finally {
            await act(async () => { nextRuns.resolve({ runs: [{ ...run(), display: { title: 'Bob review' } }] }); });
        }
        await vi.waitFor(() => expect(hook.getCurrent().state.runs[0]?.display).toMatchObject({ title: 'Bob review' }));
    });
});
