import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readMachineTargetedActionRpcInputV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import {
    MachineProcessesKillInputV1Schema,
    MachineProcessesListInputV1Schema,
    MachineProcessesStopInputV1Schema,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';

import { createProcessActionExecutor } from '../../../../../cli/src/daemon/processes/actions/processActionExecutor';
import { createProcessOwnershipRuntime } from '../../../../../cli/src/daemon/processes/ownership/processOwnershipRuntime';
import type { ProcessCensusRow } from '../../../../../cli/src/processes/census/processCensus';
import { createMachineProcessesView } from '../../../../../cli/src/daemon/processes/view/createMachineProcessesView';
import { createStopSession } from '../../../../../cli/src/daemon/sessions/stopSession';
import { legacyPidSessionTrackingKey } from '../../../../../cli/src/daemon/sessions/sessionTrackingKey';
import { createMachineVitalsSampler } from '../../../../../cli/src/daemon/vitals/createMachineVitalsSampler';
import { emptyVitalsHistoryStore } from '../../../../../cli/src/daemon/vitals/history/emptyVitalsHistoryStore.testkit';
import { createTerminalAttachmentId } from '../../../../../cli/src/terminal/attachment/terminalAttachmentInfo';

installDisconnectedServerSocketBoundary();

// Reading a named Session's content is the network; these tests start no sync runtime.
vi.mock('@/sync/sync', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    sync: { hydrateSessionListRows: async () => undefined, getAccountEncryptionObservationBinding: () => undefined },
}));
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(transport.rpc);
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { machineProcessesStore } = await import('@/sync/domains/machines/processes/machineProcessesStore');
const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
const { MachineProcessesTab } = await import('./MachineProcessesTab');
const { MachinePageStateContext } = await import('@/components/machines/page/machinePageContext');
const { useManagedEnrolledMachine } = await import('@/components/settings/machines/managed/useManagedEnrolledMachine');
const { readPresentationNotice, retirePresentationNotice } =
    await import('@/components/sessions/presentation/presentationNotices');
await import('@/sync/ops/actions/defaultActionExecutor');

const machineId = 'machine';
const accountId = 'owner';
const sessionId = 'file-search';
const rowKey = 'o:session:file-search';
const requester = { accountId, custodianAccountId: accountId, isCustodian: true, canReadEnvironment: async () => false };
const owner = { kind: 'session', sessionId } as const;
const workingMemoryBytes = 16 * 1024 * 1024;

