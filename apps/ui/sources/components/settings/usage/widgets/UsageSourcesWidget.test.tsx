import * as React from 'react';
import { View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { type ActionExecuteFailure, withActionAutomationNoticesV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { USAGE_SOURCE_CONSENT_DISCLOSURE, UsageSourcesInvalidationV1Schema } from '@happier-dev/protocol/usage/usageSources';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { createUsageSourceActionPort } from '@happier-dev/protocol/actions/executor/usageSourceActions';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';

import {
  type UsageSourceV1,
} from '@happier-dev/protocol/usage/usageSources';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createDeferred, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { renderMountedCurrentUiContext as renderScreen } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { UsageSourcesMachines, projectUsageSourcesMachines } from './UsageSourcesWidget';
import { usageAgentTitle } from '@/sync/domains/usage/usageLabels';
import { UsageBodySettledReportContext } from './usageBodyHeightMemory';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { act } from 'react-test-renderer';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { getStorage } from '@/sync/domains/state/storage';
import type { Modal } from '@/modal';
import { CardGrid, CardGridCell } from '@/components/ui/cardGrid/CardGrid';
import { renderScreen as renderLayout } from '@/dev/testkit/render/renderScreen';
import { WidgetGroupFrame } from '@/components/widgets/group/WidgetGroupFrame';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolveWidgetGroupColumns } from '@happier-dev/plugin-ui/presentation';

it('does not call a failed Machine census an empty fleet', async () => {
  getStorage().setState({ machineListStatusByServerId: { home: 'error' } });
  const screen = await renderScreen(
    <SurfaceStateSizeProvider size="pane" actions="quiet">
      <UsageSourcesMachines lifetime={lifetime} serverId="home"
        testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={[]} />
    </SurfaceStateSizeProvider>,
  );
  expect(screen.getTextContent()).not.toContain('usage.board.sources.noMachinesTitle');
  expect(screen.findByTestId('sources.unavailable-scene')).toBeTruthy();
  await act(async () => { getStorage().setState({ machineListStatusByServerId: { home: 'idle' } }); });
  expect(screen.getTextContent()).toContain('usage.board.sources.noMachinesTitle');
  expect(screen.findByTestId('sources.empty-scene')).toBeTruthy();
  expect(screen.findByTestId('sources.unavailable')).toBeFalsy();
  // An empty fleet offers its next step: the one connect-machine flow (VISUAL-344 D14).
  expect(screen.findByTestId('sources.addMachine')).toBeTruthy();
  await screen.unmount();
});
it('shows the Machine quota automation warning without hiding healthy Sources', async () => {
  const machine = createMachineFixture({ id: 'mac', daemonState: { status: 'running' }, daemonStateVersion: 1 });
  const apply = (record: typeof machine) => getStorage().getState().applyMachines([record], false, { sourceServerId: 'home' });
  await act(async () => apply(machine));
  const screen = await mount(machineBoundary().executor);
  const warningId = 'sources.machine.mac.quotaAutomation';
  expect(screen.findByTestId(warningId)).toBeFalsy();

  await act(async () => apply({ ...machine, daemonStateVersion: 2, daemonState: {
    status: 'running', quotaAutomation: { status: 'unavailable', reason: 'usage_hydration_failed' },
  } }));
  expect(screen.findByTestId(warningId)).toBeTruthy();
  expect(screen.getTextContent()).toContain('usage.board.sources.quotaAutomationHydrationFailed');
  expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy();

  await act(async () => apply({ ...machine, daemonStateVersion: 3, daemonState: {
    status: 'running', quotaAutomation: { status: 'partial', reason: 'invalid_local_usage_source' },
  } }));
  // A plan account it could not read is Limits' to say, never a second warning on Sources (82C Sources #3).
  expect(screen.findByTestId(warningId)).toBeFalsy();
  expect(screen.getTextContent()).not.toContain('usage.board.sources.quotaAutomationPartial');

  await act(async () => apply({ ...machine, daemonStateVersion: 4 }));
  expect(screen.findByTestId(warningId)).toBeFalsy();
  await screen.unmount();
});

it('retains source inventory but withdraws execution from machines with locked content', () => {
  const machines = [
    createMachineFixture({ id: 'locked', activeAt: Date.now(), availability: { kind: 'locked', reason: 'encryption_material_unavailable' } }),
    createMachineFixture({ id: 'ready', activeAt: Date.now() }),
  ];
  // Presence is unknown until answered (canonical presence owner); answer both rows so only availability differs.
  publishMachineActivityForTest(machines);
  expect(projectUsageSourcesMachines(machines, new Map(machines.map(machine => [machine.id, getMachineDisplayName(machine, machines)])), Date.now(), { serverId: 'home', accountId: 'account' }).map(machine => [machine.id, machine.online, machine.locked]))
    .toEqual([['ready', true, undefined], ['locked', null, 'machine.lockedReason.missingKey']]);
});

it('does not call a machine offline before its presence has arrived', () => {
  const waiting = createMachineFixture({ id: 'waiting', activeAt: Date.now() });
  const machines = [{ ...waiting, activity: undefined }, createMachineFixture({ id: 'off', active: false, activeAt: Date.now(), presenceProtocolVersion: 1 })];
  publishMachineActivityForTest([machines[1]!]);
  expect(projectUsageSourcesMachines(machines, new Map(machines.map(machine => [machine.id, getMachineDisplayName(machine, machines)])), Date.now(), { serverId: 'home', accountId: 'account' })
    .map(machine => [machine.id, machine.online])).toEqual(expect.arrayContaining([['waiting', null], ['off', false]]));
});

const confirm = vi.fn<(title: string, message?: string) => Promise<boolean>>();
const prompt = vi.fn<(options: Parameters<typeof Modal.prompt>[2]) => Promise<string | null>>();
const machineHostRenders = vi.hoisted(() => new Map<string, number>());
const viewport = vi.hoisted(() => {
  const defaultSize = { width: 800, height: 600, scale: 2, fontScale: 1 };
  return { defaultSize, size: defaultSize, listeners: new Set<() => void>() };
});
vi.mock('react-native', async () => {
  const React = await import('react');
  return (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: {
      get: () => viewport.size,
      addEventListener: (_event: 'change', listener: () => void) => {
        viewport.listeners.add(listener);
        return { remove: () => viewport.listeners.delete(listener) };
      },
    },
    View: React.forwardRef((props: Record<string, unknown>, ref) => {
      const id = props.testID;
      if (typeof id === 'string' && /^sources\.machine\.[^.]+$/.test(id)) {
        machineHostRenders.set(id, (machineHostRenders.get(id) ?? 0) + 1);
      }
      return React.createElement('View', { ...props, ref });
    }),
  });
});
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) => key === 'usage.board.sources.countedToggle' || key === 'usage.board.sources.sourceOptions'
      ? `${key}: ${params?.agent}` : key === 'machines.widgets.body.fleet.offlineGroup' ? `${params?.count} offline`
      : key === 'projects.identity.machineCount' ? `${params?.count} machines`
      : key === 'usage.board.sources.importReading' || key === 'usage.board.sources.importComplete'
        || key === 'usage.board.sources.importedRecords' || key === 'usage.board.sources.reading'
        || key === 'usage.board.sources.recordsNotCounted' ? `${key} ${params?.count}`
      : key === 'usage.board.sources.importRange' ? `${params?.result} ${params?.range}` : key,
  }),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      spies: {
        confirm: (title: string, message?: string) => confirm(title, message),
        prompt: (_title, _message, options) => prompt(options),
      },
    }).module,
);

const found: UsageSourceV1 = {
  serverId: 'home',
  machineId: 'mac',
  sourceId: 'claude-default',
  accountingSources: ['claude-assistant-usage', 'claude-sdk-result'],
  captureKind: 'from_logs',
  agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
  root: { kind: 'default', path: '/Users/ada/.claude' },
  consent: 'disabled',
  status: 'found',
  coverage: 'unknown',
  pendingCount: 0,
  asOfMs: null,
};
const lifetime: ServerAccountScopeLifetime = {
  scope: { serverId: 'home', accountId: 'account' },
  isCurrent: () => true,
  onRetire: () => ({ dispose: () => {} }),
};

