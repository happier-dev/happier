/** @vitest-environment jsdom */
import * as React from 'react';
import { AppState, Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createDeferred, createReactNativeAppStateEmitter, renderScreenWithHappierUi } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHydratedPlainMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

// The authenticated Machine RPC is the network boundary; the Session target, store and summary union stay real.
const network = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(network.execute);
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/components/ui/overlays/AnchoredTooltip', () => ({
    default: (props: { testID?: string; label: string }) => React.createElement('View', { testID: props.testID }, props.label),
}));
const appState = createReactNativeAppStateEmitter('active');

async function expectResourceHelp(
    screen: Awaited<ReturnType<typeof renderScreenWithHappierUi>>,
    metric: 'cpu' | 'memory',
    reason: string,
) {
    const testID = `sessions-library:${metric}-help`;
    const help = screen.findAllHostsByTestId(testID).find(({ props }) =>
        props.accessibilityLabel === reason || props.accessibilityLabel === `—, ${reason}`);
    const shown = () => screen.findHostByTestId(`${testID}-tooltip`);
    expect(help?.props.focusable).toBe(true);
    expect(shown()).toBeNull();
    await act(async () => help?.props.onPointerEnter({ nativeEvent: { pointerType: 'mouse' } }));
    await vi.waitFor(() => expect(shown()?.props.children).toBe(reason));
    await act(async () => help?.props.onPointerLeave());
    expect(shown()).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await act(async () => help?.props.onFocus({ target: { matches: (selector: string) => selector === ':focus-visible' } }));
    await vi.waitFor(() => expect(shown()?.props.children).toBe(reason));
    await act(async () => help?.props.onBlur());
    expect(shown()).toBeNull();
}

appState.install(AppState);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

const { storage } = await import('@/sync/domains/state/storageStore');
const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
const { scopedMachineProcessesStore } = await import('@/sync/domains/machines/processes/machineProcessesStore');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { SessionAboutResources } = await import('@/components/sessions/info/SessionAboutResources');
const { compareSessionsLibraryResource, SessionsLibraryResource, SessionsLibraryResourceViewport, useSessionsLibraryResourceSort } = await import('./SessionsLibraryResources');
const beforeState = storage.getState();
const MB = 1024 * 1024;

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => {
    standardCleanup();
    scopedMachineProcessesStore.reset();
    network.execute.mockReset();
    storage.setState(beforeState);
    await homes.reset();
});

it.each([
    ['ended with no processes', false, { state: 'empty' }, 'Nothing is running for this session'],
    ['hosted with no processes', true, { state: 'empty' }, 'Couldn’t be measured'],
    ['ended with a read failure', false, { state: 'unavailable', reason: 'read_failed' }, 'Couldn’t be measured'],
] as const)('uses the same missing measurement reason in About and a Sessions cell when %s', async (_label, active, result, reason) => {
    const serverId = await homes.addHome({ name: 'Resources Home', serverUrl: 'https://empty-resources.test',
        serverIdentityId: 'srv_empty_resources', accountId: 'owner', currentAccount: true });
    await setActiveServer({ serverId, scope: 'tab' });
    const scope = { serverId, accountId: 'owner' };
    storage.setState({ profileScope: scope });
    storage.getState().setSocketStatus('connected');
    const machine = createHydratedPlainMachineFixture({ id: 'm1', accountId: scope.accountId,
        machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1 } });
    await publishMachineInventoryForTest(scope, [machine]);
    const sessionId = 's1';
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, active,
        metadata: { machineId: machine.id, path: '/repo', host: 'build-box' } })]);
    network.execute.mockImplementation(async (input: { payload: { cursor?: string }; signal: AbortSignal }) => {
        if (input.payload.cursor) return new Promise(resolve =>
            input.signal.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
        return { changed: true, cursor: 'first', answer: { kind: 'summary', sessions: [{ sessionId, result }] } };
    });

    let renderCellAgain = () => {};
    function Cell() {
        const [readings, setReadings] = React.useState(() => new Map());
        renderCellAgain = () => setReadings(new Map());
        return <SessionsLibraryResource rowKey={sessionId} serverId={serverId} sessionId={sessionId} metric="cpu" readings={readings} />;
    }
    const screen = await renderScreenWithHappierUi(<>
        <SessionAboutResources serverId={serverId} sessionId={sessionId} />
        <Cell />
    </>);
    try {
        await vi.waitFor(() => {
            expect(screen.findHostByTestId('sessions-library:cpu-help')?.props.accessibilityLabel).toBe(`—, ${reason}`);
            expect(screen.getTextContent()).toContain(reason);
        });
        await expectResourceHelp(screen, 'cpu', reason);
        // A help host would take the tap that opens the Session on a tablet.
        const os = Platform.OS;
        try {
            await act(async () => { Platform.OS = 'ios'; renderCellAgain(); });
            expect(screen.findHostByTestId('sessions-library:cpu-help')).toBeNull();
            expect(screen.findHostByTestId('sessions-library:cpu')?.props.accessibilityLabel).toBe(`—, ${reason}`);
        } finally { Platform.OS = os; }
    } finally { await screen.unmount(); }
});

