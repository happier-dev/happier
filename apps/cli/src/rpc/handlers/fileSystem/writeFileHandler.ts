import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import type { FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import { registerRootedFilesystemRpcHandlers } from './registerRootedFilesystemRpcHandlers';
import type { RpcActionExecutor } from '../_actionDispatchAdapter';
import type { FilesystemMutationActionIngress } from './pathMutationHandlers';
import { createWriteFileRpcActionExecutor } from './writeFileExecution';

export { writeFileForRpc, type WriteFileRequest, type WriteFileResponse, type WriteFileHandlerDeps } from './writeFileForRpc';
export { createWriteFileRpcActionExecutor } from './writeFileExecution';

export function registerWriteFileHandler(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: Readonly<{
    workingDirectory: string;
    accessPolicy: FilesystemAccessPolicy;
    getAdditionalAllowedWriteDirs: () => ReadonlyArray<string>;
    actionExecutor?: RpcActionExecutor;
  }> & FilesystemMutationActionIngress,
): void {
  registerRootedFilesystemRpcHandlers({
    rpcHandlerManager,
    workingDirectory: deps.workingDirectory,
    actionExecutor: deps.actionExecutor,
    incumbentExecutor: createWriteFileRpcActionExecutor(deps),
    mutationIngress: deps,
    actionIds: ['daemon.filesystem.writeFile'],
  });
}
