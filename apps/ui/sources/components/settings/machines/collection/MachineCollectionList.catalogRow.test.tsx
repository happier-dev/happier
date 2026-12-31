import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installMachinesSettingsCommonModuleMocks } from '../machinesSettingsTestHelpers';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installMachinesSettingsCommonModuleMocks({ text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => key === 'machineAttention.listNeedLook' ? `${key}:${params?.count}` : key });
} });

// Vitest resolves the Metro lazy-loading boundary; the real Action executor stays beneath it.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const vitalsRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>();
    return { ...original, machineRpcWithServerScope: (...args: Parameters<typeof original.machineRpcWithServerScope>) =>
        vitalsRpc.getMockImplementation() ? vitalsRpc(...args) : original.machineRpcWithServerScope(...args) };
});

const { MachineCollectionRail } = await import('./MachineCollectionList');
const { MachinesColumn } = await import('@/components/machines/collection/MachinesColumn');
const { machineCollectionHref } = await import('./machineCollectionModel');
const { WorkspaceDestinationRow } = await import('@/components/appShell/workspace/WorkspaceDestinationRow');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');

afterEach(() => { standardCleanup(); vi.restoreAllMocks(); });

it('counts active presets in the Machines rail without opening their bodies', async () => {
    await home.reset();
    const profileId = await home.addHome({ name: 'Studio Home', serverUrl: 'https://studio.example',
        serverIdentityId: 'srv_studio', accountId: 'account-a', active: true, currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_studio' } } });
    home.answer(profileId, '/v1/features', { body: features });
    home.answer(profileId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: profileId, snapshot: { status: 'ready', features } });
    home.answer(profileId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
    await home.setActionPolicy(profileId, 'machines.presets.list', 'ui', 'allowed');
    const projections: Array<string | undefined> = [];
    home.answer(profileId, '/v1/machines/presets/list', { select: input => {
        const { projection } = input as { projection?: string };
        projections.push(projection);
        return projection === 'count'
            ? { body: { kind: 'count', count: 1 } }
            : { body: { kind: 'listed', presets: [] } };
    } });
    await publishMachineInventoryForTest({ serverId: profileId, accountId: 'account-a' }, [createMachineFixture()]);
    const screen = await renderScreen(<MachineCollectionRail />);
    const presetRequests = () => home.requests.filter(request => request.path === '/v1/machines/presets/list');
    await waitForHomeGovernance(() => expect(presetRequests(), JSON.stringify(home.requests.map(request => request.path))).toHaveLength(1));
    expect(projections).toEqual(['count']);
    await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props?.testID === 'settings.machines.presets'
        && node.props.detail === '1').length).toBeGreaterThan(0));
});

