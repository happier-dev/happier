import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MachineProcessesAnswerV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { DaemonMachineLiveStreamSourceAdmitResponseV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/relayStartRpcV1';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { LocalServiceActionRequestV1Schema } from '@happier-dev/protocol/local/services/actions/v1';

import { createDeferred, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS, parseLocalServiceDomainActionRpcRequest, readLocalServiceControlActionRequest } from '@happier-dev/protocol/actions/specs/localServices';
import {
  createHomeGovernanceHarness,
  createAccountTokenForTests,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest as publishTruthMachineInventory } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { MachinePageTabParams } from '@/components/machines/page/machinePageTabQuery';

import { buildLocalServiceInventoryRow } from '@/dev/testkit/fixtures/localServices';

const { Pressable } = await import('react-native');

function SharedPortConsumer(props: Readonly<{ port: number }>) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<boolean | null>(null);
  const entry = useMachinePortEntry({ port: props.port }, open);
  return (
    <>
      <Pressable testID="shared-port-demand" onPress={() => { entry.actions?.demand(); setOpen(true); }} />
      <Pressable testID="shared-port-result" accessibilityValue={{ text: String(result) }} />
      {entry.open ? <Pressable testID="shared-port-open" onPress={async () => { setResult(await entry.open!()); }} accessibilityHint={entry.offered?.openUnavailableReason ?? undefined} /> : null}
    </>
  );
}

import {
  createProcessesAnswer,
  processRow,
  PROCESSES_FIXTURE_BYTES,
} from '@/dev/testkit/fixtures/processesAnswerFixture';

// Instrument the React boundary while running the real hooks and subscription owners.
vi.mock('react', { spy: true });

installDisconnectedServerSocketBoundary();
// Reading a named Session's content is the network; these tests start no sync runtime.
vi.mock('@/sync/sync', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sync: { hydrateSessionListRows: async () => undefined, getAccountEncryptionObservationBinding: () => undefined },
}));
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
// Only the machine network is replaced; credential binding, the process store, Actions, approval policy and the tab run for real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  async () => {
    const { createServerScopedMachineRpcBoundaryMock } =
      await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(transport.rpc);
  },
);
// The live vitals stream is a second machine transport. Without one the store falls back as it does for an older CLI.
const vitalsStream = vi.hoisted(() => ({ current: null as null | ((input: { onDispatched(): void; onUpdate(update: unknown): void; signal?: AbortSignal }) => Promise<unknown>) }));
vi.mock('@/sync/domains/machines/resources/openMachineVitalsStream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/machines/resources/openMachineVitalsStream')>();
  return { ...actual, openMachineVitalsStream: (input: Parameters<typeof actual.openMachineVitalsStream>[0]) =>
    vitalsStream.current ? vitalsStream.current(input as never) : actual.openMachineVitalsStream(input) };
});
// The device class is a platform boundary; a test that asks for the phone composition sets it.
const device = vi.hoisted(() => ({ type: null as 'phone' | null }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
  return { ...actual, useDeviceType: (enabled = true) => {
    const platformType = actual.useDeviceType(enabled);
    return device.type ?? platformType;
  } };
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ renderCustomModals: true }).module;
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { Modal, ModalProvider } = await import('@/modal');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { machineProcessesStore } =
  await import('@/sync/domains/machines/processes/machineProcessesStore');
const { MachinePageStateContext } =
  await import('@/components/machines/page/machinePageContext');
const { MachinePortActionsProvider, useMachinePortEntry } = await import('@/components/machines/localServices/MachinePortActions');
const { MachineProcessesTab, ProcessesBarAccessory } = await import('./MachineProcessesTab');
const { MachinePagePresenceProvider, useMachinePageOnline } = await import('@/components/machines/page/machinePagePresence');
const { isMachineRequestReachabilityFailure, recordMachineRequestFailed, recordMachineRequestSucceeded } =
  await import('@/sync/domains/machines/reachability/machineReachability');

/** The tab as the Machine page mounts it: `online` from the page's one presence observer (`MachinePageScreen`). */
function PageProcessesTab(props: Omit<React.ComponentProps<typeof MachineProcessesTab>, 'online'>) {
  const online = useMachinePageOnline();
  return <>
    <Pressable testID="test-machine-page-online" accessibilityValue={{ text: String(online) }} />
    <MachineProcessesTab {...props} online={online} />
  </>;
}
const { SessionResourcesBody } = await import('@/components/sessions/panes/resources/SessionResourcesView');
const { SESSION_RESOURCES_SPECIMEN_SCENES, SPECIMEN_SESSION_ID } = await import('@/components/dev/sessionResources/sessionResourcesSpecimenFixtures');
const { useMachineDaemonReadTarget } = await import('@/sync/domains/machines/useMachineDaemonReadTarget');

/** The Session's Resources over the same admitted Account, Actions and dialogs as the Machine's Processes. */
function SessionResourcesConsumer(props: Readonly<{ serverId: string }>) {
  const { accountBinding } = useMachineDaemonReadTarget({ serverId: props.serverId, machineId: 'machine' });
  return <SessionResourcesBody serverId={props.serverId} machineId="machine" sessionId={SPECIMEN_SESSION_ID} machineName="leeroy-mbp" presentation="page"
    memoryTotal={64 * GB} cores={32} detail={SESSION_RESOURCES_SPECIMEN_SCENES['tab-partial']!.detail} connection="live" active
    binding={accountBinding} onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />;
}
await import('@/sync/ops/actions/defaultActionExecutor');
const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
const { measureMountedCollections } = await import('@/dev/testkit/render/renderInCollectionLayout');
const { PROCESS_ROW_EXIT_MS } = await import('./processesMotion');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');

const { GB, MB } = PROCESSES_FIXTURE_BYTES;

function machine(overrides: Partial<Machine> = {}): Machine {
  return createMachineFixture({
    id: 'machine',
    activeAt: Date.now(),
    storageMode: 'plain',
    isShared: false,
    metadata: {
      host: 'leeroy-mbp',
      platform: 'darwin',
      happyCliVersion: '0.3.0',
      happyHomeDir: '/Users/leeroy/.happier',
      homeDir: '/Users/leeroy',
    },
    access: {
      role: 'manage',
      custodian: { accountId: 'owner', displayName: 'Owner' },
      resourceMode: 'plain',
      accessState: 'ready',
    },
    daemonState: {
      resources: {
        v: 1,
        vitals: { state: 'reporting' },
        host: { logicalCores: 18, memoryTotalBytes: 128 * GB, bootedAt: 1 },
        attention: { level: 'calm', reasons: [] },
      },
    },
    ...overrides,
  });
}

type Rpc = Readonly<{ method: string; payload?: Record<string, unknown> }>;

async function mount(
  options: Readonly<{
    answer?: MachineProcessesAnswerV1;
    reply?: (rpc: Rpc, serverId: string) => unknown;
    machine?: Partial<Machine>;
    params?: Extract<MachinePageTabParams, { id: 'processes' }>;
    online?: boolean | null;
    waitForRows?: boolean;
    followParams?: boolean;
    createNodeMock?: NonNullable<Parameters<typeof renderScreen>[1]>['createNodeMock'];
    prefetchVitals?: boolean;
    askBeforeKill?: boolean;
    denyProcessGet?: boolean;
    askBeforeStop?: boolean;
    defaultStopApproval?: boolean;
    portStopApproval?: 'default' | 'ask';
    sharedPort?: number;
    previewAccess?: true;
    /** Session Resources in the tab's place. */
    sessionPane?: boolean;
    /** A wide page: the tab bar's end draws the tab's accessory beside the body. */
    barAccessory?: boolean;
    /** The page's presence decides `online`, as the Machine page does. */
    page?: boolean;
  }> = {},
) {
  const homeSuffix = Math.random().toString(36).slice(2);
  const serverId = await home.addHome({
    name: 'Processes Home',
    serverIdentityId: options.previewAccess ? `srv_processes_port_${homeSuffix}` : 'srv_processes_tab',
    serverUrl: `https://processes-tab-${homeSuffix}.test`,
    accountId: 'owner',
    currentAccount: true,
    localServicesEnabled: true,
  });
  // The person waived confirmation for these Actions on this device (their own approval setting, R41).
  home.answer(serverId, '/v2/account/settings', {
    body: {
      content: {
        t: 'plain',
        v: {
          actionsSettingsV1: {
            v: 1,
            actions: options.denyProcessGet ? { 'machines.processes.get': { enabled: false } } : {},
            approvalWaivedSurfaces: {
              ...(options.askBeforeStop || options.defaultStopApproval ? {} : { 'machines.processes.stop': ['ui'] }),
              ...(options.askBeforeKill ? {} : { 'machines.processes.kill': ['ui'] }),
              'machines.processes.leftBehind.cleanUp': ['ui'],
              ...(options.portStopApproval ? {} : { 'localServices.actions.terminateDetected': ['ui'] }),
              'localServices.actions.copyUrl': ['ui'],
            },
          },
        },
      },
      version: 1,
    },
  });
  const current = machine(options.machine);
  await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [current]);
  const answer = options.answer ?? createProcessesAnswer();
  transport.rpc.mockImplementation(async (rpc: Rpc) => {
    const reply = options.reply?.(rpc, serverId);
    if (reply !== undefined) return reply;
    if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST) return answer;
    // This Home has no relay. Settle source admission so Vitals can use its finite RPC.
    if (rpc.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) return {
      protocolVersion: 1,
      result: { ok: false, reasonCode: 'capture_source_unavailable' },
    } satisfies DaemonMachineLiveStreamSourceAdmitResponseV1;
    return new Promise(() => {});
  });
  if (options.reply) {
    // The receiving Machine is an HTTP boundary; admission and private carrier binding stay real.
    for (const actionId of ['localServices.preview.openOrCreate', 'localServices.actions.copyUrl', 'localServices.actions.terminateDetected'] as const) {
      await answerExternalActionAccountForHome(home, serverId, {
        machineId: 'machine', installationId: 'processes-machine-installation', actionId, tokenEpoch: 0,
        execute: input => {
          const domainRequest = parseLocalServiceDomainActionRpcRequest(actionId, input);
          const request = actionId === 'localServices.preview.openOrCreate'
            ? domainRequest?.success ? domainRequest.data : null
            : readLocalServiceControlActionRequest(actionId, input);
          if (!request) throw new Error('Invalid Local services HTTP fixture input');
          const method = actionId === 'localServices.preview.openOrCreate'
            ? RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE
            : LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS[actionId];
          const response = options.reply?.({ method, payload: request }, serverId);
          if (response === undefined) throw new Error('Missing Local services HTTP fixture response');
          return response;
        },
      });
    }
  }
  if (options.previewAccess) {
    home.answer(serverId, 'POST /v1/local-services/preview/preview-4000/access', { select: body => {
      expect(body).toEqual({ v: 1, kind: 'server_preview' });
      return { body: { v: 1, kind: 'server_preview', previewId: 'preview-4000', machineId: 'machine',
        accessUrl: ACCESS_URL_4000, expiresAt: 61_000 } };
    } });
    home.answer(serverId, 'POST /v1/local-services/preview/preview-8080/access', {
      status: 503,
      body: { error: 'preview_transport_unavailable', reasonCode: 'preview_private_route_unavailable' },
    });
  }
  if (options.prefetchVitals) {
    await machineResourceStore.read({
      serverId: resolveServerProfileScopeIdForIdentifier(serverId), expectedAccountId: 'owner', machineId: current.id, view: 'summary',
    });
  }
  const pageState = {
    target: {
      machineId: 'machine',
      requestedServerId: serverId,
      serverId,
      activeServerId: serverId,
      machine: current,
      machineName: 'leeroy-mbp',
      online: options.online === undefined ? true : options.online,
      isServerSwitching: false,
      isHydratingMachine: false,
      switchReady: true,
    },
    managedEnrolled: null,
    refreshKey: 0,
    reload: async () => {},
  } as unknown as React.ContextType<typeof MachinePageStateContext>;
  const setParams = vi.fn();
  function MountedProcessesTab() {
    const [params, setRenderedParams] = React.useState<MachinePageTabParams>(options.params ?? { id: 'processes' });
    return <MachineProcessesTab
      serverId={serverId}
      machineId="machine"
      machineName="leeroy-mbp"
      online={options.online === undefined ? true : options.online}
      params={params}
      setParams={next => {
        setParams(next);
        if (options.followParams) setRenderedParams(next);
      }}
      barAccessoryShown={options.barAccessory === true}
    />;
  }
  const screen = await renderScreen(
    <AuthProvider initialCredentials={{ token: createAccountTokenForTests('owner', { currentAccount: true }) }}>
<ModalProvider>
      <MachinePageStateContext.Provider value={pageState}>
        {options.sharedPort === undefined ? (
        <>
        {options.barAccessory ? (
          <Pressable testID="test-tab-bar-end">
            <ProcessesBarAccessory serverId={serverId} machineId="machine" online={options.online === undefined ? true : options.online}
              params={options.params ?? { id: 'processes' }} setParams={setParams} />
          </Pressable>
        ) : null}
        {options.sessionPane ? <SessionResourcesConsumer serverId={serverId} /> : options.page ? (
          <MachinePagePresenceProvider serverId={serverId} machineId="machine">
            <PageProcessesTab serverId={serverId} machineId="machine" machineName="leeroy-mbp"
              params={options.params ?? { id: 'processes' }} setParams={setParams} />
          </MachinePagePresenceProvider>
        ) : <MountedProcessesTab />}
        </>
        ) : (
          <MachinePortActionsProvider serverId={serverId} machineId="machine">
            <SharedPortConsumer port={options.sharedPort} />
          </MachinePortActionsProvider>
        )}
      </MachinePageStateContext.Provider>
    </ModalProvider>
    </AuthProvider>, { createNodeMock: options.createNodeMock },
  );
  // The Collection renders fitted rows after layout. Deliver layout as its data arrives.
  const size = { width: device.type === 'phone' ? 390 : 1200 };
  if (options.waitForRows !== false && options.sharedPort === undefined) {
    await waitForHomeGovernance(async () => {
      await measureMountedCollections(screen, size);
      expect(screen.root.findAll((node) => String(node.props.testID ?? '').startsWith('machine-processes-row-')).length).toBeGreaterThan(0);
    });
  } else {
    await measureMountedCollections(screen, size);
  }
  // FX77 makes the default direct; this scenario needs the person's explicit Account-owned Ask setting.
  if (options.askBeforeStop) await act(async () => { await home.requireUiApproval(serverId, 'machines.processes.stop'); });
  if (options.portStopApproval === 'ask') {
    await act(async () => { await home.requireUiApproval(serverId, 'localServices.actions.terminateDetected'); });
  }
  return { screen, serverId, setParams };
}