const row = (key: string, type = 'session') => ({ key, item: { type } });
const newestFirst = (left: { key: string }, right: { key: string }) => left.key.localeCompare(right.key);

it('sorts on the readings delivered at the sort, with measured zero as a number and unknowns last both ways', () => {
    const snapshot = new Map([['a', { value: 0 }], ['b', { value: 12 }], ['e', { value: 12 }]]);
    const rows = [row('c'), row('a'), row('d'), row('b'), row('e'), row('h', 'header')];
    const order = (direction: 'ascending' | 'descending') =>
        [...rows].sort(compareSessionsLibraryResource({ key: 'cpu', direction, snapshot }, (left, right) =>
            left.item.type === 'header' ? -1 : right.item.type === 'header' ? 1 : newestFirst(left, right))).map(entry => entry.key);
    expect(order('descending')).toEqual(['h', 'b', 'e', 'a', 'c', 'd']);
    expect(order('ascending')).toEqual(['h', 'a', 'b', 'e', 'c', 'd']);
    // A reading that arrives after the sort does not move a row until the person sorts again.
    snapshot.set('d', { value: 99 });
    const copy = new Map(snapshot);
    snapshot.set('d', { value: 1 });
    expect([...rows].sort(compareSessionsLibraryResource({ key: 'cpu', direction: 'descending', snapshot: copy }, newestFirst))[0]?.key)
        .toBe('d');
});

it('retires a Home’s captured reading on Account change and preserves another Home’s rank', async () => {
    const changedHome = await homes.addHome({ name: 'Changing Home', serverUrl: 'https://changing-home.test',
        serverIdentityId: 'srv_changing_home', accountId: 'first', currentAccount: true });
    const steadyHome = await homes.addHome({ name: 'Steady Home', serverUrl: 'https://steady-home.test',
        serverIdentityId: 'srv_steady_home', accountId: 'steady', currentAccount: true });
    const first = await resolveServerCredentialAccountScope(changedHome);
    const steady = await resolveServerCredentialAccountScope(steadyHome);
    if (first.kind !== 'bound' || steady.kind !== 'bound') throw new Error('Expected both Homes to bind');
    const rows = [row('a'), row('b'), row('c')];
    let accounts: ReadonlyMap<string, string> = new Map([[changedHome, 'first'], [steadyHome, 'steady']]);
    const hook = await renderHook(() => useSessionsLibraryResourceSort(accounts, newestFirst));
    const keys = () => [...rows].sort(hook.getCurrent().order).map(entry => entry.key);
    const delivered = hook.getCurrent().readings;
    delivered.set('b', { cpu: { value: 50, serverId: changedHome, binding: captureServerCredentialAccountScopeLifetime(first) } });
    delivered.set('c', { cpu: { value: 1, serverId: steadyHome, binding: captureServerCredentialAccountScopeLifetime(steady) } });
    try {
        await act(async () => { hook.getCurrent().sort.onChange('cpu'); });
        expect(keys()).toEqual(['b', 'c', 'a']);
        accounts = new Map([[changedHome, 'second'], [steadyHome, 'steady']]);
        await hook.rerender();
        expect(hook.getCurrent().sort).toMatchObject({ key: 'cpu', direction: 'descending' });
        expect(keys()).toEqual(['c', 'a', 'b']);
        accounts = new Map([[changedHome, 'first'], [steadyHome, 'steady']]);
        await hook.rerender();
        expect(keys()).toEqual(['c', 'a', 'b']);
    } finally { await hook.unmount(); }
});

