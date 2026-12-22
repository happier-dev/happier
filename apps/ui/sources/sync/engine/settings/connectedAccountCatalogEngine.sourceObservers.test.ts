import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Runtime consumers below are static imports; install their transport boundary before evaluation.
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);

import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  configureConnectedServerSocketBoundary,
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createDeferred } from '@/dev/testkit';
import { disconnectActiveServerConnection } from '@/sync/runtime/orchestration/connectionManager';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readRetainedAccountSettingsRawSnapshot } from './accountSettingsRawSnapshot';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import {
  buildConnectedAccountCatalogPhysicalKeyV1,
  ConnectedAccountCatalogRowMutationV1Schema,
  emptyConnectedAccountCatalogRecordV1,
} from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import {
  observeConnectedAccountCatalog,
  resetConnectedAccountCatalogEngineForTests,
} from './connectedAccountCatalogEngine';
import {
  getConnectedAccountCatalogValue,
  resetConnectedAccountCatalogSnapshotsForTests,
} from '@/sync/store/settings/connectedAccountCatalogSnapshot';

installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
afterEach(async () => {
  resetConnectedAccountCatalogEngineForTests();
  resetConnectedAccountCatalogSnapshotsForTests();
  await disconnectActiveServerConnection();
  resetRuntimeFetch();
});

const PURPOSES_ROW = '/v1/account/entity-rows/connected-accounts/purposes';

async function restoreAccount(accountId: string) {
  const reads = { purposes: 0 };
  let revision = 1;
  let gate: Promise<void> = Promise.resolve();
  const restored = await restoreServerAccountForTest({
    serverUrl: `https://${accountId}.example.test`,
    accountId,
    request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/features' || path === '/v1/features/authenticated')
        return Response.json(createRootLayoutFeaturesResponse());
      if (path === '/v1/account/encryption')
        return Response.json({ mode: 'plain', updatedAt: 0 });
      if (path === '/v1/account/encryption/currentness')
        return Response.json(
          createPlainAccountEncryptionCurrentnessFixture({
            settingsVersion: 1,
          }),
        );
      if (path === '/v2/account/settings')
        return Response.json({ version: 1, content: { t: 'plain', v: {} } });
      if (path === '/v1/account/profile')
        return Response.json({ ...profileDefaults, id: accountId });
      if (path === '/v2/cursor')
        return Response.json({ cursor: 0, changesFloor: 0 });
      if (path === '/v2/changes')
        return Response.json({ changes: [], nextCursor: 0 });
      if (path === '/v1/artifacts') return Response.json([]);
      if (path === PURPOSES_ROW) {
        reads.purposes += 1;
        const readRevision = revision;
        await gate;
        return Response.json({
          status: 'present',
          revision: readRevision,
          content: {
            t: 'plain',
            v: emptyConnectedAccountCatalogRecordV1('purposes'),
          },
        });
      }
      return createEmptyAccountBootstrapHttpResponse(path, init);
    },
  });
  await getSyncSingleton().awaitBootstrapForegroundAcquisition();
  return {
    reads,
    scope: { serverId: restored.serverId, accountId },
    revisePurposes: () => {
      revision += 1;
      publishHomeAccountChange(restored.serverId, [
        buildConnectedAccountCatalogPhysicalKeyV1('purposes'),
      ]);
    },
    hold: () => {
      let open!: () => void;
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      return open;
    },
  };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++)
    await new Promise<void>((resolve) => setImmediate(resolve));
};

