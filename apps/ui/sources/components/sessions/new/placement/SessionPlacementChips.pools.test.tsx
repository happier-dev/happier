import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';

import { renderScreen } from '@/dev/testkit';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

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
beforeEach(() => network.resetRequests());
afterAll(() => network.dispose());

// A separate file, like the held preset: the open picker reads a fresh Home itself.
describe('SessionPlacementChips and Machine Pools', () => {
  it.each(['run', 'review'] as const)('uses the exact computer Home resolves for a detached %s', async (purpose) => {
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { createMachinePoolViewFixture, createMachinePoolPrivateViewFixture } = await import('@/dev/testkit/fixtures/machinePoolFixtures');
    const view = createMachinePoolViewFixture({ name: 'Team computers' });
    const pool = {
      ...view,
      pool: { ...view.pool, audience: { kind: 'team' as const, teamId: 'team' } },
      availability: { state: 'known' as const, enabledCount: 2, connectedCount: 1 },
      access: { canManage: false, canResolve: false, canViewMembers: false },
    };
    const features = createRootLayoutFeaturesResponse({ features: { machines: { pools: { enabled: true } } } });
    const serverUrl = `https://chip-pools-${purpose}.test`;
    const home = await network.addHome(serverUrl, 'requester', { serverIdentityId: `srv_chip_pool_${purpose}` });
    primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features } });
    const original = createHydratedPlainMachineFixture({ id: 'my-computer', accountId: home.accountId });
    const chosen = createHydratedPlainMachineFixture({ id: 'granted-computer', accountId: home.accountId, machine: {
      isShared: true, accessClass: 'restricted',
      access: { custodian: { accountId: 'installed-custodian', displayName: 'Custodian' },
        role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: 'restricted' },
    } });
    // The full App's roster producer is outside this mounted picker fixture.
    await publishMachineInventoryForTest({ serverId: home.id, accountId: home.accountId }, [original, chosen]);
    const resolvePurposes: unknown[] = [];
    network.setHttpResponder(async (input, init) => {
      const { pathname } = new URL(String(input instanceof Request ? input.url : input));
      if (pathname === '/v1/features') return Response.json(features);
      if (pathname === '/v1/machines/pools/list') return Response.json({ pools: [createMachinePoolPrivateViewFixture(pool)] });
      if (pathname === '/v1/machines/pools/resolve') {
        const request = JSON.parse(String(init?.body));
        resolvePurposes.push(request.purpose);
        return Response.json(request.purpose === purpose
          ? { kind: 'resolved', poolId: pool.pool.id, machineId: chosen.id, priorityTier: 0 }
          : { kind: 'unavailable', poolId: pool.pool.id, reason: 'no_available_machine' });
      }
      return null;
    });
    let selected: Machine | null = original;
    const screen = await renderScreen(<SessionPlacementChips serverId={home.id} machine={original} path="" testIDPrefix="session-placement"
      machinePoolChoice={{ groups: [], selected: null, purpose }}
      onSelectMachine={(machine) => { selected = machine; }} onSelectPath={vi.fn()} />);
    try {
      const row = `session-placement-machine-pool-option:${home.id}:${pool.pool.id}`;
      await screen.pressByTestIdAsync('agent-input-machine-chip');
      await vi.waitFor(() => {
        const option = screen.findByTestId(row);
        expect(option, screen.getTextContent()).not.toBeNull();
        expect(option?.props.disabled === true || option?.props.accessibilityState?.disabled === true,
          screen.getTextContent()).toBe(false);
      });
      await screen.pressByTestIdAsync(row);
      await vi.waitFor(() => expect(selected, JSON.stringify(resolvePurposes)).toMatchObject({ id: chosen.id, accessClass: 'restricted' }));
      expect(resolvePurposes).toEqual([purpose]);
      expect(network.httpRequests.find(({ url }) => url.endsWith('/v1/machines/pools/resolve'))?.token).toBe(`Bearer ${home.token}`);
    } finally { await screen.unmount(); }
  });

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
    } finally { await screen.unmount(); }
  });
});
