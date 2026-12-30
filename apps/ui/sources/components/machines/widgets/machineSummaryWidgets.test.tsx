import React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import type { MachinePublishedResourceSummaryV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import type { WidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import {
  getWidgetSizeFootprintV1,
  type WidgetSizeV1,
} from '@happier-dev/protocol/widgets';
import {
  createRpcCallError,
  RPC_ERROR_CODES,
  RPC_ERROR_MESSAGES,
} from '@happier-dev/protocol/rpcErrors';

import { createDeferred, findTestInstanceByTypeContainingText, flushHookEffects, invokeTestInstanceHandler, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { flattenTestStyle } from '@/dev/testkit/harness/popoverHarness';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import type { SurfaceStateContentReport } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveMachineFleetPresence } from '@/sync/domains/machines/reachability/machineReachability';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  configureConnectedServerSocketBoundary,
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';

const boundary = vi.hoisted(() => ({
  rpc: vi.fn<
    (input: {
      method: string;
      machineId: string;
      payload: unknown;
      signal?: AbortSignal;
    }) => Promise<unknown>
  >(),
}));
vi.mock('react-native', async () => {
  const { createReactNativeAppStateEmitter, createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  // The app is in the foreground: mounted widgets may demand live values.
  return createReactNativeWebMock({
    AppState: createReactNativeAppStateEmitter('active').appState,
  });
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string) => key,
  }),
);
// The scoped machine RPC transport is the external boundary; the resource store, its demand and the strip stay real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  async () => {
    const { createServerScopedMachineRpcBoundaryMock } =
      await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock((input) => {
      // Invocation is dispatch at this network boundary; parked replies settle later.
      input.onDispatched?.();
      // These RPC fixtures model daemons using the supported watch fallback.
      if (input.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
        return Promise.resolve({ protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } });
      }
      return boundary.rpc(input);
    });
  },
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

