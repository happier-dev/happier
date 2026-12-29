// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createHydratedPlainMachineFixture, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { Machine } from '@/sync/domains/state/storageTypes';

const probe = vi.hoisted(() => ({
    rpc: vi.fn(),
    headerCommits: 0,
    settingsCommits: 0,
    exactPresenceObservers: 0,
    replacementCaptionReaders: 0,
    replacementCandidateEvaluations: 0,
    params: { id: 'page-machine', serverId: 'srv_machine_foreign', tab: 'overview' },
}));
vi.mock('@/sync/store/hooks', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
    return {
        ...actual,
        useMachineListForServerSelection: ((serverId, select, demand) => {
            const replacement = /useMachineAdministrationActions/.test(new Error().stack ?? '');
            const counted = React.useCallback<typeof select>(machines => {
                if (replacement && machines.length > 0) probe.replacementCandidateEvaluations++;
                return select(machines);
            }, [replacement, select]);
            return actual.useMachineListForServerSelection(serverId, counted, demand);
        }) satisfies typeof actual.useMachineListForServerSelection,
        useServerScopedMachineLabel: (...args: Parameters<typeof actual.useServerScopedMachineLabel>) => {
            const caption = args[0] === probe.params.serverId && args[1] === 'new-machine';
            React.useEffect(() => {
                if (!caption) return;
                probe.replacementCaptionReaders++;
                return () => { probe.replacementCaptionReaders--; };
            }, [caption]);
            return actual.useServerScopedMachineLabel(...args);
        },
    };
});
vi.mock('@/sync/domains/machines/reachability/useMachinePresenceSummary', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/domains/machines/reachability/useMachinePresenceSummary')>();
    return {
        ...actual,
        useMachinePresenceSummary: (...args: Parameters<typeof actual.useMachinePresenceSummary>) => {
            // Count the detail page's live online observers and let the actual sources run.
            // Settings also has independent feature-specific Machine request demand.
            const pageObserver = args[0] === probe.params.serverId && args[1] === probe.params.id
                && /\b(?:useMachinePageTarget\.ts|machinePagePresence\.tsx):/.test(new Error().stack ?? '');
            React.useEffect(() => {
                if (!pageObserver) return;
                probe.exactPresenceObservers += 1;
                return () => { probe.exactPresenceObservers -= 1; };
            }, [pageObserver]);
            return actual.useMachinePresenceSummary(...args);
        },
    };
});
vi.mock('./MachineSettingsTab', async importOriginal => {
    const actual = await importOriginal<typeof import('./MachineSettingsTab')>();
    return {
        ...actual,
        MachineSettingsTab: (props: React.ComponentProps<typeof actual.MachineSettingsTab>) => {
            React.useLayoutEffect(() => { probe.settingsCommits += 1; });
            return <actual.MachineSettingsTab {...props} />;
        },
    };
});
vi.mock('./MachinePageHeader', async importOriginal => {
    const actual = await importOriginal<typeof import('./MachinePageHeader')>();
    return {
        ...actual,
        MachinePageHeader: (props: React.ComponentProps<typeof actual.MachinePageHeader>) => (
            <React.Profiler id="Machine header" onRender={() => { probe.headerCommits += 1; }}>
                <actual.MachinePageHeader {...props} />
            </React.Profiler>
        ),
    };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => probe.params,
}).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
        addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(probe.rpc));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { MachinePageScreen } = await import('./MachinePageScreen');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { MachineSettingsTab } = await import('./MachineSettingsTab');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { t } = await import('@/text');

beforeEach(() => { installReactDomPortalBoundaryForTests(); });
afterEach(() => { standardCleanup(); vi.restoreAllMocks(); probe.rpc.mockReset(); });

