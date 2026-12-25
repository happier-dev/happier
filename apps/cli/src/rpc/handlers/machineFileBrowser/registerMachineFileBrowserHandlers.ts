import type { RpcHandlerRegistrar } from '@/api/rpc/types'

import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers'
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter'
import { MACHINE_FILE_BROWSER_RPC_SCOPES } from '@/rpc/handlers/actionSpecRpcRegistration'
import { createFilesystemEffectRpcRegistrar, type FilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission'
import { createMachineFileBrowserActionExecutor, type MachineFileBrowserExecutionParams } from './machineFileBrowserExecution'

type RegisterMachineFileBrowserHandlersParams = MachineFileBrowserExecutionParams & Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar
  actionExecutor?: RpcActionExecutor
  effectAdmission?: FilesystemEffectAdmission
  /** The Machine an isolated reader works for; the daemon's own requests carry it in their admission. */
  machineId?: string
}>

export function registerMachineFileBrowserHandlers(params: RegisterMachineFileBrowserHandlersParams): void {
  const actionExecutor = params.actionExecutor ?? createMachineFileBrowserActionExecutor(params)

  registerActionSpecRpcHandlers({
    rpcHandlerManager: params.effectAdmission
      ? createFilesystemEffectRpcRegistrar(params.rpcHandlerManager, params.effectAdmission, failure => ({ ok: false, ...failure }))
      : params.rpcHandlerManager,
    actionExecutor,
    scopes: MACHINE_FILE_BROWSER_RPC_SCOPES,
    ...(params.machineId ? { targetMachineId: params.machineId } : {}),
  })
}