it.each([false, true])('gives the machine its identity glyph and whole name row (this computer: %s)', async isThisComputer => {
    await home.reset();
    const profileId = await home.addHome({
        name: 'Studio Home', serverUrl: 'https://studio.example',
        serverIdentityId: 'studio', accountId: 'account-a', active: true,
    });
    home.answer(profileId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'studio' } } });
    home.answer(profileId, '/v1/features', { body: features });
    home.answer(profileId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: profileId, snapshot: { status: 'ready', features } });
    const machine = createMachineFixture({
        id: 'studio-machine', active: false, activeAt: 0,
        metadata: { ...createMachineFixture().metadata!, displayName: 'Studio', host: 'studio.internal', platform: 'linux' },
    });
    await publishMachineInventoryForTest({ serverId: profileId, accountId: 'account-a' }, [machine]);
    const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
    const { publishLocalDaemonStatus } = await import('../localControl/localDaemonSharedState');
    publishLocalDaemonStatus(getSystemTasksRunner(), { machineId: isThisComputer ? machine.id : null });
    const screen = await renderScreen(<MachineCollectionRail />);
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('Studio');
    });
    const row = screen.tree.findAll(node => typeof node.type !== 'string'
        && node.props.testID === `settings.machines.row.${profileId}.studio-machine` && 'title' in node.props)[0]!;
    // One line in the rail: the host stays in the row's accessible name, not on a second line.
    expect(screen.getTextContent()).not.toContain('studio.internal');
    expect(row.props.accessibilityLabel).toContain('studio.internal');
    const { Icon } = await import('@/components/ui/icons/Icon');
    expect(row.findAll(node => node.type === Icon).some(node => node.props.name === (isThisComputer ? 'laptop' : 'hard-drives'))).toBe(true);
    expect(row.props.rightElement).toBeUndefined();
    // The row offers the page its press opens to the workspace (open in tab/split, drag).
    expect(screen.tree.findAllByType(WorkspaceDestinationRow).map(node => node.props.href))
        .toContain(machineCollectionHref({ kind: 'machine', machineId: 'studio-machine', serverId: profileId } as never));
    // An offline machine has no live summary: its one word stands at the row's end; the glyph says what kind it is.
    expect(screen.findByTestId(`settings.machines.row.${profileId}.studio-machine.summary`)).toBeNull();
    expect(row.props.detail).toBe('machineDetailPage.offline');
    expect(row.props.accessibilityLabel).toContain('settingsOverview.machineOffline');
    expect(screen.getTextContent()).not.toContain('Linux');
    expect(screen.getTextContent()).not.toContain('managedRetention.pageDescriptionShort');
    expect(screen.getTextContent()).toContain('settings.overview');
    expect(screen.getTextContent()).not.toContain('allMachines.rowTitle');
});

it.each([
    { active: true, locked: false }, { active: false, locked: false }, { active: true, locked: true },
])('leaves a shared machine its whole row: the group names the owner (online: $active, locked: $locked)', async ({ active, locked }) => {
    await home.reset();
    const profileId = await home.addHome({
        name: 'Studio Home', serverUrl: 'https://studio.example',
        serverIdentityId: 'studio', accountId: 'account-a', active: true,
    });
    home.answer(profileId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'studio' } } });
    home.answer(profileId, '/v1/features', { body: features });
    home.answer(profileId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: profileId, snapshot: { status: 'ready', features } });
    await publishMachineInventoryForTest({ serverId: profileId, accountId: 'account-a' }, [createMachineFixture({
        id: `shared-${active}`, active, activeAt: active ? Date.now() : 0, isShared: true,
        access: { custodian: { accountId: 'owner', displayName: 'Rowan' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
        metadata: { ...createMachineFixture().metadata!, displayName: 'Render box', host: 'render.internal', platform: 'linux' },
        ...(locked ? { metadata: null, availability: { kind: 'locked', reason: 'recipient_encryption_incompatible' } } : {}),
    } as Parameters<typeof createMachineFixture>[0])]);
    const screen = await renderScreen(<MachineCollectionRail />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(locked ? 'machine.lockedReason.accountNotEncrypted' : 'Render box'));
    const row = screen.tree.findAll(node => typeof node.type !== 'string'
        && node.props.testID === `settings.machines.row.${profileId}.shared-${active}` && 'title' in node.props)[0]!;
    expect(screen.getTextContent()).toContain('machines.destinations.shared');
    expect(row.props.detail).toBe(active ? undefined : 'machineDetailPage.offline');
    // Why a machine can't be used is a sentence: it stands under the name instead of taking the name's room.
    expect(row.props.subtitle).toBe(locked ? 'machine.lockedReason.accountNotEncrypted' : undefined);
    expect(row.props.accessibilityLabel).toContain('machines.destinations.owner');
});