it('commits only the changed CPU cell and dates held About from the latest equal observation', async () => {
    const serverId = await homes.addHome({ name: 'Resource updates', serverUrl: 'https://resource-updates.test',
        serverIdentityId: 'srv_resource_updates', accountId: 'owner', currentAccount: true });
    await setActiveServer({ serverId, scope: 'tab' });
    storage.setState({ profileScope: { serverId, accountId: 'owner' } });
    storage.getState().setSocketStatus('connected');
    const scope = { serverId, accountId: 'owner' };
    const machine = createHydratedPlainMachineFixture({ id: 'm1', accountId: scope.accountId,
        machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1 } });
    await publishMachineInventoryForTest(scope, [machine]);
    const sessionIds = ['changes', 'unchanged'] as const;
    storage.getState().applySessions(sessionIds.map(id => createSessionFixture({ id, serverId, active: true,
        metadata: { machineId: machine.id, path: '/repo', host: 'build-box' } })));

    const latestAtMs = Date.now();
    const observedAtMs = latestAtMs - 60 * 60 * 1000;
    const summary = (sessionId: string, value: number, at: number) => ({ sessionId,
        result: { state: 'live', observedAtMs: at, total: { state: 'measured', processCount: 1,
            cpuPercent: { state: 'known', value, warmingCount: 0, missingCount: 0 },
            memoryBytes: { state: 'known', value: 64 * MB, missingCount: 0 } } } });
    const batch = (ids: readonly string[], cursor: string, cpu: number, at: number) => ({ changed: true, cursor,
        answer: { kind: 'summary', sessions: ids.map(id => summary(id, id === 'changes' ? cpu : 12, at)) } });
    const nextSample = createDeferred<ReturnType<typeof batch>>();
    let snapshot = { cursor: 'initial', cpu: 0, observedAtMs };
    network.execute.mockImplementation(async (input: { method: string;
        payload: { cursor?: string; sessionIds: string[] }; signal: AbortSignal }) => {
        expect(input.method).toBe(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1);
        if (!input.payload.cursor) return batch(input.payload.sessionIds, snapshot.cursor, snapshot.cpu, snapshot.observedAtMs);
        if (input.payload.cursor === 'initial') return nextSample.promise;
        return new Promise(resolve => input.signal.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
    });

    const commits: string[] = [];
    const accounts = new Map([[serverId, 'owner']]);
    const sortOwner = await renderHook(() => useSessionsLibraryResourceSort(accounts, newestFirst));
    const readings = sortOwner.getCurrent().readings;
    const screen = await renderScreenWithHappierUi(<>
        <SessionsLibraryResourceViewport sessions={sessionIds.map(sessionId => ({ rowKey: sessionId, serverId, sessionId }))} />
        {sessionIds.flatMap(sessionId => (['cpu', 'memory'] as const).map(metric => {
            const id = `${sessionId}:${metric}`;
            return <React.Profiler key={id} id={id} onRender={id => commits.push(id)}>
                <SessionsLibraryResource rowKey={sessionId} serverId={serverId} sessionId={sessionId} metric={metric} readings={readings} />
            </React.Profiler>;
        }))}
        <React.Profiler id="about" onRender={id => commits.push(id)}>
            <SessionAboutResources serverId={serverId} sessionId="unchanged" />
        </React.Profiler>
    </>);
    try {
        await vi.waitFor(() => {
            expect(readings.get('changes')?.cpu?.value).toBe(0);
            expect(readings.get('changes')?.memory?.value).toBe(64 * MB);
            expect(readings.get('unchanged')?.cpu?.value).toBe(12);
            expect(readings.get('unchanged')?.memory?.value).toBe(64 * MB);
            expect(screen.getTextContent()).toContain('12% CPU · 64 MiB');
        });
        commits.length = 0;
        await act(async () => {
            snapshot = { cursor: 'updated', cpu: 16, observedAtMs: latestAtMs };
            nextSample.resolve(batch(sessionIds, snapshot.cursor, snapshot.cpu, snapshot.observedAtMs));
        });
        expect(readings.get('changes')?.cpu?.value).toBe(16);
        expect(readings.get('changes')?.memory?.value).toBe(64 * MB);
        expect.soft(commits).toEqual(['changes:cpu']);

        await act(async () => storage.getState().setSocketStatus('disconnected'));
        const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');
        const { t } = await import('@/text');
        const held = t('surfaceState.asOf', { time: formatAsOfTime(latestAtMs) });
        expect(screen.getTextContent()).toContain(`64 MiB · ${held}`);
    } finally {
        await screen.unmount();
        await sortOwner.unmount();
    }
});

