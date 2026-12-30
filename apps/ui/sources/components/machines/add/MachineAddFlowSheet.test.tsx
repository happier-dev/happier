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
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import type { CustomModalChromeConfig } from '@/modal/types';
import type { GuestCliIdentityV1 } from '@happier-dev/protocol/features';

const host = vi.hoisted(() => ({ desktop: false }));
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
  isDesktopHost: () => host.desktop,
}));

// Navigation is the app shell's boundary.
const routerPush = vi.hoisted(() => vi.fn());
installApprovalCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  router: async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module,
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('./MachineAddFlowSheet');
const { t } = await import('@/text');

beforeEach(async () => {
  await harness.reset();
  routerPush.mockClear();
});
afterEach(async () => {
  const { discardMachineAdd } = await import('./useMachineAddFlow');
  await act(async () => discardMachineAdd());
  vi.restoreAllMocks();
  standardCleanup();
});

type Card = Extract<CustomModalChromeConfig, { kind: 'card' }>;
type Arrived = NonNullable<
  ReturnType<typeof import('./useMachineAddFlow').useMachineAddFlow>['arrived']
>;

async function renderSheet(
  options: Readonly<{
    /** The Home's guest CLI declaration (its `/v1/features` capability). */
    guestCli?: GuestCliIdentityV1;
    arrived?: Arrived;
    onUseMachine?: (
      machine: Readonly<{ machineId: string; serverId: string }>,
    ) => void;
    create?: boolean;
    runner?: import('@/components/systemTasks/types').SystemTaskRunner;
    wide?: boolean;
    narrowSsh?: boolean;
    existingServerId?: string;
    requestedHome?: string;
  }> = {},
) {
  const credentials = options.runner ? { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner', session: 'terminal-test' })).toString('base64url')}.test` } : undefined;
  const serverId = options.existingServerId ?? await harness.addHome({
    name: options.requestedHome ?? 'fathom',
    serverUrl: `https://${options.requestedHome ?? 'fathom'}.example`,
    serverIdentityId: `srv_${options.requestedHome ?? 'fathom'}`,
    accountId: 'owner',
    credentials,
  });
  if (options.guestCli) {
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = createRootLayoutFeaturesResponse({ capabilities: { guestCli: options.guestCli } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
  }
  const { MachineAddFlowSheet } = await import('./MachineAddFlowSheet');
  const { MachineAddFlowPage } = await import('./MachineAddFlowPage');
  const { MachineAddFormWithFlow } = await import('./MachineAddForm');
  const { useMachineAddFlow } = await import('./useMachineAddFlow');
  const { MachineAddSheetContent } = await import('./MachineAddSheetContent');
  const chromes: Card[] = [];
  function Sheet(
    props: Readonly<{
      setChrome: (chrome: CustomModalChromeConfig | null) => void;
    }>,
  ) {
    return options.create || options.requestedHome ? (
      <MachineAddSheetContent purpose="session" serverId={serverId}
        setChrome={props.setChrome} onClose={vi.fn()} onUseMachine={options.onUseMachine ?? vi.fn()}
        createConfiguration={options.create ? { serverId, preset: null, accountId: 'owner', onUse: vi.fn(), startsSession: false } : undefined} />
    ) : <ConnectionSheet setChrome={props.setChrome} />;
  }
  function ConnectionSheet({ setChrome }: React.ComponentProps<typeof Sheet>) {
    const flow = useMachineAddFlow({
      startedFrom: options.wide || options.narrowSsh ? 'machines' : 'picker',
      initialPath: options.narrowSsh ? 'ssh' : undefined,
      runner: options.runner,
    });
    if (options.narrowSsh) return <MachineAddFormWithFlow flow={flow} layout="page" testID="machine-add-form"
      openedWay="ssh" onClose={vi.fn()} onStartSession={vi.fn()} />;
    if (options.wide) return <MachineAddFlowPage testID="machine-add-sheet" purpose="machine"
      canCreate={false} flow={flow} onUseMachine={options.onUseMachine ?? vi.fn()} />;
    return (
      <MachineAddFlowSheet
        testID="machine-add-sheet"
        purpose="session"
        canCreate={false}
        flow={options.arrived ? { ...flow, arrived: options.arrived } : flow}
        setChrome={setChrome}
        onClose={vi.fn()}
        onUseMachine={options.onUseMachine ?? vi.fn()}
      />
    );
  }
  if (options.runner) {
    const { storage } = await import('@/sync/domains/state/storage');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
    storage.setState({ profileScope: scope, settingsScope: scope });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  }
  // The Home link's pairing panel reads the signed-in person.
  const { AuthProvider } = await import('@/auth/context/AuthContext');
  const screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <ModalChromeHost
        onChrome={(chrome) => {
          if (chrome?.kind === 'card') chromes.push(chrome);
        }}
      >
        {(setChrome) => <Sheet setChrome={setChrome} />}
      </ModalChromeHost>
    </AuthProvider>,
  );
  await flushHookEffects({ cycles: 5 });
  return { screen, serverId, chrome: () => chromes.at(-1)! };
}

const primaryTitle = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen
    .findAllByTestId('machine-add-sheet.primary')
    .find((node) => typeof node.props.title === 'string')?.props.title;

describe('Connect a machine, as a flow sheet', () => {
  it.each(['approve', 'reject'] as const)('reviews the Connect Ask in place and handles %s', async decision => {
    const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
    const { updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
    const { decideApprovalAsInbox } = await import('@/dev/testkit/harness/approvalInbox');
    const { Modal } = await import('@/modal');
    const manual = createManualSystemTaskRunner('native');
    // Both the invoking sheet and the Inbox use the app's runner over the same OS boundary.
    const runtime = await import('@/components/systemTasks/systemTasksRuntime');
    vi.spyOn(runtime, 'getSystemTasksRunner').mockReturnValue(manual.runner);
    const show = vi.spyOn(Modal, 'show').mockReturnValue('ssh-review');
    host.desktop = true;
    try {
      const { screen, serverId } = await renderSheet({ runner: manual.runner });
      await harness.requireUiApproval(serverId, 'machines.add.ssh.start');
      await screen.pressByTestIdAsync('machine-add-sheet.choice:ssh');
      await act(async () => updateMachineAddFlowDraft(draft => ({
        ...draft, sshDraft: { ...draft.sshDraft, host: 'reviewed-box', password: 'fixture-password' },
      })));
      await screen.pressByTestIdAsync('machine-add-sheet.primary');
      await waitForHomeGovernance(() => expect(harness.artifacts(serverId).list()).toHaveLength(1));
      const approvalId = harness.artifacts(serverId).list()[0]!.id;
      await waitForHomeGovernance(() => expect(screen.findByTestId('machine-add-sheet.approval')).not.toBeNull());
      expect(screen.findByTestId('machine-add-sheet.command')).toBeNull();
      const starts = () => manual.bridge.start.mock.calls.filter(([spec]) => spec.kind === 'remote.ssh.bootstrapMachine.v1');
      expect(starts()).toHaveLength(0);
      const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
      await act(async () => screen.tree.findAllByType(AttentionBanner)
        .find(node => node.props.testID === 'machine-add-sheet.approval')!.props.action.onPress());
      expect(show.mock.calls.some(([config]) => config.chrome?.testID === 'approvals.in-place.modal')).toBe(true);
      const decided = await decideApprovalAsInbox(serverId, approvalId, decision);
      expect(decided).toMatchObject({ ok: true });
      await waitForHomeGovernance(() => expect(screen.findByTestId('machine-add-sheet.approval')).toBeNull());
      if (decision === 'approve') {
        await waitForHomeGovernance(() => expect(starts()[0]?.[0].params, JSON.stringify(decided))
          .toMatchObject({ ssh: { target: 'reviewed-box' } }));
        expect(starts()).toHaveLength(1);
      } else {
        expect(starts()).toHaveLength(0);
      }
      await screen.unmount();
    } finally { host.desktop = false; }
  });

  it('joins and selects a machine on the requested Home after leaving a draft on another Home', async () => {
    const first = await renderSheet({ requestedHome: 'first-home' });
    await first.screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await first.screen.unmount();

    const onUseMachine = vi.fn();
    const { screen, serverId } = await renderSheet({ requestedHome: 'second-home', onUseMachine });
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const scope = { serverId, accountId: 'owner' };
    await act(async () => publishMachineInventoryForTest(scope, []));
    await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('https://second-home.example'));
    await act(async () => publishMachineInventoryForTest(scope, [
      createAnsweredMachineFixture({ id: 'joined', active: true, activeAt: Date.now() }),
    ]));
    await waitForHomeGovernance(() =>
      expect(screen.findAllByTestId('machine-add-sheet.addAnother').length).toBeGreaterThan(0),
    );
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    expect(onUseMachine).toHaveBeenCalledWith({ machineId: 'joined', serverId });
    await screen.unmount();
  });

  it('returns from Create one to the ways even while an earlier join is being watched', async () => {
    const { screen, chrome } = await renderSheet({ create: true });
    await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() => {
      expect(screen.findAllByTestId('machine-add-sheet.watch').length).toBeGreaterThan(0);
    });
    await act(async () => chrome().back?.onPress());
    await waitForHomeGovernance(() => expect(chrome()).toMatchObject({ screenKey: 'which' }));

    await screen.pressByTestIdAsync('machine-add-sheet.choice:create');
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() => expect(chrome()).toMatchObject({
      screenKey: 'where', title: t('managedOneOff.whereTitle'),
    }));
    expect(chrome().back).toBeDefined();
    await act(async () => chrome().back?.onPress());
    await waitForHomeGovernance(() => expect(chrome()).toMatchObject({ screenKey: 'which' }));
    expect(screen.findAllByTestId('machine-add-sheet.choice:create').length).toBeGreaterThan(0);
    await screen.unmount();
  });
  it('counts Create one as one three-step flow: the ways, then where it runs, then starting it (REREVIEW-E-1208 #7)', async () => {
    const { screen, chrome } = await renderSheet({ create: true });
    await screen.pressByTestIdAsync('machine-add-sheet.choice:create');
    await waitForHomeGovernance(() => expect(chrome().headerTop).toMatchObject({ props: { currentStepIndex: 0, stepCount: 3 } }));
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() => expect(chrome()).toMatchObject({ screenKey: 'where' }));
    expect(chrome().headerTop).toMatchObject({ props: { currentStepIndex: 1, stepCount: 3 } });
    await screen.unmount();
  });
  it('asks where the new machine runs, not a Session, when Settings opens the flow (REREVIEW-E-1208 #5)', async () => {
    const serverId = await harness.addHome({ name: 'fathom', serverUrl: 'https://fathom-settings.example',
      serverIdentityId: 'srv_fathom_settings', accountId: 'owner' });
    const { ManagedOneOffMachineFlow } = await import('@/components/settings/machines/managed/ManagedOneOffMachineFlow');
    const chromes: Card[] = [];
    const screen = await renderScreen(
      <ModalChromeHost onChrome={(chrome) => { if (chrome?.kind === 'card') chromes.push(chrome); }}>
        {(setChrome) => <ManagedOneOffMachineFlow serverId={serverId} preset={null} accountId="owner" startsSession={false}
          setChrome={setChrome} onClose={vi.fn()} />}
      </ModalChromeHost>,
    );
    await waitForHomeGovernance(() => expect(chromes.at(-1)).toMatchObject({ screenKey: 'where' }));
    expect(chromes.at(-1)).toMatchObject({
      title: t('managedOneOff.whereTitleMachine'), subtitle: t('managedOneOff.whereSubtitleMachine'),
    });
    await screen.unmount();
  });
  it('lets a person correct an invalid SSH port before starting setup', async () => {
    const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
    const manual = createManualSystemTaskRunner('native');
    host.desktop = true;
    const runner = manual.runner;
    const portInput = 'machine-add-form.pane.ssh-sshPortInput';
    const starts = () => manual.bridge.start.mock.calls.filter(([spec]) => spec.kind === 'remote.ssh.bootstrapMachine.v1');
    const first = await renderSheet({ runner, narrowSsh: true });
    const { serverId } = first;
    let screen = first.screen;
    try {
      await harness.setActionPolicy(serverId, 'machines.add.ssh.start', 'ui', 'allowed');
      await act(async () => screen.changeTextByTestId('machine-add-form.pane.ssh-sshHostInput', 'build-box'));
      await act(async () => screen.changeTextByTestId(portInput, '0'));
      await screen.unmount();
      // The wide view resumes the same draft, including the port edited on the narrow page.
      ({ screen } = await renderSheet({ runner, wide: true, existingServerId: serverId }));
      await screen.pressByTestIdAsync('machine-add-sheet.primary');
      expect(screen.findByTestId('machine-add-sheet.ssh-sshHostInput')).not.toBeNull();
      expect(screen.findByTestId('machine-add-sheet.connect')).toBeNull();
      expect(starts()).toHaveLength(0);

      await screen.unmount();
      ({ screen } = await renderSheet({ runner, narrowSsh: true, existingServerId: serverId }));
      await act(async () => screen.changeTextByTestId(portInput, '2222'));
      await screen.unmount();
      ({ screen } = await renderSheet({ runner, wide: true, existingServerId: serverId }));
      await screen.pressByTestIdAsync('machine-add-sheet.primary');
      await waitForHomeGovernance(() => expect(starts()).toHaveLength(1));
      expect(starts()[0]?.[0].params).toMatchObject({ ssh: { port: 2222 } });
    } finally {
      host.desktop = false;
      await screen.unmount();
    }
  });

  it('shows a reusable host save failure once beside a successful SSH arrival', async () => {
    const { REMOTE_HOST_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/remoteHosts/remoteHostRecordV1');
    const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
    const { readMachineAddFlowDraft } = await import('./machineAddFlowStore');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const manual = createManualSystemTaskRunner('native');
    host.desktop = true;
    const { screen, serverId } = await renderSheet({ runner: manual.runner });
    try {
      await harness.setActionPolicy(serverId, 'machines.add.ssh.start', 'ui', 'allowed');
      harness.answer(serverId, REMOTE_HOST_ROWS_ROUTE_V1, { status: 503, body: {} });
      const scope = { serverId, accountId: 'owner' };
      await act(async () => publishMachineInventoryForTest(scope, []));
      await screen.pressByTestIdAsync('machine-add-sheet.choice:ssh');
      await act(async () => screen.changeTextByTestId('machine-add-sheet.ssh-sshHostInput', 'build-box'));
      await screen.pressByTestIdAsync('machine-add-sheet.primary');
      await waitForHomeGovernance(() => expect(readMachineAddFlowDraft().sshTask?.taskId).toBeTruthy());
      const taskId = readMachineAddFlowDraft().sshTask!.taskId!;
      expect(harness.requestsFor(REMOTE_HOST_ROWS_ROUTE_V1).length).toBeGreaterThan(0);
      await act(async () => manual.emitResult(taskId, { protocolVersion: 1, taskId, ok: true, data: { machineId: 'ssh-joined' } }));
      await act(async () => publishMachineInventoryForTest(scope, [
        createAnsweredMachineFixture({ id: 'ssh-joined', active: true, activeAt: Date.now() }),
      ]));
      await waitForHomeGovernance(() => expect(screen.findByTestId('machine-add-sheet.arrived')).not.toBeNull());
      const arrived = screen.findByTestId('machine-add-sheet.arrived')!;
      const message = t('errors.operationFailed');
      expect(screen.getTextContent(arrived).split(message)).toHaveLength(2);
      expect(screen.findByTestId('machine-add-sheet.primary')).not.toBeNull();
    } finally {
      host.desktop = false;
      await screen.unmount();
    }
  });

  it('opens the joined machine from the wide Settings flow without invoking the Session launcher', async () => {
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { machinePageHref } = await import('@/components/machines/page/machinePageHref');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const onUseMachine = vi.fn();
    const { screen, serverId } = await renderSheet({ wide: true, onUseMachine });
    try {
      const scope = { serverId, accountId: 'owner' };
      await act(async () => publishMachineInventoryForTest(scope, []));
      await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
      await screen.pressByTestIdAsync('machine-add-sheet.primary');
      await act(async () => publishMachineInventoryForTest(scope, [
        createAnsweredMachineFixture({ id: 'joined', active: true, activeAt: Date.now() }),
      ]));
      await waitForHomeGovernance(() => expect(screen.findByTestId('machine-add-sheet.arrived')).not.toBeNull());
      await screen.pressByTestIdAsync('machine-add-sheet.primary');
      expect.soft(routerPush).toHaveBeenCalledWith(
        machinePageHref({ door: 'settings', target: { machineId: 'joined', serverId: resolveServerProfileScopeIdForIdentifier(serverId) },
          tab: { id: 'services' } }),
      );
      expect(onUseMachine).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it.each([false, true])('edits and reconnects a stopped SSH setup (wide = %s)', async (wide) => {
    const { createManualSystemTaskRunner } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
    const { readMachineAddFlowDraft, updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
    const { storage } = await import('@/sync/domains/state/storage');
    const manual = createManualSystemTaskRunner('native');
    host.desktop = true;
    try {
      const first = await renderSheet({ runner: manual.runner, wide });
      const policy = { v: 1 as const, actions: {}, approvalWaivedSurfaces: { 'machines.add.ssh.start': ['ui' as const] } };
      harness.answer(first.serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { actionsSettingsV1: policy } }, version: 1 } });
      storage.getState().applySettingsLocal({ actionsSettingsV1: policy });
      await first.screen.pressByTestIdAsync('machine-add-sheet.choice:ssh');
      const setHost = async (host: string) => act(async () => updateMachineAddFlowDraft(draft => ({
        ...draft, sshDraft: { ...draft.sshDraft, host, password: 'fixture-password' },
      })));
      await setHost('original-box');
      await first.screen.pressByTestIdAsync('machine-add-sheet.primary');
      await waitForHomeGovernance(() => expect(readMachineAddFlowDraft().sshTask?.taskId).toBeTruthy());
      const taskId = readMachineAddFlowDraft().sshTask!.taskId!;
      await act(async () => manual.emitResult(taskId, { protocolVersion: 1, taskId, ok: false,
        error: { code: 'ssh_failed', message: 'Fixture SSH failure' } }));
      await first.screen.unmount();

      const { screen, chrome } = await renderSheet({ runner: manual.runner, wide, existingServerId: first.serverId });
      expect(primaryTitle(screen)).toBe(t('common.retry'));
      if (wide) await screen.pressByTestIdAsync('machine-add-sheet.stepBack');
      else await act(async () => chrome().back?.onPress());
      expect(screen.findByTestId('machine-add-sheet.ssh-sshHostInput')).not.toBeNull();
      await act(async () => screen.changeTextByTestId('machine-add-sheet.ssh-sshHostInput', 'edited-box'));
      await screen.pressByTestIdAsync('machine-add-sheet.primary');
      const starts = () => manual.bridge.start.mock.calls.filter(([spec]) => spec.kind === 'remote.ssh.bootstrapMachine.v1');
      await waitForHomeGovernance(() => expect(starts()[1]?.[0].params).toMatchObject({ ssh: { target: 'edited-box' } }));
      await screen.unmount();
    } finally { host.desktop = false; }
  });

  it('asks which machine should join, and the chosen way opens its fields in place', async () => {
    const { screen, chrome } = await renderSheet();
    await waitForHomeGovernance(() =>
      expect(chrome()).toMatchObject({
        screenKey: 'which',
        title: t('addFlows.whichMachineTitle'),
        subtitle: t('addFlows.whichMachineSubtitleSession', { home: 'fathom' }),
      }),
    );
    await screen.pressByTestIdAsync('machine-add-sheet.choice:ssh');
    await waitForHomeGovernance(() =>
      expect(
        screen.findAllByTestId('machine-add-sheet.ssh-sshHostInput').length,
      ).toBeGreaterThan(0),
    );
    // No host yet: the primary cannot connect anything.
    expect(
      screen
        .findAllByTestId('machine-add-sheet.primary')
        .find((node) => typeof node.props.title === 'string')?.props.disabled,
    ).toBe(true);
    const { updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
    await act(async () =>
      updateMachineAddFlowDraft((draft) => ({
        ...draft,
        sshDraft: {
          ...draft.sshDraft,
          host: 'build.fathom.dev',
          username: 'maya',
        },
      })),
    );
    await flushHookEffects({ cycles: 5 });
    expect(primaryTitle(screen)).toBe(t('addFlows.connectHost', { host: 'build.fathom.dev' }));
    expect(screen.getTextContent()).toContain(t('addFlows.osUnix'));
    await screen.unmount();
  });

  it("runs Another machine's command on its own step, and Back returns to the choice with it kept", async () => {
    const { screen, chrome } = await renderSheet();
    await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await flushHookEffects({ cycles: 5 });
    expect(primaryTitle(screen)).toBe(t('common.continue'));
    expect(screen.getTextContent()).toContain(t('addFlows.osAny'));
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() =>
      expect(chrome()).toMatchObject({
        screenKey: 'connect',
        title: t('addFlows.connectAnotherTitle'),
        subtitle:
          t('addFlows.anotherLead', { home: 'fathom' }),
      }),
    );
    expect(screen.getTextContent()).toContain(
      t('addFlows.backReturnsTo', { step: t('addFlows.whichMachineTitle') }),
    );
    expect(
      screen.findAllByTestId('machine-add-sheet.command').length,
    ).toBeGreaterThan(0);
    // The step's Back is the card's flow back.
    await act(async () => {
      chrome().back?.onPress();
    });
    await waitForHomeGovernance(() =>
      expect(chrome()).toMatchObject({ screenKey: 'which' }),
    );
    expect(
      screen
        .findAllByTestId('machine-add-sheet.choice:anotherComputer')
        .some((node) => node.props.accessibilityState?.checked === true),
    ).toBe(true);
    await screen.unmount();
  });

  it('switches between the command and the Home link when the Home has a command', async () => {
    const { screen } = await renderSheet();
    await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await flushHookEffects({ cycles: 5 });
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() => expect(screen.findAllByTestId('machine-add-sheet.command').length).toBeGreaterThan(0));
    await screen.pressByTestIdAsync('machine-add-sheet.useLink');
    expect(screen.findAllByTestId('machine-add-sheet.command')).toHaveLength(0);
    await screen.pressByTestIdAsync('machine-add-sheet.useCommand');
    expect(screen.findAllByTestId('machine-add-sheet.command').length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it('says why a Home gives no command, without a terminal lead, and offers the Home link it names', async () => {
    // A source Home that installs from its own archive but shares none with other machines.
    const { screen, chrome } = await renderSheet({
      guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev' },
    });
    await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await flushHookEffects({ cycles: 5 });
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(t('addFlows.commandPayloadNotShared')),
    );
    expect(chrome()).toMatchObject({ screenKey: 'connect', title: t('addFlows.connectAnotherTitle') });
    expect(chrome().subtitle).toBeNull();
    expect(screen.findAllByTestId('machine-add-sheet.command')).toHaveLength(0);
    // The remedy the message names is one press away (the pairing panel it opens needs the signed-in shell).
    expect(screen.getTextContent()).toContain(t('addFlows.useHomeLinkInstead'));
    await screen.pressByTestIdAsync('machine-add-sheet.homeUnavailable.useLink');
    expect(screen.findAllByTestId('machine-add-sheet.homeUnavailable')).toHaveLength(0);
    // There is no command to go back to, so the link step doesn't offer one.
    expect(screen.findAllByTestId('machine-add-sheet.useCommand')).toHaveLength(0);
    await screen.unmount();
  });

  it('says the command installs the version from this Home, for the systems this Home serves', async () => {
    const { screen } = await renderSheet({
      guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev', payloads: [
        { target: { os: 'linux', arch: 'x64' }, sha256: '4b'.repeat(32), url: '/v1/runtime/guest-cli/payloads/linux/x64' },
      ] },
    });
    await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await flushHookEffects({ cycles: 5 });
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    await waitForHomeGovernance(() => expect(screen.findAllByTestId('machine-add-sheet.command').length).toBeGreaterThan(0));
    await screen.pressByTestIdAsync('machine-add-sheet.command.os:linux');
    expect(screen.findAllByTestId('machine-add-sheet.commandInstallsFromHome').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain(t('addFlows.commandInstallsFromHome'));
    // This Home serves nothing for macOS, so there is no command to describe.
    await screen.pressByTestIdAsync('machine-add-sheet.command.os:macos');
    expect(screen.findAllByTestId('machine-add-sheet.commandInstallsFromHome')).toHaveLength(0);
    await screen.pressByTestIdAsync('machine-add-sheet.command.os:linux');
    expect(screen.findAllByTestId('machine-add-sheet.commandInstallsFromHome').length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it('does not say so for a command that installs a published release', async () => {
    const { screen } = await renderSheet({ guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } });
    await screen.pressByTestIdAsync('machine-add-sheet.choice:anotherComputer');
    await flushHookEffects({ cycles: 5 });
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    for (const os of ['macos', 'linux', 'windows']) {
      await waitForHomeGovernance(() => expect(screen.findAllByTestId(`machine-add-sheet.command.os:${os}`).length).toBeGreaterThan(0));
      await screen.pressByTestIdAsync(`machine-add-sheet.command.os:${os}`);
      expect(screen.findAllByTestId('machine-add-sheet.command.code').length).toBeGreaterThan(0);
      expect(screen.findAllByTestId('machine-add-sheet.commandInstallsFromHome')).toHaveLength(0);
    }
    await screen.unmount();
  });

  it.each(['production', 'specimen'] as const)('handles Add another with an existing enrollment draft in %s', async surface => {
    const { readMachineAddFlowDraft, updateMachineAddFlowDraft } = await import('./machineAddFlowStore');
    const { Modal } = await import('@/modal');
    const serverId = await harness.addHome({
      name: 'Draft Home', serverUrl: 'https://draft.example', serverIdentityId: 'srv_draft', accountId: 'owner',
    });
    await act(async () => updateMachineAddFlowDraft(draft => ({
      ...draft, serverId, path: 'anotherComputer', sshDraft: { ...draft.sshDraft, host: 'draft-box' },
    })));
    const existing = readMachineAddFlowDraft();
    let screen: Awaited<ReturnType<typeof renderScreen>>;
    if (surface === 'specimen') {
      const { default: MachineAddSheetSpecimen } = await import('@/components/dev/machineAddSheet/MachineAddSheetSpecimen');
      const show = vi.spyOn(Modal, 'show').mockReturnValue('machine-add-specimen');
      const launcher = await renderScreen(<MachineAddSheetSpecimen />);
      const { component: Content, props } = show.mock.calls[0]![0];
      screen = await renderScreen(
        <ModalChromeHost>
          {setChrome => <Content {...props} setChrome={setChrome} onClose={vi.fn()} />}
        </ModalChromeHost>,
      );
      await launcher.unmount();
    } else {
      ({ screen } = await renderSheet({ existingServerId: serverId, arrived: {
        machineId: 'new-machine', name: 'new-machine', facts: 'Linux', next: 'picker',
      } }));
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId('machine-add-sheet.addAnother')).toBeTruthy());
    expect(readMachineAddFlowDraft().sshDraft.host).toBe('draft-box');
    await screen.pressByTestIdAsync('machine-add-sheet.addAnother');
    if (surface === 'specimen') {
      expect(readMachineAddFlowDraft()).toEqual(existing);
    } else {
      expect(readMachineAddFlowDraft().sshDraft.host).toBe('');
    }
    await screen.unmount();
  });

  it('shows the machine that joined in the sheet, and Use hands it back to the picker', async () => {
    const onUseMachine = vi.fn();
    const { screen } = await renderSheet({
      onUseMachine,
      arrived: {
        machineId: 'studio-linux-id',
        name: 'studio-linux',
        facts: 'Ubuntu 24.04',
        next: 'picker',
      },
    });
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(t('addFlows.machineArrived', { machine: 'studio-linux' })),
    );
    expect(primaryTitle(screen)).toBe(t('addFlows.machineUse', { machine: 'studio-linux' }));
    expect(
      screen.findAllByTestId('machine-add-sheet.addAnother').length,
    ).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('machine-add-sheet.primary');
    expect(onUseMachine).toHaveBeenCalledWith({
      machineId: 'studio-linux-id',
      serverId: expect.any(String),
    });
    await screen.unmount();
  });
});