installDisconnectedServerSocketBoundary(socket => {
  socket.id = 'machine-summary-widgets-viewer';
  configureConnectedServerSocketBoundary(socket);
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
await import('@/sync/domains/machines/resources/machineRpc');
const { useMachineWidgetMachine } =
  await import('@/components/machines/widgets/machineWidgetKit');
const { storage } = await import('@/sync/domains/state/storageStore');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { SurfaceStateContentContext } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
const { machineResourceStore } =
  await import('@/sync/domains/machines/resources/machineResourceStore');
const { WidgetFrameBodyCaptionContext, WidgetFrameBodyIdentityContext, WidgetFrameBodyMetaContext, WidgetFrameBodySubjectStateContext } =
  await import('@/components/widgets/frame/widgetFrameBodyCaption');
const { MachineVitalsWidget } = await import('./MachineVitalsWidget');
const { useMachineWidgetVitalsView } = await import('./machineWidgetVitalsView');
const { MachineAttentionStatedAbove } =
  await import('./machineAttentionStatedAbove');
const { MachineFleetWidget, orderFleetMachines, resolveFleetPresentation, useMachineFleetModel } =
  await import('./MachineFleetWidget');
const { getActiveServerSnapshot } =
  await import('@/sync/domains/server/serverRuntime');
const { narrowToVolume } = await import('@/sync/domains/machines/resources/useMachineResourceSummary');
const { MachineMetricWidget, readMachineMetricWidgetConfig } =
  await import('./MachineMetricWidget');
const { MachineSummaryStrip } =
  await import('@/components/machines/summary/MachineSummaryStrip');
const { AllMachinesIndex } = await import('@/components/machines/index/AllMachinesIndex');
const { DiskTile } = await import('@/components/machines/vitals/DiskTile');
const { MachineSummaryFreshnessLine, useMachineSummaryFreshnessFacts } =
  await import('@/components/machines/summary/MachineSummaryFreshnessLine');
const { MachineAlertsPage, DiskThresholdSelect } =
  await import('@/components/machines/vitals/MachineAlertsPage');
const { parseCustomDiskThreshold } =
  await import('@/components/machines/vitals/machineAlertsPresentation');

const HOME = 'srv_widget_summary';
let accountConnection: Awaited<
  ReturnType<typeof restoreServerAccountForTest>
> | null = null;
let machineCensus = createDeferred<void>();
let vitalsRelay: Awaited<ReturnType<typeof installVitalsRelayBoundary>>;
beforeEach(async () => {
  vitalsRelay = await installVitalsRelayBoundary();
  const serverId = await home.addHome({
    name: 'Widget Home',
    serverUrl: 'https://machine-summary-widgets.test',
    serverIdentityId: HOME,
    accountId: 'owner',
  });
  home.answer(serverId, '/v2/account/settings', {
    body: { content: { t: 'plain', v: {} }, version: 1 },
  });
  machineCensus = createDeferred<void>();
  // Each case installs its inventory; an unrelated bootstrap reply must not overwrite it.
  home.answer(serverId, '/v1/machines', { body: [], respondAfter: machineCensus.promise });
  accountConnection = await restoreServerAccountForTest({
    serverUrl: 'https://machine-summary-widgets.test',
    serverIdentityId: HOME,
    accountId: 'owner',
    request: home.request,
  });
});
const resources = {
  v: 1,
  vitals: { state: 'reporting' },
  host: { logicalCores: 18, memoryTotalBytes: 128e9, bootedAt: 1 },
  attention: { level: 'calm', reasons: [] },
};
const sample = (sampledAt: number) => ({
  v: 1,
  sampledAt,
  intervalMs: 15_000,
  cpu: { reported: true, busyPct: 12 },
  memory: {
    reported: true,
    totalBytes: 128e9,
    availableBytes: 71e9,
    usedBytes: 57e9,
    pressure: { level: 'calm', source: 'psi' },
  },
  disk: { reported: true, volumes: [] },
  network: { reported: true, rxBps: 12, txBps: 3 },
});

afterEach(async () => {
  clearMachineRequestReachabilityForTest();
  machineResourceStore.reset();
  boundary.rpc.mockReset();
  storage.setState({
    machines: {},
    machineListByServerId: {},
    machineListStatusByServerId: {},
  });
  standardCleanup();
  vitalsRelay.mockRestore();
  await accountConnection?.dispose();
  accountConnection = null;
  machineCensus.resolve();
  await home.reset();
});

async function installVitalsRelayBoundary() {
  const relay = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket');
  return vi.spyOn(relay, 'resolveServerScopedMachineLiveStreamRelaySocket').mockImplementation(async ({ machineId }) => ({
    scopeUserId: 'owner', viewerId: 'owner', socketId: 'fleet-widget-viewer', machineId,
    sendEnvelope: () => {}, onEnvelope: () => () => {}, onSocketIdChange: () => () => {}, disconnect: async () => {},
  }));
}

async function installFleetWatchBoundary(sampledAt: number, attention?: MachinePublishedResourceSummaryV1['attention']) {
  // Model an older daemon's transport. Its relay admission refuses the stream and the real
  // resource store falls back to watching samples with the incumbent RPC.
  const connection = await installVitalsRelayBoundary();
  const restarts: string[] = [];
  const watches = new Map<string, AbortSignal>();
  boundary.rpc.mockImplementation(async ({ method, machineId, signal }) => {
    if (method === 'daemon.machines.liveStream.source.admit') return {
      protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' },
    };
    if (method === 'daemon.vitals.watch') {
      if (watches.has(machineId)) restarts.push(machineId);
      watches.set(machineId, signal!);
      const answer = createDeferred<unknown>();
      signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
      return answer.promise;
    }
    return { state: 'reporting', sample: sample(sampledAt), series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention };
  });
  return { restarts, watches, restore: () => connection.mockRestore() };
}

async function seed(machine: ReturnType<typeof createMachineFixture>) {
  const previous = storage.getState().machineListByServerId[HOME]?.find(row => row.id === machine.id);
  publishMachineActivity(machine, machine, previous ? [previous] : []);
  await publishMachineInventoryForTest({ serverId: HOME, accountId: 'owner' }, [machine]);
}

function seedWarmFleetRows(serverId: string, rows: ReturnType<typeof createMachineFixture>[]) {
  // The retained roster has content before the live source supplies each row's presence answer.
  const records = Object.fromEntries(rows.map(row => [row.id, row]));
  storage.setState(state => ({
    machines: { ...state.machines, ...records },
    machineListByServerId: { ...state.machineListByServerId, [serverId]: rows },
    machineRecordsByServerId: { ...state.machineRecordsByServerId, [serverId]: records },
  }));
}

/** The frame lends the body its header meta slot; here it is drawn beside the body so the test can read it. */
function MetaHost(props: Readonly<{ children: React.ReactNode }>) {
  const [meta, setMeta] = React.useState<React.ReactNode>(null);
  return (
    <WidgetFrameBodyMetaContext.Provider value={setMeta}>
      {meta}
      {props.children}
    </WidgetFrameBodyMetaContext.Provider>
  );
}

async function renderVitals(size: WidgetSizeV1, geometry?: { width: number; height: number }) {
  return renderScreen(
    <MetaHost>
      <WidgetPresentationProvider
        value={{
          size,
          footprint: getWidgetSizeFootprintV1('home', size)!,
          ...(geometry ? { geometry } : {}),
        }}
      >
        <MachineVitalsWidget
          input={{ machine: { serverId: HOME, machineId: 'm1' } }}
          serverId={HOME}
          testID="vitals"
        />
      </WidgetPresentationProvider>
    </MetaHost>,
  );
}

function expectInlineChip(screen: { findByTestId: (id: string) => { props: { style?: unknown } } | null }) {
  const flatten = (value: unknown): Record<string, unknown> => Array.isArray(value) ? Object.assign({}, ...value.map(flatten)) : (value ?? {}) as Record<string, unknown>;
  const style = flatten(screen.findByTestId('machines.summary.stale')!.props.style);
  expect(style.flexShrink).toBe(1);
  expect(style.backgroundColor).toBe('transparent');
}

describe('Vitals widget (lab rw V, VS)', () => {
  it('offers Retry in both widgets when the first reading fails and displays the recovered sample', async () => {
    const sampledAt = Date.now();
    const machine = createMachineFixture({ id: 'm1', active: true, activeAt: sampledAt, daemonState: { resources } });
    await seed(machine);
    const first = createDeferred<unknown>();
    const series5m = { cpu: [], memory: [], networkRx: [], networkTx: [] };
    await installVitalsRelayBoundary();
    let snapshotReads = 0;
    boundary.rpc.mockImplementation(async ({ method, signal }) => {
      if (method === 'daemon.machines.liveStream.source.admit') return {
        protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' },
      };
      if (method === 'daemon.vitals.watch') {
        const parked = createDeferred<unknown>();
        signal?.addEventListener('abort', () => parked.resolve({ changed: false }), { once: true });
        return parked.promise;
      }
      return snapshotReads++ === 0 ? first.promise : { state: 'reporting', sample: sample(sampledAt), series5m };
    });
    const screen = await renderScreen(
      <MetaHost>
        <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')! }}>
          <MachineVitalsWidget input={{ machine: { serverId: HOME, machineId: 'm1' } }} serverId={HOME} testID="vitals" />
          <MachineMetricWidget input={{ machine: { serverId: HOME, machineId: 'm1' }, metric: 'cpu' }} serverId={HOME} testID="metric" />
        </WidgetPresentationProvider>
      </MetaHost>,
    );
    try {
      expect(screen.findHostByTestId('vitals.error-action')).toBeNull();
      expect(screen.findHostByTestId('metric.error-action')).toBeNull();
      await act(async () => first.resolve({ state: 'unavailable', reason: 'reader_failed', sample: null, series5m }));
      await flushHookEffects();
      await vi.waitFor(() => expect(machineResourceStore.getState({
        serverId: HOME, expectedAccountId: 'owner', machineId: 'm1', view: 'summary',
      }).snapshot).toMatchObject({ state: 'unavailable', reason: 'reader_failed' }));
      expect(screen.findHostByTestId('vitals.error-action')).not.toBeNull();
      expect(screen.findHostByTestId('metric.error-action')).not.toBeNull();
      await screen.pressByTestIdAsync('vitals.error-action');
      await vi.waitFor(() => {
        expect(screen.findByTestId('vitals.strip')).not.toBeNull();
        expect(screen.findByTestId('metric.strip')).not.toBeNull();
      });
    } finally { await screen.unmount(); }
  });

  it.each(['vitals', 'metric', 'list'] as const)('projects monitoring Off for passive summaries in a Small %s without showing held numbers', async kind => {
    const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
    const { MachineListRowSummary } = await import('@/components/machines/summary/MachineListRowSummary');
    const sampledAt = Date.now();
    const machine = createMachineFixture({ id: 'm1', active: true, activeAt: sampledAt, daemonState: { resources } });
    await seed(machine);
    boundary.rpc.mockResolvedValue({ state: 'reporting', sample: sample(sampledAt),
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
    const key = { serverId: HOME, expectedAccountId: 'owner', machineId: 'm1', view: 'summary' as const };
    await machineResourceStore.read(key);
    await seed({ ...machine, metadata: { ...machine.metadata!,
      resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }) } });
    const originalLocalSettings = storage.getState().localSettings;
    storage.setState({ localSettings: { ...originalLocalSettings, uiMachineSummaryMetrics: ['cpu'] } });
    boundary.rpc.mockClear();
    const screen = kind === 'vitals' ? await renderVitals('small') : await renderScreen(
      <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')! }}>
        {kind === 'metric'
          ? <MachineMetricWidget input={{ machine: { serverId: HOME, machineId: 'm1' } }} serverId={HOME} testID="metric" />
          : <MachineListRowSummary serverId={HOME} machineId="m1" online quietWord="Online" testID="list" />}
      </WidgetPresentationProvider>,
    );
    try {
      await flushHookEffects();
      // A list row draws no instruments (owner bar 11-16): with nothing needing attention it says its quiet word.
      expect(screen.getTextContent()).toContain(kind === 'vitals' ? 'machineVitals.monitoring.offTitle'
        : kind === 'metric' ? 'machineVitals.monitoring.modes.off' : 'Online');
      expect(screen.getTextContent()).not.toContain('12%');
      expect(boundary.rpc).not.toHaveBeenCalled();
      expect(machineResourceStore.getState(key).summary).toMatchObject({ cpu: { busyPct: 12 } });
    } finally { await screen.unmount(); storage.setState({ localSettings: originalLocalSettings }); }
  });

  it('shows enrollment recovery in Small Vitals and Metric before monitoring Off', async () => {
    const { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } = await import('@happier-dev/protocol/account/encryptionMode');
    const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
    const machine = createMachineFixture({
      id: 'm1', active: true, activeAt: Date.now(), daemonState: { resources },
      operationProtocolCapabilities: { enrollmentRecovery: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED },
      operationProtocolCapabilitiesRevision: 1,
    });
    const off = { ...machine, metadata: { ...machine.metadata!,
      resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }) } };
    await seed(off);
    const screen = await renderScreen(
      <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')! }}>
        <MachineVitalsWidget input={{ machine: { serverId: HOME, machineId: 'm1' } }} serverId={HOME} testID="vitals" />
        <MachineMetricWidget input={{ machine: { serverId: HOME, machineId: 'm1' } }} serverId={HOME} testID="metric" />
      </WidgetPresentationProvider>,
    );
    try {
      await vi.waitFor(() => {
        for (const widget of ['vitals', 'metric']) expect(screen.findByTestId(widget + '.recovery')).not.toBeNull();
      });
      await act(async () => seed({ ...off, operationProtocolCapabilities: { enrollmentRecovery: null }, operationProtocolCapabilitiesRevision: 2 }));
      await vi.waitFor(() => {
        expect(screen.findByTestId('vitals.recovery')).toBeNull();
        expect(screen.findByTestId('metric.recovery')).toBeNull();
        expect(screen.getTextContent()).toContain('machineVitals.monitoring.offTitle');
        expect(screen.getTextContent()).toContain('machineVitals.monitoring.modes.off');
      });
    } finally { await screen.unmount(); }
  });

  it.each(['24h', '7d'] as const)('publishes zero unchanged %s chart projections for live arrivals and refreshes changed history', async range => {
    const relay = await installVitalsRelayBoundary();
    const { MachineVitalsHistoryV1Schema } = await import('@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1');
    const { commitPreferredLanguage, getPreferredLanguage } = await import('@/text/preferredLanguage');
    const originalLanguage = getPreferredLanguage();
    const translate = vi.spyOn(await import('@/text'), 't').mockImplementation(key => String(key).startsWith('machineVitals.range.')
      ? `${getPreferredLanguage()}:${String(key)}` : String(key));
    const at = Date.now();
    await seed(createMachineFixture({ id: 'm1', active: true, activeAt: at, daemonStateVersion: 1, daemonState: { resources } }));
    const bucketMs = range === '7d' ? 1_800_000 : 300_000;
    let history = MachineVitalsHistoryV1Schema.parse({ range, bucketMs,
      points: Array.from({ length: range === '7d' ? 336 : 288 }, (_, index) => ({
        t: at - (336 - index) * bucketMs, cpu: 12, cpuMax: 20, mem: 57e9, memMax: 60e9,
        lvl: 'calm', swp: null, rx: 120, tx: 30, rxObservedMs: bucketMs, txObservedMs: bucketMs,
      })), today: { rxBytes: 120, txBytes: 30 } });
    let observedAt = at;
    boundary.rpc.mockImplementation(async input => {
      if (input.method === 'daemon.machines.liveStream.source.admit') return {
        protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' },
      };
      if (input.method.includes('watch')) return new Promise(() => {});
      if (input.method.includes('history')) return history;
      return { state: 'reporting', sample: sample(observedAt),
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] } };
    });
    const target = { serverId: HOME, machineId: 'm1' };
    const hook = await renderHook(() => useMachineWidgetVitalsView({ target, facts: useMachineWidgetMachine(target), range }));
    try {
      await flushHookEffects();
      await vi.waitFor(() => expect(hook.getCurrent().view.kind).toBe('ready'));
      const original = hook.getCurrent();
      expect(original.timeline?.points).toHaveLength(history.points.length);
      let publications = 0;
      for (let arrival = 1; arrival <= 10; arrival++) {
        observedAt = at + arrival * 2_000;
        const previous = hook.getCurrent();
        await act(async () => { await machineResourceStore.read({ ...target, expectedAccountId: 'owner', view: 'overview' }); });
        if (hook.getCurrent().timeline !== previous.timeline || hook.getCurrent().axis !== previous.axis) publications++;
      }
      expect(publications).toBe(0);
      // Live figures still advance; only the daemon-owned long-range chart stays unchanged.
      const currentView = hook.getCurrent().view;
      expect(currentView).toMatchObject({ kind: 'ready', sample: { sampledAt: observedAt } });
      const previous = hook.getCurrent().timeline;
      history = { ...history, points: [...history.points.slice(0, -1), { ...history.points.at(-1)!, cpu: 80, cpuMax: 90 }] };
      await act(async () => { await machineResourceStore.readHistory({ ...target, expectedAccountId: 'owner', range }); });
      expect(hook.getCurrent().timeline).not.toBe(previous);
      expect(hook.getCurrent().timeline?.points.at(-1)?.cpu).toBe(80);
      const nextLanguage = originalLanguage === 'fr' ? 'en' : 'fr';
      await act(async () => { commitPreferredLanguage(nextLanguage); });
      expect(hook.getCurrent().axis[1]).toBe(`${nextLanguage}:machineVitals.range.now`);
    } finally { await hook.unmount(); commitPreferredLanguage(originalLanguage); translate.mockRestore(); relay.mockRestore(); }
  });

  it('bounds custom disk alerts by this Account’s retained volume rather than treating it as unread', async () => {
    const { MachineResourcesPolicyV1Schema } =
      await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
    const fixture = createMachineFixture({
      id: 'm1',
      active: true,
      activeAt: Date.now(),
      isShared: false,
      metadata: {
        ...createMachineFixture().metadata!,
        resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({
          v: 1,
          alerts: { disk: { enabled: true } },
        }),
      },
      daemonState: { resources },
    });
    await seed(fixture);
    const key = {
      serverId: HOME,
      expectedAccountId: 'owner',
      machineId: 'm1',
      view: 'summary' as const,
    };
    boundary.rpc.mockResolvedValue({
      state: 'reporting',
      sample: {
        ...sample(Date.now()),
        disk: {
          reported: true,
          volumes: [
            {
              id: 'root',
              label: 'Root',
              mount: '/',
              totalBytes: 100e9,
              availableBytes: 80e9,
            },
          ],
        },
      },
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    });
    await machineResourceStore.read(key);
    expect(machineResourceStore.getState(key).status).toBe('ready');
    const screen = await renderScreen(
      <MachineAlertsPage
        serverId={HOME}
        machine={fixture}
        machineName="Machine"
      />,
    );
    const selector = screen.root.findByType(DiskThresholdSelect);
    await vi.waitFor(() =>
      expect(selector.props.largestVolumeBytes()).toBe(100e9),
    );
    expect(
      parseCustomDiskThreshold('101 GB', selector.props.largestVolumeBytes()),
    ).toBeNull();
    expect(
      parseCustomDiskThreshold('99 GB', selector.props.largestVolumeBytes()),
    ).not.toBeNull();
  });
  it('is demand on the summary transport while mounted and draws the strip’s three rings', async () => {
    const sampledAt = Date.now();
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: sampledAt,
        daemonStateVersion: 1,
        daemonState: { resources },
      }),
    );
    boundary.rpc.mockResolvedValue({
      state: 'reporting',
      sample: sample(sampledAt),
      series5m: {
        cpu: [{ t: sampledAt, y: 12 }],
        memory: [{ t: sampledAt, y: 45 }],
        networkRx: [],
        networkTx: [],
      },
      attention: { level: 'calm', reasons: [] },
    });
    const screen = await renderVitals('small');
    await act(async () => {
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    });
    await vi.waitFor(() => expect(
      boundary.rpc.mock.calls.some(
        ([call]) =>
          call.method.startsWith('machines.vitals') ||
          call.method.startsWith('daemon.vitals'),
      ),
    ).toBe(true));
    expect(screen.findByTestId('vitals.strip')).toBeTruthy();
    expect(screen.findByTestId('vitals.strip')?.props.accessibilityLabel).toContain('machineVitals.memory.source.estimated');
    expect(screen.findByTestId('vitals.offline')).toBeNull();
    expect(screen.findByTestId('vitals.phrase')).toBeTruthy();
    // One compact row has no room for the phrase above the rings: too narrow to stand beside them, it gives way.
    const narrow = await renderVitals('small', { width: 374, height: 116 });
    await vi.waitFor(() => expect(narrow.findByTestId('vitals.strip')).toBeTruthy());
    expect(narrow.findByTestId('vitals.phrase')).toBeNull();
  });

  it('says an offline machine with nothing read is offline, and asks it nothing', async () => {
    await seed(
      createMachineFixture({
        id: 'm1',
        active: false,
        activeAt: Date.now() - 86_400_000,
        daemonState: { resources },
      }),
    );
    const screen = await renderVitals('medium');
    await act(async () => {
      for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    });
    expect(screen.findByTestId('vitals.offline')).toBeTruthy();
    expect(boundary.rpc).not.toHaveBeenCalled();
  });

  it('lends its offline state to a group header that says it once, and then leaves its own Offline and last seen out (O2)', async () => {
    await seed(createMachineFixture({ id: 'm1', active: false, activeAt: Date.now() - 86_400_000, daemonState: { resources } }));
    const lent: ({ text: string; compactText?: string } | null)[] = [];
    const lend = (state: { text: string; compactText?: string } | null) => { lent.push(state); };
    const settle = async () => { await act(async () => { for (let turn = 0; turn < 4; turn++) await Promise.resolve(); }); };
    // In a group whose header names this machine, the header says "Offline · Last seen …" for every widget in it.
    const grouped = await renderScreen(
      <WidgetFrameBodySubjectStateContext.Provider value={{ lend, saidAbove: true }}>
        <MetaHost><WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
          <MachineVitalsWidget input={{ machine: { serverId: HOME, machineId: 'm1' } }} serverId={HOME} testID="vitals" />
        </WidgetPresentationProvider></MetaHost>
      </WidgetFrameBodySubjectStateContext.Provider>,
    );
    await settle();
    expect(lent.at(-1)?.text).toContain('machines.widgets.body.common.presenceOffline');
    expect(lent.at(-1)?.compactText).toBe('machines.widgets.body.common.offline');
    const groupedText = grouped.getTextContent();
    // No Offline badge in its own frame and no second last-seen sentence in its body.
    expect(groupedText.split(/\s+/)).not.toContain('machines.widgets.body.common.offline');
    expect(groupedText).not.toContain('machines.widgets.body.common.lastSeen');
    expect(groupedText).toContain('machines.widgets.body.common.readingsReturn');
    // LABPARITY-ACCEPT-F fix 3: under a header that already says Offline, the body is one quiet line, not a
    // card-sized empty illustration restating it.
    expect(grouped.findAllByTestId('vitals.offline').some(node => node.props.size === 'line')).toBe(true);
    await grouped.unmount();
    // Anywhere else nothing says it above: the widget keeps its own Offline badge and last-seen line.
    const alone = await renderVitals('medium');
    await settle();
    expect(alone.getTextContent().split(/\s+/)).toContain('machines.widgets.body.common.offline');
    expect(alone.getTextContent()).toContain('machines.widgets.body.common.lastSeen');
    expect(alone.findAllByTestId('vitals.offline').some(node => node.props.size === 'line')).toBe(false);
    await alone.unmount();
  });

  it('keeps an unanswered Vitals read loading, then shows unsupported only after the owner answers', async () => {
    const answer = createDeferred<unknown>();
    boundary.rpc.mockReturnValue(answer.promise);
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: Date.now(),
        daemonStateVersion: 1,
        metadata: null,
        daemonState: {},
      }),
    );
    const screen = await renderVitals('small');
    expect(screen.findByTestId('vitals.loading')).toBeTruthy();
    expect(screen.findByTestId('vitals.notReported')).toBeNull();
    await act(async () => {
      await seed(
        createMachineFixture({
          id: 'm1',
          active: true,
          activeAt: Date.now(),
          daemonStateVersion: 1,
          daemonState: {},
        }),
      );
      await vi.waitFor(() => expect(boundary.rpc).toHaveBeenCalled());
      answer.reject(
        createRpcCallError({
          error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
          errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
        }),
      );
    });
    await vi.waitFor(() =>
      expect(screen.findByTestId('vitals.notReported')).toBeTruthy(),
    );
    expect(screen.findByTestId('vitals.loading')).toBeNull();
  });

  it('shows a failed Vitals read as retryable, not unsupported or still loading', async () => {
    boundary.rpc.mockRejectedValue(new Error('network failed'));
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: Date.now(),
        daemonStateVersion: 1,
        daemonState: {},
      }),
    );
    const screen = await renderVitals('small');
    await vi.waitFor(() =>
      expect(
        machineResourceStore.getState({
          serverId: HOME,
          expectedAccountId: 'owner',
          machineId: 'm1',
          view: 'summary',
        }).status,
      ).toBe('error'),
    );
    expect(screen.findByTestId('vitals.error')).toBeTruthy();
    expect(
      screen.findHostByTestId('vitals.error-details-toggle'),
    ).not.toBeNull();
    await screen.pressByTestIdAsync('vitals.error-details-toggle');
    expect(screen.getTextContent()).toContain('action_failed');
    expect(screen.findByTestId('vitals.notReported')).toBeNull();
    expect(screen.findByTestId('vitals.loading')).toBeNull();
    const metric = await renderScreen(
      <MachineMetricWidget
        input={{ machine: { serverId: HOME, machineId: 'm1' } }}
        serverId={HOME}
        testID="failedMetric"
      />,
    );
    await vi.waitFor(() =>
      expect(metric.findByTestId('failedMetric.error')).toBeTruthy(),
    );
    expect(
      metric.findHostByTestId('failedMetric.error-details-toggle'),
    ).not.toBeNull();
    await metric.pressByTestIdAsync('failedMetric.error-details-toggle');
    expect(metric.getTextContent()).toContain('action_failed');
    expect(metric.findByTestId('failedMetric.strip')).toBeNull();
    boundary.rpc.mockResolvedValue({
      state: 'reporting',
      sample: sample(Date.now()),
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    });
    await screen.pressByTestIdAsync('vitals.error-action');
    await vi.waitFor(() =>
      expect(screen.findByTestId('vitals.strip')).not.toBeNull(),
    );
  });

  it('shows the rail freshness recovery for the same Account-qualified retained summary', async () => {
    const sampledAt = Date.now();
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: sampledAt,
        daemonState: { resources },
      }),
    );
    const key = {
      serverId: HOME,
      expectedAccountId: 'owner',
      machineId: 'm1',
      view: 'summary' as const,
    };
    boundary.rpc.mockResolvedValue({
      state: 'reporting',
      sample: sample(sampledAt),
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    });
    await machineResourceStore.read(key);
    const screen = await renderScreen(
      <MachineSummaryFreshnessLine
        machineKeys={[{ serverId: HOME, machineId: 'm1' }]}
        fallback={null}
      />,
    );
    expect(screen.findByTestId('machines.summary.stale')).toBeNull();
    boundary.rpc.mockRejectedValue(new Error('transport unavailable'));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(sampledAt + 30_000);
    try {
      await act(async () => {
        await machineResourceStore.retry(key);
      });
      expect(
        machineResourceStore.getState(key).snapshot?.sample?.sampledAt,
      ).toBe(sampledAt);
      expect(screen.findByTestId('machines.summary.stale')).not.toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it('gives a page header "Live" while the summaries answer and "As of … · Retry" once they stop', async () => {
    const sampledAt = Date.now();
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: sampledAt,
        daemonState: { resources },
      }),
    );
    const key = {
      serverId: HOME,
      expectedAccountId: 'owner',
      machineId: 'm1',
      view: 'summary' as const,
    };
    boundary.rpc.mockResolvedValue({
      state: 'reporting',
      sample: sample(sampledAt),
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    });
    const keys = [{ serverId: HOME, machineId: 'm1' }];
    const noKeys: readonly { serverId: string; machineId: string }[] = [];
    const none = await renderHook(() => useMachineSummaryFreshnessFacts(noKeys, 'page'));
    expect(none.getCurrent()).toEqual([]);
    const hook = await renderHook(() => useMachineSummaryFreshnessFacts(keys, 'page'));
    // Nothing has answered yet: no claim about freshness.
    expect(hook.getCurrent()).toEqual([]);
    await act(async () => {
      await machineResourceStore.read(key);
    });
    expect(hook.getCurrent().map(fact => fact.testID)).toEqual(['page.live']);
    boundary.rpc.mockRejectedValue(new Error('transport unavailable'));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(sampledAt + 30_000);
    try {
      await act(async () => {
        await machineResourceStore.retry(key);
      });
      expect(hook.getCurrent().map(fact => fact.testID)).toEqual(['page.stale', 'page.retry']);
      const before = boundary.rpc.mock.calls.length;
      await act(async () => {
        hook.getCurrent()[1]!.onPress!();
      });
      await vi.waitFor(() => expect(boundary.rpc.mock.calls.length).toBeGreaterThan(before));
    } finally {
      clock.mockRestore();
    }
  });

  it('stops advertising Live and skips Retry for retained samples when Monitoring is Off', async () => {
    const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
    const serverId = getActiveServerSnapshot().serverId;
    const now = Date.now();
    const machines = ['off', 'monitored'].map(id => createMachineFixture({
      id, active: true, activeAt: now, daemonState: { resources },
    }));
    const scope = { serverId, accountId: 'owner' };
    await publishMachineInventoryForTest(scope, machines);
    const keys = machines.map(({ id }) => ({ serverId, machineId: id }));
    const [off, monitored] = keys.map(key => ({ ...key, expectedAccountId: 'owner', view: 'summary' as const }));
    boundary.rpc.mockResolvedValue({
      state: 'reporting', sample: sample(now), series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    });
    await machineResourceStore.read(off!);
    const onlyKey = keys.slice(0, 1);
    const onlyOff = await renderHook(() => useMachineSummaryFreshnessFacts(onlyKey, 'page'));
    expect(onlyOff.getCurrent().map(fact => fact.testID)).toEqual(['page.live']);
    const machine = storage.getState().machineRecordsByServerId[serverId]!['off']!;
    await act(async () => storage.getState().applyMachines([{ ...machine, metadataVersion: machine.metadataVersion + 1,
      metadata: { ...machine.metadata!,
        resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }),
      },
    }], false, { sourceServerId: serverId, sourceAccountId: 'owner' }));
    expect.soft(onlyOff.getCurrent()).toEqual([]);
    boundary.rpc.mockRejectedValue(new Error('transport unavailable'));
    await machineResourceStore.retry(off!);
    await machineResourceStore.retry(monitored!);
    const fleet = await renderHook(() => useMachineSummaryFreshnessFacts(keys, 'page'));
    boundary.rpc.mockClear();
    await act(async () => { fleet.getCurrent().find(fact => fact.key === 'retry')!.onPress!(); });
    await vi.waitFor(() => expect(boundary.rpc.mock.calls.map(([call]) => call.machineId)).toEqual(['monitored']));
  });

  it('keeps Counts when only a released summary ages and offers Retry when the demanded summary stops', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const sampledAt = Date.now();
    const machines = ['folded', 'visible'].map(id => createMachineFixture({
      id, active: true, activeAt: sampledAt, daemonState: { resources },
    }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    const keys = machines.map(({ id }) => ({ serverId, machineId: id }));
    const [folded, visible] = keys.map(key => ({ ...key, expectedAccountId: 'owner', view: 'summary' as const }));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(sampledAt);
    const watching = new Set<string>();
    boundary.rpc.mockImplementation(async ({ method, machineId, signal }) => {
      if (method === RPC_METHODS.DAEMON_VITALS_WATCH) {
        watching.add(machineId);
        const answer = createDeferred<unknown>();
        signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
        return answer.promise;
      }
      return {
        state: 'reporting', sample: sample(Date.now()),
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        attention: { level: 'calm', reasons: [] },
      };
    });
    const releaseFolded = machineResourceStore.demand(folded!);
    const releaseVisible = machineResourceStore.demand(visible!);
    try {
      await vi.waitFor(() => expect(watching).toEqual(new Set(['folded', 'visible'])));
      const freshness = () => <MachineSummaryFreshnessLine machineKeys={keys} fallback="Counts" />;
      const screen = await renderScreen(freshness());
      expect(screen.getTextContent()).toContain('Counts');

      await act(async () => {
        releaseFolded();
        clock.mockReturnValue(sampledAt + 32_000);
        await machineResourceStore.retry(visible!);
      });
      expect(machineResourceStore.getState(folded!).summary?.sampledAt).toBe(sampledAt);
      expect(machineResourceStore.getState(visible!).summary?.sampledAt).toBe(sampledAt + 32_000);
      expect.soft(screen.getTextContent()).toContain('Counts');
      expect.soft(screen.findByTestId('machines.summary.stale-action')).toBeNull();

      clock.mockReturnValue(sampledAt + 64_000);
      await screen.update(freshness());
      expect(screen.getTextContent()).toContain('surfaceState.asOf');
      boundary.rpc.mockClear();
      await screen.pressByTestIdAsync('machines.summary.stale-action');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Counts'));
      expect(boundary.rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.MACHINES_VITALS_GET)
        .map(([call]) => call.machineId)).toEqual(['visible']);
    } finally {
      releaseFolded();
      releaseVisible();
      clock.mockRestore();
    }
  });

  it.each([2, 20])('offers Retry for a first reading that failed, and asks only that one of %i Machines again', async size => {
    const serverId = getActiveServerSnapshot().serverId;
    const sampledAt = Date.now();
    const machines = Array.from({ length: size }, (_, index) => createMachineFixture({
      id: `first-${size}-${index}`, active: true, activeAt: sampledAt, daemonState: { resources },
    }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    const failing = machines[1]!.id;
    let answers = false;
    boundary.rpc.mockImplementation(async ({ machineId }) => {
      if (machineId === failing && !answers) throw new Error('transport unavailable');
      if (size === 20 && machineId === machines[2]!.id) return { ok: false, errorCode: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED };
      return {
        state: 'reporting', sample: sample(sampledAt),
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        attention: { level: 'calm', reasons: [] },
      };
    });
    const keys = machines.map(({ id }) => ({ serverId, machineId: id }));
    await Promise.all(keys.map(key => machineResourceStore.read({ ...key, expectedAccountId: 'owner', view: 'summary' })));
    const popover = await renderScreen(<MachineSummaryFreshnessLine machineKeys={keys} fallback={null} />);
    const page = await renderHook(() => useMachineSummaryFreshnessFacts(keys, 'page'));
    try {
      expect(page.getCurrent().map(fact => fact.testID)).toEqual(['page.unread', 'page.retry']);
      expect(popover.getTextContent()).toContain('common.unavailable');
      boundary.rpc.mockClear();
      await popover.pressByTestIdAsync('machines.summary.stale-action');
      await vi.waitFor(() => expect(boundary.rpc).toHaveBeenCalled());
      await act(async () => flushHookEffects());
      expect(boundary.rpc.mock.calls.map(([call]) => call.machineId)).toEqual([failing]);
      answers = true;
      await act(async () => { page.getCurrent()[1]!.onPress!(); });
      await vi.waitFor(() => expect(page.getCurrent().map(fact => fact.testID)).toEqual(['page.live']));
      expect(boundary.rpc.mock.calls.map(([call]) => call.machineId)).toEqual([failing, failing]);
      expect(popover.findByTestId('machines.summary.stale')).toBeNull();
    } finally { await page.unmount(); }
  });

  it('reads only the published summary for a freshness change across 400 held Machines', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const sampledAt = Date.now();
    const machines = Array.from({ length: 400 }, (_, index) => createMachineFixture({
      id: `fresh-${index}`, active: true, activeAt: sampledAt, daemonState: { resources },
    }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    const keys = machines.map(({ id }) => ({ serverId, machineId: id }));
    boundary.rpc.mockResolvedValue({
      state: 'reporting', sample: sample(sampledAt),
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    });
    const read = vi.spyOn(machineResourceStore, 'getState');
    const hook = await renderHook((_query: string) => useMachineSummaryFreshnessFacts(keys, 'page'), { initialProps: '' });
    try {
      expect(hook.getCurrent()).toEqual([]);
      read.mockClear();
      for (const query of ['f', 'fr', 'fresh']) await hook.rerender(query);
      expect(read.mock.calls).toHaveLength(0);
      const target = { ...keys[399]!, expectedAccountId: 'owner', view: 'summary' as const };
      await act(async () => machineResourceStore.read(target));
      expect(hook.getCurrent().map(fact => fact.testID)).toEqual(['page.live']);
      expect(new Set(read.mock.calls.map(([key]) => key.machineId))).toEqual(new Set([target.machineId]));
    } finally { read.mockRestore(); await hook.unmount(); }
  });

  it('says a machine is slow to answer after one failed watch and stopped answering once it errors, keeping its values', async () => {
    const relay = await installVitalsRelayBoundary();
    const sampledAt = Date.now();
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: sampledAt,
        daemonState: { resources },
      }),
    );
    const key = {
      serverId: HOME,
      expectedAccountId: 'owner',
      machineId: 'm1',
      view: 'summary' as const,
    };
    let watchFailed = false;
    const parkedWatch = createDeferred<unknown>();
    boundary.rpc.mockImplementation(async ({ method }) => {
      if (method === 'daemon.machines.liveStream.source.admit') return {
        protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' },
      };
      if (method.includes('watch')) {
        if (!watchFailed) {
          watchFailed = true;
          throw new Error('watch unavailable');
        }
        return parkedWatch.promise;
      }
      return {
        state: 'reporting',
        sample: sample(sampledAt),
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        attention: { level: 'calm', reasons: [] },
      };
    });
    await machineResourceStore.read(key);
    const screen = await renderScreen(
      <MachineSummaryFreshnessLine
        machineKeys={[{ serverId: HOME, machineId: 'm1' }]}
        fallback={null}
      />,
    );
    expect(screen.findByTestId('machines.summary.stale')).toBeNull();
    const release = machineResourceStore.demand(key);
    try {
      await act(async () => {
        await vi.waitFor(() =>
          expect(machineResourceStore.getState(key).status).toBe('slow'),
        );
      });
      // The first failed watch keeps every value and says only that the machine is slow.
      expect(machineResourceStore.getState(key).summary).not.toBeNull();
      expect(screen.getTextContent()).toContain('machineSummary.slowReason');
      expectInlineChip(screen);
    } finally {
      release();
      parkedWatch.resolve({ changed: false });
    }
    // A failed read of a still-fresh sample is the same "stopped answering" the age boundary says.
    boundary.rpc.mockRejectedValue(new Error('transport unavailable'));
    await act(async () => {
      await machineResourceStore.retry(key);
    });
    expect(machineResourceStore.getState(key).status).toBe('error');
    expect(machineResourceStore.getState(key).summary).not.toBeNull();
    // Stopped answering reads as the machine page's chip, "As of 10:42 · Retry": it gives way before Retry does.
    expect(screen.getTextContent()).not.toContain('machineSummary.slowReason');
    expect(screen.findByTestId('machines.summary.stale-action')).not.toBeNull();
    expectInlineChip(screen);
    relay.mockRestore();
  });

  it('says a machine on an older Happier does not report, never zero', async () => {
    boundary.rpc.mockRejectedValue(
      createRpcCallError({
        error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
        errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
      }),
    );
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: Date.now(),
        daemonStateVersion: 1,
        daemonState: {},
      }),
    );
    const screen = await renderVitals('small');
    await vi.waitFor(() =>
      expect(screen.findByTestId('vitals.notReported')).toBeTruthy(),
    );
    expect(screen.findByTestId('vitals.notReported')).toBeTruthy();
    expect(screen.findByTestId('vitals.strip')).toBeNull();
  });

  it.each(['full', 'tall', 'large'] as const)(
    'demands overview detail initially for %s size so machines.vitals.get is called once without summary->overview reconfigure',
    async (size) => {
      const sampledAt = Date.now();
      await seed(
        createMachineFixture({
          id: 'm1',
          active: true,
          activeAt: sampledAt,
          daemonStateVersion: 1,
          daemonState: { resources },
        }),
      );
      boundary.rpc.mockImplementation(async ({ method }) => {
        if (method === 'daemon.machines.liveStream.source.admit') {
          return { protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } };
        }
        if (method.includes('watch')) return new Promise(() => {});
        if (method.includes('history')) {
          return { range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 } };
        }
        return {
          state: 'reporting',
          sample: sample(sampledAt),
          series5m: { cpu: [{ t: sampledAt, y: 12 }], memory: [{ t: sampledAt, y: 45 }], networkRx: [], networkTx: [] },
          attention: { level: 'calm', reasons: [] },
        };
      });
      const screen = await renderVitals(size);
      try {
        await vi.waitFor(() => expect(screen.findByTestId('vitals.phrase')).toBeTruthy());
        await flushHookEffects();
        const vitalsGets = boundary.rpc.mock.calls.filter(([call]) => call.method === 'machines.vitals.get');
        expect(vitalsGets).toHaveLength(1);
        expect(vitalsGets[0]![0].payload).toMatchObject({ view: 'overview' });
      } finally {
        await screen.unmount();
      }
    },
  );
});

