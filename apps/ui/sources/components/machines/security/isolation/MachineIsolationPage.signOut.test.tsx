import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import {
  createMachineFixture,
  findTestInstanceByTypeWithProps,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { Item } from '@/components/ui/lists/Item';

installMachinesSettingsCommonModuleMocks();

const PLUGIN_ID = 'custom.sandbox-provider';
const LOCAL_ID = 'local-sandbox';
const PROVISIONER_REF = { pluginId: PLUGIN_ID, localId: LOCAL_ID };
const PROVISIONER_KEY = buildQualifiedPluginContributionKey(PROVISIONER_REF);
const SIGN_OUT_KEY = buildQualifiedPluginContributionKey({
  pluginId: PLUGIN_ID,
  localId: 'sign-out',
});

const CONFIGURED_POLICY: MachineIsolationPolicyV1 = {
  configuredSandboxes: {
    sbx1: { provisioner: PROVISIONER_REF, presetId: 'preset-1' },
  },
  workKinds: {
    sessions: { kind: 'sandbox', configuredSandboxId: 'sbx1', lifecycle: 'fresh' },
    botsChannels: { kind: 'directly' },
    automationsWorkflows: { kind: 'directly' },
  },
};

const refreshMock = vi.hoisted(() => vi.fn());
const repairMock = vi.hoisted(() => vi.fn());
const catalogState = vi.hoisted(() => ({
  checks: {} as Record<string, unknown>,
  provisionersByKey: new Map<string, unknown>(),
  binding: {
    scope: { serverId: 'srv-1', accountId: 'acct-1' },
    isCurrent: () => true,
  },
}));
const presentationState = vi.hoisted(() => ({
  actionsById: {} as Record<string, unknown>,
}));

vi.mock('@/hooks/machine/useMachineIsolationPolicy', () => ({
  useMachineIsolationPolicy: () => ({
    policy: CONFIGURED_POLICY,
    snapshot: { status: 'ready', policy: CONFIGURED_POLICY },
    savePolicy: vi.fn(),
    saving: false,
    targetKey: 'srv-1:m-1',
  }),
}));

vi.mock('./useMachineIsolationSummary', () => ({
  useMachineIsolationPresets: () => ({
    byEntry: new Map([
      ['sbx1', { id: 'preset-1', name: 'Custom Sandbox', owner: { kind: 'account' } }],
    ]),
  }),
}));

vi.mock('@/components/settings/machines/managed/useHostMachineSandboxes', () => ({
  useHostMachineSandboxes: () => ({
    entry: { status: 'ready' },
    sandboxes: [],
  }),
}));

vi.mock('@/components/settings/machines/managed/useManagedProvisioners', () => ({
  useManagedProvisioners: () => ({
    loading: false,
    error: null,
    binding: catalogState.binding,
    checks: catalogState.checks,
    provisionersByKey: catalogState.provisionersByKey,
    provisioners: [...catalogState.provisionersByKey.values()],
    refresh: refreshMock,
  }),
}));

vi.mock('@/components/settings/machines/managed/useManagedProvisionerPresentation', () => ({
  MANAGED_PROVISIONER_MARK_SIZE: { header: 28, receipt: 22, tile: 22, row: 17, rail: 15 },
  ManagedPresetMark: () => null,
  useManagedPresetFacts: () => ({ provider: 'Custom Sandbox', place: [], size: [], keep: null }),
  useManagedProvisionerPresentation: () => ({
    localized: (_pluginId: string, text: string) => text,
    projection: { actionsById: presentationState.actionsById },
    projectionReady: true,
    projectionFailed: false,
    repair: repairMock,
  }),
}));

const { MachineIsolationPage } = await import('./MachineIsolationPage');

const machine = createMachineFixture({
  id: 'm-1',
  installationId: 'inst-1',
  active: true,
});

beforeEach(() => {
  refreshMock.mockReset();
  repairMock.mockReset().mockResolvedValue({ ok: true });
  catalogState.provisionersByKey = new Map([
    [
      PROVISIONER_KEY,
      {
        contribution: PROVISIONER_REF,
        descriptor: {
          title: 'Custom Sandbox',
          sessionPlacement: { kind: 'controller-local', supportsAgentNativeSandbox: false },
        },
      },
    ],
  ]);
  catalogState.checks = {
    [PROVISIONER_KEY]: { kind: 'succeeded', value: { available: true } },
  };
  presentationState.actionsById = {
    [SIGN_OUT_KEY]: {
      id: 'sign-out',
      pluginId: PLUGIN_ID,
      title: 'Sign out of Custom Sandbox',
      available: true,
    },
  };
});

afterEach(() => {
  standardCleanup();
});

describe('MachineIsolationPage contributed provider sign-out action', () => {
  it('renders a contributed sign-out action generically when the provider is signed in and invokes it via the canonical Action dispatcher', async () => {
    const screen = await renderScreen(
      <MachineIsolationPage
        serverId="srv-1"
        machine={machine}
        machineName="devbox"
        online={true}
      />,
    );

    const signOutRow = findTestInstanceByTypeWithProps(screen, Item, {
      testID: `machine-isolation-provider-sign-out-${PLUGIN_ID}`,
    });
    expect(signOutRow).toBeDefined();
    expect(signOutRow?.props.title).toBe('Sign out of Custom Sandbox');

    await React.act(async () => {
      signOutRow?.props.onPress?.();
    });

    await vi.waitFor(() => {
      expect(repairMock).toHaveBeenCalledWith(
        { action: { pluginId: PLUGIN_ID, localId: 'sign-out' }, input: {} },
        catalogState.binding,
        expect.any(AbortSignal),
      );
      expect(refreshMock).toHaveBeenCalledTimes(1);
    });
  });

  it('does not render sign-out when the provider check reports signed out (unavailable)', async () => {
    catalogState.checks = {
      [PROVISIONER_KEY]: {
        kind: 'succeeded',
        value: { available: false, code: 'credential_unavailable' },
      },
    };

    const screen = await renderScreen(
      <MachineIsolationPage
        serverId="srv-1"
        machine={machine}
        machineName="devbox"
        online={true}
      />,
    );

    const signOutRow = findTestInstanceByTypeWithProps(screen, Item, {
      testID: `machine-isolation-provider-sign-out-${PLUGIN_ID}`,
    });
    expect(signOutRow).toBeUndefined();
  });

  it('does not render sign-out when the signed-in provider does not contribute a sign-out action', async () => {
    presentationState.actionsById = {};

    const screen = await renderScreen(
      <MachineIsolationPage
        serverId="srv-1"
        machine={machine}
        machineName="devbox"
        online={true}
      />,
    );

    const signOutRow = findTestInstanceByTypeWithProps(screen, Item, {
      testID: `machine-isolation-provider-sign-out-${PLUGIN_ID}`,
    });
    expect(signOutRow).toBeUndefined();
  });
});
