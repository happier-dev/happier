import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerRootedFilesystemRpcHandlers } from './registerRootedFilesystemRpcHandlers';
import { registerFilesystemMutationActionHandlers, type FilesystemMutationActionIngress } from './pathMutationHandlers';
import { createDirectoryRpcActionExecutor, type DirectoryHandlerDeps } from './directoryExecution';

export { createDirectoryRpcActionExecutor } from './directoryExecution';

export function registerDirectoryHandlers(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: DirectoryHandlerDeps & FilesystemMutationActionIngress,
): void {
  registerFilesystemMutationActionHandlers(rpcHandlerManager, deps, ['daemon.filesystem.createDirectory']);

  registerRootedFilesystemRpcHandlers({
    rpcHandlerManager,
    workingDirectory: deps.workingDirectory,
    actionExecutor: deps.actionExecutor,
    incumbentExecutor: createDirectoryRpcActionExecutor(deps),
    actionIds: ['daemon.filesystem.listDirectory', 'daemon.filesystem.getDirectoryTree'],
  });
}
