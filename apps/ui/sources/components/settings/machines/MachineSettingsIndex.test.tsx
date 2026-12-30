import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, findAllHostTestInstances, flushHookEffects, pressTestInstanceAsync, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture, seedMachinePresetProvisionerFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { installMachinesSettingsCommonModuleMocks } from './machinesSettingsTestHelpers';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { machineIsolationMetadataFieldV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import { MachinePublishedResourceSummaryV1Schema } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import type { WidgetAreaPresetV1 } from '@happier-dev/protocol/widgets';
import { recordMachineCollectionVisit } from './collection/machineCollectionVisit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  clearMachineRequestReachabilityForTest,
  recordMachineRequestFailed,
  recordMachineRequestSucceeded,
  resolveMachineReachability,
} from '@/sync/domains/machines/reachability/machineReachability';

(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  }
).IS_REACT_ACT_ENVIRONMENT = true;

type Group = {
  serverId: string;
  serverName: string;
  status: 'idle' | 'loading' | 'signedOut' | 'error';
  machines: Array<ReturnType<typeof createMachineFixture>>;
};

const routerPushSpy = vi.fn();
const routerNavigateSpy = vi.fn();
const routerReplaceSpy = vi.fn();
const vitalsRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>();
  return { ...original, machineRpcWithServerScope: (...args: Parameters<typeof original.machineRpcWithServerScope>) =>
    vitalsRpc.getMockImplementation() ? vitalsRpc(...args) : original.machineRpcWithServerScope(...args) };
});
const desktopState = vi.hoisted(() => ({ value: false }));
const routeState = vi.hoisted(() => ({ pathname: '/settings/machines' }));
type InventorySeed = {
    currentAccount?: boolean;
    managedByServerId?: Readonly<Record<string, readonly ManagedMachineV1[]>>;
    managedInventory?: {
      entries: Record<
        string,
        { status: 'error' | 'denied'; errorCode: string }
      >;
    };
};
const poolFeatureState = vi.hoisted(() => ({
  value: 'disabled' as 'disabled' | 'enabled',
}));
const relayDriftState = vi.hoisted(() => ({
  value: null as null | { title: string; description: string },
}));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);

installMachinesSettingsCommonModuleMocks({
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => {
      if (key === 'settingsOverview.asOf') return `${key} ${params?.time}`;
      if (key === 'allMachines.machinesCount') return `${params?.count} Machines`;
      return key === 'settingsOverview.machinesOnlineCount' || key === 'settingsOverview.machinesOfflineCount'
        ? `${key} ${params?.count}` : key;
    } });
  },
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      View: 'View',
      Pressable: 'Pressable',
      Platform: {
        OS: 'web',
        select: (options: Record<string, unknown>) =>
          options?.web ?? options?.default,
      },
    });
  },
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
      router: { push: routerPushSpy, navigate: routerNavigateSpy, replace: routerReplaceSpy },
      pathname: () => routeState.pathname,
      params: () => routeState.pathname.endsWith('/machine-a1') ? { serverId: 'srv_a' } : {},
    }).module;
  },
});

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/platform/desktopHost')>()),
  isDesktopHost: () => desktopState.value,
}));
vi.mock('@/components/ui/icons/Icon', () => ({
  Icon: 'Icon',
  ICON_SIZE: { xs: 12 },
}));
// The page's physical scroller is a boundary here. Like the real ItemList it supplies the page's scroll
// tracker; its viewport holds the whole page unless a test narrows it.
const pageViewport = vi.hoisted(() => ({
  current: { top: 0, bottom: 1_000_000 },
  useRealScroller: false,
  measure: (_node: unknown) => {},
}));
vi.mock('@/components/ui/lists/ItemList', async (importOriginal) => {
  const { ItemList: RealItemList } = await importOriginal<typeof import('@/components/ui/lists/ItemList')>();
  const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
  const tracker = {
    onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
    getLayoutRevision: () => 0, subscribe: () => () => {},
    getWindow: () => pageViewport.current,
    measureSpan: async (node: unknown) => { pageViewport.measure(node); return { top: 0 }; },
    scrollToOffset() {},
  };
  return {
    ItemList: (props: React.ComponentProps<typeof RealItemList>) => pageViewport.useRealScroller
      ? <RealItemList {...props} />
      : React.createElement(PluginUiScrollActivityProvider, { tracker }, React.createElement('ItemList', null, props.children)),
  };
});
vi.mock('@/components/ui/lists/ItemGroup', () => ({
  ItemGroup: ({
    children,
    title,
    description,
    action,
  }: {
    children?: React.ReactNode;
    title?: React.ReactNode;
    description?: React.ReactNode;
    action?: React.ReactNode;
  }) => React.createElement('Group', { title, description }, action, children),
}));
vi.mock('@/components/ui/lists/Item', () => ({
  // The native row's subtitle contains the real summary reader and live demand.
  Item: (props: Record<string, unknown> & { subtitle?: React.ReactNode; pressableRef?: React.Ref<unknown> }) =>
    React.createElement('Item', { ...props, ref: props.pressableRef }, props.subtitle),
}));
vi.mock('@/components/ui/forms/SelectionTiles', () => ({
  SelectionTiles: (props: Record<string, unknown>) =>
    React.createElement('SelectionTiles', props),
}));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
  DropdownMenu: (props: Record<string, unknown>) =>
    React.createElement('DropdownMenu', props),
}));
vi.mock('@/components/settings/shell/SettingsPageHeader', () => ({
  SettingsPageHeader: (props: { actions?: React.ReactNode }) =>
    React.createElement('SettingsPageHeader', props, props.actions),
}));
// Detected-CLI glyphs read the machine's capabilities over RPC; this screen only places them.
vi.mock('@/components/sessions/new/components/MachineCliGlyphs', () => ({
  MachineCliGlyphs: () => null,
}));
// Metro's lazy module loader is the boundary; the real Action executor runs beneath it.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
vi.mock('@/components/settings/server/useRelayDriftBanner', () => ({
  useRelayDriftBanner: () => relayDriftState.value,
}));
vi.mock('@/components/settings/server/RelayDriftActionCard', () => ({
  RelayDriftActionCard: (props: Record<string, unknown>) =>
    React.createElement('RelayDriftActionCard', props),
}));
vi.mock('@/components/ui/lists/AttentionBanner', () => ({
  AttentionBanner: (props: Record<string, unknown>) =>
    React.createElement('AttentionBanner', props),
}));

// Keep cold module collection outside an individual behavior test's runtime budget.
// Match the app entry: publish the real Sync engine before mounting any reader.
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { AllMachinesIndex: MachinesSettingsView } =
  await import('@/components/machines/index/AllMachinesIndex');
const { MachinesRelayDriftBanner } = await import('./MachinesRelayDriftBanner');
const { storage } = await import('@/sync/domains/state/storage');
const { readMachineActivity } = await import('@/sync/domains/machines/machineActivity');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
  await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
const homeProfiles = new Map<string, string>();
let selectedGroups: Group[] = [];

function machine(id: string, displayName: string, host: string) {
  // `activeAt: 0` leaves presence to `active`, so a slow run cannot age the machine offline.
  return createMachineFixture({
    id,
    installationId: `${id}-installation`,
    active: true,
    activeAt: 0,
    metadata: { ...createMachineFixture().metadata!, displayName, host, platform: 'darwin' },
  });
}

async function setMachines(
  groups: Group[],
  overrides: InventorySeed = {},
) {
  await home.reset();
  resetScopedHomeActionExecutorsForTests();
  homeProfiles.clear();
  selectedGroups = groups;
  for (const [index, group] of groups.entries()) {
    const profileId = await home.addHome({ name: group.serverName, serverUrl: `https://${group.serverId}.example`,
      serverIdentityId: group.serverId, accountId: group.status === 'signedOut' ? null : 'account-a', active: index === 0,
      currentAccount: overrides.currentAccount });
    homeProfiles.set(group.serverId, profileId);
    const error = overrides.managedInventory?.entries[group.serverId];
    home.answer(profileId, 'POST /v1/machines/managed/actions/list', error
      ? { status: 500, body: { code: error.errorCode } }
      : { body: { machines: (overrides.managedByServerId?.[group.serverId] ?? []).map(row => ({ ...row, homeId: group.serverId })) } });
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [] } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [] } });
  }
  storage.setState({ machines: {}, machineDisplayById: {}, machinePresenceById: {}, machinePresenceByServerId: {},
    machineRecordsByServerId: {}, machineListByServerId: {}, machineListStatusByServerId: {} });
  // Real ingress publishes the same admitted Machine to active and Home-scoped
  // inventories, linking their live clock without mutating either content row.
  for (const group of groups) {
    storage.getState().applyMachines(group.machines.map(row => createMachineFixture(row)), true,
      { sourceServerId: group.serverId });
  }
  storage.setState({ machineListStatusByServerId: Object.fromEntries(groups.map(group => [group.serverId, group.status])) });
  await updateEffectiveHomeViewState(() => ({ version: 1,
    groups: [{ id: 'test-fleet', name: 'Fleet', serverIds: groups.map(group => group.serverId), presentation: 'grouped' }],
    activeTargetKind: 'group', activeTargetId: 'test-fleet' }), { scope: 'device' });
}

async function primeFeatures() {
  for (const [serverId, profileId] of homeProfiles) {
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: serverId } } });
    const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
    expect(tryWriteServerEnabledBitInPlace(features, 'machines.pools', poolFeatureState.value === 'enabled')).toBe(true);
    home.answer(profileId, '/v1/features', { body: features });
    home.answer(profileId, '/v1/features/authenticated', { body: features });
    // Prime through the existing feature owner, as addHome does when a Home is discovered.
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
  }
}

async function renderPage(options?: Parameters<typeof renderScreen>[1]) {
  await primeFeatures();
  const screen = await renderScreen(React.createElement(MachinesSettingsView), options);
  await waitForHomeGovernance(() => {
    for (const group of selectedGroups.filter(group => group.status !== 'signedOut')) {
      expect(home.requests.some(request => request.path === '/v1/machines/presets/list'
        && request.serverUrl === `https://${group.serverId}.example`)).toBe(true);
    }
  });
  await flushHookEffects();
  return screen.tree;
}

afterEach(async () => {
  standardCleanup();
  // Retire real Home/Account lifetimes before the global fixture erases storage.
  await home.reset();
  clearMachineRequestReachabilityForTest();
  routeState.pathname = '/settings/machines';
});

it.each(['index', 'rail'] as const)('holds the first managed answer, then keeps ready rows in a 185-Machine %s while another name is pending', async surface => {
  const fleet = Array.from({ length: 185 }, (_, index) => ({
    ...machine(`progressive-${index}`, `Studio ${index}`, `studio-${index}.local`), active: index % 2 === 0,
  }));
  fleet[184] = { ...fleet[184]!, active: false, metadata: null, availability: undefined };
  await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: fleet }]);
  await primeFeatures();
  const managed = createDeferred<void>();
  home.answer(homeProfiles.get('srv_a')!, 'POST /v1/machines/managed/actions/list', {
    body: { machines: [] }, respondAfter: managed.promise,
  });
  const { MachinesColumn } = await import('@/components/machines/collection/MachinesColumn');
  const screen = await renderScreen(surface === 'index' ? <MachinesSettingsView /> : <MachinesColumn />);
  try {
    await flushHookEffects();
    const rowId = surface === 'index' ? 'machines.index.row.machine:srv_a:progressive-0'
      : 'settings.machines.row.srv_a.progressive-0';
    const row = () => screen.tree.findAll(node => node.props.testID === rowId && typeof node.props.onPress === 'function')[0];
    // R8-4b: the initial enrolled roster cannot decide its ownership groups yet.
    expect(row()).toBeUndefined();
    await act(async () => managed.resolve());
    await waitForHomeGovernance(() => expect(row()).toBeDefined());
    // The index reads the online fleet's host facts in one batch. The rail's
    // calm rows show names without requesting live samples.
    const summaryReads = () => home.requests.filter(request => request.path === '/v1/machines/read-batch');
    if (surface === 'index') {
      await waitForHomeGovernance(() => expect(summaryReads()).toHaveLength(1));
      expect(MachineReadBatchRequestV1Schema.parse(summaryReads()[0]!.input).machineIds.sort())
        .toEqual(fleet.filter(machine => machine.active).map(machine => machine.id).sort());
    }
    await act(async () => storage.getState().applyMachines([{ ...fleet[0]!, metadataVersion: 2,
      metadata: { ...fleet[0]!.metadata!, displayName: 'Renamed studio' } }], false, { sourceServerId: 'srv_a' }));
    expect(row()?.props.accessibilityLabel).toContain('Renamed studio');
    expect(summaryReads()).toHaveLength(surface === 'index' ? 1 : 0);
  } finally {
    managed.resolve();
    await screen.unmount();
  }
});

it.each(['index', 'rail'] as const)('refreshes a retained offline %s roster row when a heartbeat restores canonical reachability', async (surface) => {
  const now = Date.now();
  const scope = { serverId: 'srv_a', accountId: 'account-a' };
  const retained = { ...machine('studio', 'Studio', 'studio.local'), activeAt: now - 80_000 };
  await setMachines([{ serverId: scope.serverId, serverName: 'Home A', status: 'idle', machines: [retained] }]);
  storage.getState().applyMachines([retained], false, { sourceServerId: scope.serverId });
  recordMachineRequestSucceeded({ ...scope, machineId: retained.id, observedAtMs: now - 2_101 });
  const { MachinesColumn } = await import('@/components/machines/collection/MachinesColumn');
  const tree = surface === 'index' ? await renderPage() : (await renderScreen(<MachinesColumn />)).tree;
  const testID = surface === 'index' ? 'machines.index.row.machine:srv_a:studio' : 'settings.machines.row.srv_a.studio';
  const row = () => tree.findAll(node => node.props.testID === testID
    && typeof node.props.onPress === 'function')[0]!;
  expect(row().props.accessibilityLabel).toContain('settingsOverview.machineOffline');
  const before = storage.getState().machineListByServerId[scope.serverId];

  await act(async () => {
    storage.getState().applyMachineActivityUpdates([{ id: retained.id, active: true, activeAt: now - 20_286 }], { sourceServerId: scope.serverId });
  });
  // Heartbeats advance the live activity owner, leaving its admitted inventory
  // content immutable. The mounted row consumes that clock in place.
  expect(before?.[0]?.activeAt).toBe(now - 80_000);
  expect(storage.getState().machineListByServerId[scope.serverId]).toBe(before);
  expect(readMachineActivity(storage.getState().machineListByServerId[scope.serverId]![0]!).activeAt).toBe(now - 20_286);
  expect(resolveMachineReachability(scope, storage.getState().machines.studio!)).toBe('reachable');
  expect(row().props.accessibilityLabel).toContain('settingsOverview.machineOnline');
  await act(async () => { recordMachineRequestFailed({ ...scope, machineId: retained.id }); });
  expect(row().props.accessibilityLabel).toContain('settingsOverview.machineUnreachableFromHome');
  await act(async () => { recordMachineRequestSucceeded({ ...scope, machineId: retained.id }); });
  expect(row().props.accessibilityLabel).toContain('settingsOverview.machineOnline');
  // Socket withdrawal supplies no new Machine fact; the last admitted answer remains.
  expect(row().props.accessibilityLabel).toContain('settingsOverview.machineOnline');
  expect(row().props.accessibilityLabel).toContain('settingsOverview.machineOnline');
});

