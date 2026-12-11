import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Runtime consumers below are static imports; install their transport boundary before evaluation.
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);

import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { disconnectActiveServerConnection } from '@/sync/runtime/orchestration/connectionManager';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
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
        await gate;
        return Response.json({
          status: 'present',
          revision: 1,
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

  it('still re-reads when a second observer selects a different Machine while the first read is in flight', async () => {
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
      await vi.waitFor(() => expect(reads.purposes).toBe(2));
      await vi.waitFor(() =>
        expect(
          getConnectedAccountCatalogValue(scope, 'purposes'),
        ).toMatchObject({ status: 'ready' }),
      );
      await settle();
      expect(reads.purposes).toBe(2);
    } finally {
      releaseA();
      releaseB();
    }
  });
});