const textOf = (node: { children: unknown[] } | null): string =>
  !node
    ? ''
    : node.children
        .map((child) =>
          typeof child === 'string'
            ? child
            : textOf(child as { children: unknown[] }),
        )
        .join('');
const count = (text: string, needle: string) => text.split(needle).length - 1;
it('displays native ceiling utilization and the unverifiable count without inventing actionable rows', async () => {
  const answer = createProcessesAnswer();
  answer.unverifiableCount = 2;
  answer.owners[0].ceiling = { limitBytes: 4 * GB, usedBytes: 3 * GB, observedAtMs: answer.capturedAtMs, throttleCount5m: 7 };
  const { screen } = await mount({ answer });
  expect(screen.getTextContent()).toContain('3 GiB of 4 GiB');
  // The count is a fact about "Everything else", so it is that row's description, not a note under the table (R4-17).
  const everythingElse = screen.findByTestId('machine-processes-total-else');
  expect(everythingElse?.findAll((node) => node.props.testID === 'machine-processes-unverifiable')).not.toHaveLength(0);
  expect(screen.root.findAll(node => String(node.props.testID ?? '').startsWith('machine-processes-row-unknown'))).toHaveLength(0);
  const phone = await mount({ answer, params: { id: 'processes', page: 'owner', owner: answer.owners[0].rowId }, waitForRows: false });
  expect(phone.screen.findByTestId('machine-processes-ceiling-throttles')).not.toBeNull();
});
it('says on a phone under the table, not in its narrow name column, how many processes could not be attributed', async () => {
  device.type = 'phone';
  try {
    const answer = createProcessesAnswer();
    answer.unverifiableCount = 2;
    const { screen } = await mount({ answer });
    const inRow = screen.findByTestId('machine-processes-total-else')
      ?.findAll((node) => node.props.testID === 'machine-processes-unverifiable');
    expect(inRow).toHaveLength(0);
    expect(textOf(screen.findByTestId('machine-processes-unverifiable')))
      .toBe(t('machineProcesses.states.unverifiable', { count: 2 }));
  } finally {
    device.type = null;
  }
});
it('gives a process name two lines on a phone, where one beside the figures and the menu is ten letters', async () => {
  device.type = 'phone';
  try {
    const { screen } = await mount({ answer: createProcessesAnswer() });
    const names = screen.root.findAll((node) => node.props.numberOfLines === 2).map((node) => textOf(node));
    expect(names).toContain('Session');
  } finally {
    device.type = null;
  }
});
it('keeps the vitals above "Nothing running" while the machine is short on memory, and leaves a calm one quiet', async () => {
  const quiet = createProcessesAnswer();
  const nothing = { ...quiet, leftBehind: [], owners: quiet.owners.filter(owner => owner.owner.kind === 'happier') };
  const calm = await mount({ answer: nothing });
  expect(calm.screen.findByTestId('machine-processes-nothing')).not.toBeNull();
  // The state agrees with the table beneath it, which still lists Happier itself.
  expect(textOf(calm.screen.findByTestId('machine-processes-nothing'))).toContain('Only Happier is running on leeroy-mbp');
  expect(calm.screen.findByTestId('machine-processes-tile-memory')).toBeNull();
  const short = await mount({ answer: nothing, machine: { daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
    host: { logicalCores: 18, memoryTotalBytes: 128 * GB, bootedAt: 1 },
    attention: { level: 'needs_you', reasons: [{ key: 'memory', kind: 'memory_pressure', level: 'needs_you', since: 1, metric: 'memory',
      pressure: 'critical', swapping: true }] } } } } });
  expect(short.screen.findByTestId('machine-processes-nothing')).not.toBeNull();
  expect(short.screen.findByTestId('machine-processes-tile-memory')).not.toBeNull();
});
it('lists the one process of a single-process owner on its phone page, so it can be opened', async () => {
  const answer = createProcessesAnswer();
  const { screen } = await mount({ answer, params: { id: 'processes', page: 'owner', owner: 'service:website' }, waitForRows: false,
    machine: { daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
      host: { logicalCores: 18, effectiveCores: 1.26, memoryTotalBytes: 128 * GB, bootedAt: 1 },
      attention: { level: 'calm', reasons: [] } } } } });
  const row = await vi.waitFor(() => {
    const found = screen.findByTestId('machine-processes-owner-row-p:website');
    expect(found).not.toBeNull();
    return found;
  });
  expect(textOf(row)).toContain('1.2 GiB');
  expect(screen.getTextContent()).toContain(t('machineProcesses.phone.cpuOfCores', { cores: 1.26 }));
});
type Screen = Awaited<ReturnType<typeof mount>>['screen'];
/** The row's menu owner (DropdownMenu): choose an item the way a press on it does. */
function chooseMenuItem(screen: Screen, key: string, itemId: string) {
    const menu = screen.root.findAll(node => node.props.testID === `machine-processes-menu-${key}` && typeof node.props.onSelect === 'function')[0];
    if (!menu) throw new Error(`No menu for ${key}`);
    menu.props.onSelect(itemId);
    return menu;
}
const labelledRows = (screen: Screen) => [...new Set(screen.root.findAll(node => typeof node.props.testID === 'string'
    && typeof node.type === 'string' && /^machine-processes-label-[^:]+:[^:]+$/u.test(node.props.testID)).map(node => node.props.testID as string))];

beforeEach(async () => {
  await home.reset();
  machineProcessesStore.reset();
  transport.rpc.mockReset();
});
afterEach(async () => {
  standardCleanup();
  machineProcessesStore.reset();
  machineResourceStore.reset();
  await home.reset();
});

function machinePageOnline(screen: Screen) {
  return screen.findByTestId('test-machine-page-online')?.props.accessibilityValue?.text;
}

async function readPageMachineRequest(serverId: string) {
  const credential = await resolveServerCredentialAccountScope(serverId);
  if (credential.kind !== 'bound') throw new Error('Test Machine page Home has no credential scope');
  return { ...credential.scope, machineId: 'machine' };
}