it('announces that an offline Machine needs pairing again in the fleet row', async () => {
  const { t } = await import('@/text');
  const box = machine('studio', 'Studio', 'studio.local');
  await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle',
    machines: [{ ...box, active: false, pairingRequired: true }] }]);
  const tree = await renderPage();
  const row = () => tree.findAll(node => node.props.testID === 'machines.index.row.machine:srv_a:studio'
    && typeof node.props.onPress === 'function')[0]!;

  expect(row().props.accessibilityLabel).toContain(t('machineDetailPage.pairAgain.signedOut'));

  await act(async () => {
    storage.getState().applyMachines([{ ...box, active: false }], false, { sourceServerId: 'srv_a' });
  });
  expect(row().props.accessibilityLabel).toContain('settingsOverview.machineOffline');
  expect(row().props.accessibilityLabel).not.toContain(t('machineDetailPage.pairAgain.signedOut'));
});

it('gives a phone index row the popover\'s aligned CPU, Memory and Disk columns, named on the group heading; offline rows keep their status line alone (INVENTORY Q4)', async () => {
  const ReactNative = await import('react-native');
  const dimensions = vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  try {
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      machine('live', 'Live', 'live.local'),
      { ...machine('idle', 'Idle', 'idle.local'), active: false },
    ] }]);
    const tree = await renderPage();
    const layoutAt = async (width: number) => act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 844 } } });
    });
    await layoutAt(390);
    const row = (id: string) => tree.findAll(node => node.props?.testID === `machines.index.row.machine:srv_a:${id}`)[0];
    await waitForHomeGovernance(() => expect(row('idle')).toBeTruthy());
    const columns = (id: string) => row(id)!.findAll(node => node.props?.testID === `machines.index.columns.machine:srv_a:${id}`);
    const captions = () => tree.findAll(node => node.props?.testID === 'machines.summary.column-captions');
    expect(columns('live').length).toBeGreaterThan(0);
    expect(columns('idle')).toHaveLength(0);
    expect(captions().length).toBeGreaterThan(0);
    // Wide, the table's own metric columns say it: no row-end block and no heading captions.
    await layoutAt(1440);
    expect(columns('live')).toHaveLength(0);
    expect(captions()).toHaveLength(0);
  } finally {
    dimensions.mockRestore();
  }
});

it.each([
  { layout: 'unfocused split pane', width: 720, phone: false },
  { layout: 'phone stack', width: 390, phone: true },
])('reads all visible CPU figures in a $layout only while the page is shown', async ({ width, phone }) => {
  const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
  const { RouteModalPortalScope } = await import('@/components/navigation/RouteModalPortalScope');
  const { MachineSummaryStrip } = await import('@/components/machines/summary/MachineSummaryStrip');
  const { Dimensions } = await import('react-native');
  const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, fontScale: 1, scale: 1 });
  const { uiMachineSummaryMetrics, machinesIndexViewV1 } = storage.getState().localSettings;
  const fleet = [
    { serverId: 'srv_a', id: 'CPU-A', busyPct: 12 },
    { serverId: 'srv_a', id: 'CPU-B', busyPct: 92 },
    { serverId: 'srv_b', id: 'CPU-Birch', busyPct: 41 },
  ];
  const inventory = (serverId: string) => fleet.filter(entry => entry.serverId === serverId)
    .map(entry => machine(entry.id, entry.id, `${entry.id}.local`));
  vitalsRpc.mockImplementation(async ({ machineId, method, signal }) => {
    if (method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
      return { protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } };
    }
    if (method === RPC_METHODS.DAEMON_VITALS_WATCH) {
      const answer = createDeferred<unknown>();
      signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
      return answer.promise;
    }
    return { state: 'reporting', sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000,
      cpu: { reported: true, busyPct: fleet.find(entry => entry.id === machineId)?.busyPct ?? 0 },
      memory: { reported: false, reason: 'unavailable' }, disk: { reported: false, reason: 'unavailable' },
      network: { reported: false, reason: 'unavailable' } },
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
  });
  pageViewport.useRealScroller = true;
  onTestFinished(async () => {
    pageViewport.useRealScroller = false;
    dimensions.mockRestore();
    vitalsRpc.mockReset();
    await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics, machinesIndexViewV1 }));
  });
  await setMachines([
    { serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: inventory('srv_a') },
    { serverId: 'srv_b', serverName: 'Home B', status: 'idle', machines: inventory('srv_b') },
  ], { currentAccount: true });
  await primeFeatures();
  await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu'], machinesIndexViewV1: 'list' }));

  const destination = { kind: 'settings', params: { pageId: 'machines' } } as const;
  const navigation = { push: routerPushSpy, replace: routerReplaceSpy, back: () => {} };
  const page = (visible: boolean) => <DestinationInstanceHost tabId="machines" pathname="/settings/machines" ref={destination}
    navigation={navigation} phone={phone} stackOwned={phone} focused={phone && visible} visible={visible}>
    <RouteModalPortalScope><MachinesSettingsView /></RouteModalPortalScope>
  </DestinationInstanceHost>;
  const content = { getBoundingClientRect: () => ({ top: 0, left: 0, width, height: 900 }) };
  const screen = await renderScreen(page(false), {
    createNodeMock: element => {
      if (String(element.type) === 'ScrollView') return { getInnerViewRef: () => content };
      const child: unknown = element.props.children;
      // The DOM boundary reports an empty, shrink-to-content metric cell at zero width before its first sample.
      const emptyCell = React.isValidElement<{ layout?: string; availability?: unknown }>(child)
        && child.type === MachineSummaryStrip && child.props.layout === 'cells' && !child.props.availability;
      return { getBoundingClientRect: () => ({ top: 100, left: 0, width: emptyCell ? 0 : width, height: 32 }) };
    },
  });
  const metric = ({ serverId, id }: typeof fleet[number]) => screen.tree.findHostByTestId(phone
    ? `machines.index.columns.machine:${serverId}:${id}` : `machines.index.metric.machine:${serverId}:${id}.cpu`);
  const reads = () => vitalsRpc.mock.calls.map(([call]) => call).filter(call =>
    call.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT || call.method === RPC_METHODS.MACHINES_VITALS_GET
    || call.method === RPC_METHODS.DAEMON_VITALS_WATCH);
  await act(async () => {
    const stage = screen.tree.findAll(node => node.props?.testID === 'machines.index.collection:stage'
      && typeof node.props.onLayout === 'function')[0]!;
    const scroller = screen.tree.findAllByType('ScrollView').find(node => typeof node.props.onLayout === 'function')!;
    const layout = { nativeEvent: { layout: { x: 0, y: 0, width, height: 900 } } };
    scroller.props.onLayout(layout);
    stage.props.onLayout(layout);
  });
  await flushHookEffects();
  expect(reads(), phone ? 'covered phone page' : 'hidden workspace tab').toEqual([]);

  await screen.update(page(true));
  await waitForHomeGovernance(() => {
    for (const entry of fleet) expect(metric(entry), `CPU shown for ${entry.id}`).toBeTruthy();
  });
  await waitForHomeGovernance(() => {
    const admissions = reads().filter(call => call.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT)
      .map(call => `${call.serverId}:${call.machineId}`);
    expect(admissions.sort(), 'one source admission for each shown Machine').toEqual(fleet.map(({ serverId, id }) => `${serverId}:${id}`));
    for (const entry of fleet) {
      const value = metric(entry)?.findAll(node => typeof node.type === 'string' && node.props.children === `${entry.busyPct}%`);
      expect(value?.length, `CPU figure for ${entry.id}`).toBeGreaterThan(0);
    }
  });
  await screen.unmount();
});

it('shows a first reading failure once in the Machines column and each index layout until Retry succeeds', async () => {
  const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
  const { resolveMachineResourceKey } = await import('@/sync/domains/machines/resources/machineRpc');
  const { MachineIndexResourceSummaryProvider, useSharedMachineResourceSummary } = await import('@/components/machines/index/AllMachinesIndex');
  const { formatAppDataBytes } = await import('@/utils/datetime/formatAppDataBytes');
  const ReactNative = await import('react-native');
  const dimensions = vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  const { uiMachineSummaryMetrics, machinesIndexViewV1 } = storage.getState().localSettings;
  const sampledAt = Date.now();
  let fails = true;
  vitalsRpc.mockImplementation(async ({ machineId, method, signal }: { machineId: string; method: string; signal?: AbortSignal }) => {
    if (method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
      return { protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } };
    }
    if (method === RPC_METHODS.DAEMON_VITALS_WATCH) {
      const answer = createDeferred<unknown>();
      signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
      return answer.promise;
    }
    if (machineId === 'no-reading' && fails) throw new Error('transport unavailable');
    return { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
      cpu: { reported: true, busyPct: 20 }, memory: { reported: false, reason: 'unavailable' },
      disk: { reported: true, homeVolumeId: 'data', volumes: [
        { id: 'data', label: 'Data', mount: '/data', totalBytes: 1000, availableBytes: 400 },
      ] }, network: { reported: false, reason: 'unavailable' } },
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
  });
  try {
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      machine('no-reading', 'Cannot read', 'failed.local'), machine('reading-ok', 'Reads', 'ok.local'),
    ] }], { currentAccount: true });
    await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu'], machinesIndexViewV1: 'list' }));
    const tree = await renderPage();
    const { MachinesColumn } = await import('@/components/machines/collection/MachinesColumn');
    const column = await renderScreen(<MachinesColumn />);
    const columnRow = () => column.tree.findAll(node => node.props.testID === 'settings.machines.row.srv_a.no-reading'
      && typeof node.type === 'string')[0];
    const columnUnavailable = () => columnRow()?.findAll(node => typeof node.type === 'string'
      && node.props.children === 'common.unavailable').length;
    const layoutAt = async (width: number) => act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 844 } } });
    });
    const unavailable = () => tree.findAll(node => typeof node.type === 'string'
      && node.props.children === 'common.unavailable').length;
    const metricFigure = (testID: string, value: string) => tree.findAll(node => node.props.testID === testID)
      .some(strip => strip.findAll(node => typeof node.type === 'string' && node.props.children === value).length > 0);
    await layoutAt(390);
    const keys = await Promise.all(['no-reading', 'reading-ok'].map(async machineId => {
      const key = await resolveMachineResourceKey({ serverId: 'srv_a', machineId });
      expect(key?.expectedAccountId).toBe('account-a');
      return { ...key!, view: 'summary' as const };
    }));
    const assertFailure = async (layout: string) => {
      // Changing layout releases its visible rows and admits a new set of reads.
      await act(async () => {
        for (const { machineId } of keys) recordMachineRequestSucceeded({ serverId: 'srv_a', accountId: 'account-a', machineId });
        await Promise.all(keys.map(machineResourceStore.read));
      });
      await waitForHomeGovernance(() => {
        expect(machineResourceStore.getState(keys[0]!).status).toBe('error');
        expect(machineResourceStore.getState(keys[1]!).summary?.sampledAt).toBe(sampledAt);
        expect(unavailable(), layout).toBe(1);
      });
    };
    await assertFailure('phone');
    await waitForHomeGovernance(() => expect(columnUnavailable()).toBe(1));
    expect(metricFigure('machines.index.columns.machine:srv_a:reading-ok', '20%')).toBe(true);
    await layoutAt(1440);
    await waitForHomeGovernance(() => expect(metricFigure('machines.index.metric.machine:srv_a:reading-ok.cpu', '20%')).toBe(true));
    await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['disk'] }));
    expect(metricFigure('machines.index.metric.machine:srv_a:reading-ok.disk', formatAppDataBytes(400, { kind: 'storage' }))).toBe(true);
    await assertFailure('table');
    await act(async () => storage.getState().applyLocalSettings({ machinesIndexViewV1: 'grid' }));
    await layoutAt(1440);
    await assertFailure('grid');
    function MetricCell() {
      const reading = useSharedMachineResourceSummary('machine:srv_a:reading-ok', { serverId: 'srv_a', machineId: 'reading-ok' });
      return <ReactNative.View testID="metric-probe" accessibilityLabel={reading?.kind === 'reporting'
        ? String(reading.summary?.sampledAt) : undefined} />;
    }
    const withCell = (column: string) => <MachineIndexResourceSummaryProvider><MetricCell key={column} /></MachineIndexResourceSummaryProvider>;
    const probe = await renderScreen(withCell('cpu'));
    try {
      const reading = () => probe.findByTestId('metric-probe')?.props.accessibilityLabel;
      expect(reading()).toBe(String(sampledAt));
      await probe.update(withCell('disk'));
      expect(reading()).toBe(String(sampledAt));
    } finally {
      await probe.unmount();
    }
    fails = false;
    const retry = tree.findAll(node => node.props?.testID === 'machines.index.freshness.retry' && typeof node.props?.onPress === 'function')[0];
    expect(retry).toBeTruthy();
    await pressTestInstanceAsync(retry!);
    await waitForHomeGovernance(() => {
      expect(machineResourceStore.getState(keys[0]!).summary?.sampledAt).toBe(sampledAt);
      expect(unavailable()).toBe(0);
      expect(columnUnavailable()).toBe(0);
    });
  } finally {
    dimensions.mockRestore();
    vitalsRpc.mockReset();
    await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics, machinesIndexViewV1 }));
  }
});

it('counts presence and attention on a visible non-active Home in the rail', async () => {
  const { useMachinesNeedingAttention } = await import('@/components/machines/attention/useMachinesNeedingAttention');
  const { useMachinesRailSignal } = await import('@/components/navigation/shell/appRail/useMachinesRailSignal');
  const { t } = await import('@/text');
  const resources = MachinePublishedResourceSummaryV1Schema.parse({
    v: 1, vitals: { state: 'reporting' },
    host: { logicalCores: 8, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
    attention: { level: 'needs_you', reasons: [{ kind: 'disk_full', key: 'disk', level: 'needs_you',
      since: 1, metric: 'disk', volumeId: 'data', volumeLabel: '/data' }] },
  });
  const secondHomeMachine = machine('urgent', 'Urgent machine', 'urgent.local');
  const offlineMachine = { ...machine('offline', 'Offline machine', 'offline.local'), active: false };
  await setMachines([
    { serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [machine('local', 'Local', 'local.test')] },
    { serverId: 'srv_b', serverName: 'Home B', status: 'idle', machines: [
      secondHomeMachine, offlineMachine,
    ] },
  ], { currentAccount: true });
  const reader = await renderHook(() => ({ rows: useMachinesNeedingAttention(), rail: useMachinesRailSignal() }));
  try {
    expect(getActiveServerSnapshot().serverId).toBe('srv_a');
    await waitForHomeGovernance(() => {
      expect(reader.getCurrent().rail.detail ?? '').toContain(t('settingsOverview.machinesOnlineCount', { count: 2 }));
      expect(reader.getCurrent().rail.detail).toContain(t('settingsOverview.machinesOfflineCount', { count: 1 }));
    });
    await act(async () => storage.getState().applyMachines([
      createMachineFixture({ ...secondHomeMachine, daemonState: { resources } }), createMachineFixture(offlineMachine),
    ], true, { sourceServerId: 'srv_b' }));
    await waitForHomeGovernance(() => expect(reader.getCurrent().rail.signal).toEqual({ kind: 'count', value: 1, tone: 'attention' }));
    expect(reader.getCurrent().rows.map(({ serverId, machineId }) => ({ serverId, machineId })))
      .toEqual([{ serverId: 'srv_b', machineId: 'urgent' }]);
  } finally {
    await reader.unmount();
  }
});

it.each(['rail', 'settings'] as const)('opens fleet Updates and Activity in the Machines destination from the %s door\'s column, never inside Settings', async door => {
  routeState.pathname = door === 'rail' ? '/machines' : '/settings/machines';
  await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [machine('studio', 'Studio', 'studio.local')] }]);
  const { MachinesColumn } = await import('@/components/machines/collection/MachinesColumn');
  const { MachineCollectionRail } = await import('./collection/MachineCollectionList');
  const { tree } = await renderScreen(door === 'rail' ? <MachinesColumn /> : <MachineCollectionRail />);
  const press = async (testID: string) => {
    const row = tree.findAll(node => node.props.testID === testID && typeof node.props.onPress === 'function')[0]!;
    await act(async () => { await pressTestInstanceAsync(row); });
  };
  const opened = () => [...routerPushSpy.mock.calls, ...routerNavigateSpy.mock.calls, ...routerReplaceSpy.mock.calls].map(call => call[0]);
  await press('settings.machines.updates');
  await press('settings.machines.activity');
  expect(opened()).toEqual(expect.arrayContaining(['/machines/updates', '/machines/activity']));
  expect(opened().some(href => typeof href === 'string' && href.startsWith('/settings/'))).toBe(false);
});