it('reads one summary per Machine for the visible cells and About together, and says a cloud Session has no reading', async () => {
    const serverId = await homes.addHome({ name: 'Library Resources', serverUrl: 'https://library-resources.test',
        serverIdentityId: 'srv_library_resources', accountId: 'owner', currentAccount: true });
    await setActiveServer({ serverId, scope: 'tab' });
    storage.setState({ profileScope: { serverId, accountId: 'owner' } });
    storage.getState().setSocketStatus('connected');
    const scope = { serverId, accountId: 'owner' };
    const machines = ['m1', 'm2'].map(id => createHydratedPlainMachineFixture({ id, accountId: 'owner',
        machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1 } }));
    await publishMachineInventoryForTest(scope, machines);
    const sessions = [['a1', 'm1'], ['a2', 'm1'], ['b1', 'm2'], ['cloud', null]].map(([id, machineId]) => createSessionFixture({
        id: id!, serverId, active: true, metadata: { ...(machineId ? { machineId } : {}), path: '/repo', host: machineId ?? 'cloud' } }));
    storage.getState().applySessions(sessions);
    const totals: Record<string, unknown> = {
        a1: { state: 'live', observedAtMs: 1000, total: { state: 'measured', processCount: 3,
            cpuPercent: { state: 'known', value: 0, warmingCount: 0, missingCount: 0 },
            memoryBytes: { state: 'known', value: 57_400_000, missingCount: 2 } } },
        a2: { state: 'live', observedAtMs: 1000, total: { state: 'measured', processCount: 1,
            cpuPercent: { state: 'unknown', reason: 'warming' },
            memoryBytes: { state: 'known', value: 57_400_000, missingCount: 0 } } },
        b1: { state: 'live', observedAtMs: 1000, total: { state: 'measured', processCount: 1,
            cpuPercent: { state: 'known', value: 12, warmingCount: 0, missingCount: 0 },
            memoryBytes: { state: 'known', value: 64 * MB, missingCount: 0 } } },
    };
    const snapshots: Array<{ machineId: string; sessionIds: readonly string[] }> = [];
    network.execute.mockImplementation(async (input: { method: string; machineId: string;
        payload: { cursor?: string; sessionIds: string[] }; signal: AbortSignal }) => {
        expect(input.method).toBe(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1);
        if (input.payload.cursor) {
            return new Promise(resolve => input.signal.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
        }
        snapshots.push({ machineId: input.machineId, sessionIds: input.payload.sessionIds });
        return { changed: true, cursor: `summary-${snapshots.length}`, answer: { kind: 'summary',
            sessions: input.payload.sessionIds.map(sessionId => ({ sessionId, result: totals[sessionId] })) } };
    });
    const accounts = new Map([[serverId, 'owner']]);
    const sortOwner = await renderHook(() => useSessionsLibraryResourceSort(accounts, newestFirst));
    const readings = sortOwner.getCurrent().readings;
    const cell = (sessionId: string, metric: 'cpu' | 'memory') =>
        <SessionsLibraryResource key={`${sessionId}:${metric}`} rowKey={sessionId} serverId={serverId} sessionId={sessionId} metric={metric} readings={readings} />;
    const viewport = ['a1', 'a2', 'b1', 'cloud'].map(sessionId => ({ rowKey: sessionId, serverId, sessionId }));
    const tree = (cells: readonly React.ReactElement[], reverse = false) => <>
        <SessionsLibraryResourceViewport sessions={reverse ? [...viewport].reverse() : viewport} />
        {cells}<SessionAboutResources serverId={serverId} sessionId="a1" />
    </>;
    const visible = [cell('a1', 'cpu'), cell('a1', 'memory'), cell('a2', 'cpu'), cell('b1', 'cpu'), cell('cloud', 'cpu')];
    const screen = await renderScreenWithHappierUi(tree(visible));
    try {
        await vi.waitFor(() => expect(readings.get('b1')?.cpu?.value).toBe(12));
        expect(snapshots.map(read => [read.machineId, [...read.sessionIds].sort()]).sort())
            .toEqual([['m1', ['a1', 'a2']], ['m2', ['b1']]]);
        const texts = screen.root.findAll(node => typeof node.props.testID === 'string' && /^sessions-library:(cpu|memory)(-help)?$/u.test(node.props.testID)
            && typeof node.type === 'string').map(node => [node.props.testID, node.props.accessibilityLabel]);
        expect(texts).toEqual(expect.arrayContaining([
            ['sessions-library:cpu', '0%'],
            ['sessions-library:memory', '54.7 MiB · Partial'],
            ['sessions-library:cpu-help', '—, Measuring…'],
            ['sessions-library:cpu', '12%'],
            ['sessions-library:cpu-help', 'Not applicable'],
        ]));
        const cpuTexts = screen.root.findAll(node => node.props.testID === 'sessions-library:cpu' && typeof node.type === 'string')
            .map(node => node.props.children);
        // A cell with no reading reads an em dash, never 0: a pinned column stays visible when every row is empty.
        expect(cpuTexts).toEqual(expect.arrayContaining(['0%', '12%', '—']));
        expect(screen.getTextContent()).toContain('54.7 MiB · Partial');
        expect(readings.get('a1')?.cpu?.value).toBe(0);
        expect(readings.get('a1')?.memory?.value).toBe(57_400_000);
        expect(readings.has('a2')).toBe(false);
        await expectResourceHelp(screen, 'cpu', 'Measuring…');
        await expectResourceHelp(screen, 'cpu', 'Not applicable');
        expect(snapshots).toHaveLength(2);
        // First move the existing cells, then recycle them, keeping the interested Session set unchanged.
        const initialReads = snapshots.slice();
        await screen.update(tree([...visible].reverse(), true));
        expect.soft(snapshots, 'stable-key reorder').toEqual(initialReads);
        await screen.update(tree([...visible].reverse().map(element => React.cloneElement(element, { key: `${String(element.key)}:again` })), true));
        await vi.waitFor(() => expect(readings.get('b1')?.cpu?.value).toBe(12));
        expect(snapshots, 'recycled cells with unchanged interests').toEqual(initialReads);
    } finally {
        await screen.unmount();
        await sortOwner.unmount();
    }
});