describe('MachineProcessesTab', () => {
  it('keeps new rows seated across successive samples during a pointer hold', async () => {
    const { buildMachineProcessesView } = await import('./processesPresentation');
    const { useStableProcessOrder } = await import('./useStableProcessOrder');
    const rows = buildMachineProcessesView({
      answer: createProcessesAnswer(),
      scope: 'happier',
      sort: { key: 'memory', direction: 'descending' },
    }).items.filter(item => item.kind === 'leftBehind');
    const [newest, firstArrival, initial] = rows as [typeof rows[number], typeof rows[number], typeof rows[number]];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const hook = await renderHook(items => useStableProcessOrder(items, 'memory'), { initialProps: [initial] });
      await act(async () => { hook.getCurrent().onPointerMove(); });
      expect((await hook.rerender([firstArrival, initial])).items).toEqual([initial, firstArrival]);
      expect((await hook.rerender([newest, firstArrival, initial])).items).toEqual([initial, firstArrival, newest]);

      await act(async () => { await vi.runOnlyPendingTimersAsync(); });
      expect(hook.getCurrent().items).toEqual([newest, firstArrival, initial]);
      await hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks Kill on the Machine page once another request to an online Machine fails', async () => {
    const { screen, serverId } = await mount({ page: true, machine: { active: true, presenceProtocolVersion: 1 } });
    await vi.waitFor(() => expect(machinePageOnline(screen)).toBe('true'));
    const request = await readPageMachineRequest(serverId);
    // Another request to the Machine fails through its carrier's own verdict (`machineRpcWithServerScope`).
    await act(async () => {
      const failure = new RpcError('Home could not reach the Machine', 'target_unavailable');
      if (isMachineRequestReachabilityFailure(failure)) recordMachineRequestFailed(request);
    });
    await vi.waitFor(() => expect(machinePageOnline(screen)).toBe('false'));
    await act(async () => { screen.pressByTestId('machine-processes-row-o:session:refactor'); });
    const menu = await vi.waitFor(() => {
      const found = screen.root.findAll(node => node.props.testID === 'machine-processes-menu-p:vite' && Array.isArray(node.props.items))[0];
      expect(found).toBeDefined(); return found!;
    });
    expect(menu.props.items.find((item: { id: string }) => item.id === 'kill')).toMatchObject({
      disabled: true, subtitle: t('machineProcesses.menu.unavailable', { machine: 'leeroy-mbp' }) });
    expect(transport.rpc.mock.calls.some(call => call[0]?.method === RPC_METHODS.MACHINES_PROCESSES_KILL)).toBe(false);
  });

  it('offers Retry on the Machine page when Home could not reach an online Machine, and the Retry reads it', async () => {
    const firstReply = createDeferred<void>();
    let reachable = false;
    const { screen } = await mount({
      page: true,
      waitForRows: false,
      machine: { active: true, presenceProtocolVersion: 1 },
      reply: (rpc, serverId) => {
        if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_LIST) return undefined;
        return (async () => {
          await firstReply.promise;
          // The carrier verdict belongs to the same credential scope the Machine page observes.
          const request = await readPageMachineRequest(serverId);
          if (reachable) {
            recordMachineRequestSucceeded(request);
            return createProcessesAnswer();
          }
          const failure = new RpcError('Home could not reach the Machine', 'target_unavailable');
          if (isMachineRequestReachabilityFailure(failure)) recordMachineRequestFailed(request);
          throw failure;
        })();
      },
    });
    await vi.waitFor(() => expect(machinePageOnline(screen)).toBe('true'));
    await act(async () => { firstReply.resolve(); });
    await vi.waitFor(() => expect(machinePageOnline(screen)).toBe('false'));
    await act(async () => {
      await vi.waitFor(() => expect(screen.findByTestId('machine-processes-retry')).not.toBeNull());
    });
    expect(screen.findByTestId('machine-processes-offline-empty')).toBeNull();
    reachable = true;
    await act(async () => { screen.pressByTestId('machine-processes-retry'); });
    await act(async () => {
      await vi.waitFor(() => expect(screen.root.findAll(node =>
        String(node.props.testID ?? '').startsWith('machine-processes-row-')).length).toBeGreaterThan(0));
    });
    expect(machinePageOnline(screen)).toBe('true');
  });

  it('conceals hidden left-behind Session bylines and restores them after sharing', async () => {
    const { screen, serverId } = await mount({ params: { id: 'processes', filter: 'leftBehind' } });
    const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
    const previous = storage.getState();
    const row = createSessionListRenderableSessionFixture({ id: 'ended', metadata: {
      name: 'Private ended project', path: '/private-ended', host: 'host', machineId: 'machine',
    } });
    try {
      await act(async () => {
        storage.setState({ sessionListRowsByServerId: { ...previous.sessionListRowsByServerId, [serverId]: { [row.id]: row } } });
        storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
        storage.getState().setSessionTagAssignmentsOptimistic(serverId, row.id, ['private']);
      });
      expect(screen.getTextContent()).toContain('Private ended project');
      await act(async () => { setScreenSharingPrivacyActive(true); });
      expect(screen.getTextContent()).not.toContain('Private ended project');
      expect(screen.findByTestId('machine-processes-row-l:left-next')).not.toBeNull();
      await act(async () => { setScreenSharingPrivacyActive(false); });
      expect(screen.getTextContent()).toContain('Private ended project');
    } finally { setScreenSharingPrivacyActive(false); await screen.unmount(); storage.setState(previous, true); }
  });

  it('keeps native container inspection but offers no raw process Stop or Kill', async () => {
    const answer = createProcessesAnswer();
    const owner = answer.owners[0];
    owner.owner = { kind: 'container', serverId: 'home', machineId: 'machine', serviceId: 'production/web',
      containerId: 'a'.repeat(64), composeProject: 'production', composeService: 'web', environmentId: 'environment' };
    const { screen } = await mount({ answer });
    expect(screen.root.findAll(node => node.props.testID === `machine-processes-menu-o:${owner.rowId}`)).toHaveLength(0);
    await act(async () => { screen.pressByTestId(`machine-processes-row-o:${owner.rowId}`); });
    const menu = await vi.waitFor(() => {
      const found = screen.root.findAll(node => node.props.testID === 'machine-processes-menu-p:agent' && Array.isArray(node.props.items))[0];
      expect(found).toBeDefined(); return found!;
    });
    expect(menu.props.items.map((item: { id: string }) => item.id)).toContain('copy');
    expect(menu.props.items.map((item: { id: string }) => item.id)).not.toContain('kill');
    expect(transport.rpc.mock.calls.some(call => [RPC_METHODS.MACHINES_PROCESSES_KILL, RPC_METHODS.MACHINES_PROCESSES_STOP].includes(call[0]?.method))).toBe(false);
  });
  it('keeps mounted Processes snapshots stable and updates CPU and memory from its Account-qualified demand', async () => {
    const snapshots = new Set<() => unknown>();
    // Call the original hook rather than the mocked namespace's live forwarding wrapper.
    const { useSyncExternalStore } = await vi.importActual<typeof import('react')>('react');
    const observe = vi.spyOn(React, 'useSyncExternalStore').mockImplementation((subscribe, getSnapshot, getServerSnapshot) => {
      snapshots.add(getSnapshot);
      return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    });
    const errors = vi.spyOn(console, 'error');
    let sampledAt = Date.now();
    let cpu: number | null = 39;
    let availableBytes = 71 * GB;
    const expectStableSnapshots = () => {
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now');
      try {
        for (const getSnapshot of snapshots) {
          clock.mockReturnValue(now);
          const before = getSnapshot();
          // Wall time alone cannot change a snapshot between React consistency reads;
          // the shared presence deadline must publish its clock transition first.
          clock.mockReturnValue(now + 3_600_000);
          expect(getSnapshot()).toBe(before);
        }
      } finally {
        clock.mockRestore();
      }
    };
    const vitals = () => ({
      state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
        cpu: { reported: true, busyPct: cpu },
        memory: { reported: true, totalBytes: 128 * GB, availableBytes, usedBytes: 128 * GB - availableBytes, pressure: { level: 'calm', source: 'psi' } },
        disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 0, txBps: 0 } },
      series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] },
    });
    let push: ((update: unknown) => void) | undefined;
    vitalsStream.current = input => new Promise(resolve => {
      push = update => input.onUpdate(update);
      input.onDispatched();
      push({ v: 1, kind: 'snapshot', snapshot: vitals() });
      input.signal?.addEventListener('abort', () => resolve({ kind: 'closed', reasonCode: 'viewer_closed' }));
    });
    try {
      const { screen, serverId } = await mount();
      const key = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), expectedAccountId: 'owner', machineId: 'machine', view: 'summary' as const };
      await vi.waitFor(() => expect(machineResourceStore.getState(key).status).toBe('ready'));
      await vi.waitFor(() => expect(textOf(screen.findByTestId('machine-processes-tile-cpu'))).toContain('39'));
      expect(textOf(screen.findByTestId('machine-processes-tile-memory'))).toContain('71');
      expect(snapshots.size).toBeGreaterThan(0);
      expect([...snapshots].some(getSnapshot => getSnapshot() === machineResourceStore.getState(key))).toBe(true);
      expectStableSnapshots();

      sampledAt += 15_000;
      cpu = 51;
      availableBytes = 69 * GB;
      await act(async () => {
        push!({ v: 1, kind: 'sample', sample: vitals().sample });
      });
      expect(textOf(screen.findByTestId('machine-processes-tile-cpu'))).toContain('51');
      expect(textOf(screen.findByTestId('machine-processes-tile-memory'))).toContain('69');
      // A sample without a CPU figure (a gap between measurements) keeps the retained one, never "— %".
      sampledAt += 15_000;
      cpu = null;
      await act(async () => {
        push!({ v: 1, kind: 'sample', sample: vitals().sample });
      });
      expect(textOf(screen.findByTestId('machine-processes-tile-cpu'))).toContain('51');
      expect(textOf(screen.findByTestId('machine-processes-tile-cpu'))).not.toContain('—');
      expectStableSnapshots();
      expect(errors.mock.calls.filter(args => args.some(value => String(value).includes('getSnapshot should be cached')))).toEqual([]);
    } finally {
      vitalsStream.current = null;
      observe.mockRestore();
      errors.mockRestore();
    }
  });
  it('renders the browser engine and redacted driver in its existing row', async () => {
    const answer = createProcessesAnswer();
    const owner = answer.owners[0];
    owner.members.push(processRow('browser-main', 'runner', { role: 'browser', browserEngine: 'chromium', browserHelper: false,
      command: 'chromium --headless', driverLabel: 'node playwright test', memoryBytes: 10,
      browserGroup: { memberRefs: ['browser-main'], totals: { memoryBytes: 10, processCount: 1 } } }));
    const { screen } = await mount({ answer });
    await act(async () => { screen.pressByTestId(`machine-processes-row-o:${owner.rowId}`); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-p:browser-main')).not.toBeNull()); });
    // Collection paints controls and text beside its press target; the cell owns the visible row.
    const row = textOf(screen.findHostByTestId('machine-processes-row-p:browser-main:cell'));
    expect(row).toContain('Chromium');
    expect(row).toContain('node playwright test');
  });
  it('names an owned row by the display name the daemon gave it, beside its role and native name', async () => {
    const answer = createProcessesAnswer();
    const owner = answer.owners[0];
    owner.members.find((row) => row.ref === 'vite')!.displayName = 'Vite';
    const { screen } = await mount({ answer });
    await act(async () => { screen.pressByTestId(`machine-processes-row-o:${owner.rowId}`); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-p:vite')).not.toBeNull()); });
    const row = textOf(screen.findHostByTestId('machine-processes-row-p:vite:cell'));
    expect(row).toContain('Vite');
    expect(row).toContain('Dev server');
    // The command beside it carries the native name, once (lab b2).
    expect(row.split('node ')).toHaveLength(2);
    // A row with no display name keeps its role in words, and external wire rows still carry no command.
    expect(textOf(screen.findHostByTestId('machine-processes-row-p:tsgo:cell'))).toContain('Type checker');
  });
  it('opens a phone app group on its own page and offers each process there its Kill action', async () => {
    const answer = createProcessesAnswer({
      notHappier: [{ appGroup: 'Docker Desktop', members: [
        { name: 'com.docker.backend', appGroup: 'Docker Desktop', pid: 900, ref: 'docker-backend', memoryBytes: 640, cpuPercent: 0.1 },
        { name: 'com.docker.virtualization', appGroup: 'Docker Desktop', pid: 901, ref: 'docker-vm', memoryBytes: 5_000, cpuPercent: 0.4 },
      ] }],
    });
    const machine = { metadata: { host: 'leeroy-mbp', platform: 'darwin', happyCliVersion: '0.3.0', happyHomeDir: '/Users/leeroy/.happier',
      homeDir: '/Users/leeroy', resourcesPolicyV1: { v: 1, processes: { allProcessesVisible: true } } } as Machine['metadata'] };
    device.type = 'phone';
    try {
      const list = await mount({ answer, machine });
      await act(async () => { list.screen.pressByTestId('machine-processes-scope:all'); });
      await act(async () => { await vi.waitFor(() => expect(list.screen.findByTestId('machine-processes-row-a:Docker Desktop')).not.toBeNull()); });
      await act(async () => { list.screen.pressByTestId('machine-processes-row-a:Docker Desktop'); });
      expect(list.setParams).toHaveBeenLastCalledWith({ id: 'processes', page: 'app', app: 'Docker Desktop' });
      const page = await mount({ answer, machine, params: { id: 'processes', page: 'app', app: 'Docker Desktop' }, waitForRows: false });
      await act(async () => { await vi.waitFor(() => expect(page.screen.findByTestId('machine-processes-app-page')).not.toBeNull()); });
      await act(async () => { await vi.waitFor(() => expect(page.screen.findByTestId('machine-processes-app-row-m:docker-backend')).not.toBeNull()); });
      expect(page.screen.findByTestId('machine-processes-app-row-m:docker-vm')).not.toBeNull();
      expect(page.screen.root.findAll(node => node.props.testID === 'machine-processes-menu-m:docker-backend' && Array.isArray(node.props.items))[0]!.props.items
        .map((item: { title: string }) => item.title)).toEqual(['Copy name', 'Kill process…']);
    } finally {
      device.type = null;
    }
  });
  it('shows a matching external app’s processes and figures when searching All processes, never a zero match', async () => {
    const answer = createProcessesAnswer({
      notHappier: [{ appGroup: 'Docker Desktop', members: [
        { name: 'com.docker.backend', appGroup: 'Docker Desktop', pid: 900, ref: 'docker-backend', memoryBytes: 640, cpuPercent: 0.1 },
      ] }],
    });
    const { screen } = await mount({ answer, machine: { metadata: { host: 'leeroy-mbp', platform: 'darwin', happyCliVersion: '0.3.0',
      happyHomeDir: '/Users/leeroy/.happier', homeDir: '/Users/leeroy', resourcesPolicyV1: { v: 1, processes: { allProcessesVisible: true } } } as Machine['metadata'] } });
    await act(async () => { screen.pressByTestId('machine-processes-scope:all'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-a:Docker Desktop')).not.toBeNull()); });
    await act(async () => { screen.changeTextByTestId('machine-processes-search', 'backend'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-m:docker-backend')).not.toBeNull()); });
    expect(textOf(screen.findByTestId('machine-processes-total-match'))).toContain('1');
    expect(textOf(screen.findByTestId('machine-processes-total-match'))).not.toContain('0 of');
  });
  it('keeps the branch opened by hand when clearing a search that revealed another branch', async () => {
    const answer = createProcessesAnswer({
      notHappier: [
        { appGroup: 'Docker Desktop', members: [
          { name: 'docker-backend', appGroup: 'Docker Desktop', pid: 900, ref: 'docker-backend', memoryBytes: 640, cpuPercent: 0.1 },
        ] },
        { appGroup: 'OrbStack', members: [
          { name: 'orbstack-backend', appGroup: 'OrbStack', pid: 901, ref: 'orbstack-backend', memoryBytes: 420, cpuPercent: 0.1 },
        ] },
      ],
    });
    const current = machine();
    const { screen } = await mount({
      answer,
      machine: { metadata: { ...current.metadata, resourcesPolicyV1: { v: 1, processes: { allProcessesVisible: true } } } as Machine['metadata'] },
    });
    await act(async () => { screen.pressByTestId('machine-processes-scope:all'); });
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-a:Docker Desktop')).not.toBeNull());
    await act(async () => { screen.pressByTestId('machine-processes-row-a:Docker Desktop'); });
    expect(screen.findByTestId('machine-processes-row-m:docker-backend')).not.toBeNull();
    expect(screen.findByTestId('machine-processes-row-m:orbstack-backend')).toBeNull();

    await act(async () => { screen.changeTextByTestId('machine-processes-search', 'backend'); });
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-m:orbstack-backend')).not.toBeNull());
    await act(async () => { screen.changeTextByTestId('machine-processes-search', ''); });
    expect(screen.findByTestId('machine-processes-row-m:docker-backend')).not.toBeNull();
    expect(screen.findByTestId('machine-processes-row-m:orbstack-backend')).toBeNull();
  });

  it('does not open an empty detail under an external app’s member (it has nothing to peek)', async () => {
    const answer = createProcessesAnswer({
      notHappier: [{ appGroup: 'Docker Desktop', members: [
        { name: 'com.docker.backend', appGroup: 'Docker Desktop', pid: 900, ref: 'docker-backend', memoryBytes: 640, cpuPercent: 0.1 },
      ] }],
    });
    const { screen } = await mount({ answer, machine: { metadata: { host: 'leeroy-mbp', platform: 'darwin', happyCliVersion: '0.3.0',
      happyHomeDir: '/Users/leeroy/.happier', homeDir: '/Users/leeroy', resourcesPolicyV1: { v: 1, processes: { allProcessesVisible: true } } } as Machine['metadata'] } });
    await act(async () => { screen.pressByTestId('machine-processes-scope:all'); });
    await act(async () => { screen.changeTextByTestId('machine-processes-search', 'backend'); });
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(screen.findByTestId('machine-processes-row-m:docker-backend')).not.toBeNull();
    });
    await act(async () => { screen.pressByTestId('machine-processes-row-m:docker-backend'); });
    expect(screen.findByTestId('machine-processes-row-m:docker-backend:peek-cell')).toBeNull();
  });
  it.each([
    { id: 'processes' as const },
    { id: 'processes' as const, page: 'owner' as const, owner: 'session:refactor' },
  ])('shows offline without a loading surface when no process answer exists ($page)', async (params) => {
    const { screen } = await mount({ online: false, waitForRows: false, params });
    expect(screen.findByTestId('machine-processes-offline-empty')).not.toBeNull();
    // The page header says Offline (or Asleep); the tab says only what that means here, in the page's one notice.
    expect(screen.getTextContent()).not.toContain(t('machineProcesses.states.offlineTitle', { machine: 'leeroy-mbp' }));
    expect(screen.getTextContent()).toContain(t('machineProcesses.states.offlineReason'));
    expect(screen.findByTestId('machine-processes-table')).toBeNull();
    expect(transport.rpc.mock.calls.some(([rpc]: readonly unknown[]) => typeof rpc === 'object' && rpc !== null && 'method' in rpc
      && (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST || rpc.method === RPC_METHODS.DAEMON_PROCESSES_WATCH))).toBe(false);
  });

  it('keeps unknown presence distinct from offline while no process answer can be read', async () => {
    const { screen } = await mount({ online: null, waitForRows: false });
    expect(screen.findByTestId('machine-processes-unknown') !== null).toBe(true);
    expect(screen.findByTestId('machine-processes-offline-empty')).toBeNull();
    expect(transport.rpc.mock.calls.some(([rpc]: readonly unknown[]) => typeof rpc === 'object' && rpc !== null && 'method' in rpc
      && (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST || rpc.method === RPC_METHODS.DAEMON_PROCESSES_WATCH))).toBe(false);
  });

  it('explains a connected predecessor missing the process operation instead of a failed request', async () => {
    const { screen } = await mount({ waitForRows: false, reply: (rpc) => {
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST) throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
    } });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-older')).not.toBeNull()); });
    expect(screen.findByTestId('machine-processes-error')).toBeNull();
  });

  it('leads with the tiles and the Guard line, then the scope and search toolbar over the table (lab b2)', async () => {
    const { screen } = await mount();
    const ids = screen.root.findAll((node) => typeof node.props.testID === 'string').map((node) => node.props.testID as string);
    const at = (id: string) => ids.indexOf(id);
    expect(at('machine-processes-tile-memory')).toBeGreaterThan(-1);
    expect(at('machine-processes-guard-line')).toBeGreaterThan(at('machine-processes-tile-memory'));
    expect(at('machine-processes-scope:happier')).toBeGreaterThan(at('machine-processes-guard-line'));
  });

  it('says its freshness once, at the end of a wide page\'s tab bar, and leaves the body without it', async () => {
    const { screen } = await mount({ barAccessory: true });
    await act(async () => {
      await vi.waitFor(() => expect(textOf(screen.findByTestId('test-tab-bar-end'))).toContain(t('machineProcesses.sampledWhileLooking')));
    });
    expect(textOf(screen.findByTestId('machine-processes'))).not.toContain(t('machineProcesses.sampledWhileLooking'));
  });

  it('shows checking until the first process answer arrives, then becomes live', async () => {
    await import('@/sync/ops/actions/defaultActionExecutor');
    let answer!: (value: MachineProcessesAnswerV1) => void;
    const pending = new Promise<MachineProcessesAnswerV1>((resolve) => { answer = resolve; });
    const { screen, serverId } = await mount({ waitForRows: false, reply: (rpc) =>
      rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST ? pending : undefined });
    const current = machine();
    publishMachineActivityForTest([current]);
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]); });
    expect(screen.findByTestId('machine-processes-checking')).not.toBeNull();
    expect(screen.findByTestId('machine-processes-live')).toBeNull();
    await act(async () => { answer(createProcessesAnswer()); });
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-live')).not.toBeNull());
    expect(screen.findByTestId('machine-processes-checking')).toBeNull();
  });

  it.each(['none', 'own', 'shared'] as const)('keeps owner-page Back available and dispatches Stop when it has a target (%s process)', async (process) => {
    const hasRoot = process !== 'none';
    await import('@/sync/ops/actions/defaultActionExecutor');
    const answer = createProcessesAnswer();
    const owner = answer.owners.find(row => row.rowId === 'session:refactor')!;
    if (!hasRoot) delete owner.root;
    if (process === 'shared') owner.hostedSession = true;
    const stops: unknown[] = [];
    const { screen, serverId, setParams } = await mount({
      answer, params: { id: 'processes', page: 'owner', owner: owner.rowId }, waitForRows: false,
      reply: (rpc) => {
        if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_STOP) return undefined;
        stops.push(rpc.payload);
        return { status: 'ended', outcomes: [{ ref: 'runner', outcome: 'ended' }] };
      },
    });
    const current = machine();
    publishMachineActivityForTest([current]);
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]); });
    await vi.waitFor(() => expect(screen.findHostByTestId('machine-processes-owner-page')).not.toBeNull());
    const stop = screen.root.findAll(node => node.props.title === t('machineProcesses.menu.stopSession') && node.props.onPress)[0];
    if (hasRoot) {
      expect(stop).toBeDefined();
      await act(async () => { stop!.props.onPress(); });
      await vi.waitFor(() => expect(stops).toEqual([expect.objectContaining({ targets: [
        { ref: 'runner', expect: { level: 'proven', owner: owner.owner } },
      ] })]));
    } else {
      expect(stop).toBeUndefined();
      await act(async () => { screen.pressByTestId('machine-processes-back'); });
      expect(stops).toEqual([]);
    }
    expect(setParams).toHaveBeenCalledWith({ id: 'processes' });
  });

  it('keeps the terminal owner page free of Session resume advice', async () => {
    const answer = terminalPortsAnswer();
    answer.owners = answer.owners.map(owner => owner.rowId === 'terminal:dev'
      ? { ...owner, root: { ref: owner.members[0]!.ref, level: 'proven' as const } }
      : owner);
    const { screen, serverId } = await mount({
      answer, params: { id: 'processes', page: 'owner', owner: 'terminal:dev' }, waitForRows: false,
    });
    const current = machine();
    publishMachineActivityForTest([current]);
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]); });
    await vi.waitFor(() => expect(screen.findHostByTestId('machine-processes-owner-page')).not.toBeNull());
    expect(screen.findByTestId('machine-processes-back')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(t('machineProcesses.phone.ownerFoot'));
  });

  it('returns from phone Process Detail to the process control that opened it', async () => {
    const focused: string[] = [];
    const processId = 'machine-processes-owner-row-p:shell';
    const { screen, serverId } = await mount({
      params: { id: 'processes', page: 'owner', owner: 'session:refactor' },
      waitForRows: false,
      followParams: true,
      createNodeMock: ({ props }) => ({
        focus: () => { if (typeof props.testID === 'string') focused.push(props.testID); },
      }),
    });
    const current = machine();
    publishMachineActivityForTest([current]);
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]); });
    await vi.waitFor(() => expect(screen.findHostByTestId(processId)).not.toBeNull());
    await act(async () => { screen.pressByTestId(processId); });
    await vi.waitFor(() => expect(screen.findHostByTestId('machine-processes-detail-shell')).not.toBeNull());

    const back = screen.findHostByTestId('machine-processes-back');
    expect.soft(back?.props.role ?? back?.props.accessibilityRole).toBe('button');
    await act(async () => { screen.pressByTestId('machine-processes-back'); });
    await vi.waitFor(() => expect(screen.findHostByTestId(processId)).not.toBeNull());
    expect(screen.findHostByTestId('machine-processes-detail-shell')).toBeNull();
    expect(focused).toEqual([processId]);
  });

  it('returns from the phone owner page to the list row that opened it', async () => {
    const focused: string[] = [];
    device.type = 'phone';
    try {
      const { screen } = await mount({
        followParams: true,
        createNodeMock: ({ props }) => ({
          scrollTo: () => {},
          focus: () => { if (typeof props.testID === 'string') focused.push(props.testID); },
        }),
      });
      const ownerId = 'machine-processes-row-o:session:refactor';
      await screen.pressByTestIdAsync(ownerId);
      expect(screen.findHostByTestId('machine-processes-owner-page')).not.toBeNull();
      focused.length = 0;
      await screen.pressByTestIdAsync('machine-processes-back');
      await measureMountedCollections(screen, { width: 390 });
      expect(screen.findHostByTestId('machine-processes-owner-page')).toBeNull();
      await vi.waitFor(() => expect(focused).toContain(ownerId), { timeout: 5_000 });
    } finally {
      device.type = null;
    }
  });

  it.each([null, 0])('keeps unknown owner meters distinct from measured zero (%s)', async (value) => {
    await import('@/sync/ops/actions/defaultActionExecutor');
    const answer = createProcessesAnswer();
    const owner = answer.owners[0]!;
    if (value === null) delete owner.totals.cpuPercent;
    else owner.totals.cpuPercent = value;
    owner.totals.memoryBytes = value;
    const { screen, serverId } = await mount({ answer, params: { id: 'processes', page: 'owner', owner: owner.rowId }, waitForRows: false });
    const current = machine();
    publishMachineActivityForTest([current]);
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]); });
    const page = await vi.waitFor(() => {
      const ownerPage = screen.findHostByTestId('machine-processes-owner-page');
      expect(ownerPage).not.toBeNull();
      return ownerPage!;
    });
    const descriptions = page.findAll(node => node.props.accessible === true)
      .map(node => node.props.accessibilityLabel);
    const cpu = t('machineProcesses.tiles.cpu');
    const memory = t('machineProcesses.tiles.memory');
    const unknown = t('common.unknown');
    expect(descriptions).toEqual(expect.arrayContaining(value === null
      ? [`${cpu} ${unknown}`, `${memory} ${unknown}`]
      : [`${cpu} 0%`, expect.stringMatching(new RegExp(`^${memory} 0 \\S+$`, 'u'))]));
  });

  it.each([
    ['error', new Error('request failed')],
    ['older', new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND)],
  ])('does not claim live or checking after the first read settles as %s', async (state, error) => {
    await import('@/sync/ops/actions/defaultActionExecutor');
    const { screen, serverId } = await mount({ waitForRows: false, reply: (rpc) => {
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST) throw error;
    } });
    const current = machine();
    publishMachineActivityForTest([current]);
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`machine-processes-${state}`)).not.toBeNull()); });
    expect(screen.findByTestId('machine-processes-live')).toBeNull();
    expect(screen.findByTestId('machine-processes-checking')).toBeNull();
  });

  it('shows the typed Process read refusal on the error card', async () => {
    await import('@/sync/ops/actions/defaultActionExecutor');
    const { screen, serverId } = await mount({ waitForRows: false, reply: (rpc) => {
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST) {
        return { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
      }
    } });
    const current = machine();
    publishMachineActivityForTest([current]);
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [current]); });
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    await act(async () => { await vi.waitFor(() => {
      const card = screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'machine-processes-error');
      expect(card?.props.diagnosticCode).toBe('permission_denied');
    }); });
  });

  it('lists each owner with its own totals, opens one in place, and closes on Happier in total', async () => {
    const { screen } = await mount();
    // Owners carry their totals; what they started stays folded until the owner is opened.
    expect(
      screen.findByTestId('machine-processes-row-o:service:website'),
    ).not.toBeNull();
    expect(
      textOf(
        screen.findByTestId('machine-processes-memory-o:session:refactor'),
      ),
    ).toBe('3.75 GiB');
    expect(screen.findByTestId('machine-processes-row-p:tsgo')).toBeNull();
    await act(async () => {
      screen.pressByTestId('machine-processes-row-o:session:refactor');
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('machine-processes-row-p:tsgo'),
        ).not.toBeNull(),
      );
    });
    // The runner is the owner row itself, never a child of it.
    expect(screen.findByTestId('machine-processes-row-p:runner')).toBeNull();
    expect(screen.getTextContent()).toContain('Happier in total');
    expect(
      textOf(screen.findByTestId('machine-processes-total-happier-memory')),
    ).toBe('5.13 GiB');
  });

  it('narrows Happier\u2019s work to one Kind from the toolbar select, offering only the kinds it holds', async () => {
    const { screen } = await mount();
    const select = () => screen.root.findAll((node) => node.props.testID === 'machine-processes-kind' && Array.isArray(node.props.choices))[0]!;
    expect(select().props.choices.map((choice: { id: string }) => choice.id)).toEqual(['all', 'session', 'service', 'happier']);
    await act(async () => { select().props.onSelect('service'); });
    expect(screen.findByTestId('machine-processes-row-o:service:website')).not.toBeNull();
    expect(screen.findByTestId('machine-processes-row-o:session:refactor')).toBeNull();
    await act(async () => { select().props.onSelect('all'); });
    expect(screen.findByTestId('machine-processes-row-o:session:refactor')).not.toBeNull();
  });

  it('keeps the totals figures on a phone, where the rows say memory beside their name', async () => {
    device.type = 'phone';
    try {
      const { screen } = await mount();
      expect(textOf(screen.findByTestId('machine-processes-memory-o:session:refactor'))).toBe('3.75 GiB');
      expect(textOf(screen.findByTestId('machine-processes-total-happier-memory'))).toBe('5.13 GiB');
    } finally {
      device.type = null;
    }
  });

  it('keeps Memory, CPU with its load and Started by Happier in the one stat card on a phone (D5-12)', async () => {
    device.type = 'phone';
    try {
      const { screen } = await mount({ prefetchVitals: true, reply: ({ method }) => method === RPC_METHODS.MACHINES_VITALS_GET ? {
        state: 'reporting', sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000,
          cpu: { reported: true, busyPct: 39, load1: 2.5 },
          memory: { reported: true, totalBytes: 128 * GB, availableBytes: 71 * GB, usedBytes: 57 * GB, pressure: { level: 'calm', source: 'psi' } },
          disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 0, txBps: 0 } },
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] },
      } : undefined });
      await waitForHomeGovernance(() => expect(textOf(screen.findByTestId('machine-processes-tile-cpu'))).toContain('39'));
      expect(textOf(screen.findByTestId('machine-processes-tile-cpu'))).toContain('2.5');
      expect(screen.findByTestId('machine-processes-tile-memory')).not.toBeNull();
      expect(screen.findByTestId('machine-processes-tile-happier')).not.toBeNull();
    } finally {
      device.type = null;
    }
  });

  it.each(['transport', 'read_failed'] as const)('shows when the held rows were captured after a %s failure', async failure => {
    let lists = 0;
    const answer = createProcessesAnswer();
    const { screen } = await mount({
      answer,
      reply: (rpc) => {
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST) lists += 1;
        // The machine answers the first read, then stops answering.
        if (rpc.method === RPC_METHODS.DAEMON_PROCESSES_WATCH) return failure === 'transport' ? Promise.reject(new Error('timeout')) : {
          changed: true, answer: { ...answer, capturedAtMs: answer.capturedAtMs + 1_000,
            state: 'unavailable', reason: 'read_failed', owners: [], leftBehind: [] },
        };
        return undefined;
      },
    });
    await act(async () => {
      await vi.waitFor(() => expect(screen.findByTestId('machine-processes-stale')).not.toBeNull());
    });
    // One cause, one place: the chip says when and offers Retry; no second strip, no "Live", rows at full strength.
    expect(textOf(screen.findByTestId('machine-processes-stale'))).toContain('Retry');
    expect(screen.findByTestId('machine-processes-live')).toBeNull();
    expect(screen.getTextContent()).not.toContain('Live');
    expect(screen.findByTestId('machine-processes-row-o:session:refactor')).not.toBeNull();
    const menu = screen.root.findAll(node => node.props.testID === 'machine-processes-menu-o:service:website' && Array.isArray(node.props.items))[0];
    expect(menu?.props.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'stop', disabled: true }),
      expect.objectContaining({ id: 'kill-tree', disabled: true }),
    ]));
    const before = lists;
    await act(async () => {
      screen.pressByTestId('machine-vitals-retry');
    });
    await act(async () => {
      await vi.waitFor(() => expect(lists).toBeGreaterThan(before));
    });
  });

  it.each(['owner', 'process'] as const)('shows retained figures and retries on the pushed %s page', async page => {
    const current = machine();
    publishMachineActivityForTest([current]);
    const answer = createProcessesAnswer();
    let lists = 0;
    let sentFailure = false;
    let capturedAtMs = answer.capturedAtMs;
    const { screen } = await mount({
      params: page === 'owner'
        ? { id: 'processes', page, owner: 'session:refactor' }
        : { id: 'processes', page, owner: 'session:refactor', process: 'shell' },
      waitForRows: false,
      answer,
      reply: rpc => {
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_LIST) {
          lists += 1;
          capturedAtMs += 1_000;
          return { ...answer, capturedAtMs };
        }
        if (rpc.method !== RPC_METHODS.DAEMON_PROCESSES_WATCH || sentFailure) return undefined;
        sentFailure = true;
        capturedAtMs += 1_000;
        return { changed: true, answer: { ...answer, capturedAtMs, state: 'unavailable', reason: 'read_failed', owners: [], leftBehind: [] } };
      },
    });
    const pageId = `machine-processes-${page}-page`;
    await vi.waitFor(() => expect(screen.findHostByTestId(pageId)).not.toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-stale')).not.toBeNull());
    expect(textOf(screen.findByTestId('machine-processes-stale'))).toContain('As of');
    const beforeRetry = lists;
    await screen.pressByTestIdAsync('machine-vitals-retry');
    await vi.waitFor(() => expect(lists).toBeGreaterThan(beforeRetry));
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-live')).not.toBeNull());
    expect(screen.findHostByTestId(pageId)).not.toBeNull();
  });

  it('shows a Stop refusal that lands after returning from the owner page', async () => {
    retirePresentationNotice();
    publishMachineActivityForTest([machine()]);
    const reply = createDeferred<unknown>();
    const { screen } = await mount({
      params: { id: 'processes', page: 'owner', owner: 'session:refactor' },
      followParams: true,
      waitForRows: false,
      reply: rpc => rpc.method === RPC_METHODS.MACHINES_PROCESSES_STOP ? reply.promise : undefined,
    });
    await vi.waitFor(() => expect(screen.findHostByTestId('machine-processes-owner-page')).not.toBeNull());
    const stop = screen.root.findAll(node => node.props.title === t('machineProcesses.menu.stopSession') && node.props.onPress)[0]!;
    await act(async () => { stop.props.onPress(); });
    await measureMountedCollections(screen, { width: 390 });
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-o:session:refactor')).not.toBeNull());
    await vi.waitFor(() => expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === RPC_METHODS.MACHINES_PROCESSES_STOP)).toBe(true));
    await act(async () => { reply.reject(new RpcError('Stop denied', RPC_ERROR_CODES.FORBIDDEN)); });
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
      key: 'machine-processes:stop:o:session:refactor',
      severity: 'warning',
      message: t('errors.permissionDenied'),
    }));
    expect(screen.findByTestId('machine-processes-row-o:session:refactor')).not.toBeNull();
  });

  it.each(['missing target', 'code-less refusal'] as const)('shows a Session Resources Stop notice for %s', async kind => {
    retirePresentationNotice();
    const { screen } = await mount({
      sessionPane: true,
      reply: rpc => rpc.method === RPC_METHODS.MACHINES_PROCESSES_STOP ? {
        status: 'refused',
        outcomes: kind === 'missing target' ? [] : [{
          ref: (rpc.payload!.targets as { ref: string }[])[0]!.ref,
          outcome: 'refused',
        }],
      } : undefined,
    });
    await screen.pressByTestIdAsync('session-resources-stop');
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
      key: expect.stringMatching(/^machine-processes:stop:/),
      severity: 'warning',
      message: t('machineProcesses.results.failedReason'),
    }));
    expect(screen.findByTestId('session-resources-stop')).not.toBeNull();
  });

  it.each([true, false])('keeps the saved visibility on failure and lets the person retry (was %s)', async wasVisible => {
    retirePresentationNotice();
    const savedPolicy = { v: 1, processes: { allProcessesVisible: wasVisible } };
    let writes = 0;
    const { screen } = await mount({
      params: { id: 'processes', scope: 'all' },
      waitForRows: false,
      machine: { metadata: { ...machine().metadata!, resourcesPolicyV1: savedPolicy } as Machine['metadata'] },
      reply: rpc => {
        if (rpc.method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
        writes += 1;
        if (writes === 1) {
          if (!wasVisible) throw new Error('Policy transport failed');
          return { status: 'conflict', policy: savedPolicy, revision: 10 };
        }
        return { status: 'applied', policy: { v: 1, processes: { allProcessesVisible: !wasVisible } }, revision: 11 };
      },
    });
    const control = wasVisible ? 'machine-processes-turn-off' : 'machine-processes-all-on';
    await vi.waitFor(() => expect(screen.findByTestId(control)).not.toBeNull());
    await screen.pressByTestIdAsync(control);
    await vi.waitFor(() => expect(writes).toBe(1));
    expect(screen.findByTestId(control)).not.toBeNull();
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
      severity: 'warning',
      message: t('machineVitals.alerts.saveFailed'),
    }));
    await screen.pressByTestIdAsync(control);
    await vi.waitFor(() => expect(writes).toBe(2));
    await vi.waitFor(() => expect(screen.findByTestId(
      wasVisible ? 'machine-processes-turn-off' : 'machine-processes-all-on',
    )).toBeNull());
    if (!wasVisible) expect(screen.findByTestId('machine-processes-turn-off')).not.toBeNull();
    else expect(screen.findByTestId('machine-processes-all-on')).toBeNull();
  });

  it('labels only what it cannot prove', async () => {
    const { screen } = await mount();
    await screen.pressByTestIdAsync('machine-processes-row-o:session:refactor');
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-processes-row-p:vite')).not.toBeNull());
    expect(labelledRows(screen)).toEqual(['machine-processes-label-p:vite']);
    const text = screen.getTextContent();
    expect(text).toContain('Likely');
    expect(text).not.toContain('Proven');
  });

  it('recounts Left behind to the rows a search leaves, and its cleanup echoes exactly those', async () => {
    const cleanups: unknown[] = [];
    const { screen } = await mount({
      reply: (rpc) => {
        if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_LEFT_BEHIND_CLEAN_UP)
          return undefined;
        cleanups.push(rpc.payload);
        return {
          ended: [{ ref: 'left-postgres', freedBytes: 150 * 1024 * 1024 }],
          skipped: [],
        };
      },
    });
    expect(screen.getTextContent()).toContain('Clean up 3 · 1.37 GiB');
    await act(async () => {
      screen.changeTextByTestId('machine-processes-search', 'postgres');
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(screen.getTextContent()).toContain('Clean up 1 · 150 MiB'),
      );
    });
    expect(screen.findByTestId('machine-processes-row-l:left-next')).toBeNull();
    expect(
      screen.findByTestId('machine-processes-row-l:left-postgres'),
    ).not.toBeNull();
    await act(async () => {
      screen.pressByTestId('machine-processes-tile-left-behind');
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(screen.findByTestId('machine-processes-review')).not.toBeNull(),
      );
    });
    expect(
      textOf(screen.findByTestId('machine-processes-review-summary')),
    ).toContain('1 of 1 selected');
    await act(async () => {
      screen.pressByTestId('machine-processes-review-confirm');
    });
    await act(async () => {
      await vi.waitFor(() => expect(cleanups).toHaveLength(1));
    });
    expect(cleanups[0]).toMatchObject({
      machineId: 'machine',
      refs: ['left-postgres'],
    });
  });

  it('reports the exact cleanup counts when skipped processes have different outcomes', async () => {
    retirePresentationNotice();
    const answer = createProcessesAnswer();
    answer.leftBehind.push({ ...answer.leftBehind[0]!, pid: 8150, ref: 'left-unreadable', rowId: 'left-unreadable' });
    const { screen } = await mount({ answer, reply: rpc => {
      if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_LEFT_BEHIND_CLEAN_UP) return undefined;
      const refs = rpc.payload!.refs as string[];
      return { ended: [{ ref: refs[0], freedBytes: 150 * 1024 * 1024 }], skipped: [
        { ref: refs[1], reason: 'gone_before' },
        { ref: refs[2], reason: 'identity_changed' },
        { ref: refs[3], reason: 'ownership_unavailable' },
      ] };
    } });
    try {
      await screen.pressByTestIdAsync('machine-processes-tile-left-behind');
      await vi.waitFor(() => expect(screen.findByTestId('machine-processes-review-confirm')).not.toBeNull());
      await screen.pressByTestIdAsync('machine-processes-review-confirm');
      await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
        key: 'machine-processes:clean-up', message: 'Cleaned up 1 · 3 skipped',
      }));
    } finally { await screen.unmount(); }
  });

  it('asks to stop a Session by its name and what it frees, then says it is stopping until the computer answers', async () => {
    retirePresentationNotice();
    const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    let reply = createDeferred<unknown>();
    const stops: unknown[] = [];
    const { screen, serverId } = await mount({ sessionPane: true, askBeforeStop: true, reply: rpc => {
      if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_STOP) return undefined;
      stops.push(rpc.payload);
      return reply.promise;
    } });
    const row = createSessionListRenderableSessionFixture({ id: SPECIMEN_SESSION_ID, metadata: {
      name: 'Card payment retries', path: '/payments', host: 'host', machineId: 'machine' } });
    await act(async () => { storage.setState(state => ({
      sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: { [row.id]: row } } })); });
    const stopping = () => screen.getTextContent().includes(t('machineProcesses.owners.stopping'));
    const stopDisabled = () => screen.findHostByTestId('session-resources-stop')?.props.accessibilityState?.disabled === true;
    const ask = async () => {
      act(() => { screen.pressByTestId('session-resources-stop'); });
      // Nothing is stopping while the policy is still being read.
      expect(stopping()).toBe(false);
      await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-stop-confirm')).not.toBeNull()); });
    };

    await ask();
    expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({
      chrome: { title: t('machineProcesses.stopGuest.title', { name: 'Card payment retries' }) } });
    expect(textOf(screen.findByTestId('machine-processes-stop'))).toContain(t('resourceProposal.frees'));
    // Asked, not yet confirmed; backing out leaves the page as it was.
    expect(stopping()).toBe(false);
    await act(async () => { screen.pressByTestId('machine-processes-stop-cancel'); });
    expect(stops).toHaveLength(0);
    expect(stopping()).toBe(false);
    expect(stopDisabled()).toBe(false);

    // A refusal returns to the ordinary page and says why.
    await ask();
    await act(async () => { screen.pressByTestId('machine-processes-stop-confirm'); });
    await act(async () => { await vi.waitFor(() => expect(stops).toHaveLength(1)); });
    expect(stopping()).toBe(true);
    expect(stopDisabled()).toBe(true);
    await act(async () => { reply.reject(new RpcError('Stop denied', RPC_ERROR_CODES.FORBIDDEN)); });
    await act(async () => { await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({ message: t('errors.permissionDenied') })); });
    expect(stopping()).toBe(false);
    expect(stopDisabled()).toBe(false);

    // Ended: the answer on screen is older than the Stop, so nothing offers Stop again before a newer one.
    reply = createDeferred<unknown>();
    await ask();
    await act(async () => { screen.pressByTestId('machine-processes-stop-confirm'); });
    await act(async () => { await vi.waitFor(() => expect(stops).toHaveLength(2)); });
    const { ref } = (stops[1] as { targets: { ref: string }[] }).targets[0]!;
    await act(async () => { reply.resolve({ status: 'ended', outcomes: [{ ref, outcome: 'ended', freedBytes: 1 }] }); await flushHookEffects(); });
    expect(stopping()).toBe(true);
    expect(stopDisabled()).toBe(true);
  });

  it('says a Session is stopping once a Stop that needs no question is sent', async () => {
    retirePresentationNotice();
    const reply = createDeferred<unknown>();
    const stops: unknown[] = [];
    const { screen } = await mount({ sessionPane: true, reply: rpc => {
      if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_STOP) return undefined;
      stops.push(rpc.payload);
      return reply.promise;
    } });
    await screen.pressByTestIdAsync('session-resources-stop');
    await act(async () => { await vi.waitFor(() => expect(stops).toHaveLength(1)); });
    expect(screen.getTextContent()).toContain(t('machineProcesses.owners.stopping'));
    await act(async () => { reply.reject(new RpcError('Stop denied', RPC_ERROR_CODES.FORBIDDEN)); });
    await act(async () => { await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({ message: t('errors.permissionDenied') })); });
    expect(screen.getTextContent()).not.toContain(t('machineProcesses.owners.stopping'));
  });

  it('leaves an unknown amount out of the Stop window', async () => {
    const answer = createProcessesAnswer();
    answer.owners = answer.owners.map(owner => owner.rowId === 'session:refactor'
      ? { ...owner, totals: { ...owner.totals, memoryBytes: null } } : owner);
    const { screen } = await mount({ answer, askBeforeStop: true });
    await act(async () => { chooseMenuItem(screen, 'o:session:refactor', 'stop'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-stop')).not.toBeNull()); });
    const text = textOf(screen.findByTestId('machine-processes-stop'));
    expect(text).not.toContain(t('resourceProposal.frees'));
    expect(text).not.toContain('\u2014');
  });

  it('lists a Session of the shared process and says how many would end with that process', async () => {
    const answer = createProcessesAnswer();
    const happier = answer.owners.find(row => row.owner.kind === 'happier')!;
    happier.members.push({ ...happier.members[0]!, rowId: 'shared', ref: 'shared', name: 'node', parentRowId: happier.members[0]!.rowId });
    for (const sessionId of ['one', 'two']) answer.owners.push({ rowId: `session:${sessionId}`, owner: { kind: 'session', sessionId },
      state: 'running', hostedSession: true, root: { ref: 'shared', level: 'proven' }, members: [],
      totals: { processCount: 0, memoryBytes: null }, requester: { accountId: 'guest', displayName: 'Ben' } });
    const { screen } = await mount({ answer, askBeforeKill: true });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-o:session:two')).not.toBeNull()); });
    const menu = screen.root.findAll(node => node.props.testID === 'machine-processes-menu-o:session:two' && Array.isArray(node.props.items))[0]!;
    expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual(['open', 'stop']);
    if (!screen.findByTestId('machine-processes-row-p:shared')) await act(async () => { screen.pressByTestId('machine-processes-row-o:happier'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-p:shared')).not.toBeNull()); });
    expect(textOf(screen.findHostByTestId('machine-processes-row-p:shared:cell'))).toContain(t('machineProcesses.owners.hostsSessions', { count: 2 }));
    await act(async () => { chooseMenuItem(screen, 'p:shared', 'kill'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-kill-process-confirm')).not.toBeNull()); });
    expect(screen.getTextContent()).toContain(t('machineProcesses.kill.hostedSessions', { count: 2 }));
  });

  it('asks to kill a Session process by the name its Resources row shows', async () => {
    const kills: unknown[] = [];
    const { screen } = await mount({ sessionPane: true, askBeforeKill: true, reply: (rpc) => {
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_KILL) kills.push(rpc.payload);
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_CHECK) return { checks: [{ ref: (rpc.payload as { refs: string[] }).refs[0], present: true, identityEqual: true, level: 'proven' }] };
      return undefined;
    } });
    await act(async () => { chooseMenuItem(screen, 'p:r48231', 'kill'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-kill-process-confirm')).not.toBeNull()); });
    // Lab r3b `tab-kill`: how long it has run, and that it is still the same process. A proven one needs no wait.
    expect(screen.findByTestId('machine-processes-kill-process-confirm')?.props.disabled).not.toBe(true);
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(textOf(screen.findByTestId('machine-processes-kill-process-note'))).toContain('same process, started');
    });
    expect(textOf(screen.findByTestId('machine-processes-kill-process'))).not.toMatch(/\bago\b/);
    expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({
      chrome: { title: t('machineProcesses.kill.processTitle', { name: 'node scripts/seed.js' }) } });
    expect(kills).toEqual([]);
  });

  it.each([false, true])('uses one authorized Check to populate the Kill confirmation (Get denied=%s)', async denyProcessGet => {
    const kills: unknown[] = [];
    const { screen } = await mount({
      askBeforeKill: true,
      denyProcessGet,
      reply: (rpc) => {
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_CHECK)
          return {
            checks: [{
              ref: 'vite', present: true, identityEqual: true, level: 'likely',
              row: { ...createProcessesAnswer().owners[0]!.members.find(row => row.ref === 'vite')!, evidence: [
                { kind: 'fence', state: 'not_available', reason: 'macos_no_fence' },
                { kind: 'group_and_port', state: 'met', reason: 'same_group_port_opened_while_running' },
              ] },
            }],
          };
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_KILL) {
          kills.push(rpc.payload);
          return {
            status: 'ended',
            outcomes: [{ ref: 'vite', outcome: 'ended', freedBytes: 1 }],
          };
        }
        return undefined;
      },
    });
    await act(async () => {
      screen.pressByTestId('machine-processes-row-o:session:refactor');
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('machine-processes-menu-p:vite'),
        ).not.toBeNull(),
      );
    });
    await act(async () => {
      chooseMenuItem(screen, 'p:vite', 'kill');
    });
    await vi.waitFor(async () => {
      await flushHookEffects();
      expect(
        textOf(screen.findByTestId('machine-processes-kill-ask-first-note')),
      ).toContain('Checked again just now: same process, started');
    });
    const evidence = 'Same group as the session, and its port opened while it ran';
    const reviewReads = transport.rpc.mock.calls
      .map(([rpc]) => rpc.method)
      .filter(method => method === RPC_METHODS.MACHINES_PROCESSES_CHECK || method === RPC_METHODS.MACHINES_PROCESSES_GET);
    expect(reviewReads).toEqual([RPC_METHODS.MACHINES_PROCESSES_CHECK]);
    expect(screen.getTextContent()).toContain(evidence);
    await act(async () => {
      screen.pressByTestId('machine-processes-kill-ask-first-confirm');
    });
    await act(async () => {
      await vi.waitFor(() => expect(kills).toHaveLength(1));
    });
    expect(kills[0]).toMatchObject({
      tree: false,
      targets: [
        {
          ref: 'vite',
          expect: {
            level: 'likely',
            owner: { kind: 'session', sessionId: 'refactor' },
          },
        },
      ],
    });
  });

  it.each([true, false])('dispatches waived Kill directly and presents the daemon result (same=%s)', async (same) => {
    retirePresentationNotice();
    const { screen } = await mount({
      reply: (rpc) => {
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_KILL) {
          return same
            ? { status: 'ended', outcomes: [{ ref: 'vite', outcome: 'ended' }] }
            : { status: 'refused', outcomes: [{ ref: 'vite', outcome: 'refused', reasonCode: 'identity_changed' }] };
        }
        return undefined;
      },
    });
    try {
      await act(async () => { screen.pressByTestId('machine-processes-row-o:session:refactor'); });
      await act(async () => { chooseMenuItem(screen, 'p:vite', 'kill'); });
      await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
        key: 'machine-processes:kill:p:vite', severity: same ? 'info' : 'warning',
      }));
      const methods = transport.rpc.mock.calls.map(([rpc]) => rpc.method);
      expect(methods.filter(method => method === RPC_METHODS.MACHINES_PROCESSES_KILL)).toHaveLength(1);
      expect(methods).not.toContain(RPC_METHODS.MACHINES_PROCESSES_CHECK);
      expect(methods).not.toContain(RPC_METHODS.MACHINES_PROCESSES_GET);
      expect(screen.findByTestId('machine-processes-kill-ask-first-confirm')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('shows a refused Kill confirmation check as a permission failure and leaves the process alone', async () => {
    retirePresentationNotice();
    const { screen } = await mount({
      askBeforeKill: true,
      reply: rpc => {
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_CHECK) throw new RpcError('Private diagnostic', RPC_ERROR_CODES.FORBIDDEN);
        return undefined;
      },
    });
    try {
      await act(async () => { screen.pressByTestId('machine-processes-row-o:session:refactor'); });
      await act(async () => { chooseMenuItem(screen, 'p:vite', 'kill'); });
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('errors.permissionDenied')));
      expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === RPC_METHODS.MACHINES_PROCESSES_KILL)).toBe(false);
    } finally { await screen.unmount(); }
  });

  it('does not publish the result of an admitted Kill to the next Account', async () => {
    retirePresentationNotice();
    const reply = createDeferred<unknown>();
    const { screen, serverId } = await mount({
      reply: rpc => {
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_GET) return { row: null };
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_CHECK)
          return { checks: [{ ref: 'vite', present: true, identityEqual: true, level: 'likely' }] };
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_KILL) return reply.promise;
        return undefined;
      },
    });
    try {
      await act(async () => { screen.pressByTestId('machine-processes-row-o:session:refactor'); });
      await act(async () => { chooseMenuItem(screen, 'p:vite', 'kill'); });
      await vi.waitFor(() => expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === RPC_METHODS.MACHINES_PROCESSES_KILL)).toBe(true));
      await act(async () => { await home.switchAccount(serverId, 'replacement'); });
      await act(async () => {
        reply.reject(new RpcError('Private diagnostic', RPC_ERROR_CODES.FORBIDDEN));
        await flushHookEffects();
      });
      expect(readPresentationNotice()).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('keeps the linked Left behind filter when sorting, until Show all is pressed', async () => {
    const { parseMachineProcessesParams } = await import('./MachineProcessesTab');
    expect(parseMachineProcessesParams({ filter: 'leftBehind', sort: 'cpu' })).toEqual({ id: 'processes', sort: 'cpu', filter: 'leftBehind' });
    expect(parseMachineProcessesParams({ filter: 'other' })).toEqual({ id: 'processes' });
    const { screen, setParams } = await mount({ params: { id: 'processes', filter: 'leftBehind' }, followParams: true });
    const leftRows = screen.root.findAll((node) => typeof node.type === 'string' && String(node.props.testID ?? '').startsWith('machine-processes-row-l:'));
    expect(leftRows.length).toBeGreaterThan(0);
    expect(screen.findByTestId('machine-processes-row-o:service:website')).toBeNull();
    await act(async () => { screen.pressByTestId('machine-processes-table:sort:cpu'); });
    expect(setParams).toHaveBeenLastCalledWith({ id: 'processes', filter: 'leftBehind', sort: 'cpu' });
    expect(screen.findByTestId('machine-processes-row-o:service:website')).toBeNull();
    await act(async () => {
      screen.pressByTestId('machine-processes-show-everything');
    });
    expect(setParams).toHaveBeenLastCalledWith({ id: 'processes', sort: 'cpu' });
    expect(screen.findByTestId('machine-processes-row-o:service:website')).not.toBeNull();
  });

  it('honors the shared Stop waiver for guest and own work without a caller confirmation', async () => {
    const base = createProcessesAnswer();
    const answer = { ...base, owners: base.owners.map((owner) => owner.rowId === 'session:refactor'
      ? { ...owner, requester: { accountId: 'guest', displayName: 'Ben' } } : owner) };
    const stops: unknown[] = [];
    const { screen } = await mount({
      answer,
      reply: (rpc) => {
        if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_STOP) return undefined;
        stops.push(rpc.payload);
        return { status: 'ended', outcomes: [{ ref: 'runner', outcome: 'ended', freedBytes: 1 }] };
      },
    });
    await act(async () => {
      const menu = chooseMenuItem(screen, 'o:session:refactor', 'stop');
      // Only its own person can write to it: the owner of the computer has no next message there.
      expect(menu.props.items.find((item: { id: string }) => item.id === 'stop').subtitle)
        .not.toBe(t('machineProcesses.menu.stopSessionHint'));
    });
    await act(async () => { await vi.waitFor(() => expect(stops).toHaveLength(1)); });
    expect(screen.findByTestId('machine-processes-stop-guest-confirm')).toBeNull();

    await act(async () => {
      chooseMenuItem(screen, 'o:service:website', 'stop');
    });
    await act(async () => { await vi.waitFor(() => expect(stops).toHaveLength(2)); });
    expect(screen.findByTestId('machine-processes-stop-guest-confirm')).toBeNull();
  });

  it.each(['default', 'ask'])('asks once before stopping guest work with %s approval', async (approval) => {
    const base = createProcessesAnswer();
    const answer = { ...base, owners: base.owners.map(owner => owner.rowId === 'session:refactor'
      ? { ...owner, requester: { accountId: 'guest', displayName: 'Ben' } } : owner) };
    const stops: unknown[] = [];
    const { screen, serverId } = await mount({ answer, askBeforeStop: approval === 'ask', defaultStopApproval: approval === 'default', reply: rpc => {
      if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_STOP) return undefined;
      stops.push(rpc.payload);
      return { status: 'ended', outcomes: [{ ref: 'runner', outcome: 'ended' }] };
    } });
    const approvals = home.artifacts(serverId);
    await act(async () => { chooseMenuItem(screen, 'o:session:refactor', 'stop'); });
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-stop-guest-confirm')).not.toBeNull());
    expect(stops).toHaveLength(0);
    expect(approvals.list()).toHaveLength(0);
    // The person's configured Ask is answered in the existing flow; Cancel never issues Stop.
    await act(async () => { screen.pressByTestId('machine-processes-stop-guest-cancel'); });
    expect(screen.findByTestId('machine-processes-stop-guest-confirm')).toBeNull();
    expect(screen.findByTestId('machine-processes-row-o:session:refactor')).not.toBeNull();
    expect(stops).toHaveLength(0);
    await act(async () => { chooseMenuItem(screen, 'o:session:refactor', 'stop'); });
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-stop-guest-confirm')).not.toBeNull());
    expect(stops).toHaveLength(0);
    await act(async () => { screen.pressByTestId('machine-processes-stop-guest-confirm'); });
    await vi.waitFor(() => expect(stops).toHaveLength(1));
    expect(approvals.list()).toHaveLength(0);
  });

  it('keeps Stop session as the alternative inside shared Kill-tree policy without issuing Kill', async () => {
    const effects: string[] = [];
    const { screen } = await mount({ askBeforeKill: true, reply: rpc => {
      if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_STOP && rpc.method !== RPC_METHODS.MACHINES_PROCESSES_KILL) return undefined;
      effects.push(rpc.method);
      return { status: 'ended', outcomes: [{ ref: 'runner', outcome: 'ended' }] };
    } });
    await act(async () => { chooseMenuItem(screen, 'o:session:refactor', 'kill-tree'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-kill-tree-alternative')).not.toBeNull()); });
    expect(effects).toEqual([]);
    await act(async () => { screen.pressByTestId('machine-processes-kill-tree-alternative'); });
    await act(async () => { await vi.waitFor(() => expect(effects).toEqual([RPC_METHODS.MACHINES_PROCESSES_STOP])); });
  });

  it('does not claim the preview count after a tree Kill returns only the target outcome', async () => {
    retirePresentationNotice();
    const { screen } = await mount({ reply: rpc => {
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_KILL)
        return { status: 'ended', outcomes: [{ ref: 'runner', outcome: 'ended' }] };
      return undefined;
    } });
    try {
      await act(async () => { chooseMenuItem(screen, 'o:session:refactor', 'kill-tree'); });
      await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
        key: 'machine-processes:kill:o:session:refactor', message: 'Ended Session',
      }));
    } finally { await screen.unmount(); }
  });

  it('says a conversation is kept only when the tree it kills belongs to a Session', async () => {
    // A terminal tree rooted at its shell, as the daemon reports a linked terminal.
    const answer = terminalPortsAnswer();
    answer.owners = answer.owners.map(owner => owner.rowId === 'terminal:dev'
      ? {
          ...owner,
          root: { ref: owner.members[0]!.ref, level: 'proven' as const },
          totals: { ...owner.totals, processCount: 3 },
          members: [...owner.members, processRow('other-root', owner.rowId, { name: 'other shell' })],
        }
      : owner);
    const { screen } = await mount({ answer, askBeforeKill: true });
    await act(async () => { await vi.waitFor(() => chooseMenuItem(screen, 'o:terminal:dev', 'kill-tree')); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-kill-tree')).not.toBeNull()); });
    const terminal = textOf(screen.findByTestId('machine-processes-kill-tree'));
    expect.soft(terminal).toContain('zsh -l');
    expect.soft(terminal).toContain('1 child process');
    expect(terminal).not.toContain(t('machineProcesses.kill.treeBody'));
    await act(async () => { screen.pressByTestId('machine-processes-kill-tree-cancel'); });
    await act(async () => { chooseMenuItem(screen, 'o:session:refactor', 'kill-tree'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-kill-tree-alternative')).not.toBeNull()); });
    const session = textOf(screen.findByTestId('machine-processes-kill-tree'));
    expect(session).toContain(t('machineProcesses.kill.treeBody'));
    // What it uses and since when, before what is gentler (lab r3 `tab-killtree`).
    const facts = ['using', 'running', 'gentler'] as const;
    const places = facts.map(fact => session.indexOf(t(`machineProcesses.kill.facts.${fact}`)));
    expect(places.every(place => place >= 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it("doesn't tell the owner of a computer that a guest's Session resumes on their own next message", async () => {
    const openKillTree = async (answer: ReturnType<typeof createProcessesAnswer>) => {
      const { screen } = await mount({ answer, askBeforeKill: true });
      await act(async () => { chooseMenuItem(screen, 'o:session:refactor', 'kill-tree'); });
      await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-kill-tree-alternative')).not.toBeNull()); });
      const text = textOf(screen.findByTestId('machine-processes-kill-tree'));
      await act(async () => { screen.pressByTestId('machine-processes-kill-tree-cancel'); });
      return text;
    };
    const base = createProcessesAnswer();
    expect(await openKillTree(base)).toContain(t('machineProcesses.kill.treeGentler'));
    const guest = await openKillTree({ ...base, owners: base.owners.map(owner => owner.rowId === 'session:refactor'
      ? { ...owner, requester: { accountId: 'guest', displayName: 'Ben' } } : owner) });
    expect(guest).toContain(t('machineProcesses.kill.guest', { name: 'Ben' }));
    expect(guest).not.toContain(t('machineProcesses.kill.treeGentler'));
  });

  it("promises a continuing Session only when killing a Session's own process", async () => {
    const measured = terminalPortsAnswer();
    // Nothing has measured a CPU share yet: the question names the memory alone.
    const answer = { ...measured, owners: measured.owners.map(owner => ({ ...owner,
      members: owner.members.map(member => member.rowId !== 'term-server' ? member : { ...member, cpuPercent: undefined, memoryBytes: 1024 * 1024 }) })) };
    const { screen } = await mount({ answer, askBeforeKill: true });
    const openKill = async (owner: string, process: string) => {
      await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`machine-processes-row-o:${owner}`)).not.toBeNull()); });
      await act(async () => { screen.pressByTestId(`machine-processes-row-o:${owner}`); });
      await act(async () => { await vi.waitFor(() => chooseMenuItem(screen, `p:${process}`, 'kill')); });
      await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-kill-process')).not.toBeNull()); });
      return textOf(screen.findByTestId('machine-processes-kill-process'));
    };
    const terminalBody = await openKill('terminal:dev', 'term-server');
    expect(terminalBody).toContain('It ends at once');
    expect(terminalBody).toContain('1 MiB');
    expect(terminalBody).not.toContain('% CPU');
    expect(terminalBody).not.toContain('The session keeps working');
    await act(async () => { screen.pressByTestId('machine-processes-kill-process-cancel'); });
    expect(await openKill('session:refactor', 'vite')).toContain('The session keeps working');
  });

  it.each([
    [true, null],
    [false, null],
    [undefined, null],
    // A phone has no room reserved for the stop preview, but the way back stays under the meter.
    [true, 'phone'],
    [false, 'phone'],
  ] as const)('stopping a service offers Start again only when its owner reports availability (%s, %s)', async (canStartAgain, deviceType) => {
    device.type = deviceType;
    onTestFinished(() => { device.type = null; });
    const stops: unknown[] = [];
    const starts: unknown[] = [];
    const answer = createProcessesAnswer();
    answer.owners = answer.owners.map(owner => owner.owner.kind === 'service' ? { ...owner, canStartAgain } : owner);
    const { screen } = await mount({
      answer,
      reply: (rpc) => {
        if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_START_AGAIN) {
          starts.push(rpc.payload);
          return { status: 'started' };
        }
        if (rpc.method !== RPC_METHODS.MACHINES_PROCESSES_STOP)
          return undefined;
        stops.push(rpc.payload);
        return {
          status: 'ended',
          outcomes: [
            { ref: 'website', outcome: 'ended', freedBytes: 1.2 * GB },
          ],
        };
      },
    });
    await act(async () => {
      chooseMenuItem(screen, 'o:service:website', 'stop');
    });
    await act(async () => { await vi.waitFor(() => expect(stops).toHaveLength(1)); });
    // The row fades (160 ms) and its height closes (240 ms); then it is gone.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, PROCESS_ROW_EXIT_MS + 100)); });
    expect(screen.findByTestId('machine-processes-row-o:service:website')).toBeNull();
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          textOf(screen.findByTestId('machine-processes-freed')),
        ).toContain('1.2 GiB freed'),
      );
    });
    expect(screen.findByTestId('machine-processes-start-again') !== null).toBe(canStartAgain === true);
    if (canStartAgain) {
      await act(async () => { screen.pressByTestId('machine-processes-start-again'); });
      await act(async () => { await vi.waitFor(() => expect(starts).toMatchObject([{ machineId: 'machine', ref: 'website' }])); });
    }
    expect(stops[0]).toMatchObject({
      targets: [
        {
          ref: 'website',
          expect: {
            level: 'proven',
            owner: { kind: 'service', serviceId: 'website' },
          },
        },
      ],
    });
  });

  it.each(['ended', 'gone_before'] as const)('leaves the memory reading as measured when Stop returns %s with no freed bytes', async outcome => {
    const answer = createProcessesAnswer();
    answer.owners = answer.owners.map(owner => owner.owner.kind === 'service' ? { ...owner, canStartAgain: true } : owner);
    const { screen } = await mount({ answer, prefetchVitals: true, reply: rpc => {
      if (rpc.method === RPC_METHODS.MACHINES_VITALS_GET) return {
        state: 'reporting', sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000,
          cpu: { reported: true, busyPct: 20 },
          memory: { reported: true, totalBytes: 16 * GB, availableBytes: 10 * GB, usedBytes: 6 * GB, pressure: { level: 'calm', source: 'psi' } },
          disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 0, txBps: 0 } },
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] },
      };
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_STOP)
        return { status: 'ended', outcomes: [{ ref: 'website', outcome }] };
      return undefined;
    } });
    try {
      const readMemory = () => screen.findByTestId('machine-processes-memory-meter')?.props.accessibilityLabel;
      await vi.waitFor(() => expect(readMemory()).toContain('10 GiB'));
      const before = readMemory();
      await act(async () => { chooseMenuItem(screen, 'o:service:website', 'stop'); });
      await vi.waitFor(() => expect(screen.findByTestId('machine-processes-start-again')).not.toBeNull());
      expect(readMemory()).toBe(before);
      const note = textOf(screen.findByTestId('machine-processes-freed'));
      if (outcome === 'gone_before') expect(note).toContain('already quit');
      else expect(note).toContain(' stopped');
    } finally { await screen.unmount(); }
  });

  it('shows failure when the retained service start is refused', async () => {
    retirePresentationNotice();
    const answer = createProcessesAnswer();
    answer.owners = answer.owners.map(owner => owner.owner.kind === 'service' ? { ...owner, canStartAgain: true } : owner);
    const targetId = 'managed:website';
    const target = { id: targetId, machineId: 'machine', title: 'Website', source: 'managed_service',
      sourceClass: { kind: 'managed_service', managedServiceId: 'website' }, confidence: 'medium', state: 'available', actions: ['start'] };
    const { screen } = await mount({ answer, reply: rpc => {
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_STOP) {
        return { status: 'ended', outcomes: [{ ref: 'website', outcome: 'ended' }] };
      }
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_START_AGAIN) {
        return { status: 'refused', reasonCode: 'access_denied', serviceStart: {
          request: { machineId: 'machine', targetId },
          response: { protocolVersion: 1, machineId: 'machine', targetId, status: 'denied', reasonCode: 'access_denied',
            snapshot: { v: 1, machineId: 'machine', updatedAt: 1000, targets: [target] } },
        } };
      }
      return undefined;
    } });
    await act(async () => { chooseMenuItem(screen, 'o:service:website', 'stop'); });
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-start-again')).not.toBeNull());
    await act(async () => { screen.pressByTestId('machine-processes-start-again'); });
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
      key: 'machine-processes:start-again:website', severity: 'error', message: t('errors.permissionDenied'),
    }));
  });

  it('reviews a changed service before Start again from Processes', async () => {
    await import('@/sync/ops/actions/defaultActionExecutor');
    const answer = createProcessesAnswer();
    answer.owners = answer.owners.map(owner => owner.owner.kind === 'service' ? { ...owner, canStartAgain: true } : owner);
    const targetId = 'managed:website';
    const target = { id: targetId, machineId: 'machine', title: 'Website', source: 'managed_service',
      sourceClass: { kind: 'managed_service', managedServiceId: 'website' }, confidence: 'medium', state: 'available', actions: ['start'] };
    const reviewedEffectDigest = 'd'.repeat(64);
    const launches: Rpc[] = [];
    const result = { protocolVersion: 1, machineId: 'machine', targetId,
      snapshot: { v: 1, machineId: 'machine', updatedAt: 1000, targets: [target] } };
    const { screen, serverId } = await mount({ answer, reply: rpc => {
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_STOP) {
        return { status: 'ended', outcomes: [{ ref: 'website', outcome: 'ended' }] };
      }
      if (rpc.method === RPC_METHODS.MACHINES_PROCESSES_START_AGAIN) {
        return { status: 'refused', reasonCode: 'project_service_effect_changed', serviceStart: {
          request: { machineId: 'machine', targetId },
          response: { ...result, status: 'denied', reasonCode: 'project_service_effect_changed',
            reviewedEffect: { v: 1, purpose: 'service' }, reviewedEffectDigest },
        } };
      }
      if (rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START) {
        launches.push(rpc);
        return { ...result, status: 'succeeded' };
      }
      return undefined;
    } });
    await act(async () => { await publishTruthMachineInventory({ serverId, accountId: 'owner' }, [machine()]); });
    await act(async () => { chooseMenuItem(screen, 'o:service:website', 'stop'); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-processes-start-again')).not.toBeNull());
    await act(async () => { screen.pressByTestId('machine-processes-start-again'); });
    await waitForHomeGovernance(() => expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === RPC_METHODS.MACHINES_PROCESSES_START_AGAIN)).toBe(true));
    const approve = 'machine-processes-start-again-effect-review-approve';
    await waitForHomeGovernance(() => expect(screen.findByTestId(approve)).not.toBeNull());
    expect(launches).toHaveLength(0);
    await act(async () => { screen.pressByTestId(approve); });
    await waitForHomeGovernance(() => expect(launches).toMatchObject([{ payload: { targetId, expectedEffectDigest: reviewedEffectDigest } }]));
  });

  it('never shows another app’s command line, only its name, in All processes', async () => {
    const answer = createProcessesAnswer({
      notHappier: [
        {
          appGroup: 'Docker Desktop',
          members: [
            {
              name: 'com.docker.backend',
              appGroup: 'Docker Desktop',
              pid: 900,
              ref: 'docker-backend',
              memoryBytes: 640,
              cpuPercent: 0.1,
            },
          ],
        },
      ],
    });
    const { screen } = await mount({
      answer,
      machine: {
        metadata: {
          host: 'leeroy-mbp',
          platform: 'darwin',
          happyCliVersion: '0.3.0',
          happyHomeDir: '/Users/leeroy/.happier',
          homeDir: '/Users/leeroy',
          resourcesPolicyV1: { v: 1, processes: { allProcessesVisible: true } },
        } as Machine['metadata'],
      },
    });
    await act(async () => {
      screen.pressByTestId('machine-processes-scope:all');
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('machine-processes-row-a:Docker Desktop'),
        ).not.toBeNull(),
      );
    });
    await act(async () => {
      screen.pressByTestId('machine-processes-row-a:Docker Desktop');
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('machine-processes-row-m:docker-backend'),
        ).not.toBeNull(),
      );
    });
    const row = textOf(
      screen.findHostByTestId('machine-processes-row-m:docker-backend:cell'),
    );
    expect(row).toContain('com.docker.backend');
    // Its menu offers the name only: the command never left the machine.
    expect(screen.root.findAll(node => node.props.testID === 'machine-processes-menu-m:docker-backend' && Array.isArray(node.props.items))[0]!.props.items.map((item: { title: string }) => item.title)).toEqual(['Copy name', 'Kill process…']);
  });
});

