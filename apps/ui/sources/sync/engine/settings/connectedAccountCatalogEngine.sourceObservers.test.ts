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
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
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

describe('Connected catalog observers', () => {
  it('reads the new revision when the purposes row changes while a read is held', async () => {
    const { reads, scope, hold, revisePurposes } = await restoreAccount(
      'catalog-source-observers-invalidation',
    );
    const open = hold();
    const releaseGeneric = observeConnectedAccountCatalog(scope, 'purposes');
    try {
      await vi.waitFor(() => expect(reads.purposes).toBe(1));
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
      releaseGeneric();
    }
  });

  it('discards the held row when the Account retires before it returns', async () => {
    const { reads, scope, hold } = await restoreAccount(
      'catalog-source-observers-retired',
    );
    const open = hold();
    const releaseGeneric = observeConnectedAccountCatalog(scope, 'purposes');
    try {
      await vi.waitFor(() => expect(reads.purposes).toBe(1));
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
      releaseGeneric();
    }
  });

  it.each([
    { scenario: 'moves the retained defaults without any Machine', id: 'cold', publication: 'ready' },
    { scenario: 'moves the retained defaults from the Settings a wake brought', id: 'wake', publication: 'ready' },
    { scenario: 'keeps defaults for an Agent this app does not know in Settings', id: 'unknown-agent', publication: 'unavailable' },
  ])('$scenario', async ({ id, publication }) => {
      const accountId = `catalog-source-observers-absent-${id}`;
      const settingsWake = id === 'wake';
      const sourceAgentId = publication === 'unavailable' ? 'retired-agent' : 'codex';
      const http = createHomeHubArtifactHttpBoundary(accountId);
      const firstRead = createDeferred<void>();
      const releaseFirstRead = createDeferred<void>();
      const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
      const identity = { pluginId: service.pluginId, localId: 'codex' };
      let raw: Record<string, unknown> = { connectedServicesDefaultAuthByAgentIdV1: { v: 1,
        bindingsByAgentId: { [sourceAgentId]: { v: 1, bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
        } } } } };
      let settingsVersion = 7;
      let rowReads = 0;
      const socketUpdates = new Set<(update: unknown) => void>();
      const mutations: Array<ReturnType<typeof ConnectedAccountCatalogRowMutationV1Schema.parse>> = [];
      const restored = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`,
        accountId,
        configureSocket: socket => {
          socketUpdates.add(update => {
            for (const listener of socket.listenersAny()) listener('update', update);
            for (const listener of socket.listeners('update')) listener(update);
          });
          configureConnectedServerSocketBoundary(socket);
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
      const scope = { serverId: restored.serverId, accountId };
      const releases = [observeConnectedAccountCatalog(scope, 'purposes')];
      try {
        await firstRead.promise;
        expect(rowReads).toBe(1);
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
      } finally {
        releaseFirstRead.resolve();
        for (const release of releases.reverse()) release();
        await restored.dispose();
      }
    },
  );

  it('reads the catalog once when two surfaces observe it', async () => {
    const { reads, scope, hold } = await restoreAccount(
      'catalog-source-observers-same',
    );
    const open = hold();
    const releaseA = observeConnectedAccountCatalog(scope, 'purposes');
    const releaseB = observeConnectedAccountCatalog(scope, 'purposes');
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
});
