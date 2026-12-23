import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { invokeTestInstanceHandler, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';

vi.mock('react-native', async () => {
    const { createReactNativeAppStateEmitter, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ AppState: createReactNativeAppStateEmitter('active').appState });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const { getPreferredLanguage } = await import('@/text/preferredLanguage');
    return (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
        translate: (key, params) => {
            if (key === 'allMachines.offlineHidden') return `${getPreferredLanguage()}:${key}(${params?.count})`;
            if (key === 'machineAttention.words.diskFull') return `${key}(${params?.volume})`;
            return key;
        },
    });
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { OverviewMachinesSection } = await import('./OverviewMachinesSection');
const { useMachineFleetModel, MachineFleetWidget } = await import('@/components/machines/widgets/MachineFleetWidget');
const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
const { recordMachineRequestFailed, clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { SettingsPageSearchProvider } = await import('@/components/settings/shell/SettingsPageSearchContext');
const { SettingsPageSearch } = await import('@/components/settings/shell/SettingsPageSearch');
const { resolvePageRowMetrics } = await import('@/components/ui/lists/pageRowMetrics');
const rowHeight = resolvePageRowMetrics({ density: 'cozy', shape: 'standard' }).minHeightPx;
let releaseInventoryRead: (() => void) | null = null;

describe('Settings › Overview Machines', () => {
    it('leaves an ended creation out of the desktop Overview offline count', async () => {
        const homeId = 'srv_overview_machines_home';
        const archived: ManagedMachineV1 = {
            id: 'archived-creation', homeId, custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Old build box', choices: {} },
            controller: { machineId: 'controller', installationId: 'installation' },
            allocation: 'confirmed-absent', creationState: 'active', desired: 'delete', desiredWhen: 'now',
            intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            enrolledMachineId: 'retained-enrollment', archivedAt: 1,
        };
        const homes = await serveAccountHomes({
            homes: [{ key: 'a', serverUrl: 'https://overview-machines.test', serverIdentityId: homeId, accountId: 'account-a' }],
            route: request => request.path === '/v1/machines/managed/actions/list'
                ? Response.json({ machines: request.body && typeof request.body === 'object' && 'archived' in request.body ? [archived] : [] }) : undefined,
        });
        try {
            await publishMachineInventoryForTest({ serverId: homes.homes.a!.id, accountId: 'account-a' },
                ['current', 'retained-enrollment'].map(id => createMachineFixture({ id, active: false, activeAt: 1 })));
            const screen = await renderScreen(<OverviewMachinesSection testID="overview" />);
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('machines.widgets.body.fleet.oneOffline'));
            } finally {
                await screen.unmount();
            }
        } finally {
            await homes.dispose();
        }
    });
});

