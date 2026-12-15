import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { LOCAL_SERVICES_PREVIEW_ADMISSION_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { DaemonLocalServicePreviewAdmissionResponseV1Schema } from '@happier-dev/protocol/local/services/preview/v1';
import { ApiMachineClient } from '@/api/apiMachine';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext, RpcHandlerMap } from '@/api/rpc/types';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createDaemonMachineRpcRouteAttachmentCache } from './machineRpcRouteAttachments';
import { createLocalServicePreviewRoutes } from './local/services/preview/routes';
import { createLocalServicePreviewRegistry, previewIdForInventoryEntry, registerLocalServicePreview } from './local/services/preview/registry';

describe('inventory Preview machine attachment', () => {
  it.each(['delayed combined', 'combined attached to live client'] as const)(
    'admits the exact inventory Preview after delayed attachment and transport replacement (%s)', async order => {
      const machineId = 'machine-preview-attachment';
      const sessionId = 'session-preview-attachment';
      const accountId = 'account-preview-attachment';
      const inventoryEntryId = 'listener-preview-attachment';
      const previewId = previewIdForInventoryEntry(accountId, machineId, sessionId, inventoryEntryId);
      const server = createServer((_request, reply) => reply.end('preview attachment'));
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const clients: ApiMachineClient[] = [];
      const owner = createManagedServicesOwner({
        processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
        dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
      });
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing native listener');
        const target = { kind: 'inventory_entry' as const, inventoryEntryId, machineId, sessionId };
        const registry = createLocalServicePreviewRegistry();
        const registered = registerLocalServicePreview(registry, {
          previewId, machineId, sessionId, inventoryEntryId,
          owner: { kind: 'session', id: sessionId },
          target: { scheme: 'http', host: '127.0.0.1', port: address.port },
          initialPath: { pathname: '/', search: '' }, originMode: 'host',
          display: { title: 'Preview attachment', addressLabel: `localhost:${address.port}` },
        }, { isCurrent: () => server.listening });
        if (!registered.ok) throw new Error(registered.reasonCode);
        const preview = createLocalServicePreviewRoutes({ machineId, accountId, registry });
        const combined = { machineId, serverId: 'home-preview-attachment',
          projectManagedServices: owner, localServicesPreview: preview };
        let active: ApiMachineClient | null = null;
        const cache = createDaemonMachineRpcRouteAttachmentCache({ getApiMachineForSessions: () => active });
        const publishRoutes = () => {
          cache.attachLocalServicesRoutes(combined);
        };
        if (order === 'delayed combined') publishRoutes();

        const attach = () => {
          const client = new ApiMachineClient('fixture-token', { id: machineId, encryptionMode: 'plain',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
          clients.push(client);
          active = client;
          cache.attachApiMachineForSessions(client);
          if (order === 'combined attached to live client' && clients.length === 1) publishRoutes();
          const manager: unknown = Reflect.get(client, 'rpcHandlerManager');
          if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing Machine RPC owner');
          // Substitute only the server-to-daemon RPC ingress. Attachment, ApiMachine
          // registration, admission reader and occurrence registry remain real.
          const handlers = Reflect.get(manager, 'handlers') as RpcHandlerMap;
          const handler = handlers.get(`${machineId}:${RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_ADMISSION}`);
          if (!handler) throw new Error('Missing Preview admission receiver');
          return (selected = target, actorAccountId = accountId) => {
            const context: RpcHandlerContext = {
              signal: new AbortController().signal,
              authorization: LOCAL_SERVICES_PREVIEW_ADMISSION_SERVER_ORIGIN,
              machineAdmission: { machineId, actorAccountId, custodianAccountId: accountId,
                installationId: 'installation-preview-attachment', role: 'manage', encryptionMode: 'plain' },
              verifyMachineAdmissionCurrent: async () => true,
            };
            return handler({ v: 1, kind: 'read', target: selected }, context)
              .then((result: unknown) => DaemonLocalServicePreviewAdmissionResponseV1Schema.parse(result));
          };
        };
        for (const phase of ['initial', 'replacement']) {
          const read = attach();
          expect(await read(), phase).toMatchObject({ kind: 'admitted', instanceId: previewId,
            serviceTarget: target, starterAccountId: accountId, endpoint: registered.resource.target });
          expect(await read({ ...target, sessionId: 'other-session' }), phase)
            .toMatchObject({ kind: 'refused', reasonCode: 'service_unavailable' });
          expect(await read(target, 'other-account'), phase)
            .toMatchObject({ kind: 'refused', reasonCode: 'service_unavailable' });
        }
        const read = attach();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        expect(await read()).toMatchObject({ kind: 'refused', reasonCode: 'service_unavailable' });
      } finally {
        for (const client of clients) client.shutdown();
        await owner.dispose();
        if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    },
  );
});