/**
 * A terminal whose own shell listens on :8080 and which started a dev server on :4000, as the
 * daemon reports it, plus the Local services feeds that list both listeners as detected services.
 */
function terminalPortsAnswer(): MachineProcessesAnswerV1 {
  const base = createProcessesAnswer();
  const shell = processRow('term-shell', 'terminal:dev', {
    name: 'zsh',
    role: 'tool_shell',
    command: 'zsh -l',
    memoryBytes: 40 * MB,
    startedAtMs: 100,
    ports: [{ port: 8080, inventoryEntryId: 'entry-8080' }],
  });
  const server = processRow('term-server', 'term-shell', {
    name: 'node',
    role: 'dev_server',
    command: 'node server.js',
    memoryBytes: 200 * MB,
    ports: [{ port: 4000, inventoryEntryId: 'entry-4000' }],
  });
  return {
    ...base,
    owners: [
      ...base.owners,
      {
        rowId: 'terminal:dev',
        owner: { kind: 'terminal', terminalId: 'dev' },
        state: 'running',
        totals: { memoryBytes: 240 * MB, cpuPercent: 0, processCount: 2 },
        members: [shell, server],
      },
    ],
  };
}

/** The preview the private-preview access owner registered for a listener (session-bound, as the daemon issues it). */
const previewResource = (port: number) => ({
  previewId: `preview-${port}`,
  sessionId: 'session-1',
  machineId: 'machine',
  owner: { kind: 'session' as const, id: 'session-1' },
  target: { scheme: 'http' as const, host: '127.0.0.1', port },
  initialPath: { pathname: '/', search: '' },
  display: { title: `localhost:${port}`, addressLabel: `localhost:${port}` },
  originMode: 'host' as const,
});
// :8080 already has a preview that this device has no private route to; :4000 has none yet.
const unreachablePreview = {
  previewId: 'preview-8080',
  resource: previewResource(8080),
  accessUrl: null,
  expiresAt: null,
  accessUnavailableReasonCode: 'preview_private_route_unavailable' as const,
  diagnostics: [],
};
const ACCESS_URL_4000 = 'https://preview-4000.preview.test/?previewToken=fresh';