it('shows replacement Account Memory in a new Library cell while the viewport stays mounted', async () => {
    const focused = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://focused-resources.test',
        serverIdentityId: 'srv_focused_resources', accountId: 'focused', currentAccount: true });
    const serverId = await homes.addHome({ name: 'Background Home', serverUrl: 'https://retarget-resources.test',
        serverIdentityId: 'srv_retarget_resources', accountId: 'former', currentAccount: true });
    await setActiveServer({ serverId: focused, scope: 'tab' });
    storage.setState({ profileScope: { serverId: focused, accountId: 'focused' } });
    storage.getState().setSocketStatus('connected');
    const publishRow = async (accountId: string, sessionId: string, machineId: string) => {
        await publishMachineInventoryForTest({ serverId, accountId }, [createHydratedPlainMachineFixture({
            id: machineId, accountId, machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1 },
        })]);
        storage.getState().applyServerScopedSessionListRows(serverId, [createSessionListRenderableSessionFixture({
            id: sessionId, active: true, metadata: { machineId, path: '/repo', host: machineId },
        })], { source: 'ordinary', mode: 'replace' });
    };
    await publishRow('former', 'former-session', 'former-machine');

    const parks = new Map<string, AbortSignal>();
    network.execute.mockImplementation(async (input: { method: string; machineId: string;
        payload: { cursor?: string; sessionIds: string[] }; signal: AbortSignal }) => {
        expect(input.method).toBe(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1);
        if (input.payload.cursor) {
            parks.set(input.machineId, input.signal);
            return new Promise(resolve => input.signal.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
        }
        return { changed: true, cursor: input.machineId, answer: { kind: 'summary',
            sessions: input.payload.sessionIds.map(sessionId => ({ sessionId, result: {
                state: 'live', observedAtMs: Date.now(), total: { state: 'measured', processCount: 1,
                    cpuPercent: { state: 'known', value: 0, warmingCount: 0, missingCount: 0 },
                    memoryBytes: { state: 'known', value: (input.machineId === 'former-machine' ? 32 : 64) * MB, missingCount: 0 },
                },
            } })) } };
    });
    const sortOwner = await renderHook(() => useSessionsLibraryResourceSort(undefined, newestFirst));
    const readings = sortOwner.getCurrent().readings;
    const table = (sessionId: string) => <>
        <SessionsLibraryResourceViewport sessions={[{ rowKey: sessionId, serverId, sessionId }]} />
        <SessionsLibraryResource key={sessionId} rowKey={sessionId} serverId={serverId} sessionId={sessionId} metric="memory" readings={readings} />
    </>;
    const screen = await renderScreenWithHappierUi(table('former-session'));
    try {
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('32 MiB');
            expect(parks.has('former-machine')).toBe(true);
        });
        await act(async () => {
            await homes.switchAccount(serverId, 'replacement', { currentAccount: true });
            await publishRow('replacement', 'replacement-session', 'replacement-machine');
        });
        await screen.update(table('replacement-session'));
        // The viewport parks its next read only once the replacement answer is in the store; the cell must show it by then.
        await vi.waitFor(() => expect(parks.has('replacement-machine')).toBe(true));
        await act(async () => {});
        expect(screen.getTextContent()).toContain('64 MiB');
        expect(screen.getTextContent()).not.toContain('32 MiB');
        expect(parks.get('former-machine')?.aborted).toBe(true);
    } finally {
        await screen.unmount();
        await sortOwner.unmount();
    }
});