describe('Machine widget names', () => {
  it('uses the existing generic machine subject while identity is hydrating, never a Loading sentence subject', async () => {
    await seed(
      createMachineFixture({
        id: 'm1',
        metadata: null,
        availability: undefined,
        daemonState: {},
        active: true,
        activeAt: Date.now(),
      }),
    );
    let subject = '';
    function Probe() {
      subject = useMachineWidgetMachine({
        serverId: HOME,
        machineId: 'm1',
      }).name;
      return null;
    }
    const screen = await renderScreen(<Probe />);
    expect(subject).toBe('machines.widgets.body.common.unknownMachine');
    const readable = createMachineFixture({ id: 'm1' });
    const readableMetadata = readable.metadata;
    if (!readableMetadata)
      throw new Error('Fixture must have readable metadata');
    await act(async () =>
      await seed({
        ...readable,
        metadata: { ...readableMetadata, host: 'Readable box' },
      }),
    );
    expect(subject).toBe('Readable box');
    await screen.unmount();
  });
  it('says the same disambiguated name as the Home list when two machines share a host name', async () => {
    const twin = (id: string) =>
      createMachineFixture({
        id,
        active: true,
        activeAt: Date.now(),
        daemonStateVersion: 1,
        daemonState: {},
      });
    storage.setState({
      machineListByServerId: {
        [HOME]: [twin('a1b2c3d4-0000'), twin('e5f6a7b8-0000')],
      },
      machineListStatusByServerId: { [HOME]: 'idle' },
    });
    const names: string[] = [];
    function Probe(props: Readonly<{ machineId: string }>) {
      names.push(
        useMachineWidgetMachine({ serverId: HOME, machineId: props.machineId })
          .name,
      );
      return null;
    }
    const screen = await renderScreen(
      <>
        <Probe machineId="a1b2c3d4-0000" />
        <Probe machineId="e5f6a7b8-0000" />
      </>,
    );
    const [first, second] = names.slice(-2);
    expect(first).not.toEqual(second);
    await screen.unmount();
  });
});

describe('Vitals on an offline machine', () => {
  it('dates the values it still holds and makes no live claim about what the machine is doing', async () => {
    const sampledAt = Date.now();
    const machine = (online: boolean) =>
      createMachineFixture({
        id: 'm1',
        active: online,
        activeAt: online ? sampledAt : sampledAt - 3_600_000,
        daemonStateVersion: 1,
        daemonState: {
          resources: {
            ...resources,
            host: { logicalCores: 18, memoryTotalBytes: 128e9, bootedAt: 1 },
          },
        },
      });
    await seed(machine(true));
    boundary.rpc.mockResolvedValue({
      state: 'reporting',
      sample: sample(sampledAt),
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    });
    const screen = await renderVitals('medium');
    await act(async () => {
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    });
    // Live: the sentence about what the machine is doing is there, and the header says nothing.
    expect(screen.getTextContent()).toContain('machines.widgets.body.vitals.summaryWorking');
    expect(screen.findByTestId('vitals.asOf')).toBeNull();
    // The machine drops offline while this app still holds its last reading.
    await act(async () => {
      await seed(machine(false));
    });
    await act(async () => {
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    });
    expect(screen.findByTestId('vitals.memory')).toBeTruthy();
    expect(screen.findByTestId('vitals.offline')).toBeTruthy();
    expect(screen.findByTestId('vitals.asOf')).toBeTruthy();
    expect(screen.getTextContent()).not.toContain(
      'machines.widgets.body.vitals.summaryWorking',
    );
  });
});

describe('Vitals attention block', () => {
  const attentionResources = {
    ...resources,
    attention: {
      level: 'needs_you',
      reasons: [
        {
          key: 'memory',
          level: 'needs_you',
          since: Date.now() - 60_000,
          metric: 'memory',
          kind: 'memory_pressure',
          pressure: 'critical',
          swapping: true,
        },
      ],
    } satisfies MachinePublishedResourceSummaryV1['attention'],
  };
  async function mountWithAttention(statedAbove: boolean) {
    const sampledAt = Date.now();
    await seed(
      createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: sampledAt,
        daemonStateVersion: 1,
        daemonState: { resources: attentionResources },
      }),
    );
    const { restore } = await installFleetWatchBoundary(sampledAt, attentionResources.attention);
    const statedKeys = new Set(statedAbove ? [JSON.stringify([HOME, 'm1'])] : []);
    const screen = await renderScreen(
      <MachineAttentionStatedAbove keys={statedKeys}>
        <WidgetPresentationProvider
          value={{
            size: 'medium',
            footprint: getWidgetSizeFootprintV1('home', 'medium')!,
          }}
        >
          <MachineVitalsWidget
            input={{ machine: { serverId: HOME, machineId: 'm1' } }}
            serverId={HOME}
            testID="vitals"
          />
        </WidgetPresentationProvider>
      </MachineAttentionStatedAbove>,
    );
    try {
      await vi.waitFor(() => expect(screen.findByTestId('vitals.summary')).not.toBeNull());
      return screen;
    } finally { restore(); }
  }

  it('carries the full attention block and its one action on its own', async () => {
    const screen = await mountWithAttention(false);
    expect(screen.findByTestId('vitals.nextStep')).toBeTruthy();
  });

  it('leads with the resource that needs a look: its figure, what it is, and the reason in tone (Home widgets r5)', async () => {
    const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
    const screen = await mountWithAttention(false);
    const summary = screen.findAllByType(WidgetSummary)[0]?.props;
    expect(summary).toMatchObject({ unit: expect.stringContaining('summaryMemoryFree'), tone: 'warning' });
    expect(summary?.figure).toMatch(/\d/);
    expect(summary?.sentence).toEqual(expect.any(String));
  });

  it('leads a calm machine with how many sessions work on it', async () => {
    const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
    const screen = await mountWithAttention(true);
    const summary = screen.findAllByType(WidgetSummary)[0]?.props;
    expect(summary).toMatchObject({ figure: '0', unit: expect.stringContaining('summaryWorking') });
    expect(summary?.tone).toBeUndefined();
  });

  it('steps back where the page above already names this machine: no repeated sentence, no second button', async () => {
    const screen = await mountWithAttention(true);
    expect(screen.findByTestId('vitals.nextStep')).toBeNull();
    expect(screen.findByTestId('vitals.phrase')).toBeTruthy();
    // The state itself stays on the ring row.
    expect(screen.findByTestId('vitals.memory')).toBeTruthy();
  });

  it.each([
    { view: 'list', multiple: false, filtered: false },
    { view: 'grid', multiple: false, filtered: false },
    { view: 'grid', multiple: true, filtered: false },
    { view: 'grid', multiple: true, filtered: true },
  ] as const)('lets the $view needs-you presentation carry the memory warning once (multiple=$multiple, filtered=$filtered)', async ({ view, multiple, filtered }) => {
    const serverId = getActiveServerSnapshot().serverId;
    const sampledAt = Date.now();
    storage.setState(state => ({ localSettings: { ...state.localSettings, machinesIndexViewV1: view } }));
    const machines = (multiple ? ['m1', 'm2'] : ['m1']).map(id => createMachineFixture({ id, active: true, activeAt: sampledAt,
      metadata: { ...createMachineFixture().metadata!, displayName: id, host: `${id}.local` },
      daemonState: { resources: attentionResources } }));
    if (filtered) machines.push(...Array.from({ length: 7 }, (_, index) => createMachineFixture({ id: `calm-${index}`,
      active: true, activeAt: sampledAt, daemonState: { resources } })));
    storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
    boundary.rpc.mockResolvedValue({ state: 'reporting', sample: sample(sampledAt),
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: attentionResources.attention });
    // DOM geometry is the boundary: the page's real viewport owner admits its visible dashboard bodies.
    const contentNode = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 1600 }) };
    const widgetNodes = new Map<string, typeof contentNode>();
    const screen = await renderScreen(<AllMachinesIndex />, { createNodeMock: element => {
      if (element.type === 'ScrollView') return { getInnerViewNode: () => contentNode };
      const id = element.props.testID;
      if (typeof id === 'string' && id.startsWith('machines.dashboard.widget.')) {
        const node = widgetNodes.get(id) ?? { getBoundingClientRect: () => ({ left: 0, top: 100, width: 600, height: 220 }) };
        widgetNodes.set(id, node);
        return node;
      }
      return null;
    } });
    await act(async () => invokeTestInstanceHandler(screen.findHostByTestId('machines.index.collection:stage'), 'onLayout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
    }));
    await vi.waitFor(() => expect(screen.findAllByType(MachineVitalsWidget).length).toBeGreaterThan(0));
    if (filtered) {
      await act(async () => screen.findAll(node => node.props.testID === 'machines.index.search:toggle' && typeof node.props.onPress === 'function')[0]!.props.onPress());
      const search = screen.findAll(node => node.props.testID === 'machines.index.search' && typeof node.props.onChangeText === 'function')[0]!;
      await act(async () => search.props.onChangeText('m2'));
      expect(screen.findByTestId(`machines.index.row.machine:${serverId}:m1`)).toBeNull();
    }
    if (view === 'grid') {
      for (const id of filtered ? ['m2'] : multiple ? ['m1', 'm2'] : ['m1']) {
        const rowId = `machines.index.row.machine:${serverId}:${id}`;
        // The card's one status line leads with the reason as a sentence (lab `rm` FC); its name says the word.
        const status = screen.findByTestId(`machines.index.card.machine:${serverId}:${id}.status`);
        expect.soft(status).not.toBeNull();
        expect.soft(findTestInstanceByTypeContainingText(status!, 'Text', 'machineAttention.machine.lead')).toBeDefined();
        expect.soft(screen.findByTestId(rowId)!.props.accessibilityLabel).toContain('machineAttention.words.memoryCritical');
      }
    } else expect(screen.getTextContent()).toContain('machineAttention.words.memoryCritical');
    const header = screen.findByTestId('machines.index.header')!;
    expect(findTestInstanceByTypeContainingText(header, 'Text', 'machineAttention.phrases.memoryCritical')).toBeUndefined();
    expect(findTestInstanceByTypeContainingText(header, 'Text', 'machineAttention.fleet.count')).toBeUndefined();
    const nextSteps = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith('.nextStep'));
    if (filtered) expect(nextSteps.length).toBeGreaterThan(0);
    else expect(nextSteps).toHaveLength(0);
  });
});

