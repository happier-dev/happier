import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';

function ApprovalCommandPublication() {
  const commands = useCurrentUiContextComposedCommands();
  const enrichment = React.useMemo(() => ({ commands }), [commands]);
  usePublishCurrentUiContext(enrichment);
  return null;
}
function ApprovalCommandPage({ children }: React.PropsWithChildren) {
  return <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
    <ApprovalCommandPublication />{children}
  </CurrentUiContextCommandsProvider>;
}

// The desktop shell is a platform boundary: it decides whether this client can open SSH itself.
const host = vi.hoisted(() => ({ desktop: false }));
vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/platform/desktopHost')>()),
  isDesktopHost: () => host.desktop,
}));

// Navigation is the app shell's boundary: the banner's way out is observed as the route it opens.
const routerPush = vi.hoisted(() => vi.fn());
installApprovalCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPush } }).module;
  },
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Install configurable platform boundaries before these modules capture them.
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
await import('./MachineAddForm');
beforeEach(async () => {
  await harness.reset();
  host.desktop = false;
  routerPush.mockClear();
});
afterEach(async () => {
  const { discardMachineAdd } = await import('./useMachineAddFlow');
  await act(async () => discardMachineAdd());
  vi.restoreAllMocks();
  standardCleanup();
});

const PANE = 'form.pane';
const byId = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) =>
  screen.tree.findAll((node) => node.props.testID === id);

async function renderSsh() {
  const serverId = await harness.addHome({
    name: 'Build',
    serverUrl: 'https://ssh-pane.example',
    serverIdentityId: 'srv_ssh_pane',
    accountId: 'owner',
  });
  const { MachineAddForm } = await import('./MachineAddForm');
  const screen = await renderScreen(
    <MachineAddForm
      layout="panel"
      initialPath="ssh"
      testID="form"
      onClose={() => {}}
      onStartSession={() => {}}
    />,
  );
  await waitForHomeGovernance(() =>
    expect(
      byId(screen, `${PANE}.ssh-sshHostInput`).length +
        byId(screen, `${PANE}.facts`).length,
    ).toBeGreaterThan(0),
  );
  return { screen, serverId };
}

async function typeHost(name: string) {
  const { updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
  await act(async () =>
    updateMachineAddFlowDraft((draft) => ({
      ...draft,
      sshDraft: { ...draft.sshDraft, host: name, username: 'deploy' },
    })),
  );
  await flushHookEffects({ cycles: 5 });
}

it('opens and starts the connected computer on the Add draft Home with the same Machine ID on both Homes', async () => {
  const { MachineAddForm } = await import('./MachineAddForm');
  const { ThisComputerAgentsPane } = await import('@/components/machines/agents/ThisComputerAgentsPane');
  const { updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
  const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
  const { publishLocalDaemonStatus } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
  const { machineCollectionHref } = await import('@/components/settings/machines/collection/machineCollectionModel');
  const runtime = await import('@/components/systemTasks/systemTasksRuntime');
  const manual = createManualSystemTaskRunner('tauri');
  vi.spyOn(runtime, 'getSystemTasksRunner').mockReturnValue(manual.runner);
  host.desktop = true;
  const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://connected-a.example', accountId: 'owner' });
  const homeB = await harness.addHome({ name: 'Home B', serverUrl: 'https://connected-b.example', accountId: 'owner', active: false });
  const machineId = 'shared-machine-id';
  for (const [serverId, host] of [[homeA, 'Active studio'], [homeB, 'Addressed studio']] as const) {
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createMachineFixture({ id: machineId, metadata: createMachineMetadataFixture({ host }) }),
    ]);
  }
  publishLocalDaemonStatus(manual.runner, { serviceInstalled: true, daemonRunning: true, needsAuth: false, machineId });
  updateMachineAddFlowDraft(draft => ({ ...draft, serverId: homeB, path: 'thisComputer' }));
  const onStartSession = vi.fn();
  const screen = await renderScreen(<MachineAddForm layout="panel" testID="form" onClose={() => {}} onStartSession={onStartSession} />);
  try {
    expect(getActiveServerId()).toBe(homeA);
    expect(screen.findByTestId(`${PANE}.connected`)).not.toBeNull();
    expect.soft(screen.findByType(ThisComputerAgentsPane).props.machineName).toBe('Addressed studio');
    await screen.pressByTestIdAsync(`${PANE}.connected.openMachine`);
    expect.soft(routerPush).toHaveBeenCalledWith(machineCollectionHref({ machineId, serverId: homeB }));
    await screen.pressByTestIdAsync(`${PANE}.connected.startSession`);
    expect.soft(onStartSession).toHaveBeenCalledWith({ machineId, serverId: homeB });
    expect(getActiveServerId()).toBe(homeA);
  } finally {
    await screen.unmount();
  }
});

