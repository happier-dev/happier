import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { buildSessionActionFieldOptionsResolver } = await import('@/components/sessions/actions/sessionActionFieldOptions');
const servedHomes: Awaited<ReturnType<typeof serveActionHomes>>[] = [];

const rpc = vi.hoisted(() => vi.fn());
// The daemon transport is the system boundary: the Action executor, the options owner, the
// Machine inventory and the published Run list schema stay real beneath it.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));

const MINUTE = 60_000;

function run(fields: Partial<DaemonExecutionRunEntry> & Pick<DaemonExecutionRunEntry, 'runId'>): DaemonExecutionRunEntry {
    return { pid: 123, happySessionId: null, callId: `call-${fields.runId}`, sidechainId: `side-${fields.runId}`,
        intent: 'review', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        runClass: 'bounded', ioMode: 'request_response', retentionPolicy: 'ephemeral',
        status: 'running', startedAtMs: Date.now() - 5 * MINUTE, updatedAtMs: Date.now(), ...fields };
}

const RUNS = [
    { ...run({ runId: 'run-review', happySessionId: 'session-one' }), display: { title: 'Review storefront' } },
    run({ runId: 'run-plan', happySessionId: 'session-two', intent: 'plan', status: 'succeeded', startedAtMs: Date.now() - 3 * 60 * MINUTE }),
    run({ runId: 'run-detached', intent: 'delegate', status: 'failed', startedAtMs: Date.now() - 20 * MINUTE }),
];

async function home() {
    const online = createHydratedPlainMachineFixture({ id: 'machine-one', accountId: 'alice', machine: { activeAt: Date.now() } });
    // A second Machine that last spoke a day ago: offline.
    const offline = createHydratedPlainMachineFixture({ id: 'machine-two', accountId: 'alice', machine: { active: false, activeAt: Date.now() - 24 * 60 * MINUTE } });
    const machines = [online, offline];
    // Each named Session says which Machine it runs on, as its Home does.
    const sessionMachines: Record<string, string> = { 'session-one': 'machine-one', 'session-two': 'machine-two' };
    const served = await serveActionHomes({ homes: [{ key: 'main', serverUrl: 'https://run-options.test', accountId: 'alice', currentAccount: true }],
        route: request => {
            const row = (machine: typeof online) => createPlainMachineRowFixture({ id: machine.id, accountId: request.accountId ?? 'alice',
                machine: { ...machine, access: undefined } });
            if (request.path === '/v1/machines') return Response.json(machines.map(row));
            if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body,
                id => { const machine = machines.find(candidate => candidate.id === id); return machine ? row(machine) : null; });
            const machine = machines.find(candidate => request.path === `/v1/machines/${candidate.id}`);
            if (machine) return Response.json({ machine: row(machine) });
            const sessionId = Object.keys(sessionMachines).find(id => request.path === `/v2/sessions/${id}`);
            if (sessionId) {
                const base = createSessionFixture({ id: sessionId });
                return Response.json(createPlainSessionByIdResponseFixture({ ...base,
                    metadata: { ...base.metadata, machineId: sessionMachines[sessionId] } as typeof base.metadata }));
            }
            return undefined;
        } });
    servedHomes.push(served);
    await sync.awaitBootstrapForegroundAcquisition();
    await publishMachineInventoryForTest({ serverId: served.homes.main!.id, accountId: 'alice' }, machines);
    return served.homes.main!.id;
}

type RunChoices = { options: Array<{ value: unknown; label: string; description?: string }>;
    optionsSourceId: string; executionRunDetails?: Array<Record<string, unknown>> };

function resolveRunOptions(serverId: string, draftInput: Record<string, unknown>, actionId = 'execution.run.get',
    context: Record<string, unknown> = {}) {
    // The form names only its field: the Action's own declaration says where the field's choices come from.
    return createDefaultActionExecutor().execute('action.options.resolve',
        { actionId, fieldPath: 'runId', draftInput }, { surface: 'ui', serverId, ...context });
}

/** What the App paints: the options owner's facts worded by the App's own Run, status and time owners. */
function paint(result: unknown) {
    const choices = (result as { result: RunChoices }).result;
    return buildSessionActionFieldOptionsResolver({ [choices.optionsSourceId]: choices.options } as never,
        { executionRunDetails: choices.executionRunDetails } as never)({ optionsSourceId: choices.optionsSourceId });
}

afterEach(async () => { standardCleanup(); for (const served of servedHomes.splice(0)) await served.dispose(); rpc.mockReset(); });

describe('Run id choices in Action forms', () => {
    it('offers the Machine’s Runs as facts the App words, narrowed by the form’s Session, without an approval', async () => {
        const serverId = await home();
        rpc.mockResolvedValue({ runs: RUNS });

        const narrowed = await resolveRunOptions(serverId, { sessionId: 'session-one', includeStructured: false });
        expect(narrowed, JSON.stringify(narrowed)).toMatchObject({ ok: true, result: {
            executionRunDetails: [{ runId: 'run-review', intent: 'review', status: 'running', title: 'Review storefront' }] } });
        const narrowedChoices = paint(narrowed);
        expect(narrowedChoices.map(option => option.value)).toEqual(['run-review']);
        expect(narrowedChoices[0]).toMatchObject({ label: 'Review storefront' });
        expect(narrowedChoices[0]?.description).toContain('sessionAgentActivity.status.running');
        expect(narrowedChoices[0]?.description).toContain('time.minutesAgo(count=5)');

        const detached = await resolveRunOptions(serverId, { sessionId: null });
        expect(paint(detached).map(option => option.value)).toEqual(['run-detached']);

        // Another Run Action form with no Session reads every Run, newest first, each named by its work.
        const all = paint(await resolveRunOptions(serverId, {}, 'execution.run.stop'));
        expect(all.map(option => option.value)).toEqual(['run-review', 'run-detached', 'run-plan']);
        expect(all.map(option => option.label)).toEqual(['Review storefront', 'runPage.intentTitles.delegate', 'runPage.intentTitles.plan']);
        expect(rpc.mock.calls.every(([request]) => request.method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toBe(true);
    });

    it('answers a detached Run request with detached Runs even when the form opened inside a Session', async () => {
        const serverId = await home();
        rpc.mockResolvedValue({ runs: RUNS });
        const choices = await resolveRunOptions(serverId, {}, 'execution.run.permission.respond',
            { defaultSessionId: 'session-one', defaultSessionMachineId: 'machine-one' });
        expect(paint(choices).map(option => option.value)).toEqual(['run-detached']);
    });

    it('says a named Session’s Machine is offline instead of reading another Machine as no Runs', async () => {
        const serverId = await home();
        rpc.mockResolvedValue({ runs: RUNS });
        expect(await resolveRunOptions(serverId, { sessionId: 'session-two' })).toMatchObject({ ok: false, errorCode: 'machine_offline' });
    });

    it('reads an empty list as no Runs and keeps a Machine’s refusal as its own typed cause', async () => {
        const serverId = await home();
        rpc.mockResolvedValue({ runs: [] });
        expect(await resolveRunOptions(serverId, {})).toMatchObject({ ok: true, result: { options: [] } });
        rpc.mockRejectedValue(new RpcError('Daemon is unavailable', 'RPC_FORBIDDEN'));
        expect(await resolveRunOptions(serverId, {})).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
    });
});
