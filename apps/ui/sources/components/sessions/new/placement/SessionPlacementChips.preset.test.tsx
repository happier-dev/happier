import { afterAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';

import { createMachineFixture, renderScreen } from '@/dev/testkit';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-reanimated', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock(),
);

vi.mock('@/components/ui/popover/Popover', async (importOriginal) => {
  const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
  return createInlinePopoverModuleMock(importOriginal);
});
vi.mock('@legendapp/list/react-native', async () => {
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});

const { SessionPlacementChips } = await import('./SessionPlacementChips');
const network = await installSessionOpsNetworkBoundary();
afterAll(() => network.dispose());

function machine(id: string, name: string): Machine {
  return createMachineFixture({
    id,
    metadata: {
      host: id,
      displayName: name,
      happyCliVersion: '0.0.0-test',
      happyHomeDir: '/Users/test/.happy-dev',
      homeDir: '/Users/test',
      platform: 'darwin',
    },
  }) as Machine;
}

// A separate file: the preset read runs against a fresh network boundary and Home.
describe('SessionPlacementChips with a held preset', () => {
  it('names the held preset, not the controller, and says where the work runs on the sentence path', async () => {
    const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
    const homeId = 'srv_chip_preset';
    const e2b = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
    const preset = createPlainManagedMachinePresetFixture({
      id: 'e2b-small', homeId, revision: 1, name: 'E2B small', owner: { kind: 'account', accountId: 'owner' },
      launch: { provider: e2b, schemaVersion: 1, name: 'E2B small', choices: {} },
      projectFiles: { kind: 'sync', mode: 'keep_both_in_sync' },
    });
    const home = await network.addHome('https://chip-preset.test', 'owner', { serverIdentityId: homeId });
    network.setHttpResponder(async (input) => String(input instanceof Request ? input.url : input).endsWith('/v1/machines/presets/get')
      ? Response.json({ kind: 'found', preset }) : null);
    const serverId = home.id;
    const controller = machine('controller-1', 'Studio');
    const chips: Array<Readonly<{ field: string; value: string | null }>> = [];
    const screen = await renderScreen(
      <SessionPlacementChips serverId={serverId} machine={controller} machines={[controller]} path="/repo"
        onSelectMachine={vi.fn()} onSelectPath={vi.fn()} isolationWorkKind="automationsWorkflows"
        managedPlacementPreset={{ kind: 'preset', homeId, presetId: preset.id }}
        renderChip={(chip) => { chips.push({ field: chip.field, value: chip.value }); return null; }} />,
    );
    try {
      await vi.waitFor(() => expect(chips.filter(chip => chip.field === 'machine').at(-1)?.value).toBe('E2B small'));
      expect(screen.findByTestId('session-placement-isolation-outcome')).not.toBeNull();
    } finally { await screen.unmount(); network.resetRequests(); }
  });
});