it('puts the phone view switch at the end of the count line, so the purpose and the counts read together (lab mIdxp)', async () => {
  const ReactNative = await import('react-native');
  const dimensions = vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  try {
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [machine('live', 'Live', 'live.local')] }]);
    const tree = await renderPage();
    const switchesIn = (root: { findAll: typeof tree.findAll }) => root.findAll(node => typeof node.props?.testID === 'string'
      && node.props.testID.startsWith('machines.index.view'));
    await waitForHomeGovernance(() => expect(switchesIn(tree).length).toBeGreaterThan(0));
    const countLine = tree.findAll(node => node.props?.testID === 'machines.index.header:countLine')[0];
    expect(countLine).toBeTruthy();
    expect(switchesIn(countLine!).length).toBeGreaterThan(0);
  } finally {
    dimensions.mockRestore();
  }
});

it('gives every phone index row one anatomy: the name alone on line 1, its one status line (work or presence) on line 2', async () => {
  const ReactNative = await import('react-native');
  // The window is the boundary that makes this a phone.
  const dimensions = vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  try {
    // WAVE-ACCEPT-1118D d1: a machine whose daemon publishes attention says it on line 2 from its first paint.
    const attention = MachinePublishedResourceSummaryV1Schema.parse({ v: 1, vitals: { state: 'reporting' },
      host: { logicalCores: 8, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
      attention: { level: 'needs_you', reasons: [{ key: 'disk', level: 'needs_you', since: 1, metric: 'disk',
        kind: 'disk_full', volumeId: 'data', volumeLabel: '/data' }] } });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      machine('live', 'Live', 'live.local'),
      { ...machine('hot', 'Hot', 'hot.local'), daemonState: { resources: attention } },
      { ...machine('idle', 'Idle', 'idle.local'), active: false },
    ] }]);
    const tree = await renderPage();
    // The list's stage measures its own width (on web, before the first paint), which is what makes its rows narrow.
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } });
    });
    const row = (id: string) => tree.findAll(node => node.props.testID === `machines.index.row.machine:srv_a:${id}`);
    await waitForHomeGovernance(() => expect(row('idle').length).toBeGreaterThan(0));
    // The row reads its attention from the same per-machine owner as the list column, never "No work" first.
    expect(tree.findAll(node => node.props.testID === 'machines.index.strip.machine:srv_a:hot').length).toBeGreaterThan(0);
    // The bundler may suffix a function's name.
    const named = (name: string, id: string) => tree.findAll(node => typeof node.type === 'function'
      && new RegExp(`^${name}\\d*$`, 'u').test(node.type.name) && node.props.item?.key === `machine:srv_a:${id}`);
    const textOf = (node: { children: unknown[] }): string => node.children
      .map(child => typeof child === 'string' ? child : textOf(child as { children: unknown[] })).join('');
    // Both rows have the second line; the online machine says its work there, never at the name line's end.
    expect(named('MachineIndexListLine', 'live').length).toBeGreaterThan(0);
    expect(named('MachineIndexListLine', 'idle').length).toBeGreaterThan(0);
    const work = named('MachineWorkCell', 'live');
    expect(work.length).toBeGreaterThan(0);
    for (const cell of work) {
      let ancestor = cell.parent;
      while (ancestor && !(typeof ancestor.type === 'function' && /^MachineIndexListLine\d*$/u.test(ancestor.type.name))) ancestor = ancestor.parent;
      expect(ancestor).toBeTruthy();
    }
    expect(named('MachineWorkCell', 'hot')).toHaveLength(0);
    // The offline machine's line is its presence, with no work cell.
    expect(named('MachineWorkCell', 'idle')).toHaveLength(0);
    expect(textOf(named('MachineIndexListLine', 'idle')[0]!)).not.toBe('');
  } finally {
    dimensions.mockRestore();
  }
});

it('keeps Collection row owners quiet across unchanged Machine publications and updates the changed row', async () => {
  const alpha = machine('a', 'Alpha', 'alpha.local');
  alpha.keyBasis = { dataEncryptionKey: alpha.dataEncryptionKey ?? null,
    metadataVersion: alpha.metadataVersion, daemonStateVersion: alpha.daemonStateVersion };
  await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
    alpha, machine('b', 'Beta', 'beta.local'),
  ] }]);
  const tree = await renderPage();
  const owners = tree.root.findAll(node => typeof node.type === 'function' && node.type.name === 'VirtualizedListRow');
  expect(owners.length).toBeGreaterThanOrEqual(2);
  const rowType = owners[0]!.type as React.ComponentClass<{ itemKey: string }>;
  const renders: string[] = [];
  const original = rowType.prototype.render;
  // Call-through instrumentation at the real List row boundary; no domain logic is replaced.
  const spy = vi.spyOn(rowType.prototype, 'render').mockImplementation(function (this: React.Component<{ itemKey: string }>) {
    renders.push(this.props.itemKey);
    return original.call(this);
  });
  try {
    const serverId = getActiveServerSnapshot().serverId;
    let current = storage.getState().machines.a!;
    for (let tick = 1; tick <= 5; tick++) {
      current = { ...current, seq: current.seq + 1, daemonStateVersion: current.daemonStateVersion + 1,
        activeAt: Date.now(), updatedAt: Date.now(), keyBasis: { dataEncryptionKey: current.dataEncryptionKey ?? null,
          metadataVersion: current.metadataVersion, daemonStateVersion: current.daemonStateVersion + 1 } };
      await act(async () => storage.getState().applyMachines([current], false, { sourceServerId: serverId }));
      await flushHookEffects();
    }
    expect(renders.filter(key => key.startsWith('machine:'))).toEqual([]);
    await act(async () => storage.getState().applyMachines([{ ...current, metadataVersion: current.metadataVersion + 1,
      metadata: { ...current.metadata!, displayName: 'Alpha renamed' } }], false, { sourceServerId: serverId }));
    await flushHookEffects();
    expect(renders).toContain('machine:srv_a:a');
    expect(renders).not.toContain('machine:srv_a:b');
  } finally { spy.mockRestore(); }
});

it.each(['index', 'rail'] as const)('retains mounted %s rows across presentation changes and computes nothing for Session churn while hidden', async surface => {
  await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
    machine('a', 'Alpha', 'alpha.local'), machine('b', 'Beta', 'beta.local'),
  ] }]);
  const previousScope = storage.getState().profileScope;
  const previousApplied = getAppliedActiveServerSnapshot();
  const previousAvailable = isAppliedActiveServerRuntimeAvailable();
  onTestFinished(() => {
    publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    storage.setState({ profileScope: previousScope });
  });
  // The presented screen belongs to a connected Account. Its managed reader
  // retains the admitted answer in that Account's lifetime when the screen hides.
  const activeSnapshot = getActiveServerSnapshot();
  publishAppliedActiveServerSnapshot(activeSnapshot);
  storage.setState({ profileScope: { serverId: activeSnapshot.serverId, accountId: 'account-a' } });
  await primeFeatures();
  const { MachinesColumn } = await import('@/components/machines/collection/MachinesColumn');
  const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
  const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
  let commits = 0;
  // One stable content element, as a retained tab keeps its body: only the presentation fact changes.
  const content = <React.Profiler id="machines" onRender={() => { commits += 1; }}>
    {surface === 'index' ? <MachinesSettingsView /> : <MachinesColumn />}
  </React.Profiler>;
  const surfaceAt = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>{content}</PluginSurfaceFocusEligibilityProvider>;
  const screen = await renderScreen(surfaceAt(true));
  await waitForHomeGovernance(() => expect(surface === 'index' ? screen.getTextContent().includes('Beta')
    : screen.findAll(node => node.props?.title === 'Beta').length > 0).toBe(true));
  await flushHookEffects();
  const rows = () => ['a', 'b'].map(id => screen.findAll(node => typeof node.type === 'string'
    && node.props.testID === (surface === 'index' ? `machines.index.row.machine:srv_a:${id}` : `settings.machines.row.srv_a.${id}`)
    && typeof node.props.onPress === 'function')[0]);
  const retainedRows = rows();
  for (const row of retainedRows) expect(row).toBeDefined();
  await screen.update(surfaceAt(false));
  await flushHookEffects();
  await screen.update(surfaceAt(true));
  await flushHookEffects();
  // Presentation changes release and restore subscriptions (9cf24cafcc), while
  // retained row instances preserve focus and local state.
  for (const [index, row] of rows().entries()) {
    expect(row === retainedRows[index], `${surface} row ${index} stayed mounted`).toBe(true);
  }
  await screen.update(surfaceAt(false));
  await flushHookEffects();
  const hiddenCommits = commits;
  const serverId = getActiveServerSnapshot().serverId;
  for (let index = 0; index < 4; index++) {
    await act(async () => storage.getState().applySessions([createSessionFixture({ id: `churn-${index}`, serverId,
      active: true, presence: 'online', thinking: true, thinkingAt: Date.now(), seq: 2, lastViewedSessionSeq: 2,
      metadata: { ...createSessionFixture().metadata!, machineId: 'a' } })]));
    await flushHookEffects();
  }
  expect(commits - hiddenCommits).toBe(0);
});

function addMenuItemIds(
  tree: Awaited<ReturnType<typeof renderPage>>,
): string[] {
  const menu = tree.findByType('DropdownMenu' as never) as unknown as {
    props: { items: Array<{ id: string }> };
  };
  return menu.props.items.map((item) => item.id);
}