// Owner 2026-11-15 (A5, ade8e626): a "Machines" label sat over "Your machines". The named group heads its machines.
// (The column's search behind the magnifier is the shell column's one rule: CollectionList.navigationRow.test.ts.)
it('heads the machines with their own group alone', async () => {
    await home.reset();
    const profileId = await home.addHome({
        name: 'Studio Home', serverUrl: 'https://studio.example',
        serverIdentityId: 'studio', accountId: 'account-a', active: true,
    });
    home.answer(profileId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'studio' } } });
    home.answer(profileId, '/v1/features', { body: features });
    home.answer(profileId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: profileId, snapshot: { status: 'ready', features } });
    const machines = Array.from({ length: 9 }, (_, index) => createMachineFixture({
        id: `build-${index}`, active: false, activeAt: 0,
        metadata: { ...createMachineFixture().metadata!, displayName: `Build ${index}`, host: `build-${index}.internal`, platform: 'linux' },
    }));
    await publishMachineInventoryForTest({ serverId: profileId, accountId: 'account-a' }, machines);
    const screen = await renderScreen(<MachineCollectionRail />);
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('machines.destinations.yours');
    });
    expect(screen.findByTestId('settings.machines.rail.machinesLabel')).toBeNull();
});

// Owner 2026-11-15 (B2, ade8e626) and owner bar 11-16: rows follow their content and draw no unlabelled sparklines.
// The rail keeps machine identity and presence on one line. The overview and popover carry resource attention.
it('keeps a reporting Machine on one rail line while presence updates still arrive', async () => {
    await home.reset();
    const profileId = await home.addHome({
        name: 'Studio Home', serverUrl: 'https://studio.example',
        serverIdentityId: 'studio', accountId: 'account-a', active: true,
    });
    home.answer(profileId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'studio' } } });
    home.answer(profileId, '/v1/features', { body: features });
    home.answer(profileId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId: profileId, snapshot: { status: 'ready', features } });
    const base = createMachineFixture();
    const online = (id: string, daemonState: Record<string, unknown>) => createMachineFixture({
        id, active: true, activeAt: Date.now(), daemonState: { ...base.daemonState, ...daemonState },
        metadata: { ...base.metadata!, displayName: id, host: `${id}.internal`, platform: 'linux' },
    });
    const host = { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 };
    const reporting = online('reporting-machine', { resources: { v: 1, vitals: { state: 'reporting' }, host, attention: { level: 'needs_you',
        reasons: [{ key: 'memory', level: 'needs_you', since: 1, metric: 'memory', kind: 'memory_pressure', pressure: 'critical', swapping: false }] } } });
    const calm = online('calm-machine', { resources: { v: 1, vitals: { state: 'reporting' }, host, attention: { level: 'calm', reasons: [] } } });
    const silent = online('silent-machine', {});
    await publishMachineInventoryForTest({ serverId: profileId, accountId: 'account-a' }, [reporting, calm, silent]);
    const activity = await import('@/sync/domains/machines/machineActivity');
    const subscribeMachineActivity = activity.subscribeMachineActivity;
    const liveSubscriptions = new Set<object>();
    let liveSilent = silent;
    // Observe real attachment/release pairs; setup may replace a presence source before it settles.
    const subscribe = vi.spyOn(activity, 'subscribeMachineActivity').mockImplementation((machine, listener, markChanged) => {
        const stop = subscribeMachineActivity(machine, listener, markChanged);
        const token = {};
        if ('id' in machine && machine.id === silent.id) { liveSilent = machine as typeof silent; liveSubscriptions.add(token); }
        return () => { liveSubscriptions.delete(token); stop(); };
    });
    const commits = vi.fn();
    const screen = await renderScreen(<React.Profiler id="rail" onRender={commits}><MachinesColumn /></React.Profiler>);
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('silent-machine');
        expect(screen.getTextContent()).toContain('reporting-machine');
    });
    expect(screen.findHostByTestId(`settings.machines.row.${profileId}.reporting-machine.summary`)).toBeNull();
    expect(screen.findHostByTestId(`settings.machines.row.${profileId}.silent-machine.summary`)).toBeNull();
    expect(screen.findHostByTestId(`settings.machines.row.${profileId}.calm-machine.summary`)).toBeNull();
    const silentRow = screen.tree.findAll(node => typeof node.type !== 'string'
        && node.props.testID === `settings.machines.row.${profileId}.silent-machine` && 'title' in node.props)[0]!;
    expect(silentRow.props.subtitle).toBeUndefined();
    // One glyph size gives the column one text edge: the Overview, the pages under it and every Machine.
    const { Icon } = await import('@/components/ui/icons/Icon');
    const { HAPPIER_COLLECTION_LIST_METRICS } = await import('@happier-dev/plugin-ui/presentation');
    const glyphSizes = Object.fromEntries(['settings.machines.rail.all', 'settings.machines.defaults', 'settings.machines.updates',
        'settings.machines.activity', 'settings.machines.presets', `settings.machines.row.${profileId}.silent-machine`]
        .map(testID => [testID, screen.tree.findAll(node => node.props.testID === testID)[0]
            ?.findAll(node => node.type === Icon)[0]?.props.size]));
    expect(new Set(Object.values(glyphSizes)), JSON.stringify(glyphSizes)).toEqual(new Set([HAPPIER_COLLECTION_LIST_METRICS.rowGlyph]));
    // The full rail owns section presence, fleet attention, Pool lifecycle and the Updates badge.
    // A row must add no singleton presence reader; released setup attachments do not count as live work.
    expect(liveSubscriptions.size).toBe(4);
    commits.mockClear();
    const { act } = await import('react-test-renderer');
    const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
    await act(async () => publishMachineActivityForTest([liveSilent], { active: true, activeAt: Date.now() + 1 }));
    expect(commits).not.toHaveBeenCalled();
    // A real presence transition must still arrive through the section's producer.
    await act(async () => publishMachineActivityForTest([liveSilent], { active: false, activeAt: 1 }));
    expect(screen.tree.findAll(node => node.props.testID === `settings.machines.row.${profileId}.silent-machine`
        && node.props.detail === 'machineDetailPage.offline').length).toBeGreaterThan(0);
    subscribe.mockRestore();
});

