import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const servedHomes: Awaited<ReturnType<typeof serveActionHomes>>[] = [];

const rpc = vi.hoisted(() => vi.fn());
// The daemon transport is the system boundary: the Action executor, the options owner, the
// Machine inventory and the published Run list schema stay real beneath it.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));

const MINUTE = 60_000;

function run(fields: Partial<DaemonExecutionRunEntry> & Pick<DaemonExecutionRunEntry, 'runId'>): DaemonExecutionRunEntry {
    return { pid: 123, happySessionId: null, callId: `call-${fields.runId}`, sidechainId: `side-${fields.runId}`,
        intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        runClass: 'bounded', ioMode: 'request_response', retentionPolicy: 'ephemeral',
        status: 'running', startedAtMs: Date.now() - 5 * MINUTE, updatedAtMs: Date.now(), ...fields };
}

const RUNS = [
    { ...run({ runId: 'run-review', happySessionId: 'session-one' }), display: { title: 'Review storefront' } },
    run({ runId: 'run-plan', happySessionId: 'session-two', intent: 'plan', status: 'succeeded', startedAtMs: Date.now() - 3 * 60 * MINUTE }),
    run({ runId: 'run-detached', intent: 'delegate', status: 'failed', startedAtMs: Date.now() - 20 * MINUTE }),
];

async function home() {
    const machine = createHydratedPlainMachineFixture({ id: 'machine-one', accountId: 'alice', machine: { activeAt: Date.now() } });
    const served = await serveActionHomes({ homes: [{ key: 'main', serverUrl: 'https://run-options.test', accountId: 'alice', currentAccount: true }],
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
    return served.homes.main!.id;
}

function resolveRunOptions(serverId: string, draftInput: Record<string, unknown>, actionId = 'execution.run.get') {
    // The form names only its field: the Action's own declaration says where the field's choices come from.
    return createDefaultActionExecutor().execute('action.options.resolve',
        { actionId, fieldPath: 'runId', draftInput }, { surface: 'ui', serverId });
}

afterEach(async () => { standardCleanup(); for (const served of servedHomes.splice(0)) await served.dispose(); rpc.mockReset(); });

describe('Run id choices in Action forms', () => {
    it('offers the Machine’s Runs by what they are, narrowed by the form’s Session, without an approval', async () => {
        const serverId = await home();
        rpc.mockResolvedValue({ runs: RUNS });

        const narrowed = await resolveRunOptions(serverId, { sessionId: 'session-one', includeStructured: false });
        expect(narrowed, JSON.stringify(narrowed)).toMatchObject({ ok: true });
        const narrowedOptions = (narrowed as { result: { options: Array<{ value: unknown; label: string; description?: string }> } }).result.options;
        expect(narrowedOptions.map(option => option.value)).toEqual(['run-review']);
        expect(narrowedOptions[0]).toMatchObject({ label: 'Review storefront' });
        expect(narrowedOptions[0]?.description).toMatch(/Running/);
        expect(narrowedOptions[0]?.description).toMatch(/5 min/);

        const detached = await resolveRunOptions(serverId, { sessionId: null });
        expect((detached as { result: { options: Array<{ value: unknown }> } }).result.options.map(option => option.value)).toEqual(['run-detached']);

        // Another Run Action form with no Session reads every Run, newest first, each named by its work.
        const all = await resolveRunOptions(serverId, {}, 'execution.run.stop');
        const allOptions = (all as { result: { options: Array<{ value: unknown; label: string }> } }).result.options;
        expect(allOptions.map(option => option.value)).toEqual(['run-review', 'run-detached', 'run-plan']);
        for (const option of allOptions) expect(option.label).not.toBe(option.value);
        expect(rpc.mock.calls.every(([request]) => request.method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toBe(true);
    });

    it('reads an empty list as no Runs and keeps a Machine’s refusal as its own typed cause', async () => {
        const serverId = await home();
        rpc.mockResolvedValue({ runs: [] });
        expect(await resolveRunOptions(serverId, {})).toMatchObject({ ok: true, result: { options: [] } });
        rpc.mockRejectedValue(new RpcError('Daemon is unavailable', 'RPC_FORBIDDEN'));
        expect(await resolveRunOptions(serverId, {})).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
    });
});