/** The Machine RPC is the genuine boundary; Action admission, parsing and the controller stay real. */
function machineBoundary(initial: UsageSourceV1 = found, initialDiscovery?: readonly UsageSourceV1[], byMachine?: ReadonlyMap<string, readonly UsageSourceV1[]>) {
  const calls: string[] = [];
  let current = initial;
  let discovery = initialDiscovery;
  let discoveryFails = false;
  let discoveryFailureCode: string | undefined;
  let rootWriteFails = false;
  let stopRefusal: ActionExecuteFailure | null = null;
  let deleteRefusedAfterLocalStop = false;
  let discoveryHeld: Promise<void> | null = null;
  const settings = ActionsSettingsV1Schema.parse({
    v: 1,
    approvalWaivedSurfaces: {
      'usage.sources.consent.set': ['ui'],
      'usage.sources.stop': ['ui'],
      'usage.sources.history.delete': ['ui'],
      'usage.sources.root.set': ['ui'],
    },
  });
  const executor = createActionExecutor({
    usageSourceAction: createUsageSourceActionPort({
      serverId: 'home',
      assertCurrent: () => {},
      rpc: async (request) => {
        calls.push(request.actionId);
        if (request.actionId === 'usage.sources.discover' && discoveryFails) throw Object.assign(new Error('machine unavailable'), discoveryFailureCode ? { code: discoveryFailureCode } : {});
        if (request.actionId === 'usage.sources.consent.set') {
          current = {
            ...current,
            consent: 'enabled',
            status: 'reading',
            pendingCount: 12,
          };
          return { source: current };
        }
        if (request.actionId === 'usage.sources.stop') {
          if (stopRefusal) return stopRefusal;
          current = { ...current, consent: 'disabled', status: 'stopped' };
          return { source: current };
        }
        if (request.actionId === 'usage.sources.history.delete') {
          if (deleteRefusedAfterLocalStop) {
            current = { ...current, consent: 'disabled', status: 'found', pendingCount: 0 };
            return { ok: false, errorCode: 'machine-not-found', error: 'machine-not-found',
              effectAttempted: true, details: { consent: 'disabled', discardedPendingCount: 4 } };
          }
          return { success: true, deletedEventCount: 3 };
        }
        if (request.actionId === 'usage.sources.root.set') {
          if (rootWriteFails) return { ok: false, errorCode: 'usage_source_unavailable', error: 'usage_source_unavailable' };
          current = { ...current, root: { kind: request.input.root === null ? 'default' : 'override', path: request.input.root ?? found.root.path }, consent: 'disabled', status: 'found' };
          return { source: current };
        }
        const response = { sources: byMachine?.get(request.input.machineId) ?? discovery ?? [current] };
        if (request.actionId === 'usage.sources.discover' && discoveryHeld) await discoveryHeld;
        return response;
      },
    }),
    readActionsSettings: () => settings,
  } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
  return { calls, executor, setDiscovery: (sources: readonly UsageSourceV1[]) => { discovery = sources; },
    failRootWrite: (fails = true) => { rootWriteFails = fails; },
    setStopRefusal: (refusal: ActionExecuteFailure | null) => { stopRefusal = refusal; },
    refuseDeleteAfterLocalStop: () => { deleteRefusedAfterLocalStop = true; },
    failDiscovery: (fails = true, code?: string) => { discoveryFails = fails; discoveryFailureCode = code; },
    holdDiscovery: (until = new Promise<void>(() => {})) => { discoveryHeld = until; } };
}

async function mount(executor: ReturnType<typeof machineBoundary>['executor'], input = { agents: [] as string[], machines: ['mac'], sources: [] as string[] }, otherMachine = false, scopeLifetime = lifetime) {
  return renderScreen(
    <UsageSourcesMachines
      lifetime={scopeLifetime}
      serverId="home"
      executor={executor}
      testID="sources"
      input={input}
      machines={[
        { id: 'mac', name: 'MacBook Pro', online: true, homeDir: '/Users/ada' },
        ...(otherMachine ? [{ id: 'other', name: 'Other machine', online: true }] : []),
      ].filter(machine => !input.machines.length || input.machines.includes(machine.id))}
      hasOtherMachines={otherMachine}
    />,
  );
}

type Screen = Awaited<ReturnType<typeof mount>>;
/** The Counted switch is the consent control; its options menu holds folder and history Actions. */
async function setCounted(screen: Screen, card: string, value: boolean) {
  await act(async () => { await screen.findByTestId(`${card}.counted`)!.props.onValueChange(value); });
}
async function chooseOption(screen: Screen, card: string, option: string) {
  const menu = screen.findAllByType(ItemRowActions).find(node => node.props.overflowTriggerTestID === `${card}.options`)!;
  await act(async () => { await menu.props.actions.find((action: { id: string }) => action.id === `${card}.${option}`).onPress(); });
}

async function invokeMountedCommand(title: string) {
  const context = { surface: 'agent' } as const;
  const executor = createActionExecutor({ uiCurrentContextAction: request => executeCurrentUiContextAction(request) });
  const read = await executor.execute('ui.current_context.read', {}, context);
  if (!read.ok) throw new Error(read.errorCode);
  const command = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(row => row.title === title);
  if (!command) throw new Error(`Missing mounted command: ${title}`);
  let result: Awaited<ReturnType<typeof executor.execute>> | undefined;
  await act(async () => {
    result = await executor.execute('ui.current_context.command.invoke', { commandId: command.id }, context);
  });
  if (!result) throw new Error('Mounted command did not settle');
  return result;
}

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
beforeEach(async () => {
  home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-sources-controls.test', accountId: 'account' }], route: () => undefined });
  const server = home.homes.a!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
});
afterEach(async () => {
  standardCleanup();
  viewport.size = viewport.defaultSize;
  confirm.mockReset();
  prompt.mockReset();
  retireActiveServerAccountScopeLifetime();
  await home?.dispose(); home = undefined;
});

describe('Usage Sources body', () => {
  it('names each source control with its Agent, folder and machine across found and counted rows', async () => {
    const counted = { ...found, sourceId: 'counted', consent: 'enabled', status: 'ready',
      root: { kind: 'configured', path: '/Users/ada/work/.claude' } } satisfies UsageSourceV1;
    const other = { ...counted, machineId: 'other' };
    const boundary = machineBoundary(found, undefined, new Map([
      ['mac', [found, counted]], ['other', [other]],
    ]));
    const screen = await mount(boundary.executor, { agents: [], machines: [], sources: [] }, true);
    // The Laptop's two Claude roots form one group; a single counted one is shown, never folded behind Show all (S3).
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.counted')).toBeTruthy());
    expect(screen.findByTestId('sources.machine.mac.agent.claude.more.toggle')).toBeFalsy();
    const controls = [
      ['mac', 'claude-default', '~/.claude', 'MacBook Pro', ['add', 'options']],
      ['mac', 'counted', '~/work/.claude', 'MacBook Pro', ['counted', 'options']],
      ['other', 'counted', '/Users/ada/work/.claude', 'Other machine', ['counted', 'options']],
    ] as const;
    for (const [machine, source, folder, machineName, suffixes] of controls) {
      for (const suffix of suffixes) {
        const id = `sources.machine.${machine}.source.${source}.${suffix}`;
        await vi.waitFor(() => expect(screen.findByTestId(id)).toBeTruthy());
        const label = screen.findByTestId(id)!.props.accessibilityLabel;
        expect(label).toContain(usageAgentTitle('claude'));
        expect(label).toContain(folder);
        expect(label).toContain(machineName);
      }
    }
    await screen.unmount();
  });

  it('tells a server a person set up apart from the Agent\'s default folder', async () => {
    const agent = { pluginId: 'happier.agent.opencode', localId: 'opencode' };
    const folder = { ...found, sourceId: 'folder', agent, root: { kind: 'default', path: null } } satisfies UsageSourceV1;
    const server = { ...folder, sourceId: 'server',
      externalSessionSource: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' } } satisfies UsageSourceV1;
    const screen = await mount(machineBoundary(found, undefined, new Map([['mac', [folder, server]]])).executor);
    const label = (sourceId: string) =>
      screen.findByTestId(`sources.machine.mac.source.${sourceId}.add`)?.props.accessibilityLabel;
    await vi.waitFor(() => expect(label('server')).toBeTruthy());
    expect(label('server')).toContain('http://127.0.0.1:4096');
    expect(label('server')).not.toContain(t('usage.board.sources.defaultFolder'));
    expect(label('folder')).toContain(t('usage.board.sources.defaultFolder'));
    await screen.unmount();
  });

  it.each(['found', 'missing'] as const)('reports the actual settlement of the mounted %s Source folder prompt', async (kind) => {
    const initial: UsageSourceV1 = kind === 'found' ? found : {
      ...found, root: { kind: 'default', path: null }, status: 'unavailable',
    };
    const boundary = machineBoundary(initial);
    const notice = { code: 'action_automations_not_checked', reason: 'matching_unavailable' } as const;
    // The real admitted root Action answers through the app settlement boundary.
    const screen = await mount({
      ...boundary.executor,
      async execute(...args) {
        const settled = await boundary.executor.execute(...args);
        return args[0] === 'usage.sources.root.set' && settled.ok
          ? withActionAutomationNoticesV1(settled, [notice])
          : settled;
      },
    });
    const card = 'sources.machine.mac';
    const initialRow = kind === 'found' ? `${card}.source.claude-default` : `${card}.missing.claude-default`;
    if (kind === 'missing') {
      await vi.waitFor(() => expect(screen.findByTestId(`${card}.missing.toggle`)).toBeTruthy());
      await screen.pressByTestIdAsync(`${card}.missing.toggle`);
    }
    await vi.waitFor(() => expect(screen.findByTestId(initialRow)).toBeTruthy());
    const invoke = () => invokeMountedCommand(t('usage.board.sources.changeFolder'));
    prompt.mockResolvedValueOnce(null);
    const cancelled = await invoke();
    prompt.mockResolvedValueOnce(` ${initial.root.path ?? ''} `);
    const unchanged = await invoke();
    expect(boundary.calls).not.toContain('usage.sources.root.set');

    const newRoot = '/Users/ada/work/confirmed';
    const confirmFolder = () => prompt.mockImplementationOnce(async options => {
      options?.onConfirmContext?.({ surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
      return newRoot;
    });
    boundary.failRootWrite();
    confirmFolder();
    const failed = await invoke();
    expect(screen.findByTestId(initialRow)).toBeTruthy();
    expect(screen.findByTestId(`${card}.source.claude-default.add`)?.props.accessibilityLabel ?? '').not.toContain('~/work/confirmed');

    boundary.failRootWrite(false);
    confirmFolder();
    const changed = await invoke();
    expect(screen.findByTestId(`${card}.source.claude-default.add`)?.props.accessibilityLabel).toContain('~/work/confirmed');
    expect(boundary.calls.filter(id => id === 'usage.sources.root.set')).toHaveLength(2);
    expect.soft(cancelled).toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect.soft(unchanged).toMatchObject({ ok: true, result: { value: { status: 'unchanged' } } });
    expect.soft(failed).toMatchObject({ ok: false, errorCode: 'usage_source_unavailable' });
    expect.soft(changed).toMatchObject({ ok: true, result: { value: { status: 'changed' } }, automationNotices: [notice] });
    if (changed.ok) expect.soft(changed.result).toEqual(expect.objectContaining({ value: { status: 'changed' } }));
    expect.soft(JSON.stringify(changed)).not.toContain(newRoot);
    await screen.unmount();
  });
  it('reports the mounted Retry read failure and recovers after the Machine answers', async () => {
    const boundary = machineBoundary();
    boundary.failDiscovery();
    const screen = await mount(boundary.executor, undefined, false, { ...lifetime });
    await vi.waitFor(() => expect(screen.findByTestId('sources.unreadableMachines')).toBeTruthy());
    const invoke = () => invokeMountedCommand(`${t('usage.board.sources.machinesUnreadable')}: ${t('common.retry')}`);
    const failed = await invoke();
    expect(failed).toMatchObject({ ok: false, errorCode: 'usage_source_unavailable' });
    await vi.waitFor(() => expect(screen.findByTestId('sources.unreadableMachines')).toBeTruthy());
    expect(screen.findByTestId('sources.unreadableMachines')).toBeTruthy();
    boundary.failDiscovery(false);
    const retried = await invoke();
    expect(retried, JSON.stringify({ retried, machineReads: boundary.calls })).toMatchObject({ ok: true, result: { value: { status: 'refreshed' } } });
    expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy();
    await screen.unmount();
  });
  it('says why a folder could not be read, and lets Retry read it again and say what came out', async () => {
    const unread = { ...found, sourceId: 'claude-unread', root: { kind: 'default', path: null }, status: 'error', errorCode: 'agent_error' } satisfies UsageSourceV1;
    const boundary = machineBoundary(found, [unread, found]);
    const screen = await mount(boundary.executor);
    const row = 'sources.machine.mac.source.claude-unread';
    const line = () => screen.findAllByType(SurfaceFreshnessLine).find(node => node.props.testID === `${row}.failed`);
    await vi.waitFor(() => expect(line()?.props.reason).toBe(t('usage.board.sources.readerFailed')));
    const reads = boundary.calls.length;
    await act(async () => { await line()!.props.action.onPress(); });
    // A folder nobody counts yet is only read by looking for it again; its saved record answers nothing new.
    expect(boundary.calls.slice(reads)).toEqual(['usage.sources.discover']);
    expect(line()?.props).toMatchObject({ busy: false, reason: expect.stringContaining('triedAgain') });
    boundary.setDiscovery([found]);
    await act(async () => { await line()!.props.action.onPress(); });
    expect(line()).toBeUndefined();
    expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy();
    await screen.unmount();
  });
  it('discovers every Machine but mounts source controls only for visible Machine rows', async () => {
    const machines = Array.from({ length: 8 }, (_, i) => ({ id: `machine-${i}`, name: `Machine ${i}`, online: true }));
    const sources = new Map(machines.map(machine => [machine.id, [{ ...found, machineId: machine.id },
      { ...found, machineId: machine.id, sourceId: 'missing', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
        root: { kind: 'configured' as const, path: null }, status: 'unavailable' as const }]]));
    const boundary = machineBoundary(found, undefined, sources);
    let offset = 0;
    type Done = (x: number, y: number, width: number, height: number) => void;
    const contentNode = { measureInWindow: (done: Done) => done(0, -offset, 1000, 6000) };
    const tracker = createNearViewportTracker({ quantum: 44, initialViewportHeight: 900, overscan: false,
      readContentNode: () => contentNode });
    const screen = await renderScreen(<PluginUiScrollActivityProvider tracker={tracker}>
      <UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
        testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={machines} />
    </PluginUiScrollActivityProvider>, { createNodeMock: node => {
      const id = node.props.testID;
      if (typeof id !== 'string' || !/^sources\.machine\.machine-\d+(\.viewport)?$/.test(id)) return null;
      const index = Number(id.match(/machine-(\d+)/)![1]);
      return { measureInWindow: (done: Done) => done(0, 400 + index * 400 - offset, 1000, 300) };
    } });
    await vi.waitFor(() => expect(boundary.calls.filter(id => id === 'usage.sources.discover')).toHaveLength(8));
    const visibleRows = () => machines.flatMap(machine => screen.findByTestId(`sources.machine.${machine.id}.source.claude-default.add`) ? [machine.id] : []);
    await vi.waitFor(() => expect(visibleRows()).toEqual(['machine-0', 'machine-1']));
    await screen.pressByTestIdAsync('sources.machine.machine-0.missing.toggle');
    expect(screen.findByTestId('sources.machine.machine-0.missing.missing')).toBeTruthy();
    await act(async () => {
      offset = 2400;
      tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } } as never);
    });
    await vi.waitFor(() => expect(visibleRows()).toEqual(['machine-5', 'machine-6', 'machine-7']));
    await act(async () => { offset = 0; tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } } as never); });
    await vi.waitFor(() => expect(visibleRows()).toEqual(['machine-0', 'machine-1']));
    expect(screen.findByTestId('sources.machine.machine-0.missing.missing')).toBeTruthy();
  });
  it('keeps another Machine snapshot change local while updating the grouped status', async () => {
    const machines = Array.from({ length: 8 }, (_, i) => ({ id: `machine-${i}`, name: `Machine ${i}`, online: true }));
    const sources = new Map(machines.map(machine => [machine.id, [{ ...found, machineId: machine.id }]]));
    const boundary = machineBoundary(found, undefined, sources);
    const screen = await renderScreen(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={machines} />);
    await vi.waitFor(() => expect(machines.every(machine => screen.findByTestId(`sources.machine.${machine.id}.source.claude-default.add`))).toBe(true));
    machineHostRenders.clear();
    sources.set('machine-0', []);
    await act(async () => { publishHomeAccountChange('home', [], { usageSourcesMachineIds: ['machine-0'] }); });
    await vi.waitFor(() => expect(Boolean(screen.findByTestId('sources.machine.machine-0.source.claude-default.add'))).toBe(false));
    expect(screen.findByTestId('sources.emptyMachines')).toBeTruthy();
    expect(machines.slice(1).map(machine => machineHostRenders.get(`sources.machine.${machine.id}`) ?? 0)).toEqual(Array(7).fill(0));
  });
  it('decides missing once per Agent and hides untouched Happier runtime homes without hiding captured history', async () => {
    const codex = { ...found, sourceId: 'codex-user', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
      root: { kind: 'default', path: '/Users/ada/.codex' } } satisfies UsageSourceV1;
    const absent = { ...codex, sourceId: 'codex-absent', root: { kind: 'configured', path: null },
      status: 'unavailable' } satisfies UsageSourceV1;
    const runtime = { ...codex, sourceId: 'codex-runtime', root: { kind: 'materialized', path: '/stack-state/cli/connected-services/codex-home' } } satisfies UsageSourceV1;
    const stopped = { ...runtime, sourceId: 'codex-captured', status: 'stopped', asOfMs: 100 } satisfies UsageSourceV1;
    const boundary = machineBoundary(codex, [codex, absent, runtime, stopped]);
    const screen = await mount(boundary.executor);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.codex-user.add')).toBeTruthy());
    expect(Boolean(screen.findByTestId('sources.machine.mac.source.codex-runtime'))).toBe(false);
    // Captured history stays listed in its Agent's group.
    expect(screen.findByTestId('sources.machine.mac.source.codex-captured')).toBeTruthy();
    expect(Boolean(screen.findByTestId('sources.machine.mac.missing'))).toBe(false);
    await screen.update(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" machines={[]} input={{ agents: [], machines: [], sources: [] }} />);
    boundary.setDiscovery([absent, { ...absent, sourceId: 'codex-absent-two' }]);
    await screen.update(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" machines={[{ id: 'mac', name: 'Mac', online: true }]} input={{ agents: [], machines: [], sources: [] }} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.missing')).toBeTruthy());
    await screen.pressByTestIdAsync('sources.machine.mac.missing.toggle');
    expect(screen.findByTestId('sources.machine.mac.missing.codex-absent')).toBeTruthy();
    expect(Boolean(screen.findByTestId('sources.machine.mac.missing.codex-absent-two'))).toBe(false);
  });
  it('summarizes resolved empty machines and restores discovered content and retry after fresh demand', async () => {
    const boundary = machineBoundary(found, []);
    const props = { lifetime, serverId: 'home', executor: boundary.executor, testID: 'sources', input: { agents: [], machines: [], sources: [] } };
    const machine = { id: 'mac', name: 'Mac', online: true };
    const screen = await renderScreen(<UsageSourcesMachines {...props} machines={[machine, { ...machine, id: 'other' }]} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.emptyMachines')).toBeTruthy());
    expect(screen.findByTestId('sources.emptyMachines')?.props.accessibilityLabel).toContain('2');
    expect(screen.findAllHostsByTestId('sources.machine.mac')).toHaveLength(0);
    expect(screen.findAllHostsByTestId('sources.machine.other')).toHaveLength(0);

    await screen.update(<UsageSourcesMachines {...props} machines={[]} />);
    boundary.setDiscovery([found]);
    await screen.update(<UsageSourcesMachines {...props} machines={[machine]} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy());
    expect(screen.findByTestId('sources.emptyMachines')).toBeFalsy();

    await screen.update(<UsageSourcesMachines {...props} machines={[]} />);
    boundary.failDiscovery();
    await screen.update(<UsageSourcesMachines {...props} machines={[machine]} />);
    // A revisit keeps the sources it read a moment ago while its re-read fails (stale-while-revalidate, R139); the
    // failure is the machine's, said once beside its name, never "Can't read this source" on every row (R140).
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.readFailed')).toBeTruthy());
    expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy();
    expect(screen.getTextContent()).not.toContain(t('usage.board.sources.unavailable'));
    expect(screen.findAllHostsByTestId('sources.machine.mac.readFailed')).toHaveLength(1);
    expect(screen.findByTestId('sources.unreadableMachines')).toBeFalsy();
    // A machine never read before that can't be read says so once, grouped with its Retry, never also "Looking for files".
    await screen.update(<UsageSourcesMachines {...props} machines={[{ ...machine, id: 'fresh' }]} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.unreadableMachines')).toBeTruthy());
    expect(screen.getTextContent()).not.toContain(t('usage.board.sources.machineLooking'));
    expect(screen.findByTestId('sources.emptyMachines')).toBeFalsy();
    expect(screen.findAllHostsByTestId('sources.machine.fresh')).toHaveLength(0);
    boundary.failDiscovery(false);
    boundary.setDiscovery([]);
    await screen.pressByTestIdAsync('sources.unreadableMachines-action');
    await vi.waitFor(() => expect(screen.findByTestId('sources.emptyMachines')).toBeTruthy());
    expect(screen.findByTestId('sources.emptyMachines')?.props.accessibilityLabel).toContain('1');
    expect(screen.findByTestId('sources.unreadableMachines')).toBeFalsy();
  });
  it('holds a still-looking machine\'s room with its header and the shared loading rows (R138 Sources)', async () => {
    const boundary = machineBoundary(found, [found]);
    boundary.holdDiscovery();
    // A machine this Account scope has not read yet (a revisit opens on its last-known sources instead).
    const screen = await renderScreen(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor} testID="sources"
      input={{ agents: [], machines: [], sources: [] }} machines={[{ id: 'unread', name: 'MacBook Pro', online: true }]} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.unread.looking')).toBeTruthy());
    expect(screen.getTextContent()).toContain('MacBook Pro');
    // The grouped "Looking" line is replaced by the held section, never said twice.
    expect(screen.findByTestId('sources.lookingMachines')).toBeFalsy();
    await screen.unmount();
  });
  it('reports its height settled only once the machine inventory is read, and draws a machine\'s rows before its place is measured (#6)', async () => {
    // The dispatch remembers a body's height when it reports settled; a settled report from a loading inventory
    // recorded a 104 px room, and rows hidden until measured drew the body 536 px short at 390.
    const reports: { facts: boolean; settled: boolean }[] = [];
    const report = (state: { facts: boolean; settled: boolean }) => { reports.push(state); };
    const boundary = machineBoundary(found, [found]);
    const props = { lifetime, serverId: 'home', executor: boundary.executor, testID: 'sources', input: { agents: [], machines: [], sources: [] } };
    getStorage().setState({ machineListStatusByServerId: { home: 'loading' } });
    const screen = await renderScreen(<UsageBodySettledReportContext.Provider value={report}>
      <UsageSourcesMachines {...props} machines={[]} />
    </UsageBodySettledReportContext.Provider>);
    expect(screen.findByTestId('sources.loading')).toBeTruthy();
    expect(screen.findByTestId('sources.happier')).toBeTruthy();
    expect(boundary.calls).toEqual([]);
    expect(reports.some(state => state.settled)).toBe(false);
    // A machine whose place in the page is not measured yet (no node to measure here) draws its rows.
    type Done = (x: number, y: number, width: number, height: number) => void;
    const tracker = createNearViewportTracker({ quantum: 44, initialViewportHeight: 900, overscan: false,
      readContentNode: () => ({ measureInWindow: (done: Done) => done(0, 0, 1000, 6000) }) });
    await screen.update(<UsageBodySettledReportContext.Provider value={report}>
      <PluginUiScrollActivityProvider tracker={tracker}>
        <UsageSourcesMachines {...props} machines={[{ id: 'mac', name: 'MacBook Pro', online: true, homeDir: '/Users/ada' }]} />
      </PluginUiScrollActivityProvider>
    </UsageBodySettledReportContext.Provider>);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.claude-default.add')).toBeTruthy());
    expect(reports.at(-1)?.settled).toBe(true);
    await screen.unmount();
  });
  it('lays a phone-width body out stacked from its first frame, before it measures itself (#6: +536 px at 390)', async () => {
    const boundary = machineBoundary(found, [found]);
    const screen = await renderScreen(<WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 1, width: 'full', height: 'regular' },
      geometry: { width: 358, height: 600 } }}>
      <UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor} testID="sources"
        input={{ agents: [], machines: [], sources: [] }} machines={[{ id: 'mac', name: 'MacBook Pro', online: true }]} />
    </WidgetPresentationProvider>);
    // Stacked: the status sits under the title inside the row's body, so the row has only its mark and its body.
    const happier = screen.findHostByTestId('sources.happier')!;
    expect(happier.children.filter(child => typeof child !== 'string')).toHaveLength(2);
    await screen.unmount();
  });
  it('leads with what is counted: Happier sessions live, then each counted source with the time it was read', async () => {
    const counted = { ...found, consent: 'enabled', status: 'ready', coverage: 'complete', asOfMs: Date.UTC(2026, 9, 16, 12, 0) } as UsageSourceV1;
    const boundary = machineBoundary(counted);
    const screen = await mount(boundary.executor);
    expect(screen.findByTestId('sources.happier')).toBeTruthy();
    expect(screen.getTextContent()).toContain(t('usage.board.sources.happierLive'));
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy());
    // The counted source says when it was read, not a bare "up to date".
    expect(screen.getTextContent()).toContain('countedAsOf');
  });
  it('tells a chosen computer from a same-named one nobody chose', () => {
    const [chosen, other] = ['aaaa1111', 'bbbb2222'].map(id => createMachineFixture({ id, metadata: { ...createMachineFixture().metadata!, displayName: 'Laptop', host: 'laptop' } }));
    const [named] = projectUsageSourcesMachines([chosen!], new Map([[chosen!.id, getMachineDisplayName(chosen!, [chosen!, other!])]]), 1000, lifetime.scope);
    expect(named!.name).toContain('Laptop');
    expect(named!.name).not.toBe('Laptop');
  });
  it('uses a bounded inventory summary without starting discovery in the Overview tile projection', async () => {
    const boundary = machineBoundary();
    const screen = await renderScreen(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: [], sources: [] }} compact
      machines={[{ id: 'mac', name: 'Mac', online: true }, { id: 'off', name: 'Other', online: false }]} />);
    expect(screen.findByTestId('sources.summary')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.mac')).toBeFalsy();
    expect(boundary.calls).toEqual([]);
  });
  it('collapses offline identities without mounting discovery and keeps same-name online machines distinct', async () => {
    const boundary = machineBoundary();
    const screen = await renderScreen(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={[
        { id: 'mac', name: 'Laptop', online: true }, { id: 'mac', name: 'Laptop', online: true },
        { id: 'other', name: 'Laptop', online: true },
        { id: 'off-a', name: 'Laptop', online: false }, { id: 'off-b', name: 'Laptop', online: false },
      ]} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy());
    expect(screen.findAllHostsByTestId('sources.machine.mac')).toHaveLength(1);
    expect(screen.findByTestId('sources.machine.other')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.off-a')).toBeFalsy();
    // Offline machines are the Happier sessions row's meta, said once (design clarity 1203 #18), not a trailing line.
    expect(screen.findByTestId('sources.offline')).toBeFalsy();
    expect(screen.findByTestId('sources.happier.offline')?.props.children)
      .toBe('usage.board.sources.happierLive · usage.board.sources.machinesOffline');
  });
  // Usage Home, December 23: 6 of 20 first loads after sign-up read "1 machine offline" while the Home called it active.
  it('waits for a machine whose state is not known yet instead of calling it offline', async () => {
    const boundary = machineBoundary();
    const card = (online: boolean | null) => <UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={[{ id: 'mac', name: 'Laptop', online }]} />;
    const screen = await renderScreen(card(null));
    expect(screen.findByTestId('sources.happier.offline')).toBeFalsy();
    expect(screen.findByTestId('sources.machinesLoading')).toBeTruthy();
    expect(boundary.calls).toEqual([]);
    await screen.update(card(true));
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy());
    expect(screen.findByTestId('sources.machinesLoading')).toBeFalsy();
    // One this device can't open says so and offers Retry: neither offline nor loading without end.
    await screen.update(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={[{ id: 'mac', name: 'Laptop', online: null, locked: 'This device has no key yet' }]} />);
    expect(screen.findByTestId('sources.machinesLoading')).toBeFalsy();
    expect(screen.findByTestId('sources.happier.offline')).toBeFalsy();
    expect(screen.findByTestId('sources.unreadableMachines')).toBeTruthy();
    expect(screen.getTextContent()).toContain('This device has no key yet');
  });
  it.each([
    ['MACHINE_ENCRYPTION_UNAVAILABLE', 'machine.lockedReason.missingKey'],
    ['MACHINE_RPC_UNREACHABLE', 'errors.machineNotAnswering'],
    ['MACHINE_READ_FAILED', 'usage.board.sources.machinesUnreadable'],
  ] as const)('says why a Machine could not be read when a person can act on it (%s)', async (code, reason) => {
    const boundary = machineBoundary();
    boundary.failDiscovery(true, code);
    const screen = await renderScreen(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={[{ id: `never-read-${code}`, name: 'Laptop', online: true }]} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.unreadableMachines')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t(reason));
  });
  it('discovers only resolved machines and hides inventory outside the resolved Agent scope', async () => {
    const codex: UsageSourceV1 = { ...found, sourceId: 'codex-default',
      agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, accountingSources: ['codex-native-accounting'] };
    const boundary = machineBoundary(found, [found, codex]);
    const screen = await mount(boundary.executor, { agents: ['codex'], machines: ['mac'], sources: ['claude-assistant-usage'] }, true);
    await vi.waitFor(() => expect(boundary.calls).toContain('usage.sources.discover'));
    expect(Boolean(screen.findByTestId('sources.machine.other'))).toBe(false);
    expect(Boolean(screen.findByTestId('sources.machine.mac.source.claude-default'))).toBe(false);
    expect(Boolean(screen.findByTestId('sources.machine.mac.source.codex-default'))).toBe(false);
    await screen.update(<UsageSourcesMachines
      lifetime={lifetime} serverId="home" executor={boundary.executor} testID="sources"
      input={{ agents: ['claude'], machines: ['mac'], sources: ['claude-assistant-usage'] }}
      machines={[{ id: 'mac', name: 'MacBook Pro', online: true }]} />);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy());
    await screen.update(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: ['mac'], sources: ['codex-native-accounting'] }}
      machines={[{ id: 'mac', name: 'MacBook Pro', online: true }]} />);
    expect(screen.findByTestId('sources.machine.mac.source.codex-default')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeNull();
  });

  it('excludes runtime-only accounting and capture-path aliases without browsing source records', async () => {
    const boundary = machineBoundary();
    const screen = await mount(boundary.executor, { agents: [], machines: ['mac'], sources: ['runtime'] });
    await vi.waitFor(() => expect(screen.findByTestId('sources.emptyMachines')).toBeTruthy());
    expect(Boolean(screen.findByTestId('sources.machine.mac.source.claude-default'))).toBe(false);
    expect(boundary.calls).toEqual(['usage.sources.discover']);
    await screen.update(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" machines={[{ id: 'mac', name: 'Mac', online: true }]}
      input={{ agents: [], machines: ['mac'], sources: ['native'] }} />);
    expect(Boolean(screen.findByTestId('sources.machine.mac.source.claude-default'))).toBe(false);
  });

  it('uses the qualified Agent identity without treating another plugin local id as a bundled Agent', async () => {
    const external = { ...found, agent: { pluginId: 'third.party', localId: 'claude' } };
    const boundary = machineBoundary(external);
    const screen = await mount(boundary.executor, { agents: ['claude'], machines: ['mac'], sources: [] });
    await vi.waitFor(() => expect(boundary.calls).toContain('usage.sources.discover'));
    expect(Boolean(screen.findByTestId('sources.machine.mac.source.claude-default'))).toBe(false);
    await screen.update(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" machines={[{ id: 'mac', name: 'MacBook Pro', online: true }]}
      input={{ agents: [buildQualifiedPluginContributionKey(external.agent)], machines: ['mac'], sources: [] }} />);
    await vi.waitFor(() => expect(Boolean(screen.findByTestId('sources.machine.mac.source.claude-default'))).toBe(true));
  });
  it('keeps Stop and separately confirmed Delete available for unsupported retained capture', async () => {
    const boundary = machineBoundary({ ...found, consent: 'enabled', status: 'unsupported', pendingCount: 4, errorCode: 'native_ingest_unsupported' });
    const screen = await mount(boundary.executor);
    const card = 'sources.machine.mac.source.claude-default';
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(true));
    await setCounted(screen, card, false);
    expect(boundary.calls).toContain('usage.sources.stop');
    expect(boundary.calls).not.toContain('usage.sources.history.delete');
    await chooseOption(screen, card, 'delete');
    expect(boundary.calls).toContain('usage.sources.history.delete');
  });

  it('shows a Stop refusal with its Action cause and keeps the loaded Sources usable', async () => {
    const active = { ...found, consent: 'enabled', status: 'ready' } satisfies UsageSourceV1;
    const sibling = { ...found, sourceId: 'other-default', machineId: 'other' } satisfies UsageSourceV1;
    const boundary = machineBoundary(active, undefined, new Map([['other', [sibling]]]));
    const refusal: ActionExecuteFailure = {
      ok: false, errorCode: 'source_access_denied', error: 'source_access_denied', requestId: 'source-stop-refused', effectAttempted: false,
      failureCause: { phase: 'execution_authorization', errorClass: 'RpcError', errorCode: 'access_denied', httpStatus: 403 },
    };
    boundary.setStopRefusal(refusal);
    const screen = await mount(boundary.executor, { agents: [], machines: [], sources: [] }, true, { ...lifetime });
    const machine = 'sources.machine.mac';
    const card = `${machine}.source.claude-default`;
    const siblingAdd = 'sources.machine.other.source.other-default.add';
    await vi.waitFor(() => expect(screen.findByTestId(siblingAdd)).toBeTruthy());
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(true));

    await setCounted(screen, card, false);

    expect(boundary.calls).toContain('usage.sources.stop');
    expect(screen.findByTestId(`${machine}.actionFailed`)).toBeTruthy();
    expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
    expect(screen.findByTestId(`${machine}.readFailed`)).toBeFalsy();
    const details = screen.findAllByType(TechnicalDetailsDisclosure)
      .find(node => node.props.testID === `${machine}.actionFailed.technicalDetails`);
    expect(details?.props.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'code', value: 'source_access_denied' }),
      expect.objectContaining({ key: 'requestId', value: 'source-stop-refused' }),
      expect.objectContaining({ key: 'effectAttempted', value: 'false' }),
      expect.objectContaining({ key: 'causeCode', value: 'access_denied' }),
      expect.objectContaining({ key: 'httpStatus', value: '403' }),
    ]));
    expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(true);
    expect(screen.findByTestId(siblingAdd)).toBeTruthy();

    boundary.setStopRefusal(null);
    await setCounted(screen, card, false);
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(false));
    expect(screen.findByTestId(`${machine}.actionFailed`)).toBeFalsy();
    expect(boundary.calls.filter(actionId => actionId === 'usage.sources.stop')).toHaveLength(2);
    expect(boundary.calls).not.toContain('usage.sources.history.delete');
    await screen.unmount();
  });

  it('keeps the active Sources refusal and reads mixed cards in insertion order after resizing to phone', async () => {
    const active = { ...found, consent: 'enabled', status: 'ready' } satisfies UsageSourceV1;
    const sibling = {
      ...found, sourceId: 'codex-default', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
      root: { kind: 'default', path: '/Users/ada/.codex' },
    } satisfies UsageSourceV1;
    const boundary = machineBoundary(active, [active, sibling]);
    boundary.setStopRefusal({ ok: false, errorCode: 'action_disabled', error: 'action_disabled' });
    const scope = { ...lifetime };
    function SourcesGroup() {
      const columns = resolveWidgetGroupColumns('full', useDeviceType() === 'phone');
      return <WidgetGroupFrame testID="group" group={{ id: 'group', width: 'full', dividers: 'hairline', frameStyle: 'card' }}
        placement="board" columns={columns} customizing={false} title={null} accessibilityLabel="Sources group"
        cells={[{ id: 'sources', columnSpan: 2, rowSpan: 4 }, { id: 'coverage', columnSpan: 1, rowSpan: 1 }, { id: 'unpriced', columnSpan: 1, rowSpan: 1 }]}
        renderChild={(id) => id === 'sources' ? <UsageSourcesMachines lifetime={scope} serverId="home" executor={boundary.executor}
          testID="sources" machines={[{ id: 'mac', name: 'MacBook Pro', online: true }]}
          input={{ agents: [], machines: ['mac'], sources: [] }} /> : <View />} />;
    }
    const mountGrid = () => renderLayout(
      <CardGrid testID="grid" columns={2}>
        <CardGridCell key="first" rows={1}><View testID="reading.first" /></CardGridCell>
        <CardGridCell key="second" rows={2}><View testID="reading.second" /></CardGridCell>
        <CardGridCell key="third" rows={1}><View testID="reading.third" /></CardGridCell>
        <CardGridCell key="sources-group" rows={6} span="row"><View testID="reading.sources"><SourcesGroup /></View></CardGridCell>
        <CardGridCell key="last" rows={1}><View testID="reading.last" /></CardGridCell>
      </CardGrid>,
    );
    viewport.size = { ...viewport.defaultSize, width: 1440, height: 900 };
    const screen = await mountGrid();
    const layoutGrid = (width: number) => {
      const [grid] = screen.findAll((node) => node.props.testID === 'grid' && typeof node.props.onLayout === 'function');
      grid!.props.onLayout({ nativeEvent: { layout: { width, height: 900 } } });
    };
    const resize = (width: number) => act(() => {
      viewport.size = { ...viewport.size, width };
      for (const listener of [...viewport.listeners]) listener();
      layoutGrid(width);
    });
    const readingOrder = () => screen.findAll((node) => typeof node.type === 'string'
      && typeof node.props.testID === 'string' && node.props.testID.startsWith('reading.'))
      .map((node) => node.props.testID);
    const machine = 'sources.machine.mac';
    const card = `${machine}.source.claude-default`;
    const siblingAdd = `${machine}.source.codex-default.add`;
    const refusal = `${machine}.actionFailed`;
    const desktopOrder = ['reading.first', 'reading.third', 'reading.second', 'reading.sources', 'reading.last'];
    act(() => layoutGrid(1440));
    expect(readingOrder()).toEqual(desktopOrder);
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(true));
    await setCounted(screen, card, false);
    expect(screen.findByTestId(refusal)).toBeTruthy();
    expect(screen.findByTestId(siblingAdd)).toBeTruthy();

    act(() => layoutGrid(390));
    expect(readingOrder()).toEqual(desktopOrder);
    expect(screen.findByTestId(refusal)).toBeTruthy();

    resize(390);

    expect(readingOrder()).toEqual(['reading.first', 'reading.second', 'reading.third', 'reading.sources', 'reading.last']);
    expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(true);
    expect(screen.findByTestId(siblingAdd)).toBeTruthy();
    expect(screen.findByTestId(refusal)).toBeTruthy();
    expect(boundary.calls).toEqual(['usage.sources.discover', 'usage.sources.stop']);

    await screen.unmount();
    const reopened = await mountGrid();
    await vi.waitFor(() => expect(reopened.findByTestId(`${card}.counted`)?.props.value).toBe(true));
    expect(reopened.findByTestId(refusal)).toBeFalsy();
    expect(boundary.calls).toEqual(['usage.sources.discover', 'usage.sources.stop', 'usage.sources.discover']);
    await reopened.unmount();
  });

  it('keeps the partial Delete settlement visible when the source becomes a found row', async () => {
    const boundary = machineBoundary({ ...found, consent: 'enabled', status: 'ready', pendingCount: 4 });
    boundary.refuseDeleteAfterLocalStop();
    const screen = await mount(boundary.executor);
    const card = 'sources.machine.mac.source.claude-default';
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(true));
    await chooseOption(screen, card, 'delete');
    const wake = UsageSourcesInvalidationV1Schema.parse({
      type: 'usage-sources-invalidated', machineId: 'mac', installationId: 'installation',
    });
    await act(async () => { applyUsageSocketUpdate(wake, 'home', 'account'); });
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.add`)).toBeTruthy());
    expect(screen.getTextContent()).toContain('usage.board.sources.deleteRefused');
  });

  it('shows the server disclosure only where a source can be enabled, not under a source that cannot be read', async () => {
    const boundary = machineBoundary({ ...found, consent: 'disabled', status: 'unsupported' });
    const screen = await mount(boundary.executor);
    const card = 'sources.machine.mac.source.claude-default';
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.notReadable')).toBeTruthy());
    expect(screen.getTextContent()).not.toContain('usage.board.sources.privacyShort');
    const readable = await mount(machineBoundary().executor);
    await vi.waitFor(() => expect(readable.findByTestId(`${card}.add`)).toBeTruthy());
    // One line at rest; the server's exact disclosure is one press away (81 R9).
    expect(readable.getTextContent()).toContain('usage.board.sources.privacyShort');
    expect(readable.getTextContent()).not.toContain(USAGE_SOURCE_CONSENT_DISCLOSURE);
    await readable.pressByTestIdAsync('sources.disclosure.detail');
    expect(readable.getTextContent()).toContain(USAGE_SOURCE_CONSENT_DISCLOSURE);
  });

  it('edits and removes a discovered root before fresh disclosure consent, including after Stop', async () => {
    const boundary = machineBoundary({ ...found, root: { kind: 'override', path: '/configured' } });
    const screen = await mount(boundary.executor);
    const card = 'sources.machine.mac.source.claude-default';
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.add`)).toBeTruthy());
    prompt.mockResolvedValueOnce('/new/root');
    await chooseOption(screen, card, 'folder');
    expect(boundary.calls).not.toContain('usage.sources.consent.set');
    await chooseOption(screen, card, 'defaultFolder');
    expect(boundary.calls).not.toContain('usage.sources.consent.set');
    await screen.pressByTestIdAsync(`${card}.add`);
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.counted`)).toBeTruthy());
    await setCounted(screen, card, false);
    prompt.mockResolvedValueOnce('/stopped/root');
    await chooseOption(screen, card, 'folder');
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.add`)).toBeTruthy());
  });
  it('leaves waived source consent to the canonical Action policy without a caller confirmation', async () => {
    const boundary = machineBoundary();
    const screen = await mount(boundary.executor);
    const card = 'sources.machine.mac.source.claude-default';
    await vi.waitFor(() =>
      expect(screen.findByTestId(`${card}.add`)).toBeTruthy(),
    );
    expect(boundary.calls).toEqual(['usage.sources.discover']);

    await screen.pressByTestIdAsync(`${card}.add`);
    await vi.waitFor(() =>
      expect(screen.findByTestId(`${card}.counted`)?.props.value).toBe(true),
    );
    expect(boundary.calls).toEqual([
      'usage.sources.discover',
      'usage.sources.consent.set',
    ]);
    expect(screen.findByTestId(`${card}.add`)).toBeFalsy();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps one Agent\'s roots in one group: the roots that need you shown, the rest behind Show all, a shared status said once', async () => {
    const codex = { ...found, sourceId: 'codex-user', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
      root: { kind: 'default', path: '/Users/ada/.codex' } } satisfies UsageSourceV1;
    const stopped = (id: string) => ({ ...codex, sourceId: id, root: { kind: 'configured', path: `/tmp/${id}` },
      consent: 'disabled', status: 'stopped', asOfMs: 100 } satisfies UsageSourceV1);
    const boundary = machineBoundary(found, [stopped('codex-a'), found, codex, stopped('codex-b')]);
    const screen = await mount(boundary.executor);
    const group = 'sources.machine.mac.agent.codex';
    await vi.waitFor(() => expect(screen.findByTestId(`${group}.summary`)).toBeTruthy());
    // One line counts the Agent's roots by state; the root that needs you (Add) stays out of the fold.
    expect(screen.findByTestId(`${group}.summary`)?.props.children)
      .toBe('usage.board.sources.folderCount · usage.board.sources.groupToAdd · usage.board.sources.groupStopped');
    expect(screen.findByTestId('sources.machine.mac.source.codex-user.add')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.mac.source.codex-a')).toBeFalsy();
    // A lone root keeps its own row.
    expect(screen.findByTestId('sources.machine.mac.agent.claude')).toBeFalsy();
    expect(screen.findByTestId('sources.machine.mac.source.claude-default.add')).toBeTruthy();
    await act(async () => { screen.findByTestId(`${group}.more.toggle`)?.props.onPress?.(); });
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.codex-b')).toBeTruthy());
    // Both stopped roots share their status: the group says it, no root repeats it.
    expect(screen.getTextContent().split(t('usage.board.sources.stopped'))).toHaveLength(1);
  });

  it.each([
    ['not_authorized', 'usage.board.sources.permissionDenied'],
    ['plugin_activation_failed', 'pluginSurfaces.originReason.activation_refused'],
  ] as const)('shows a source refusal (%s) with its own status and no offer to resume', async (errorCode, label) => {
    const boundary = machineBoundary({ ...found, sourceId: 'codex-default', agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
      root: { kind: 'default', path: null }, status: 'error', coverage: 'unsupported', errorCode });
    const screen = await mount(boundary.executor);
    const card = 'sources.machine.mac.source.codex-default';
    await vi.waitFor(() => expect(screen.findByTestId(`${card}.failed`)).toBeTruthy());
    expect(screen.getTextContent()).toContain(t(label));
    expect(screen.getTextContent()).not.toContain(t('usage.board.sources.unsupported'));
    expect(screen.findByTestId(`${card}.counted`)?.props.disabled).toBe(true);
    expect(screen.findByTestId(`${card}.add`)).toBeFalsy();
  });

  it('says how many records are not counted yet beside each source\'s own cause', async () => {
    const source = (agent: string, facts: Partial<UsageSourceV1>): UsageSourceV1 => ({ ...found, sourceId: agent,
      agent: { pluginId: `happier.agent.${agent}`, localId: agent }, root: { kind: 'default', path: `/Users/ada/.${agent}` },
      consent: 'enabled', coverage: 'complete', ...facts });
    const boundary = machineBoundary(found, [
      // A cause this app has no words for yet keeps the general one.
      source('codex', { status: 'error', errorCode: 'accounting_read_failed', pendingCount: 433_387, asOfMs: 100 }),
      source('claude', { status: 'error', errorCode: 'native_ingest_unavailable', pendingCount: 59_371 }),
      source('gemini', { status: 'unavailable', errorCode: 'source_unavailable', pendingCount: 1 }),
      source('opencode', { status: 'stopped', consent: 'disabled', pendingCount: 12 }),
      source('pi', { status: 'ready', pendingCount: 7 }),
      source('qwen', { status: 'reading', pendingCount: 433_387 }),
      source('kimi', { status: 'error', errorCode: 'invalid-params', pendingCount: 0 }),
      source('amp', { status: 'error', errorCode: 'native_ingest_home_update_required', pendingCount: 3 }),
    ]);
    const screen = await mount(boundary.executor);
    const words = (id: string) => (screen.findByTestId(id)?.findAll(node => typeof node.type === 'string') ?? [])
      .flatMap(node => node.children.filter((child): child is string => typeof child === 'string')).join('|');
    const row = (agent: string) => words(`sources.machine.mac.source.${agent}`);
    await vi.waitFor(() => expect(row('codex')).not.toBe(''));
    const behind = (count: string) => `usage.board.sources.recordsNotCounted ${count}`;
    expect.soft(row('codex')).toContain(`usage.board.sources.failed · ${behind('433,387')}`);
    expect.soft(row('claude')).toContain(`usage.board.sources.importHomeUnavailable · ${behind('59,371')}`);
    expect.soft(row('gemini')).toContain(`usage.board.sources.folderUnavailable · ${behind('1')}`);
    expect.soft(row('opencode')).toContain(`usage.board.sources.stopped · ${behind('12')}`);
    // Records wait, so the source is not "up to date".
    expect.soft(row('pi')).toContain(behind('7'));
    expect.soft(row('pi').split('|')).not.toContain('usage.board.sources.counted');
    // A read in progress already says how many are left.
    expect.soft(row('qwen')).toContain('usage.board.sources.reading 433,387');
    expect.soft(row('qwen')).not.toContain('recordsNotCounted');
    expect.soft(row('kimi')).toContain('usage.board.sources.failed');
    expect.soft(row('kimi')).not.toContain('recordsNotCounted');
    expect.soft(row('amp')).toContain(`usage.board.sources.importHomeUpdateRequired · ${behind('3')}`);
  });

  it('adds up the records its folded roots have not counted in the Agent\'s summary, then says each root\'s own', async () => {
    const root = (id: string, facts: Partial<UsageSourceV1>): UsageSourceV1 => ({ ...found, sourceId: id,
      root: { kind: 'configured', path: `/tmp/${id}` }, consent: 'disabled', status: 'stopped', ...facts });
    const boundary = machineBoundary(found, [root('a', { pendingCount: 433_000 }), root('b', { pendingCount: 387 }), root('c', {})]);
    const screen = await mount(boundary.executor);
    const group = 'sources.machine.mac.agent.claude';
    await vi.waitFor(() => expect(screen.findByTestId(`${group}.summary`)).toBeTruthy());
    expect(screen.findByTestId(`${group}.summary`)?.props.children)
      .toBe('usage.board.sources.folderCount · usage.board.sources.stopped · usage.board.sources.recordsNotCounted 433,387');
    await act(async () => { screen.findByTestId(`${group}.more.toggle`)?.props.onPress?.(); });
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.b')).toBeTruthy());
    expect(screen.getTextContent()).toContain('usage.board.sources.recordsNotCounted 433,000');
    expect(screen.getTextContent()).toMatch(/usage\.board\.sources\.recordsNotCounted 387(?!\d)/);
    // The status they share is still said once.
    expect(screen.getTextContent().split('usage.board.sources.stopped')).toHaveLength(2);
  });

  it.each(['first connection only', 'completion before first connection', 'completion after first connection'] as const)(
    'settles a delayed first Sources read with %s', async (order) => {
      const reading: UsageSourceV1 = {
        serverId: 'home', machineId: 'mac', sourceId: 'pi-root',
        agent: { pluginId: 'happier.agent.pi', localId: 'pi' },
        root: { kind: 'configured', path: '/usage/pi/sessions' },
        consent: 'enabled', status: 'reading', coverage: 'complete', pendingCount: 0, asOfMs: null,
        latestImport: { status: 'complete', startedAtMs: 1, sessionCount: 1 },
      };
      const ready: UsageSourceV1 = { ...reading, status: 'ready' };
      const boundary = machineBoundary(reading);
      const response = createDeferred<void>();
      boundary.holdDiscovery(response.promise);
      const scopeLifetime = { ...lifetime };
      const screen = await mount(boundary.executor, undefined, false, scopeLifetime);
      await vi.waitFor(() => expect(boundary.calls).toEqual(['usage.sources.discover']));

      const wake = UsageSourcesInvalidationV1Schema.parse({
        type: 'usage-sources-invalidated', machineId: 'mac', installationId: 'installation',
      });
      const complete = () => {
        boundary.setDiscovery([ready]);
        applyUsageSocketUpdate(wake, 'home', 'account');
        applyUsageSocketUpdate(wake, 'home', 'account');
      };
      await act(async () => {
        if (order === 'completion before first connection') complete();
        publishHomeAccountChange('home', undefined, { source: 'connected', changesCatchUp: true, firstConnect: true });
        if (order === 'completion after first connection') complete();
        response.resolve();
      });
      const readingLabel = t('usage.board.sources.readingStarted');
      const countedLabel = t('usage.board.sources.counted');
      const completed = order !== 'first connection only';
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(completed ? countedLabel : readingLabel));
      if (completed) expect(screen.getTextContent()).not.toContain(readingLabel);
      expect(screen.getTextContent()).toContain('usage.board.sources.importComplete 1');
      expect(boundary.calls).toEqual(completed ? ['usage.sources.discover', 'usage.sources.get'] : ['usage.sources.discover']);
      await screen.unmount();

      boundary.setDiscovery([ready]);
      const reopened = await mount(boundary.executor, undefined, false, scopeLifetime);
      await vi.waitFor(() => expect(reopened.getTextContent()).toContain(countedLabel));
      expect(reopened.getTextContent()).not.toContain(readingLabel);
      await reopened.unmount();
    },
  );

  it('updates one mounted import line per Agent from Machine pushes across 23 roots and 520 offline Machines', async () => {
    const roots = Array.from({ length: 23 }, (_, index): UsageSourceV1 => ({
      ...found, sourceId: `root-${index}`, status: 'stopped', asOfMs: 1800,
      agent: index < 19 ? { pluginId: 'happier.agent.codex', localId: 'codex' }
        : index === 21 ? { pluginId: 'happier.agent.pi', localId: 'pi' } : found.agent,
      root: { kind: 'configured', path: `/tmp/source-${index}` },
      latestImport: index === 21 ? { status: 'failed', startedAtMs: 21, sessionCount: 0, errorCode: 'not_authorized' }
        : { status: 'complete', startedAtMs: index, sessionCount: 4812,
          dateRange: { startMs: Date.UTC(2026, 2, 2, 12), endMs: Date.UTC(2026, 11, 3, 12) } },
    }));
    const boundary = machineBoundary(found, roots);
    const machines = [
      { id: 'mac', name: 'MacBook Pro', online: true },
      ...Array.from({ length: 520 }, (_, index) => ({ id: `offline-${index}`, name: `Offline ${index}`, online: false })),
    ];
    const screen = await renderScreen(<UsageSourcesMachines lifetime={lifetime} serverId="home" executor={boundary.executor}
      testID="sources" input={{ agents: [], machines: [], sources: [] }} machines={machines} />);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('usage.board.sources.importComplete 4,812'));
    expect(screen.getTextContent()).toContain('Mar 2 – Dec 3');
    const codex = 'sources.machine.mac.agent.codex';
    const claude = 'sources.machine.mac.agent.claude';
    const pi = 'sources.machine.mac.source.root-21';
    const line = (parent: string) => screen.findByTestId(parent)?.findAllByProps({ testID: `${parent}.import` })[0]?.props.children;
    expect(line(codex)).toBe('usage.board.sources.importComplete 4,812 Mar 2 – Dec 3');
    expect(line(claude)).toBe('usage.board.sources.importComplete 4,812 Mar 2 – Dec 3');
    expect(line(pi)).toBe(t('usage.board.sources.permissionDenied'));
    expect(boundary.calls).toEqual(['usage.sources.discover']);

    const invalidation = UsageSourcesInvalidationV1Schema.parse({
      type: 'usage-sources-invalidated', machineId: 'mac', installationId: 'installation',
    });
    const dateRange = { startMs: Date.UTC(2026, 2, 2, 12), endMs: Date.UTC(2026, 11, 3, 12) };
    const showPushedImport = async (latestImport: NonNullable<UsageSourceV1['latestImport']>, expected: string) => {
      // The separate Action caller changed the Machine's RPC response. This view only receives the socket wake.
      boundary.setDiscovery([...roots.slice(0, -1), { ...roots[22], consent: 'enabled', latestImport }]);
      await act(async () => { applyUsageSocketUpdate(invalidation, 'home', 'account'); });
      await vi.waitFor(() => expect(line(claude)).toBe(expected));
    };
    await showPushedImport({ status: 'reading', startedAtMs: 23, sessionCount: 0 }, 'usage.board.sources.importReading 0');
    await showPushedImport({ status: 'reading', startedAtMs: 23, sessionCount: 1204, dateRange }, 'usage.board.sources.importReading 1,204');
    await showPushedImport({ status: 'complete', startedAtMs: 23, sessionCount: 3200, dateRange }, 'usage.board.sources.importComplete 3,200 Mar 2 – Dec 3');
    expect(boundary.calls).toEqual(['usage.sources.discover', ...Array(3).fill('usage.sources.get')]);

  });

  it('shows accepted import coverage on a cold mount with the Machine offline', async () => {
    const dateRange = { startMs: Date.UTC(2026, 2, 2, 12), endMs: Date.UTC(2026, 11, 3, 12) };
    let releaseCoverage = () => {};
    const answered = new Promise<void>(resolve => { releaseCoverage = resolve; });
    const homeDomainAction = vi.fn<NonNullable<ActionExecutorDeps['homeDomainAction']>>(async () => (await answered, { imports: [
      { machineId: 'mac', agentId: 'claude', recordCount: 4000, firstObservedAtMs: dateRange.startMs,
        lastObservedAtMs: dateRange.endMs, lastReceivedAtMs: dateRange.endMs },
    ] }));
    const usageSourceAction = vi.fn<NonNullable<ActionExecutorDeps['usageSourceAction']>>(async () => ({ sources: [] }));
    const executor = createActionExecutor({ homeDomainAction, usageSourceAction } as ActionExecutorDeps);
    const disconnected = [{ id: 'mac', name: 'MacBook Pro', online: false },
      ...Array.from({ length: 520 }, (_, index) => ({ id: `off-${index}`, name: 'Offline', online: false }))];
    const view = (agents: string[]) => <UsageSourcesMachines lifetime={lifetime}
      serverId="home" executor={executor} testID="offline-imports"
      input={{ agents, machines: [], sources: [] }} machines={disconnected} />;
    const screen = await renderScreen(view(['claude']));
    // The read holds its rows' room, so the cards below stay put when the records land (USAGE-DESIGN-326 D14).
    expect(screen.findByTestId('offline-imports.importsLoading')).toBeTruthy();
    releaseCoverage();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('usage.board.sources.importedRecords 4,000 Mar 2 – Dec 3'));
    expect(screen.findByTestId('offline-imports.importsLoading')).toBeFalsy();
    expect(screen.getTextContent()).toContain('MacBook Pro');
    expect(homeDomainAction).toHaveBeenCalledTimes(1);
    await screen.update(view(['claude']));
    await flushHookEffects({ cycles: 10 });
    expect.soft(homeDomainAction, 'one initial Account read and zero reads for equal inventory scope').toHaveBeenCalledTimes(1);
    expect(screen.getTextContent()).toContain('usage.board.sources.importedRecords 4,000 Mar 2 – Dec 3');
    const beforeChangedScope = homeDomainAction.mock.calls.length;
    await screen.update(view([]));
    await vi.waitFor(() => expect(homeDomainAction).toHaveBeenCalledTimes(beforeChangedScope + 1));
    expect(usageSourceAction).not.toHaveBeenCalled();
  });

  it('issues no Sources reads while retained and hidden, then reads current Machine and offline coverage on return', async () => {
    let recordCount = 100;
    const coverage = vi.fn<NonNullable<ActionExecutorDeps['homeDomainAction']>>(async () => ({ imports: [
      { machineId: 'offline', agentId: 'claude', recordCount, firstObservedAtMs: 1000, lastObservedAtMs: 2000, lastReceivedAtMs: 2000 },
    ] }));
    const boundary = machineBoundary();
    const home = createActionExecutor({ homeDomainAction: coverage } as ActionExecutorDeps);
    const executor = { execute: (...args: Parameters<typeof home.execute>) =>
      args[0] === USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 ? home.execute(...args) : boundary.executor.execute(...args) };
    const machines = [{ id: 'mac', name: 'MacBook Pro', online: true }, { id: 'offline', name: 'Offline', online: false }];
    const input = { agents: [], machines: [], sources: [] };
    const view = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
      <UsageSourcesMachines lifetime={lifetime} serverId="home" executor={executor} testID="sources" input={input} machines={machines} />
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(view(true));
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('usage.board.sources.importedRecords 100'));
      expect(boundary.calls).toEqual(['usage.sources.discover']);
      expect(coverage).toHaveBeenCalledTimes(1);
      await screen.update(view(false));
      recordCount = 200;
      boundary.setDiscovery([{ ...found, sourceId: 'found-while-hidden' }]);
      const notice = UsageSourcesInvalidationV1Schema.parse({
        type: 'usage-sources-invalidated', machineId: 'mac', installationId: 'installation',
      });
      await act(async () => {
        applyUsageSocketUpdate(notice, 'home', 'account');
        publishHomeAccountChange('home', undefined, { source: 'snapshot' });
      });
      expect([boundary.calls.length - 1, coverage.mock.calls.length - 1], 'hidden Machine and Account reads').toEqual([0, 0]);
      await screen.update(view(true));
      await vi.waitFor(() => {
        expect(screen.findByTestId('sources.machine.mac.source.found-while-hidden')).toBeTruthy();
        expect(screen.getTextContent()).toContain('usage.board.sources.importedRecords 200');
      });
      expect(boundary.calls).toHaveLength(2);
      expect(coverage).toHaveBeenCalledTimes(2);
    } finally { await screen.unmount(); }
  });

  it('says the server disclosure once for the page however many sources can be added', async () => {
    const second = { ...found, sourceId: 'claude-work', root: { kind: 'configured', path: '/Users/ada/work/.claude' } } as UsageSourceV1;
    const boundary = machineBoundary(found, [found, second]);
    const screen = await mount(boundary.executor);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.source.claude-work.add')).toBeTruthy());
    expect(screen.getTextContent().split('usage.board.sources.privacyShort')).toHaveLength(2);
  });

  it('folds Agents with nothing readable on the machine into one line, each folder one press away (82B Sources #1)', async () => {
    const unreadable = (localId: string): UsageSourceV1 => ({ ...found, sourceId: `${localId}-default`, agent: { pluginId: `happier.agent.${localId}`, localId },
      consent: 'disabled', status: 'unsupported' });
    // An Agent whose outside sessions can be browsed folds too (82C B5: nine such rows stayed on QA A).
    const browsable: UsageSourceV1 = { ...unreadable('antigravity'), externalSessionSource: { kind: 'archive' } };
    const boundary = machineBoundary(found, [found, browsable, unreadable('cursor'), unreadable('devin'), unreadable('gemini'), unreadable('kiro')]);
    const screen = await mount(boundary.executor);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.notReadable')).toBeTruthy());
    // The readable Agent keeps its row; the unreadable ones are one line, never rows of a disabled switch.
    expect(screen.findByTestId('sources.machine.mac.source.claude-default')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.mac.source.cursor-default')).toBeFalsy();
    expect(screen.findByTestId('sources.machine.mac.source.antigravity-default')).toBeFalsy();
    expect(screen.getTextContent().split('usage.board.sources.notReadableAgents').length - 1).toBe(1);
    await screen.pressByTestIdAsync('sources.machine.mac.notReadable.toggle');
    expect(screen.findByTestId('sources.machine.mac.source.cursor-default')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.mac.source.kiro-default')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.mac.source.antigravity-default')).toBeTruthy();
  });

  it('says how many records of a folded Agent are not counted, folded, open and after reopening Sources', async () => {
    const waiting = 'usage.board.sources.recordsNotCounted';
    const unread = (localId: string, pendingCount: number): UsageSourceV1 => ({ ...found, sourceId: `${localId}-default`,
      agent: { pluginId: `happier.agent.${localId}`, localId }, consent: 'disabled', status: 'unsupported', pendingCount });
    const boundary = machineBoundary(found, [found, unread('cursor', 3), unread('devin', 4)]);
    const fold = 'sources.machine.mac.notReadable';
    const screen = await mount(boundary.executor);
    await vi.waitFor(() => expect(screen.findByTestId(fold)).toBeTruthy());
    expect(screen.getTextContent()).toContain(`${waiting} 7`);
    // Open, each folder says its own; the line doesn't say the sum a second time.
    await screen.pressByTestIdAsync(`${fold}.toggle`);
    expect(screen.getTextContent()).not.toContain(`${waiting} 7`);
    expect(screen.getTextContent()).toContain(`${waiting} 3`);
    expect(screen.getTextContent()).toContain(`${waiting} 4`);
    await screen.unmount();
    const reopened = await mount(boundary.executor);
    await vi.waitFor(() => expect(reopened.getTextContent()).toContain(`${waiting} 7`));
  });

  it('distinguishes unsupported accounting without a root from a folder the Machine could not find', async () => {
    const unsupported = (localId: string): UsageSourceV1 => ({
      ...found, sourceId: `${localId}-default`, agent: { pluginId: `happier.agent.${localId}`, localId },
      root: { kind: 'default', path: null }, status: 'unsupported', coverage: 'unsupported',
    });
    const missing: UsageSourceV1 = {
      ...found, sourceId: 'pi-missing', root: { kind: 'default', path: null },
      status: 'unavailable', coverage: 'unsupported', errorCode: 'source_unavailable',
      agent: { pluginId: 'happier.agent.pi', localId: 'pi' },
    };
    const boundary = machineBoundary(found, [found, unsupported('gemini'), unsupported('antigravity'), missing]);
    const screen = await mount(boundary.executor);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.missing')).toBeTruthy());
    expect(screen.findByTestId('sources.machine.mac.notReadable')).toBeTruthy();

    await screen.pressByTestIdAsync('sources.machine.mac.notReadable.toggle');
    for (const agent of ['gemini', 'antigravity']) {
      const row = `sources.machine.mac.source.${agent}-default`;
      expect(screen.findByTestId(row)).toBeTruthy();
      expect(screen.findByTestId(`${row}.counted`)?.props.disabled).toBe(true);
    }
    await screen.pressByTestIdAsync('sources.machine.mac.missing.toggle');
    expect(screen.findByTestId('sources.machine.mac.missing.pi-missing.folder')).toBeTruthy();
    expect(screen.findByTestId('sources.machine.mac.missing.gemini-default')).toBeFalsy();
    expect(screen.findByTestId('sources.machine.mac.missing.antigravity-default')).toBeFalsy();
  });

  it('groups Agents whose folder was not found into one quiet line with a folder choice on demand', async () => {
    const missing = (localId: string): UsageSourceV1 => ({ ...found, sourceId: `${localId}-default`, agent: { pluginId: `happier.agent.${localId}`, localId },
      root: { kind: 'default', path: null }, status: 'unavailable', coverage: 'unsupported', errorCode: 'source_unavailable' });
    const boundary = machineBoundary(found, [found, missing('kimi'), missing('qwen'), { ...missing('qwen'), sourceId: 'qwen-work' }]);
    const screen = await mount(boundary.executor);
    await vi.waitFor(() => expect(screen.findByTestId('sources.machine.mac.missing')).toBeTruthy());
    expect(screen.findByTestId('sources.machine.mac.source.kimi-default')).toBeFalsy();
    expect(screen.findAllByTestId('sources.machine.mac.missing.kimi-default')).toHaveLength(0);
    await screen.pressByTestIdAsync('sources.machine.mac.missing.toggle');
    expect(screen.findByTestId('sources.machine.mac.missing.kimi-default.folder')).toBeTruthy();
    prompt.mockResolvedValueOnce('/Users/ada/.kimi');
    await screen.pressByTestIdAsync('sources.machine.mac.missing.kimi-default.folder');
    expect(boundary.calls).toContain('usage.sources.root.set');
  });
});