function createDaemonProcesses(state: 'refused' | 'survived' | 'ended') {
    const daemonPid = process.pid;
    const sessionPid = daemonPid + 1;
    const daemonScopeKey = '123456789abc';
    const nativeRow = (pid: number, name: string): ProcessCensusRow => ({
        pid, ppid: 1, pgid: pid, name,
        start: { startTimeMs: 1_000, native: `darwin-proc:${pid}:0:${pid}` },
        principal: { kind: 'uid', value: '501' },
        memory: { bytes: workingMemoryBytes, kind: 'rss' },
        cpuTimeUs: 0,
    });
    const runner = nativeRow(sessionPid, 'happier');
    const daemon = nativeRow(daemonPid, 'happier-daemon');
    let running = true;
    const trackingKey = legacyPidSessionTrackingKey(sessionPid);
    const attachmentId = createTerminalAttachmentId();
    const stop = createStopSession({
        trackedSessionsByKey: state === 'ended' ? new Map([[trackingKey, {
            trackingKey, pid: sessionPid, startedBy: 'terminal', happySessionId: sessionId,
            spawnOptions: { directory: '/repo', terminal: { mode: 'zellij' } },
        }]]) : new Map(),
        // Native attachment and runner observations are the only substituted Stop boundaries.
        readHostAttachmentState: async () => {
            if (state === 'refused') throw Object.assign(new Error('Private attachment path'), { code: 'EACCES' });
            if (state === 'survived') return { status: 'absent' };
            return { status: 'present', info: {
                version: 2, attachmentId, sessionId, updatedAt: 1,
                handle: { attachmentId, kind: 'zellij', sessionName: sessionId, paneId: 'terminal_1', socketDir: '/fixture/zellij',
                    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } },
            } };
        },
        readTerminalAttachmentInfo: async () => null,
        areTrackedRunnersExited: async () => true,
        waitForTrackedRunnersExit: async () => true,
        terminalHostAdapters: { zellij: {
            kind: 'zellij',
            createOrAttachHost: async () => { throw new Error('Unexpected terminal start'); },
            injectUserPrompt: async () => { throw new Error('Unexpected terminal input'); },
            interruptTurn: async () => { throw new Error('Unexpected terminal interrupt'); },
            evaluateLiveness: async () => ({ paneAlive: running, observedAt: Date.now() }),
            dispose: async () => { running = false; },
        } },
        removeHostAttachmentInfo: async () => { throw Object.assign(new Error('Private descriptor path'), { code: 'EPERM' }); },
    });
    const censusDependencies = {
        platform: 'darwin' as const, selfPid: daemonPid, helperExecutablePath: '/fixture/helper',
        async execFile() {
            return { stdout: JSON.stringify({ v: 1, capturedAtMs: Date.now(), logicalCpus: 4, rows: running ? [daemon, runner] : [daemon] }) };
        },
    };
    const ownership = createProcessOwnershipRuntime({
        platform: 'darwin', selfPid: daemonPid, daemonScopeKey, censusDependencies,
        listRoots: () => running ? [{ owner, pid: runner.pid, start: runner.start, live: true, ownerCreatedAtMs: 0 }] : [],
    });
    const leftBehind = { confirmed: () => [], observe: async () => undefined };
    const actions = createProcessActionExecutor({
        ownership, leftBehind, requesterForOwner: () => requester, allProcessesVisible: () => false,
        platform: 'darwin', selfPid: daemonPid,
        stopOwner: () => stop(sessionId),
        systemBoundary: { platform: 'darwin', censusDependencies, kill: () => {}, wait: async () => {} },
    });
    const vitals = createMachineVitalsSampler({
        historyStore: emptyVitalsHistoryStore,
        readers: { read: async () => ({ state: 'unavailable', reason: 'helper_missing' }) },
    });
    const view = createMachineProcessesView({
        processOwnershipRuntime: ownership, leftBehind, machineVitals: vitals, platform: 'darwin', selfPid: daemonPid,
        bootTimeMs: 0, allProcessesVisible: () => false, requesterForOwner: () => requester,
    });
    onTestFinished(async () => { view.dispose(); await vitals.stop(); });
    return { actions, view, isRunning: () => running };
}

