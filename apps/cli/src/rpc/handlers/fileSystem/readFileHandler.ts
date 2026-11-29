import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import type { FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import { createFilesystemEffectRpcRegistrar, type FilesystemEffectAdmission } from './accessPolicy/filesystemEffectAdmission';
import type { ExactAllowedReadFile } from './accessPolicy/exactAllowedReadFile';
import { registerRootedFilesystemRpcHandlers } from './registerRootedFilesystemRpcHandlers';
import type { RpcActionExecutor } from '../_actionDispatchAdapter';
import { createReadFileRpcActionExecutor } from './readFileExecution';

export { createReadFileRpcActionExecutor, readNativeMemberTranscript } from './readFileExecution';

export function registerReadFileHandler(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: Readonly<{
    workingDirectory: string;
    accessPolicy: FilesystemAccessPolicy;
    getAdditionalAllowedReadDirs: () => ReadonlyArray<string>;
    getAdditionalAllowedReadFiles?: () => ReadonlyArray<ExactAllowedReadFile>;
    effectAdmission?: FilesystemEffectAdmission;
    actionExecutor?: RpcActionExecutor;
  }>,
): void {
  registerRootedFilesystemRpcHandlers({
    rpcHandlerManager: deps.effectAdmission
      ? createFilesystemEffectRpcRegistrar(rpcHandlerManager, deps.effectAdmission)
      : rpcHandlerManager,
    workingDirectory: deps.workingDirectory,
    actionExecutor: deps.actionExecutor,
    incumbentExecutor: createReadFileRpcActionExecutor(deps),
    actionIds: ['daemon.filesystem.readFile'],
  });
}