it('publishes the whole committed viewport in one replacement when two rows cross its edge', async () => {
    const serverId = await homes.addHome({ name: 'Resources viewport', serverUrl: 'https://resources-viewport.test',
        serverIdentityId: 'srv_resources_viewport', accountId: 'owner', currentAccount: true });
    const scope = { serverId, accountId: 'owner' };
    await setActiveServer({ serverId, scope: 'tab' });
    storage.setState({ profileScope: scope });
    storage.getState().setSocketStatus('connected');
    const machineId = 'm1';
    await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({ id: machineId, accountId: 'owner',
        machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1 } })]);
    storage.getState().applySessions(['a1', 'a2', 'a3'].map(id => createSessionFixture({
        id, serverId, active: true, metadata: { machineId, path: '/repo', host: machineId },
    })));

    const snapshots: string[][] = [];
    const parks: string[][] = [];
    network.execute.mockImplementation(async (input: { payload: { cursor?: string; sessionIds: string[] }; signal: AbortSignal }) => {
        expect(input.payload.sessionIds).not.toHaveLength(0);
        if (input.payload.cursor) {
            parks.push(input.payload.sessionIds);
            return new Promise(resolve => input.signal.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
        }
        snapshots.push(input.payload.sessionIds);
        return { changed: true, cursor: `viewport-${snapshots.length}`, answer: { kind: 'summary',
            sessions: input.payload.sessionIds.map(sessionId => ({ sessionId, result: { state: 'empty' } })) } };
    });
    const { useMachineSessionSummary } = await import('@/sync/domains/machines/processes/useMachineProcesses');
    function Viewport({ second }: Readonly<{ second: string }>) {
        // About's regular summary hook keeps A1 demanded while the viewport changes.
        useMachineSessionSummary({ serverId, sessionId: 'a1', machineId });
        return <SessionsLibraryResourceViewport sessions={['a1', second].map(sessionId => ({ rowKey: sessionId, serverId, sessionId }))} />;
    }
    const screen = await renderScreenWithHappierUi(<Viewport second="a2" />);
    try {
        await vi.waitFor(() => expect(parks).toContainEqual(['a1', 'a2']));
        const initialReadCount = snapshots.length;
        await screen.update(<Viewport second="a3" />);
        await vi.waitFor(() => expect(parks).toContainEqual(['a1', 'a3']));
        expect(snapshots.slice(initialReadCount), 'whole viewport replacement').toEqual([['a1', 'a3']]);
    } finally {
        await screen.unmount();
    }
});

