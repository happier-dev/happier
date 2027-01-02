import { SessionCreationTargetPreparationRequestV1Schema, needsSessionCreationDirectoryApprovalPreflightV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import type { SessionCreationTargetPreparationResultV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRpcCallError, readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { projectAgentIsolationLaunchRefusal } from '@/daemon/agentIsolation/agentIsolationLaunchRefusal';
import { createFilesystemEffectRpcRegistrar, type FilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';

import { prepareSessionCreationTarget } from './prepareSessionCreationTarget';
import type { DirectoryPreflightRefusal } from './directoryPreflightDiagnostic';

type PrepareSessionCreationTarget = typeof prepareSessionCreationTarget;

type TargetPreparationRpcInput = Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  prepare?: PrepareSessionCreationTarget;
  readMachineMetadataSnapshot?: Parameters<PrepareSessionCreationTarget>[0]['readMachineMetadataSnapshot'];
  onDirectoryPreflightRefused?: (diagnostic: DirectoryPreflightRefusal) => void;
}>;

function createPreparationHandler(input: TargetPreparationRpcInput, readOnly: boolean) {
  const prepare = input.prepare ?? prepareSessionCreationTarget;
  return async (rawRequest: unknown, context: RpcHandlerContext | undefined): Promise<SessionCreationTargetPreparationResultV1> => {
    if (!context) {
      throw new Error('Session creation target preparation requires an RPC cancellation context');
    }
    const request = SessionCreationTargetPreparationRequestV1Schema.parse(rawRequest);
    // This method is read-only for every caller. The original materializing
    // method keeps its custodian-only admission, including on older guests.
    if (readOnly && !needsSessionCreationDirectoryApprovalPreflightV1(request)) {
      throw createRpcCallError({ error: 'Directory preflight is read-only', errorCode: RPC_ERROR_CODES.FORBIDDEN });
    }
    return await prepare({ request, signal: context.signal,
      ...(input.readMachineMetadataSnapshot ? { readMachineMetadataSnapshot: input.readMachineMetadataSnapshot } : {}),
      ...(input.onDirectoryPreflightRefused ? { onDirectoryPreflightRefused: input.onDirectoryPreflightRefused } : {}) });
  };
}

/** The native filesystem worker registers only the already-admitted read. */
export function registerSessionCreationDirectoryPreflightRpc(input: TargetPreparationRpcInput): void {
  input.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
    createPreparationHandler(input, true));
}

/** Requester preparation for the native folder read runs in the filesystem
 * admission, outside the preparation handler. Its isolation refusal settles as
 * a typed preparation result so the caller keeps the reason and Security
 * remedy; a PluginError RPC reply carries only its code. */
function settleAgentIsolationRefusal(registrar: RpcHandlerRegistrar): RpcHandlerRegistrar {
  return { registerHandler(method, handler) {
    registrar.registerHandler(method, async (request, context) => {
      try { return await handler(request, context); } catch (error) {
        const launchError = projectAgentIsolationLaunchRefusal(error);
        if (!launchError) throw error;
        return { ok: false, code: 'agent_isolation_unavailable', launchError } satisfies SessionCreationTargetPreparationResultV1;
      }
    });
  } };
}

export function registerSessionCreationTargetPreparationRpc(input: TargetPreparationRpcInput & Readonly<{
  directoryPreflightAdmission?: FilesystemEffectAdmission;
  isDaemonShuttingDown?: () => boolean;
}>): void {
  input.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE,
    createPreparationHandler(input, false));
  const readOnly: RpcHandlerRegistrar = { registerHandler(method, handler) {
    input.rpcHandlerManager.registerHandler(method, async (request, context) => {
      const offline = { error: 'The daemon is shutting down.', errorCode: 'machine_offline', effectAttempted: false } as const;
      const custodyCode = 'filesystem_identity_custody_unavailable';
      // Final shutdown can retire filesystem custody while Enrolled or native
      // admission is opening this read. Keep other custody failures intact.
      try {
        const result = await handler(request, context);
        if (result && typeof result === 'object' && 'errorCode' in result
          && result.errorCode === custodyCode && input.isDaemonShuttingDown?.()) return offline;
        return result;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : readRpcErrorCode(error);
        if (code === custodyCode && input.isDaemonShuttingDown?.()) return offline;
        throw error;
      }
    });
  } };
  registerSessionCreationDirectoryPreflightRpc({ ...input,
    rpcHandlerManager: input.directoryPreflightAdmission
      ? createFilesystemEffectRpcRegistrar(settleAgentIsolationRefusal(readOnly), input.directoryPreflightAdmission)
      : readOnly });
}
