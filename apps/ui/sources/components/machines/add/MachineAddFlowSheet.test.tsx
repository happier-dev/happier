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

// Navigation is the app shell's boundary.
installApprovalCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  router: async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('./MachineAddFlowSheet');
const { t } = await import('@/text');

beforeEach(async () => {
  await harness.reset();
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
    requestedHome?: string;
  }> = {},
) {
  const serverId = await harness.addHome({
    name: options.requestedHome ?? 'fathom',
    serverUrl: `https://${options.requestedHome ?? 'fathom'}.example`,
    serverIdentityId: `srv_${options.requestedHome ?? 'fathom'}`,
    accountId: 'owner',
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
    const flow = useMachineAddFlow({ startedFrom: 'picker' });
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
