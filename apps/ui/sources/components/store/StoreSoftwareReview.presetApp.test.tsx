import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';

import { act, renderScreen } from '@/dev/testkit';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

installMachinesSettingsCommonModuleMocks();

vi.mock('@/modal/components/card/useModalCardChrome', () => ({
  useModalCardChrome: (setChrome: (chrome: unknown) => void, chrome: unknown) => { setChrome(chrome); },
}));

const openAddItems = vi.fn();
vi.mock('@/components/settings/machines/managed/MachineSetupAddItems', () => ({
  openMachineSetupAddItems: (...args: unknown[]) => openAddItems(...args),
}));

const preparePresetApply = vi.fn();
vi.mock('@/components/settings/machines/managed/machineSetupApply', () => ({
  prepareMachineSetupPresetApplyInput: (...args: unknown[]) => preparePresetApply(...args),
  prepareMachineSetupSourcesAdditionApplyInput: vi.fn(),
}));

const scope = createServerAccountScope('srv-store', 'acct-store')!;
const binding = { scope, accountId: scope.accountId, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/scope/useServerCredentialAccountScopes')>();
  return {
    ...actual,
    useServerCredentialAccountScopeBinding: () => ({ binding, resolution: { kind: 'bound', scope } }) as never,
    useServerCredentialAccountScopeResolution: () => ({ kind: 'bound', scope }) as never,
  };
});

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>();
  return {
    ...actual,
    getServerProfileById: () => ({ id: 'srv-store', serverIdentityId: 'home-store' }) as never,
  };
});

vi.mock('./StoreSoftwareTargets', () => ({
  useSoftwareMachines: () => ({
    targets: [{
      machine: { machineId: 'machine-1', name: 'Prod box', isOnline: true },
      scope,
    }],
  }),
  SoftwareMachineSelect: (props: Readonly<{ testID?: string; onSelect: (entry: { machine: { machineId: string } }) => void }>) =>
    React.createElement('Pressable', {
      testID: props.testID,
      onPress: () => props.onSelect({ machine: { machineId: 'machine-1' } }),
    }),
}));

vi.mock('@/components/settings/machines/managed/MachineSetupPlanReview', () => ({
  MachineSetupPlanReview: (props: Readonly<{ testID?: string }>) => React.createElement('View', { testID: props.testID }),
  MachineSetupReviewFooter: (props: Readonly<{ primary?: { testID: string; onPress: () => void } }>) => props.primary
    ? React.createElement('Pressable', { testID: props.primary.testID, onPress: props.primary.onPress })
    : null,
}));

const { Modal } = await import('@/modal');
const { showStoreSoftwarePresetReview } = await import('./StoreSoftwareReview');

const baseSetup: MachineSetupV1 = {
  items: [{ kind: 'setupRecipe', selection: { ref: { pluginId: 'happier.setup', recipeId: 'web-host', revision: '1' }, inputs: {} } }],
};
const bundledPreset = {
  kind: 'bundledPreset' as const,
  ref: { pluginId: 'happier.setup', localId: 'production-web-server', revision: '1' },
  name: 'Production web server',
  description: 'Web host baseline',
  setup: baseSetup,
};

describe('StoreSoftwareReview bundled Preset optional pinned App composition (P20-R32)', () => {
  let modalShow: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    modalShow = vi.spyOn(Modal, 'show').mockReturnValue('modal-1');
    openAddItems.mockReset();
    preparePresetApply.mockReset();
    preparePresetApply.mockResolvedValue({
      ok: true,
      input: {
        targets: [{ homeId: 'home-store', machineId: 'machine-1', plan: { recipePlans: [], sources: [], desiredRevision: 1 } }],
      },
    });
  });

  it('keeps normal bundled Use setup-only and feeds an optional pinned catalog App into the combined review', async () => {
    showStoreSoftwarePresetReview({ name: bundledPreset.name, preset: bundledPreset, scope });
    expect(modalShow).toHaveBeenCalledOnce();
    const { component: ReviewModal, props } = modalShow.mock.calls[0]![0] as {
      component: React.ComponentType<any>;
      props: Record<string, unknown>;
    };

    const setChrome = vi.fn<(chrome: { footer?: React.ReactNode }) => void>();
    const onClose = vi.fn();
    const screen = await renderScreen(<ReviewModal {...props} onClose={onClose} setChrome={setChrome} />);
    const pressReview = async () => {
      const footer = setChrome.mock.lastCall?.[0].footer;
      const controls = await renderScreen(<>{footer}</>);
      try {
        await controls.pressByTestIdAsync('store.software.review.prepare');
      } finally {
        await controls.unmount();
      }
    };
    try {
      await screen.pressByTestIdAsync('store.software.review.machine');
      await pressReview();
      await vi.waitFor(() => expect(preparePresetApply).toHaveBeenCalledTimes(1));
      expect(preparePresetApply.mock.calls[0]![0]).toMatchObject({
        machineId: 'machine-1',
        preset: bundledPreset,
      });
      expect(preparePresetApply.mock.calls[0]![0].selectedMachineId).toBeUndefined();

      await screen.pressByTestIdAsync('store.software.review.addItems');
      expect(openAddItems).toHaveBeenCalledWith(expect.objectContaining({
        scope,
        name: bundledPreset.name,
        setup: baseSetup,
      }));

      const pinnedAppSetup: MachineSetupV1 = {
        items: [
          ...(baseSetup.items ?? []),
          {
            kind: 'app',
            definition: {
              name: 'Uptime Kuma',
              project: { kind: 'create' },
              bindings: [],
              definition: {
                from: 'catalogApp',
                templateRef: {
                  sourceId: 'builtin.templates',
                  itemId: 'uptime-kuma',
                  version: '1.23.16',
                  ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` },
                },
              },
            },
          },
        ],
      };
      await act(async () => { openAddItems.mock.calls[0]![0].onChange(pinnedAppSetup); });
      await pressReview();

      await vi.waitFor(() => expect(preparePresetApply).toHaveBeenCalledTimes(2));
      expect(preparePresetApply.mock.calls[1]![0]).toMatchObject({
        machineId: 'machine-1',
        selectedMachineId: 'machine-1',
        preset: { ...bundledPreset, setup: pinnedAppSetup },
      });
    } finally {
      await screen.unmount();
    }
  });
});