describe('All machines (the Settings door index)', () => {
  beforeEach(async () => {
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    const bridge = await loadSyncSingletonForTests();
    onTestFinished(bridge.dispose);
    routerPushSpy.mockClear();
    routerReplaceSpy.mockClear();
    desktopState.value = false;
    poolFeatureState.value = 'disabled';
    relayDriftState.value = null;
    recordMachineCollectionVisit({
      machineId: 'machine-a1',
      serverId: 'srv_a',
      query: '',
    });
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'idle',
        machines: [machine('machine-a1', 'Machine A1', 'a.local')],
      },
    ]);
  });

  it('lists the machines and opens a machine in the collection, scoped to its Home', async () => {
    const tree = await renderPage();

    expect(home.requests.some(request => request.path === '/v1/machines/managed/actions/list')).toBe(true);

    const row = tree.findAll(
      (node) =>
        node.props?.testID === 'machines.index.row.machine:srv_a:machine-a1' &&
        typeof node.props?.onPress === 'function',
    )[0]!;
    expect(row.props.accessibilityLabel).toContain('Machine A1');
    await act(async () => {
      await pressTestInstanceAsync(row);
    });
    expect(routerPushSpy).toHaveBeenCalledWith(
      '/settings/machines/machine-a1?serverId=srv_a',
    );
    // No desktop-only row on the web.
    expect(
      tree.findAll(
        (node) => node.props?.testID === 'settings.machines.thisComputer',
      ),
    ).toHaveLength(0);
  });

  it('counts a Machine\'s services after its work and says how many fail, from its published summary (lab mIdx)', async () => {
    const withServices = (id: string, name: string, managedServices?: object) => ({
      ...machine(id, name, `${id}.local`),
      daemonState: { status: 'running', ...(managedServices ? { managedServices } : {}) },
    });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      withServices('hetzner', 'hetzner-fsn1', { running: 9, failing: 0 }),
      withServices('vps', 'vps-ams', { running: 2, failing: 1 }),
      withServices('quiet', 'quiet-box'),
    ] }]);
    const tree = await renderPage();
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
    });
    const text = (node: { children: unknown[] } | undefined): string => !node ? '' : node.children
      .map(child => typeof child === 'string' ? child : text(child as { children: unknown[] })).join('');
    const work = (id: string) => text(tree.findAll(node => typeof node.type === 'string'
      && node.props?.testID === `machines.index.work.machine:srv_a:${id}`)[0]);
    const { t } = await import('@/text');
    expect(work('hetzner')).toContain(t('machineDetailPage.work.services', { count: 9 }));
    expect(work('hetzner')).not.toContain(t('machineDetailPage.work.failing', { count: 0 }));
    // Total observed services, then the failing ones.
    expect(work('vps')).toContain(t('machineDetailPage.work.services', { count: 3 }));
    expect(work('vps')).toContain(t('machineDetailPage.work.failing', { count: 1 }));
    // Not reported: no services part at all, never "0 services".
    expect(work('quiet')).not.toContain(t('machineDetailPage.work.services', { count: 0 }));
  });

  it('says what a Machine is on its row\'s second line at desktop width, never inline after its name (round-4 overlay)', async () => {
    const resources = MachinePublishedResourceSummaryV1Schema.parse({ v: 1, vitals: { state: 'reporting' },
      host: { logicalCores: 64, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
      attention: { level: 'calm', reasons: [] } });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      { ...machine('big', 'NLDW6-3-11-20', 'big.local'), daemonState: { status: 'running', resources } },
    ] }]);
    const tree = await renderPage();
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
    });
    const text = (node: { children: unknown[] } | undefined): string => !node ? '' : node.children
      .map(child => typeof child === 'string' ? child : text(child as { children: unknown[] })).join('');
    const facts = (await import('@/text')).t('machineVitals.header.coresMemory', { cores: 64, memory: '16 GB' }).split(' · ')[0]!;
    const row = 'machines.index.row.machine:srv_a:big';
    // The facts line under the name (lab rdDelta-dMachines overlay), so a long name keeps its whole line.
    const line2 = () => tree.findAll(node => typeof node.type === 'string' && node.props?.testID === `machines.index.facts.machine:srv_a:big`);
    await waitForHomeGovernance(() => expect(text(line2()[0])).toContain(facts));
    expect(tree.findAll(node => node.props?.testID === `${row}:title-suffix`)).toHaveLength(0);
  });

  it('keeps host facts without re-reading published resources across heartbeats, and shows a changed host at once', async () => {
    const published = (logicalCores: number) => MachinePublishedResourceSummaryV1Schema.parse({ v: 1, vitals: { state: 'reporting' },
      host: { logicalCores, memoryTotalBytes: 2 ** 34, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      { ...machine('big', 'Big', 'big.local'), daemonState: { status: 'running', resources: published(64) } },
      { ...machine('small', 'Small', 'small.local'), daemonState: { status: 'running', resources: published(8) } },
    ] }]);
    const tree = await renderPage();
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
    });
    const text = (node: { children: unknown[] } | undefined): string => !node ? '' : node.children
      .map(child => typeof child === 'string' ? child : text(child as { children: unknown[] })).join('');
    const { t } = await import('@/text');
    const cores = (count: number) => t('machineVitals.header.coresMemory', { cores: count, memory: '16 GB' }).split(' · ')[0]!;
    const line2 = (id: string) => text(tree.findAll(node => typeof node.type === 'string' && node.props?.testID === `machines.index.facts.machine:srv_a:${id}`)[0]);
    await waitForHomeGovernance(() => expect(line2('big')).toContain(cores(64)));
    const machineReads = vi.spyOn(await import('@/sync/domains/machines/resolveServerScopedMachine'), 'resolveServerScopedMachine');
    const label = (id: string) => tree.findAll(node => typeof node.type === 'string'
      && node.props.testID === `machines.index.row.machine:srv_a:${id}`)[0]?.props.accessibilityLabel;
    // Call-through instrumentation at the published-resource schema boundary; no domain logic is replaced.
    const parses = vi.spyOn(MachinePublishedResourceSummaryV1Schema, 'safeParse');
    try {
      const serverId = getActiveServerSnapshot().serverId;
      let current = storage.getState().machines.big!;
      for (let tick = 1; tick <= 3; tick++) {
        current = { ...current, seq: current.seq + 1, activeAt: Date.now(), updatedAt: Date.now() };
        await act(async () => storage.getState().applyMachines([current], false, { sourceServerId: serverId }));
        await flushHookEffects();
      }
      // A heartbeat leaves every machine's published resources as they were: no host fact is re-derived.
      expect(parses.mock.calls.filter(([value]) => value === current.daemonState?.resources)).toEqual([]);
      expect(line2('big')).toContain(cores(64));
      machineReads.mockClear();

      await act(async () => storage.getState().applyMachines([{ ...current, seq: current.seq + 1,
        daemonStateVersion: current.daemonStateVersion + 1,
        daemonState: { status: 'running', resources: published(96) } }], false, { sourceServerId: serverId }));
      await flushHookEffects();
      expect(line2('big')).toContain(cores(96));
      expect(label('big')).toContain(cores(96));
      expect(line2('small')).toContain(cores(8));
      expect(label('small')).toContain(cores(8));
      // The visible sibling still has its presence and resource consumers. The
      // host fact publication fits their existing read budget with no fleet scan.
      expect(machineReads.mock.calls.filter(([, , machineId]) => machineId === 'small').length).toBeLessThanOrEqual(5);
    } finally {
      machineReads.mockRestore();
      parses.mockRestore();
    }
  });

  it('gives the Status column the room the row leaves at desktop width, so its sentence is not cut (LABPARITY-ACCEPT-F fix 1)', async () => {
    // No Machine reports, so the index stands Status where the metric columns would be.
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      { ...machine('quiet-a', 'NLDW3-5-36-33', 'a.local'), active: false },
      { ...machine('quiet-b', 'NLDW6-3-11-20', 'b.local'), active: false },
    ] }]);
    const tree = await renderPage();
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
    });
    const cell = () => tree.findAll(node => typeof node.type === 'string'
      && node.props?.testID === 'machines.index.row.machine:srv_a:quiet-a:column:status')[0];
    await waitForHomeGovernance(() => expect(cell()).toBeDefined());
    const { StyleSheet } = await import('react-native');
    const style = StyleSheet.flatten(cell()!.props.style) as { width?: number; minWidth?: number; flexBasis?: number };
    // Its floor is 200; with ~900 px of row and a short name, the column grows past it.
    expect(Math.max(style.width ?? 0, style.minWidth ?? 0, style.flexBasis ?? 0)).toBeGreaterThan(200);
  });

  it('says a Machine\'s waiting security updates, or that it needs a restart, on the Work cell\'s second line (lab mIdx)', async () => {
    const withUpdates = (id: string, name: string, updates: object) => ({
      ...machine(id, name, `${id}.local`),
      daemonState: { status: 'running', setup: { version: 1, desiredRevision: 0, status: 'drifted', recipes: [], updates } },
    });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      withUpdates('hetzner', 'hetzner-fsn1', { status: 'drifted', backend: 'apt', pendingSecurity: 3, pendingAll: 7, rebootNeeded: false }),
      withUpdates('vps', 'vps-ams', { status: 'drifted', backend: 'apt', pendingSecurity: 0, pendingAll: 2, rebootNeeded: true }),
      withUpdates('calm', 'calm-box', { status: 'satisfied', backend: 'apt', pendingSecurity: 0, pendingAll: 0 }),
    ] }]);
    const tree = await renderPage();
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
    });
    const textOf = (node: { children: unknown[] } | undefined): string => !node ? '' : node.children
      .map(child => typeof child === 'string' ? child : textOf(child as { children: unknown[] })).join('');
    // The status's words, wherever the shared Status draws them under its test id.
    const updateLine = (id: string) => textOf(tree.findAll(node =>
      node.props?.testID === `machines.index.updates.machine:srv_a:${id}`)[0]) || undefined;
    const { t } = await import('@/text');
    expect(updateLine('hetzner')).toBe(t('machineFleetUpdates.securityUpdates', { count: 3 }));
    expect(updateLine('vps')).toBe(t('machineFleetUpdates.restartNeeded'));
    expect(updateLine('calm')).toBeUndefined();
  });

  it('keeps one missing-value mark under each offline metric column while another machine reports', async () => {
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      machine('machine-online', 'Online box', 'online.local'),
      { ...machine('machine-offline', 'Offline box', 'offline.local'), active: false },
    ] }]);
    const { MachineResourceLiveDemand } = await import('@/sync/domains/machines/resources/useMachineResourceLiveDemand');
    const probes = vi.spyOn(pageViewport, 'measure');
    onTestFinished(() => { probes.mockRestore(); });
    const tree = await renderPage({
      createNodeMock: element => element.props.collapsable === false ? {} : null,
    });
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
    });
    const row = tree.findAll(node => node.props?.testID === 'machines.index.row.machine:srv_a:machine-offline')[0]!;
    const marks = row.findAll(node => typeof node.type === 'string' && node.props?.children === '—');
    expect(marks).toHaveLength(3);
    const anchor = row.findAllByType(MachineResourceLiveDemand)[0]!;
    const meterNode = anchor.props.viewportRef?.current;
    expect(meterNode).toBeTruthy();
    expect(probes.mock.calls.filter(([node]) => node === meterNode)).toHaveLength(0);
    const layout = anchor.findAll(node => typeof node.type === 'string' && node.props?.collapsable === false
      && typeof node.props?.onLayout === 'function')[0]!;
    await act(async () => layout.props.onLayout());
    expect(probes.mock.calls.filter(([node]) => node === meterNode)).toHaveLength(0);
    await act(async () => storage.getState().applyMachineActivityUpdates([
      { id: 'machine-offline', active: true, activeAt: Date.now() },
    ], { sourceServerId: 'srv_a' }));
    expect(anchor.props.viewportRef?.current).toBe(meterNode);
    expect(probes.mock.calls.some(([node]) => node === meterNode)).toBe(true);
  });

  it('drops the metric columns when no listed machine reports, and says each machine\'s presence instead', async () => {
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      { ...machine('machine-a', 'Box A', 'a.local'), active: false },
      { ...machine('machine-b', 'Box B', 'b.local'), active: false },
    ] }]);
    const tree = await renderPage();
    await act(async () => {
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage' && typeof node.props?.onLayout === 'function')[0]!;
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
    });
    const row = tree.findAll(node => node.props?.testID === 'machines.index.row.machine:srv_a:machine-a')[0]!;
    const text = (node: { children: unknown[] }): string => node.children
      .map(child => typeof child === 'string' ? child : text(child as { children: unknown[] })).join(' ');
    // Three columns of "—" say nothing; the row says it is offline, once.
    expect(row.findAll(node => typeof node.type === 'string' && node.props?.children === '—')).toHaveLength(0);
    expect(text(row)).toContain('settingsOverview.machineOffline');
    // Nobody online has work to show either: no Work column of blanks.
    const collection = tree.findAll(node => node.props?.testID === 'machines.index.collection')[0]!;
    expect(text(collection)).not.toContain('allMachines.columnWork');
  });

  it('says why an online machine it cannot read has no figures, where its figures would stand in the table', async () => {
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      machine('machine-a1', 'Machine A1', 'a.local'),
      { ...machine('machine-l', 'Shared box', 'shared.local'), metadata: null,
        availability: { kind: 'locked', reason: 'custodian_only' } } as never,
    ] }]);
    const tree = await renderPage();
    const row = tree.findAll(node => node.props?.testID === 'machines.index.row.machine:srv_a:machine-l')[0]!;
    const texts = row.findAll(node => typeof node.props?.children === 'string').map(node => node.props.children as string);
    expect(texts).toContain('machine.lockedReason.custodianOnly');
  });

  it.each([true, false])('pins the dashboard from the page’s two-Home attention census (needs attention: %s)', async (needsAttention) => {
    const calm = MachinePublishedResourceSummaryV1Schema.parse({ v: 1, vitals: { state: 'reporting' },
      host: { logicalCores: 8, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
      attention: { level: 'calm', reasons: [] } });
    const attention = MachinePublishedResourceSummaryV1Schema.parse({ ...calm, attention: {
      level: 'needs_you', reasons: [{ key: 'disk', level: 'needs_you', since: 1, metric: 'disk',
        kind: 'disk_full', volumeId: 'data', volumeLabel: '/data' }],
    } });
    await setMachines([
      { serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
        { ...machine('machine-a1', 'Machine A1', 'a.local'), daemonState: { resources: calm } },
      ] },
      { serverId: 'srv_b', serverName: 'Home B', status: 'idle', machines: [
        { ...machine('machine-b1', 'Machine B1', 'b.local'), daemonState: { resources: needsAttention ? attention : calm } },
      ] },
    ]);
    const previousScope = storage.getState().profileScope;
    const previousApplied = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId: 'srv_a', accountId: 'account-a' } });
    try {
      const tree = await renderPage();
      const document = tree.find(node => Array.isArray(node.props.binding?.presets));
      const presets: readonly WidgetAreaPresetV1[] = document.props.binding.presets;
      const group = presets[0]!.items.find(item => item.kind === 'group');
      expect(group?.kind === 'group' ? group.context?.machine : undefined).toEqual({ kind: 'value', value: needsAttention
        ? { serverId: 'srv_b', machineId: 'machine-b1' } : { serverId: 'srv_a', machineId: 'machine-a1' } });
      expect(tree.findAll(node => node.props.testID === 'machines.needs-you.srv_b.machine-b1').length > 0).toBe(needsAttention);
    } finally {
      standardCleanup();
      publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
      storage.setState({ profileScope: previousScope });
    }
  });

  it('says the fleet in one sentence and lists the machine that needs you, with its one action, above the table', async () => {
    const resources = {
      v: 1,
      vitals: { state: 'reporting' },
      host: { logicalCores: 8, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
      attention: {
        level: 'needs_you',
        reasons: [
          {
            key: 'disk',
            level: 'needs_you',
            since: Date.now() - 60_000,
            metric: 'disk',
            kind: 'disk_full',
            volumeId: 'v',
            volumeLabel: '/data',
          },
        ],
      },
    };
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'idle',
        machines: [
          {
            ...machine('machine-a1', 'Machine A1', 'a.local'),
            daemonState: { resources },
          } as never,
          machine('machine-a2', 'Machine A2', 'b.local'),
        ],
      },
    ]);
    const tree = await renderPage();
    const header = tree.findAll(
      (node) =>
        node.props?.testID === 'machines.index.header' &&
        typeof node.props?.title === 'string',
    )[0]!;
    // The Needs-you row names the machine and its reason once; the header keeps the page's purpose (lab mIdx), never a
    // lead sentence that says the same thing again (UI-FIDELITY R3-14).
    expect(header.props.title).toBe('settings.machines');
    expect(header.props.description).toBe('settingsMachines.pageDescription');
    // This file mocks Item, so the row's one action is read from the row it belongs to.
    const row = tree.findAll(
      (node) => node.props?.testID === 'machines.needs-you.srv_a.machine-a1',
    )[0]!;
    expect(row.props.titleAccessory.props.children).toBe('machineAttention.words.diskFull');
    const action = (
      row.props.rightElement as React.ReactElement<{
        children: React.ReactElement<{ onPress: () => void }>;
      }>
    ).props.children;
    await act(async () => {
      action.props.onPress();
    });
    // "Free up space" opens Storage prepared for the disk the reason names (plan 40 STO-23).
    expect(routerPushSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\/settings\/machines\/machine-a1\?serverId=srv_a&tab=storage&.*prepare=lowDisk/u,
      ),
    );
    expect(routerPushSpy.mock.calls.at(-1)?.[0]).toContain('volumeId=v');
  });

  it('holds the ranked fleet sentence across three search edits of a 400-Machine index', async () => {
    const sentences = await import('@/components/machines/summary/machineResourceSentences');
    const rank = vi.spyOn(sentences, 'selectAttentionSubjects');
    const look = vi.spyOn(sentences, 'selectFleetLookSubjects');
    const title = vi.spyOn(sentences, 'describeFleetTitle');
    const description = vi.spyOn(sentences, 'describeFleetDescription');
    const { commitPreferredLanguage, getPreferredLanguage } = await import('@/text/preferredLanguage');
    const originalLanguage = getPreferredLanguage();
    const text = await import('@/text');
    const translate = vi.spyOn(text, 't').mockImplementation((key: string, params?: unknown) => {
      const values = params && typeof params === 'object' ? params as Readonly<Record<string, unknown>> : {};
      if (key.startsWith('machineAttention.fleet.')) return `${getPreferredLanguage()} ${key} ${values.count ?? ''}`;
      if (key === 'machineAttention.words.servicesFailing') return `${key} ${values.count}`;
      return key;
    });
    const rows = Array.from({ length: 400 }, (_, index) => ({
      ...machine(`worker-${index}`, `Worker ${index}`, `worker-${index}.local`),
      daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
        host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
        attention: index < 40 ? { level: 'needs_you', reasons: [{ kind: 'memory_pressure', key: 'memory',
          level: 'needs_you', metric: 'memory', pressure: 'critical', swapping: true, since: index + 1 }] }
          : { level: 'calm', reasons: [] } } },
    }));
    try {
      await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: rows }]);
      const tree = await renderPage();
      const header = () => tree.findAll(node => node.props?.testID === 'machines.index.header' && typeof node.props?.title === 'string')[0]!;
      // Needs you names the 40 machines, so the header keeps the page's purpose and never recomputes a fleet sentence.
      const initialDescription = header().props.description;
      expect(initialDescription).toBe('settingsMachines.pageDescription');
      await act(async () => tree.findAll(node => node.props?.testID === 'machines.index.search:toggle'
        && typeof node.props?.onPress === 'function')[0]!.props.onPress());
      rank.mockClear(); look.mockClear(); title.mockClear(); description.mockClear();
      const stringify = vi.spyOn(JSON, 'stringify');
      for (const query of ['w', 'worker', 'worker 399']) {
        await act(async () => tree.findAll(node => node.props?.testID === 'machines.index.search')[0]!.props.onChangeText(query));
      }
      const hiddenDashboardKeys = stringify.mock.calls.filter(([value]) => Array.isArray(value)
        && value[0] === 'srv_a' && value[1] === 'worker-200').length;
      stringify.mockRestore();
      expect(hiddenDashboardKeys).toBe(0);
      expect(header().props.description).toBe(initialDescription);
      expect(tree.findAll(node => node.props?.testID === 'machines.index.row.machine:srv_a:worker-399').length).toBeGreaterThan(0);
      const counts = () => ({ ranks: rank.mock.calls.length, look: look.mock.calls.length,
        titles: title.mock.calls.length, descriptions: description.mock.calls.length });
      const reset = () => { rank.mockClear(); look.mockClear(); title.mockClear(); description.mockClear(); };
      expect(counts()).toEqual({ ranks: 0, look: 0, titles: 0, descriptions: 0 });
      const changeDaemon = async (id: string, update: (row: Machine) => Machine['daemonState']) => {
        const row = storage.getState().machineRecordsByServerId.srv_a![id]!;
        await act(async () => storage.getState().applyMachines([
          { ...row, daemonStateVersion: row.daemonStateVersion + 1, daemonState: update(row) },
        ], false, { sourceServerId: 'srv_a' }));
      };
      const needsRow = (id: string) => tree.findAll(node => node.props?.testID === `machines.needs-you.srv_a.${id}`);
      expect(needsRow('worker-0').length).toBeGreaterThan(0);
      reset();
      await changeDaemon('worker-0', () => rows[399]!.daemonState);
      expect(counts()).toEqual({ ranks: 0, look: 0, titles: 0, descriptions: 0 });
      expect(header().props.description).toBe(initialDescription);
      expect(needsRow('worker-0')).toHaveLength(0);

      reset();
      await changeDaemon('worker-399', row => ({ ...row.daemonState, managedServices: { running: 2, failing: 1 } }));
      expect(counts()).toEqual({ ranks: 0, look: 0, titles: 0, descriptions: 0 });
      expect(needsRow('worker-399').length).toBeGreaterThan(0);

      reset();
      const nextLanguage = originalLanguage === 'fr' ? 'de' : 'fr';
      await act(async () => commitPreferredLanguage(nextLanguage));
      expect(counts()).toEqual({ ranks: 0, look: 0, titles: 0, descriptions: 0 });
      expect(needsRow('worker-399').length).toBeGreaterThan(0);

      await act(async () => storage.getState().applyLocalSettings({ machinesIndexViewV1: 'grid' }));
      expect(needsRow('worker-399')).toHaveLength(0);
      const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage'
        && typeof node.props?.onLayout === 'function')[0]!;
      await act(async () => stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } }));
      const shelf = tree.findHostByTestId('machines.index.collection:shelf:needsYou');
      expect(shelf?.props['aria-label']).toBe('machineAttention.groups.needsYou');
      expect(shelf?.findAll(node => node.props?.testID === 'machines.index.row.machine:srv_a:worker-399').length).toBeGreaterThan(0);
    } finally {
      await act(async () => {
        commitPreferredLanguage(originalLanguage);
        storage.getState().applyLocalSettings({ machinesIndexViewV1: 'list' });
      });
      translate.mockRestore(); rank.mockRestore(); look.mockRestore(); title.mockRestore(); description.mockRestore();
    }
  });

  it('keeps only the sampled disk reading and its time when a Grid machine goes offline', async () => {
    const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
    const { resolveMachineResourceKey } = await import('@/sync/domains/machines/resources/machineRpc');
    const { formatAppDataBytes } = await import('@/utils/datetime/formatAppDataBytes');
    const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');
    const { uiMachineSummaryMetrics, machinesIndexViewV1 } = storage.getState().localSettings;
    const sampledAt = Date.now() - 60_000;
    const read = machine('disk-read', 'Disk read', 'read.local');
    const unread = { ...machine('disk-unread', 'Disk unread', 'unread.local'), active: false, activeAt: 1 };
    vitalsRpc.mockImplementation(async ({ method, signal }: { method: string; signal?: AbortSignal }) => {
      if (method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
        return { protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } };
      }
      if (method === RPC_METHODS.DAEMON_VITALS_WATCH) {
        const answer = createDeferred<unknown>();
        signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
        return answer.promise;
      }
      return { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
        cpu: { reported: true, busyPct: 20 },
        memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
        disk: { reported: true, homeVolumeId: 'data', volumes: [
          { id: 'data', label: 'Data', mount: '/data', totalBytes: 1000, availableBytes: 400 },
        ] }, network: { reported: false, reason: 'unavailable' } },
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
    });
    onTestFinished(async () => {
      vitalsRpc.mockReset();
      await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics, machinesIndexViewV1 }));
    });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [read, unread] }], { currentAccount: true });
    await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu', 'memory', 'disk'], machinesIndexViewV1: 'grid' }));
    const key = await resolveMachineResourceKey({ serverId: 'srv_a', machineId: read.id });
    expect(key?.expectedAccountId).toBe('account-a');
    await act(async () => { await machineResourceStore.read({ ...key!, view: 'summary' }); });

    const tree = await renderPage();
    await act(async () => tree.findAll(node => node.props?.testID === 'machines.index.collection:stage'
      && typeof node.props?.onLayout === 'function')[0]!.props.onLayout({
      nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } },
    }));
    const card = (id: string) => tree.findHostByTestId(`machines.index.card.machine:srv_a:${id}`);
    const words = (id: string) => card(id)?.findAll(node => typeof node.type === 'string'
      && typeof node.props.children === 'string').map(node => node.props.children);
    const disk = formatAppDataBytes(400, { kind: 'storage' });
    const asOf = `settingsOverview.asOf ${formatAsOfTime(sampledAt)}`;
    await waitForHomeGovernance(() => expect(words(read.id)).toEqual(expect.arrayContaining(['20%', disk])));
    await act(async () => storage.getState().applyMachineActivityUpdates([
      { id: read.id, active: false, activeAt: 2 },
    ], { sourceServerId: 'srv_a' }));

    await waitForHomeGovernance(() => {
      const row = tree.findAll(node => node.props.testID === `machines.index.row.machine:srv_a:${read.id}`
        && typeof (node.props.accessibilityLabel ?? node.props['aria-label']) === 'string')[0];
      expect(row?.props.accessibilityLabel ?? row?.props['aria-label']).toContain('settingsOverview.machineOffline');
    });
    await waitForHomeGovernance(() => {
      expect(words(read.id), 'retained disk figure on the offline card').toContain(disk);
    });
    expect(words(read.id)).toContain(asOf);
    expect(words(read.id)?.filter(word => word === '—')).toHaveLength(2);
    expect(words(read.id)).not.toContain('20%');
    expect(words(read.id)).not.toContain(formatAppDataBytes(80, { kind: 'memory' }));
    expect(words(unread.id)).toEqual([]);
  });

  it('keeps 400-card Grid packing and grouping held during detail and rank-only receipts', async () => {
    const model = await import('../../../../../../packages/plugin-ui/src/presentation/collection/collectionModel');
    const pack = vi.spyOn(model, 'resolveHappierCollectionGridRows');
    const group = vi.spyOn(model, 'deriveHappierCollectionTree');
    const text = await import('@/text');
    const translate = vi.spyOn(text, 't').mockImplementation((key: string, params?: unknown) => {
      if (!params || typeof params !== 'object') return key;
      if (key === 'machineAttention.words.diskFull' && 'volume' in params) return String(params.volume);
      if (key === 'machineAttention.machine.lead' && 'word' in params) return String(params.word);
      return key;
    });
    const originalView = storage.getState().localSettings.machinesIndexViewV1;
    onTestFinished(async () => {
      pack.mockRestore(); group.mockRestore(); translate.mockRestore();
      await act(async () => storage.getState().applyLocalSettings({ machinesIndexViewV1: originalView }));
    });
    const report = (volumeLabel: string, since: number) => MachinePublishedResourceSummaryV1Schema.parse({
      v: 1, vitals: { state: 'reporting' },
      host: { logicalCores: 4, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
      attention: { level: 'needs_you', reasons: [{ kind: 'disk_full', key: 'disk', level: 'needs_you',
        since, metric: 'disk', volumeId: 'data', volumeLabel }] },
    });
    const rows = Array.from({ length: 400 }, (_, index) => {
      const id = `grid-worker-${String(index).padStart(3, '0')}`;
      const row = machine(id, id, `${id}.local`);
      return index < 40 ? { ...row, daemonState: { resources: report('Initial volume', index + 10) } }
        : { ...row, active: false, activeAt: 1 };
    });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: rows }]);
    await act(async () => storage.getState().applyLocalSettings({ machinesIndexViewV1: 'grid' }));
    const tree = await renderPage();
    await act(async () => tree.findAll(node => node.props?.testID === 'machines.index.collection:stage'
      && typeof node.props?.onLayout === 'function')[0]!.props.onLayout({
      nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } },
    }));
    const toggle = () => tree.findAll(node => node.props?.testID === 'machines.index.offline-action'
      && typeof node.props?.onPress === 'function')[0]!;
    await act(async () => toggle().props.onPress());
    const fullPacks = () => pack.mock.calls.filter(([input]) => input.sections.reduce((n, section) => n + section.length, 0) === 400).length;
    expect(fullPacks()).toBeGreaterThan(0);
    const card = (index: number) => tree.findAll(node => node.props?.testID ===
      `machines.index.row.machine:srv_a:${rows[index]!.id}`
      && typeof (node.props.accessibilityLabel ?? node.props['aria-label']) === 'string')[0];
    const label = (index: number) => card(index)?.props.accessibilityLabel ?? card(index)?.props['aria-label'];
    expect(label(0)).toContain('Initial volume');
    const receipt = async (index: number, resources: NonNullable<Machine['daemonState']>['resources']) => {
      const current = storage.getState().machineRecordsByServerId.srv_a![rows[index]!.id]!;
      await act(async () => storage.getState().applyMachines([{ ...current, daemonStateVersion: current.daemonStateVersion + 1,
        daemonState: { ...current.daemonState, resources },
      }], false, { sourceServerId: 'srv_a' }));
    };
    pack.mockClear(); group.mockClear();
    await receipt(0, report('Current volume', 10));
    expect(label(0)).toContain('Current volume');
    const status = tree.findAll(node => node.props?.testID === `machines.index.card.machine:srv_a:${rows[0]!.id}.status`)[0];
    expect(status?.findAll(node => node.props?.children === 'Current volume').length).toBeGreaterThan(0);
    expect.soft(fullPacks(), '400-card slot/packing rebuilds on a detail receipt').toBe(0);
    pack.mockClear(); group.mockClear();
    await receipt(1, report('Moved volume', 1));
    expect(label(1)).toContain('Moved volume');
    expect.soft(group.mock.calls.length, 'Grid section classifications on a rank-only swap').toBe(0);
    expect.soft(fullPacks(), '400-card slot/packing rebuilds on a rank-only swap').toBe(0);
    await receipt(0, { ...report('Current volume', 10), attention: { level: 'calm', reasons: [] } });
    const shelf = tree.findHostByTestId('machines.index.collection:shelf:needsYou');
    expect(shelf?.findAll(node => node.props?.testID === `machines.index.row.machine:srv_a:${rows[0]!.id}`)).toHaveLength(0);
    expect(label(0)).toEqual(expect.any(String));
    expect(label(0)).not.toContain('Current volume');
  });

  it('counts the listed collection after an archived creation removes its Machine from display', async () => {
    const text = await import('@/text');
    vi.spyOn(text, 't').mockImplementation((key: string, params?: unknown) => key === 'allMachines.machinesCount'
      ? `${typeof params === 'object' && params !== null && 'count' in params ? params.count : ''} Machines` : key);
    const archived: ManagedMachineV1 = {
      id: 'archived-creation', homeId: 'srv_a', custodianAccountId: 'owner',
      launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Old build box', choices: {} },
      controller: { machineId: 'controller', installationId: 'installation' },
      allocation: 'confirmed-absent', creationState: 'active', desired: 'delete', desiredWhen: 'now',
      intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      enrolledMachineId: 'still-current', archivedAt: 1,
    };
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      machine('current', 'Current box', 'current.local'), machine('still-current', 'Retained machine', 'retained.local'),
    ] }], { managedByServerId: { srv_a: [archived] } });
    const tree = await renderPage();
    const count = tree.findHostByTestId('machines.index.header:count');
    expect(count).not.toBeNull();
    expect(findAllHostTestInstances(count!, () => true).flatMap(node => node.children.filter(child => typeof child === 'string')).join('')).toContain('1 Machines');
    expect(tree.findAll(node => node.props.testID === 'machines.index.row.machine:srv_a:still-current')).toHaveLength(0);
  });

  it('says who pays for a cloud computer and when it stops, and stops it from its row; a refused Stop says why', async () => {
    const { t } = await import('@/text');
    const { Modal } = await import('@/modal');
    const { createManagedControllerMachineFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
    const controller = { machineId: 'studio', installationId: 'studio-installation' };
    const cloud = (id: string, name: string, custodianAccountId: string): ManagedMachineV1 => ({
      id, homeId: 'srv_a', custodianAccountId, controller, allocation: 'bound', creationState: 'active',
      launch: { provider, schemaVersion: 1, name, choices: {} },
      resource: { contributionRef: provider, schemaVersion: 1, value: { nativeId: id } },
      desired: 'start', desiredWhen: 'now', intentRevision: 3, wakeOnAcceptedMessage: false,
      retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' },
      observation: { availability: 'present', observedAt: 1, power: 'running' },
    });
    // The other person shared their computer to use, not to manage: their cloud computer's cost and power stay theirs.
    const shared = createManagedControllerMachineFixture({ id: 'hers', installationId: 'hers-installation' });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      createManagedControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId }),
      { ...shared, isShared: true, access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } },
    ] }], { currentAccount: true, managedByServerId: { srv_a: [cloud('mine', 'Build cloud', 'account-a'),
      { ...cloud('theirs', 'Her cloud', 'alice'), controller: { machineId: 'hers', installationId: 'hers-installation' } }] } });
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    onTestFinished(() => alert.mockRestore());
    let refuse = true;
    const inputs: unknown[] = [];
    const profileId = homeProfiles.get('srv_a')!;
    home.answer(profileId, '/v1/machines/managed/actions/get', { body: cloud('mine', 'Build cloud', 'account-a') });
    const accepted = await answerExternalActionAccountForHome(home, profileId, { ...controller,
      actionId: 'machines.managed.power.set', tokenEpoch: 0, requesterInvocation: 'optional', execute: async input => {
        inputs.push(input);
        return refuse ? { kind: 'refused', code: 'controller_unavailable' } : { kind: 'accepted', managedId: 'mine', intentRevision: 4 };
      } });
    home.answer(profileId, '/v1/machines', { body: [accepted.machine] });
    const tree = await renderPage();
    const row = (id: string) => tree.findAll(node => node.props.testID === `machines.index.row.managed:srv_a:${id}`);
    const label = (id: string) => String(row(id).find(node => typeof node.props.accessibilityLabel === 'string')!.props.accessibilityLabel);
    const menu = (id: string) => row(id).filter(node => Array.isArray(node.props.secondaryActions)).at(-1);
    const payer = t('managedMachines.receipt.paidByAccount', { provider: 'E2B' });
    expect(label('mine')).toContain(payer);
    expect(label('theirs')).not.toContain(payer);
    expect(menu('theirs')).toBeUndefined();
    expect(menu('mine')!.props.secondaryActions).toEqual([expect.objectContaining({ id: 'suspend', label: t('managedMachines.actions.suspend') })]);

    await act(async () => { menu('mine')!.props.onSecondaryAction('suspend'); });
    await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledOnce());
    expect(alert.mock.calls[0]![1]).toBe(t('managedMachines.controller.requiredUnnamed'));
    refuse = false;
    await act(async () => { menu('mine')!.props.onSecondaryAction('suspend'); });
    await waitForHomeGovernance(() => expect(inputs).toHaveLength(2));
    expect(inputs[1]).toMatchObject({ managedId: 'mine', intent: 'suspend', when: 'now', expectedRevision: 3 });
    expect(alert).toHaveBeenCalledOnce();
  });

  it('says in an opened Stop menu on which day the files would go, and nothing where no rule is known', async () => {
    const text = await import('@/text');
    const { formatCalendarDate } = await import('@/utils/datetime/cachedIntlFormatters');
    const translate = vi.spyOn(text, 't').mockImplementation((key: string, params?: unknown) =>
      params && typeof params === 'object' && 'date' in params ? `${key} ${params.date}` : key);
    onTestFinished(() => translate.mockRestore());
    const cloud = (id: string, localId: string): ManagedMachineV1 => {
      const provider = { pluginId: `happier.machine.${localId}`, localId };
      return { id, homeId: 'srv_a', custodianAccountId: 'account-a', allocation: 'bound', creationState: 'active',
        launch: { provider, schemaVersion: 1, name: id, choices: {} },
        resource: { contributionRef: provider, schemaVersion: 1, value: { nativeId: id } },
        desired: 'start', desiredWhen: 'now', intentRevision: 3, wakeOnAcceptedMessage: false, retention: { kind: 'until-delete' },
        observation: { availability: 'present', observedAt: 1, power: 'running' } };
    };
    // At the same provider, but the Home pays: as the Home sends it, with the preset that says so.
    const { launch, resource, ...lifecycle } = cloud('paid', 'boat') as Extract<ManagedMachineV1, { launch: unknown }>;
    const paid = { machine: { ...lifecycle, preset: { id: 'paid-preset', revision: 1, contentEncryptionMode: 'plain' },
        hostedLifecycle: { state: 'running', deleteAt: null } },
      presetContent: { recipientEnvelope: null, content: { t: 'plain', v: { v: 1, name: 'paid', launch,
        funding: { kind: 'home', size: 'small' }, nativeResult: { kind: 'bound', resource } } } } };
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [machine('studio', 'Studio', 'studio.local')] }],
      { currentAccount: true });
    home.answer(homeProfiles.get('srv_a')!, 'POST /v1/machines/managed/actions/list',
      { body: { machines: [cloud('own', 'boat'), cloud('unruled', 'hetzner'), paid] } });
    const tree = await renderPage();
    const trigger = (id: string) => tree.findAll(node => node.props.testID === `machines.index.row.managed:srv_a:${id}`)
      .flatMap(node => node.findAll(child => child.props.triggerIcon === 'more'))[0]!;
    // What the shared menu is given to draw, once this row's own menu is open.
    const stopItem = async (id: string) => {
      await act(async () => trigger(id).props.onOpenChange(true));
      const item = tree.findAll(node => Array.isArray(node.props.items) && node.props.open === true && node.props.popoverAccessibilityLabel)
        .flatMap(node => node.props.items as readonly { id: string; title: string; subtitle?: string }[]).find(row => row.id === 'stop');
      await act(async () => trigger(id).props.onOpenChange(false));
      return { title: item?.title, subtitle: item?.subtitle };
    };
    const day = (days: number) => `cloudComputers.filesDeletedIfStoppedNow ${formatCalendarDate(Date.now() + days * 86_400_000).replace(/ /g, '\u00a0')}`;
    // A person's own account follows its provider's rule; a computer the Home pays for follows the Home's.
    const title = 'managedMachines.actions.stop';
    expect.soft(await stopItem('own')).toEqual({ title, subtitle: day(14) });
    expect.soft(await stopItem('paid')).toEqual({ title, subtitle: day(30) });
    expect.soft(await stopItem('unruled')).toEqual({ title, subtitle: undefined });
  });

  it('opens retained pending compute in the same Home without ordinary Machine RPC glyphs', async () => {
    const row: ManagedMachineV1 = {
      id: 'pending',
      homeId: 'home-a',
      custodianAccountId: 'owner',
      launch: {
        provider: { pluginId: 'custom.provisioner', localId: 'native' },
        schemaVersion: 1,
        name: 'Build box',
        choices: {},
      },
      controller: { machineId: 'controller', installationId: 'installation' },
      allocation: 'may-exist',
      creationState: 'active',
      desired: 'start',
      desiredWhen: 'now',
      intentRevision: 1,
      retention: { kind: 'until-delete' },
      wakeOnAcceptedMessage: false,
    };
    await setMachines(
      [
        {
          serverId: 'srv_a',
          serverName: 'Home A',
          status: 'idle',
          machines: [],
        },
      ],
      { managedByServerId: { 'srv_a': [row] } },
    );
    const tree = await renderPage();
    const pending = tree.findAll(
      (node) =>
        node.props?.testID === 'machines.index.row.managed:srv_a:pending' &&
        typeof node.props?.onPress === 'function',
    )[0]!;
    await act(async () => {
      await pressTestInstanceAsync(pending);
    });
    expect(routerPushSpy).toHaveBeenCalledWith(
      '/settings/machines/managed/pending?serverId=srv_a',
    );
    expect(tree.findAllByType('SelectionTiles' as never)).toHaveLength(0);
  });

  it('does not present an unreadable managed inventory as an empty Home', async () => {
    await setMachines(
      [
        {
          serverId: 'srv_a',
          serverName: 'Home A',
          status: 'idle',
          machines: [],
        },
      ],
      {
        managedInventory: {
          entries: {
            'srv_a': { status: 'error', errorCode: 'managed_request_failed' },
          },
        },
      },
    );
    const tree = await renderPage();
    expect(
      tree.findAll(
        (node) => node.props?.testID === 'settings.machines.managed.read.srv_a',
      ).length,
    ).toBeGreaterThan(0);
    expect(tree.findAllByType('SelectionTiles' as never)).toHaveLength(0);
  });

  it('restores phone fleet search after navigation and keeps Archive accessible when cleared', async () => {
    const archived: ManagedMachineV1 = {
      id: 'archived-creation', homeId: 'srv_a', custodianAccountId: 'owner',
      launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Retired laptop', choices: {} },
      allocation: 'confirmed-absent', creationState: 'active', desired: 'delete', desiredWhen: 'now',
      intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, archivedAt: 1,
    };
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'idle',
        machines: Array.from({ length: 9 }, (_, index) =>
          machine(
            `machine-${index}`,
            index === 0 ? 'Build box' : `Laptop ${index}`,
            `host-${index}.local`,
          ),
        ),
      },
    ], { managedByServerId: { srv_a: [archived] } });
    const tree = await renderPage();
    // The main-screen head keeps the search behind its magnifier (owner 11-11).
    await act(async () => tree.findAll((node) => node.props?.testID === 'machines.index.search:toggle' && typeof node.props?.onPress === 'function')[0]!.props.onPress());
    const search = tree.findAll(
      (node) => node.props?.testID === 'machines.index.search',
    )[0]!;
    await act(async () => search.props.onChangeText('Build'));
    const selected = tree.findAll(
      (node) =>
        node.props?.testID === 'machines.index.row.machine:srv_a:machine-0' &&
        typeof node.props?.onPress === 'function',
    )[0]!;
    await act(async () => {
      await pressTestInstanceAsync(selected);
    });
    const returned = await renderPage();
    expect(
      returned.findAll(
        (node) => node.props?.testID === 'machines.index.search',
      )[0]!.props.value,
    ).toBe('Build');
    expect(
      returned.findAll(
        (node) =>
          node.props?.testID === 'machines.index.row.machine:srv_a:machine-1',
      ),
    ).toHaveLength(0);
    const returnedSearch = returned.findAll(node => node.props?.testID === 'machines.index.search')[0]!;
    await act(async () => returnedSearch.props.onChangeText(''));
    expect(returned.findAll(node => node.props?.testID === 'machines.index.row.machine:srv_a:machine-1').length).toBeGreaterThan(0);
    const archive = returned.findAll(node => node.props?.testID === 'settings.machines.archived.srv_a'
      && typeof node.props.onPress === 'function')[0];
    expect(archive).toBeDefined();
    await pressTestInstanceAsync(archive!);
    expect(returned.findAll(node => node.props?.testID === 'settings.machines.managed.srv_a.archived-creation').length).toBeGreaterThan(0);
  });

  it("keeps a long fleet's offline machines out of the table until asked for, and finds them by search", async () => {
    const offline = Array.from({ length: 9 }, (_, index) => ({
      ...machine(`old-${index}`, `Old ${index}`, `old${index}.local`),
      active: false,
      activeAt: 1,
    }));
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'idle',
        machines: [machine('machine-a1', 'Machine A1', 'a.local'), ...offline],
      },
    ]);
    const tree = await renderPage();
    const visible = (key: string) =>
      tree.findAll(
        (node) =>
          node.props?.testID === `machines.index.row.machine:srv_a:${key}`,
      ).length > 0;

    expect(visible('machine-a1')).toBe(true);
    expect(visible('old-0')).toBe(false);
    // Aggregate membership must consume the same live presence as the visible row badges.
    await act(async () => {
      storage.getState().applyMachineActivityUpdates([{ id: 'old-0', active: true, activeAt: Date.now() }], { sourceServerId: 'srv_a' });
    });
    expect(visible('old-0')).toBe(true);
    expect(visible('old-1')).toBe(false);
    const show = tree.findAll(
      (node) =>
        node.props?.testID === 'machines.index.offline-action' &&
        typeof node.props?.onPress === 'function',
    )[0];
    expect(show).toBeDefined();
    await act(async () => {
      await pressTestInstanceAsync(show!);
    });
    expect(visible('old-0')).toBe(true);

    // A search reaches every machine, whatever the fold says.
    const fresh = await renderPage();
    await act(async () => fresh.findAll((node) => node.props?.testID === 'machines.index.search:toggle' && typeof node.props?.onPress === 'function')[0]!.props.onPress());
    const search = fresh.findAll(
      (node) => node.props?.testID === 'machines.index.search',
    )[0]!;
    await act(async () => search.props.onChangeText('Old 3'));
    expect(
      fresh.findAll(
        (node) =>
          node.props?.testID === 'machines.index.row.machine:srv_a:old-3',
      ).length,
    ).toBeGreaterThan(0);
  });

  it('does not rescan visible Machine inventory when one resource publication leaves the roster unchanged', async () => {
    const membership = await import('@/sync/domains/machines/identity/filterVisibleMachines');
    const active = await import('@/sync/store/domains/machines/resolveMachinesForActiveServerFromState');
    const visible = vi.spyOn(membership, 'selectVisibleMachineInventory');
    const order = vi.spyOn(active, 'resolveVisibleMachinesForActiveServerFromState');
    onTestFinished(() => { visible.mockRestore(); order.mockRestore(); });
    const fleet = Array.from({ length: 400 }, (_, index) => machine(`facts-${index}`, `Box ${index}`, `box-${index}.local`));
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: fleet }]);
    const tree = await renderPage();
    const row = () => tree.findHostByTestId('machines.index.row.machine:srv_a:facts-0');
    const first = row();
    expect(first).toBeTruthy();
    visible.mockClear(); order.mockClear();
    const current = storage.getState().machineRecordsByServerId.srv_a!['facts-399']!;
    await act(async () => storage.getState().applyMachines([{
      ...current, daemonStateVersion: current.daemonStateVersion + 1,
      daemonState: { ...current.daemonState, resources: { v: 1, vitals: { state: 'reporting' },
        host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } },
    }], false, { sourceServerId: 'srv_a' }));
    expect(row()).toBe(first);
    expect(storage.getState().machineRecordsByServerId.srv_a!['facts-399']).not.toBe(current);
    expect(visible.mock.calls.filter(([rows]) => rows.length === 400)).toHaveLength(0);
    // A caller can ask for active facts again. It must not rebuild the sort after the publication.
    const lists = new Set(order.mock.results.filter(result => result.type === 'return').map(result => result.value));
    expect([...lists].filter(rows => rows.some(row => row.id === current.id))).toHaveLength(0);
  });

  it('builds only the table rows near the page viewport for a census-sized fleet', async () => {
    const fleet = Array.from({ length: 120 }, (_, index) => machine(`census-${index}`, `Census ${index}`, `census-${index}.local`));
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: fleet }]);
    await primeFeatures();
    // The page's physical scroller holds one 1000px viewport at the top.
    pageViewport.current = { top: 0, bottom: 1000 };
    const screen = await renderScreen(<MachinesSettingsView />);
    try {
      await waitForHomeGovernance(() => expect(screen.tree.findAll(node => node.props?.testID === 'machines.index.row.machine:srv_a:census-0'
        && typeof node.props?.onPress === 'function').length).toBeGreaterThan(0));
      await flushHookEffects();
      const rows = [...new Set(screen.tree.findAll(node => typeof node.props?.testID === 'string' && node.props.testID.startsWith('machines.index.row.machine:srv_a:census-')
        && typeof node.props?.onPress === 'function').map(node => node.props.testID as string))];
      // A data-sized table never mounts every row: what is built is bounded by the viewport, not the fleet.
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThan(fleet.length / 3);
    } finally {
      pageViewport.current = { top: 0, bottom: 1_000_000 };
      await screen.unmount();
    }
  });

  it('leaves searching a long fleet to the machine list when that list stands beside the page', async () => {
    const offline = Array.from({ length: 9 }, (_, index) => ({
      ...machine(`old-${index}`, `Old ${index}`, `old${index}.local`),
      active: false,
      activeAt: 1,
    }));
    await setMachines([
      { serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [machine('machine-a1', 'Machine A1', 'a.local'), ...offline] },
    ]);
    const { AllMachinesIndex } = await import('@/components/machines/index/AllMachinesIndex');
    const { MachinesDoorProvider } = await import('@/components/machines/page/machinesDoor');
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    // The rail door on a wide screen: the list column (with its own search) is the shell column beside the index.
    const tree = (await renderScreen(<AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
      <MachinesDoorProvider door="rail"><AllMachinesIndex /></MachinesDoorProvider>
    </AppShellColumnContext.Provider>)).tree;
    await flushHookEffects();
    expect(tree.findAll((node) => node.props?.testID === 'machines.index.row.machine:srv_a:machine-a1').length).toBeGreaterThan(0);
    expect(tree.findAll((node) => node.props?.testID === 'machines.index.search')).toHaveLength(0);
    expect(tree.findAll((node) => node.props?.testID === 'machines.index.search:toggle')).toHaveLength(0);
  });

  // F7 (WHOLE-PAGE-ACCEPT-1112): a collapsed column leaves the page as the only list, so it keeps search and add.
  it('keeps search and add on the wide page when the rail door\'s column is collapsed', async () => {
    const offline = Array.from({ length: 9 }, (_, index) => ({
      ...machine(`old-${index}`, `Old ${index}`, `old${index}.local`),
      active: false,
      activeAt: 1,
    }));
    await setMachines([
      { serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [machine('machine-a1', 'Machine A1', 'a.local'), ...offline] },
    ]);
    const { AllMachinesIndex } = await import('@/components/machines/index/AllMachinesIndex');
    const { MachinesDoorProvider } = await import('@/components/machines/page/machinesDoor');
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    const tree = (await renderScreen(<AppShellColumnContext.Provider value={{ present: true, columnVisible: false }}>
      <MachinesDoorProvider door="rail"><AllMachinesIndex /></MachinesDoorProvider>
    </AppShellColumnContext.Provider>)).tree;
    await flushHookEffects();
    expect(tree.findAll((node) => node.props?.testID === 'machines.index.search:toggle').length).toBeGreaterThan(0);
    expect(addMenuItemIds(tree)).toContain('machine');
  });

  it('opens the canonical add-machine draft from both the browser and desktop collection', async () => {
    const webTree = await renderPage();
    expect(addMenuItemIds(webTree)).toEqual(['machine', 'preset']);

    desktopState.value = true;
    const desktopTree = await renderPage();
    expect(addMenuItemIds(desktopTree)).toEqual(['machine', 'preset']);
    const menu = desktopTree.findByType('DropdownMenu' as never) as unknown as {
      props: { onSelect: (id: string) => void };
    };
    await act(async () => menu.props.onSelect('machine'));
    expect(routerPushSpy).toHaveBeenCalledWith('/settings/machines/add');
  });

  it('lists this computer in the desktop app and opens its page in the collection', async () => {
    desktopState.value = true;
    const tree = await renderPage();

    const row = tree.findAll(
      (node) => node.props?.testID === 'settings.machines.thisComputer',
    )[0]!;
    await act(async () => {
      await pressTestInstanceAsync(row);
    });
    expect(routerPushSpy).toHaveBeenCalledWith(
      '/settings/machines/this-computer',
    );
  });

  it('shows the ways to add a machine when there are none, and offers a pool where the Home supports pools', async () => {
    await setMachines([
      { serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [] },
    ]);
    poolFeatureState.value = 'enabled';
    const tree = await renderPage();

    const tiles = tree.findByType('SelectionTiles' as never) as unknown as {
      props: { options: Array<{ id: string }>; onPress: (id: string) => void };
    };
    // The pool is added from its own section, so the tiles do not offer it twice.
    expect(tiles.props.options.map((option) => option.id)).toEqual(['machine']);
    // F7: an empty fleet has no "0 Machines · 0 sessions working" line and no view switch with nothing to switch.
    expect(tree.findAll((node) => node.props?.testID === 'machines.index.header:count')).toHaveLength(0);
    expect(tree.findAll((node) => typeof node.props?.testIDPrefix === 'string' && node.props.testIDPrefix === 'machines.index.view')).toHaveLength(0);
    // REREVIEW-H P3-2: with no machine there are no columns to head, so the collection is not the table (no "Machine / Status" over nothing).
    const collection = tree.findAll((node) => node.props?.testID === 'machines.index.collection' && node.props.presentation !== undefined);
    expect(collection.length).toBeGreaterThan(0);
    expect(collection.map((node) => node.props.presentation)).toEqual(collection.map(() => 'grid'));
    expect(addMenuItemIds(tree)).toEqual(['machine', 'preset', 'pool']);
    const menu = tree.findByType('DropdownMenu' as never) as unknown as {
      props: { onSelect: (id: string) => void };
    };
    await act(async () => menu.props.onSelect('pool'));
    expect(routerPushSpy).toHaveBeenCalledWith(
      '/settings/machines/pools/new?serverId=srv_a',
    );
  });

  it('holds the collection loading, not the add tiles, while the first machine list loads', async () => {
    await setMachines(
      [
        {
          serverId: 'srv_a',
          serverName: 'Home A',
          status: 'loading',
          machines: [],
        },
      ],
    );
    const tree = await renderPage();

    expect(
      tree.findAll(
        (node) =>
          node.props?.testID === 'machines.index.collection' &&
          node.props?.loading === true,
      ).length,
    ).toBeGreaterThan(0);
    expect(tree.findAllByType('SelectionTiles' as never)).toHaveLength(0);
  });

  it('holds the whole first answer behind the collection loading, then publishes rows, headline and count together, and keeps them through a re-read', async () => {
    const profileId = homeProfiles.get('srv_a')!;
    const managedFirstReply = createDeferred<void>();
    home.answer(profileId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] }, respondAfter: managedFirstReply.promise });
    const rowId = 'machines.index.row.machine:srv_a:machine-a1';
    const has = (tree: Awaited<ReturnType<typeof renderPage>>, testID: string) => tree.findAll(node => node.props?.testID === testID).length > 0;
    // The shared count line names the Machine count only once the fleet has answered.
    const readCountText = (tree: Awaited<ReturnType<typeof renderPage>>) => {
      const count = tree.findHostByTestId('machines.index.header:count');
      if (!count) return '';
      return findAllHostTestInstances(count, () => true)
        .flatMap(node => node.children.filter(child => typeof child === 'string')).join('');
    };
    const screen = await renderScreen(React.createElement(MachinesSettingsView));
    await waitForHomeGovernance(() => expect(home.requests.some(request => request.path === '/v1/machines/managed/actions/list')).toBe(true));
    await flushHookEffects();
    // One machine is already known, but the created machines have not answered: no partial row, no count.
    expect(screen.tree.findAll(node => node.props?.testID === 'machines.index.collection' && node.props?.loading === true).length).toBeGreaterThan(0);
    expect(has(screen.tree, rowId)).toBe(false);
    expect(readCountText(screen.tree)).not.toMatch(/\d+ Machines?\b/i);
    await act(async () => managedFirstReply.resolve());
    await waitForHomeGovernance(() => expect(has(screen.tree, rowId)).toBe(true));
    expect(readCountText(screen.tree)).toMatch(/\b1 Machines?\b/i);
    // A later read keeps the answer already shown.
    const rereply = createDeferred<void>();
    home.answer(profileId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] }, respondAfter: rereply.promise });
    const requests = home.requests.filter(request => request.path === '/v1/machines/managed/actions/list').length;
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    await act(async () => publishHomeAccountChange('srv_a'));
    await waitForHomeGovernance(() => expect(home.requests.filter(request => request.path === '/v1/machines/managed/actions/list').length).toBeGreaterThan(requests));
    expect(has(screen.tree, rowId)).toBe(true);
    expect(readCountText(screen.tree)).toMatch(/\b1 Machines?\b/i);
    await act(async () => rereply.resolve());
    await screen.unmount();
  });

  it('ends in a named failure with Retry, not the add tiles, when the Home cannot list its machines', async () => {
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'error',
        machines: [],
      },
    ]);
    const tree = await renderPage();

    expect(tree.findAllByType('SelectionTiles' as never)).toHaveLength(0);
    const titles = tree
      .findAllByType('Item' as never)
      .map(
        (node) => (node as unknown as { props: { title: string } }).props.title,
      );
    expect(titles).not.toContain('common.loading');
    const failure = tree.find(
      (node) => node.props?.testID === 'settings.machines.unreadable',
    ) as unknown as {
      props: {
        title: string;
        rightElement: { props: { testID: string; onPress: () => void } };
      };
    };
    expect(failure.props.title).toContain('settingsMachines.unreadableTitle');
    const retry = failure.props.rightElement;
    expect(retry.props.testID).toBe('settings.machines.unreadable.retry');
    // The Action/HTTP refresh journey is exercised with the real Account binding in machinesList.refresh.test.tsx.
  });

  it('groups machines by Home when several Homes are shown, keeping a Home that has none', async () => {
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'idle',
        machines: [machine('machine-a1', 'Machine A1', 'a.local')],
      },
      {
        serverId: 'srv_b',
        serverName: 'Home B',
        status: 'signedOut',
        machines: [],
      },
    ]);
    const tree = await renderPage();

    const collection = tree.findAll(
      (node) =>
        node.props?.testID === 'machines.index.collection' && node.props?.model,
    )[0]!;
    const groups = (
      collection.props.model.sections as Array<{
        group: { title: string; description?: string } | null;
      }>
    ).map((section) => section.group);
    expect(groups.map((group) => group?.title)).toEqual(['Home A', 'Home B']);
    expect(groups[1]?.description).toBe(
      'settingsMachines.count · server.signedOut',
    );
  });

  it('keeps the healthy Machine visible with a Retry for the unreadable peer Home', async () => {
    await setMachines([
      { serverId: 'srv_a', serverName: 'Home A', status: 'idle',
        machines: [machine('machine-a1', 'Machine A1', 'a.local')] },
      { serverId: 'srv_b', serverName: 'Home B', status: 'error', machines: [] },
    ]);
    const tree = await renderPage();

    expect(tree.findHostByTestId('machines.index.row.machine:srv_a:machine-a1')).toBeTruthy();
    const failure = tree.findHostByTestId('settings.machines.unreadable');
    expect(failure?.props.rightElement?.props.testID).toBe('settings.machines.unreadable.retry');
  });
});

