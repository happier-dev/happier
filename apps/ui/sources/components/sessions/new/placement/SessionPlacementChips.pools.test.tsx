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

// A separate file, like the held preset: the open picker reads a fresh Home itself.
describe('SessionPlacementChips and Machine Pools', () => {
  it('lists Machine Pools only for a host that can start on one', async () => {
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { createMachinePoolViewFixture, createMachinePoolPrivateViewFixture } = await import('@/dev/testkit/fixtures/machinePoolFixtures');
    const pool = createMachinePoolViewFixture({ name: 'Build farm', memberMachineIds: ['machine-1'] });
    const features = createRootLayoutFeaturesResponse({ features: { machines: { pools: { enabled: true } } } });
    const home = await network.addHome('https://chip-pools.test', 'owner', { serverIdentityId: 'srv_chip_pools' });
    primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features } });
    network.setHttpResponder(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/v1/features')) return Response.json(features);
      return url.endsWith('/v1/machines/pools/list') ? Response.json({ pools: [createMachinePoolPrivateViewFixture(pool)] }) : null;
    });
    const row = `session-placement-machine-pool-option:${home.id}:${pool.pool.id}`;
    // Without its own Machine list the open picker reads this Home's Machines and Pools itself.
    const host = (choice: object) => <SessionPlacementChips serverId={home.id} machine={null} path="" testIDPrefix="session-placement"
      onSelectMachine={vi.fn()} onSelectPath={vi.fn()} {...choice} />;
    const screen = await renderScreen(host({ machinePoolChoice: { groups: [], selected: null, onChoose: vi.fn() } }));
    try {
      await screen.pressByTestIdAsync('agent-input-machine-chip');
      await vi.waitFor(() => expect(screen.findByTestId(row)).not.toBeNull());
      await screen.update(host({}));
      expect(screen.findByTestId(row)).toBeNull();
    } finally { await screen.unmount(); network.resetRequests(); }
  });
});
