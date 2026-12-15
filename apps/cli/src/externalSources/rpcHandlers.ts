import { configuration } from '@/configuration';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import {
  EXTERNAL_SOURCES_RPC_METHODS,
  ExternalSourcesSnapshotRequestV1Schema,
} from '@happier-dev/protocol';

import { defaultExternalSourcesRoot, ExternalSourcesService, type ExternalSourcesServiceDeps } from './service';

export function registerExternalSourcesRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  root?: string;
  deps?: ExternalSourcesServiceDeps;
}>): ExternalSourcesService {
  const root = params.root
    ?? process.env.HAPPIER_EXTERNAL_SOURCES_ROOT
    ?? defaultExternalSourcesRoot(configuration.happyHomeDir);
  const service = new ExternalSourcesService(root, params.deps);
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, async (raw: unknown) => {
    if (!ExternalSourcesSnapshotRequestV1Schema.safeParse(raw ?? {}).success) {
      return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    }
    return await service.getSnapshot();
  });
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, async (raw: unknown) => (
    await service.openSession(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, async (raw: unknown) => (
    await service.markRead(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.MANUAL_END, async (raw: unknown) => (
    await service.manualEnd(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.CLEAR_MANUAL_END, async (raw: unknown) => (
    await service.clearManualEnd(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS, async () => (
    await service.getDiagnostics()
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS, async () => (
    await service.listBackups()
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP, async (raw: unknown) => (
    await service.restoreBackup(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, async (raw: unknown) => (
    await service.saveNotifications(raw)
  ));
  return service;
}