it('gives an already-replaced Machine one caption reader on Settings', async () => {
    probe.params.tab = 'settings';
    const serverId = probe.params.serverId;
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-foreign.example.test', serverIdentityId: serverId });
    onTestFinished(() => connection.dispose());
    const accountId = captureActiveServerAccountScopeLifetime()!.scope.accountId;
    const old = createHydratedPlainMachineFixture({
        id: probe.params.id,
        accountId,
        machine: { isShared: false, replacedByMachineId: 'new-machine' },
    });
    const next = createMachineFixture({ id: 'new-machine', isShared: false,
        metadata: { ...old.metadata!, displayName: 'Replacement desk' } });
    storage.setState({ isDataReady: true, isSessionDraftsReady: true });
    await publishMachineInventoryForTest({ serverId, accountId }, [old, next]);
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}><MachinePageScreen /></AuthProvider>);
    onTestFinished(() => screen.unmount());
    await vi.waitFor(() => expect(screen.findHostByTestId('machine-replacement-repair-undo')).not.toBeNull());
    expect(screen.getTextContent()).toContain('Replacement desk');
    expect(probe.replacementCaptionReaders).toBe(1);

    const publish = async (rows: readonly Machine[]) => {
        await act(async () => publishMachineInventoryForTest({ serverId, accountId }, [...rows]));
    };
    probe.replacementCandidateEvaluations = 0;
    const added = createMachineFixture({ id: 'later-machine', isShared: false });
    await publish([old, next, added]);
    expect.soft(probe.replacementCandidateEvaluations, 'header and Settings Undo ignore launch-list changes').toBe(0);
    expect(screen.findHostByTestId('machine-replacement-repair-undo')).not.toBeNull();

    const cleared = { ...old, replacedByMachineId: null };
    await publish([cleared]);
    expect(screen.findHostByTestId('machine-replacement-repair-undo')).toBeNull();
    expect(screen.findHostByTestId('machine-replacement-repair-open')).toBeNull();
    await publish([cleared, added]);
    expect(screen.findHostByTestId('machine-replacement-repair-open')).not.toBeNull();
    expect(probe.replacementCandidateEvaluations).toBeGreaterThan(0);
});

it('shares one exact presence observer across the wide header, tab counts, and Settings body', async () => {
    probe.params.tab = 'settings';
    const serverId = probe.params.serverId;
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-foreign.example.test', serverIdentityId: serverId });
    onTestFinished(() => connection.dispose());
    const accountId = captureActiveServerAccountScopeLifetime()!.scope.accountId;
    const startedAt = Date.now() - 150_000;
    const machine = createMachineFixture({ id: 'page-machine', active: true, activeAt: startedAt,
        presenceProtocolVersion: 1, storageMode: 'plain', isShared: false,
        daemonState: { status: 'running', managedServices: { running: 9, failing: 0 } } });
    storage.setState({ isDataReady: true, isSessionDraftsReady: true });
    await publishMachineInventoryForTest({ serverId, accountId }, [machine]);
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}><MachinePageScreen /></AuthProvider>);
    onTestFinished(() => screen.unmount());
    const body = () => screen.root.findByType(MachineSettingsTab);
    const tabBar = () => {
        const [bar] = screen.root.findAll(node => node.props.testIDPrefix === 'machine-page-tab'
            && Array.isArray(node.props.tabs));
        if (!bar) throw new Error('Expected the wide Machine detail tab bar');
        return bar;
    };
    const count = () => {
        const bar = tabBar();
        const tabs: readonly { id: string; count?: string }[] = [...bar.props.tabs, ...bar.props.overflow.items];
        return tabs.find(tab => tab.id === 'services')?.count;
    };
    await vi.waitFor(() => {
        expect(body().props.online).toBe(true);
        expect(count()).toBe('9');
        expect(screen.getTextContent()).toContain(t('machineDetailPage.online'));
    });
    expect(probe.exactPresenceObservers).toBe(1);

    const pulse = (active: boolean, activeAt: number) => act(async () => {
        storage.getState().applyMachineActivityUpdates([{ id: machine.id, active, activeAt }],
            { sourceServerId: serverId, sourceAccountId: accountId });
    });
    const settingsBefore = probe.settingsCommits;
    const headerBefore = probe.headerCommits;
    const onlineTabs = tabBar().props.tabs;
    await pulse(true, startedAt + 1_000);
    await pulse(true, startedAt + 2_000);
    expect(probe.settingsCommits - settingsBefore).toBe(0);
    expect(probe.headerCommits - headerBefore).toBe(0);
    expect(tabBar().props.tabs).toBe(onlineTabs);
    await pulse(false, startedAt + 2_000);
    expect(body().props.online).toBe(false);
    expect(count()).toBeUndefined();
    expect(screen.getTextContent()).toContain(t('machineDetailPage.offlineFact', { lastSeen: t('time.minutesAgo', { count: 2 }) }));

    const offlineSettings = probe.settingsCommits;
    const offlineTabs = tabBar().props.tabs;
    await pulse(false, Date.now());
    expect(screen.getTextContent()).toContain(t('machineDetailPage.offlineFact', { lastSeen: t('time.justNow') }));
    expect(probe.settingsCommits - offlineSettings).toBe(0);
    expect(tabBar().props.tabs).toBe(offlineTabs);
    expect(probe.exactPresenceObservers).toBe(1);
});