describe('source-bearing Connected catalog observers', () => {
  it('reuses a held purposes row read when a selected Machine joins before a present row returns', async () => {
    const { reads, scope, hold } = await restoreAccount(
      'catalog-source-observers-present',
    );
    const open = hold();
    const releaseGeneric = observeConnectedAccountCatalog(scope, 'purposes');
    let releaseSelectedMachine: (() => void) | undefined;
    try {
      await vi.waitFor(() => expect(reads.purposes).toBe(1));
      releaseSelectedMachine = observeConnectedAccountCatalog(scope, 'purposes', {
        sourceMachineId: 'machine-1',
      });
      open();
      await vi.waitFor(() =>
        expect(
          getConnectedAccountCatalogValue(scope, 'purposes'),
        ).toMatchObject({ status: 'ready', revision: 1 }),
      );
      await settle();
      expect(reads.purposes).toBe(1);
    } finally {
      open();
      releaseSelectedMachine?.();
      releaseGeneric();
    }
  });

  it('reads the new revision when the purposes row changes while a selected Machine is joining', async () => {
    const { reads, scope, hold, revisePurposes } = await restoreAccount(
      'catalog-source-observers-invalidation',
    );
    const open = hold();
    const releaseGeneric = observeConnectedAccountCatalog(scope, 'purposes');
    let releaseSelectedMachine: (() => void) | undefined;
    try {
      await vi.waitFor(() => expect(reads.purposes).toBe(1));
      releaseSelectedMachine = observeConnectedAccountCatalog(scope, 'purposes', {
        sourceMachineId: 'machine-1',
      });
      revisePurposes();
      open();
      await vi.waitFor(() =>
        expect(
          getConnectedAccountCatalogValue(scope, 'purposes'),
        ).toMatchObject({ status: 'ready', revision: 2 }),
      );
      await settle();
      expect(reads.purposes).toBe(2);
    } finally {
      open();
      releaseSelectedMachine?.();
      releaseGeneric();
    }
  });

  it('discards the held row when the Account retires before a selected Machine can use it', async () => {
    const { reads, scope, hold } = await restoreAccount(
      'catalog-source-observers-retired',
    );
    const open = hold();
    const releaseGeneric = observeConnectedAccountCatalog(scope, 'purposes');
    let releaseSelectedMachine: (() => void) | undefined;
    try {
      await vi.waitFor(() => expect(reads.purposes).toBe(1));
      releaseSelectedMachine = observeConnectedAccountCatalog(scope, 'purposes', {
        sourceMachineId: 'machine-1',
      });
      retireActiveServerAccountScopeLifetime();
      open();
      await settle();
      expect(getConnectedAccountCatalogValue(scope, 'purposes')).toMatchObject({
        status: 'loading',
        revision: 'absent',
      });
      expect(reads.purposes).toBe(1);
    } finally {
      open();
      releaseSelectedMachine?.();
      releaseGeneric();
    }
  });

  it.each([
    { scenario: 'activates an absent row after late Machine selection', id: 'late', machineIds: ['machine-1'], publication: 'ready' },
    { scenario: 'activates an absent row using the new Machine after selection changes', id: 'switch', machineIds: ['machine-1', 'machine-2'], publication: 'ready' },
    { scenario: 'activates an absent row using the new Settings after a wake', id: 'wake', machineIds: ['machine-1'], publication: 'ready' },
    { scenario: 'keeps the selected Machine refusal after a Settings wake without another GET', id: 'wake-refused', machineIds: ['machine-1'], publication: 'unavailable' },
  ])('$scenario', async ({ id, machineIds, publication }) => {
      const accountId = `catalog-source-observers-absent-${id}`;
      const selectedMachine = machineIds[machineIds.length - 1];
      const settingsWake = id === 'wake' || id === 'wake-refused';
      const sourceAgentId = publication === 'unavailable' ? 'retired-agent' : 'codex';
      const http = createHomeHubArtifactHttpBoundary(accountId);
      const firstRead = createDeferred<void>();
      const releaseFirstRead = createDeferred<void>();
      const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
      const identity = { pluginId: service.pluginId, localId: 'codex' };
      const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, installedPackagesById: {},
        agentsById: { codex: { id: 'codex', title: 'Codex', identity,
          connectedAccounts: [{ purpose: 'primary', service, credentialKinds: ['oauth'] }],
          capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } },
        actionsById: {}, familiesById: {}, resourcesById: {}, settingsById: {}, diagnostics: [] });
      let raw: Record<string, unknown> = { connectedServicesDefaultAuthByAgentIdV1: { v: 1,
        bindingsByAgentId: { [sourceAgentId]: { v: 1, bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
        } } } } };
      let settingsVersion = 7;
      let rowReads = 0;
      const socketUpdates = new Set<(update: unknown) => void>();
      const mutations: Array<ReturnType<typeof ConnectedAccountCatalogRowMutationV1Schema.parse>> = [];
      const projections: unknown[] = [];
      const restored = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`,
        accountId,
        configureSocket: socket => {
          socketUpdates.add(update => {
            for (const listener of socket.listenersAny()) listener('update', update);
            for (const listener of socket.listeners('update')) listener(update);
          });
          configureConnectedServerSocketBoundary(socket);
          socket.emitWithAck = vi.fn(async (event, payload) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            projections.push(payload);
            return { ok: true, result: { protocolVersion: 1, projection } };
          });
        },
        request: async (input, init) => {
          const path = new URL(String(input)).pathname;
          if (path === '/v2/account/settings') {
            if (init?.method !== 'POST') return Response.json({ version: settingsVersion, content: { t: 'plain', v: raw } });
            const mutation = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
            if (mutation.content?.t !== 'plain') throw new Error('Expected plain Settings cleanup');
            raw = mutation.content.v;
            return Response.json({ success: true, version: ++settingsVersion });
          }
          if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion }));
          if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
          if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
            id => createPlainMachineRowFixture({ id, accountId }));
          if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
          if (path !== PURPOSES_ROW) return http.request(input, init);
          if (init?.method === 'POST') {
            const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
            if (mutation.sourceSettingsVersion !== settingsVersion) return Response.json({ status: 'settings-conflict', revision: settingsVersion });
            mutations.push(mutation);
            return Response.json({ status: 'updated', revision: 1, cursor: 1 });
          }
          rowReads++;
          const row = mutations[0];
          firstRead.resolve();
          await releaseFirstRead.promise;
          return Response.json(row ? { status: 'present', revision: 1, content: row.content } : { status: 'absent' });
        },
      });
      const { storage } = await import('@/sync/domains/state/storageStore');
      const scope = { serverId: restored.serverId, accountId };
      storage.setState({ machineListByServerId: { [scope.serverId]: machineIds.map(id => createMachineFixture({ id, active: true, activeAt: Date.now() })) } });
      const releases = [observeConnectedAccountCatalog(scope, 'purposes')];
      try {
        await firstRead.promise;
        expect(rowReads).toBe(1);
        let releaseSelectedMachine: (() => void) | undefined;
        for (const sourceMachineId of machineIds) {
          releaseSelectedMachine?.();
          releaseSelectedMachine = observeConnectedAccountCatalog(scope, 'purposes', { sourceMachineId });
          releases.push(releaseSelectedMachine);
        }
        if (settingsWake) {
          settingsVersion++;
          raw = { ...raw, analyticsOptOut: true };
          const update = UpdateContainerSchema.parse({ id: 'settings-wake', seq: settingsVersion, createdAt: settingsVersion,
            body: { t: 'update-account', id: accountId, settingsV2: { content: { t: 'plain', v: raw }, version: settingsVersion } } });
          expect(socketUpdates.size).toBeGreaterThan(0);
          for (const deliver of socketUpdates) deliver(update);
          await vi.waitFor(() => expect(readRetainedAccountSettingsRawSnapshot(scope)).toMatchObject({ version: 8, raw }));
          publishHomeAccountChange(scope.serverId, ['self'], { changeKinds: ['account'] });
        }
        releaseFirstRead.resolve();
        await vi.waitFor(() => {
          expect(projections).toEqual([expect.objectContaining({
            method: `${selectedMachine}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`,
          })]);
          expect(getConnectedAccountCatalogValue(scope, 'purposes')).toMatchObject(publication === 'ready' ? {
            status: 'ready',
            revision: 1,
            value: { bindings: [{ purpose: { consumer: identity, purpose: 'primary' },
              target: { kind: 'account', account: { service, accountId: 'work' } } }] },
          } : { status: 'unavailable', reason: 'authority-not-confirmed' });
        });
        await settle();
        expect(mutations).toEqual(publication === 'ready'
          ? [expect.objectContaining({ expectedRevision: 'absent', sourceSettingsVersion: settingsWake ? 8 : 7 })]
          : []);
        expect(rowReads).toBe(2);
      } finally {
        releaseFirstRead.resolve();
        for (const release of releases.reverse()) release();
        await restored.dispose();
      }
    },
  );

  it('reads the catalog once when two surfaces observe it for the same selected Machine', async () => {
    const { reads, scope, hold } = await restoreAccount(
      'catalog-source-observers-same',
    );
    const open = hold();
    const releaseA = observeConnectedAccountCatalog(scope, 'purposes', {
      sourceMachineId: 'machine-1',
    });
    const releaseB = observeConnectedAccountCatalog(scope, 'purposes', {
      sourceMachineId: 'machine-1',
    });
    try {
      open();
      await vi.waitFor(() =>
        expect(
          getConnectedAccountCatalogValue(scope, 'purposes'),
        ).toMatchObject({ status: 'ready' }),
      );
      await settle();
      expect(reads.purposes).toBe(1);
    } finally {
      releaseA();
      releaseB();
    }
  });

  it('reads once when a second observer selects a different Machine before the first acquisition', async () => {
    const { reads, scope, hold } = await restoreAccount(
      'catalog-source-observers-changed',
    );
    const open = hold();
    const releaseA = observeConnectedAccountCatalog(scope, 'purposes', {
      sourceMachineId: 'machine-1',
    });
    const releaseB = observeConnectedAccountCatalog(scope, 'purposes', {
      sourceMachineId: 'machine-2',
    });
    try {
      open();
      await vi.waitFor(() => expect(reads.purposes).toBe(1));
      await vi.waitFor(() =>
        expect(
          getConnectedAccountCatalogValue(scope, 'purposes'),
        ).toMatchObject({ status: 'ready' }),
      );
      await settle();
      expect(reads.purposes).toBe(1);
    } finally {
      releaseA();
      releaseB();
    }
  });
});