describe('Machines widget presentation', () => {
  it('uses the stopped guest’s native presence word in the fleet summary', async () => {
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { describeMachineRuntimePresence } = await import('@/utils/sessions/machinePresenceLine');
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    const guest = createMachineFixture({ id: 'guest', active: false, activeAt: at - 86_400_000,
      managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createMachineFixture({ id: 'controller', active: true, activeAt: at }), guest,
    ]);
    const presence = describeMachineRuntimePresence(guest, at, null, { serverId, accountId: 'owner' });
    expect(presence.nativeWord).toBe('managedPower.asleep');
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
      <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>);
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(presence.nativeWord));
      expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.oneOffline');
    } finally { await screen.unmount(); }
  });

  it('says what the only computer still needs while it is not running, and invites a second once it runs', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const scope = { serverId, accountId: 'owner' };
    const at = Date.now();
    const fresh = createMachineFixture({ id: 'first', active: false, activeAt: at - 86_400_000, daemonState: null, daemonStateVersion: 0 });
    await publishMachineInventoryForTest(scope, [fresh]);
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
      <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="only-fleet" />
    </WidgetPresentationProvider>);
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('sessionGettingStarted.title.oneMoreStep'));
      expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.oneMachineTitle');
      expect(screen.findByTestId('only-fleet.empty.action')).toBeTruthy();
      await act(async () => { await publishMachineInventoryForTest(scope, [{ ...fresh, active: true, activeAt: at, daemonStateVersion: 1 }]); });
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('machines.widgets.body.fleet.oneMachineTitle'));
    } finally { await screen.unmount(); }
  });

  it('opens the enrolled computer’s service controls from Fleet', async () => {
    const { router } = await import('expo-router');
    const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
    const { publishLocalDaemonStatus, readLocalDaemonSharedState } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
    const runner = getSystemTasksRunner();
    const previous = readLocalDaemonSharedState(runner).status;
    const serverId = getActiveServerSnapshot().serverId;
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createMachineFixture({ id: 'local-stopped', active: false, activeAt: 0, daemonStateVersion: 3 }),
    ]);
    publishLocalDaemonStatus(runner, { machineId: 'local-stopped', serviceInstalled: true, daemonRunning: false });
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
      <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>);
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('setupOnboarding.openSetupAction'));
      await screen.pressByTestIdAsync('fleet.empty.action');
      expect(router.push).toHaveBeenLastCalledWith('/settings/machines/this-computer');
    } finally {
      await screen.unmount();
      publishLocalDaemonStatus(runner, previous);
    }
  });

  it('updates the folded singleton name, native status and locale while Fleet stays mounted', async () => {
    const text = await import('@/text');
    const real = await import('@/text/i18n');
    const { getPreferredLanguage, commitPreferredLanguage } = await import('@/text/preferredLanguage');
    const locale = getPreferredLanguage();
    const translate = vi.spyOn(text, 't').mockImplementation(real.t);
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    const scope = { serverId, accountId: 'owner' };
    const offline = createMachineFixture({
      id: 'guest', active: false, activeAt: at - 86_400_000,
      metadata: { ...createMachineFixture().metadata!, displayName: 'Studio', host: 'guest' },
    });
    await real.preloadTranslations('fr');
    commitPreferredLanguage('en');
    await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'controller', active: true, activeAt: at }), offline]);
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
      <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="singleton-fleet" />
    </WidgetPresentationProvider>);
    const receipt = (row: typeof offline) => act(async () => {
      storage.getState().applyMachines([row], false, { sourceServerId: serverId, sourceAccountId: 'owner' });
    });
    const offlineText = (name: string) => real.t('machines.widgets.body.fleet.oneOffline', { machine: name });
    try {
      expect(screen.getTextContent()).toContain(offlineText('Studio'));
      const renamed = { ...offline, metadataVersion: offline.metadataVersion + 1,
        metadata: { ...offline.metadata!, displayName: 'Lab' } };
      await receipt(renamed);
      expect(screen.getTextContent()).toContain(offlineText('Lab'));
      const english = offlineText('Lab');
      await act(async () => commitPreferredLanguage('fr'));
      const french = offlineText('Lab');
      expect(french).not.toBe(english);
      expect(screen.getTextContent()).toContain(french);
      await receipt({ ...renamed, managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } });
      expect(screen.getTextContent()).toContain(`Lab · ${real.t('managedPower.asleep')}`);
      expect(screen.getTextContent()).not.toContain(french);
      const stopping = createMachineFixture({
        id: 'relay', active: false, activeAt: at - 86_400_000,
        metadata: { ...createMachineFixture().metadata!, displayName: 'Relay', host: 'relay' },
        managedInputRuntime: { nativeReady: false, wakeState: null, state: 'stopping' },
      });
      await receipt(stopping);
      expect(screen.getTextContent()).toContain(`Lab · ${real.t('managedPower.asleep')}`);
      expect(screen.getTextContent()).toContain(`Relay · ${real.t('managedPower.stopPending')}`);
      await receipt({ ...stopping, active: true, activeAt: at, managedInputRuntime: null });
      expect(screen.getTextContent()).not.toContain(real.t('managedPower.stopPending'));
    } finally {
      await screen.unmount();
      commitPreferredLanguage(locale);
      translate.mockRestore();
    }
  });

  it.each(['small', 'medium'] as const)('leads the %s fleet with how many machines are online, over its rows', async size => {
    const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
    const { t } = await import('@/text');
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createMachineFixture({ id: 'studio', active: true, activeAt: at }),
      createMachineFixture({ id: 'build', active: true, activeAt: at }),
      createMachineFixture({ id: 'cabin', active: false, activeAt: at - 86_400_000 }),
    ]);
    storage.getState().markMachineListSettled(serverId);
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
      <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>);
    try {
      await vi.waitFor(() => expect(screen.findAllByType(WidgetSummary)[0]?.props).toMatchObject({
        figure: t('machines.widgets.body.fleet.summaryOf', { online: 2, total: 3 }),
        unit: t('machines.widgets.body.fleet.summaryUnit', { count: 3 }),
      }));
      expect(screen.findByTestId(size === 'small' ? 'fleet.strip.studio' : 'fleet.machine.studio')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('names Small’s machines in one strip, the one that needs a look first and offline last, folding what does not fit into "N more"', async () => {
    const { router } = await import('expo-router');
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    const named = (id: string, active: boolean, attention = false) => createMachineFixture({
      id, active, activeAt: active ? at : at - 86_400_000, presenceProtocolVersion: 1, daemonStateVersion: 1,
      metadata: { ...createMachineFixture().metadata!, displayName: id, host: id },
      daemonState: attention ? { resources: { ...resources, attention: { level: 'needs_you', reasons: [{
        key: 'memory', level: 'needs_you', since: at - 1000, metric: 'memory',
        kind: 'memory_pressure', pressure: 'critical', swapping: true,
      }] } } } : undefined,
    });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
      [named('studio', true), named('build', true, true), named('cabin', true), named('air', false)]);
    storage.getState().markMachineListSettled(serverId);
    const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
    const demand = vi.spyOn(machineResourceStore, 'demand');
    const draw = (width: number) => <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')!,
      geometry: { width, height: 120 } }}>
      <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>;
    const screen = await renderScreen(draw(1000));
    const strip = () => screen.findAll(node => typeof node.type === 'string'
      && /^fleet\.strip\.[a-z]+$/.test(String(node.props.testID))).map(node => String(node.props.testID).split('.').at(-1));
    try {
      await vi.waitFor(() => expect(strip()).toEqual(['build', 'cabin', 'studio', 'air']));
      // The offline machine is a ring, every present one a filled dot.
      const hollow = (id: string) => screen.findAll(node => node.props.testID === `fleet.strip.${id}`)[0]
        ?.findAll(node => typeof node.props.hollow === 'boolean')[0]?.props.hollow;
      expect(hollow('air')).toBe(true);
      expect(hollow('cabin')).toBe(false);
      expect(screen.findByTestId('fleet.more')).toBeNull();
      expect(screen.findByTestId('fleet.machine.build')).toBeNull();
      expect(demand).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync('fleet.strip.cabin');
      expect(router.push).toHaveBeenLastCalledWith(expect.stringContaining('cabin'));
      await screen.update(draw(320));
      expect(strip()[0]).toBe('build');
      expect(strip().length).toBeLessThan(4);
      expect(screen.findByTestId('fleet.more')).not.toBeNull();
      expect(screen.getTextContent()).toContain('homeWidgets.yourHomeMore');
    } finally { demand.mockRestore(); await screen.unmount(); }
  });

  it.each(['medium', 'large'] as const)('parks the local Machine ID while hidden in the %s fleet', async size => {
    const serverId = getActiveServerSnapshot().serverId;
    const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
    const daemon = await import('@/components/settings/machines/localControl/localDaemonSharedState');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const { Icon } = await import('@/components/ui/icons/Icon');
    const machines = ['linux-box', 'peer'].map(id => createMachineFixture({
      id, active: true, activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!, platform: 'linux' },
    }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    let listeners = 0;
    let commits = 0;
    const subscribe = daemon.subscribeLocalDaemonSharedState;
    const subscription = vi.spyOn(daemon, 'subscribeLocalDaemonSharedState').mockImplementation((...args) => {
      const release = subscribe(...args);
      listeners += 1;
      return () => { listeners -= 1; release(); };
    });
    const runner = getSystemTasksRunner();
    const previous = daemon.readLocalDaemonSharedState(runner).status;
    daemon.publishLocalDaemonStatus(runner, { machineId: machines[0]!.id });
    const widget = <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
      <React.Profiler id="retained-fleet" onRender={() => { commits += 1; }}>
        <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
      </React.Profiler>
    </WidgetPresentationProvider>;
    const draw = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>{widget}</PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(draw(true));
    try {
      const expectGlyph = (machineId: string, name: string) => {
        const row = screen.findByTestId(`fleet.${size === 'large' ? 'card' : 'machine'}.${machineId}`);
        expect(row?.findAll(node => node.type === Icon && node.props.name === name).length).toBeGreaterThan(0);
      };
      await vi.waitFor(() => {
        expectGlyph(machines[0]!.id, 'laptop');
        expectGlyph(machines[1]!.id, 'hard-drives');
      });
      expect(listeners).toBeGreaterThan(0);
      await screen.update(draw(false));
      const hiddenCommits = commits;
      await act(async () => daemon.publishLocalDaemonStatus(runner, { machineId: machines[1]!.id }));
      expect({ listeners, commits: commits - hiddenCommits }).toEqual({ listeners: 0, commits: 0 });
      expectGlyph(machines[0]!.id, 'laptop');
      await screen.update(draw(true));
      expectGlyph(machines[0]!.id, 'hard-drives');
      expectGlyph(machines[1]!.id, 'laptop');
    } finally {
      await screen.unmount();
      subscription.mockRestore();
      daemon.publishLocalDaemonStatus(runner, previous);
    }
  });

  it('with no machine yet, its empty state is the ways to add one, each opening the one Add chooser at that way (58d AF1)', async () => {
    const { router } = await import('expo-router');
    const serverId = getActiveServerSnapshot().serverId;
    storage.getState().applyMachines([], true, { sourceServerId: serverId });
    storage.getState().markMachineListSettled(serverId);
    boundary.rpc.mockClear();
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')! }}>
      <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>);
    expect(screen.getTextContent()).toContain('machines.widgets.body.fleet.firstRun.title');
    expect(screen.findByTestId('fleet.way.create')).not.toBeNull();
    expect(screen.findByTestId('fleet.way.ssh')).not.toBeNull();
    expect(screen.findByTestId('fleet.way.computer')).not.toBeNull();
    vi.mocked(router.push).mockClear();
    await screen.pressByTestIdAsync('fleet.way.create');
    expect(router.push).toHaveBeenLastCalledWith(`/settings/machines/add?path=create&serverId=${serverId}`);
    await screen.pressByTestIdAsync('fleet.way.ssh');
    expect(router.push).toHaveBeenLastCalledWith(`/settings/machines/add?path=ssh&serverId=${serverId}`);
    // Nothing on an empty fleet asks a machine.
    expect(boundary.rpc).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('opens the large fleet shared card while keeping live metric content and its offline peer', async () => {
    const { router } = await import('expo-router');
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    storage.getState().applyMachines([
      createMachineFixture({ id: 'edge', active: true, activeAt: at, daemonStateVersion: 1, daemonState: { resources } }),
      createMachineFixture({ id: 'studio', active: false, activeAt: at - 86_400_000 }),
    ], true, { sourceServerId: serverId });
    boundary.rpc.mockResolvedValue({ state: 'reporting', sample: sample(at), series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: resources.attention });
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'large', footprint: getWidgetSizeFootprintV1('home', 'large')! }}>
      <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('12%'));
    expect(screen.findByTestId('fleet.card.studio')).not.toBeNull();
    expect(screen.getTextContent()).toContain('machines.widgets.body.common.offline');
    vi.mocked(router.push).mockClear();
    await screen.pressByTestIdAsync('fleet.card.edge:open');
    expect(router.push).toHaveBeenCalledOnce();
    expect(router.push).toHaveBeenLastCalledWith(`/settings/machines/edge?serverId=${encodeURIComponent(serverId)}`);
    expect(screen.getTextContent()).toContain('12%');
    await screen.unmount();
  });

  it('keeps the Machines index Update target independent while its shared card retains the unsupported metric explanation', async () => {
    const { MachinesDoorProvider } = await import('@/components/machines/page/machinesDoor');
    const { router } = await import('expo-router');
    const serverId = getActiveServerSnapshot().serverId;
    storage.setState(state => ({ localSettings: { ...state.localSettings, machinesIndexViewV1: 'grid', uiMachineSummaryMetrics: ['cpu'] } }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({ id: 'older', active: true, activeAt: Date.now(), daemonState: {} })]);
    boundary.rpc.mockRejectedValue(createRpcCallError({ error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }));
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    // The rail door on a wide screen with the machine list column showing beside the index.
    const screen = await renderScreen(<AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
        <MachinesDoorProvider door="rail"><AllMachinesIndex /></MachinesDoorProvider>
    </AppShellColumnContext.Provider>, { createNodeMock: element => {
      // The sole card is visible; real viewport demand waits for its DOM geometry.
      const node = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }) };
      if (element.type === 'ScrollView') return { getInnerViewNode: () => node };
      if (element.type === 'View') return node;
      return null;
    } });
    await act(async () => invokeTestInstanceHandler(screen.findHostByTestId('machines.index.collection:stage'), 'onLayout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
    }));
    const update = `machines.index.card.machine:${serverId}:older.update`;
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('machineSummary.updateToSee'));
    expect(screen.findByTestId(update)).not.toBeNull();
    vi.mocked(router.push).mockClear();
    await screen.pressByTestIdAsync(update);
    expect(router.push).toHaveBeenCalledOnce();
    expect(router.push).toHaveBeenLastCalledWith('/settings/updates');
    expect(screen.getTextContent()).toContain('machineSummary.updateToSee');
    await screen.unmount();
  });

  it('says offline machines in one quiet line at Medium and Full, so a long offline list never overflows the card', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const offline = ['old-a', 'old-b', 'old-c'].map((id) => createMachineFixture({ id, active: false, activeAt: Date.now() - 86_400_000 }));
    const machines = [createMachineFixture({ id: 'edge', active: true, activeAt: Date.now() }), ...offline];
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    for (const size of ['medium', 'full'] as const) {
      const screen = await renderScreen(<WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
        <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
      </WidgetPresentationProvider>);
      expect(screen.findByTestId('fleet.machine.edge')).not.toBeNull();
      for (const machine of offline) expect(screen.findByTestId(`fleet.machine.${machine.id}`)).toBeNull();
      expect(screen.findByTestId('fleet.rest')).not.toBeNull();
      expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.offlineGroup');
      await screen.unmount();
    }
  });

  it('holds alphabetical Fleet order when one of 400 Machines goes offline', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const accountId = 'owner';
    const fleet = Array.from({ length: 400 }, (_, index) => {
      const id = `order-${String(index).padStart(3, '0')}`;
      return createMachineFixture({ id, active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
        metadata: { ...createMachineFixture().metadata!, displayName: id, host: id } });
    });
    await publishMachineInventoryForTest({ serverId, accountId }, fleet);
    const hook = await renderHook(() => useMachineFleetModel(serverId));
    const compares = vi.spyOn(String.prototype, 'localeCompare');
    try {
      expect(hook.getCurrent().fleet[0]?.name).toBe('order-000');
      await act(async () => storage.getState().applyMachineActivityUpdates(
        [{ id: 'order-000', active: false, activeAt: Date.now() + 1 }], { sourceServerId: serverId, sourceAccountId: accountId }));
      expect(hook.getCurrent().fleet[0]?.name).toBe('order-001');
      expect(hook.getCurrent().fleet.at(-1)?.name).toBe('order-000');
      expect(compares.mock.calls.filter(([name]) => /^order-\d{3}$/.test(name))).toHaveLength(0);
    } finally { compares.mockRestore(); await hook.unmount(); }
  });

  it('updates one Fleet row and deadline for a pushed presence change among 400 Machines', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const accountId = 'owner';
    const fixture = Array.from({ length: 400 }, (_, index) => createMachineFixture({
      id: `fleet-${index}`, active: true, activeAt: Date.now(), presenceProtocolVersion: 1, daemonState: { resources },
    }));
    await publishMachineInventoryForTest({ serverId, accountId }, fixture);
    const reachability = await import('@/sync/domains/machines/reachability/machineReachability');
    const machineUtils = await import('@/utils/sessions/machineUtils');
    const facts = vi.spyOn(reachability, 'resolveMachineFleetPresence');
    const deadlines = vi.spyOn(machineUtils, 'readMachineStatusNextRefreshAtMs');
    const hook = await renderHook(() => useMachineFleetModel(serverId));
    try {
      const before = hook.getCurrent().fleet;
      expect(before).toHaveLength(400);
      facts.mockClear(); deadlines.mockClear();
      await act(async () => storage.getState().applyMachineActivityUpdates(
        [{ id: 'fleet-399', active: false, activeAt: Date.now() + 1 }], { sourceServerId: serverId, sourceAccountId: accountId }));
      const after = hook.getCurrent().fleet;
      const previous = new Map(before.map(row => [row.key, row]));
      expect({
        facts: facts.mock.calls.length,
        changed: after.filter(row => row !== previous.get(row.key)).length,
        deadlineRows: [...new Set(deadlines.mock.calls.map(([row]) => 'id' in row ? row.id : null))].sort().slice(0, 3),
      }).toEqual({ facts: 1, changed: 1, deadlineRows: ['fleet-399'] });
      expect(after.at(-1)).toMatchObject({ machine: { id: 'fleet-399' }, online: false });
      facts.mockClear();
      const different = { serverId, accountId, machineId: 'fleet-398' };
      await act(async () => reachability.recordMachineRequestFailed({ ...different, observedAtMs: Date.now() + 1 }));
      expect(facts.mock.calls.map(([, machine]) => machine.id)).toEqual([different.machineId]);
      expect(hook.getCurrent().fleet.find(row => row.machine.id === different.machineId)?.online).toBe(false);
      const beforeContent = hook.getCurrent().fleet;
      facts.mockClear();
      const current = storage.getState().machineRecordsByServerId[serverId]!['fleet-397']!;
      await act(async () => storage.getState().applyMachines([{
        ...current, daemonStateVersion: current.daemonStateVersion + 1, daemonState: { resources },
      }], false, { sourceServerId: serverId }));
      expect(hook.getCurrent().fleet).toBe(beforeContent);
      expect(facts.mock.calls.map(([, machine]) => machine.id)).toEqual(['fleet-397']);
    } finally { await hook.unmount(); facts.mockRestore(); deadlines.mockRestore(); }
  });

  it.each([2, 20])('keeps no reader for any of %i computers while hidden, and shows the current ones when seen again', async count => {
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const machineActivity = await import('@/sync/domains/machines/machineActivity');
    const storagePaths = await import('@/sync/domains/state/storageSubscriptions');
    const serverId = getActiveServerSnapshot().serverId;
    const publish = (name: string) => publishMachineInventoryForTest({ serverId, accountId: 'owner' }, Array.from({ length: count }, (_, index) =>
      createMachineFixture({ id: `hidden-${index}`, active: index < count - 1, activeAt: Date.now(), presenceProtocolVersion: 1,
        metadata: { ...createMachineFixture().metadata!, displayName: `${name}${index}`, host: `${name}${index}` } })));
    // The last one is away: its row follows when it was last seen.
    await publish('Mac');
    const live = { clocks: 0, rosters: 0 };
    const hold = (key: keyof typeof live, release: () => void) => {
      let open = true;
      live[key] += 1;
      return () => { if (open) { open = false; live[key] -= 1; } release(); };
    };
    const follow = machineActivity.subscribeMachineActivity;
    const clocks = vi.spyOn(machineActivity, 'subscribeMachineActivity').mockImplementation((...args) => hold('clocks', follow(...args)));
    const register = storagePaths.subscribeStoragePaths;
    const rosters = vi.spyOn(storagePaths, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
      const release = register(paths, listener);
      return paths.some(path => /^machine(s$|ListByServerId|RecordsByServerId|Presence)/.test(String(path[1]))) ? hold('rosters', release) : release;
    });
    let renders = 0;
    const page = (shown: boolean) => <PluginSurfaceFocusEligibilityProvider active={shown}>
      <WidgetPresentationProvider value={{ size: 'tall', footprint: getWidgetSizeFootprintV1('home', 'tall')! }}>
        <React.Profiler id="fleet" onRender={() => { renders += 1; }}>
          <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="hidden" />
        </React.Profiler>
      </WidgetPresentationProvider>
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(page(true));
    try {
      const shown = screen.getTextContent();
      expect(shown).toContain('Mac0');
      expect(live.clocks).toBeGreaterThanOrEqual(count);
      expect(live.rosters).toBeGreaterThan(0);

      await screen.update(page(false));
      expect(live).toEqual({ clocks: 0, rosters: 0 });
      expect(screen.getTextContent()).toBe(shown);
      const hiddenRenders = renders;
      await act(async () => publish('New'));
      expect(renders).toBe(hiddenRenders);

      await screen.update(page(true));
      expect(screen.getTextContent()).toContain('New0');
      expect(live.clocks).toBeGreaterThanOrEqual(count);
    } finally { await screen.unmount(); clocks.mockRestore(); rosters.mockRestore(); }
  });

  it('does not resolve live demand for a 40-Machine Fleet with no metrics', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machines = Array.from({ length: 40 }, (_, index) => createMachineFixture({
      id: `no-metrics-${index}`, active: true, activeAt: Date.now(), daemonStateVersion: 1, daemonState: { resources },
    }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    const demand = vi.spyOn(machineResourceStore, 'demand');
    const widget = (metrics: readonly string[]) => <WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
      <MachineFleetWidget input={{ metrics }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>;
    const screen = await renderScreen(widget([]));
    const requested = () => new Set(demand.mock.calls.map(([key]) => key.machineId)
      .filter(id => id.startsWith('no-metrics-'))).size;
    try {
      expect(screen.findByTestId('fleet.machine.no-metrics-0')).not.toBeNull();
      expect(requested()).toBe(0);
      await screen.update(widget(['cpu']));
      await vi.waitFor(() => expect(requested()).toBe(40));
    } finally { demand.mockRestore(); await screen.unmount(); }
  });

  it('builds only near Large Fleet cards and holds unchanged card renders through one reason publication', async () => {
    const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
    const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
    const { router } = await import('expo-router');
    const working = await import('@/components/machines/work/machineWorkingCounts');
    const renderCard = vi.spyOn(working, 'useMachineWorkingCount');
    const remoteUpdates = await import('@/updates/items/buildMachineUpdateItems');
    const updates = await import('@/updates/machineUpdateRuns');
    const { buildUpdateItemId } = await import('@/updates/items/updateItem');
    const prepareUpdate = vi.spyOn(remoteUpdates, 'buildRemoteCliUpdateItem');
    const prepareNames = vi.spyOn(await import('@/utils/sessions/machineDisplayNames'), 'resolveMachineDisplayNames');
    const observe = vi.spyOn(machineResourceStore, 'observe');
    const at = Date.now();
    const serverId = getActiveServerSnapshot().serverId;
    const fleet = Array.from({ length: 400 }, (_, index) => {
      const id = `window-${String(index).padStart(3, '0')}`;
      return createMachineFixture({ id, active: true, activeAt: at, daemonStateVersion: 1,
        metadata: { ...createMachineFixture().metadata!, displayName: id, host: id, ...((index === 399 || index === 398) ? { happyCliVersion: index === 399 ? '2.0.0' : '1.0.0', cliUpdate: {
          currentVersion: index === 399 ? '2.0.0' : '1.0.0', latestVersion: '2.0.0', channel: 'stable', installSource: 'managed',
          canUpdateRemotely: true, updateCommand: null, lastUpdate: null,
        } } : {}) },
        daemonState: { resources } });
    });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, fleet);
    const { watches, restore } = await installFleetWatchBoundary(at);
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } = await import('@/components/ui/lists/pageRowMetrics');
    const { MACHINE_CARD_METRICS_HEIGHT_PX } = await import('@/components/machines/index/MachineCardBody');
    const { CARD_GRID } = await import('@/components/ui/cardGrid/cardGridMetrics');
    const lineHeight = PAGE_ROW_TOUCH_MIN_HEIGHT_PX + MACHINE_CARD_METRICS_HEIGHT_PX + CARD_GRID.gapPx;
    let shellCallbacks = 0;
    let rectReads = 0;
    const shellNodes = new Map<string, EventTarget>();
    class Shell extends EventTarget {
      contains() { return false; }
      getBoundingClientRect() {
        rectReads++;
        return { left: 0, top: 0, width: 1400, height: 40_000 };
      }
    }
    const origin = new Shell();
    const tracker = createNearViewportTracker({ initialViewportHeight: 420, quantum: 44, overscan: false,
      readContentNode: () => origin });
    vi.stubGlobal('HTMLElement', Shell);
    vi.stubGlobal('Node', EventTarget);
    const tracked = { ...tracker,
      subscribe: (listener: () => void) => tracker.subscribe(() => { shellCallbacks++; listener(); }),
    };
    const widget = (shown: boolean) => <PluginSurfaceFocusEligibilityProvider active={shown}>
      <PluginUiScrollActivityProvider tracker={tracked}>
        <WidgetPresentationProvider value={{ size: 'large', footprint: getWidgetSizeFootprintV1('home', 'large')! }}>
          <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fleet" />
        </WidgetPresentationProvider>
      </PluginUiScrollActivityProvider>
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(widget(true), { createNodeMock: element => {
      if (element.props.testID === 'fleet.window.cards') return new Shell();
      const id = /^fleet\.card-window\.(window-\d+)$/.exec(String(element.props.testID))?.[1];
      if (!id) return null;
      const shell = new Shell();
      shellNodes.set(id, shell);
      return shell;
    } });
    const mounted = () => [...new Set(screen.findAll(node => typeof node.props.testID === 'string'
      && /^fleet\.card\.window-\d+:open$/.test(node.props.testID)).map(node => node.props.testID))];
    try {
      expect(screen.findByTestId('fleet.card.window-000:open')).not.toBeNull();
      expect(mounted().length).toBeLessThan(30);
      await vi.waitFor(() => expect(watches.size).toBeGreaterThan(0));
      expect(watches.size).toBeLessThan(30);
      const initialSummaryReads = boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get').length;
      expect(initialSummaryReads).toBeGreaterThan(0);
      expect(initialSummaryReads).toBeLessThan(30);
      console.info('R26 Large cold open', JSON.stringify({ frames: mounted().length, snapshots: initialSummaryReads, watches: watches.size }));
      expect(screen.findByTestId('fleet.card-window.window-399')).toBeNull();
      expect(screen.findByTestId('fleet.card.window-399:open')).toBeNull();
      renderCard.mockClear(); observe.mockClear();
      const first = storage.getState().machineRecordsByServerId[serverId]!['window-000']!;
      await act(async () => storage.getState().applyMachines([{ ...first,
        daemonStateVersion: first.daemonStateVersion + 1,
        daemonState: { resources: { ...resources, attention: { level: 'needs_you', reasons: [{
          key: 'memory', level: 'needs_you', since: at - 60_000, metric: 'memory',
          kind: 'memory_pressure', pressure: 'critical', swapping: true,
        }] } } },
      }], false, { sourceServerId: serverId, sourceAccountId: 'owner' }));
      expect(renderCard.mock.calls.filter(([target]) => target.machineId !== first.id)).toHaveLength(0);
      expect(observe.mock.calls.filter(([target]) => target.machineId !== first.id)).toHaveLength(0);

      const scope = { serverId, accountId: 'owner' };
      const target = storage.getState().machineRecordsByServerId[serverId]!['window-399']!;
      prepareNames.mockClear();
      await act(async () => storage.getState().applyMachines([{ ...target, metadataVersion: target.metadataVersion + 1,
        metadata: { ...target.metadata!, happyCliVersion: '1.0.0', cliUpdate: { ...target.metadata!.cliUpdate!, currentVersion: '1.0.0' } },
      }], false, { sourceServerId: serverId, sourceAccountId: scope.accountId }));
      const rowPreparations = prepareNames.mock.calls.reduce((count, [rows]) => count + rows.length, 0);
      expect.soft(rowPreparations, 'unchanged-position CLI version row preparations').toBe(0);

      const finish = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
      const startUpdate = (machineId: string) => {
        const subject = { kind: 'happier-cli' } as const;
        finish.set(machineId, createDeferred<unknown>());
        // The Updates Action owns dispatch; this boundary holds its reply while the real run observer publishes.
        return updates.observeRemoteCliUpdate(scope, buildUpdateItemId(machineId, subject), machineId, '', async () => {
          await finish.get(machineId)!.promise;
          throw new Error('Remote update refused');
        }).catch(() => undefined);
      };
      prepareUpdate.mockClear();
      let offscreenRun!: ReturnType<typeof startUpdate>;
      await act(async () => { offscreenRun = startUpdate('window-398'); });
      expect.soft(prepareUpdate.mock.calls.map(([fact]) => fact.machineId), 'offscreen run facts builds').toEqual([]);

      shellCallbacks = 0;
      rectReads = 0;
      await act(async () => {
        invokeTestInstanceHandler(screen.findHostByTestId('fleet.cards'), 'onLayout', {
          nativeEvent: { layout: { width: 1400, height: 40_000, x: 0, y: 0 } },
        });
      });
      await act(async () => tracker.onContentSizeChange(1400, 134 * lineHeight));
      console.info('R26 column reflow', JSON.stringify({ shellCallbacks, rectReads }));
      expect(shellCallbacks).toBeLessThan(12);
      expect(rectReads).toBeGreaterThan(0);
      expect(rectReads).toBeLessThan(6);
      const scrollTo = async (y: number) => act(async () => tracker.onScroll({
        nativeEvent: { contentOffset: { x: 0, y }, layoutMeasurement: { width: 1400, height: 420 },
          contentSize: { width: 1400, height: 40_000 } },
      } as Parameters<typeof tracker.onScroll>[0]));
      const visibleBeforeScroll = [...watches.values()].filter(watch => !watch.aborted);
      const readsBeforeScroll = boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get').length;
      await scrollTo(133 * lineHeight);
      expect(screen.findByTestId('fleet.card.window-398:open')).not.toBeNull();
      expect(screen.findByTestId('fleet.card.window-398.update')).toBeNull();
      prepareUpdate.mockClear();
      await act(async () => {
        finish.get('window-398')!.resolve({ error: 'method-not-found' });
        await offscreenRun;
      });
      expect.soft(prepareUpdate.mock.calls.map(([fact]) => fact.machineId), 'settled offscreen-origin run facts builds').toEqual(['window-398']);
      expect(screen.findByTestId('fleet.card.window-399.update')).not.toBeNull();
      await screen.pressByTestIdAsync('fleet.card.window-399.update');
      expect(router.push).toHaveBeenLastCalledWith('/settings/updates');
      prepareUpdate.mockClear();
      let visibleRun!: ReturnType<typeof startUpdate>;
      await act(async () => { visibleRun = startUpdate('window-399'); });
      expect.soft(prepareUpdate.mock.calls.map(([fact]) => fact.machineId), 'visible run facts builds').toEqual(['window-399']);
      expect(screen.findByTestId('fleet.card.window-399.update')).toBeNull();
      prepareUpdate.mockClear();
      await act(async () => {
        finish.get('window-399')!.resolve({ error: 'method-not-found' });
        await visibleRun;
      });
      expect.soft(prepareUpdate.mock.calls.map(([fact]) => fact.machineId), 'settled visible run facts builds').toEqual(['window-399']);
      const cards = mounted();
      expect(cards.indexOf('fleet.card.window-398:open')).toBeLessThan(cards.indexOf('fleet.card.window-399:open'));
      const last = 'fleet.card.window-399:open';
      expect(screen.findByTestId(last)).not.toBeNull();
      const lastSummary = {
        serverId, expectedAccountId: 'owner', machineId: 'window-399', view: 'summary',
      } as const;
      await vi.waitFor(() => expect(machineResourceStore.getState(lastSummary).status).toBe('ready'));
      const loaded = machineResourceStore.getState(lastSummary).snapshot;
      expect(loaded?.sample).toBeTruthy();
      await vi.waitFor(() => expect(watches.get('window-399')?.aborted).toBe(false));
      const scrollSnapshots = boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get').length - readsBeforeScroll;
      const scrollWatches = [...watches.values()].filter(watch => !watch.aborted).length;
      const scrollReleases = visibleBeforeScroll.filter(watch => watch.aborted).length;
      expect(scrollSnapshots).toBeGreaterThan(0);
      expect(scrollSnapshots).toBeLessThan(30);
      expect(scrollWatches).toBeGreaterThan(0);
      expect(scrollWatches).toBeLessThan(30);
      expect(scrollReleases).toBe(visibleBeforeScroll.length);
      console.info('R26 Large cold scroll', JSON.stringify({ snapshots: scrollSnapshots, watches: scrollWatches, releases: scrollReleases }));
      vi.mocked(router.push).mockClear();
      await screen.pressByTestIdAsync(last);
      expect(router.push).toHaveBeenLastCalledWith(`/settings/machines/window-399?serverId=${encodeURIComponent(serverId)}`);
      await act(async () => { shellNodes.get('window-399')!.dispatchEvent(new Event('focusin')); });
      await act(async () => { shellNodes.get('window-399')!.dispatchEvent(new Event('dragstart')); });
      await scrollTo(0);
      expect(screen.findByTestId(last)).not.toBeNull();
      expect(watches.get('window-399')?.aborted).toBe(true);
      expect(machineResourceStore.getState(lastSummary).snapshot).toBe(loaded);
      await act(async () => {
        const event = Object.assign(new Event('focusout'), { relatedTarget: new EventTarget() });
        shellNodes.get('window-399')!.dispatchEvent(event);
      });
      expect(screen.findByTestId(last)).not.toBeNull();
      await act(async () => { shellNodes.get('window-399')!.dispatchEvent(new Event('dragend')); });
      expect(screen.findByTestId(last)).toBeNull();
      const watch = watches.get('window-399');
      await scrollTo(133 * lineHeight);
      await vi.waitFor(() => expect(watches.get('window-399')?.aborted).toBe(false));
      expect(watches.get('window-399')).not.toBe(watch);
      const beforeHide = [...watches.values()].filter(signal => !signal.aborted);
      const readsBeforeHide = boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get').length;
      await screen.update(widget(false));
      const hideReleases = beforeHide.filter(signal => signal.aborted).length;
      expect(hideReleases).toBe(beforeHide.length);
      expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get')).toHaveLength(readsBeforeHide);
      console.info('R26 Large hide', JSON.stringify({ snapshots: 0, watches: 0, releases: hideReleases }));
      expect(screen.findByTestId(last)).not.toBeNull();
    } finally {
      prepareUpdate.mockRestore(); prepareNames.mockRestore(); renderCard.mockRestore(); observe.mockRestore(); await screen.unmount(); vi.unstubAllGlobals(); restore(); }
  });

  it('fits Large Fleet cards in the actual Home widget frame and opens overflow in Machines', async () => {
    const { HubWidgetSection } = await import('@/components/hub/HubWidgetSection');
    const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
    const { readWidgetDescriptor } = await import('@/components/widgets/widgetCatalog');
    const { router } = await import('expo-router');
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    const rows = Array.from({ length: 400 }, (_, index) => {
      const id = `home-window-${String(index).padStart(3, '0')}`;
      return createMachineFixture({ id, active: true, activeAt: at,
        metadata: { ...createMachineFixture().metadata!, displayName: id, host: id } });
    });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, rows);
    const measure = (top: number, height: number) => ({
      getBoundingClientRect: () => ({ left: 0, top, width: 400, height }),
    });
    const origin = measure(0, 400 * 260);
    const tracker = createNearViewportTracker({ initialViewportHeight: 420, quantum: 44,
      overscan: false, readContentNode: () => origin });
    const instance = {
      v: 1, id: 'home-fleet', definition: { kind: 'builtin', id: 'machine_fleet' }, bindings: {},
    } as const;
    const screen = await renderScreen(<HubWidgetSection widget={readWidgetDescriptor(null, instance.definition) ?? undefined}
      instance={instance} size="large" frameStyle="plain" menu={null} tracker={tracker} testID="home-fleet" />, {
      createNodeMock: element => {
        const id = String(element.props.testID);
        if (id === 'home-fleet' || id === 'home-fleet.widget.window.cards') return measure(0, 400 * 260);
        const index = /^home-fleet\.widget\.card-window\.home-window-(\d+)$/.exec(id)?.[1];
        return index === undefined ? null : measure(Number(index) * 260, 260);
      },
    });
    try {
      await act(async () => invokeTestInstanceHandler(screen.findHostByTestId('home-fleet'), 'onLayout', {
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 420 } },
      }));
      const first = 'home-fleet.widget.card.home-window-000:open';
      const last = 'home-fleet.widget.card.home-window-399:open';
      await vi.waitFor(() => expect(screen.findByTestId(first)).not.toBeNull());
      expect(screen.findByTestId(last)).toBeNull();
      const mounted = new Set(screen.findAll(node => /^home-fleet\.widget\.card\.home-window-\d+:open$/.test(String(node.props.testID)))
        .map(node => node.props.testID));
      expect(mounted.size).toBeGreaterThan(0);
      expect(mounted.size).toBeLessThan(12);
      screen.pressByTestId('home-fleet.widget.more');
      expect(router.push).toHaveBeenLastCalledWith('/settings/machines');
    } finally { await screen.unmount(); }
  });

  it('observes zero live summaries for 12 offline picker columns and one when a row becomes online', async () => {
    const { MachineSelectionRowColumns } = await import('@/components/sessions/new/components/machineSelection/MachineSelectionRowColumns');
    const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    const rows = Array.from({ length: 12 }, (_, index) => createMachineFixture({
      id: `picker-${index}`, active: false, activeAt: at - 86_400_000, daemonStateVersion: 1,
      daemonState: { resources: { ...resources, host: { logicalCores: 8, memoryTotalBytes: 32e9, bootedAt: 1 } } },
    }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, rows);
    const observe = vi.spyOn(machineResourceStore, 'observe');
    const widget = (online: string | null, phone = false) => <>{rows.map(row =>
      <MachineSelectionRowColumns key={row.id} machineId={row.id} serverId={serverId} online={row.id === online} phone={phone} />,
    )}</>;
    const { watches, restore } = await installFleetWatchBoundary(at);
    const screen = await renderScreen(widget(null));
    try {
      expect(screen.findByTestId('machine-selection-size:picker-0')).not.toBeNull();
      expect(observe).not.toHaveBeenCalled();
      await act(async () => publishMachineInventoryForTest({ serverId, accountId: 'owner' },
        [{ ...rows[0]!, active: true, activeAt: at }, ...rows.slice(1)]));
      await screen.update(widget('picker-0'));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('12%'));
      expect([...new Set(observe.mock.calls.map(([key]) => key.machineId))]).toEqual(['picker-0']);
      expect(screen.findByTestId('machine-selection-size:picker-1')).not.toBeNull();
      await screen.update(widget('picker-0', true));
      expect(screen.findByTestId('machine-selection-summary:picker-0')).not.toBeNull();
      await vi.waitFor(() => expect(watches.size).toBe(1));
      const online = storage.getState().machineRecordsByServerId[serverId]!['picker-0']!;
      await act(async () => storage.getState().applyMachines([{ ...online, metadataVersion: online.metadataVersion + 1,
        metadata: { ...online.metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }) },
      }], false, { sourceServerId: serverId, sourceAccountId: 'owner' }));
      expect(watches.get('picker-0')?.aborted).toBe(true);
      expect(screen.findByTestId('machine-selection-summary:picker-0')).not.toBeNull();
    } finally { observe.mockRestore(); await screen.unmount(); restore(); }
  });

  it.each([
    { size: 'large', count: 40 },
    { size: 'medium', count: 40 },
    { size: 'full', count: 40 },
    { size: 'tall', count: 40 },
    { size: 'wide', count: 4 },
  ] as const)('holds loaded $size Fleet meters through a reason-only replacement', async ({ size, count }) => {
    const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const monitoring = await import('@/sync/domains/machines/resources/useMachineMonitoringMode');
    const resolver = await import('@/sync/domains/machines/resolveServerScopedMachine');
    const serverId = getActiveServerSnapshot().serverId;
    const at = Date.now();
    const attention = (since: number) => ({
      level: 'needs_you',
      reasons: [{ key: 'memory', level: 'needs_you', since, metric: 'memory',
        kind: 'memory_pressure', pressure: 'critical', swapping: true }],
    });
    const fleet = Array.from({ length: count }, (_, index) => {
      const id = `meter-${String(index).padStart(3, '0')}`;
      return createMachineFixture({ id, active: true, activeAt: at, daemonStateVersion: 1,
        metadata: { ...createMachineFixture().metadata!, displayName: id, host: id },
        daemonState: { resources: { ...resources, ...(index < 2 ? { attention: attention(at - 60_000 + index) } : {}) } } });
    });
    const first = fleet[0]!.id;
    const second = fleet[1]!.id;
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, fleet);
    const { restarts, watches, restore } = await installFleetWatchBoundary(at);
    let measuring = false;
    const fromDemand = () => measuring && new Error().stack?.includes('useMachineResourceLiveDemand.ts:');
    const monitor = monitoring.readMachineMonitoringMode;
    let modeReads = 0;
    const mode = vi.spyOn(monitoring, 'readMachineMonitoringMode').mockImplementation(metadata => {
      if (fromDemand()) modeReads++;
      return monitor(metadata);
    });
    const original = resolver.resolveServerScopedMachine;
    const monitoringResolutions: string[] = [];
    const resolve = vi.spyOn(resolver, 'resolveServerScopedMachine').mockImplementation((...args) => {
      if (fromDemand()) monitoringResolutions.push(args[2]);
      return original(...args);
    });
    const input = { metrics: ['cpu'] };
    const widget = (shown: boolean) => <PluginSurfaceFocusEligibilityProvider active={shown}>
      <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
        <MachineFleetWidget input={input} serverId={serverId} testID="fleet" />
      </WidgetPresentationProvider>
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(widget(true));
    const publish = async (id: string, change: (row: typeof fleet[number]) => typeof fleet[number]) => {
      const row = storage.getState().machineRecordsByServerId[serverId]![id]!;
      await act(async () => storage.getState().applyMachines([change(row)], false, { sourceServerId: serverId, sourceAccountId: 'owner' }));
    };
    const displayedWideRows = () => screen.findAll(node => typeof node.type === 'string'
      && (node.props.testID === `fleet.machine.${first}.fold` || node.props.testID === `fleet.machine.${second}.fold`))
      .map(node => node.props.testID);
    const wideRowIds = (ids: readonly string[]) => ids.map(id => `fleet.machine.${id}.fold`);
    try {
      await act(async () => waitForHomeGovernance(() => expect(watches.size).toBe(size === 'wide' ? 2 : count)));
      if (size === 'wide') expect(displayedWideRows()).toEqual(wideRowIds([first, second]));
      measuring = true;
      const survivors = new Map(watches);
      modeReads = 0;
      monitoringResolutions.length = 0;
      // Changing the second reason's age moves its Wide row ahead of the first.
      await publish(second, row => ({ ...row, daemonStateVersion: row.daemonStateVersion + 1,
        daemonState: { resources: { ...resources, attention: attention(at - 120_000) } } }));
      expect({ resolutions: monitoringResolutions.length, modes: modeReads, restarts }).toEqual({
        resolutions: 1, modes: 0, restarts: [],
      });
      if (size === 'wide') expect(displayedWideRows()).toEqual(wideRowIds([second, first]));
      for (const [id, watch] of survivors) expect(watches.get(id)).toBe(watch);
      expect([...survivors.values()].some(signal => signal.aborted)).toBe(false);

      if (size === 'large') {
        modeReads = 0;
        monitoringResolutions.length = 0;
        await publish(first, row => ({ ...row, metadataVersion: row.metadataVersion + 1, metadata: { ...row.metadata!,
          resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }),
        } }));
        expect(monitoringResolutions).toEqual([first]);
        expect(modeReads).toBe(1);
        expect(watches.get(first)?.aborted).toBe(true);
        expect(watches.get(second)?.aborted).toBe(false);
        expect(restarts).toEqual([]);

        measuring = false;
        await publish(first, row => ({ ...row, metadataVersion: row.metadataVersion + 1, metadata: fleet[0]!.metadata }));
        await act(async () => waitForHomeGovernance(() => expect(watches.get(first)?.aborted).toBe(false)));
        expect(watches.get(second)).toBe(survivors.get(second));
        expect(restarts).toEqual([first]);
        const shown = [...watches.values()];
        await screen.update(widget(false));
        expect(shown.every(watch => watch.aborted)).toBe(true);
        await screen.update(widget(true));
        await act(async () => waitForHomeGovernance(() => expect([...watches.values()].filter(watch => !watch.aborted)).toHaveLength(count)));
      }
    } finally { mode.mockRestore(); resolve.mockRestore(); await screen.unmount(); restore(); }
  });

  it('releases the Full Fleet working-count source while only a passive endpoint is online', async () => {
    const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
    const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
    const activitySource = await import('@/activity/source/sharedActivitySourceProjection');
    const { createSessionFixture } = await import('@/dev/testkit');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const read = activitySource.useSharedActivitySourceProjection;
    const lifecycle: string[] = [];
    const observe = vi.spyOn(activitySource, 'useSharedActivitySourceProjection').mockImplementation((...args) => {
      React.useEffect(() => {
        if (args[0].name !== 'createMachineWorkingCountsProjector') return;
        lifecycle.push('acquire');
        return () => { lifecycle.push('release'); };
      }, [args[0]]);
      return read(...args);
    });
    const at = Date.now();
    const serverId = getActiveServerSnapshot().serverId;
    const size = 'full';
    const title = 'endpoint-000';
    const ids = Array.from({ length: 60 }, (_, index) => `endpoint-${String(index).padStart(3, '0')}`);
    const fleet = ids.map((id, index) => createMachineFixture({
      id, active: index === 0, activeAt: index === 0 ? at : 0,
      presenceProtocolVersion: index === 0 ? 1 : undefined,
      metadata: { ...createMachineFixture().metadata!, displayName: id, host: id },
    }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, fleet.slice(0, 1));
    const [online] = storage.getState().machineListByServerId[serverId]!;
    seedWarmFleetRows(serverId, [online!, ...fleet.slice(1)]);
    const stored = storage.getState().machineListByServerId[serverId]!;
    expect(stored.filter(machine => resolveMachineFleetPresence({ serverId, accountId: 'owner' }, machine).online === null)).toHaveLength(59);
    let offset = 0;
    class Shell extends EventTarget {
      readonly dataset = { collectionRow: JSON.stringify([serverId, title]) };
      closest() { return this; }
      getBoundingClientRect() { return { left: 0, top: -offset, width: 200, height: 9000 }; }
    }
    const origin = new Shell();
    const root = new Shell();
    const endpoint = new Shell();
    vi.stubGlobal('HTMLElement', Shell);
    vi.stubGlobal('Element', Shell);
    vi.stubGlobal('Node', EventTarget);
    const tracker = createNearViewportTracker({ initialViewportHeight: 180, quantum: 44, overscan: false, readContentNode: () => origin });
    tracker.onLayout({ nativeEvent: { layout: { width: 200, height: 180, x: 0, y: 0 } } });
    const move = (y: number) => {
      offset = y;
      tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y }, layoutMeasurement: { width: 200, height: 180 },
        contentSize: { width: 200, height: 9000 } } } as Parameters<typeof tracker.onScroll>[0]);
    };
    move(0);
    const screen = await renderScreen(<PluginUiScrollActivityProvider tracker={tracker}>
      <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
        <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="endpoint" />
      </WidgetPresentationProvider>
    </PluginUiScrollActivityProvider>, { createNodeMock: element => element.props.testID === 'endpoint.window.online' ? root : null });
    const publishWork = () => {
      const session = createSessionFixture({ id: 'endpoint-work', serverId, active: true, presence: 'online',
        thinking: true, thinkingAt: at, activeAt: at, updatedAt: at,
        metadata: { ...createSessionFixture().metadata!, machineId: title } });
      storage.getState().applyServerScopedSessionListRows(serverId, [buildSessionListRenderableFromSession(session)], { source: 'ordinary', mode: 'append' });
    };
    try {
      const row = () => screen.findByTestId(`endpoint.machine.${title}`);
      expect(row()).not.toBeNull();
      expect(lifecycle).toEqual(['acquire']);
      await act(async () => invokeTestInstanceHandler(screen.findHostByTestId('endpoint.window.online'), 'onLayout', {
        nativeEvent: { layout: { x: 0, y: 0, width: 200, height: 9000 } },
      }));
      await act(async () => move(680));
      expect(screen.findByTestId('endpoint.machine.endpoint-001')).toBeNull();
      expect(row()).not.toBeNull();
      expect.soft(lifecycle).toEqual(['acquire', 'release']);
      await act(async () => publishWork());
      const focus = new Event('focusin');
      Object.defineProperty(focus, 'target', { value: endpoint });
      await act(async () => { root.dispatchEvent(focus); });
      expect.soft(lifecycle).toEqual(['acquire', 'release', 'acquire']);
      expect(screen.getTextContent()).toContain('machineDetailPage.work.working');
      await screen.pressByTestIdAsync(`endpoint.machine.${title}`);
      const { router } = await import('expo-router');
      expect(router.push).toHaveBeenLastCalledWith(expect.stringContaining(title));
    } finally { await screen.unmount(); observe.mockRestore(); vi.unstubAllGlobals(); }
  });

  it.each(['small', 'medium', 'wide', 'large', 'full', 'tall'] as const)(
    'keeps offline sentence work independent of a 40-subject rank change in %s Fleet',
    async size => {
      const { getPreferredLanguage, commitPreferredLanguage } = await import('@/text/preferredLanguage');
      const reachability = await import('@/sync/domains/machines/reachability/machineReachability');
      const partition = reachability.partitionMachineFleetPresence;
      let offlineVisits = 0;
      const observed = vi.spyOn(reachability, 'partitionMachineFleetPresence').mockImplementation((rows, read) => {
        const groups = partition(rows, read);
        const offline = groups.offline;
        Object.defineProperty(offline, Symbol.iterator, { value: function* () {
          for (let index = 0; index < offline.length; index++) {
            offlineVisits++;
            yield offline[index];
          }
        } });
        return groups;
      });
      const orderOwner = await import('@/components/machines/processes/processesPresentation');
      const merge = vi.spyOn(orderOwner, 'mergeStableProcessOrder');
      const at = Date.now();
      const serverId = getActiveServerSnapshot().serverId;
      const scope = { serverId, accountId: 'owner' };
      const attention = (since: number) => ({
        level: 'needs_you',
        reasons: [{ key: 'memory', level: 'needs_you', since, metric: 'memory',
          kind: 'memory_pressure', pressure: 'critical', swapping: true }],
      });
      const machines = Array.from({ length: 400 }, (_, index) => {
        const id = `rank-${String(index).padStart(3, '0')}`;
        return createMachineFixture({
          id, active: index < 40, activeAt: index < 40 ? at : at - 86_400_000,
          presenceProtocolVersion: 1, daemonStateVersion: 1,
          daemonState: index < 40 ? { resources: { ...resources, attention: attention(at - 60_000 + index) } } : undefined,
          metadata: { ...createMachineFixture().metadata!, displayName: id, host: id },
        });
      });
      await publishMachineInventoryForTest(scope, machines);
      boundary.rpc.mockImplementation(() => new Promise(() => {}));
      const screen = await renderScreen(<WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
        <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="rank-fleet" />
      </WidgetPresentationProvider>);
      const outerRow = size === 'large' ? 'card-window' : size === 'small' ? 'strip' : 'row-window';
      const order = () => screen.findAll(node => typeof node.type === 'string'
        && String(node.props.testID).startsWith(`rank-fleet.${outerRow}.rank-`))
        .slice(0, 2).map(node => String(node.props.testID).split('.').at(-1));
      const locale = getPreferredLanguage();
      const push = (row: typeof machines[number]) => storage.getState().applyMachines([row], false, {
        sourceServerId: serverId, sourceAccountId: 'owner',
      });
      try {
        expect(order()).toEqual(['rank-000', 'rank-001']);
        if (size !== 'large') expect(offlineVisits).toBeGreaterThanOrEqual(360);
        offlineVisits = 0;
        merge.mockClear();
        await act(async () => push({ ...machines[1]!, daemonStateVersion: 2,
          daemonState: { resources: { ...resources, attention: attention(at - 180_000) } } }));
        expect(order()).toEqual(size === 'large' ? ['rank-000', 'rank-001'] : ['rank-001', 'rank-000']);
        expect.soft(offlineVisits, 'offline visits after a rank-only swap').toBe(0);
        const offlineKeys = new Set(machines.slice(40).map(row => JSON.stringify([serverId, row.id])));
        expect.soft(merge.mock.calls.flat(2).filter(key => offlineKeys.has(key)), 'offline keys merged on rank swap').toHaveLength(0);
        if (size === 'small' || size === 'wide') expect.soft(merge, 'preview does not build the expanded order').not.toHaveBeenCalled();
        if (size === 'small' || size === 'wide') {
          await act(async () => push({ ...machines[1]!, daemonStateVersion: 3,
            daemonState: { resources: { ...resources, attention: { level: 'calm', reasons: [] } } } }));
          expect(order()).toEqual(['rank-000', 'rank-002']);
          expect.soft(offlineVisits, 'offline visits after attention membership changes from 40 to 39').toBe(0);
          // Small's strip folds the rest into "N more"; Wide says who is calm and who is offline.
          if (size === 'small') expect(screen.findByTestId('rank-fleet.more')).not.toBeNull();
          else {
            expect(screen.getTextContent()).toContain('machines.widgets.body.fleet.othersCalm');
            expect(screen.getTextContent()).toContain('machines.widgets.body.fleet.manyOffline');
          }
        }
        if (size !== 'large') {
          const offline = machines[40]!;
          await act(async () => push({ ...offline, active: true, activeAt: at + 1 }));
          expect(offlineVisits, 'new offline membership refreshes the summary').toBeGreaterThanOrEqual(359);
          offlineVisits = 0;
          await act(async () => commitPreferredLanguage(locale === 'fr' ? 'en' : 'fr'));
          expect(offlineVisits, 'locale-only copy changes reuse the plain offline tally').toBe(0);
        }
      } finally {
        await screen.unmount();
        await act(async () => commitPreferredLanguage(locale));
        observed.mockRestore();
        merge.mockRestore();
      }
    },
  );

  it.each(['small', 'medium', 'tall'] as const)('keeps recovery and new arrivals ordered in %s Fleet', async size => {
    const now = Date.now();
    const serverId = getActiveServerSnapshot().serverId;
    const scope = { serverId, accountId: 'owner' };
    const source = { sourceServerId: serverId, sourceAccountId: 'owner' };
    const row = (id: string, active: boolean, attention = false) => createMachineFixture({
      id, active, activeAt: now, presenceProtocolVersion: 1, daemonStateVersion: 1,
      metadata: { ...createMachineFixture().metadata!, displayName: id, host: id },
      daemonState: attention ? { resources: { ...resources, attention: { level: 'needs_you', reasons: [{
        key: 'memory', level: 'needs_you', since: now - 1000, metric: 'memory',
        kind: 'memory_pressure', pressure: 'critical', swapping: true,
      }] } } } : undefined,
    });
    const calm = row('sequence-b', true);
    const attention = row('sequence-c', true, true);
    const unknown = row('sequence-d', false);
    const offline = row('sequence-e', false);
    const arrival = row('sequence-a', true);
    await publishMachineInventoryForTest(scope, [calm, attention, offline]);
    seedWarmFleetRows(serverId, [...storage.getState().machineListByServerId[serverId]!, unknown]);
    expect(resolveMachineFleetPresence(scope, unknown).online).toBeNull();
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
      <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="sequence" />
    </WidgetPresentationProvider>);
    const order = () => screen.findAll(node => typeof node.type === 'string'
      && String(node.props.testID).startsWith(size === 'small' ? 'sequence.strip.sequence-' : 'sequence.row-window.sequence-'))
      .map(node => String(node.props.testID).slice(-1));
    try {
      // Small's strip names every machine it holds: the held preview, then offline last.
      expect(order()).toEqual(size === 'small' ? ['c', 'b', 'd', 'e'] : ['c', 'b', 'd', ...(size === 'tall' ? ['e'] : [])]);
      await act(async () => {
        storage.getState().applyMachines([{ ...attention, daemonStateVersion: 2,
          daemonState: { resources: { ...resources, attention: { level: 'calm', reasons: [] } } } }, arrival], false, source);
      });
      expect(order()).toEqual(size === 'small' ? ['c', 'b', 'a', 'd', 'e'] : ['c', 'b', 'd', 'a', ...(size === 'tall' ? ['e'] : [])]);
      await act(async () => storage.getState().applyMachineActivityUpdates([
        { id: unknown.id, active: true, activeAt: now + 1 }, { id: attention.id, active: false, activeAt: now + 1 },
      ], source));
      expect(order()).toEqual(size === 'small' ? ['b', 'a', 'd', 'c', 'e'] : ['b', 'd', 'a', ...(size === 'tall' ? ['c', 'e'] : [])]);
    } finally { await screen.unmount(); }
  });

  // Small names machines in a strip with no per-row work; its cost is the strip test's (no demand, at most eight names).
  it.each(['medium', 'wide', 'large', 'full', 'tall'] as const)(
    'counts single-Machine work at 400 in %s Fleet',
    { timeout: 45_000 },
    async (size) => {
      const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
      const working = await import('@/components/machines/work/machineWorkingCounts');
      const resolver = await import('@/sync/domains/machines/resolveServerScopedMachine');
      const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
      const { createNearViewportTracker, createExactWidgetViewportTracker } = await import('@/components/widgets/nearViewport');
      const windowedRows = size === 'medium' || size === 'full' || size === 'tall';
      const attentionCount = size === 'wide' ? 40 : 2;
      const at = Date.now();
      const serverId = getActiveServerSnapshot().serverId;
      const scope = { serverId, accountId: 'owner' };
      const attention = (since: number) => ({
        level: 'needs_you',
        reasons: [{ key: 'memory', level: 'needs_you', since, metric: 'memory',
          kind: 'memory_pressure', pressure: 'critical', swapping: true }],
      });
      const limitAttention = (used: number) => ({
        level: 'needs_you',
        reasons: [{ key: 'limits', level: 'needs_you', since: at - 240_001, metric: 'limits',
          kind: 'limit_reached', limit: 'files', used, max: 100 }],
      });
      const machine = (index: number) => {
        const id = `sweep-${String(index).padStart(3, '0')}`;
        return createMachineFixture({
          id, active: true, activeAt: at, presenceProtocolVersion: 1, daemonStateVersion: 1,
          metadata: { ...createMachineFixture().metadata!, displayName: id, host: id },
          daemonState: { resources: { ...resources, ...(index < attentionCount ? { attention: attention(at - 60_000 + index) } : {}) } },
        });
      };
      const fleet = Array.from({ length: 400 }, (_, index) => machine(index));
      const first = fleet[0]!.id;
      await publishMachineInventoryForTest(scope, fleet);
      boundary.rpc.mockImplementation(() => new Promise(() => {}));
      const { ITEM_COMPACT_MIN_HEIGHT_PX: rowHeight } = await import('@/components/ui/lists/itemDensityMetrics');
      const lastRowIndex = size === 'full' ? 198 : 399;
      const farRow = size === 'full' ? 398 : 399;
      let rectReads = 0;
      let shellCallbacks = 0;
      let scrollOffset = 0;
      class RowShell extends EventTarget {
        constructor(private readonly top: number, private readonly height: number) { super(); }
        contains() { return false; }
        getBoundingClientRect() {
          rectReads++;
          return { left: 0, top: this.top - scrollOffset, width: 900, height: this.height };
        }
      }
      let lastShell: RowShell | undefined;
      const heldShells = new Map<string, RowShell>();
      const origin = new RowShell(0, 400 * rowHeight);
      const tracker = createNearViewportTracker({ initialViewportHeight: 420, quantum: 44, overscan: false, readContentNode: () => origin });
      if (windowedRows || size === 'large') {
        vi.stubGlobal('HTMLElement', RowShell);
        vi.stubGlobal('Node', EventTarget);
      }
      // Home publishes the exact window for widget-body admission. Full exercises rows and meter demand.
      const viewport = size === 'full' ? createExactWidgetViewportTracker(tracker) : tracker;
      const tracked = { ...viewport, subscribe: (listener: () => void) => viewport.subscribe(() => { shellCallbacks++; listener(); }) };
      if (size === 'full') tracker.onLayout({ nativeEvent: { layout: { width: 900, height: 420, x: 0, y: 0 } } });
      const render = vi.spyOn(working, 'useMachineWorkingCount');
      const observe = vi.spyOn(machineResourceStore, 'observe');
      const demand = vi.spyOn(machineResourceStore, 'demand');
      const screen = await renderScreen(<PluginUiScrollActivityProvider tracker={tracked}>
        <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
          <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fleet" />
        </WidgetPresentationProvider>
      </PluginUiScrollActivityProvider>, { createNodeMock: element => {
        const testID = String(element.props.testID);
        if (testID.startsWith('fleet.window.')) return new RowShell(0, 400 * rowHeight);
        const index = /^fleet\.(?:row|card)-window\.sweep-(\d+)$/.exec(testID)?.[1];
        if (index === undefined) return null;
        const shell = new RowShell((size === 'full' ? Number(index) % 200 : Number(index)) * rowHeight, rowHeight);
        if (Number(index) < 2) heldShells.set(index, shell);
        if (Number(index) === farRow) lastShell = shell;
        return shell;
      } });
      const scrollTo = async (y: number) => {
        scrollOffset = y;
        tracker.onScroll({
          nativeEvent: { contentOffset: { x: 0, y }, layoutMeasurement: { width: 900, height: 420 },
            contentSize: { width: 900, height: 400 * rowHeight } },
        } as Parameters<typeof tracker.onScroll>[0]);
      };
      const readInventory = () => storage.getState().machineRecordsByServerId[serverId]!;
      const push = (change: (row: typeof fleet[number]) => typeof fleet[number]) =>
        storage.getState().applyMachines([change(readInventory()[first]!)], false, {
          sourceServerId: serverId, sourceAccountId: 'owner',
        });
      const originalResolve = resolver.resolveServerScopedMachine;
      const profiles = await import('@/sync/domains/server/serverProfiles');
      const normalizeHome = profiles.resolveServerProfileScopeIdForIdentifier;
      let monitoringReads = 0;
      let identityInputs = 0;
      let demandKeys = 0;
      let namedSubjects = 0;
      const sentences = await import('@/components/machines/summary/machineResourceSentences');
      const selectSubjects = sentences.selectAttentionSubjects;
      const rank = vi.spyOn(sentences, 'selectAttentionSubjects').mockImplementation(subjects => {
        namedSubjects += subjects.length;
        return selectSubjects(subjects);
      });
      const resolve = vi.spyOn(resolver, 'resolveServerScopedMachine').mockImplementation((...args) => {
        if (new Error().stack?.includes('createMonitoringSelector') || new Error().stack?.includes('useMachineResourceLiveDemand.ts:')) monitoringReads++;
        return originalResolve(...args);
      });
      const identity = vi.spyOn(profiles, 'resolveServerProfileScopeIdForIdentifier').mockImplementation(server => {
        if (new Error().stack?.includes('resolveMachineDaemonReadServerId')) identityInputs++;
        return normalizeHome(server);
      });
      const stringify = JSON.stringify;
      const encode = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
        if (Array.isArray(value) && value[1] === 'summary'
          && typeof value[0]?.machineId === 'string' && value[0].machineId.startsWith('sweep-')) demandKeys++;
        return stringify(value, ...args);
      });
      const mountObservers = new Set(observe.mock.calls.map(([key]) => key.machineId)).size;
      const mountedMachines = screen.findAll(node => typeof node.type === 'string'
        && /^fleet\.(?:machine\.sweep-\d+|card\.sweep-\d+:open)$/.test(String(node.props.testID)))
      const mountedIds = new Set(mountedMachines.map(node => String(node.props.testID).split('.').at(-1)!));
      const mountedRows = mountedIds.size;
      if (size === 'wide' || size === 'full') {
        const viewport = tracker.getWindow()!;
        const last = fleet[size === 'wide' ? attentionCount - 1 : fleet.length - 1]!.id;
        // The virtualizer retains both Tab endpoints. Every other cell must physically meet its viewport.
        for (const row of mountedMachines) {
          const id = String(row.props.testID).split('.').at(-1)!;
          if (id === first || id === last) continue;
          let cell = row.parent;
          while (cell && flattenTestStyle(cell.props.style).position !== 'absolute') cell = cell.parent;
          expect(cell, `positioned cell for ${id}`).not.toBeNull();
          const top = flattenTestStyle(cell!.props.style).top;
          expect(typeof top).toBe('number');
          expect(Number(top), `${id} starts inside the viewport`).toBeLessThanOrEqual(viewport.bottom);
          expect(Number(top) + rowHeight, `${id} ends inside the viewport`).toBeGreaterThanOrEqual(viewport.top);
        }
        expect(mountedIds.has(last)).toBe(true);
        for (const [key] of observe.mock.calls) expect(mountedIds.has(key.machineId)).toBe(true);
      }
      const createElement = vi.spyOn(React, 'createElement');
      const countRowElements = () => createElement.mock.calls.filter(([, props]) => {
        const row = props as { entry?: unknown; compact?: boolean; testID?: string } | null | undefined;
        return row?.entry && typeof row.compact === 'boolean' && row.testID?.startsWith('fleet.machine.sweep-');
      }).length;
      const drawnRowLayouts = () => {
        const rows = screen.findAll(node => typeof node.type === 'string'
          && /^fleet\.(?:row|card)-window\.sweep-/.test(String(node.props.testID)));
        return new Map(rows.map(row => {
          let cell = row.parent;
          while (cell && typeof cell.props.onLayout !== 'function') cell = cell.parent;
          return [String(row.props.testID), cell?.props.onLayout] as const;
        }));
      };
      const results: Array<Readonly<{ wrappers: number; event: string; shellCallbacks: number; rectReads: number; elements: number; siblings: number; monitoring: number; identities: number; keys: number; admits: number; observers: number; named: number }>> = [];
      const record = async (event: string, id: string, run: () => void | Promise<void>) => {
        render.mockClear(); observe.mockClear(); demand.mockClear(); createElement.mockClear();
        shellCallbacks = 0; rectReads = 0;
        monitoringReads = 0; identityInputs = 0; demandKeys = 0; namedSubjects = 0;
        const before = size === 'full' && (event === 'scroll' || event === 'same exact viewport range') ? drawnRowLayouts() : null;
        await act(async () => { await run(); });
        const wrappers = before ? [...drawnRowLayouts()].filter(([id, layout]) => before.get(id) !== layout).length : 0;
        results.push({
          event, shellCallbacks, rectReads, elements: countRowElements(), wrappers,
          siblings: render.mock.calls.filter(([target]) => target.machineId !== id).length,
          monitoring: monitoringReads, identities: identityInputs, keys: demandKeys, admits: demand.mock.calls.length,
          observers: observe.mock.calls.length, named: namedSubjects,
        });
      };
      try {
        await record('reason', first, () => { push(row => ({ ...row, daemonStateVersion: row.daemonStateVersion + 1,
          daemonState: { resources: { ...resources, attention: attention(at - 180_000) } } })); });
        if (size === 'wide' || size === 'full') {
          expect(mountedRows).toBeGreaterThan(0);
          expect(mountedRows).toBeLessThan(size === 'wide' ? attentionCount : fleet.length);
          expect(mountObservers).toBeLessThanOrEqual(mountedRows);
        } else if (size === 'large' || windowedRows) {
          expect(mountObservers).toBeGreaterThan(0);
          expect(mountObservers).toBeLessThan(30);
          expect(mountedRows).toBeGreaterThan(0);
          expect(mountedRows).toBeLessThan(30);
        } else {
          expect(mountedRows).toBeGreaterThan(0);
          expect(mountedRows).toBeLessThan(30);
          expect(mountObservers).toBeLessThan(30);
        }
        if (size !== 'large') {
          expect(results[0]!.elements).toBe(1);
          expect(results[0]!.siblings).toBe(0);
          expect(screen.findByTestId(`fleet.machine.${first}.need`)).not.toBeNull();
          const { router } = await import('expo-router');
          await screen.pressByTestIdAsync(`fleet.machine.${first}.action`);
          expect(router.push).toHaveBeenLastCalledWith(expect.stringContaining('processes'));
        }
        if (size === 'medium' || size === 'large') {
          const [firstShell, secondShell] = [...heldShells.values()];
          expect(firstShell).toBeDefined();
          expect(secondShell).toBeDefined();
          const fire = (shell: RowShell, type: string, relatedTarget?: RowShell) =>
            shell.dispatchEvent(Object.assign(new Event(type), { relatedTarget }));
          const layouts = drawnRowLayouts();
          await act(async () => { fire(firstShell!, 'focusin'); });
          const countChanged = () => [...drawnRowLayouts()].filter(([id, layout]) => layouts.get(id) !== layout).length;
          expect.soft(countChanged(), 'focus inside the window').toBe(0);
          await act(async () => {
            fire(firstShell!, 'focusout', secondShell);
            fire(secondShell!, 'focusin');
          });
          expect.soft(countChanged(), 'blur and focus between drawn rows').toBe(0);
          await act(async () => { fire(firstShell!, 'dragstart'); });
          expect.soft(countChanged(), 'drag start inside the window').toBe(0);
          await act(async () => { fire(firstShell!, 'dragend'); });
          expect.soft(countChanged(), 'drag end inside the window').toBe(0);
          const id = `fleet.${size === 'large' ? 'card' : 'row'}-window.sweep-001`;
          const held = screen.findHostByTestId(id);
          expect(held).not.toBeNull();
          await act(async () => scrollTo(45 * rowHeight));
          expect(screen.findHostByTestId(id)).toBe(held);
          await act(async () => { fire(secondShell!, 'focusout', firstShell); });
          expect(screen.findHostByTestId(id)).toBeNull();
          await act(async () => scrollTo(0));
        }
        if (size === 'full') {
          await act(async () => { await scrollTo(1); });
          const layout = drawnRowLayouts();
          expect(new Set(layout.values()).size).toBe(layout.size);
          expect([...layout.values()].every(value => typeof value === 'function')).toBe(true);
          for (const offset of [2, 3]) {
            await record('same exact viewport range', '', () => scrollTo(offset));
            expect.soft(results.at(-1)!.wrappers, `Home prepared row wrappers at unchanged range at ${offset}`).toBe(0);
            expect(results.at(-1)!.admits, 'Home meter watches at unchanged range').toBe(0);
          }
          expect([...drawnRowLayouts().keys()]).toEqual([...layout.keys()]);
          // Bracket a Home bucket boundary that does not change the Full Collection's drawn indices.
          await act(async () => { await scrollTo(43); });
          const listener = vi.fn();
          const release = viewport.subscribe(listener);
          await record('same exact viewport range', '', () => scrollTo(44));
          release();
          expect(listener).toHaveBeenCalledTimes(1);
          expect(results.at(-1)!.wrappers).toBe(0);
        }
        await record('scroll', '', () => scrollTo(88));
        expect(results.at(-1)!.shellCallbacks).toBeLessThan(12);
        expect(results.at(-1)!.rectReads).toBe(0);
        if (size === 'full') {
          expect(results.at(-1)!.wrappers).toBeGreaterThan(0);
          expect(results.at(-1)!.admits).toBeGreaterThan(0);
        }
        await act(async () => { await scrollTo(0); });
        const rowShell = screen.findByTestId(`fleet.row-window.${first}`);
        let measuredRow = rowShell?.parent;
        // The layout callback belongs to the Collection cell around the interaction shell.
        while (measuredRow && typeof measuredRow.props.onLayout !== 'function') measuredRow = measuredRow.parent;
        if (size !== 'large') expect(measuredRow).toBeTruthy();
        const resize = (height: number) => {
          if (measuredRow) invokeTestInstanceHandler(measuredRow, 'onLayout', {
            nativeEvent: { layout: { width: 900, height, x: 0, y: 0 } },
          });
          tracker.onContentSizeChange(900, 400 * rowHeight + height - rowHeight);
        };
        await record('resize', '', () => resize(rowHeight + 44));
        expect(results.at(-1)!.shellCallbacks).toBeLessThan(12);
        expect(results.at(-1)!.rectReads).toBeGreaterThan(0);
        expect(results.at(-1)!.rectReads).toBeLessThan(6);
        if (measuredRow) await act(async () => resize(rowHeight));
        const metadata = readInventory()[first]!.metadata!;
        await record('content', first, () => { push(row => ({ ...row, metadataVersion: row.metadataVersion + 1,
          metadata: { ...row.metadata!, homeDir: '/new-home-directory' } })); });
        await record('off', first, () => { push(row => ({ ...row, metadataVersion: row.metadataVersion + 1,
          metadata: { ...row.metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }) } })); });
        await record('on', first, () => { push(row => ({ ...row, metadataVersion: row.metadataVersion + 1, metadata })); });
        const added = machine(400);
        await record('join', added.id, () => {
          storage.getState().applyMachines([added], false, { sourceServerId: serverId, sourceAccountId: 'owner' });
        });
        await record('remove', added.id, () => publishMachineInventoryForTest(scope,
          Object.values(readInventory()).filter(row => row.id !== added.id)));
        if (size === 'wide') {
          const putLimit = (used: number) => push(row => ({ ...row, daemonStateVersion: row.daemonStateVersion + 1,
            daemonState: { resources: { ...resources, attention: limitAttention(used) } } }));
          await act(async () => { putLimit(91); });
          const describeDetail = vi.spyOn(sentences, 'describeMachineReasonDetail');
          const classify = vi.spyOn(sentences, 'readMachineAttentionRank');
          const compare = vi.spyOn(sentences, 'compareMachineAttentionRanks');
          try {
            await record('detail-only limit receipt', first, () => { putLimit(96); });
            expect.soft(results.at(-1)!.named, 'attention subjects sent through fleet ranking').toBe(0);
            expect(classify.mock.calls.map(([subject]) => subject.name)).toEqual([first]);
            expect(compare).not.toHaveBeenCalled();
            expect(results.at(-1)!.siblings).toBe(0);
            expect(describeDetail.mock.calls.map(([reason]) => reason)).toEqual([
              expect.objectContaining({ kind: 'limit_reached', used: 96, max: 100 }),
            ]);
            const older = fleet[39]!.id;
            await act(async () => {
              const row = readInventory()[older]!;
              storage.getState().applyMachines([{ ...row, daemonStateVersion: row.daemonStateVersion + 1,
                daemonState: { resources: { ...resources, attention: attention(at - 240_002) } } }], false,
                { sourceServerId: serverId, sourceAccountId: 'owner' });
            });
            expect(screen.findHostByTestId(`fleet.row-window.${older}`)).not.toBeNull();
            expect(screen.findAll(node => typeof node.type === 'string'
              && /^fleet\.row-window\.sweep-/.test(String(node.props.testID)))[0]?.props.testID).toBe(`fleet.row-window.${older}`);
            await act(async () => {
              const row = readInventory()[older]!;
              storage.getState().applyMachines([{ ...row, daemonStateVersion: row.daemonStateVersion + 1,
                daemonState: { resources: { ...resources, attention: attention(at - 60_000 + 39) } } }], false,
                { sourceServerId: serverId, sourceAccountId: 'owner' });
            });
          } finally {
            compare.mockRestore();
            classify.mockRestore();
            describeDetail.mockRestore();
          }
        }
        await record('presence', first, () => { push(row => ({ ...row, active: false, activeAt: at + 1000 })); });
        console.info('R26 Fleet counts', JSON.stringify({ size, mountedRows, mountObservers, results }));
        for (const result of results) {
          if (result.event === 'scroll' || result.event === 'resize') continue;
          if (['reason', 'content', 'off', 'on'].includes(result.event)) expect(result.siblings, result.event).toBe(0);
          else expect(result.siblings, result.event).toBeLessThan(10);
          expect(result.monitoring, result.event).toBeLessThanOrEqual(Math.max(1, result.admits));
          // Each row that enters the window reads its identity three times: the window's demand, its own meter and
          // the live stream that it opens. Surviving demand projects at most the changed target.
          expect(result.identities, result.event).toBeLessThanOrEqual(1 + result.observers * 3);
          expect(result.keys, result.event).toBeLessThanOrEqual(1 + result.observers);
          expect(result.named, result.event).toBeLessThanOrEqual(attentionCount * 2);
        }
        if (size === 'wide') {
          // Use an interior row so this still exercises windowing independently of the Tab endpoints.
          const last = fleet[38]!.id;
          const shell = `fleet.machine.${last}`;
          const moveLast = async (since: number) => act(async () => {
            const row = readInventory()[last]!;
            storage.getState().applyMachines([{ ...row, daemonStateVersion: row.daemonStateVersion + 1,
              daemonState: { resources: { ...resources, attention: attention(since) } } }], false,
              { sourceServerId: serverId, sourceAccountId: 'owner' });
          });
          const group = screen.findHostByTestId('fleet.window.online');
          expect(group?.props['aria-rowcount']).toBe(39);
          expect(screen.findByTestId('fleet.rest')).not.toBeNull();
          await moveLast(at - 240_002);
          expect(screen.findByTestId(shell)).not.toBeNull();
          expect(screen.findAll(node => typeof node.type === 'string'
            && /^fleet\.row-window\.sweep-/.test(String(node.props.testID)))[0]?.props.testID).toBe(`fleet.row-window.${last}`);
          await moveLast(at - 60_000 + 38);
          expect(screen.findByTestId(shell)).toBeNull();
          await act(async () => { await scrollTo(18 * rowHeight); });
          expect(screen.findByTestId(shell)).not.toBeNull();
          const { router } = await import('expo-router');
          await screen.pressByTestIdAsync(shell);
          expect(router.push).toHaveBeenLastCalledWith(expect.stringContaining(last));
          await screen.pressByTestIdAsync(`${shell}.action`);
          expect(router.push).toHaveBeenLastCalledWith(expect.stringContaining('processes'));
        }
        if (windowedRows) {
          const { router } = await import('expo-router');
          const last = `fleet.machine.sweep-${farRow}`;
          expect(screen.findByTestId(`fleet.row-window.sweep-${farRow}`)).toBeNull();
          expect(screen.findByTestId(last)).toBeNull();
          await act(async () => { await scrollTo(lastRowIndex * rowHeight); });
          expect(screen.findByTestId(last)).not.toBeNull();
          expect(screen.findByTestId(`${last}.strip`)).not.toBeNull();
          vi.mocked(router.push).mockClear();
          await screen.pressByTestIdAsync(last);
          expect(router.push).toHaveBeenLastCalledWith(`/settings/machines/sweep-${farRow}?serverId=${encodeURIComponent(serverId)}`);
          await act(async () => { lastShell!.dispatchEvent(new Event(size === 'full' ? 'dragstart' : 'focusin')); });
          await act(async () => { await scrollTo(0); });
          expect(screen.findByTestId(last)).not.toBeNull();
          await act(async () => {
            lastShell!.dispatchEvent(size === 'full' ? new Event('dragend')
              : Object.assign(new Event('focusout'), { relatedTarget: new EventTarget() }));
          });
          expect(screen.findByTestId(last)).toBeNull();
          await act(async () => { await scrollTo(lastRowIndex * rowHeight); });
          expect(screen.findByTestId(last)).not.toBeNull();
        }
      } finally {
        createElement.mockRestore();
        encode.mockRestore(); rank.mockRestore(); identity.mockRestore(); resolve.mockRestore(); render.mockRestore(); observe.mockRestore(); demand.mockRestore();
        await screen.unmount();
        if (windowedRows || size === 'large') vi.unstubAllGlobals();
      }
    },
  );

  it.each(['medium', 'large', 'full', 'tall'] as const)('only owns %s Fleet demand while the body presents meters, across one and two Machines', async (size) => {
    const serverId = getActiveServerSnapshot().serverId;
    const publish = (machines: readonly ReturnType<typeof createMachineFixture>[]) =>
      publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    const [one, two] = ['fleet-first', 'fleet-second'].map(id => createMachineFixture({
      id, active: true, activeAt: Date.now(), daemonStateVersion: 1, daemonState: { resources },
    }));
    await publish([one!]);
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { watches, restore } = await installFleetWatchBoundary(Date.now());
    const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
    const demand = vi.spyOn(machineResourceStore, 'demand');
    const widget = (variant: typeof size | 'small', metrics: readonly string[]) =>
      <WidgetPresentationProvider value={{ size: variant, footprint: getWidgetSizeFootprintV1('home', variant)! }}>
        <MachineFleetWidget input={{ metrics }} serverId={serverId} testID="fleet" />
      </WidgetPresentationProvider>;
    const screen = await renderScreen(widget(size, ['cpu']));
    const firstTestID = size === 'large' ? 'fleet.card.fleet-first' : 'fleet.machine.fleet-first';
    const demandIds = () => demand.mock.calls.map(([input]) => input.machineId).sort();
    try {
      expect(screen.findByTestId(firstTestID)).toBeNull();
      expect(demandIds()).toEqual([]);
      await act(async () => publish([one!, two!]));
      expect(screen.findByTestId(firstTestID)).not.toBeNull();
      expect(demandIds()).toEqual(['fleet-first', 'fleet-second']);
      await act(async () => waitForHomeGovernance(() => expect(watches.size).toBe(2)));
      demand.mockClear();
      await act(async () => publish([one!]));
      expect(screen.findByTestId(firstTestID)).toBeNull();
      expect([...watches.values()].every(watch => watch.aborted)).toBe(true);
      await act(async () => publish([one!, two!]));
      expect(demandIds()).toEqual(['fleet-first', 'fleet-second']);
      await screen.update(widget(size, []));
      demand.mockClear();
      await screen.update(widget('small', ['cpu']));
      expect(demandIds()).toEqual([]);
    } finally { demand.mockRestore(); await screen.unmount(); restore(); }
  });

  it.each([4, 40])('asks Vitals only of the machines whose row shows metrics, not all %i online machines', async (count) => {
    const serverId = getActiveServerSnapshot().serverId;
    const machines = Array.from({ length: count }, (_, index) => createMachineFixture({ id: `online-${index}`, active: true,
      activeAt: Date.now(), daemonStateVersion: 1, daemonState: { resources } }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, machines);
    const { watches, restore } = await installFleetWatchBoundary(Date.now());
    // Small lists compact rows without meters. Wide asks only for the rows whose meters are visible.
    try {
      for (const size of ['small', 'wide'] as const) {
        watches.clear();
        const screen = await renderScreen(<WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
          <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fleet" />
        </WidgetPresentationProvider>);
        try {
          if (size === 'small') {
            await flushHookEffects();
            expect([...watches.keys()]).toEqual([]);
          } else {
            const visible = machines.filter(machine => screen.findByTestId(`fleet.machine.${machine.id}`)).map(machine => machine.id);
            expect(visible).toHaveLength(2);
            await vi.waitFor(() => expect(new Set(watches.keys())).toEqual(new Set(visible)));
          }
        } finally { await screen.unmount(); }
      }
    } finally { restore(); }
  });

  it.each([['tall', 40], ['large', 40], ['full', 12]] as const)('fits %s Fleet rows before starting meter demand for %i Machines', async (size, count) => {
    const serverId = getActiveServerSnapshot().serverId;
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, Array.from({ length: count }, (_, index) =>
      createMachineFixture({ id: `fit-${index}`, active: true, activeAt: Date.now(), daemonStateVersion: 1, daemonState: { resources } })));
    const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
    const demand = vi.spyOn(machineResourceStore, 'demand');
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size, bodyAllowance: 260,
      footprint: getWidgetSizeFootprintV1('home', size)! }}>
      <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fit-fleet" />
    </WidgetPresentationProvider>);
    try {
      expect(screen.findByTestId('fit-fleet.more')).not.toBeNull();
      const presented = Array.from({ length: count }, (_, index) => `fit-${index}`).filter(id =>
        screen.findByTestId(`fit-fleet.${size === 'large' ? 'card' : 'machine'}.${id}`));
      expect(presented.length).toBeGreaterThan(0);
      expect(presented.length).toBeLessThan(count);
      expect(new Set(demand.mock.calls.map(([key]) => key.machineId))).toEqual(new Set(presented));
    } finally { demand.mockRestore(); await screen.unmount(); }
  });

  it('says a fleet that is all offline as one line state, so the frame sizes the card to that line (owner 1111 B capture)', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const offline = ['old-a', 'old-b', 'old-c'].map((id) => createMachineFixture({ id, active: false, activeAt: Date.now() - 86_400_000 }));
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, offline);
    for (const size of ['small', 'medium'] as const) {
      const reports = new Map<symbol, SurfaceStateContentReport>();
      const report = (key: symbol, value: SurfaceStateContentReport | null) => { if (value) reports.set(key, value); else reports.delete(key); };
      const screen = await renderScreen(<SurfaceStateContentContext.Provider value={report}>
        <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
          <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
        </WidgetPresentationProvider>
      </SurfaceStateContentContext.Provider>);
      await flushHookEffects({ cycles: 2 });
      for (const machine of offline) expect(screen.findByTestId(`fleet.machine.${machine.id}`)).toBeNull();
      expect([...reports.values()]).toEqual([{ empty: false, line: true, loading: false }]);
      await screen.unmount();
    }
  });

  it('lends its frame "All machines" as the source, since it reads every machine (lab rw H)', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({ id: 'edge', active: true, activeAt: Date.now() })]);
    const lent: (string | null)[] = [];
    const screen = await renderScreen(
      <WidgetFrameBodyCaptionContext.Provider value={(caption) => { lent.push(caption); }}>
        <WidgetPresentationProvider value={{ size: 'wide', footprint: getWidgetSizeFootprintV1('home', 'wide')! }}>
          <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
        </WidgetPresentationProvider>
      </WidgetFrameBodyCaptionContext.Provider>,
    );
    // The same words the Activity widget lends when it reads every machine.
    expect(lent.at(-1)).toBe('machines.widgets.body.activity.allMachines');
    await screen.unmount();
  });

  it('retains known Machine presence and visible rows when the Account socket withdraws', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machines = [createMachineFixture({ id: 'edge', activeAt: Date.now() }), createMachineFixture({ id: 'studio', activeAt: Date.now() })];
    storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
      <MachineFleetWidget input={{ metrics: [] }} serverId={serverId} testID="fleet" />
    </WidgetPresentationProvider>);
    const scope = { serverId, accountId: 'owner' };
    expect(screen.findByTestId('fleet.machine.edge')).not.toBeNull();
    expect(screen.findByTestId('fleet.machine.studio')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('common.unknown');
    expect(screen.getTextContent()).not.toContain('machines.widgets.body.fleet.offlineGroup');
    await screen.unmount();
  });

  it('ends a failed cold read with recovery and retains machines when a refresh fails', async () => {
    const home = getActiveServerSnapshot().serverId;
    storage.setState({
      machines: {},
      machineListByServerId: {},
      machineListStatusByServerId: { [home]: 'loading' },
    });
    const screen = await renderScreen(
      <WidgetPresentationProvider
        value={{
          size: 'wide',
          footprint: getWidgetSizeFootprintV1('home', 'wide')!,
        }}
      >
        <MachineFleetWidget input={{}} serverId={home} testID="fleet" />
      </WidgetPresentationProvider>,
    );
    expect(screen.findByTestId('fleet.loading')).not.toBeNull();
    await act(async () => {
      storage.getState().markMachineListUnavailable(home);
    });
    expect(screen.findByTestId('fleet.loading')).toBeNull();
    expect(screen.findByTestId('fleet.error')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(
      'machines.widgets.body.fleet.noMachines',
    );
    await act(async () => {
      storage
        .getState()
        .applyMachines(
          [
            createMachineFixture({ id: 'edge' }),
            createMachineFixture({ id: 'studio' }),
          ],
          true,
          { sourceServerId: home },
        );
      storage.getState().markMachineListUnavailable(home);
    });
    expect(screen.findByTestId('fleet.error')).toBeNull();
    expect(screen.findByTestId('fleet.freshness')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(
      'machines.widgets.body.fleet.noMachines',
    );
  });

  it('says it is still reading the Home\'s machines, never "no machines", until the machine list has arrived', async () => {
    const home = getActiveServerSnapshot().serverId;
    storage.setState({
      machines: {},
      machineListByServerId: {},
      machineListStatusByServerId: { [home]: 'loading' },
    });
    const screen = await renderScreen(
      <WidgetPresentationProvider
        value={{
          size: 'wide',
          footprint: getWidgetSizeFootprintV1('home', 'wide')!,
        }}
      >
        <MachineFleetWidget input={{}} serverId={home} testID="fleet" />
      </WidgetPresentationProvider>,
    );
    expect(screen.getTextContent()).not.toContain(
      'machines.widgets.body.fleet.firstRun.title',
    );
    await act(async () => {
      storage.setState({
        machineListByServerId: { [home]: [] },
        machineListStatusByServerId: { [home]: 'idle' },
      });
    });
    // Once the list has really arrived empty, the empty state (the ways to add one) is the truth.
    expect(screen.getTextContent()).toContain(
      'machines.widgets.body.fleet.firstRun.title',
    );
  });

  it.each([454, 1046])('keeps the first Fleet meter row when its attention details do not fit at %i px', async width => {
    const serverId = getActiveServerSnapshot().serverId;
    const activeAt = Date.now();
    const memory = {
      key: 'memory', level: 'needs_you', since: activeAt - 60_000, metric: 'memory',
      kind: 'memory_pressure', pressure: 'critical', swapping: true,
    };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createMachineFixture({ id: 'needs-attention', active: true, activeAt, daemonState: {
        resources: { ...resources, attention: { level: 'needs_you', reasons: [memory] } },
      } }),
      ...Array.from({ length: 4 }, (_, index) => createMachineFixture({
        id: `calm-${index}`, active: true, activeAt, daemonState: { resources },
      })),
      createMachineFixture({ id: 'offline-fleet-peer', active: false, activeAt: activeAt - 86_400_000 }),
    ]);
    const { watches, restore } = await installFleetWatchBoundary(activeAt);
    // The loaded Home gave Full 232 px of body room at both measured inline widths.
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'full',
      footprint: getWidgetSizeFootprintV1('home', 'full')!, bodyAllowance: 232, geometry: { width, height: 232 } }}>
      <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="fit-fleet" />
    </WidgetPresentationProvider>);
    try {
      expect(screen.findByTestId('fit-fleet.machine.needs-attention')).not.toBeNull();
      expect(screen.findByTestId('fit-fleet.machine.needs-attention.need')).toBeNull();
      expect(screen.findByTestId('fit-fleet.more')).not.toBeNull();
      const visible = ['needs-attention', 'calm-0', 'calm-1', 'calm-2', 'calm-3']
        .filter(id => screen.findByTestId(`fit-fleet.machine.${id}`));
      expect(visible.length).toBeLessThan(5);
      await vi.waitFor(() => expect(new Set(watches.keys())).toEqual(new Set(visible)));
    } finally { await screen.unmount(); restore(); }
  });

  it.each([1, 4])('shows the machine that needs a look on a one-row card with %i online and one away', async onlineCount => {
    const serverId = getActiveServerSnapshot().serverId;
    const activeAt = Date.now();
    const reason = { key: 'memory', level: 'needs_you', since: activeAt - 60_000, metric: 'memory',
      kind: 'memory_pressure', pressure: 'critical', swapping: true };
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createMachineFixture({ id: 'needs-attention', active: true, activeAt, daemonState: {
        resources: { ...resources, attention: { level: 'needs_you', reasons: [reason] } } } }),
      ...Array.from({ length: onlineCount - 1 }, (_, index) => createMachineFixture({
        id: `calm-${index}`, active: true, activeAt, daemonState: { resources } })),
      createMachineFixture({ id: 'offline-fleet-peer', active: false, activeAt: activeAt - 86_400_000 }),
    ]);
    // Home's Wide card declares two rows of body room, less than the headline and one machine need.
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'wide',
      footprint: getWidgetSizeFootprintV1('home', 'wide')!, bodyAllowance: 116, geometry: { width: 1046, height: 116 } }}>
      <MachineFleetWidget input={{ metrics: ['cpu'] }} serverId={serverId} testID="wide-fleet" />
    </WidgetPresentationProvider>);
    try {
      expect(screen.findByTestId('wide-fleet.machine.needs-attention')).not.toBeNull();
      expect(screen.findByTestId('wide-fleet.rest')).not.toBeNull();
      expect(screen.findByTestId('wide-fleet.more')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('opens a needs-you block in its row and folds it back in place when the machine recovers (lab FL, MO)', async () => {
    const home = getActiveServerSnapshot().serverId;
    const memory = {
      key: 'memory',
      level: 'needs_you',
      since: Date.now() - 60_000,
      metric: 'memory',
      kind: 'memory_pressure',
      pressure: 'critical',
      swapping: true,
    };
    // Fixture metadata carries only the name the rows show (`as never`: the boundary record's other fields are irrelevant here).
    const fleet = (edgeCalm: boolean) => [
      createMachineFixture({
        id: 'zz-edge',
        active: true,
        activeAt: Date.now(),
        metadata: { host: 'zz-edge' } as never,
        daemonState: {
          resources: {
            ...resources,
            attention: edgeCalm
              ? { level: 'calm', reasons: [] }
              : { level: 'needs_you', reasons: [memory] },
          },
        },
      }),
      createMachineFixture({
        id: 'nl2',
        active: true,
        activeAt: Date.now(),
        metadata: { host: 'nl2' } as never,
        daemonState: { resources },
      }),
    ];
    await publishMachineInventoryForTest({ serverId: home, accountId: 'owner' }, fleet(false));
    boundary.rpc.mockResolvedValue({
      state: 'reporting',
      sample: null,
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
    });
    const screen = await renderScreen(
      <WidgetPresentationProvider
        value={{
          size: 'medium',
          footprint: getWidgetSizeFootprintV1('home', 'medium')!,
        }}
      >
        <MachineFleetWidget input={{}} serverId={home} testID="fleet" />
      </WidgetPresentationProvider>,
    );
    expect(screen.findByTestId('fleet.machine.zz-edge.need')).toBeTruthy();
    expect(screen.findByTestId('fleet.machine.nl2.need')).toBeNull();
    // Needing the person puts zz-edge first; by name alone it would sort after nl2.
    const rowsBefore =
      screen.getTextContent().indexOf('zz-edge') <
      screen.getTextContent().indexOf('nl2');
    expect(rowsBefore).toBe(true);
    await act(async () => { await publishMachineInventoryForTest({ serverId: home, accountId: 'owner' }, fleet(true)); });
    await act(async () => {
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    });
    // The block folds; the row stays where it was (worst-first order is held while the person looks).
    expect(screen.findByTestId('fleet.machine.zz-edge.need')).toBeNull();
    expect(screen.findByTestId('fleet.machine.zz-edge')).toBeTruthy();
    expect(
      screen.getTextContent().indexOf('zz-edge') <
        screen.getTextContent().indexOf('nl2'),
    ).toBe(rowsBefore);
  });

  it('keeps online machines first with this computer leading, offline last, so calm rows never reorder by state', () => {
    const entry = (id: string, online: boolean, thisComputer = false) => {
      const machine = createMachineFixture({ id, active: online, activeAt: 0 });
      const fleetPresence = resolveMachineFleetPresence({ serverId: HOME, accountId: 'widget-account' }, machine);
      return { key: id, serverId: HOME, machine, name: id, online: fleetPresence.online, fleetPresence, thisComputer };
    };
    expect(
      orderFleetMachines([
        entry('studio', false),
        entry('nl2', true),
        entry('leeroy-mbp', true, true),
        entry('edge-1', true),
      ]).map((row) => row.name),
    ).toEqual(['leeroy-mbp', 'edge-1', 'nl2', 'studio']);
  });

  it('defaults to the device Machine summary setting and keeps the widget’s own choice when set (R8)', () => {
    const device = {
      style: 'sparklines' as const,
      metrics: ['cpu', 'memory', 'disk'] as const,
    };
    expect(resolveFleetPresentation({}, device)).toEqual(device);
    expect(
      resolveFleetPresentation(
        { style: 'rings', metrics: ['disk', 'cpu', 'bogus'] },
        device,
      ),
    ).toEqual({ style: 'rings', metrics: ['cpu', 'disk'] });
  });
});

