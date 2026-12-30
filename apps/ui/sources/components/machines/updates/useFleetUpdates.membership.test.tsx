import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
import { createDeferred, renderHook } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { machineAgentInventoryStore } from '@/agents/machineAgents/machineAgentInventoryStore';
import { buildMachineUpdateFactsRequest } from '@/capabilities/requests';
import { getMachineCapabilitiesCacheState, prefetchMachineCapabilities } from '@/hooks/server/useMachineCapabilitiesCache';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { MACHINE_UPDATE_FACTS_CACHE_SALT } from '@/updates/machineUpdateFacts';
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
    const unrelatedHomeReads = createDeferred<void>();
    let checkingPresence = false;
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
          : checkingPresence ? unrelatedHomeReads.promise.then(() => undefined) : undefined,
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
      // Let the membership read answer while holding unrelated Home arrivals during the presence assertions.
      checkingPresence = true;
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
      unrelatedHomeReads.resolve(undefined);
      await homes.dispose();
    }
  });

  it('uses the same Home requests for two and fifty Machines and reports coverage by installed plugin placement', async () => {
    const disposeActions = await installRealActionExecutorModuleLoader();
    const network = await installSessionOpsNetworkBoundary();
    const request = buildMachineUpdateFactsRequest();
    const { requests } = request;
    if (!requests) throw new Error('Expected the Home update-facts requests');
    network.setRpcResponder(async () => ({ protocolVersion: 1, results: Object.fromEntries(
      requests.map(({ id }) => [id, { ok: true, checkedAt: 1, data: { available: false, installed: false } }]),
    ) }));
    const open = async (count: number) => {
      const homeId = `srv_fleet_apps_${count}`;
      const accountId = 'account-a';
      const machines = Array.from({ length: count }, (_, i) =>
        createHydratedPlainMachineFixture({ id: `build-${i}`, accountId, machine: {
          active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
          daemonState: { status: 'running', setup: { version: 1, desiredRevision: 1, status: 'satisfied', recipes: [],
            attachedPresets: (i === 0 ? ['changed', 'renamed'] : ['renamed']).map(presetId => ({
              kind: 'accountPreset', presetId, presetRevision: 1, setupRevision: 1,
            })),
          } },
        } }),
      );
      const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: `https://fleet-apps-${count}.test`, serverIdentityId: homeId, accountId }],
        route: request => {
          if (request.path === '/v1/machines') return Response.json(machines.map(machine =>
            createPlainMachineRowFixture({ id: machine.id, accountId, machine })));
          if (request.path.startsWith('/v1/machines/build-')) {
            const machine = machines.find(entry => request.path === `/v1/machines/${entry.id}`);
            if (machine) return Response.json({ machine: createPlainMachineRowFixture({ id: machine.id, accountId, machine }) });
          }
          if (request.path === '/v1/machines/managed/actions/list') return Response.json({ machines: [] });
          if (request.path === '/v1/deployments/environments') return Response.json({
            ok: true, items: [], artifacts: [], runtimeTargetLinks: [], coverage: 'complete', nextCursor: null,
          });
          if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
            return Response.json({ availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [] });
          }
          if (request.path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
            const placement = { serverIdentityId: homeId, machineId: 'build-0' };
            return Response.json({
              availabilityCursor: 1, inventoryComplete: true, releases: [],
              intentCensus: { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [] },
              snapshots: [{ ...placement, materializations: [{
                ...placement, pluginId: 'example.lint', materializationId: 'lint', version: '1.0.0',
                sourceClass: 'registryPackage', portableRelease: false, uiArtifacts: [], enabled: true,
                trustState: 'trusted', observedAt: 1,
              }] }],
            });
          }
          if (request.path === '/v1/machines/presets/list') return Response.json({ kind: 'revisions', presets: [
            { id: 'changed', homeId, revision: 5, setupRevision: 2 },
            { id: 'renamed', homeId, revision: 8, setupRevision: 1 },
          ] });
        },
      });
      const serverId = homes.homes.a!.id;
      try {
        await publishMachineInventoryForTest({ serverId, accountId }, machines);
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the active test Account');
        await Promise.all(['build-0', 'build-1'].map(async machineId => {
          machineAgentInventoryStore.publish(serverAccountScopedResourceKey(accountLifetime.scope, 'machine-agents', machineId), {
            status: 'ready', lastCheckedAt: 1, items: [],
          });
          await prefetchMachineCapabilities({ serverId, machineId, accountLifetime, request, cacheKeySalt: MACHINE_UPDATE_FACTS_CACHE_SALT });
        }));
        expect(getMachineCapabilitiesCacheState('build-1', serverId, MACHINE_UPDATE_FACTS_CACHE_SALT, accountId))
          .toMatchObject({ status: 'loaded' });
        const start = homes.httpRequests.length;
        const rpcStart = network.requests.length;
        const fleet = await renderHook(() => useFleetUpdates(serverId));
        try {
          await vi.waitFor(() => {
            const rows = fleet.getCurrent().rows;
            expect(rows).toHaveLength(count);
            expect(rows.find(row => row.machineId === 'build-0')?.appsAndTools).toEqual({ count: 1, partial: true });
            expect(rows.find(row => row.machineId === 'build-1')?.appsAndTools).toEqual({ count: 0, partial: false });
          });
          expect(fleetRolloutCandidates(fleet.getCurrent().rows, 'all')).toEqual([]);
          const paths = homes.httpRequests.slice(start).map(request => request.path).sort();
          expect(paths.filter(path => path === '/v1/machines/presets/list')).toHaveLength(1);
          const pluginReads = [
            PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'],
            PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'],
          ];
          expect(paths.filter(path => /\/rpc(?:\/|$)|\/v1\/actions\/|\/v1\/machines\/build-/.test(path)
            && !pluginReads.some(read => read === path))).toEqual([]);
          expect(network.requests.slice(rpcStart)).toEqual([]);
          // Initial Sync may still settle unrelated Account reads after the screen opens.
          // Compare the fleet's Home inventory and observation reads independently of that timing.
          return paths.filter(path => /^\/v1\/(?:machines|deployments|plugins)(?:\/|$)/.test(path));
        } finally {
          await fleet.unmount();
        }
      } finally {
        await homes.dispose();
      }
    };
    try {
      expect(await open(2)).toEqual(await open(50));
    } finally {
      await network.dispose();
      disposeActions();
    }
  });
});