// The Overview still updates its vitals leaf. Its header and the whole Sandboxes tab
// have no reason to commit when only a resource sample changes.
it.each(['overview', 'sandboxes'])('keeps the %s page quiet for unrelated resource arrivals', async tab => {
    probe.params.tab = tab;
    probe.headerCommits = 0;
    const serverId = 'srv_machine_foreign';
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-foreign.example.test', serverIdentityId: serverId });
    onTestFinished(() => connection.dispose());
    // Current daemons publish their registry projection revision, so a resource sample is not a registry change.
    const daemonState = { status: 'running', pid: 4242, startedAt: 1, contributionRegistryProjectionRevision: 1 } as Machine['daemonState'];
    const page = createMachineFixture({ id: 'page-machine', active: false, activeAt: 0, storageMode: 'plain', isShared: false,
        installationId: 'installation', daemonState, daemonStateVersion: 1 });
    const other = createMachineFixture({ id: 'other-machine', active: false, activeAt: 0, storageMode: 'plain', isShared: false,
        daemonState, daemonStateVersion: 1 });
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, machines: { [page.id]: page, [other.id]: other },
        machineListByServerId: { [serverId]: [page, other] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    let commits = 0;
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
        <React.Profiler id="Machine page" onRender={() => { commits += 1; }}><MachinePageScreen /></React.Profiler>
    </AuthProvider>);
    onTestFinished(() => screen.unmount());
    // Sandboxes folded into Security (machine-surfaces-1204): its page opens with Security selected.
    expect(screen.findByTestId(`machine-page-tab:${tab === 'sandboxes' ? 'security' : tab}`)?.props.accessibilityState?.selected).toBe(true);
    // Let mount-time reads settle: count only what the publications cause.
    for (let attempt = 0, quiet = 0; attempt < 10 && quiet < 3; attempt++) {
        const seen = commits;
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
        quiet = commits === seen ? quiet + 1 : 0;
    }
    const publishSample = async (machine: Machine, sample: number) => {
        const row: Machine = { ...machine, daemonStateVersion: sample + 2, seq: sample + 2, updatedAt: sample + 2,
            daemonState: { ...daemonState, resources: { v: 1, vitals: { state: 'unavailable', reason: 'reader_failed', since: sample },
                attention: { level: 'calm', reasons: [] } } } };
        const before = tab === 'overview' ? probe.headerCommits : commits;
        await act(async () => storage.getState().applyMachines([row], false, { sourceServerId: serverId }));
        return (tab === 'overview' ? probe.headerCommits : commits) - before;
    };
    // The first publication after mount settles once (Overview's capability/inventory readers adopt their first
    // live snapshot); the steady state is what a busy Account pays every sample.
    await publishSample(other, 0);
    await publishSample(page, 0);
    const foreign: number[] = [];
    const selected: number[] = [];
    for (let sample = 1; sample <= 4; sample++) {
        foreign.push(await publishSample(other, sample));
        selected.push(await publishSample(page, sample));
    }
    expect({ foreign, selected }).toEqual({ foreign: [0, 0, 0, 0], selected: [0, 0, 0, 0] });
    if (tab === 'overview') {
        const before = commits;
        await publishSample(page, 5);
        expect(commits - before).toBeGreaterThan(0);
    }
});