async function mount(state: Parameters<typeof createDaemonProcesses>[0]) {
    const daemon = createDaemonProcesses(state);
    const serverId = await home.addHome({
        name: 'Processes Home', serverIdentityId: 'srv_process_results', serverUrl: 'https://process-results.test',
        accountId, currentAccount: true,
    });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'machines.processes.stop': ['ui'], 'machines.processes.kill': ['ui'] } },
    } }, version: 1 } });
    const machine = createMachineFixture({
        id: machineId, storageMode: 'plain', activeAt: Date.now(),
        metadata: { host: 'dev-mac', platform: 'darwin', happyCliVersion: '0.3.0', homeDir: '/Users/dev', happyHomeDir: '/Users/dev/.happier' },
        access: { role: 'manage', custodian: { accountId, displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
    });
    await publishMachineInventoryForTest({ serverId, accountId }, [machine]);
    transport.rpc.mockImplementation(async ({ method, payload }: Readonly<{ method: string; payload: unknown }>) => {
        switch (method) {
            case RPC_METHODS.MACHINES_PROCESSES_LIST: {
                const input = MachineProcessesListInputV1Schema.parse(readMachineTargetedActionRpcInputV1(payload));
                if (input.view === 'session-summary') throw new Error('Unexpected Session summary');
                return daemon.view.list(input, { ...requester, serverId });
            }
            case RPC_METHODS.MACHINES_PROCESSES_STOP:
                return daemon.actions.executeStop(MachineProcessesStopInputV1Schema.parse(readMachineTargetedActionRpcInputV1(payload)), requester);
            case RPC_METHODS.MACHINES_PROCESSES_KILL:
                return daemon.actions.executeKill(MachineProcessesKillInputV1Schema.parse(readMachineTargetedActionRpcInputV1(payload)), requester);
            case RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT:
                return { protocolVersion: 1, result: { ok: false, reasonCode: 'capture_source_unavailable' } };
            default:
                return new Promise(() => {});
        }
    });
    function ProcessPage() {
        const managedEnrolled = useManagedEnrolledMachine({ serverId, enrolledMachineId: undefined });
        return (
            <MachinePageStateContext.Provider value={{
                target: { machineId, serverId, requestedServerId: serverId, activeServerId: serverId,
                    machine, machineName: 'dev-mac', machineSentenceName: 'dev-mac', online: true,
                    isServerSwitching: false, isHydratingMachine: false, switchReady: true },
                managedEnrolled, refreshKey: 0, reload: async () => {},
            }}>
                <MachineProcessesTab machineId={machineId} serverId={serverId} machineName="dev-mac" online
                    params={{ id: 'processes' }} setParams={() => {}} />
            </MachinePageStateContext.Provider>
        );
    }
    const screen = await renderScreen(
        <AuthProvider initialCredentials={{ token: createAccountTokenForTests(accountId, { currentAccount: true }) }}>
            <ProcessPage />
        </AuthProvider>,
    );
    onTestFinished(() => screen.unmount());
    await waitForHomeGovernance(async () => {
        await measureMountedCollections(screen, { width: 1200 });
        expect(screen.findByTestId(`machine-processes-row-${rowKey}`)).not.toBeNull();
    });
    return { screen, daemon };
}

afterEach(async () => {
    standardCleanup();
    retirePresentationNotice();
    machineProcessesStore.reset();
    machineResourceStore.reset();
    transport.rpc.mockReset();
    await home.reset();
});

describe.each(['stop', 'kill-tree'] as const)('Processes %s result from the daemon', action => {
    it.each([
        { state: 'refused', code: 'missing_topology_proof' },
        { state: 'survived', code: 'termination_unverified' },
        { state: 'ended', code: 'terminal_attachment_descriptor_retirement_failed' },
    ] as const)('presents the typed $state outcome alongside the matching row and memory state', async ({ state, code }) => {
        const { screen, daemon } = await mount(state);
        const menu = screen.root.findAll(node => node.props.testID === `machine-processes-menu-${rowKey}`
            && typeof node.props.onSelect === 'function')[0];
        expect(menu).toBeDefined();
        await act(async () => { menu!.props.onSelect(action); });
        const ended = state === 'ended';
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(daemon.isRunning()).toBe(!ended);
            expect(screen.findByTestId(`machine-processes-row-${rowKey}`) !== null).toBe(!ended);
            expect(screen.findByTestId('machine-processes-freed') !== null).toBe(ended && action === 'stop');
            expect(readPresentationNotice()).toMatchObject({ severity: 'warning', code });
        });
        if (state === 'refused') {
            expect(readPresentationNotice()?.message).toContain('verify which terminal belongs');
            // Said once, in the notice; the row itself stays.
            expect(screen.getTextContent()).not.toContain('verify which terminal belongs');
        }
        if (state === 'ended') {
            expect(readPresentationNotice()?.message).toContain('Ended');
            expect(readPresentationNotice()?.message).toContain('terminal attachment');
        }
    });
});