describe('the machine list column in the rail door', () => {
  beforeEach(async () => {
    routerPushSpy.mockClear();
    routerReplaceSpy.mockClear();
    desktopState.value = false;
    poolFeatureState.value = 'disabled';
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'idle',
        machines: [machine('machine-a1', 'Machine A1', 'a.local')],
      },
    ]);
  });

  it('keeps machine rows and All machines inside the rail door, and sends configuration to Settings', async () => {
    const { MachinesColumn } =
      await import('@/components/machines/collection/MachinesColumn');
    const tree = (await renderScreen(React.createElement(MachinesColumn))).tree;
    await waitForHomeGovernance(() => expect(tree.findAll(node =>
      node.props.testID === 'settings.machines.row.srv_a.machine-a1').length).toBeGreaterThan(0));
    const navigatedTo = () =>
      [...routerPushSpy.mock.calls, ...routerReplaceSpy.mock.calls].map(
        (call) => call[0],
      );

    const row = tree.findAll(
      (node) => node.props?.testID === 'settings.machines.row.srv_a.machine-a1',
    )[0]!;
    await act(async () => {
      await pressTestInstanceAsync(row);
    });
    expect(navigatedTo()).toContain('/machines/machine-a1?serverId=srv_a');

    const all = tree.findAll(
      (node) => node.props?.testID === 'settings.machines.rail.all',
    )[0]!;
    await act(async () => {
      await pressTestInstanceAsync(all);
    });
    expect(navigatedTo()).toContain('/machines');

    // Machine defaults are configuration: they have one home, the Settings door, and are pushed there.
    const defaults = tree.findAll(
      (node) => node.props?.testID === 'settings.machines.defaults',
    )[0]!;
    await act(async () => {
      await pressTestInstanceAsync(defaults);
    });
    expect(routerPushSpy.mock.calls.at(-1)?.[0]).toMatch(
      /^\/settings\/machines\/defaults/,
    );
  });

  it('opens with All machines and Defaults, then the machines under Your machines (lab m-defaults, R)', async () => {
    const { MachinesColumn } =
      await import('@/components/machines/collection/MachinesColumn');
    const tree = (await renderScreen(React.createElement(MachinesColumn))).tree;
    await waitForHomeGovernance(() => expect(tree.findAll(node =>
      node.props.testID === 'settings.machines.row.srv_a.machine-a1').length).toBeGreaterThan(0));
    const order = [
      'settings.machines.rail.all',
      'settings.machines.defaults',
      'settings.machines.row.srv_a.machine-a1',
    ];
    const seen: string[] = [];
    tree
      .findAll((node) => order.includes(node.props?.testID))
      .forEach((node) => {
        if (!seen.includes(node.props.testID)) seen.push(node.props.testID);
      });
    expect(seen).toEqual(order);
    expect(
      tree.findAll(
        (node) => node.props?.title === 'machines.destinations.yours',
      ).length,
    ).toBeGreaterThan(0);
  });

  it("keeps a long fleet's offline machines under one fold after the ones that can work", async () => {
    const offline = Array.from({ length: 9 }, (_, index) => ({
      ...machine(`old-${index}`, `Old ${index}`, `old${index}.local`),
      active: false,
      activeAt: 1,
    }));
    await setMachines([
      {
        serverId: 'srv_a',
        serverName: 'Home A',
        status: 'idle',
        machines: [machine('machine-a1', 'Machine A1', 'a.local'), ...offline],
      },
    ]);
    const { MachinesColumn } =
      await import('@/components/machines/collection/MachinesColumn');
    const tree = (await renderScreen(React.createElement(MachinesColumn))).tree;
    const visible = (testID: string) =>
      tree.findAll((node) => node.props?.testID === testID).length > 0;

    await waitForHomeGovernance(() => expect(visible('settings.machines.row.srv_a.machine-a1')).toBe(true));
    const fold = tree.findAll(
      (node) =>
        typeof node.props?.testID === 'string' &&
        node.props.testID.startsWith('settings.machines.offline.') &&
        node.props.detail !== undefined,
    )[0];
    expect(fold?.props.detail).toBe('9');
    expect(visible('settings.machines.row.srv_a.old-0')).toBe(false);

    await act(async () => {
      await pressTestInstanceAsync(fold!);
    });
    expect(visible('settings.machines.row.srv_a.old-0')).toBe(true);
  });

  it('counts what each group lists inline, as the Machines table does; the Offline fold says its own count', async () => {
    // A long fleet's offline machines fold (as above); a short one lists them inline.
    const offline = Array.from({ length: 9 }, (_, index) => ({
      ...machine(`gone-${index}`, `Gone ${index}`, `gone${index}.local`),
      active: false,
      activeAt: 1,
    }));
    await setMachines([
      { serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [machine('machine-a1', 'Machine A1', 'a.local'), ...offline] },
      { serverId: 'srv_b', serverName: 'Home B', status: 'idle', machines: [machine('machine-b1', 'Machine B1', 'b.local')] },
    ]);
    const { MachinesColumn } =
      await import('@/components/machines/collection/MachinesColumn');
    const tree = (await renderScreen(React.createElement(MachinesColumn))).tree;
    const label = (title: string) => tree.findAll((node) => node.props?.title === title && 'count' in (node.props ?? {})
      && node.props.level === 'subgroup')[0];
    await waitForHomeGovernance(() => expect(label('Home A')?.props.count).toBe(1));
    expect(label('Home B')?.props.count).toBe(1);
  });
});