it('shows the same labelled readings and memory pressure in both Machines columns', async () => {
    await home.reset();
    const serverIdentityId = 'srv_measured';
    const profileId = await home.addHome({ name: 'Measured Home', serverUrl: 'https://measured.example',
        serverIdentityId, accountId: 'account-a', active: true, currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    home.answer(profileId, '/v1/features', { body: features });
    home.answer(profileId, '/v1/features/authenticated', { body: features });
    home.answer(profileId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
    primeServerFeaturesSnapshot({ serverId: profileId, snapshot: { status: 'ready', features } });
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { MachineVitalsSnapshotV1Schema } = await import('@happier-dev/protocol/machines/vitals/machineVitalsRpcV1');
    const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { act } = await import('react-test-renderer');
    const originalMetrics = storage.getState().localSettings.uiMachineSummaryMetrics;
    await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu'] }));
    const published = { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
        attention: { level: 'needs_you', reasons: [{
        key: 'memory', metric: 'memory', kind: 'memory_pressure', level: 'needs_you',
        since: 1, pressure: 'critical', swapping: true,
    }] } };
    const online = (id: string, daemonState: Record<string, unknown> | null) => createMachineFixture({
        id, active: true, activeAt: Date.now(), daemonState,
        metadata: { ...createMachineFixture().metadata!, displayName: id, host: `${id}.internal`, platform: 'linux' },
    });
    const reporting = online('reporting-machine', { resources: published });
    const second = online('second-machine', { resources: { ...published, attention: { level: 'calm', reasons: [] } } });
    // Still reporting while it stops: its word takes the row's end, never on top of the readings.
    const stopping = { ...online('stopping-machine', { resources: published }),
        managedInputRuntime: { nativeReady: false, wakeState: null, state: 'stopping' as const } };
    await publishMachineInventoryForTest({ serverId: profileId, accountId: 'account-a' }, [reporting, second, stopping]);
    vitalsRpc.mockImplementation(async ({ method, machineId, onDispatched, signal }) => {
        if (method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
            return { protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } };
        }
        if (method === RPC_METHODS.DAEMON_VITALS_WATCH) {
            if (!signal) throw new Error('Expected the mounted watch to own cancellation');
            onDispatched?.();
            // The daemon leaves an unchanged watch open. An immediate reply would continuously re-arm it.
            return await new Promise(resolve => {
                const complete = () => resolve({ changed: false });
                if (signal.aborted) complete();
                else signal.addEventListener('abort', complete, { once: true });
            });
        }
        if (method !== RPC_METHODS.MACHINES_VITALS_GET) throw new Error(`Unexpected daemon method ${method}`);
        return MachineVitalsSnapshotV1Schema.parse({
            state: 'reporting',
            sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000, cpu: { reported: true, busyPct: machineId === second.id ? 47 : 31 },
                memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
                network: { reported: false, reason: 'unavailable' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] },
        });
    });
    const demand = vi.spyOn(machineResourceStore, 'demand');
    const geometry = (top: number) => ({ getBoundingClientRect: () => ({ left: 0, top, width: 400, height: 24 }) });
    const inner = geometry(0);
    const options: Parameters<typeof renderScreen>[1] = {
        createNodeMock: element => {
            const id = String(element.props.testID);
            // The retained row shell and its meter mark share a position in the physical scroller.
            const secondRow = id.endsWith(`:${second.id}`) || id.endsWith(`.${second.id}.mark`);
            return { ...geometry(secondRow ? 180 : 20), getInnerViewNode: () => inner, getInnerViewRef: () => inner };
        },
    };
    const settings = await renderScreen(<MachineCollectionRail />, options);
    let settingsMounted = true;
    let sidebar: Awaited<ReturnType<typeof renderScreen>> | undefined;
    const readings = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => screen.findAll(node =>
        typeof node.props.testID === 'string' && node.props.testID.endsWith(`.${id}.summary`));
    const assertMachinesVisible = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
        expect(screen.getTextContent()).toContain(reporting.id);
        expect(screen.getTextContent()).toContain(second.id);
    };
    const assertVisibleReadings = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
        await waitForHomeGovernance(() => assertMachinesVisible(screen));
        expect(demand).not.toHaveBeenCalled();
        const scroll = screen.findAll(node => typeof node.type === 'string'
            && typeof node.props.onScroll === 'function' && typeof node.props.onLayout === 'function'
            && node.findAll(child => typeof child.props.testID === 'string' && child.props.testID.endsWith(`.${second.id}.mark`)).length > 0)[0]!;
        const marks = scroll.findAll(node => typeof node.type === 'string'
            && typeof node.props.testID === 'string' && node.props.testID.endsWith('.mark'));
        await act(async () => {
            scroll.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 100 } } });
            marks.forEach(mark => mark.props.onLayout());
        });
        const ids = () => [...new Set(demand.mock.calls.map(([input]) => input.machineId))];
        await waitForHomeGovernance(() => expect(ids()).toEqual([reporting.id]));
        await waitForHomeGovernance(() => {
            expect(readings(screen, reporting.id).length).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('machineSummary.metrics.cpu');
            expect(screen.getTextContent()).toContain('31%');
        });
        expect(screen.getTextContent()).toContain('machineAttention.words.memoryCritical');
        expect(readings(screen, second.id)).toHaveLength(0);
        expect(screen.getTextContent()).toContain('managedPower.stopPending');
        expect(readings(screen, stopping.id)).toHaveLength(0);
        await act(async () => scroll.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 160 },
            layoutMeasurement: { width: 400, height: 100 }, contentSize: { width: 400, height: 350 } } }));
        await waitForHomeGovernance(() => {
            expect(ids()).toEqual([reporting.id, second.id]);
            expect(machineResourceStore.hasLiveDemand(demand.mock.calls[0]![0])).toBe(false);
            expect(screen.getTextContent()).toContain('47%');
        });
    };
    try {
        await assertVisibleReadings(settings);
        await settings.unmount();
        settingsMounted = false;
        machineResourceStore.reset();
        demand.mockClear();
        const sidebarScreen = await renderScreen(<MachinesColumn />, options);
        sidebar = sidebarScreen;
        await assertVisibleReadings(sidebarScreen);
    } finally {
        await sidebar?.unmount();
        if (settingsMounted) await settings.unmount();
        vitalsRpc.mockReset();
        machineResourceStore.reset();
        await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: originalMetrics }));
    }
});

