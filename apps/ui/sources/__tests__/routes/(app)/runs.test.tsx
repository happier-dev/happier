import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { ScrollView } from 'react-native';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { DaemonExecutionRunEntrySchema, DaemonExecutionRunListResponseSchema, type DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';
import { ExecutionRunGetRequestSchema, ExecutionRunGetResponseSchema, ExecutionRunStopRequestSchema } from '@happier-dev/protocol/execution/runs/index';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { publishMachineWorkSummaryChanged } from '@/sync/store/domains/machines';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { flushHookEffects, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture as createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRouteRootCommonModuleMocks } from '../routeRootTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const HOME_A = 'srv_server-a';
const HOME_B = 'srv_server-b';
const ACCOUNT = 'runs-account';
const homeUrls: Record<string, string> = { [HOME_A]: 'https://runs-a.test', [HOME_B]: 'https://runs-b.test' };
const { createExpoRouterMock, createStackOptionsCapture } = await import('@/dev/testkit/mocks/router');
const routerPushSpy = vi.fn();
const stackOptionsCapture = createStackOptionsCapture();
const routerMock = createExpoRouterMock({ router: { push: routerPushSpy }, stackOptionsCapture });
vi.doMock('expo-router', () => routerMock.module);
installRouteRootCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module,
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// These responders are the external daemon/Session Socket boundary, not domain-function mocks.
const daemonListRpc = vi.fn(async (..._args: [string, Record<string, unknown>?]): Promise<{ runs: DaemonExecutionRunEntry[] }> => ({ runs: [] }));
const daemonGetRpc = vi.fn(async (_machineId: string, _runId: string, _serverId: string): Promise<unknown> => ({
    ok: false, errorCode: 'execution_run_not_found', error: 'Not found',
}));
const sessionStopRpc = vi.fn(async (..._args: [string, { runId: string }, { serverId: string }]) => ({ ok: true as const }));
const machineStopRpc = vi.fn(async (..._args: [string, string, { serverId: string }]) => ({ ok: true as const }));
const detachedStopRpc = vi.fn(async (..._args: [string, { runId: string }, { serverId: string }]) => ({ ok: true as const }));
const daemonListSignals: AbortSignal[] = [];
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installSessionActionRpcBoundary(async (request, context) => {
    const serverId = Object.keys(homeUrls).find(id => homeUrls[id] === context.serverUrl?.replace(/\/+$/, ''));
    if (!serverId) throw new Error('Unexpected execution Run Home');
    const separator = request.method.indexOf(':');
    const targetId = request.method.slice(0, separator);
    const method = request.method.slice(separator + 1);
    if (method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST) {
        daemonListSignals.push(context.signal);
        expect(request.params).toEqual({});
        return DaemonExecutionRunListResponseSchema.parse(await daemonListRpc(targetId, { serverId }));
    }
    if (method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) {
        return daemonGetRpc(targetId, ExecutionRunGetRequestSchema.parse(request.params).runId, serverId);
    }
    if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) {
        const parsed = ExecutionRunStopRequestSchema.parse(request.params);
        if (targetId === 'machine-1') return detachedStopRpc(targetId, parsed, { serverId });
        return sessionStopRpc(targetId, parsed, { serverId });
    }
    if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
    if (method === RPC_METHODS.STOP_SESSION) {
        if (!request.params || typeof request.params !== 'object' || !('sessionId' in request.params)
            || typeof request.params.sessionId !== 'string') throw new Error('Malformed daemon Session-stop request');
        return machineStopRpc(targetId, request.params.sessionId, { serverId });
    }
    // Optional daemon probes retain the real unsupported-method classification.
    throw Object.assign(new Error('Fixture daemon method is unavailable'), { code: 'RPC_METHOD_NOT_AVAILABLE' });
});
await loadSyncSingletonForTests();
const disposeActionLoader = await installRealActionExecutorModuleLoader();
const { default: Screen } = await import('@/app/(app)/runs');
const { ExecutionRunRow } = await import('@/components/sessions/runs/ExecutionRunRow');
const { Modal } = await import('@/modal');
const { Item } = await import('@/components/ui/lists/Item');
const { CountedDisclosureItem } = await import('@/components/ui/lists/CountedDisclosureItem');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { sync } = await import('@/sync/sync');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const initialState = storage.getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let homeProfileIds: Record<string, string> = {};
const machineListState: { byServerId: Record<string, Machine[]> } = { byServerId: {} };
let scopesReady = false;
function serveMachineInventory(serverId: string, machines: readonly Machine[]) {
    const rows = machines.map(machine => ({ ...createPlainMachineRowFixture({ id: machine.id, accountId: ACCOUNT, machine }),
        active: machine.active, activeAt: machine.activeAt, metadataVersion: machine.metadataVersion,
        metadata: encodePlainMachineStoredContent(MachinePublishedMetadataV1Schema.parse(machine.metadata)),
    }));
    const profileId = homeProfileIds[serverId]!;
    homes.answer(profileId, '/v1/machines', { body: rows });
    // Runs supplies the captured Account id, so its real RPC owner uses the
    // scoped transport and freshly opens this exact Machine before issuance.
    for (const machine of rows) homes.answer(profileId, `/v1/machines/${machine.id}`, { body: { machine } });
    homes.answer(profileId, 'POST /v1/machines/read-batch', { select: async input => ({
        body: await createMachineReadBatchResponseFixture(input, id => rows.find(machine => machine.id === id) ?? null).json(),
    }) });
}
function AccountBoundary({ children }: React.PropsWithChildren) {
    const bindings = useServerCredentialAccountScopeBindings([HOME_A, HOME_B]);
    scopesReady = [HOME_A, HOME_B].every(serverId => bindings.get(serverId)?.isCurrent() === true);
    if (!connection) throw new Error('Runs Account is not restored');
    return <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>;
}
afterAll(() => disposeActionLoader());