describe('Presets in the Machines collection', () => {

  it('admits the active fleet beside an absent selected receipt after one current and archive read', async () => {
    const { MachineCollectionRail } = await import('./collection/MachineCollectionList');
    const { CollectionSkeletonRows } = await import('@/components/ui/lists/collection/CollectionList');
    const fleet = Array.from({ length: 128 }, (_, index) => machine(`studio-${index}`, `Studio ${index}`, `studio-${index}.local`));
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: fleet }]);
    routeState.pathname = '/settings/machines/managed/removed-resource';
    const listReply = createDeferred<void>();
    home.answer(homeProfiles.get('srv_a')!, 'POST /v1/machines/managed/actions/list', {
      body: { machines: [] }, respondAfter: listReply.promise,
    });
    const screen = await renderScreen(<MachineCollectionRail />);
    const row = () => screen.tree.findAll(node => typeof node.type === 'string'
      && node.props.testID === 'settings.machines.row.srv_a.studio-0')[0];
    try {
      await waitForHomeGovernance(() => expect(home.requests.some(request => request.path === '/v1/machines/managed/actions/list')).toBe(true));
      // An ordinary roster alone cannot answer whether there are created machines too.
      expect(row()).toBeUndefined();
      expect(screen.tree.findAllByType(CollectionSkeletonRows)).toHaveLength(1);
      const listRequests = () => home.requests.filter(request => request.path === '/v1/machines/managed/actions/list');
      expect(listRequests().map(request => request.input)).toEqual([expect.objectContaining({ archived: 'all' })]);
      await act(async () => listReply.resolve());
      await waitForHomeGovernance(() => expect(row()).toBeDefined());
      expect(screen.tree.findAllByType(CollectionSkeletonRows)).toHaveLength(0);
      const admitted = row();
      await act(async () => storage.getState().applyMachineActivityUpdates(
        fleet.map(machine => ({ id: machine.id, active: true, activeAt: Date.now() })), { sourceServerId: 'srv_a' }));
      await flushHookEffects();
      expect(row() === admitted, 'admitted machine row stayed mounted').toBe(true);
      expect(listRequests()).toHaveLength(1);
      await act(async () => pressTestInstanceAsync(row()!));
      expect(routerReplaceSpy).toHaveBeenCalledWith('/settings/machines/studio-0?serverId=srv_a');
    } finally {
      listReply.resolve();
      await screen.unmount();
    }
  });

  it('keeps admitted machine, pool and preset controls mounted and selected while a later name hydrates', async () => {
    const { MachineCollectionRail } = await import('./collection/MachineCollectionList');
    // Ids no other case uses: the App keeps showing a name it once read, so a known Machine never waits for one.
    const named = machine('machine-unread', 'Studio', 'studio.local');
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [{ ...named, metadata: null, availability: undefined }] }],
      { currentAccount: true });
    routeState.pathname = '/settings/machines/machine-unread';
    poolFeatureState.value = 'enabled';
    await primeFeatures();
    const profileId = homeProfiles.get('srv_a')!;
    await home.setActionPolicy(profileId, 'machines.presets.list', 'ui', 'allowed');
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'count', count: 1 } });
    home.answer(profileId, '/v1/machines/pools/list', { body: { pools: [{
      pool: { id: '00000000-0000-4000-8000-000000000001',
        name: { kind: 'available', label: { content: { t: 'plain', v: 'Development' }, recipientEnvelope: null } }, description: null,
        revision: 1, createdAt: 1, updatedAt: 1, members: [] },
      availability: { state: 'known', connectedCount: 0, enabledCount: 0 },
    }] } });
    const screen = await renderScreen(<MachineCollectionRail />);
    const ids = ['settings.machines.row.srv_a.machine-unread',
      'settings.machinePools.row.srv_a.00000000-0000-4000-8000-000000000001', 'settings.machines.presets'];
    const read = (id: string) => screen.tree.findAll(node => typeof node.type === 'string' && node.props.testID === id)[0];
    // Initial hydration still holds the whole first answer.
    expect(read(ids[0]!)).toBeUndefined();
    await act(async () => storage.getState().applyMachines([named], false, { sourceServerId: 'srv_a' }));
    await waitForHomeGovernance(() => { for (const id of ids) expect(read(id), id).toBeDefined(); });
    await waitForHomeGovernance(() => expect(read('settings.machines.presets')?.props.detail).toBe('1'));
    const admitted = ids.map(id => read(id));
    expect(read(ids[0]!)?.props.selected).toBe(true);

    const arriving = { ...machine('machine-unread-b', 'Builder', 'builder.local'), metadata: null, availability: undefined };
    await act(async () => storage.getState().applyMachines([arriving], false, { sourceServerId: 'srv_a' }));
    await flushHookEffects();
    // No admitted row is unmounted to show collection skeletons.
    for (const [index, id] of ids.entries()) {
      expect(read(id) === admitted[index], `${id} stayed mounted while a name was pending`).toBe(true);
    }
    expect(read(ids[0]!)?.props.selected).toBe(true);
    // Presets are one row that opens their table, counting the active presets (lab ideas-1118-platform scene 7).
    expect(read('settings.machines.presets')?.props.detail).toBe('1');
    for (const id of ids.slice(0, 2)) await act(async () => pressTestInstanceAsync(read(id)!));
    expect(routerReplaceSpy).toHaveBeenCalledWith('/settings/machines/machine-unread?serverId=srv_a');
    expect(routerReplaceSpy).toHaveBeenCalledWith('/settings/machines/pools/00000000-0000-4000-8000-000000000001?serverId=srv_a');

    await act(async () => storage.getState().applyMachines([
      { ...machine('machine-unread-b', 'Builder', 'builder.local'), metadataVersion: arriving.metadataVersion + 1 },
    ], false, { sourceServerId: 'srv_a' }));
    await waitForHomeGovernance(() => expect(read('settings.machines.row.srv_a.machine-unread-b')?.props.title).toBe('Builder'));
    expect(read(ids[0]!) === admitted[0], 'selected machine row stayed mounted after hydration').toBe(true);
    expect(read(ids[0]!)?.props.selected).toBe(true);
    await screen.unmount();
  });

  it('windows an expanded offline rail and reveals a far selected Machine', async () => {
    const { MachineCollectionRail } = await import('./collection/MachineCollectionList');
    const fleet = Array.from({ length: 200 }, (_, index) => {
      const id = `fleet-${String(index).padStart(3, '0')}`;
      return { ...machine(id, id, `${id}.local`), active: false };
    });
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: fleet }]);
    routeState.pathname = '/settings/machines/fleet-199';
    pageViewport.useRealScroller = true;
    onTestFinished(() => { pageViewport.useRealScroller = false; });
    const reveal = vi.fn();
    const content = { getBoundingClientRect: () => ({ top: 0, left: 0, width: 360, height: fleet.length * 48 }) };
    const screen = await renderScreen(<MachineCollectionRail />, {
      createNodeMock: element => {
        if (String(element.type) === 'ScrollView') return { getInnerViewRef: () => content };
        const testID: unknown = element.props.testID;
        if (testID === 'settings.machines.row.srv_a.fleet-199') return { scrollIntoView: reveal };
        if (typeof testID === 'string' && testID.startsWith('settings.machines.rail.row-window.')) {
          const index = Number(testID.slice(-3));
          return { getBoundingClientRect: () => ({ top: index * 48, left: 0, width: 360, height: 48 }) };
        }
        return null;
      },
    });
    try {
      const rows = () => new Set(screen.tree.findAll(node => typeof node.type === 'string'
        && typeof node.props.testID === 'string' && node.props.testID.startsWith('settings.machines.row.srv_a.fleet-'))
        .map(node => node.props.testID));
      await waitForHomeGovernance(() => expect(rows()).toContain('settings.machines.row.srv_a.fleet-199'));
      const rail = screen.tree.findAll(node => node.props.testID === 'settings.machines.rail')[0]!;
      const scroller = rail.findAll(node => typeof node.type === 'string'
        && typeof node.props.onContentSizeChange === 'function' && typeof node.props.onScroll === 'function')[0]!;
      await act(async () => scroller.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 400 } } }));
      expect(rows()).toContain('settings.machines.row.srv_a.fleet-000');
      expect(rows().size).toBeLessThan(fleet.length / 3);
      expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
      const scroll = (y: number) => act(async () => scroller.props.onScroll({ nativeEvent: {
        contentOffset: { x: 0, y }, contentSize: { width: 360, height: fleet.length * 48 },
        layoutMeasurement: { width: 360, height: 400 },
      } }));
      await scroll(4800);
      expect(rows()).toContain('settings.machines.row.srv_a.fleet-100');
      expect(rows()).not.toContain('settings.machines.row.srv_a.fleet-000');
      expect(rows().size).toBeLessThan(fleet.length / 3);
      await scroll(0);

      const search = () => screen.tree.findAll(node => node.props.testID === 'settings.machines.rail.search'
        && typeof node.props.onChangeText === 'function')[0];
      if (!search()) await screen.pressByTestIdAsync('settings.machines.rail.search:toggle');
      await act(async () => search()!.props.onChangeText('fleet-001'));
      expect(rows()).toEqual(new Set(['settings.machines.row.srv_a.fleet-001']));
      expect(search()).toBeDefined();
    } finally {
      await screen.unmount();
    }
  });

  it('the Presets page lists each preset once read, says its image, and keeps its rows while the list is read again', async () => {
    const { MachinePresetsIndex, MachinePresetsPage } = await import('./presets/MachinePresetsIndex');
    const collectionModel = await import('./collection/machineCollectionModel');
    const operations = await import('@/sync/domains/actionOperations/actionOperationStore');
    const buildCollection = vi.spyOn(collectionModel, 'buildMachineCollection');
    const subscribeToOperations = vi.spyOn(operations.actionOperationStore, 'subscribe');
    onTestFinished(() => { buildCollection.mockRestore(); subscribeToOperations.mockRestore(); });
    const host = machine('machine-a1', 'Machine A1', 'a.local');
    const policy = machineIsolationMetadataFieldV1.defaultValue();
    const sandbox = { provisioner: { pluginId: 'custom.provisioner', localId: 'native' }, presetId: 'build' };
    const census = Array.from({ length: 119 }, (_, index) => machine(`preset-host-${index}`, `Host ${index}`, `host-${index}.local`));
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [
      { ...host, active: false, metadata: { ...host.metadata!, isolationPolicyV1: {
        ...policy, configuredSandboxes: { first: sandbox, second: sandbox },
      } } }, ...census,
    ] }]);
    const profileId = homeProfiles.get('srv_a')!;
    const listed = { body: { kind: 'listed', presets: [createPlainManagedMachinePresetFixture({
      id: 'build', homeId: 'srv_a', revision: 1, owner: { kind: 'account', accountId: 'account-a' },
      controller: { machineId: 'machine-a1', installationId: 'machine-a1-installation' },
      name: 'Build recipe', preparation: { enabled: true },
      launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Build box', choices: {} },
    }), createPlainManagedMachinePresetFixture({
      id: 'archived-build', homeId: 'srv_a', revision: 2, owner: { kind: 'account', accountId: 'account-a' },
      name: 'Old build recipe', archivedAt: 10,
      launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Old build box', choices: {} },
    })] } };
    const firstReply = createDeferred<void>();
    home.answer(profileId, '/v1/machines/presets/list', { ...listed, respondAfter: firstReply.promise });
    const screen = await renderScreen(React.createElement(MachinePresetsIndex));
    const row = () => screen.tree.findAll(node => node.props?.testID === 'preset-table.row.preset:srv_a:build')[0];
    const image = () => screen.tree.findAll(node => node.props?.testID === 'preset-table.image.preset:srv_a:build')[0];
    await waitForHomeGovernance(() => expect(home.requests.some(request => request.path === '/v1/machines/presets/list')).toBe(true));
    expect(row()).toBeUndefined();
    await act(async () => firstReply.resolve());
    await waitForHomeGovernance(() => expect(row()).toBeDefined());
    const page = screen.tree.findByType(MachinePresetsPage);
    expect(page.props.inUseByKey.get('preset:srv_a:build')).toBe(1);
    const archive = screen.tree.findAll(node => node.props.testID === 'machine-presets.archived.header' && node.props.detail === '1')[0];
    expect(archive).toBeDefined();
    expect({ machineProjections: buildCollection.mock.calls.length, creationSubscriptions: subscribeToOperations.mock.calls.length })
      .toEqual({ machineProjections: 0, creationSubscriptions: 0 });
    // Kept ready but not built yet: the page's own word, and no button on the row (its Build stays on the preset page).
    expect(image()).toBeDefined();
    expect(screen.tree.findAll(node => node.props?.testID === 'preset-table.next.preset:srv_a:build')).toHaveLength(0);
    const refreshReply = createDeferred<void>();
    home.answer(profileId, '/v1/machines/presets/list', { ...listed, respondAfter: refreshReply.promise });
    const initialRequests = home.requests.filter(request => request.path === '/v1/machines/presets/list').length;
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    await act(async () => publishHomeAccountChange('srv_a', [MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1], { source: 'socket', changeKinds: ['account'] }));
    await waitForHomeGovernance(() => expect(home.requests.filter(request => request.path === '/v1/machines/presets/list').length).toBeGreaterThan(initialRequests));
    expect(row()).toBeDefined();
    await act(async () => refreshReply.resolve());
    await screen.unmount();
  });

  it('leaves preset usage unknown while the host inventory is unreadable', async () => {
    const { MachinePresetsIndex, MachinePresetsPage } = await import('./presets/MachinePresetsIndex');
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [] }]);
    const profileId = homeProfiles.get('srv_a')!;
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [
      createPlainManagedMachinePresetFixture({
        id: 'build', homeId: 'srv_a', revision: 1, owner: { kind: 'account', accountId: 'account-a' },
        name: 'Build recipe',
        launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Build box', choices: {} },
      }),
    ] } });
    const screen = await renderScreen(<MachinePresetsIndex />);
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('preset-table.row.preset:srv_a:build')).toBeTruthy());
      await act(async () => { await vi.waitFor(() => expect(home.requests.some(request =>
        request.path === '/v1/machines/managed/actions/list')).toBe(true)); });
      const inUse = () => screen.tree.findByType(MachinePresetsPage).props.inUseByKey?.get('preset:srv_a:build');
      await waitForHomeGovernance(() => expect(inUse()).toBe(0));
      await act(async () => storage.setState({ machineListStatusByServerId: { srv_a: 'loading' } }));
      expect(inUse()).toBeUndefined();
      await act(async () => storage.setState({ machineListStatusByServerId: { srv_a: 'idle' } }));
      await waitForHomeGovernance(() => expect(inUse()).toBe(0));
    } finally { await screen.unmount(); }
  });

  it('explains Duplicate save refusals and Archive revision conflicts from the Home', async () => {
    const { MachinePresetsIndex } = await import('./presets/MachinePresetsIndex');
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert');
    onTestFinished(() => alert.mockRestore());
    await setMachines([{ serverId: 'srv_a', serverName: 'Home A', status: 'idle', machines: [] }]);
    const profileId = homeProfiles.get('srv_a')!;
    const preset = createPlainManagedMachinePresetFixture({
      id: 'build', homeId: 'srv_a', revision: 1, name: 'Build recipe',
      owner: { kind: 'account', accountId: 'account-a' },
      launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Build box', choices: {} },
    });
    onTestFinished(await seedMachinePresetProvisionerFixture({
      serverId: profileId, accountId: 'account-a', contribution: preset.opened.launch!.provider,
    }));
    // Archive reads the stored preset to decide whether its prepared image needs cleanup.
    home.answer(profileId, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
    home.answer(profileId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset] } });
    home.answer(profileId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'preset_limit_reached' } });
    // Duplicate seals a new private body through the Home's recipient admission before Create.
    const { ManagedMachinePresetRecipientCensusResultV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    home.answer(profileId, '/v1/machines/presets/recipient-census', { body:
      ManagedMachinePresetRecipientCensusResultV1Schema.parse({ kind: 'ready', contentEncryptionMode: 'plain', recipients: [] }),
    });
    home.answer(profileId, '/v1/machines/presets/archive', { body: { kind: 'conflict', currentRevision: 2 } });
    const screen = await renderScreen(<MachinePresetsIndex />);
    try {
      const actions = () => screen.tree.findAll(node => Array.isArray(node.props.secondaryActions)
        && node.props.secondaryActions.some((action: { id: string }) => action.id === 'duplicate'))[0];
      await waitForHomeGovernance(() => expect(actions()).toBeDefined());
      await act(async () => actions()!.props.onSecondaryAction('duplicate'));
      await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledWith(
        'common.error', 'machinePresets.limitWaits', expect.any(Array),
      ));
      await act(async () => actions()!.props.onSecondaryAction('archive'));
      await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledWith(
        'common.error', 'approvals.conflictFailure', expect.any(Array),
      ));
    } finally {
      await screen.unmount();
    }
  });
});

describe('MachinesRelayDriftBanner', () => {
  beforeEach(async () => {
    desktopState.value = false;
    relayDriftState.value = {
      title: 'Drift',
      description: 'This computer serves another Home.',
    };
  });

  it('says so on the web, where it cannot repair, and offers the repair in the desktop app', async () => {
    const web = (
      await renderScreen(React.createElement(MachinesRelayDriftBanner))
    ).tree;
    expect(
      web.findAll(
        (node) =>
          node.props?.testID === 'settings.machines.relayDrift.webNotice',
      ),
    ).not.toHaveLength(0);
    expect(web.findAllByType('RelayDriftActionCard' as never)).toHaveLength(0);

    desktopState.value = true;
    const desktop = (
      await renderScreen(React.createElement(MachinesRelayDriftBanner))
    ).tree;
    expect(desktop.findAllByType('RelayDriftActionCard' as never)).toHaveLength(
      1,
    );
  });
});