it('opens the Work volume from a Vitals disk row and a disk Metric without collecting anything', async () => {
  const sampledAt = Date.now();
  await seed(createMachineFixture({ id: 'm1', activeAt: sampledAt, daemonState: { resources } }));
  const root = { id: 'root', label: 'Root', mount: '/', totalBytes: 100e9, availableBytes: 80e9 };
  const work = { id: 'work', label: 'Work', mount: '/work', totalBytes: 100e9, availableBytes: 20e9 };
  boundary.rpc.mockImplementation(async ({ method }) => {
    if (method === RPC_METHODS.DAEMON_VITALS_WATCH) return new Promise(() => {});
    return {
      state: 'reporting',
      sample: { ...sample(sampledAt), disk: { reported: true, homeVolumeId: 'work', volumes: [root, work] } },
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
      attention: { level: 'calm', reasons: [] },
    };
  });

  const { router } = await import('expo-router');
  const { resolveMachinePageTab } = await import('../page/machinePageTabs');
  const vitals = await renderVitals('medium');
  const metric = await renderScreen(
    <MetaHost>
      <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')! }}>
        <MachineMetricWidget input={{ machine: { serverId: HOME, machineId: 'm1' }, metric: 'disk_free', volume: 'work' }}
          serverId={HOME} testID="metric" />
      </WidgetPresentationProvider>
    </MetaHost>,
  );
  for (const [screen, id] of [[vitals, 'vitals.disk'], [metric, 'metric.open']] as const) {
    await vi.waitFor(() => expect(screen.findByTestId(id)).toBeTruthy());
    await act(async () => screen.pressByTestId(id));
    const query = new URL(String(vi.mocked(router.push).mock.calls.at(-1)?.[0]), 'https://app.test').searchParams;
    expect(resolveMachinePageTab(Object.fromEntries(query)).params).toEqual({ id: 'storage', volumeId: 'work' });
  }
  expect(boundary.rpc.mock.calls.some(([rpc]) => rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET)).toBe(false);
});

