import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: boundary.push } }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(boundary.rpc));
installDisconnectedServerSocketBoundary();
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);

const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
const { MachineVitalsOverview } = await import('./MachineVitalsOverview');

afterEach(() => {
  standardCleanup();
  machineResourceStore.reset();
  boundary.rpc.mockReset();
  boundary.push.mockReset();
});

it('commits 0 MachineVitalsOverview renders across 10 activeAt heartbeats and unrelated metadata updates while still rendering on daemonState changes', async () => {
  const serverId = 'srv_vitals_w53b_heartbeat';
  await home.addHome({
    name: 'Heartbeat Home',
    serverUrl: 'https://vitals-heartbeat.test',
    serverIdentityId: serverId,
    accountId: 'owner',
    currentAccount: true,
  });
  const baseAt = Date.now();
  const machine = createMachineFixture({
    id: 'machine-hb',
    active: true,
    activeAt: baseAt,
    daemonStateVersion: 1,
    storageMode: 'plain',
  });
  await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);

  boundary.rpc.mockImplementation(({ method }: { method: string }) => {
    if (method.includes('vitals') && !method.includes('summaries') && !method.includes('watch') && !method.includes('history')) {
      return Promise.resolve({
        state: 'reporting',
        sample: {
          v: 1,
          sampledAt: baseAt,
          intervalMs: 2_000,
          cpu: { reported: true, busyPct: 18 },
          memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
          disk: { reported: true, volumes: [{ id: 'disk', mount: '/', label: 'Disk', totalBytes: 100_000_000_000, availableBytes: 80_000_000_000 }] },
          network: { reported: true, rxBps: 10, txBps: 5 },
        },
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
        attention: { level: 'calm', reasons: [] },
      });
    }
    return new Promise(() => {});
  });

  await machineResourceStore.read({ serverId, machineId: machine.id, expectedAccountId: 'owner', view: 'overview' });

  const vitalsSpy = vi.spyOn(
    MachineVitalsOverview as unknown as { type: (props: React.ComponentProps<typeof MachineVitalsOverview>) => React.ReactNode },
    'type',
  );
  onTestFinished(() => vitalsSpy.mockRestore());

  const screen = await renderScreen(
    <MachineVitalsOverview serverId={serverId} machine={machine} machineName="Heartbeat Machine" online />,
  );
  expect(screen.findByTestId('machine-vitals-sheet')).not.toBeNull();
  vitalsSpy.mockClear();

  // 10 consecutive 20s heartbeats + unrelated metadata updates must produce 0 MachineVitalsOverview renders.
  for (let i = 1; i <= 10; i += 1) {
    await act(async () => {
      await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [{
        ...machine,
        activeAt: baseAt + i * 20_000,
        updatedAt: baseAt + i * 20_000,
        seq: (machine.seq ?? 1) + i,
      }]);
    });
  }
  expect(vitalsSpy.mock.calls.length).toBe(0);

  // Real daemonStateVersion change still reaches MachineVitalsOverview.
  await act(async () => {
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [{
      ...machine,
      activeAt: baseAt + 220_000,
      daemonStateVersion: 2,
      daemonState: { status: 'running' },
    }]);
  });
  expect(vitalsSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

  await screen.unmount();
});