describe('Machine fleet without managed inventory', () => {
    beforeEach(async () => {
        const { serverId } = await account.restore();
        await account.publishMachines(serverId, []);
        const pending = createDeferred<void>();
        releaseInventoryRead = pending.resolve;
        // Hold unsolicited Sync census reads; the cases below exercise real store transitions.
        account.home.answer(serverId, '/v1/machines', { respondAfter: pending.promise, body: [] });
    });
    afterEach(async () => {
        releaseInventoryRead?.();
        releaseInventoryRead = null;
        standardCleanup();
        clearMachineRequestReachabilityForTest();
        await account.reset();
    });
    it('keeps a Home-A fleet widget and its demand on A while Home B is focused', async () => {
        const homeA = getActiveServerSnapshot().serverId;
        const machines = (prefix: string) => ['one', 'two'].map(name => createMachineFixture({
            id: `${prefix}-${name}`, active: true, activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, host: `${prefix}-${name}` },
        }));
        await account.publishMachines(homeA, machines('a'));
        const homeB = await account.addHome({ name: 'Fleet B', serverUrl: 'https://fleet-b.test', accountId: 'account-b', active: true });
        await account.publishMachines(homeB, machines('b'));
        expect(getActiveServerSnapshot().serverId).toBe(homeB);
        // The old hook accepts no arguments and ignores this owning Home at runtime; the RED stays type-safe.
        const scopedFleet: (serverId?: string) => ReturnType<typeof useMachineFleetModel> = useMachineFleetModel;
        const model = await renderHook(() => scopedFleet(homeA));
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        machineResourceStore.reset();
        try {
            await vi.waitFor(() => expect(model.getCurrent().fleet.map(entry => [entry.serverId, entry.machine.id]))
                .toEqual([[homeA, 'a-one'], [homeA, 'a-two']]));
            const censusRequests = () => account.home.requests.filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/machines');
            const beforeRefresh = censusRequests().length;
            await act(async () => { model.getCurrent().refresh(); });
            await vi.waitFor(() => expect(censusRequests().slice(beforeRefresh)
                .map(request => request.serverId)).toEqual([homeA]));
            // A Small widget names its machines in one strip and reads no vitals; Medium draws their meters.
            screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
                <MachineFleetWidget serverId={homeA} input={{ metrics: ['cpu'] }} testID="fleet-a" />
            </WidgetPresentationProvider>);
            const readA = { serverId: homeA, expectedAccountId: 'account-a', machineId: 'a-one', view: 'summary' as const };
            const readB = { serverId: homeB, expectedAccountId: 'account-b', machineId: 'b-one', view: 'summary' as const };
            await vi.waitFor(() => expect(machineResourceStore.isRefreshing(readA)
                || machineResourceStore.getState(readA).status !== 'loading').toBe(true));
            expect(machineResourceStore.isRefreshing(readB)).toBe(false);
            expect(machineResourceStore.getState(readB).status).toBe('loading');
            expect(screen.findByTestId('fleet-a.machine.b-one')).toBeNull();
            expect(getActiveServerSnapshot().serverId).toBe(homeB);
        } finally {
            await screen?.unmount();
            await model.unmount();
            machineResourceStore.reset();
        }
    });
    it('lists only the machines that need the person as rows, and counts the rest on the All machines row', async () => {
        const home = getActiveServerSnapshot().serverId;
        const memory = { key: 'memory', level: 'needs_you', since: Date.now() - 60_000, metric: 'memory',
            kind: 'memory_pressure', pressure: 'critical', swapping: true };
        const resources = (needsYou: boolean) => ({ v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 8, memoryTotalBytes: 32e9, bootedAt: 1 },
            attention: needsYou ? { level: 'needs_you', reasons: [memory] } : { level: 'calm', reasons: [] } });
        const fleet = [
            createMachineFixture({ id: 'edge', active: true, activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!, host: 'edge' }, daemonState: { status: 'running', resources: resources(true) } }),
            createMachineFixture({ id: 'nl2', active: true, activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!, host: 'nl2' }, daemonState: { status: 'running', resources: resources(false) } }),
            createMachineFixture({ id: 'studio', active: false, activeAt: Date.now() - 86_400_000 * 3, metadata: { ...createMachineFixture().metadata!, host: 'studio' } }),
        ];
        storage.getState().applyMachines(fleet, true, { sourceServerId: home });
        const screen = await renderScreen(<OverviewMachinesSection testID="overview" />);
        expect(screen.findByTestId('overview.machine.edge')).toBeTruthy();
        expect(screen.findByTestId('overview.machine.nl2')).toBeNull();
        expect(screen.findByTestId('overview.machine.studio')).toBeNull();
        expect(screen.findByTestId('overview.all')).toBeTruthy();
        // The Overview summary owner's own sentence, never "N machines are calm".
        expect(screen.getTextContent()).toContain('machineAttention.fleet.otherOnlineCalm');
        expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.othersCalm');
    });

    it.each(['rail', 'phone'] as const)('windows the %s attention sheet and reveals current links and headlines', async layout => {
        const serverId = getActiveServerSnapshot().serverId;
        const at = Date.now();
        const attention = (since: number, volumeLabel: string) => ({
            level: 'needs_you',
            reasons: [{ key: 'disk', level: 'needs_you', since, metric: 'disk', kind: 'disk_full',
                volumeId: 'data', volumeLabel }],
        });
        const resources = { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 8, memoryTotalBytes: 32e9, bootedAt: 1 } };
        const ids = Array.from({ length: 400 }, (_, index) => `overview-${String(index).padStart(3, '0')}`);
        const machine = (id: string, index: number) => createMachineFixture({
            id, active: index < 40, activeAt: at, presenceProtocolVersion: 1, daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: id, host: id },
            daemonState: { status: 'running', resources: { ...resources, attention: index < 40
                ? attention(at - 60_000 + index, 'Old disk') : { level: 'calm', reasons: [] } } },
        });
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, ids.map(machine));
        const farId = ids[38]!;
        const rowId = `overview.machine.${farId}`;
        const { commitPreferredLanguage, getPreferredLanguage } = await import('@/text/preferredLanguage');
        const initialLanguage = getPreferredLanguage();
        const width = layout === 'rail' ? 860 : 390;
        const listTop = 0;
        const viewportHeight = 180;
        let offset = 0;
        const rect = (top: number, height: number) => ({ getBoundingClientRect: () =>
            ({ left: 0, top: top - offset, width, height }) });
        const section = <OverviewMachinesSection testID="overview" />;
        const scrollerId = layout === 'rail' ? 'rail-settings-body' : 'settings-page-body';
        const screen = await renderScreen(layout === 'rail'
            ? <ItemList testID={scrollerId}>{section}</ItemList>
            : <SettingsPageSearchProvider><SettingsPageSearch>{section}</SettingsPageSearch></SettingsPageSearchProvider>, {
            createNodeMock: element => {
                if (element.props.testID === scrollerId) return { getInnerViewNode: () => rect(0, 4000) };
                if (element.props.testID === 'overview.attention') return rect(listTop, 40 * rowHeight);
                return null;
            },
        });
        const sentences = await import('@/components/machines/summary/machineResourceSentences');
        const readSummary = vi.spyOn(sentences, 'describeFleetDescription');
        const visitsOffline = vi.spyOn(await import('@/components/machines/widgets/MachineFleetWidget'), 'describeRest');
        const prepareRow = vi.spyOn(sentences, 'describeMachineAttentionWord');
        const scroll = async (y: number) => act(async () => {
            offset = y;
            invokeTestInstanceHandler(screen.findHostByTestId(scrollerId), 'onScroll', { nativeEvent: { contentOffset: { x: 0, y } } });
        });
        const replace = (since: number, label: string) => act(async () => {
            const row = storage.getState().machineRecordsByServerId[serverId]![farId]!;
            storage.getState().applyMachines([{ ...row, daemonStateVersion: row.daemonStateVersion + 1,
                daemonState: { resources: { ...resources, attention: attention(since, label) } } }], false,
                { sourceServerId: serverId, sourceAccountId: 'account-a' });
        });
        try {
            await act(async () => invokeTestInstanceHandler(screen.findHostByTestId(scrollerId), 'onLayout', {
                nativeEvent: { layout: { width, height: viewportHeight, x: 0, y: 0 } },
            }));
            await scroll(listTop);
            expect(screen.findByTestId(`overview.machine.${ids[0]}`), screen.getTextContent()).not.toBeNull();
            expect.soft(screen.findByTestId(rowId) !== null, 'far attention row mounted').toBe(false);
            expect(screen.getTextContent()).toContain(`${initialLanguage}:allMachines.offlineHidden(360)`);
            readSummary.mockClear();
            prepareRow.mockClear();
            visitsOffline.mockClear();
            await replace(at - 60_000 + 38, 'Current disk');
            const orderedDetails = readSummary.mock.calls.reduce((count, [input]) => count
                + ('lookSubjects' in input ? input.lookSubjects.length : 0), 0);
            expect.soft(orderedDetails, 'ordered details materialized for the summary').toBe(0);
            expect.soft(visitsOffline, 'offline sentence preparations on a detail receipt').not.toHaveBeenCalled();
            const reclassified = readSummary.mock.calls.reduce((count, [input]) => count + ('subjects' in input ? input.subjects.length : 0), 0);
            expect.soft(reclassified, 'summary subjects handed to the ranker').toBe(0);
            expect.soft(prepareRow.mock.calls.length, 'row descriptions prepared for an offscreen receipt').toBe(0);
            await scroll(listTop + 38 * rowHeight);
            expect(screen.findHostByTestId(rowId)).not.toBeNull();
            expect(screen.getTextContent()).toContain('machineAttention.words.diskFull(Current disk)');
            await screen.pressByTestIdAsync(rowId);
            const { router } = await import('expo-router');
            expect(router.push).toHaveBeenLastCalledWith(`/settings/machines/${farId}?serverId=${encodeURIComponent(serverId)}`);
            expect(screen.findHostByTestId('overview.all')).not.toBeNull();
            await act(async () => storage.getState().applyMachineActivityUpdates([
                { id: ids[40]!, active: true, activeAt: at + 1 },
            ], { sourceServerId: serverId }));
            expect(screen.getTextContent()).toContain(`${initialLanguage}:allMachines.offlineHidden(359)`);
            const nextLanguage = initialLanguage === 'fr' ? 'en' : 'fr';
            await act(async () => commitPreferredLanguage(nextLanguage));
            expect(screen.getTextContent()).toContain(`${nextLanguage}:allMachines.offlineHidden(359)`);
            await scroll(listTop);
            await replace(at - 90_000, 'Current disk');
            const rows = screen.findAll(node => typeof node.type === 'string' && /^overview\.machine\./.test(String(node.props.testID)));
            expect(rows[0]?.props.testID).toBe(rowId);
        } finally {
            readSummary.mockRestore();
            prepareRow.mockRestore();
            visitsOffline.mockRestore();
            await screen.unmount();
            commitPreferredLanguage(initialLanguage);
        }
    });

    it('shows that it is reading, never "no machines", until the list has arrived', async () => {
        const home = getActiveServerSnapshot().serverId;
        const screen = await renderScreen(<OverviewMachinesSection testID="overview" />);
        // Mounting admits the Account's boot census, which was asked before this list was cleared.
        await act(async () => {
            storage.setState({ machines: {}, machineListByServerId: {}, machineListStatusByServerId: { [home]: 'loading' } });
        });
        expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.noMachines');
        expect(screen.findByTestId('overview.loading')).not.toBeNull();
        await act(async () => {
            storage.getState().applyMachines([], true, { sourceServerId: home });
            storage.getState().markMachineListSettled(home);
        });
        expect(screen.findByTestId('overview.loading')).toBeNull();
        expect(screen.getTextContent()).toContain('machines.widgets.body.fleet.noMachines');
    });

    it('keeps reachability and attention on the active Account across request failure and Account switching', async () => {
        const home = getActiveServerSnapshot().serverId;
        const machine = createMachineFixture({ id: 'edge', active: true, activeAt: Date.now(), daemonState: { status: 'running', resources: {
            v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 8, memoryTotalBytes: 32e9, bootedAt: 1 },
            attention: { level: 'needs_you', reasons: [{ key: 'memory', level: 'needs_you', since: 1, metric: 'memory',
                kind: 'memory_pressure', pressure: 'critical', swapping: true }] },
        } } });
        const seed = () => storage.getState().applyMachines([machine], true, { sourceServerId: home });
        seed();
        const model = await renderHook(() => useMachineFleetModel());
        const screen = await renderScreen(<OverviewMachinesSection testID="overview" />);
        expect(model.getCurrent().fleet[0]?.online).toBe(true);
        expect(screen.findByTestId('overview.machine.edge')).not.toBeNull();
        await act(async () => { recordMachineRequestFailed({ serverId: home, accountId: 'account-a', machineId: 'edge' }); });
        expect(model.getCurrent().fleet[0]?.online).toBe(false);
        expect(screen.findByTestId('overview.machine.edge')).toBeNull();
        await act(async () => {
            await account.restore({ accountId: 'account-b' });
            seed();
        });
        expect(model.getCurrent().fleet[0]?.online).toBe(true);
        expect(screen.findByTestId('overview.machine.edge')).not.toBeNull();
    });

    it('projects loading, cold failure, settled empty and retained-data failure from the inventory owner', async () => {
        const home = getActiveServerSnapshot().serverId;
        storage.setState({ machines: {}, machineListByServerId: {}, machineListStatusByServerId: { [home]: 'loading' } });
        const model = await renderHook(() => useMachineFleetModel());
        const screen = await renderScreen(<OverviewMachinesSection testID="overview" />);
        await act(async () => {
            storage.setState({ machines: {}, machineListByServerId: {}, machineListStatusByServerId: { [home]: 'loading' } });
        });
        expect(model.getCurrent()).toMatchObject({ status: 'loading', settled: false, fleet: [] });
        await act(async () => { storage.getState().markMachineListUnavailable(home); });
        expect(model.getCurrent()).toMatchObject({ status: 'error', settled: false, fleet: [] });
        expect(screen.findByTestId('overview.error')).not.toBeNull();
        expect(screen.findByTestId('overview.loading')).toBeNull();
        expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.noMachines');
        await act(async () => {
            storage.getState().applyMachines([], true, { sourceServerId: home });
            storage.getState().markMachineListSettled(home);
        });
        expect(model.getCurrent()).toMatchObject({ status: 'idle', settled: true, fleet: [] });
        expect(screen.findByTestId('overview.error')).toBeNull();
        expect(screen.getTextContent()).toContain('machines.widgets.body.fleet.noMachines');
        const machine = createMachineFixture({ id: 'retained', active: true, activeAt: Date.now() });
        await act(async () => {
            storage.getState().applyMachines([machine], true, { sourceServerId: home });
            storage.getState().markMachineListUnavailable(home);
        });
        expect(model.getCurrent()).toMatchObject({ status: 'error', settled: false, fleet: [{ machine: { id: 'retained' } }] });
        expect(screen.findByTestId('overview.freshness')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.allCalm');
        releaseInventoryRead?.();
        await screen.pressByTestIdAsync('overview.retry');
        await vi.waitFor(() => expect(model.getCurrent()).toMatchObject({ status: 'idle', settled: true, fleet: [] }));
        expect(screen.findByTestId('overview.freshness')).toBeNull();
    });
});
