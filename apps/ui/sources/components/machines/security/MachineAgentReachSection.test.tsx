import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import {
  createMachineFixture,
  createMachineMetadataFixture,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  createSecretSettingsTestHarness,
  type SecretSettingsTestHarness,
} from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  createMachineAdministrationTargetSelectionMock,
  installMachineAdministrationTargetSelectionBoundary,
} from '@/dev/testkit/mocks/machineAdministrationTargetSelection';
import { bindMachineDriveReachPathV1, type MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { resetScopedHomeActionExecutorsForTests } from '@/sync/ops/actions/scopedHomeActionExecutor';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
installDisconnectedServerSocketBoundary();
// The Machine inventory is a resource boundary; the section, its rows and the setting Action stay real.
const administrationTargetSelection =
  createMachineAdministrationTargetSelectionMock({ selectedMachineId: null });
installMachineAdministrationTargetSelectionBoundary(
  administrationTargetSelection,
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { MachineAgentReachSection } = await import('./MachineAgentReachSection');
const { DropdownMenu } =
  await import('@/components/ui/forms/dropdown/DropdownMenu');

const MACHINE_ID = 'shop-prod';
const prefix = 'machine-security-agent-reach';
let account: SecretSettingsTestHarness;
const home = { override: null as MachineReachV1 | null };
const inherited = { kind: 'machines', machineIds: ['vps-1', 'vps-2'] } as const;
const baseline = storage.getState();

beforeEach(async () => {
  resetScopedHomeActionExecutorsForTests();
  home.override = null;
  account = await createSecretSettingsTestHarness({
    handleRequest: async (path, init) => {
      if (path !== bindMachineDriveReachPathV1(MACHINE_ID)) return null;
      if (init?.method === 'PUT') home.override = JSON.parse(String(init.body)).rule;
      return Response.json({ rule: home.override ?? inherited, override: home.override, accountDefault: inherited });
    },
    settings: settingsParse({
      sessionAgentSpawnPolicyV1: {
        v: 1,
        allowEnvironmentVariables: false,
        machineReach: { kind: 'machines', machineIds: ['vps-1', 'vps-2'] },
        machineReachByMachineId: { 'other-box': { kind: 'own_machine' } },
      },
      actionsSettingsV1: {
        v: 1,
        approvalWaivedSurfaces: { 'settings.set': ['ui'] },
      },
    }),
  });
  administrationTargetSelection.controller.setMachines([
    { machineId: MACHINE_ID, displayName: 'shop-prod' },
    { machineId: 'vps-1', displayName: 'vps-1' },
  ]);
});
afterEach(async () => {
  standardCleanup();
  await account.dispose();
  resetScopedHomeActionExecutorsForTests();
  administrationTargetSelection.controller.reset();
  storage.setState(baseline, true);
});

function seedMachine(platform: string) {
  storage
    .getState()
    .applyMachines(
      [
        createMachineFixture({
          id: MACHINE_ID,
          metadata: createMachineMetadataFixture({ platform }),
          daemonState: {
            status: 'running',
            agentIsolation: { kind: 'disabled' },
          } as never,
        }),
      ],
      true,
      { sourceServerId: account.scope.serverId },
    );
}

function renderSection(onOpenIsolation = vi.fn()) {
  return renderScreen(
    <MachineAgentReachSection
      serverId={account.scope.serverId}
      machineId={MACHINE_ID}
      machineName="shop-prod"
      shared={false}
      canManage
      onOpenIsolation={onOpenIsolation}
    />,
  );
}

describe('MachineAgentReachSection', () => {
  it('changes only the Home rule and keeps the encrypted spawn settings out of reach writes', async () => {
    seedMachine('darwin');
    const screen = await renderSection();
    const addMenu = () =>
      screen
        .findAllByType(DropdownMenu)
        .map((node) => node.props)
        .find((props) => props.testID === `${prefix}:machines:add`);

    // Absent key: Default is chosen and the Account's list is not this Machine's to edit.
    await vi.waitFor(() => expect(
      screen.findByTestId(`${prefix}:choice:default`)?.props.accessibilityState
        .checked,
    ).toBe(true));
    expect(addMenu()).toBeUndefined();

    await screen.pressByTestIdAsync(`${prefix}:choice:this_machine`);
    await vi.waitFor(() =>
      expect(home.override).toEqual({ kind: 'own_machine' }),
    );

    // A list for this Machine starts with this Machine, so its agents keep working here.
    await screen.pressByTestIdAsync(`${prefix}:choice:machines`);
    await vi.waitFor(() =>
      expect(home.override).toEqual({
        kind: 'machines',
        machineIds: [MACHINE_ID],
      }),
    );
    await vi.waitFor(() =>
      expect(
        screen.findByTestId(`${prefix}:machines:machine:${MACHINE_ID}`),
      ).not.toBeNull(),
    );
    await React.act(async () => {
      (addMenu()?.onSelect as (id: string) => void)('vps-1');
    });
    await vi.waitFor(() =>
      expect(home.override).toEqual({
        kind: 'machines',
        machineIds: [MACHINE_ID, 'vps-1'],
      }),
    );

    // Back to Default removes only this Machine's key; the Account rule and other Machines stay.
    await screen.pressByTestIdAsync(`${prefix}:choice:default`);
    await vi.waitFor(() =>
      expect(home.override).toBeNull(),
    );
    expect(account.persistedSettings.sessionAgentSpawnPolicyV1.machineReachByMachineId).toEqual({ 'other-box': { kind: 'own_machine' } });
    expect(
      account.persistedSettings.sessionAgentSpawnPolicyV1.machineReach,
    ).toEqual({ kind: 'machines', machineIds: ['vps-1', 'vps-2'] });
    expect(
      account.persistedSettings.sessionAgentSpawnPolicyV1
        .allowEnvironmentVariables,
    ).toBe(false);
  });

  it('recommends separate agent users only while a restricted rule applies and they can be turned on', async () => {
    seedMachine('linux');
    const onOpenIsolation = vi.fn();
    const screen = await renderSection(onOpenIsolation);
    const notice = `${prefix}:isolation`;

    // The inherited Account list restricts these agents, and they share the daemon's user.
    await vi.waitFor(() => expect(screen.findByTestId(notice)).not.toBeNull());
    await screen.pressByTestIdAsync(`${notice}.action`);
    expect(onOpenIsolation).toHaveBeenCalledTimes(1);

    home.override = { kind: 'any' };
    const reopened = await renderSection();
    await vi.waitFor(() => expect(reopened.findByTestId(notice)).toBeNull());
  });

  it('offers no isolation recommendation where separate users cannot be turned on', async () => {
    seedMachine('darwin');
    const screen = await renderSection();
    await vi.waitFor(() => expect(screen.findByTestId(`${prefix}:row`)).not.toBeNull());
    expect(screen.findByTestId(`${prefix}:isolation`)).toBeNull();
  });
});
