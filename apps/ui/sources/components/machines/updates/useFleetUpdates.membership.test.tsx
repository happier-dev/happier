import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
import { renderHook } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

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
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string) => key,
  }),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

const { useFleetUpdateAvailabilityCount, useFleetUpdates } = await import('./useFleetUpdates');
const { fleetRolloutCandidates } = await import('./machineFleetUpdates');

describe('fleet Updates membership', () => {
  it('lists the Machines collection members: an ended creation and a host-bound sandbox are not fleet rows', async () => {
    const homeId = 'srv_fleet_updates_home';
    const managed = (
      id: string,
      enrolledMachineId: string,
      extra: Pick<Partial<ManagedMachineV1>, 'archivedAt' | 'acquisitionMode'>,
    ): ManagedMachineV1 => ({
      id,
      homeId,
      custodianAccountId: 'account-a',
      launch: {
        provider: { pluginId: 'custom.provisioner', localId: 'native' },
        schemaVersion: 1,
        name: id,
        choices: {},
      },
      controller: { machineId: 'controller', installationId: 'installation' },
      allocation: 'confirmed-absent',
      creationState: 'active',
      desired: 'delete',
      desiredWhen: 'now',
      intentRevision: 1,
      retention: { kind: 'until-delete' },
      wakeOnAcceptedMessage: false,
      enrolledMachineId,
      ...extra,
    });
    const ended = managed('old-build-box', 'retained-enrollment', {
      archivedAt: 1,
    });
    const sandbox = managed('kept-sandbox', 'sandbox-enrollment', {
      acquisitionMode: 'resource-bound',
    });
    const homes = await serveAccountHomes({
      homes: [
        {
          key: 'a',
          serverUrl: 'https://fleet-updates.test',
          serverIdentityId: homeId,
          accountId: 'account-a',
        },
      ],
      route: (request) =>
        request.path === '/v1/machines/managed/actions/list'
          ? Response.json({
              machines:
                request.body &&
                typeof request.body === 'object' &&
                'archived' in request.body
                  ? [ended, sandbox]
                  : [sandbox],
            })
          : undefined,
    });
    try {
      const serverId = homes.homes.a!.id;
      const accountId = 'account-a';
      const activeAt = Date.now();
      await publishMachineInventoryForTest(
        { serverId, accountId },
        ['current', 'retained-enrollment', 'sandbox-enrollment'].map((id) =>
          createMachineFixture({
            id,
            active: id === 'current',
            activeAt,
            presenceProtocolVersion: 1,
            daemonState: {
              status: 'running',
              setup: {
                version: 1, desiredRevision: 0, status: 'drifted', recipes: [],
                updates: { status: 'drifted', backend: 'apt', pendingSecurity: 1, pendingAll: 2 },
              },
            },
          }),
        ),
      );
      const { storage } = await import('@/sync/domains/state/storageStore');
      const inventory = storage.getState().machineListByServerId[serverId];
      const publish = (active: boolean, at: number) => act(async () => {
        storage.getState().applyMachineActivityUpdates([{ id: 'current', active, activeAt: at }], {
          sourceServerId: serverId, sourceAccountId: accountId,
        });
      });
      let renders = 0;
      const fleet = await renderHook(() => {
        renders += 1;
        return { page: useFleetUpdates(serverId), badge: useFleetUpdateAvailabilityCount(serverId) };
      });
      const eligible = () => fleetRolloutCandidates(fleet.getCurrent().page.rows, 'security');
      try {
        await vi.waitFor(() => {
          expect(fleet.getCurrent().page.machines.map((machine) => machine.machineId)).toEqual(['current']);
          expect(fleet.getCurrent().badge).toBe(1);
        });
        expect(eligible().map(row => row.machineId)).toEqual(['current']);

        await publish(false, activeAt + 1);
        expect(storage.getState().machineListByServerId[serverId]).toBe(inventory);
        expect(fleet.getCurrent().page.rows[0]).toMatchObject({ machineId: 'current', online: false, security: null });
        expect(fleet.getCurrent().page.summary.offline).toHaveLength(1);
        expect(fleet.getCurrent().badge).toBe(0);
        expect(eligible()).toEqual([]);

        const offlineRenders = renders;
        await publish(false, activeAt + 2);
        expect(renders).toBe(offlineRenders);

        await publish(true, activeAt + 3);
        expect(storage.getState().machineListByServerId[serverId]).toBe(inventory);
        expect(fleet.getCurrent().page.summary.offline).toEqual([]);
        expect(fleet.getCurrent().badge).toBe(1);
        expect(eligible().map(row => row.machineId)).toEqual(['current']);
      } finally {
        await fleet.unmount();
      }
    } finally {
      await homes.dispose();
    }
  });
});