describe('Runs screen', () => {
    function createExecutionRun(overrides: Partial<DaemonExecutionRunEntry> & Pick<DaemonExecutionRunEntry, 'runId'>): DaemonExecutionRunEntry {
        const { runId, ...rest } = overrides;
        return DaemonExecutionRunEntrySchema.parse({
            happyHomeDir: '/tmp/happier-test-home',
            pid: 123,
            happySessionId: 'sess-1',
            runId,
            callId: 'call-1',
            sidechainId: 'side-1',
            intent: 'review',
            backendTarget: { kind: 'backend', backendId: 'codex' },
            runClass: 'bounded',
            ioMode: 'request_response',
            retentionPolicy: 'ephemeral',
            status: 'running',
            startedAtMs: 1_700_000_000_000,
            updatedAtMs: 1_700_000_000_000,
            ...rest,
        });
    }

    function createRunGetReply(run: DaemonExecutionRunEntry, latestToolResult: string) {
        return ExecutionRunGetResponseSchema.parse({
            run: { ...run, backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only' },
            latestToolResult,
        });
    }

    beforeEach(async () => {
        browser = await installBrowserRuntimeForTests({ url: 'https://runs.test' });
        await loadSyncSingletonForTests();
        await homes.reset();
        storage.setState(initialState, true);
        clearMachineRequestReachabilityForTest();
        routerMock.state.params = {};
        routerMock.resetParams();
        routerPushSpy.mockClear();
        stackOptionsCapture.reset();
        daemonListRpc.mockReset();
        daemonGetRpc.mockReset();
        daemonListSignals.length = 0;
        daemonListRpc.mockResolvedValue({ runs: [] });
        sessionStopRpc.mockClear();
        machineStopRpc.mockClear();
        detachedStopRpc.mockReset();
        detachedStopRpc.mockResolvedValue({ ok: true });
        scopesReady = false;
        const machine = createMachineFixture({ activeAt: Date.now(), metadata: {
            host: 'a.local', platform: 'darwin', happyCliVersion: '1.0.0', happyHomeDir: '/tmp', homeDir: '/tmp',
        } });
        machineListState.byServerId = { [HOME_A]: [machine], [HOME_B]: [] };
        homeProfileIds = {};
        for (const serverId of [HOME_B, HOME_A]) {
            homeProfileIds[serverId] = await homes.addHome({ name: serverId, serverUrl: homeUrls[serverId]!,
                serverIdentityId: serverId, accountId: ACCOUNT, currentAccount: true, active: serverId === HOME_A });
            serveMachineInventory(serverId, machineListState.byServerId[serverId]!);
        }
        const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrls[HOME_A]!);
        if (!credentials) throw new Error('Runs Home credentials are missing');
        connection = await restoreServerAccountForTest({ serverUrl: homeUrls[HOME_A]!, serverIdentityId: HOME_A,
            accountId: ACCOUNT, credentials, additionalRequestOrigins: [homeUrls[HOME_B]!], request: createSessionReadBatchFetchBoundary(homes.request) });
        await sync.awaitBootstrapForegroundAcquisition();
        // Machine inventory is acquired on demand, after each case configures its rows.
        installSessionActionFixture({ homes, storage, serverId: homeProfileIds[HOME_A]!,
            session: { id: 'sess-1', serverId: HOME_A, metadata: { path: '/repo', host: 'a.local', machineId: 'machine-1' } } });
    });

    afterEach(async () => {
        try {
            standardCleanup();
            await connection?.dispose();
            connection = undefined;
            await homes.reset();
            clearMachineRequestReachabilityForTest();
            storage.setState(initialState, true);
        } finally {
            browser?.restore(); browser = undefined;
        }
    });

    async function renderRunsScreen(waitForLoaded = true) {
        // Home census and the canonical inventory producer agree, including empty Homes.
        for (const serverId of [HOME_A, HOME_B]) {
            const machines = machineListState.byServerId[serverId] ?? [];
            serveMachineInventory(serverId, machines);
            if (serverId === HOME_A) {
                // The applied Home's RPC reads Sync's hydrated content projection.
                await sync.refreshMachines();
            } else {
                // Inactive Home RPC opens the exact HTTP row served above.
                storage.getState().applyMachines(machines, true, { sourceServerId: serverId, sourceAccountId: ACCOUNT });
                storage.getState().markMachineListSettled(serverId);
            }
        }
        const screen = await renderScreen(<Screen />, { wrapper: AccountBoundary, createNodeMock: element => Object.assign(
            document.createElement(element.type === 'TextInput' ? 'textarea' : 'div'), {
                setNativeProps() {},
                measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 300, 100),
            }) });
        await waitForHomeGovernance(() => expect(scopesReady).toBe(true));
        await flushHookEffects({ cycles: 2 });
        if (waitForLoaded) await waitForHomeGovernance(() => expect(screen.findAllByType(Item).some(item => item.props.title === 'common.loading')).toBe(false));
        return screen;
    }

    it('removes deleted history on a work-summary push by rereading only the affected Machine', async () => {
        const otherMachine = createMachineFixture({ id: 'machine-2', activeAt: Date.now() });
        machineListState.byServerId[HOME_B] = [otherMachine];
        let deleted = false;
        daemonListRpc.mockImplementation(async machineId => ({ runs: machineId === 'machine-1'
            ? deleted ? [] : [createExecutionRun({ runId: 'removed-history', happySessionId: null, status: 'cancelled' })]
            : [createExecutionRun({ runId: 'retained-history', happySessionId: null, status: 'succeeded' })] }));
        const screen = await renderRunsScreen();
        const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
        await act(async () => screen.findByType(SegmentedTabBar).props.onSelectTab('all'));
        const ids = () => screen.findAllByType(ExecutionRunRow).map(row => row.props.run.runId).sort();
        expect(ids()).toEqual(['removed-history', 'retained-history']);
        daemonListRpc.mockClear();
        deleted = true;
        await act(async () => publishMachineWorkSummaryChanged(HOME_A, 'machine-1'));
        await vi.waitFor(() => expect(ids()).toEqual(['retained-history']));
        expect(daemonListRpc.mock.calls.map(([machineId, options]) => ({ machineId, serverId: options?.serverId }))).toEqual([
            { machineId: 'machine-1', serverId: HOME_A },
        ]);
        expect(screen.findByType(SegmentedTabBar).props.activeTabId).toBe('all');
    });

    it('keeps the collection Run read alive across Machine presence and metadata publications', async () => {
        routerMock.state.router.setParams({ runId: 'run-live' });
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        daemonListRpc.mockImplementation(async () => {
            await pending;
            return { runs: [createExecutionRun({ runId: 'run-live', happySessionId: null })] };
        });
        const screen = await renderRunsScreen(false);
        try {
            await waitForHomeGovernance(() => expect(daemonListSignals.length).toBeGreaterThan(0));
            const originalRead = daemonListSignals[0]!;
            const machine = storage.getState().machines['machine-1']!;
            await act(async () => {
                storage.getState().applyMachines([{ ...machine, activeAt: machine.activeAt + 1,
                    metadataVersion: machine.metadataVersion + 1,
                    metadata: { ...machine.metadata!, displayName: 'Renamed machine' },
                }], true, { sourceServerId: HOME_A, sourceAccountId: ACCOUNT });
            });
            await flushHookEffects({ cycles: 2 });
            expect(originalRead.aborted).toBe(false);
            await act(async () => { release(); });
            await waitForHomeGovernance(() => expect(screen.findAllByType(ExecutionRunRow)).toHaveLength(1));
            const row = screen.findByType(ExecutionRunRow);
            expect(row.props.selected).toBe(true);
            expect(row.props.run.runId).toBe('run-live');
            expect(row.props.rightAccessory).toBeTruthy();
            expect(screen.findAllByType(Item).some(item => item.props.title === 'common.loading')).toBe(false);
        } finally {
            await act(async () => {
                release();
                await flushHookEffects({ cycles: 2 });
            });
        }
    });

    async function renderHeaderRight() {
        const options = stackOptionsCapture.getResolved();
        expect(options?.headerTitle).toBe('runs.title');
        expect(typeof options?.headerRight).toBe('function');
        return renderScreen(React.createElement(options!.headerRight as React.ComponentType));
    }

    it('reads a Use inventory once through its Home and displays the daemon-attributed runs', async () => {
        const machine = machineListState.byServerId[HOME_A]![0]!;
        machineListState.byServerId[HOME_A] = [{ ...machine, isShared: true, access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready',
        } }];
        daemonListRpc.mockResolvedValue({ runs: [createExecutionRun({ runId: 'attributed-use-run' })] });
        const screen = await renderRunsScreen();
        expect(daemonListRpc).toHaveBeenCalledTimes(1);
        expect(daemonListRpc).toHaveBeenCalledWith('machine-1', { serverId: HOME_A });
        const items = screen.findAllByType(Item);
        expect(items.map(item => item.props.title)).not.toContain('common.error');
        const rows = screen.findAllByType(ExecutionRunRow);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.props.run.runId).toBe('attributed-use-run');
    });

    it('keeps owned runs visible when a shared Machine registry read is forbidden', async () => {
        const owned = machineListState.byServerId[HOME_A]![0]!;
        machineListState.byServerId[HOME_A] = [owned, createMachineFixture({ id: 'shared-machine', activeAt: Date.now() })];
        daemonListRpc.mockImplementation(async machineId => {
            if (machineId === 'shared-machine') throw Object.assign(new Error('Forbidden'), { code: 'RPC_FORBIDDEN' });
            return { runs: [createExecutionRun({ runId: 'owned-run' })] };
        });
        const screen = await renderRunsScreen();
        expect(screen.findAllByType(Item).filter(item => item.props.title === 'common.error')
            .map(item => item.props.subtitle)).toEqual([]);
        expect(daemonListRpc.mock.calls.map(([machineId]) => machineId).sort()).toEqual(['machine-1', 'shared-machine']);
        expect(screen.findAllByType(ExecutionRunRow).map(row => row.props.run.runId)).toEqual(['owned-run']);
        // The refused Machine says so once, on its own row; it never reads as an empty Machine.
        const items = screen.findAllByType(Item);
        // (The harness transport does not carry the daemon's refusal code; live carries RPC_FORBIDDEN → "Not shared".)
        expect(items.map(item => item.props.detail).filter(Boolean)).toHaveLength(1);
        expect(items.map(item => item.props.detail)).not.toContain('detailPages.runs.machineNotChecked');
        expect(items.map(item => item.props.title)).not.toContain('runs.empty');
    });

    it('confirms an empty list only when every Machine was read', async () => {
        const owned = machineListState.byServerId[HOME_A]![0]!;
        machineListState.byServerId[HOME_A] = [owned, createMachineFixture({
            id: 'offline-machine', active: false, activeAt: Date.now() - 3_600_000,
        })];
        const partial = await renderRunsScreen();
        expect(daemonListRpc.mock.calls.map(([machineId]) => machineId)).toEqual(['machine-1']);
        expect(partial.findAllHostsByTestId('runs.empty')).toHaveLength(0);
        // A Machine that could not be asked (offline) folds into one counted row instead of a row of its own.
        expect(partial.findAllByType(CountedDisclosureItem).map(item => item.props.count)).toEqual([1]);
        expect(partial.findAllByType(Item).map(item => item.props.detail)).not.toContain('detailPages.runs.machineNotChecked');
        await partial.unmount();

        machineListState.byServerId[HOME_A] = [owned];
        const confirmed = await renderRunsScreen();
        expect(confirmed.findAllHostsByTestId('runs.empty').length).toBeGreaterThan(0);
        expect(confirmed.findAllByType(Item).map(item => item.props.detail).filter(Boolean)).toEqual([]);
    });

    it('tells same-named machines apart through the canonical machine name owner', async () => {
        const twin = (id: string) => createMachineFixture({ id, activeAt: Date.now(), metadata: {
            host: 'devbox', platform: 'linux', happyCliVersion: '1.0.0', happyHomeDir: '/tmp', homeDir: '/tmp',
        } });
        const owned = machineListState.byServerId[HOME_A]![0]!;
        machineListState.byServerId[HOME_A] = [owned, twin('twin-aaaa'), twin('twin-bbbb')];
        const screen = await renderRunsScreen();
        const twins = screen.findAllByType(Item).filter(item => item.props.title === 'devbox');
        expect(twins).toHaveLength(2);
        expect(new Set(twins.map(item => item.props.titleQualifier)).size).toBe(2);
    });

    it('configures a header title with a refresh action', async () => {
        await renderRunsScreen();

        const headerRightScreen = await renderHeaderRight();
        expect(headerRightScreen.findByProps({ accessibilityLabel: 'runs.a11y.refresh' })).toBeTruthy();
    });

    it('reaches the newest Run and its details after scrolling past finished history', async () => {
        const finished = Array.from({ length: 50 }, (_, index) =>
            createExecutionRun({ runId: `run-done-${index}`, status: 'succeeded' }));
        const live = createExecutionRun({ runId: 'run-live', startedAtMs: finished[0]!.startedAtMs + 1 });
        daemonListRpc.mockResolvedValue({ runs: [...finished, live] });
        const screen = await renderRunsScreen();
        const rows = () => screen.findAllByType(ExecutionRunRow);

        expect(rows().map(row => row.props.run.runId)).toEqual(['run-live']);
        const scroller = screen.findAllByType(ScrollView).find(node => typeof node.props.onScroll === 'function')!;
        await act(async () => {
            scroller.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 320 } } });
            screen.pressByTestId('runs.filter:all');
        });
        expect(rows().length).toBeLessThan(finished.length);
        await act(async () => {
            scroller.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 3200 } } });
        });
        const runningRow = rows().find(row => row.props.run.runId === 'run-live');
        expect(runningRow).toBeDefined();
        await act(async () => { await runningRow!.props.onPress(); });
        expect(routerPushSpy).toHaveBeenCalledWith('/session/sess-1/runs/run-live?serverId=srv_server-a');
    });

    it('says there are no machines when the signed-in Homes have none, and offers to add one', async () => {
        machineListState.byServerId = { 'srv_server-a': [] };
        const screen = await renderRunsScreen();

        expect(screen.getTextContent()).toContain('runs.noMachinesAvailable');
        expect(screen.findAllByTestId('runs.no-machines.add').length).toBeGreaterThan(0);
    });

    it('keeps daemon Run rows isolated when two Homes expose the same machine id', async () => {
        const duplicateMachine = {
            ...machineListState.byServerId['srv_server-a']![0]!,
            metadata: { ...machineListState.byServerId['srv_server-a']![0]!.metadata!, host: 'duplicate.local' },
        };
        machineListState.byServerId = {
            'srv_server-a': machineListState.byServerId['srv_server-a']!,
            'srv_server-b': [duplicateMachine],
        };
        daemonListRpc.mockImplementation(async (_machineId, options) => ({
            runs: [createExecutionRun({
                runId: options?.serverId === 'srv_server-a' ? 'run-home-a' : 'run-home-b',
            })],
        }));

        const screen = await renderRunsScreen();
        const rows = screen.findAllByType(ExecutionRunRow);

        expect(rows.map((row) => row.props.run.runId)).toEqual(['run-home-a', 'run-home-b']);
        await act(async () => { await rows[0]!.props.onPress(); });
        await act(async () => { await rows[1]!.props.onPress(); });
        expect(routerPushSpy.mock.calls.map(([href]) => href)).toEqual([
            '/session/sess-1/runs/run-home-a?serverId=srv_server-a',
            '/session/sess-1/runs/run-home-b?serverId=srv_server-b',
        ]);
    });

    it('shows an unknown Run as gone on its exact online Home even when another Home has the same Machine id', async () => {
        machineListState.byServerId[HOME_B] = [...machineListState.byServerId[HOME_A]!];
        routerMock.state.router.setParams({ serverId: HOME_B, machineId: 'machine-1', runId: 'missing-run' });

        const screen = await renderRunsScreen();
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-run-details-gone')).not.toBeNull());
        expect(daemonGetRpc).toHaveBeenCalledWith('machine-1', 'missing-run', HOME_B);
        expect(daemonGetRpc.mock.calls.every(([, , homeId]) => homeId === HOME_B)).toBe(true);
        expect(daemonListRpc).not.toHaveBeenCalled();
    });

    it('keeps Session-associated daemon runs navigable and stoppable', async () => {
        daemonListRpc.mockResolvedValue({
            runs: [createExecutionRun({ runId: 'run-associated' })],
        });

        const screen = await renderRunsScreen();
        const row = screen.findByType(ExecutionRunRow);

        expect(row.props.onPress).toEqual(expect.any(Function));
        expect(row.props.rightAccessory).toBeTruthy();
        await act(async () => { await row.props.onPress(); });
        expect(routerPushSpy).toHaveBeenCalledWith('/session/sess-1/runs/run-associated?serverId=srv_server-a');

        const stopButton = row.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'runs.stop.stopRunA11y')[0];
        await pressTestInstanceAsync(stopButton);
        await vi.waitFor(() => expect(sessionStopRpc).toHaveBeenCalledWith('sess-1', { runId: 'run-associated' }, { serverId: 'srv_server-a' }));
    });

    it('opens and stops a detached daemon run through its exact Machine without inventing a Session', async () => {
        daemonListRpc.mockResolvedValue({
            runs: [createExecutionRun({ runId: 'run-detached', happySessionId: null })],
        });

        const screen = await renderRunsScreen();
        const row = screen.findByType(ExecutionRunRow);

        expect(row.props.run.happySessionId).toBeNull();
        expect(row.props.onPress).toEqual(expect.any(Function));
        expect(row.props.rightAccessory).toBeTruthy();
        await act(async () => { await row.props.onPress(); });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ sessionId: null, serverId: HOME_A,
                workspace: { machineId: 'machine-1' }, runId: 'run-detached' }),
        }));
        const stopButton = row.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'runs.stop.stopRunA11y')[0];
        await pressTestInstanceAsync(stopButton);
        await vi.waitFor(() => expect(detachedStopRpc).toHaveBeenCalledWith('machine-1', { runId: 'run-detached' }, { serverId: HOME_A }));
        expect(sessionStopRpc).not.toHaveBeenCalled();
        expect(machineStopRpc).not.toHaveBeenCalled();
    });

    it('names background Runs by their tasks, and one that cannot be read by its Agent', async () => {
        const runs = ['run-a', 'run-b', 'run-c'].map(runId => createExecutionRun({ runId, happySessionId: null, intent: 'agent' }));
        const titles: Record<string, string> = { 'run-a': 'Check the invoices', 'run-b': 'Sort the photos' };
        daemonListRpc.mockResolvedValue({ runs });
        daemonGetRpc.mockImplementation(async (_machineId, runId) => titles[runId]
            ? ExecutionRunGetResponseSchema.parse({ run: { ...runs.find(run => run.runId === runId)!, permissionMode: 'read_only',
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, display: { title: titles[runId] } } })
            : { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' });

        const screen = await renderRunsScreen();
        await waitForHomeGovernance(() => {
            const text = screen.getTextContent();
            expect(text).toContain('Check the invoices');
            expect(text).toContain('Sort the photos');
            expect(text).toContain('Codex');
        });
        const reads = daemonGetRpc.mock.calls.length;
        await flushHookEffects({ cycles: 5 });
        expect(daemonGetRpc.mock.calls.length).toBe(reads);
    });

    it('stops a running side question as the person who asked', async () => {
        daemonListRpc.mockResolvedValue({ runs: [createExecutionRun({ runId: 'run-question', happySessionId: null, intent: 'side_question' })] });
        const screen = await renderRunsScreen();
        const stops: unknown[] = [];
        await answerExternalActionAccountForHome(homes, homeProfileIds[HOME_A]!, { machineId: 'machine-1', actionId: 'execution.run.stop',
            tokenEpoch: 0, execute(input) { stops.push(input); return { ok: true }; } });
        const stopButton = screen.findByType(ExecutionRunRow)
            .findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'runs.stop.stopRunA11y')[0];
        await pressTestInstanceAsync(stopButton);
        await vi.waitFor(() => expect(stops).toEqual([{ sessionId: null, runId: 'run-question', sideQuestion: true }]));
        // The computer refuses this Stop when nobody signed it.
        expect(detachedStopRpc).not.toHaveBeenCalled();
    });

    it('loads the exact background route after a prior Machine request failed', async () => {
        recordMachineRequestFailed({ serverId: HOME_A, accountId: ACCOUNT, machineId: 'machine-1' });
        routerMock.state.router.setParams({ serverId: HOME_A, machineId: 'machine-1', runId: 'background-idle' });
        daemonGetRpc.mockResolvedValue(createRunGetReply(createExecutionRun({ runId: 'background-idle', happySessionId: null,
            runClass: 'long_lived', retentionPolicy: 'resumable' }), 'Background Run answer'));
        const screen = await renderRunsScreen();
        await waitForHomeGovernance(() => expect(daemonGetRpc).toHaveBeenCalledWith('machine-1', 'background-idle', HOME_A));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Background Run answer'));
        expect(daemonListRpc).not.toHaveBeenCalled();
    });

    it('shows a failed list transport as an error rather than an empty run inventory', async () => {
        daemonListRpc.mockRejectedValue(Object.assign(new Error('Fixture list route is not registered'), {
            rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE',
        }));
        const screen = await renderRunsScreen();
        expect(screen.findAllByType(Item).map(item => item.props.title)).toContain('common.error');
        expect(screen.findAllByType(Item).map(item => item.props.title)).not.toContain('runs.empty');
    });

    it('reports the pending Stop result after refreshing a collection whose Run has left the list', async () => {
        daemonListRpc.mockResolvedValue({ runs: [createExecutionRun({ runId: 'run-detached', happySessionId: null })] });
        const stopReply = createDeferred<Awaited<ReturnType<typeof detachedStopRpc>>>();
        detachedStopRpc.mockReturnValueOnce(stopReply.promise);
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderRunsScreen();
        const header = await renderHeaderRight();
        const stopButton = screen.findByType(ExecutionRunRow)
            .findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'runs.stop.stopRunA11y')[0];
        await act(async () => { void stopButton!.props.onPress(); });
        await vi.waitFor(() => expect(detachedStopRpc).toHaveBeenCalledOnce());

        const refreshReply = createDeferred<{ runs: DaemonExecutionRunEntry[] }>();
        daemonListRpc.mockReturnValueOnce(refreshReply.promise);
        await pressTestInstanceAsync(header.findByProps({ accessibilityLabel: 'runs.a11y.refresh' }));
        expect(screen.findByType(ExecutionRunRow).props.rightAccessory.props.busy).toBe(true);
        await act(async () => { refreshReply.resolve({ runs: [] }); });
        await vi.waitFor(() => expect(screen.findAllByType(ExecutionRunRow)).toHaveLength(0));
        await act(async () => {
            stopReply.reject(Object.assign(new Error('Detached Stop refused'), { rpcErrorCode: 'RPC_FORBIDDEN' }));
            await flushHookEffects();
        });

        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledOnce());
        expect(detachedStopRpc).toHaveBeenCalledOnce();
    });

    it('never falls back to stopping a Session when detached Run Stop fails after issuance', async () => {
        daemonListRpc.mockResolvedValue({ runs: [createExecutionRun({ runId: 'run-detached', happySessionId: null })] });
        detachedStopRpc.mockRejectedValue(Object.assign(new Error('Detached Stop refused'), { rpcErrorCode: 'RPC_FORBIDDEN' }));
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alertAsync).mockClear();
        const screen = await renderRunsScreen();
        const row = screen.findByType(ExecutionRunRow);
        const stopButton = row.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'runs.stop.stopRunA11y')[0];
        await pressTestInstanceAsync(stopButton);
        await vi.waitFor(() => expect(detachedStopRpc).toHaveBeenCalled());
        expect(Modal.alertAsync).not.toHaveBeenCalled();
        expect(sessionStopRpc).not.toHaveBeenCalled();
        expect(machineStopRpc).not.toHaveBeenCalled();
    });

    it('opens a bare Run deep link once through the shared opener, including a finished Run', async () => {
        routerMock.state.router.setParams({ runId: 'run-linked' });
        daemonListRpc.mockResolvedValue({ runs: [
            createExecutionRun({ runId: 'other-run' }),
            createExecutionRun({ runId: 'run-linked', status: 'succeeded' }),
        ] });
        const screen = await renderRunsScreen();
        await flushHookEffects({ cycles: 2 });
        expect(routerPushSpy).toHaveBeenCalledWith(
            '/session/sess-1/runs/run-linked?serverId=srv_server-a',
        );
        expect(screen.findAllByType(ExecutionRunRow).map(row => row.props.run.runId)).toEqual(['run-linked']);
        await flushHookEffects({ cycles: 2 });
        expect(routerPushSpy).toHaveBeenCalledTimes(1);
        expect(daemonListRpc).toHaveBeenCalledTimes(1);
    });

    it('leaves a bare Run deep link in the collection when multiple Homes return that id', async () => {
        routerMock.state.router.setParams({ runId: 'same-run' });
        machineListState.byServerId[HOME_B] = [createMachineFixture({ id: 'machine-b', activeAt: Date.now() })];
        daemonListRpc.mockResolvedValue({ runs: [createExecutionRun({ runId: 'same-run' })] });
        const screen = await renderRunsScreen();
        expect(screen.findAllByType(ExecutionRunRow)).toHaveLength(2);
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('does not contact offline machines when opening a bare Run link', async () => {
        routerMock.state.router.setParams({ runId: 'run-linked' });
        machineListState.byServerId[HOME_B] = Array.from({ length: 24 }, (_, index) => createMachineFixture({
            id: `offline-${index}`, active: false, activeAt: Date.now() - 3_600_000,
        }));
        daemonListRpc.mockImplementation(async (machineId) => ({ runs: machineId === 'machine-1'
            ? [createExecutionRun({ runId: 'run-linked', status: 'succeeded' })] : [] }));

        const screen = await renderRunsScreen();
        expect(screen.findAllByType(ExecutionRunRow).map(row => row.props.run.runId)).toEqual(['run-linked']);
        expect(routerPushSpy).toHaveBeenCalledWith('/session/sess-1/runs/run-linked?serverId=srv_server-a');
        expect(daemonListRpc.mock.calls).toEqual([['machine-1', { serverId: HOME_A }]]);
    });

    it('checks recent machines first without opening an ambiguous bare Run link', async () => {
        routerMock.state.router.setParams({ runId: 'same-run' });
        machineListState.byServerId[HOME_B] = [createMachineFixture({ id: 'machine-b', activeAt: Date.now() })];
        homes.answer(homeProfileIds[HOME_A]!, `GET ${AUTHORING_MEMORY_ROUTE_V1}`, {
            body: AuthoringMemoryListResponseV1Schema.parse({ rows: [{
                key: 'recentMachinePaths', revision: 1,
                content: { t: 'plain', v: [{ machineId: 'machine-1', path: '/repo' }] },
            }] }),
        });
        // Join the real projection before resolving the Run against both Homes.
        await sync.applyAuthoringMemoryDelta({});
        const recent = createDeferred<{ runs: DaemonExecutionRunEntry[] }>();
        const runs = [createExecutionRun({ runId: 'same-run' })];
        daemonListRpc.mockImplementation(async (machineId) => machineId === 'machine-1' ? recent.promise : { runs });

        const screen = await renderRunsScreen(false);
        try {
            await waitForHomeGovernance(() => expect(daemonListRpc).toHaveBeenCalledWith('machine-1', { serverId: HOME_A }));
            expect(daemonListRpc.mock.calls).toEqual([['machine-1', { serverId: HOME_A }]]);
        } finally {
            recent.resolve({ runs });
        }
        await waitForHomeGovernance(() => expect(screen.findAllByType(ExecutionRunRow)).toHaveLength(2));
        expect(daemonListRpc).toHaveBeenCalledTimes(2);
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('opens an exact offline Run and fills the same page when its Machine returns', async () => {
        routerMock.state.router.setParams({ serverId: HOME_A, machineId: 'machine-1', runId: 'run-linked' });
        const online = machineListState.byServerId[HOME_A]![0]!;
        machineListState.byServerId[HOME_A] = [{ ...online, active: false, activeAt: Date.now() - 3_600_000 }];
        daemonGetRpc.mockResolvedValue(createRunGetReply(
            createExecutionRun({ runId: 'run-linked', happySessionId: null, status: 'succeeded' }), 'Retained Run answer'));

        const screen = await renderRunsScreen();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('session.machineOfflineNoticeTitle'));
        expect(screen.findByTestId('session-run-details-gone')).toBeNull();
        expect(screen.findByTestId('session-run-details-stop')).toBeNull();
        expect(screen.findByTestId('new-session-composer-send')).toBeNull();
        expect(daemonGetRpc).not.toHaveBeenCalled();

        await act(async () => {
            const returned = [{ ...online, activeAt: Date.now() }];
            serveMachineInventory(HOME_A, returned);
            await sync.refreshMachines();
        });
        await waitForHomeGovernance(() => expect(daemonGetRpc).toHaveBeenCalledWith('machine-1', 'run-linked', HOME_A));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Retained Run answer'));
        expect(screen.getTextContent()).not.toContain('session.machineOfflineNoticeTitle');
        expect(daemonListRpc).not.toHaveBeenCalled();
    });

    it('opens an exact finished Run whose id contains escaped characters', async () => {
        routerMock.state.router.setParams({ serverId: HOME_A, machineId: 'machine-1', runId: 'run/detached 1' });
        daemonGetRpc.mockResolvedValue(createRunGetReply(
            createExecutionRun({ runId: 'run/detached 1', happySessionId: null, status: 'succeeded' }), 'Finished Run answer'));

        const screen = await renderRunsScreen();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Finished Run answer'));
        expect(daemonGetRpc).toHaveBeenCalledWith('machine-1', 'run/detached 1', HOME_A);
        expect(daemonListRpc).not.toHaveBeenCalled();
    });

    it('does not treat a bare machine and Run id as an exact cross-Home target', async () => {
        routerMock.state.router.setParams({ machineId: 'machine-1', runId: 'run/detached 1' });
        daemonListRpc.mockResolvedValue({
            runs: [
                createExecutionRun({ runId: 'running-run' }),
                createExecutionRun({ runId: 'run/detached 1', happySessionId: null, status: 'succeeded' }),
            ],
        });

        const screen = await renderRunsScreen();
        const rows = screen.findAllByType(ExecutionRunRow);

        expect(rows.map((row) => row.props.run.runId)).toEqual(['running-run']);
        expect(rows[0]?.props.selected).toBe(false);
    });

    it('does not trim malformed opaque route identities into an exact target', async () => {
        routerMock.state.router.setParams({ serverId: ' srv_server-a ', machineId: 'machine-1', runId: 'run/detached 1' });
        daemonListRpc.mockResolvedValue({
            runs: [
                createExecutionRun({ runId: 'running-run' }),
                createExecutionRun({ runId: 'run/detached 1', happySessionId: null, status: 'succeeded' }),
            ],
        });

        const screen = await renderRunsScreen();
        const rows = screen.findAllByType(ExecutionRunRow);

        expect(rows.map((row) => row.props.run.runId)).toEqual(['running-run']);
        expect(rows[0]?.props.selected).toBe(false);
    });

    it('does not select a Run from an ambiguous repeated route identity', async () => {
        routerMock.state.router.setParams({ serverId: 'srv_server-a', machineId: 'machine-1', runId: ['run/detached 1', 'run/detached 1'] });
        daemonListRpc.mockResolvedValue({
            runs: [
                createExecutionRun({ runId: 'running-run' }),
                createExecutionRun({ runId: 'run/detached 1', happySessionId: null, status: 'succeeded' }),
            ],
        });

        const screen = await renderRunsScreen();
        const rows = screen.findAllByType(ExecutionRunRow);

        expect(rows.map((row) => row.props.run.runId)).toEqual(['running-run']);
        expect(rows[0]?.props.selected).toBe(false);
    });
});