it.each(['the Machine goes offline', 'the Session moves to another Machine', 'leaving the app and coming back', 'losing the connection for a moment'] as const)('keeps the chosen Memory order when %s', async mode => {
    const serverId = await homes.addHome({ name: 'Library Resources', serverUrl: 'https://library-resources.test',
        serverIdentityId: 'srv_library_resources', accountId: 'owner', currentAccount: true });
    await setActiveServer({ serverId, scope: 'tab' });
    const scope = { serverId, accountId: 'owner' };
    storage.setState({ profileScope: scope });
    storage.getState().setSocketStatus('connected');
    let lastActivityAt = Date.now();
    const machine = (id: string, active = true) => createHydratedPlainMachineFixture({ id, accountId: 'owner',
        machine: { active, activeAt: ++lastActivityAt, presenceProtocolVersion: 1, metadata: createMachineMetadataFixture({ host: id }) } });
    await publishMachineInventoryForTest(scope, [machine('m1'), machine('m2')]);
    const session = (id: string, machineId: string, version: number) => createSessionFixture({
        id, serverId, active: true, updatedAt: version, metadataVersion: version,
        metadata: { machineId, path: '/repo', host: machineId },
    });
    storage.getState().applySessions([session('a', 'm1', 1), session('b', 'm2', 1)]);
    const snapshots: string[] = [];
    const connectionLost = createDeferred<never>();
    let measured = true;
    connectionLost.promise.catch(() => {});
    network.execute.mockImplementation(async (input: { machineId: string;
        payload: { cursor?: string; sessionIds: string[] }; signal: AbortSignal }) => {
        if (input.payload.cursor) {
            const parked = new Promise(resolve => input.signal.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
            return mode === 'losing the connection for a moment' ? Promise.race([parked, connectionLost.promise]) : parked;
        }
        snapshots.push(input.machineId);
        return { changed: true, cursor: `summary-${snapshots.length}`, answer: { kind: 'summary',
            sessions: input.payload.sessionIds.map(sessionId => ({ sessionId,
                result: { state: 'live', observedAtMs: 1000, total: { state: 'measured', processCount: 1,
                    cpuPercent: { state: 'known', value: 0, warmingCount: 0, missingCount: 0 },
                    memoryBytes: measured
                        ? { state: 'known', value: (input.machineId === 'm1' ? 420 : sessionId === 'a' ? 256 : 64) * MB, missingCount: 0 }
                        : { state: 'unknown', reason: 'missing_coverage' },
                } } })) } };
    });
    const rows = [row('a'), row('b')];
    const accounts = new Map([[serverId, 'owner']]);
    let changeSort: ((key: string) => void) | undefined;
    let rowOrder: readonly string[] = [];
    function Table() {
        const { order, readings, sort } = useSessionsLibraryResourceSort(accounts, newestFirst);
        changeSort = sort.onChange;
        rowOrder = [...rows].sort(order).map(({ key }) => key);
        return <>
            <SessionsLibraryResourceViewport sessions={rowOrder.map(sessionId => ({ rowKey: sessionId, serverId, sessionId }))} />
            {rowOrder.map(key => <SessionsLibraryResource key={key} rowKey={key} serverId={serverId} sessionId={key} metric="memory" readings={readings} />)}
            <SessionAboutResources serverId={serverId} sessionId="a" />
        </>;
    }
    const screen = await renderScreenWithHappierUi(<Table />);
    const cells = () => screen.root.findAll(node => node.props.testID === 'sessions-library:memory' && typeof node.type === 'string')
        .map(node => node.props.children);
    try {
        await vi.waitFor(() => expect(cells()).toEqual(['420 MiB', '64 MiB']));
        expect(snapshots.sort()).toEqual(['m1', 'm2']);
        await act(async () => { changeSort?.('memory'); });
        expect(cells()).toEqual(['420 MiB', '64 MiB']);
        expect(snapshots).toHaveLength(2);
        if (mode === 'the Machine goes offline') {
            await act(async () => { await publishMachineInventoryForTest(scope, [machine('m1', false), machine('m2')]); });
            await vi.waitFor(() => expect(cells()).toEqual(['—', '64 MiB']));
            await expectResourceHelp(screen, 'memory', 'm1 is offline.');
            expect(snapshots).toHaveLength(2);
            expect(rowOrder).toEqual(['a', 'b']);
        } else if (mode === 'leaving the app and coming back') {
            await act(async () => { changeSort?.('memory'); });
            expect(rowOrder).toEqual(['b', 'a']);
            await act(async () => { storage.getState().setSocketStatus('paused'); appState.emit('background'); });
            expect(cells()).toEqual(['—', '—']);
            measured = false;
            await act(async () => { storage.getState().setSocketStatus('connected'); appState.emit('active'); });
            // Coming back reads both Machines again, first without a figure; the order stays the one the person chose.
            await vi.waitFor(() => expect(snapshots).toHaveLength(4));
            await act(async () => {});
            expect(cells()).toEqual(['—', '—']);
            expect(rowOrder).toEqual(['b', 'a']);
            return;
        } else if (mode === 'losing the connection for a moment') {
            await act(async () => { changeSort?.('memory'); });
            expect(rowOrder).toEqual(['b', 'a']);
            await act(async () => { storage.getState().setSocketStatus('disconnected'); connectionLost.reject(new Error('socket closed')); });
            await act(async () => { storage.getState().setSocketStatus('connecting'); });
            expect(cells()).toEqual(['—', '—']);
            expect(rowOrder).toEqual(['b', 'a']);
            await act(async () => { storage.getState().setSocketStatus('connected'); });
            expect(rowOrder).toEqual(['b', 'a']);
            return;
        } else {
            await act(async () => { storage.getState().applySessions([session('a', 'm2', 2)]); });
            await vi.waitFor(() => expect(cells()).toEqual(['256 MiB', '64 MiB']));
            expect(rowOrder).toEqual(['a', 'b']);
        }
        // The next deliberate sort captures current figures and still toggles from descending to ascending.
        const readsBeforeSort = snapshots.length;
        await act(async () => { changeSort?.('memory'); });
        expect(cells()).toEqual(mode === 'the Machine goes offline' ? ['64 MiB', '—'] : ['64 MiB', '256 MiB']);
        await act(async () => { changeSort?.('memory'); });
        expect(cells()).toEqual(mode === 'the Machine goes offline' ? ['64 MiB', '—'] : ['256 MiB', '64 MiB']);
        expect(snapshots).toHaveLength(readsBeforeSort);
    } finally { await screen.unmount(); }
});

it('sorts by CPU only while columns are drawn and keeps the choice for when they are', async () => {
    const accounts = new Map<string, string>();
    let columns = true;
    const owner = await renderHook(() => useSessionsLibraryResourceSort(accounts, newestFirst, columns));
    await act(async () => { owner.getCurrent().sort.onChange('cpu'); });
    expect(owner.getCurrent().sort).toMatchObject({ key: 'cpu', direction: 'descending' });
    columns = false;
    await owner.rerender();
    expect(owner.getCurrent().sort).toMatchObject({ key: 'updated', direction: 'descending' });
    columns = true;
    await owner.rerender();
    expect(owner.getCurrent().sort).toMatchObject({ key: 'cpu', direction: 'descending' });
    await owner.unmount();
});

it('evaluates summary snapshots only for changed sessions and skips viewport/cell rerenders on unrelated parent updates', async () => {
    const serverId = await homes.addHome({ name: 'Scoped Fanout', serverUrl: 'https://scoped-fanout.test',
        serverIdentityId: 'srv_scoped_fanout', accountId: 'owner', currentAccount: true });
    await setActiveServer({ serverId, scope: 'tab' });
    storage.setState({ profileScope: { serverId, accountId: 'owner' } });
    storage.getState().setSocketStatus('connected');
    const scope = { serverId, accountId: 'owner' };
    const machine = createHydratedPlainMachineFixture({ id: 'm1', accountId: scope.accountId,
        machine: { active: true, activeAt: Date.now(), presenceProtocolVersion: 1 } });
    await publishMachineInventoryForTest(scope, [machine]);
    const sessionIds = Array.from({ length: 12 }, (_, index) => `s-${String(index).padStart(2, '0')}`);
    storage.getState().applySessions(sessionIds.map(id => createSessionFixture({ id, serverId, active: true,
        metadata: { machineId: machine.id, path: '/repo', host: 'build-box' } })));

    const summary = (sessionId: string, cpu: number, at: number) => ({ sessionId,
        result: { state: 'live' as const, observedAtMs: at, total: { state: 'measured' as const, processCount: 1,
            cpuPercent: { state: 'known' as const, value: cpu, warmingCount: 0, missingCount: 0 },
            memoryBytes: { state: 'known' as const, value: 64 * MB, missingCount: 0 } } } });
    const nextTick = createDeferred<{ changed: true; cursor: string; answer: { kind: 'summary'; sessions: ReturnType<typeof summary>[] } }>();
    network.execute.mockImplementation(async (input: { method: string;
        payload: { cursor?: string; sessionIds: string[] }; signal: AbortSignal }) => {
        expect(input.method).toBe(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1);
        if (!input.payload.cursor) {
            return { changed: true, cursor: 'initial', answer: { kind: 'summary',
                sessions: input.payload.sessionIds.map(id => summary(id, 5, 1000)) } };
        }
        if (input.payload.cursor === 'initial') return nextTick.promise;
        return new Promise(resolve => input.signal.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
    });

    const accounts = new Map([[serverId, 'owner']]);
    const sortOwner = await renderHook(() => useSessionsLibraryResourceSort(accounts, newestFirst));
    const readings = sortOwner.getCurrent().readings;
    const { syncPerformanceTelemetry } = await import('@/sync/runtime/syncPerformanceTelemetry');
    const previousTelemetry = syncPerformanceTelemetry.isEnabled();
    syncPerformanceTelemetry.configure({ enabled: true });
    const socketSelectorRuns = () => syncPerformanceTelemetry.snapshot().events
        .find(event => event.name === 'sync.store.storage.selector.selectSessionResourcesHomeSocketStatus')?.count ?? 0;

    let cellCommits = 0;
    const renderTree = (unrelatedTick: number) => (
        <React.Fragment key="root">
            <SessionsLibraryResourceViewport sessions={sessionIds.map(sessionId => ({ rowKey: sessionId, serverId, sessionId }))} />
            {sessionIds.flatMap(sessionId => (['cpu', 'memory'] as const).map(metric => (
                <React.Profiler key={`${sessionId}:${metric}`} id={`${sessionId}:${metric}`} onRender={() => { cellCommits += 1; }}>
                    <SessionsLibraryResource rowKey={sessionId} serverId={serverId} sessionId={sessionId} metric={metric} readings={readings} />
                </React.Profiler>
            )))}
            {unrelatedTick > 0 ? null : null}
        </React.Fragment>
    );

    const screen = await renderScreenWithHappierUi(renderTree(0));
    const summarySpy = vi.spyOn(scopedMachineProcessesStore, 'getSessionSummary');
    try {
        await vi.waitFor(() => expect(readings.get('s-11')?.cpu?.value).toBe(5));

        // 1. Live daemon tick where only s-00 changes: only s-00's cells evaluate snapshots (24 -> <=4; 0 for s-01..s-11).
        summarySpy.mockClear();
        cellCommits = 0;
        await act(async () => {
            nextTick.resolve({ changed: true, cursor: 'tick-2', answer: { kind: 'summary',
                sessions: sessionIds.map(id => summary(id, id === 's-00' ? 48 : 5, 2000)) } });
        });
        expect(readings.get('s-00')?.cpu?.value).toBe(48);
        expect(cellCommits).toBe(1);
        const readSessionIds = summarySpy.mock.calls.map(([, sessionId]) => sessionId);
        expect(new Set(readSessionIds)).toEqual(new Set(['s-00']));
        expect(readSessionIds.filter(id => id !== 's-00')).toHaveLength(0);

        // 2. Unrelated parent rerender with equal viewport session tuples: 0 viewport demand and 0 cell rerenders.
        summarySpy.mockClear();
        const socketRunsBefore = socketSelectorRuns();
        await screen.update(renderTree(1));
        expect(summarySpy).not.toHaveBeenCalled();
        expect(socketSelectorRuns() - socketRunsBefore).toBe(0);
    } finally {
        summarySpy.mockRestore();
        nextTick.resolve({ changed: true, cursor: 'tick-2', answer: { kind: 'summary', sessions: [] } });
        await screen.unmount();
        await sortOwner.unmount();
        syncPerformanceTelemetry.configure({ enabled: previousTelemetry });
        syncPerformanceTelemetry.reset();
    }
});
