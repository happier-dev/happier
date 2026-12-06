import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
vi.mock('react-native', async () => {
  const { createReactNativeAppStateEmitter, createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    AppState: createReactNativeAppStateEmitter('active').appState,
  });
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';

const { useMachineListForServerSelection } = await import('./hooks');

afterEach(() => standardCleanup());

const resources = (sample: number) => ({
  resources: {
    v: 1,
    vitals: { state: 'reporting' },
    host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
    sample,
  },
});

it("runs a Home list selection only when a visible Machine fact changes, not on another row's resource sample", async () => {
  const homes = await serveAccountHomes({
    homes: [
      {
        key: 'a',
        serverUrl: 'https://list-selection.test',
        accountId: 'owner',
        currentAccount: true,
      },
    ],
    route: () => undefined,
  });
  const serverId = homes.homes.a!.id;
  const store = getStorage();
  const previous = store.getState();
  const rows = Array.from({ length: 400 }, (_, index) =>
    createMachineFixture({
      id: `worker-${index}`,
      active: true,
      activeAt: Date.now(),
      isShared: false,
      daemonState: resources(0),
    }),
  );
  let selections = 0;
  // A value selector (a closed menu's boolean or label) and an identity selector (a roster) share the owner.
  const selectHost = (machines: readonly Machine[]) => {
    selections += 1;
    return machines[0]?.metadata?.host ?? null;
  };
  const selectList = (machines: readonly Machine[]) => {
    selections += 1;
    return machines;
  };
  let renders = 0;
  const publish = (id: string, change: (row: Machine) => Partial<Machine>) =>
    act(async () => {
      const row = store.getState().machineRecordsByServerId[serverId]![id]!;
      store
        .getState()
        .applyMachines([{ ...row, ...change(row) }], false, {
          sourceServerId: serverId,
        });
    });
  try {
    await publishMachineInventoryForTest(
      { serverId, accountId: 'owner' },
      rows,
    );
    const hook = await renderHook(() => {
      renders += 1;
      return {
        host: useMachineListForServerSelection(serverId, selectHost),
        list: useMachineListForServerSelection(serverId, selectList),
      };
    });
    const before = hook.getCurrent();
    expect(before.list).toHaveLength(400);
    selections = 0;
    renders = 0;

    // Another Machine's daemon resource sample: no visible fact of the Home list changes. Socket ingress
    // stamps the update's time on the record (`syncMachines` update-machine), so `updatedAt` advances too.
    await publish('worker-399', (row) => ({
      daemonStateVersion: row.daemonStateVersion + 1,
      daemonState: resources(1),
      updatedAt: row.updatedAt + 1,
    }));
    expect({ selections, renders }).toEqual({ selections: 0, renders: 0 });
    expect(hook.getCurrent().list).toBe(before.list);

    // A real fact change on a selected row still reaches both selections in the same publication.
    await publish('worker-0', (row) => ({
      metadata: { ...row.metadata!, host: 'renamed.local' },
    }));
    expect(hook.getCurrent().host).toBe('renamed.local');
    expect(hook.getCurrent().list[0]!.metadata?.host).toBe('renamed.local');
    expect(hook.getCurrent().list[1]).toBe(before.list[1]);
    expect({ selections, renders }).toEqual({ selections: 2, renders: 1 });
    await hook.unmount();
  } finally {
    await homes.dispose();
    store.setState(previous);
  }
});
