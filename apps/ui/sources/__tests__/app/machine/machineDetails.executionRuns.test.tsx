import 'fake-indexeddb/auto';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { flushHookEffects, renderScreen as renderTestScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHydratedPlainMachineFixture, createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

const { route, routerPush, routerNavigate, breadcrumb, originalSentryDsn } = vi.hoisted(() => {
    const originalSentryDsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
    // Telemetry's external SDK is enabled for the refresh diagnostic assertion.
    process.env.EXPO_PUBLIC_SENTRY_DSN = 'https://fixture@example.test/1';
    return { route: { params: {} as Record<string, string> }, routerPush: vi.fn(), routerNavigate: vi.fn(), breadcrumb: vi.fn(), originalSentryDsn };
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-keyboard-controller', () => ({ useFocusedInputHandler: () => {} }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => route.params, router: { push: routerPush, navigate: routerNavigate },
}).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@sentry/react-native', () => ({ addBreadcrumb: breadcrumb, close: async () => true }));

const { JSDOM } = await import('jsdom');
const browser = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://machine-runs.test' });
function installBrowserBoundary() {
    for (const name of ['window', 'document', 'HTMLElement', 'Node', 'MutationObserver', 'CustomEvent', 'navigator'] as const) {
        vi.stubGlobal(name, name === 'window' ? browser.window : browser.window[name]);
    }
}
installBrowserBoundary();
afterAll(() => {
    browser.window.close();
    if (originalSentryDsn === undefined) delete process.env.EXPO_PUBLIC_SENTRY_DSN;
    else process.env.EXPO_PUBLIC_SENTRY_DSN = originalSentryDsn;
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let runs: readonly DaemonExecutionRunEntry[] = [];
let pendingRuns: Promise<unknown> | undefined;
let releaseRuns: (() => void) | undefined;
const rpcServerUrls: (string | undefined)[] = [];
const rpcRequests = installSessionActionRpcBoundary((request, { serverUrl }) => {
    rpcServerUrls[rpcRequests.length - 1] = serverUrl;
    if (request.method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST || request.method.endsWith(`:${RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST}`)) {
        return pendingRuns ?? { runs };
    }
    // This daemon serves run inventory, but no optional capability/plugin methods.
    // Let their real owners classify the protocol's unsupported-method result.
    throw Object.assign(new Error('Fixture daemon method is unavailable'), { code: 'RPC_METHOD_NOT_AVAILABLE' });
});
const { loadPreparedSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
const { MachinePageScreen } = await import('@/components/machines/page/MachinePageScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
const { Item } = await import('@/components/ui/lists/Item');
const { ExecutionRunRow } = await import('@/components/sessions/runs/ExecutionRunRow');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { getStorage } = await import('@/sync/domains/state/storage');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { handleEphemeralSocketUpdate } = await import('@/sync/engine/socket/socket');
const { sync } = await import('@/sync/sync');
const initialState = getStorage().getState();
const initialTelemetry = { initialized: globalThis.__HAPPIER_SENTRY_INIT__, optedOut: globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__ };
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let releaseLocks: (() => void) | undefined;
let serverA = '';
let serverB = '';

function AccountBoundary({ children }: React.PropsWithChildren) {
    if (!connection) throw new Error('Machine Account is not restored');
    return <InjectedAuthProvider credentials={connection.credentials}><ModalProvider><AppPaneProvider>{children}</AppPaneProvider></ModalProvider></InjectedAuthProvider>;
}
function renderScreen(element: React.ReactElement) {
    return renderTestScreen(element, { wrapper: AccountBoundary, createNodeMock: element => Object.assign(
        document.createElement(element.type === 'TextInput' ? 'textarea' : 'div'), {
            setNativeProps() {}, setDropCaret() {}, measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 300, 100),
        }) });
}
type Screen = Awaited<ReturnType<typeof renderScreen>>;
function runRows(screen: Screen, runId: string) {
    return screen.findAllByType(ExecutionRunRow).filter(row => row.props.run.runId === runId);
}
function runGroups(screen: Screen) { return screen.findAllByType(ItemGroup).filter(group => group.props.title === 'runs.title'); }
function finishedFilters(screen: Screen) { return screen.findAllByType(Item).filter(item => item.props.title === 'runs.showFinished'); }
function listRequests() { return rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST || request.method.endsWith(`:${RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST}`)); }
function machineRequests() { return homes.requests.filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/machines/read-batch'); }
// Runs live on the machine's Runs and workflows page (Work here › Runs and workflows, lab machine-surfaces-1204).
async function renderRunsPage() {
    route.params = { ...route.params, page: 'runs' };
    const { MachineSubPageScreen } = await import('@/components/machines/page/MachineSubPageScreen');
    return await renderScreen(<MachineSubPageScreen />);
}
async function renderRuns() {
    const screen = await renderRunsPage();
    await waitForHomeGovernance(() => expect(listRequests().length).toBeGreaterThan(0));
    if (runs.length > 0) await waitForHomeGovernance(() => expect(runGroups(screen)).toHaveLength(1));
    else await flushHookEffects();
    return screen;
}
function createExecutionRun(overrides: Partial<DaemonExecutionRunEntry> & Pick<DaemonExecutionRunEntry, 'runId'>): DaemonExecutionRunEntry {
    return { happyHomeDir: '/tmp/happier-test-home', pid: 123, happySessionId: 'sess-1', callId: 'call-1', sidechainId: 'side-1',
        intent: 'review', backendTarget: { kind: 'backend', backendId: 'codex' }, runClass: 'bounded', ioMode: 'request_response',
        retentionPolicy: 'ephemeral', status: 'running', startedAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000, ...overrides };
}
beforeEach(async () => {
    installBrowserBoundary();
    releaseLocks = installBrowserStorageLockBoundary();
    await homes.reset();
    getStorage().setState(initialState, true);
    runs = []; pendingRuns = undefined; releaseRuns = undefined; rpcRequests.length = 0; rpcServerUrls.length = 0;
    routerPush.mockClear(); routerNavigate.mockClear(); breadcrumb.mockClear();
    globalThis.__HAPPIER_SENTRY_INIT__ = true;
    globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__ = false;
    serverB = await homes.addHome({ name: 'Machine B', serverUrl: 'https://machine-runs-b.test', accountId: 'account-b', currentAccount: true, active: false });
    serverA = await homes.addHome({ name: 'Machine A', serverUrl: 'https://machine-runs.test', accountId: 'account-a', currentAccount: true });
    for (const [serverId, accountId] of [[serverA, 'account-a'], [serverB, 'account-b']]) {
        const row = createPlainMachineRowFixture({ id: 'machine-1', accountId });
        homes.answer(serverId, '/v1/machines', { body: [row] });
        // A Machine page reads its own Machine.
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, id => id === row.id ? row : null).json() }) });
    }
    const credentials = await TokenStorage.getCredentialsForServerUrl('https://machine-runs.test');
    if (!credentials) throw new Error('Machine Home credentials are missing');
    connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-runs.test', accountId: 'account-a', credentials,
        additionalRequestOrigins: ['https://machine-runs-b.test'], request: homes.request });
    await sync.awaitBootstrapForegroundAcquisition();
    // A store-published Machine carries its hydrated content mode and key like the inventory ingress; fresh
    // presence enters through that ingress too, since a bare store write leaves reachability unanswered.
    for (const [serverId, accountId] of [[serverA, 'account-a'], [serverB, 'account-b']] as const) {
        await publishMachineInventoryForTest({ serverId, accountId },
            [createHydratedPlainMachineFixture({ id: 'machine-1', accountId, machine: { activeAt: Date.now() } })]);
    }
    route.params = { id: 'machine-1' };
});
afterEach(async () => {
    standardCleanup();
    releaseRuns?.();
    await connection?.dispose(); connection = undefined;
    await homes.reset();
    releaseLocks?.(); releaseLocks = undefined;
    getStorage().setState(initialState, true);
    if (initialTelemetry.initialized === undefined) delete globalThis.__HAPPIER_SENTRY_INIT__;
    else globalThis.__HAPPIER_SENTRY_INIT__ = initialTelemetry.initialized;
    if (initialTelemetry.optedOut === undefined) delete globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__;
    else globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__ = initialTelemetry.optedOut;
});

