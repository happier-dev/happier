import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';
import { PET_DAEMON_RPC_METHODS } from '@happier-dev/protocol';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import { refreshServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';

type FeatureServer = Readonly<{
  url: string;
  requestCount: () => number;
  setCompanionEnabled: (enabled: boolean) => void;
  close: () => Promise<void>;
}>;

function isAddressInfo(address: string | AddressInfo | null): address is AddressInfo {
  return typeof address === 'object' && address !== null;
}

async function startFeatureServer(companionEnabled: boolean): Promise<FeatureServer> {
  let requests = 0;
  const server: Server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/v1/features') {
      response.writeHead(404).end();
      return;
    }

    requests++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      features: {
        pets: {
          companion: { enabled: companionEnabled },
        },
      },
      capabilities: {},
    }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!isAddressInfo(address)) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    throw new Error('expected test feature server to listen on a TCP port');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    requestCount: () => requests,
    setCompanionEnabled: enabled => { companionEnabled = enabled; },
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

describe('petCompanionFeatureGate', () => {
  it('uses each published Home decision across repeated RPCs without fetching features', async () => {
    const server = await startFeatureServer(true);
    const release = publishServerHttpRuntimeOrigin(server.url, 'iroh');
    try {
      const { registerPetRpcHandlers } = await import('./registerPetRpcHandlers');
      const features = createServerFeaturesSnapshotStore({
        fetchSnapshot: () => refreshServerFeaturesSnapshot({ serverUrl: server.url }),
      });
      const rpcHandlerManager = createRpcHandlerManager({
        scopePrefix: 'machine', encryptionKey: new Uint8Array(32), encryptionVariant: 'dataKey', encryptionMode: 'plain',
      });
      const params = { rpcHandlerManager, readServerFeaturesSnapshot: features.getSnapshot };
      registerPetRpcHandlers(params);
      // A malformed validation request makes crossing the feature gate observable without disk access.
      const invoke = (method: string = PET_DAEMON_RPC_METHODS.VALIDATE_PACKAGE) =>
        rpcHandlerManager.invokeLocal(method, {});
      const errors = [];
      const counts = [];
      errors.push(await invoke());
      counts.push(server.requestCount());
      await features.refresh();
      const requestsAfterPublish = server.requestCount();
      errors.push(await invoke(), await invoke(PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE));
      counts.push(server.requestCount() - requestsAfterPublish);
      server.setCompanionEnabled(false);
      await features.refresh();
      const requestsAfterDisable = server.requestCount();
      errors.push(await invoke());
      counts.push(server.requestCount() - requestsAfterDisable);

      expect(counts).toEqual([0, 0, 0]);
      expect(errors).toMatchObject([
        { errorCode: 'feature_disabled' }, { errorCode: 'invalid_request' },
        { errorCode: 'invalid_request' }, { errorCode: 'feature_disabled' },
      ]);
    } finally {
      release();
      await server.close();
    }
  });
});
