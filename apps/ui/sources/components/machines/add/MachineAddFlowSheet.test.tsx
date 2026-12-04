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
    arrived?: Arrived;
    onUseMachine?: (
      machine: Readonly<{ machineId: string; serverId: string }>,
    ) => void;
  }> = {},
) {
  await harness.addHome({
    name: 'fathom',
    serverUrl: 'https://fathom.example',
    serverIdentityId: 'srv_fathom',
    accountId: 'owner',
  });
  const { MachineAddFlowSheet } = await import('./MachineAddFlowSheet');
  const { useMachineAddFlow } = await import('./useMachineAddFlow');
  const chromes: Card[] = [];
  function Sheet(
    props: Readonly<{
      setChrome: (chrome: CustomModalChromeConfig | null) => void;
    }>,
  ) {
    const flow = useMachineAddFlow({ startedFrom: 'picker' });
    return (
      <MachineAddFlowSheet
        testID="machine-add-sheet"
        purpose="session"
        canCreate={false}
        flow={options.arrived ? { ...flow, arrived: options.arrived } : flow}
        setChrome={props.setChrome}
        onClose={vi.fn()}
        onUseMachine={options.onUseMachine ?? vi.fn()}
      />
    );
  }
  const screen = await renderScreen(
    <ModalChromeHost
      onChrome={(chrome) => {
        if (chrome?.kind === 'card') chromes.push(chrome);
      }}
    >
      {(setChrome) => <Sheet setChrome={setChrome} />}
    </ModalChromeHost>,
  );
  await flushHookEffects({ cycles: 5 });
  return { screen, chrome: () => chromes.at(-1)! };
}

const primaryTitle = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen
    .findAllByTestId('machine-add-sheet.primary')
    .find((node) => typeof node.props.title === 'string')?.props.title;

describe('Connect a machine, as a flow sheet', () => {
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