describe('Metric widget configuration', () => {
  it('gives the chart the room at Wide and Medium and keeps per-core and the minute maximum for the sizes that have space', async () => {
    const { MachineVitalsHistoryV1Schema } = await import('@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1');
    const sampledAt = Date.now();
    await seed(createMachineFixture({ id: 'm1', active: true, activeAt: sampledAt, daemonState: { resources } }));
    const minute = Math.floor(sampledAt / 60_000) * 60_000;
    const history = MachineVitalsHistoryV1Schema.parse({
      range: '1h', bucketMs: 60_000,
      points: Array.from({ length: 6 }, (_, index) => ({
        t: minute - (6 - index) * 60_000, cpu: 10 + index, cpuMax: 30 + index,
        mem: 57e9, memMax: 60e9, lvl: 'calm', swp: null, rx: null, tx: null,
      })),
      today: { rxBytes: 0, txBytes: 0 },
    });
    boundary.rpc.mockImplementation(async ({ method }) => {
      if (method === 'daemon.vitals.watch') return new Promise(() => {});
      if (method === 'machines.vitals.history.get') return history;
      return { state: 'reporting', sample: sample(sampledAt), series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        attention: { level: 'calm', reasons: [] } };
    });
    const draw = (size: WidgetSizeV1) => (
      <MetaHost>
        <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}>
          <MachineMetricWidget input={{ machine: { serverId: HOME, machineId: 'm1' }, metric: 'cpu' }} serverId={HOME} testID="metric" />
        </WidgetPresentationProvider>
      </MetaHost>
    );
    const screen = await renderScreen(draw('tall'));
    for (const size of ['tall', 'wide', 'medium', 'large'] as const) {
      await screen.update(draw(size));
      await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-vitals-cpu')).not.toBeNull()); });
      await act(async () => {
        screen.findByTestId('machine-vitals-cpu-chart')!.props.onLayout({
          nativeEvent: { layout: { width: 400, height: 180, x: 0, y: 0 } },
        });
      });
      // Read a stored minute, not the current sample: rejected history cannot satisfy this.
      const bucketId = `machine-vitals-cpu-chart-plot-bucket-${minute - 5 * 60_000}`;
      await vi.waitFor(() => expect(screen.findHostByTestId(bucketId)).not.toBeNull());
      const bucket = screen.findHostByTestId(bucketId)!;
      const reading = bucket.props.accessibilityLabel ?? bucket.props['aria-label'];
      expect(reading).toContain('machineVitals.history.mean 11%');
      if (size === 'tall' || size === 'large') {
        expect(reading).toContain('machineVitals.history.maximum 31%');
        expect(screen.findByTestId('machine-vitals-per-core-toggle')).not.toBeNull();
      } else {
        expect(reading).not.toContain('machineVitals.history.maximum');
        expect(screen.findByTestId('machine-vitals-per-core-toggle')).toBeNull();
      }
    }
  });

  it('names its frame by the metric it shows, with that metric\'s mark, and draws no second label (lab rw M)', async () => {
    const sampledAt = Date.now();
    await seed(createMachineFixture({ id: 'm1', activeAt: sampledAt, daemonState: { resources } }));
    boundary.rpc.mockImplementation(async ({ method }) => {
      if (method === 'daemon.vitals.watch') return new Promise(() => {});
      return { state: 'reporting', sample: sample(sampledAt), series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        attention: { level: 'calm', reasons: [] } };
    });
    const lent: (WidgetFrameBodyIdentity | null)[] = [];
    const draw = (metric: string) => (
      <WidgetFrameBodyIdentityContext.Provider value={(identity) => { lent.push(identity); }}>
        <MetaHost>
          <WidgetPresentationProvider value={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}>
            <MachineMetricWidget input={{ machine: { serverId: HOME, machineId: 'm1' }, metric }} serverId={HOME} testID="metric" />
          </WidgetPresentationProvider>
        </MetaHost>
      </WidgetFrameBodyIdentityContext.Provider>
    );
    const screen = await renderScreen(draw('cpu'));
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-vitals-cpu')).not.toBeNull()); });
    expect(lent.at(-1)).toEqual({ title: 'machines.widgets.inputs.cpu', mark: 'cpu' });
    // The frame says "CPU"; the tile under it does not say it again.
    expect(screen.root.findAll((node) => Array.isArray(node.children) && node.children.includes('machineVitals.cpu.title'))).toHaveLength(0);
    await screen.update(draw('disk_free'));
    expect(lent.at(-1)).toEqual({ title: 'machines.widgets.inputs.diskFree', mark: 'hard-drives' });
    await screen.unmount();
  });

  it('keeps a selected disk and custom warning across Small and Medium, and never substitutes another disk when it disappears', async () => {
    const sampledAt = Date.now();
    await seed(
      createMachineFixture({
        id: 'm1',
        activeAt: sampledAt,
        daemonState: { resources },
      }),
    );
    const root = {
      id: 'root',
      label: 'Root',
      mount: '/',
      totalBytes: 100e9,
      availableBytes: 80e9,
    };
    const data = {
      id: 'data',
      label: 'Data',
      mount: '/data',
      totalBytes: 100e9,
      availableBytes: 20e9,
    };
    let volumes = [root, data];
    boundary.rpc.mockImplementation(async ({ method }) => {
      if (method === 'daemon.vitals.watch') return new Promise(() => {});
      if (method === 'machines.vitals.history.get')
        return {
          range: '1h',
          bucketMs: 60000,
          points: [],
          today: { rxBytes: 0, txBytes: 0 },
        };
      return {
        state: 'reporting',
        sample: {
          ...sample(sampledAt),
          disk: { reported: true, homeVolumeId: 'root', volumes },
        },
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        attention: { level: 'calm', reasons: [] },
      };
    });
    const draw = (size: WidgetSizeV1, warnAbove: number) => (
      <MetaHost>
        <WidgetPresentationProvider
          value={{ size, footprint: getWidgetSizeFootprintV1('home', size)! }}
        >
          <MachineMetricWidget
            input={{
              machine: { serverId: HOME, machineId: 'm1' },
              metric: 'disk_free',
              volume: 'data',
              warnAbove,
            }}
            serverId={HOME}
            testID="metric"
          />
        </WidgetPresentationProvider>
      </MetaHost>
    );
    const observe = machineResourceStore.observe;
    let activeSummaryObservers = 0;
    let peakSummaryObservers = 0;
    const observers = vi.spyOn(machineResourceStore, 'observe').mockImplementation((key, listener) => {
      const release = observe(key, listener);
      if (key.machineId !== 'm1' || key.view !== 'summary') return release;
      activeSummaryObservers++;
      peakSummaryObservers = Math.max(peakSummaryObservers, activeSummaryObservers);
      return () => {
        activeSummaryObservers--;
        release();
      };
    });
    const screen = await renderScreen(draw('small', 75)).finally(() => observers.mockRestore());
    const diskSummary = () =>
      screen.root.findAll(
        (node) => node.type === Reflect.get(MachineSummaryStrip, 'type'),
      )[0]?.props.availability?.summary?.disk;
    await act(async () => {
      await vi.waitFor(() =>
        expect(diskSummary()).toMatchObject({
          volumeId: 'data',
          availableBytes: 20e9,
          tone: 'warn',
        }),
      );
    });
    expect(screen.getTextContent()).toMatch(/20\sGB/);
    await screen.update(draw('medium', 75));
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.root.findAll(
            (node) => node.type === Reflect.get(DiskTile, 'type'),
          )[0]?.props.sample.disk.volumes,
        ).toEqual([data]),
      );
    });
    expect(screen.getTextContent()).toContain('20');
    await screen.update(draw('small', 85));
    await act(async () => {
      await vi.waitFor(() =>
        expect(diskSummary()).toMatchObject({
          volumeId: 'data',
          availableBytes: 20e9,
          tone: 'calm',
        }),
      );
    });
    volumes = [root];
    await act(async () =>
      machineResourceStore.retry({
        serverId: HOME,
        expectedAccountId: 'owner',
        machineId: 'm1',
        view: 'summary',
      }),
    );
    await act(async () => {
      await vi.waitFor(() =>
        expect(diskSummary()).toMatchObject({
          volumeId: null,
          availableBytes: null,
        }),
      );
    });
    expect(screen.getTextContent()).not.toMatch(/80\sGB/);
    await screen.unmount();
    expect(peakSummaryObservers).toBe(1);
  });
  it('reads the descriptor defaults (CPU, last hour) and the widget’s own choices', () => {
    expect(
      readMachineMetricWidgetConfig({
        machine: { serverId: HOME, machineId: 'm1' },
      }),
    ).toEqual({ metric: 'cpu', range: '1h', volume: null, warnAbove: null });
    expect(
      readMachineMetricWidgetConfig({
        metric: 'disk_free',
        range: '7d',
        volume: 'data',
        warnAbove: 85,
      }),
    ).toEqual({
      metric: 'disk_free',
      range: '7d',
      volume: 'data',
      warnAbove: 85,
    });
  });

  it('narrows the Overview’s disk tile to the chosen volume, and keeps an absent selection unmeasured', () => {
    const volume = (id: string) => ({
      id,
      label: id,
      mount: `/${id}`,
      totalBytes: 10,
      availableBytes: 5,
    });
    const base = {
      ...sample(1),
      disk: { reported: true, volumes: [volume('root'), volume('data')] },
    } as unknown as Parameters<typeof narrowToVolume>[0]; // A boundary-shaped sample; only the disk volumes matter here.
    expect(narrowToVolume(base, 'data').disk).toMatchObject({
      volumes: [{ id: 'data' }],
    });
    expect(narrowToVolume(base, 'missing').disk).toMatchObject({ volumes: [] });
  });
});