describe('MachineDetailScreen (execution runs section)', () => {
    it('conceals hidden Session names in mounted run groups and restores them after sharing', async () => {
        runs = [createExecutionRun({ runId: 'private-run' })];
        const row = createSessionListRenderableSessionFixture({ id: 'sess-1', metadata: {
            name: 'Private run project', path: '/private-project', host: 'host', machineId: 'machine-1',
        } });
        getStorage().setState({ sessionListRowsByServerId: { [serverA]: { [row.id]: row } } });
        getStorage().getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverA]: ['private'] } });
        getStorage().getState().setSessionTagAssignmentsOptimistic(serverA, row.id, ['private']);
        const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
        const screen = await renderRuns();
        try {
            expect(screen.getTextContent()).toContain('Private run project');
            await act(async () => { setScreenSharingPrivacyActive(true); });
            expect(screen.getTextContent()).not.toContain('Private run project');
            expect(runRows(screen, 'private-run').length).toBeGreaterThan(0);
            await act(async () => { setScreenSharingPrivacyActive(false); });
            expect(screen.getTextContent()).toContain('Private run project');
        } finally { setScreenSharingPrivacyActive(false); await screen.unmount(); }
    });

    it('names run groups from their Home-qualified Session titles and follows renames', async () => {
        runs = [createExecutionRun({ runId: 'run-titled' }),
            createExecutionRun({ runId: 'run-missing', happySessionId: 'missing' })];
        const row = createSessionListRenderableSessionFixture({ id: 'sess-1', metadata: {
            name: 'Coastal parser notes', path: '/project', host: 'host', machineId: 'machine-1',
        } });
        getStorage().setState({ sessions: { 'sess-1': createSessionFixture({ id: 'sess-1', serverId: serverB,
            metadata: { name: 'Wrong Home', path: '/elsewhere', host: 'other' } }) },
            sessionListRowsByServerId: { [serverA]: { [row.id]: row } } });
        const screen = await renderRuns();
        const headers = () => screen.findAllByType(Item).filter(item => item.props.subtitle === 'runs.openSession');
        expect(headers().map(item => item.props.title)).toEqual(['session.untitled', 'Coastal parser notes']);
        await act(async () => { getStorage().setState({ sessionListRowsByServerId: { [serverA]: {
            [row.id]: { ...row, metadata: { ...row.metadata!, name: 'Renamed parser notes' } },
        } } }); });
        expect(headers().map(item => item.props.title)).toEqual(['session.untitled', 'Renamed parser notes']);
        await act(async () => { await headers()[1]!.props.onPress(); });
        expect(routerNavigate).toHaveBeenCalledWith(`/session/sess-1?serverId=${encodeURIComponent(serverA)}`, expect.anything());
    });
    it.each(['use', 'manage'] as const)('presents the daemon-projected run markers for each guest role (%s)', async role => {
        const machine = createMachineFixture({ activeAt: Date.now(), isShared: true, access: {
            custodian: { accountId: 'machine-owner', displayName: 'Machine owner' }, role,
            resourceMode: 'plain', accessState: 'ready',
        } });
        const answerSharedMachine = (current: typeof machine, role: 'use' | 'manage') => {
            const row = createPlainSharedMachineRowFixture({ id: current.id, custodianAccountId: 'machine-owner', role, machine: current });
            homes.answer(serverA, '/v1/machines', { body: [row] });
            homes.answer(serverA, `/v1/machines/${current.id}`, { body: { machine: row } });
        };
        const requesterRun = createExecutionRun({ runId: 'requester-machine-run' });
        const ownerRun = createExecutionRun({ runId: 'owner-machine-run', callId: 'owner-call', sidechainId: 'owner-sidechain' });
        const answerDaemonRuns = (viewerRole: 'use' | 'manage') => {
            runs = viewerRole === 'use' ? [requesterRun] : [requesterRun, ownerRun];
        };
        answerSharedMachine(machine, role);
        await sync.refreshMachines();
        answerDaemonRuns(role);
        const screen = await renderRunsPage();
        await flushHookEffects({ cycles: 8 });
        await waitForHomeGovernance(() => expect(runRows(screen, requesterRun.runId).length).toBeGreaterThan(0));
        expect(runRows(screen, ownerRun.runId).length > 0).toBe(role === 'manage');
        expect(listRequests()).toHaveLength(1);
        expect(screen.findByTestId('machine-runs-error')).toBeNull();
        if (role === 'manage') {
            // The receiving daemon filters Use reads by requester before publishing marker fields.
            for (const nextRole of ['use', 'manage'] as const) {
                const nextMachine = { ...machine, access: { ...machine.access!, role: nextRole } };
                answerSharedMachine(nextMachine, nextRole);
                answerDaemonRuns(nextRole);
                const priorReads = listRequests().length;
                await act(async () => { await sync.refreshMachines(); });
                await waitForHomeGovernance(() => expect(runRows(screen, ownerRun.runId).length > 0).toBe(nextRole === 'manage'));
                expect(runRows(screen, requesterRun.runId).length).toBeGreaterThan(0);
                expect(listRequests()).toHaveLength(priorReads + 1);
            }
        }
    });
    it('shows nothing while the first read is out, then says the machine has no runs', async () => {
        pendingRuns = new Promise(resolve => { releaseRuns = () => resolve({ runs: [] }); });
        const screen = await renderRuns();
        await flushHookEffects();
        expect(runGroups(screen)).toHaveLength(0);
        expect(screen.findByTestId('machine-runs-empty')).toBeNull();
        await act(async () => { releaseRuns?.(); });
        await flushHookEffects();
        // The page this machine's Work here row opens never stays blank once the machine has answered.
        expect(runGroups(screen)).toHaveLength(1);
        expect(screen.findByTestId('machine-runs-empty')).toBeTruthy();
        expect(listRequests().map(request => request.method)).toContain(`machine-1:${RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST}`);
        expect(getActiveServerSnapshot().serverId).toBe(serverA);
    });
    it('sends an old Project work link to the Overview', async () => {
        route.params = { id: 'machine-1', page: 'work' };
        const { MachineSubPageScreen } = await import('@/components/machines/page/MachineSubPageScreen');
        const screen = await renderScreen(<MachineSubPageScreen />);
        await flushHookEffects();
        expect(screen.findByTestId('machine-sub-page-header-work')).toBeNull();
        const { Redirect } = await import('expo-router');
        const redirects = screen.findAllByType(Redirect);
        expect(redirects).toHaveLength(1);
        expect(String(redirects[0]!.props.href)).toContain('machine-1');
        expect(String(redirects[0]!.props.href)).not.toContain('work');
    });
    it('does not leave the runs section loading when the machine goes offline before they arrive', async () => {
        const machine = createMachineFixture({ activeAt: Date.now(), presenceProtocolVersion: 1 });
        const row = createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine });
        homes.answer(serverA, '/v1/machines', { body: [row] });
        homes.answer(serverA, `/v1/machines/${machine.id}`, { body: { machine: row } });
        await sync.refreshMachines();
        runs = [createExecutionRun({ runId: 'run-1' }), createExecutionRun({ runId: 'run-done', callId: 'call-2', sidechainId: 'side-2', status: 'succeeded', finishedAtMs: 1_700_000_000_000 })];
        const screen = await renderRuns();
        await flushHookEffects();
        expect(runGroups(screen)).toHaveLength(1);
        const filterDisabled = () => finishedFilters(screen)[0]!.props.rightElement.props.disabled;
        expect(filterDisabled()).toBe(false);
        pendingRuns = new Promise(resolve => { releaseRuns = () => resolve({ runs: [] }); });
        const scrollView = screen.findAll(node => Boolean(node.props.refreshControl))[0];
        await act(async () => { void scrollView!.props.refreshControl.props.onRefresh(); });
        await flushHookEffects();
        // The refresh keeps the settled runs and their filter rather than swapping them for a loading state.
        expect(runRows(screen, 'run-1')).toHaveLength(1);
        expect(filterDisabled()).toBe(false);
        await act(async () => {
            getStorage().getState().applyMachineActivityUpdates([{ id: machine.id, active: false, activeAt: machine.activeAt }], {
                sourceServerId: serverA, sourceAccountId: 'account-a',
            });
        });
        await waitForHomeGovernance(() => expect(filterDisabled()).toBe(false));
        expect(runRows(screen, 'run-1')).toHaveLength(1);
    });
    it('wraps pull-to-refresh in refresh diagnostics', async () => {
        const screen = await renderScreen(<MachinePageScreen />);
        await waitForHomeGovernance(() => expect(listRequests().length).toBeGreaterThan(0));
        await flushHookEffects();
        const scrollView = screen.findAll(node => Boolean(node.props.refreshControl))[0];
        expect(scrollView).toBeTruthy();
        await act(async () => { await scrollView!.props.refreshControl.props.onRefresh(); });
        expect(breadcrumb).toHaveBeenCalledWith(expect.objectContaining({ category: 'ui.refresh', data: expect.objectContaining({
            action: 'pull_to_refresh', screen: 'machine_detail', phase: 'start',
        }) }));
        expect(breadcrumb).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ phase: 'success' }) }));
    });
    it('uses the requested route server when loading execution runs', async () => {
        route.params = { id: 'machine-1', serverId: serverB };
        const screen = await renderRunsPage();
        await waitForHomeGovernance(() => expect(getActiveServerSnapshot().serverId).toBe(serverB));
        // Switching Homes leaves reachability unanswered until the next ingress; the test stands in for Home B's
        // pushed presence answer until its Machine refresh has settled and the run read is enabled.
        await waitForHomeGovernance(async () => {
            await publishMachineInventoryForTest({ serverId: serverB, accountId: 'account-b' },
                [createHydratedPlainMachineFixture({ id: 'machine-1', accountId: 'account-b', machine: { activeAt: Date.now() } })]);
            expect(listRequests().length).toBeGreaterThan(0);
        });
        await flushHookEffects();
        expect(screen).toBeTruthy();
        expect(getActiveServerSnapshot().serverId).toBe(serverB);
        const listedOn = rpcRequests.flatMap((request, index) => listRequests().includes(request) ? [rpcServerUrls[index]] : []);
        expect(listedOn.length).toBeGreaterThan(0);
        expect(new Set(listedOn)).toEqual(new Set(['https://machine-runs-b.test']));
        expect(machineRequests().some(request => request.serverId === serverB)).toBe(true);
    });
    it('opens the This machine sections inside the settings Machine door', async () => {
        // The Settings tab owns these as setting cards since machine-surfaces-1204 b5 (166ab778ced).
        route.params = { id: 'machine-1', tab: 'settings' };
        const screen = await renderScreen(<MachinePageScreen />);
        await flushHookEffects();
        for (const page of ['connection', 'doctor', 'details']) {
            expect(screen.findByTestId(`machine-settings-${page}`)).toBeTruthy();
        }
        for (const card of ['terminal', 'agents-run-as', 'computer']) {
            expect(screen.findByTestId(`machine-settings-${card}`)).toBeTruthy();
        }
        expect(screen.findByTestId('machine-detail-stop-daemon')).toBeNull();
        expect(screen.findByTestId('machine-detail-remove')).toBeNull();
        expect(screen.findByTestId('machine-terminal-effective-host')).toBeNull();
        expect(screen.findByTestId('machine-page-row-sharing')).toBeNull();
        expect(screen.findByTestId('machine-page-row-installables')).toBeNull();
        await screen.pressByTestIdAsync('machine-settings-doctor');
        expect(routerPush).toHaveBeenCalledWith(`/settings/machines/machine-1/doctor?serverId=${encodeURIComponent(serverA)}`);
    });
    it('shows only running runs by default and includes finished when toggled', async () => {
        runs = [createExecutionRun({ runId: 'run-running' }), createExecutionRun({ runId: 'run-finished', callId: 'call-2', sidechainId: 'side-2', status: 'succeeded', finishedAtMs: 1_700_000_000_000 })];
        const screen = await renderRuns();
        await flushHookEffects();
        expect(runRows(screen, 'run-running')).toHaveLength(1);
        expect(runRows(screen, 'run-finished')).toHaveLength(0);
        const filter = finishedFilters(screen)[0];
        expect(filter).toBeTruthy();
        await act(async () => { filter!.props.rightElement.props.onValueChange(true); });
        await flushHookEffects();
        expect(runRows(screen, 'run-running')).toHaveLength(1);
        expect(runRows(screen, 'run-finished')).toHaveLength(1);
    });
    it('updates a mounted attached Run row when its Session reports completion', async () => {
        const sessionId = 'sess-1';
        const attached = createExecutionRun({ runId: 'attached-run', happySessionId: sessionId });
        const prior = createExecutionRun({ runId: 'prior-run', status: 'succeeded' });
        runs = [attached, prior];
        const screen = await renderRuns();
        await act(async () => { finishedFilters(screen)[0]!.props.rightElement.props.onValueChange(true); });
        const status = () => runRows(screen, attached.runId)[0]?.props.run.status;
        expect(status()).toBe('running');
        const initialReadCount = listRequests().length;

        const finished = { ...attached, status: 'succeeded', finishedAtMs: attached.updatedAtMs + 1 } as const;
        runs = [finished, prior];
        const report = (sourceServerId: string, sessionId: string, runId: string, runStatus: 'running' | 'succeeded') =>
            handleEphemeralSocketUpdate({
                sourceServerId,
                update: EphemeralUpdateSchema.parse({
                    type: 'execution-run-updated',
                    sessionId,
                    run: {
                        runId,
                        callId: attached.callId,
                        sidechainId: attached.sidechainId,
                        intent: attached.intent,
                        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                        runClass: attached.runClass,
                        ioMode: attached.ioMode,
                        retentionPolicy: attached.retentionPolicy,
                        permissionMode: 'read_only',
                        status: runStatus,
                        startedAtMs: attached.startedAtMs,
                        ...(runStatus === 'succeeded' ? { finishedAtMs: finished.finishedAtMs } : {}),
                    },
                }),
                addActivityUpdate: () => {},
                addMachineActivityUpdate: () => {},
                getSessionEncryption: () => null,
                getSession: () => undefined,
                applyMessages: () => {},
            });
        await act(async () => {
            await report(serverB, sessionId, attached.runId, 'succeeded');
            await report(serverA, 'another-session', attached.runId, 'succeeded');
            await report(serverA, sessionId, 'sibling-run', 'succeeded');
            await report(serverA, sessionId, attached.runId, 'running');
        });
        expect(status()).toBe('running');
        expect(listRequests()).toHaveLength(initialReadCount);

        await act(async () => { await report(serverA, sessionId, attached.runId, 'succeeded'); });
        await waitForHomeGovernance(() => expect(status()).toBe('succeeded'));
        expect(listRequests()).toHaveLength(initialReadCount + 1);
    });
    it('offers the finished-run filter only when finished runs exist', async () => {
        runs = [createExecutionRun({ runId: 'running' })];
        const running = await renderRuns();
        await flushHookEffects();
        expect(runRows(running, 'running')).toHaveLength(1);
        expect(finishedFilters(running)).toHaveLength(0);
    });
    it('offers a stop control for running runs', async () => {
        runs = [createExecutionRun({ runId: 'run-running' })];
        const screen = await renderRuns();
        await flushHookEffects();
        expect(runRows(screen, 'run-running')).toHaveLength(1);
        expect(runRows(screen, 'run-running')[0]?.props.rightAccessory?.props.onPress).toEqual(expect.any(Function));
    });
    it('navigates to run details when pressing an execution run row', async () => {
        runs = [createExecutionRun({ runId: 'run-1' })];
        const screen = await renderRuns();
        await flushHookEffects();
        expect(runRows(screen, 'run-1')).toHaveLength(1);
        await act(async () => { runRows(screen, 'run-1')[0]!.props.onPress(); });
        expect(routerPush).toHaveBeenCalledWith(`/session/sess-1/runs/run-1?serverId=${encodeURIComponent(serverA)}`);
    });
    it('opens detached daemon Run details while offering their own Run Stop', async () => {
        runs = [createExecutionRun({ runId: 'run-detached', happySessionId: null })];
        const screen = await renderRuns();
        await flushHookEffects();
        const rows = runRows(screen, 'run-detached');
        expect(rows).toHaveLength(1);
        expect(screen.findAllByType(Item).filter(item => item.props.subtitle === 'runs.openSession')).toHaveLength(0);
        expect(rows[0]?.props.onPress).toEqual(expect.any(Function));
        expect(rows[0]?.props.rightAccessory).toBeTruthy();
    });
});