const detected = (port: number, sessionId?: string) => ({
  ...(sessionId ? { sessionId } : {}),
  id: `detected:${port}`,
  source: 'inventory_entry' as const,
  sourceClass: { kind: 'inventory_entry' as const, inventoryEntryId: `entry-${port}` },
  machineId: 'machine',
  title: `localhost:${port}`,
  subtitle: `localhost:${port}`,
  confidence: 'high' as const,
  state: 'available' as const,
  ...(port === 8080
    ? {
        actions: ['open_preview' as const, 'register_preview' as const, 'terminate_detected' as const],
        browserTarget: { kind: 'localServicePreview' as const, targetId: 'preview-8080', machineId: 'machine', sessionId: 'session-1' },
      }
    : { actions: ['register_preview' as const, 'terminate_detected' as const] }),
});

/** Local services' daemon boundary: the inventory and launcher reads, and the Actions it executes. */
function localServicesReply(executed: Record<string, unknown>[], shellSessionId?: string) {
  return (rpc: Rpc): unknown => {
    if (
      rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT ||
      rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH
    )
      return {
        protocolVersion: 1,
        snapshot: {
          v: 1,
          machineId: 'machine',
          generatedAt: 2_000,
          refreshState: 'idle',
          entries: [8080, 4000].map((port) => ({
            ...buildLocalServiceInventoryRow({ id: `entry-${port}`, machineId: 'machine', port }),
            ...(port === 8080 ? { closingTerminalId: 'dev' } : {}),
          })),
          diagnostics: [],
        },
      };
    if (rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT)
      return {
        protocolVersion: 1,
        snapshot: { v: 1, machineId: 'machine', updatedAt: 2_000, targets: [detected(8080, shellSessionId), detected(4000)] },
      };
    if (rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT)
      return {
        protocolVersion: 1,
        snapshot: {
          v: 1,
          machineId: 'machine',
          generatedAt: 2_000,
          refreshState: 'idle',
          resources: [previewResource(8080)],
          previews: [unreachablePreview],
          diagnostics: [],
        },
      };
    if (rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE) {
      if (rpc.payload?.inventoryEntryId === 'entry-8080') return {
        protocolVersion: 1, status: 'existing', preview: unreachablePreview,
        snapshot: { v: 1, machineId: 'machine', generatedAt: 3_000, refreshState: 'idle',
          resources: [previewResource(8080)], previews: [unreachablePreview], diagnostics: [] },
      };
      const preview = { previewId: 'preview-4000', resource: previewResource(4000), accessUrl: ACCESS_URL_4000, expiresAt: 61_000, diagnostics: [] };
      return {
        protocolVersion: 1,
        status: 'created',
        preview,
        snapshot: {
          v: 1,
          machineId: 'machine',
          generatedAt: 3_000,
          refreshState: 'idle',
          resources: [previewResource(8080), previewResource(4000)],
          previews: [unreachablePreview, preview],
          diagnostics: [],
        },
      };
    }
    if (rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_COPY_URL
      || rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_TERMINATE_DETECTED) {
      const request = LocalServiceActionRequestV1Schema.parse(rpc.payload);
      executed.push(request);
      return { v: 1, requestId: request.requestId, action: request.action, status: 'succeeded' };
    }
    return undefined;
  };
}