it('counts attention on another visible Home in the closed badge and the All machines row', async () => {
    await home.reset();
    const homes = [{ id: 'visible-home', active: false }, { id: 'rail-home', active: true }];
    const profileIds: string[] = [];
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    for (const { id, active } of homes) {
        const profileId = await home.addHome({ name: id, serverUrl: `https://${id}.example`, serverIdentityId: id,
            accountId: 'account-a', active, currentAccount: true });
        profileIds.push(profileId);
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: id } } });
        home.answer(profileId, '/v1/features', { body: features });
        home.answer(profileId, '/v1/features/authenticated', { body: features });
        home.answer(profileId, '/v1/machines/managed/actions/list', { body: { machines: [] } });
        home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
        home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
        primeServerFeaturesSnapshot({ serverId: profileId, snapshot: { status: 'ready', features } });
        const machines = Array.from({ length: 10 }, (_, index) => createMachineFixture({
            id: `${id}-${index}`, active: true, activeAt: Date.now(), daemonState: active || index > 0 ? null : { resources: {
                v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
                attention: { level: 'needs_you', reasons: [{ key: 'memory',
                    metric: 'memory', kind: 'memory_pressure', level: 'needs_you', since: 1, pressure: 'critical', swapping: true }] },
            } },
        }));
        await publishMachineInventoryForTest({ serverId: profileId, accountId: 'account-a' }, machines);
        if (active) await setActiveServerId(profileId, { scope: 'tab' });
    }
    const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    await updateEffectiveHomeViewState(() => ({ version: 1, groups: [{ id: 'fleet', name: 'Fleet',
        serverIds: profileIds, presentation: 'grouped' }], activeTargetKind: 'group', activeTargetId: 'fleet' }), { scope: 'tab' });
    const { AppRailMachines } = await import('@/components/navigation/shell/appRail/AppRailMachines');
    const { AppRailBadge } = await import('@/components/navigation/shell/appRail/AppRailBadge');
    const { SidebarMachinesPopoverContent } = await import('@/components/navigation/shell/sidebarFooter/SidebarMachinesPopoverContent');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { act } = await import('react-test-renderer');
    const originalMetrics = storage.getState().localSettings.uiMachineSummaryMetrics;
    vitalsRpc.mockImplementation(async () => { throw new Error('unexpected per-Machine request'); });
    try {
        await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: [] }));
        expect(getActiveServerSnapshot().serverId).toBe(profileIds[1]);
        const screen = await renderScreen(<AppRailMachines destination={{ href: '/machines', onOpen: () => {} }} />);
        await waitForHomeGovernance(() => expect(screen.findAllByType(AppRailBadge)[0]?.props.signal).toMatchObject({ kind: 'count', value: 1 }));
        expect(vitalsRpc).not.toHaveBeenCalled();
        const column = await renderScreen(<MachinesColumn />);
        await waitForHomeGovernance(() => expect(column.getTextContent()).toContain('machineAttention.listNeedLook:1'));
        const popover = await renderScreen(<InjectedAuthProvider credentials={null}>
            <SidebarMachinesPopoverContent close={() => {}} guardSeenAt={0} maxHeight={480} />
        </InjectedAuthProvider>);
        await waitForHomeGovernance(() => expect(popover.findByTestId(`sidebar-machines-needs-you.${profileIds[0]}.visible-home-0`)).not.toBeNull());
        expect(vitalsRpc).not.toHaveBeenCalled();
        await popover.unmount();
        await column.unmount();
        await screen.unmount();
    } finally {
        vitalsRpc.mockReset();
        await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: originalMetrics }));
    }
});