it.each(['failed', 'unresolved', 'offline'] as const)('presents the first inventory read on This computer (%s)', async (firstRead) => {
  const { MachineAddForm } = await import('./MachineAddForm');
  const { updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
  const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
  const { publishLocalDaemonStatus } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
  const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities');
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const transport = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
  const runtime = await import('@/components/systemTasks/systemTasksRuntime');
  const manual = createManualSystemTaskRunner('tauri');
  vi.spyOn(runtime, 'getSystemTasksRunner').mockReturnValue(manual.runner);
  host.desktop = true;
  const serverId = await harness.addHome({ name: 'Studio', serverUrl: 'https://connected-inventory.invalid', accountId: 'owner' });
  const machineId = 'studio-' + firstRead;
  const online = firstRead !== 'offline';
  const machine = createHydratedPlainMachineFixture({
    id: machineId, accountId: 'owner', machine: { active: online, activeAt: online ? Date.now() : 0 },
  });
  await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
  const projection = PluginProjectionV2Schema.parse({
    v: 2, generation: 1, installedPackagesById: {}, actionsById: {}, familiesById: {}, resourcesById: {},
    settingsById: {}, diagnostics: [],
    agentsById: { codex: { id: 'codex', title: 'Codex', capabilities: {
      surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
    } } },
  });
  const missing = MachineAgentInventoryItemSchema.parse({
    agentId: 'codex', title: 'Codex', installed: false, version: null, latestVersion: null,
    update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
    platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
  });
  let recovered = false;
  const checkAt = Date.now();
  // Only the daemon replies are supplied. The form opens the pane and the inventory owner reads them.
  const rpc = vi.spyOn(transport, 'machineRpcWithServerScope').mockImplementation(async ({ method }) => {
    if (method.includes('contributionRegistryProjection.describe')) return { protocolVersion: 1, projection };
    if (method === 'capabilities.detect') {
      if (!recovered && firstRead === 'failed') throw new Error('test daemon did not answer');
      return { protocolVersion: 1, results: recovered ? { 'cli.codex': { ok: true, checkedAt: checkAt, data: missing } } : {} };
    }
    return { jobs: [] };
  });
  publishLocalDaemonStatus(manual.runner, { serviceInstalled: true, daemonRunning: true, needsAuth: false, machineId });
  updateMachineAddFlowDraft(draft => ({ ...draft, serverId, path: 'thisComputer' }));
  const screen = await renderScreen(<MachineAddForm layout="panel" testID="form" onClose={() => {}} onStartSession={() => {}} />);
  const prefix = `${PANE}.connected`;
  const line = firstRead === 'offline' ? 'offline' : 'error';
  try {
    if (online) {
      await waitForHomeGovernance(() => expect(rpc.mock.calls.some(([request]) => request.method === 'capabilities.detect')).toBe(true));
      await flushHookEffects();
    }
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId(`${prefix}.loading`)).toBeNull();
      expect(screen.findByTestId(`${prefix}.empty`) ?? screen.findByTestId(`${prefix}.${line}`)).not.toBeNull();
    });
    expect.soft(screen.findByTestId(`${prefix}.empty`)).toBeNull();
    const status = screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === `${prefix}.${line}`);
    expect(status?.props.kind).toBe(firstRead === 'failed' ? 'error' : 'unavailable');
    expect(status?.props.action).toBeDefined();
    if (firstRead !== 'failed') return;

    recovered = true;
    await screen.pressByTestIdAsync(`${prefix}.error-action`);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${prefix}.empty`)).not.toBeNull());
    expect(screen.findByTestId(`${prefix}.error`)).toBeNull();
  } finally {
    await screen.unmount();
  }
});

describe('Over SSH', () => {
  it('frees a place through the Machine actions when the Home has none left for the new one', async () => {
    const { formatRemoteEnrollmentCommandFailure } = await import('@happier-dev/protocol/ssh/commandFailure');
    const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { alwaysOnAccountPlanFixture } = await import('@/dev/testkit/fixtures/alwaysOnAccountPlan');
    const { updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
    const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('limit-sheet');
    host.desktop = true;
    const { screen } = await renderSsh();
    const serverId = getActiveServerId();
    const plan = alwaysOnAccountPlanFixture('free');
    harness.answer(serverId, '/v1/account/plan?includeQuota=1', { body: { ...plan,
      limits: { ...plan.limits, registeredPersistentMachinesMax: 2 },
      quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [], live: { workflowRuns: 0, activeVoiceSessions: 0, connectedMachines: 2, concurrentAgents: 0, sandboxAvailableMillicredits: null } } } });
    const machine = (id: string, activeAt: number, accountId = 'owner', extra?: Parameters<typeof createMachineFixture>[0]) =>
      createMachineFixture({ id, activeAt, isShared: accountId !== 'owner', ...extra,
        access: { custodian: { accountId, displayName: accountId }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine('recent', 2_000), machine('old', 1_000),
      machine('replaced', 500, 'owner', { replacedByMachineId: 'recent' }), machine('theirs', 100, 'someone-else')]);
    const manual = createManualSystemTaskRunner();
    const taskId = await manual.runner.start({ protocolVersion: 1, kind: 'remote.ssh.bootstrapMachine.v1', params: {
      ssh: { target: 'box', auth: 'agent' }, relay: { relayUrl: 'https://ssh-pane.example', webappUrl: 'https://ssh-pane.example' },
      channel: 'stable', serviceMode: 'user', knownHostsMode: 'app' } });
    await act(async () => updateMachineAddFlowDraft((draft) => ({ ...draft, path: 'ssh',
      sshDraft: { ...draft.sshDraft, host: 'box', username: 'deploy' }, sshTask: { runner: manual.runner, taskId, starting: false, startError: null } })));
    await act(async () => manual.emitResult(taskId, { protocolVersion: 1, taskId, ok: false, error: { code: 'remote_command_failed',
      message: formatRemoteEnrollmentCommandFailure({ phase: 'auth.enroll-remote', exitStatus: 1, stdoutPresent: true, stderrPresent: false,
        elapsedBucket: 'under_10s', requestEventSeen: true, finalResultEventSeen: false, guestCliCode: 'registered_persistent_machines_limit',
        guestAuthCategory: 'http_error', guestHttpStatus: 403, controllerAbortCategory: 'none' }) } }));
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('planSurface.quotaLive.machines')));
    expect(screen.findByTestId(`${PANE}.failure.retry`)).not.toBeNull();
    await screen.pressByTestIdAsync(`${PANE}.failure.freePlace`);
    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    const shown = show.mock.calls.at(-1)![0];
    const Sheet = shown.component as React.ComponentType<Record<string, unknown>>;
    const setChrome = vi.fn();
    const sheet = await renderScreen(<Sheet {...shown.props} onClose={() => {}} setChrome={setChrome} />);
    // It names the limit and lists only the Machines that hold this Account's places, the longest unseen first.
    await waitForHomeGovernance(() => expect(setChrome).toHaveBeenLastCalledWith(expect.objectContaining({
      title: t('planLimit.machinesTitle'), subtitle: t('planLimit.machinesLead', { plan: t('planSurface.free'), limit: '2' }) })));
    const rows = [...new Set(sheet.tree.findAll((node) => String(node.props.testID ?? '').startsWith('machines-limit-sheet.machine:'))
      .map((node) => String(node.props.testID).split(':')[1]))];
    expect(rows).toEqual(['old', 'recent']);
    expect(sheet.findByTestId('machines-limit-sheet.replace:old')).not.toBeNull();
    // Remove is the existing Action, with its own confirmation.
    await harness.requireUiApproval(serverId, 'machines.remove');
    const confirmation = (await import('@/dev/testkit/harness/nativeConfirmation')).holdNativeConfirmation();
    await sheet.pressByTestIdAsync('machines-limit-sheet.remove:old');
    await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
    confirmation.settle(false);
    await sheet.unmount();
  });
  it('publishes the existing SSH approval opener only while the SSH pane shows it', async () => {
    host.desktop = true;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner', session: 'terminal-test' })).toString('base64url')}.test`;
    const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://ssh-approval.example',
      serverIdentityId: 'srv_ssh_approval', accountId: 'owner', credentials: { token } });
    const { storage } = await import('@/sync/domains/state/storage');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId);
    storage.setState({ profileScope: { serverId: scopeServerId, accountId: 'owner' }, settingsScope: { serverId: scopeServerId, accountId: 'owner' } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await harness.requireUiApproval(serverId, 'machines.add.ssh.start');
    const { MachineAddForm, MachineAddFormWithFlow } = await import('./MachineAddForm');
    const { t } = await import('@/text');
    const screen = await renderMountedCurrentUiContext(<ApprovalCommandPage><MachineAddForm layout="panel" initialPath="ssh"
      testID="form" onClose={() => {}} onStartSession={() => {}} /></ApprovalCommandPage>);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${PANE}.facts`)).not.toBeNull());
    await typeHost('build-box');
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${PANE}.start`)?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync(`${PANE}.start`);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${PANE}.approval`)).not.toBeNull());
    const executor = createDefaultActionExecutor();
    const readCommands = async () => {
      const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
      if (!read.ok) throw new Error('Expected SSH approval context');
      return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
    };
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('ssh-review');
    const inventory = await readCommands();
    expect(inventory.map(command => command.title)).toEqual([t('approvals.details')]);
    await act(async () => { expect(await executor.execute('ui.current_context.command.invoke',
      { commandId: inventory[0]!.id }, { surface: 'agent' })).toMatchObject({ ok: true }); });
    const [approval] = harness.artifacts(serverId).list();
    if (!approval) throw new Error('Expected the SSH start Ask');
    const reviews = () => show.mock.calls.filter(([config]) => config.chrome?.testID === 'approvals.in-place.modal');
    expect(reviews()[0]?.[0].props).toMatchObject({ artifactId: approval.id, serverId: scopeServerId });
    await act(async () => reviews()[0]?.[0].onRequestClose?.());
    await act(async () => screen.tree.findAllByType(AttentionBanner)
      .find(node => node.props.testID === `${PANE}.approval`)!.props.action.onPress());
    expect(reviews()).toHaveLength(2);
    expect(routerPush).not.toHaveBeenCalled();
    await act(async () => screen.findByType(MachineAddFormWithFlow).props.flow.choosePath('anotherComputer'));
    expect(screen.findByTestId(`${PANE}.approval`)).toBeNull();
    expect(await readCommands()).toEqual([]);
    expect(await executor.execute('ui.current_context.command.invoke', { commandId: inventory[0]!.id }, { surface: 'agent' }))
      .toMatchObject({ ok: false });
    await screen.unmount();
  });
  it.each(['thisComputer', 'ssh', 'anotherComputer'] as const)('names the Home payload refusal in Details for browser %s', async initialPath => {
    const serverId = await harness.addHome({ name: 'Source Home', serverUrl: 'https://source-home.example.test',
      serverIdentityId: 'srv_source_home', accountId: 'owner' });
    const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    await upsertServerProfile({ serverUrl: 'https://source-home.example.test', name: 'Source Home', source: 'stack-env' });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev' } } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    const { MachineAddForm } = await import('./MachineAddForm');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
      <MachineAddForm layout="panel" initialPath={initialPath} testID="form"
        onClose={() => {}} onStartSession={() => {}} />
    </InjectedAuthProvider>);
    if (initialPath === 'anotherComputer') {
      await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.terminal`).length).toBeGreaterThan(0));
      await act(async () => screen.pressByTestId(`${PANE}.terminal`));
    }
    await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.homeUnavailable`)[0]?.props.details).toEqual(['guest_payload_missing']));
    expect(byId(screen, `${PANE}.command`)).toHaveLength(0);
    await screen.unmount();
  });
  it.each(['thisComputer', 'ssh', 'anotherComputer'] as const)('says beside the %s command that it installs the version from this Home', async initialPath => {
    const serverId = await harness.addHome({ name: 'Source Home', serverUrl: 'https://source-home.example.test',
      serverIdentityId: 'srv_source_home', accountId: 'owner' });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev',
      payloads: [{ target: { os: 'darwin', arch: 'arm64' }, sha256: '4b'.repeat(32), url: '/v1/runtime/guest-cli/payloads/darwin/arm64' }] } } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    const { MachineAddForm } = await import('./MachineAddForm');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
      <MachineAddForm layout="panel" initialPath={initialPath} testID="form"
        onClose={() => {}} onStartSession={() => {}} />
    </InjectedAuthProvider>);
    if (initialPath === 'anotherComputer') {
      await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.terminal`).length).toBeGreaterThan(0));
      await act(async () => screen.pressByTestId(`${PANE}.terminal`));
    }
    if (initialPath === 'ssh') await typeHost('build-box');
    await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.command`).length).toBeGreaterThan(0));
    await screen.pressByTestIdAsync(`${PANE}.command.os:macos`);
    expect(byId(screen, `${PANE}.commandInstallsFromHome`).length).toBeGreaterThan(0);
    await screen.pressByTestIdAsync(`${PANE}.command.os:linux`);
    expect(byId(screen, `${PANE}.commandInstallsFromHome`)).toHaveLength(0);
    await screen.unmount();
  });
  it.each(['anotherComputer', 'ssh'] as const)('explains a controller-only Home before offering the %s journey', async initialPath => {
    const serverId = await harness.addHome({ name: 'Local Home', serverUrl: 'http://happier-agent-qa-unified-work-dev.localhost:3009',
      serverIdentityId: 'srv_local_home', accountId: 'owner' });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse({ capabilities: {
      serverIdentity: { serverIdentityId: 'srv_local_home' },
      guestCli: { source: 'public-release', line: '0.3', channel: 'stable' },
    } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    const { MachineAddForm } = await import('./MachineAddForm');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
      <MachineAddForm layout="panel" initialPath={initialPath} testID="form"
        onClose={() => {}} onStartSession={() => {}} />
    </InjectedAuthProvider>);
    const { t } = await import('@/text');
    await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.homeUnavailable`)[0]?.props.details)
      .toEqual(['home_not_guest_reachable']));
    expect(byId(screen, `${PANE}.homeUnavailable`)[0]?.props.title).toBe(t('homeGovernance.reach.noAddress'));
    expect(byId(screen, `${PANE}.command`)).toHaveLength(0);
    expect(byId(screen, `${PANE}.start`)).toHaveLength(0);
    expect(byId(screen, `${PANE}.pairing-steps`)).toHaveLength(0);
    await screen.unmount();
  });
  it.each(['anotherComputer', 'ssh'] as const)('explains the missing remote archive route in the %s journey', async initialPath => {
    const serverUrl = 'http://source-home.localhost:3039';
    const serverIdentityId = 'srv_source_home';
    const serverId = await harness.addHome({ name: 'Source Home', serverUrl, serverIdentityId, accountId: 'owner' });
    const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
    await adoptHomeProfile({ source: 'manual', descriptor: { v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl: serverUrl,
      revision: 1, endpoints: [{ kind: 'https', url: serverUrl }, { kind: 'iroh', endpointId: 'a'.repeat(64) }] } });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse({ capabilities: { guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev',
      payloads: [{ target: { os: 'linux', arch: 'x64' }, sha256: '4b'.repeat(32), url: '/v1/runtime/guest-cli/payloads/linux/x64' }] } } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    const { MachineAddForm } = await import('./MachineAddForm');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
      <MachineAddForm layout="panel" initialPath={initialPath} testID="form" onClose={() => {}} onStartSession={() => {}} />
    </InjectedAuthProvider>);
    if (initialPath === 'anotherComputer') {
      await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.terminal`).length).toBeGreaterThan(0));
      expect(byId(screen, `${PANE}.pairing-steps`).length).toBeGreaterThan(0);
      await act(async () => screen.pressByTestId(`${PANE}.terminal`));
    }
    const { t } = await import('@/text');
    await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.homeUnavailable`)[0]?.props.title)
      .toBe(t('addFlows.homeNeedsHttpsTitle')));
    const banner = byId(screen, `${PANE}.homeUnavailable`)[0]!.props;
    expect(banner.details).toEqual(['guest_payload_missing']);
    expect(byId(screen, `${PANE}.command`)).toHaveLength(0);
    // The notice leads to its remedy: the Home's address, and (over SSH) pairing as Another machine.
    await act(async () => banner.action.onPress());
    // The adopted descriptor keys this Home by its identity: the reach page opens for that Home.
    expect(routerPush).toHaveBeenCalledWith(`/settings/home/${serverIdentityId}/reach`);
    if (initialPath === 'ssh') {
      await act(async () => banner.secondaryAction.onPress());
      await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.pairing-steps`).length).toBeGreaterThan(0));
    } else expect(banner.secondaryAction ?? null).toBeNull();
    await screen.unmount();
  });
  it('in the app, connects and installs directly, names where it connects from and what runs on the server, and keeps the command as a fallback', async () => {
    host.desktop = true;
    const { screen, serverId } = await renderSsh();
    // The client runs SSH itself: the direct path leads, the command is not on screen yet.
    expect(byId(screen, `${PANE}.start`).length).toBeGreaterThan(0);
    expect(byId(screen, `${PANE}.command`)).toHaveLength(0);
    // An empty address says why Connect and install can't run.
    expect(byId(screen, `${PANE}.startReason`).length).toBeGreaterThan(0);
    expect(byId(screen, `${PANE}.facts.connectFrom`).length).toBeGreaterThan(0);
    expect(byId(screen, `${PANE}.facts.runsAs`).length).toBeGreaterThan(0);
    expect(byId(screen, `${PANE}.facts.separateUsers`).length).toBeGreaterThan(
      0,
    );
    await typeHost('build-box');
    expect(byId(screen, `${PANE}.startReason`)).toHaveLength(0);
    const { readMachineAddFlowDraft } = await import('./machineAddFlowStore');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const scope = { serverId, accountId: 'owner' };
    await act(async () => publishMachineInventoryForTest(scope, []));
    expect(readMachineAddFlowDraft().startedAtMs).toBeNull();
    // Run it yourself reveals the command and begins watching this Home.
    await act(async () => screen.pressByTestId(`${PANE}.runYourself`));
    await flushHookEffects({ cycles: 5 });
    expect(byId(screen, `${PANE}.command`).length).toBeGreaterThan(0);
    expect(byId(screen, `${PANE}.start`).length).toBeGreaterThan(0);
    await act(async () => publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'manual-ssh', activeAt: Date.now() })]));
    const { MachineAddFormWithFlow } = await import('./MachineAddForm');
    expect(screen.findByType(MachineAddFormWithFlow).props.flow.arrived?.machineId).toBe('manual-ssh');
    await screen.unmount();
  });

  it('in a browser, the command is the path: no Connect from and no direct connect', async () => {
    const { screen } = await renderSsh();
    expect(byId(screen, `${PANE}.start`)).toHaveLength(0);
    expect(byId(screen, `${PANE}.runYourself`)).toHaveLength(0);
    expect(byId(screen, `${PANE}.facts.connectFrom`)).toHaveLength(0);
    expect(byId(screen, `${PANE}.facts.runsAs`).length).toBeGreaterThan(0);
    await typeHost('build-box');
    expect(byId(screen, `${PANE}.command`).length).toBeGreaterThan(0);
    expect(byId(screen, `${PANE}.certificateFiles`)).toHaveLength(0);
    await screen.unmount();
  });

  it('in a browser, says the new computer needs certificate files when the Home offers certificate sign-in', async () => {
    const serverId = await harness.addHome({ name: 'Gateway', serverUrl: 'https://gateway-ssh.example',
      serverIdentityId: 'srv_gateway_ssh', accountId: 'owner' });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const base = createRootLayoutFeaturesResponse({ capabilities: {
      serverIdentity: { serverIdentityId: 'srv_gateway_ssh' },
      guestCli: { source: 'public-release', line: '0.3', channel: 'stable' },
    } });
    const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
    const features = FeaturesResponseSchema.parse({ ...base, capabilities: { ...base.capabilities, auth: { ...base.capabilities.auth,
      methods: [{ id: 'mtls', actions: [{ id: 'login', enabled: true, mode: 'keyless' }] }] } } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    const { MachineAddForm } = await import('./MachineAddForm');
    const { t } = await import('@/text');
    const screen = await renderScreen(<MachineAddForm layout="panel" initialPath="ssh" testID="form"
      onClose={() => {}} onStartSession={() => {}} />);
    await waitForHomeGovernance(() => expect(byId(screen, `${PANE}.certificateFiles`).length).toBeGreaterThan(0));
    expect(screen.getTextContent()).toContain(t('addFlows.certificateFilesNeeded'));
    expect(screen.getTextContent()).toContain('--client-key');
    await screen.unmount();
  });
});

describe('Add a machine on a phone', () => {
  it('lists the ways in and pushes the chosen one; the pushed page shows only that way', async () => {
    vi.spyOn((await import('react-native')).Dimensions, 'get').mockReturnValue({
      width: 390,
      height: 844,
      scale: 1,
      fontScale: 1,
    });
    await harness.addHome({
      name: 'Build',
      serverUrl: 'https://build-phone.example',
      serverIdentityId: 'srv_build_phone',
      accountId: 'owner',
    });
    const { MachineAddForm } = await import('./MachineAddForm');
    const { readMachineAddFlowDraft } = await import('./machineAddFlowStore');
    const opened: string[] = [];
    const list = await renderScreen(
      <MachineAddForm
        layout="page"
        canCreate
        testID="form"
        onOpenWay={(way) => opened.push(way)}
        onClose={() => {}}
        onStartSession={() => {}}
      />,
    );
    await waitForHomeGovernance(() =>
      expect(byId(list, 'form.way.create').length).toBeGreaterThan(0),
    );
    // Lab and spec order: the connection ways first, Create one last.
    const wayIds = list.tree.findAll((node) => typeof node.props.testID === 'string' && /^form\.way\.[A-Za-z]+$/.test(node.props.testID))
      .map((node) => node.props.testID as string).filter((id, index, all) => all.indexOf(id) === index);
    expect(wayIds.at(-1)).toBe('form.way.create');
    // The list carries no pane under it: nothing is stacked.
    expect(byId(list, 'managed-picker')).toHaveLength(0);
    expect(byId(list, `${PANE}.ssh-sshHostInput`)).toHaveLength(0);
    await act(async () => list.pressByTestId('form.way.create'));
    expect(opened).toEqual(['create']);
    expect(readMachineAddFlowDraft().creating).toBe(true);
    await act(async () => list.pressByTestId('form.way.ssh'));
    expect(opened).toEqual(['create', 'ssh']);
    expect(readMachineAddFlowDraft().path).toBe('ssh');
    expect(readMachineAddFlowDraft().creating).toBe(false);
    await list.unmount();

    // The page header names the pushed way and shows the lead its pane decides (p5-pair: title, then lead).
    const published: Array<string | null> = [];
    const pageLead = { publish: (lead: string | null) => { published.push(lead); } };
    const pushed = await renderScreen(
      <MachineAddForm
        layout="page"
        canCreate
        openedWay="ssh"
        pageLead={pageLead}
        testID="form"
        onOpenWay={() => {}}
        onClose={() => {}}
        onStartSession={() => {}}
      />,
    );
    await waitForHomeGovernance(() =>
      expect(byId(pushed, `${PANE}.facts`).length).toBeGreaterThan(0),
    );
    const { t } = await import('@/text');
    expect(pushed.tree.findAll((node) => node.props.accessibilityRole === 'header' && node.props.children === t('addFlows.pathSshTitle'))).toHaveLength(0);
    const lead = published.at(-1);
    expect([t('addFlows.sshLeadCommand', { home: 'Build' }), t('addFlows.sshLeadTask', { home: 'Build' })]).toContain(lead);
    expect(pushed.tree.findAll((node) => node.props.children === lead)).toHaveLength(0);
    expect(byId(pushed, 'form.way.create')).toHaveLength(0);
    expect(byId(pushed, 'managed-picker')).toHaveLength(0);
    await pushed.unmount();
    // Leaving the way clears the header's description.
    expect(published.at(-1)).toBeNull();
  });
});