type PortMenuItem = Readonly<{ id: string; title: string; subtitle?: string; disabled?: boolean }>;
const portMenu = (screen: Screen, key: string, port: number) =>
  screen.root.findAll(
    (node) =>
      node.props.testID === `machine-processes-port-menu-${key}-${port}` &&
      typeof node.props.onSelect === 'function',
  )[0];

/** Press the chip, then wait until its menu offers what Local services offers for that listener. */
async function openPortMenu(screen: Screen, key: string, port: number, expected = 'stop') {
  await act(async () => {
    screen.pressByTestId(`machine-processes-port-${key}-${port}`);
  });
  // The menu opens on the frame after the press.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  await act(async () => {
    await vi.waitFor(() =>
      expect(
        (portMenu(screen, key, port)?.props.items as PortMenuItem[] | undefined)?.map((item) => item.id),
      ).toContain(expected),
    );
  });
  return portMenu(screen, key, port)!;
}

async function openTerminal(screen: Screen) {
  await act(async () => {
    screen.pressByTestId('machine-processes-row-o:terminal:dev');
  });
  await act(async () => {
    await vi.waitFor(() =>
      expect(screen.findByTestId('machine-processes-row-p:term-server')).not.toBeNull(),
    );
  });
}

describe('MachineProcessesTab port chips', () => {
  it('lets a failed first launcher read settle and retries the open port menu', async () => {
    const reply = localServicesReply([]);
    let launcherAvailable = false;
    const { screen } = await mount({ previewAccess: true, answer: terminalPortsAnswer(), reply: rpc =>
      rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT && !launcherAvailable
        ? { ok: false, errorCode: 'launch_unavailable' } : reply(rpc) });
    const { Linking } = await import('react-native');
    const openURL = vi.spyOn(Linking, 'openURL');
    try {
      await openTerminal(screen);
      const menu = await openPortMenu(screen, 'p:term-server', 4000, 'retry-discovery');
      expect(menu.props.items).toContainEqual(expect.objectContaining({
        id: 'retry-discovery', title: t('common.retry'), subtitle: t('localServices.launcher.unavailableReason.launchUnavailable'),
      }));
      launcherAvailable = true;
      await act(async () => { menu.props.onSelect('retry-discovery'); });
      await vi.waitFor(() => expect(portMenu(screen, 'p:term-server', 4000)?.props.items)
        .toContainEqual(expect.objectContaining({ id: 'open-browser', disabled: false })));
      expect(portMenu(screen, 'p:term-server', 4000)?.props.open).toBe(true);
      expect(openURL).not.toHaveBeenCalled();
      expect(home.requestsFor('/v1/local-services/preview/preview-4000/access')).toHaveLength(0);
      await act(async () => { portMenu(screen, 'p:term-server', 4000)?.props.onSelect('open-browser'); });
      await vi.waitFor(() => expect(home.requestsFor('/v1/local-services/preview/preview-4000/access')).toHaveLength(1));
      await vi.waitFor(() => expect(openURL).toHaveBeenCalledExactlyOnceWith(ACCESS_URL_4000));
    } finally {
      openURL.mockRestore();
    }
  });

  it('refuses the final external tab when the link Action is disabled, then opens the admitted preview when allowed', async () => {
    const { screen, serverId } = await mount({ previewAccess: true, answer: terminalPortsAnswer(), reply: localServicesReply([]) });
    const { Linking } = await import('react-native');
    const openURL = vi.spyOn(Linking, 'openURL');
    const { Modal } = await import('@/modal');
    const alert = vi.mocked(Modal.alert);
    alert.mockClear();
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    const setLinkPolicy = async (disabled: boolean) => {
      const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1,
        ...(disabled ? { actions: { 'links.openExternal': { enabled: false } } } : {}),
      });
      home.answer(serverId, '/v2/account/settings', { body: {
        content: { t: 'plain', v: { actionsSettingsV1 } }, version: disabled ? 2 : 3,
      } });
      await act(async () => { storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1 } })); });
    };
    await openTerminal(screen);
    await setLinkPolicy(true);
    const denied = await openPortMenu(screen, 'p:term-server', 4000, 'open-browser');
    await act(async () => { denied.props.onSelect('open-browser'); });
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect(openURL).not.toHaveBeenCalled();
    expect(alert.mock.calls[0]?.[1]).toBe(t('actionConfirmations.turnedOffUnnamedMessage'));
    const details = alert.mock.calls[0]?.[2]?.find(button => button.text === t('common.details'));
    expect(details).toBeDefined();
    await act(async () => { details?.onPress?.(); });
    expect(alert.mock.calls.at(-1)?.[1]).toContain('action_disabled');
    await setLinkPolicy(false);
    const allowed = await openPortMenu(screen, 'p:term-server', 4000, 'open-browser');
    await act(async () => { allowed.props.onSelect('open-browser'); });
    await vi.waitFor(() => expect(openURL).toHaveBeenCalled());
    expect(openURL).toHaveBeenCalledExactlyOnceWith(ACCESS_URL_4000);
    openURL.mockRestore();
  });

  it('lets a Services-style port consumer open through the same lazy owner without a Processes controller', async () => {
    const { screen } = await mount({ previewAccess: true, sharedPort: 4000, reply: localServicesReply([]) });
    const serviceReads = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method.startsWith('daemon.localServices.'));
    expect(serviceReads()).toHaveLength(0);
    const { Linking } = await import('react-native');
    const openURL = vi.spyOn(Linking, 'openURL');
    await act(async () => { screen.pressByTestId('shared-port-demand'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('shared-port-open')).not.toBeNull()); });
    await act(async () => { screen.pressByTestId('shared-port-open'); });
    await act(async () => { await vi.waitFor(() => expect(openURL).toHaveBeenCalledWith(ACCESS_URL_4000)); });
    expect(home.requestsFor('/v1/actions/localServices.preview.openOrCreate').filter(request => request.method === 'POST'))
      .toHaveLength(1);
    openURL.mockRestore();
  });

  it('keeps the shared port consumer on the preview owner refusal when this device has no private route', async () => {
    const { screen } = await mount({ previewAccess: true, sharedPort: 8080, reply: localServicesReply([]) });
    const { Linking } = await import('react-native');
    const openURL = vi.spyOn(Linking, 'openURL');
    await act(async () => { screen.pressByTestId('shared-port-demand'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('shared-port-open')?.props.accessibilityHint)
      .toBe(t('browserShell.unavailable.previewElsewhere'))); });
    // The external adapter also refuses the admitted preview when it has no access URL.
    await act(async () => { screen.pressByTestId('shared-port-open'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('shared-port-result')?.props.accessibilityValue)
      .toEqual({ text: 'false' })); });
    expect(openURL).not.toHaveBeenCalled();
    openURL.mockRestore();
  });

  it('keeps a row to its first listener and a count; the rest are in its detail', async () => {
    const answer = terminalPortsAnswer();
    const terminal = answer.owners.find((owner) => owner.rowId === 'terminal:dev')!;
    const server = terminal.members.find((member) => member.ref === 'term-server')!;
    (server as { ports: unknown }).ports = [
      { port: 4000, inventoryEntryId: 'entry-4000' },
      { port: 4001, inventoryEntryId: 'entry-4001' },
    ];
    const { screen } = await mount({ answer, reply: localServicesReply([]) });
    const chips = (key: string) => screen.root.findAll((node) => typeof node.props.testID === 'string'
      && node.props.testID.startsWith(`machine-processes-port-${key}-`) && typeof node.props.onPress === 'function')
      .map((node) => node.props.testID as string);
    await act(async () => {
      await vi.waitFor(() => expect(screen.findByTestId('machine-processes-row-o:terminal:dev')).not.toBeNull());
    });
    await openTerminal(screen);
    expect([...new Set(chips('p:term-server'))]).toEqual(['machine-processes-port-p:term-server-4000']);
    expect(screen.findByTestId('machine-processes-ports-more-p:term-server')).not.toBeNull();
    expect(textOf(screen.findByTestId('machine-processes-ports-more-p:term-server'))).toBe('+1');
    // The count is its own button: it shows the rest in place, each listener its own chip and menu.
    const more = screen.root.findAll((node) => node.props.testID === 'machine-processes-ports-more-p:term-server'
      && typeof node.props.onPress === 'function')[0]!;
    expect(more.props.accessibilityRole).toBe('button');
    await act(async () => { more.props.onPress(); });
    expect([...new Set(chips('p:term-server'))]).toHaveLength(2);
    expect(screen.findByTestId('machine-processes-ports-more-p:term-server')).toBeNull();
  });

  it('opens what Local services offers for the listener and copies its address through that Action', async () => {
    const executed: Record<string, unknown>[] = [];
    const { screen } = await mount({ previewAccess: true, answer: terminalPortsAnswer(), reply: localServicesReply(executed) });
    await openTerminal(screen);
    expect(transport.rpc.mock.calls.some(([rpc]: readonly unknown[]) => typeof rpc === 'object' && rpc !== null
      && 'method' in rpc && typeof rpc.method === 'string' && rpc.method.includes('daemon.localServices.'))).toBe(false);
    // Copy address appears once the inventory names where the listener answers.
    const menu = await openPortMenu(screen, 'p:term-server', 4000, 'copy');
    const items = menu.props.items as PortMenuItem[];
    expect(items.map((item) => item.title)).toEqual(['Open in browser', 'Copy address', 'Stop server on :4000']);
    expect(items[0]!.disabled).toBe(false);
    expect(items[1]!.subtitle).toBe('127.0.0.1:4000');
    expect(items[2]!.subtitle).toBe('Frees about 200 MiB');
    await act(async () => {
      menu.props.onSelect('copy');
    });
    await act(async () => {
      await vi.waitFor(() => expect(executed).toHaveLength(1));
    });
    expect(executed[0]).toMatchObject({
      action: 'copy_url',
      target: { kind: 'inventory_entry', inventoryEntryId: 'entry-4000', machineId: 'machine' },
    });
    // Open in browser registers through the Services opener and opens the URL its access owner admits.
    const { Linking } = await import('react-native');
    const openURL = vi.spyOn(Linking, 'openURL');
    const reopened = await openPortMenu(screen, 'p:term-server', 4000, 'open-browser');
    await act(async () => {
      reopened.props.onSelect('open-browser');
    });
    await act(async () => {
      await vi.waitFor(() => expect(openURL).toHaveBeenCalledWith(ACCESS_URL_4000));
    });
    openURL.mockRestore();
  });

  it('keeps Open in browser for a listener this device has no route to, and says why', async () => {
    const { screen } = await mount({ answer: terminalPortsAnswer(), reply: localServicesReply([]) });
    const menu = await openPortMenu(screen, 'o:terminal:dev', 8080);
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          (portMenu(screen, 'o:terminal:dev', 8080)!.props.items as PortMenuItem[]).find((item) => item.id === 'open-browser'),
        ).toMatchObject({
          title: 'Open in browser',
          disabled: true,
          subtitle: t('browserShell.unavailable.previewElsewhere'),
        }),
      );
    });
    expect(menu).toBeDefined();
  });

  it('lets Allowed stop the shell’s listener through mounted Services admission without a second confirmation', async () => {
    const executed: Record<string, unknown>[] = [];
    const { screen } = await mount({ answer: terminalPortsAnswer(), reply: localServicesReply(executed) });
    await openTerminal(screen);
    const menu = await openPortMenu(screen, 'o:terminal:dev', 8080);
    await act(async () => { menu.props.onSelect('stop'); });
    await act(async () => { await vi.waitFor(() => expect(executed).toHaveLength(1)); });
    expect(screen.findByTestId('machine-processes-port-close-terminal')).toBeNull();
    expect(executed[0]).toMatchObject({ action: 'terminate_detected',
      target: { kind: 'inventory_entry', inventoryEntryId: 'entry-8080' } });
    const childMenu = await openPortMenu(screen, 'p:term-server', 4000);
    await act(async () => { childMenu.props.onSelect('stop'); });
    await act(async () => { await vi.waitFor(() => expect(executed).toHaveLength(2)); });
    expect(screen.findByTestId('machine-processes-port-close-terminal')).toBeNull();
    expect(executed[1]).toMatchObject({ action: 'terminate_detected',
      target: { kind: 'inventory_entry', inventoryEntryId: 'entry-4000' } });
  });

  it.each(['default', 'ask'] as const)('uses the terminal-loss disclosure with %s approval and keeps a decline quiet', async (portStopApproval) => {
    const executed: Record<string, unknown>[] = [];
    const { screen } = await mount({ answer: terminalPortsAnswer(), reply: localServicesReply(executed, 'session-1'), portStopApproval });
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.alert).mockClear();
    await openTerminal(screen);
    // The terminal's own shell is its owner row; its port is the shell's listener.
    const shellMenu = await openPortMenu(screen, 'o:terminal:dev', 8080);
    await act(async () => {
      shellMenu.props.onSelect('stop');
    });
    expect(portMenu(screen, 'o:terminal:dev', 8080)!.props.open).toBe(false);
    await act(async () => {
      await vi.waitFor(() =>
        expect(screen.findByTestId('machine-processes-port-close-terminal')).not.toBeNull(),
      );
    });
    expect(textOf(screen.findByTestId('machine-processes-port-close-terminal'))).toContain(
      'This closes the terminal Terminal · zsh.',
    );
    expect(executed).toHaveLength(0);
    await act(async () => {
      screen.pressByTestId('machine-processes-port-close-terminal-confirm');
    });
    await act(async () => {
      await vi.waitFor(() => expect(executed).toHaveLength(1));
    });
    expect(executed[0]).toMatchObject({
      action: 'terminate_detected',
      target: { kind: 'inventory_entry', inventoryEntryId: 'entry-8080', sessionId: 'session-1' },
    });

    // A second press is a fresh invocation, so declining it leaves the prior result intact.
    const again = await openPortMenu(screen, 'o:terminal:dev', 8080);
    await act(async () => { again.props.onSelect('stop'); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-processes-port-close-terminal-cancel')).not.toBeNull()); });
    await act(async () => { screen.pressByTestId('machine-processes-port-close-terminal-cancel'); });
    expect(executed).toHaveLength(1);
    expect(screen.findByTestId('machine-processes-port-close-terminal')).toBeNull();
    expect(Modal.alert).not.toHaveBeenCalled();
  });
});
