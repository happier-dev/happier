import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import {
  FilesystemCopyInputSchema,
  type FilesystemMutationActionId,
  type FilesystemActionId,
} from '@happier-dev/protocol/actions/filesystemActionFamily';

import { registerActionSpecRpcHandlers } from '../registerActionSpecRpcHandlers';
import { assertFilesystemEffectCurrent } from './accessPolicy/filesystemEffectAdmission';
import type { RpcActionExecutor } from '../_actionDispatchAdapter';
import {
  executeFilesystemMutationAction,
  filesystemMutationFailure,
  filesystemMutationSchema,
  registerFilesystemStatFileHandler,
  type FilesystemMutationDeps,
} from './pathMutationExecution';

export {
  authorizeFilesystemMutationPath,
  executeFilesystemMutationAction,
  isFilesystemMutationRootPath,
  registerFilesystemStatFileHandler,
  type FilesystemMutationDeps,
} from './pathMutationExecution';

export type FilesystemMutationActionIngress = Readonly<{
  actionExecutor?: RpcActionExecutor;
  /** Late binding to the daemon's current full Action admission owner. */
  resolveMutationActionExecutor?: () => RpcActionExecutor<FilesystemActionId> | null;
  mutationMachineId?: string;
}>;

const unavailableMutationExecutor: RpcActionExecutor = {
  async execute() {
    return { ok: false, errorCode: 'filesystem_action_owner_unavailable', error: 'The current filesystem Action owner is unavailable' };
  },
};

const forbiddenRawMutationExecutor: RpcActionExecutor = {
  async execute() {
    return { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: RPC_ERROR_MESSAGES.FORBIDDEN };
  },
};

/** Rooted mutations share one admission route; only predecessor aliases retain incumbent effects. */
export function resolveFilesystemMutationActionExecutor(
  ingress: FilesystemMutationActionIngress,
  request: Readonly<{ actionId: FilesystemActionId; isAlias: boolean; input: unknown;
    ingress?: Pick<RpcHandlerContext, 'callerAuthority' | 'sessionActionOrigin' | 'localActionContext'> }>,
  incumbentExecutor: RpcActionExecutor,
): RpcActionExecutor<FilesystemActionId> {
  const data = request.input && typeof request.input === 'object' && !Array.isArray(request.input)
    ? request.input as Record<string, unknown> : null;
  if (request.isAlias && request.actionId !== 'daemon.filesystem.copy' && data
    && data.kind !== 'targeted_action_rpc' && !Object.hasOwn(data, 'rootPath')) {
    if (request.ingress?.callerAuthority === 'account_automation' || request.ingress?.sessionActionOrigin
      || request.ingress?.localActionContext?.authority === 'account_automation') return forbiddenRawMutationExecutor;
    return incumbentExecutor;
  }
  return (ingress.resolveMutationActionExecutor ? ingress.resolveMutationActionExecutor() : ingress.actionExecutor)
    ?? unavailableMutationExecutor;
}

export function registerFilesystemMutationActionHandlers(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: FilesystemMutationDeps & FilesystemMutationActionIngress,
  actionIds: readonly FilesystemMutationActionId[],
): void {
  const incumbentExecutor: RpcActionExecutor = {
    async execute(actionId, input, context) {
      const mutationId = actionIds.find((id) => id === actionId);
      if (!mutationId) {
        return { ok: false, errorCode: 'unsupported_action', error: `Unsupported action: ${actionId}` };
      }
      return { ok: true, result: await executeFilesystemMutationAction({ ...deps, actionId: mutationId, input,
        signal: context?.signal, assertCurrentAuthority: () => assertFilesystemEffectCurrent(context), incumbentPolicyScope: true }) };
    },
  };
  registerActionSpecRpcHandlers<FilesystemMutationActionId>({
    rpcHandlerManager, actionIds,
    ...(deps.mutationMachineId ? { targetMachineId: deps.mutationMachineId, defaultMachineTarget: true } : {}),
    resolveActionExecutor: request => resolveFilesystemMutationActionExecutor(deps, request, incumbentExecutor),
    mapRequestForMethod: ({ actionId, input, isAlias }) => {
      const mutationId = actionIds.find((id) => id === actionId);
      if (!mutationId) return { accepted: false, response: filesystemMutationFailure('Unsupported filesystem mutation', 'unsupported_action') };
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return { accepted: false, response: filesystemMutationFailure('Invalid filesystem mutation input', 'invalid_input') };
      }
      const data = input as Record<string, unknown>;
      if (data.kind === 'targeted_action_rpc') return { accepted: true, input };
      // Only incumbent aliases translate historical omitted roots/choices.
      // Primary semantic methods never acquire a root from daemon defaults.
      const incumbentPolicyScope = isAlias && !Object.hasOwn(data, 'rootPath') && actionId !== 'daemon.filesystem.copy';
      const candidate = !incumbentPolicyScope ? data : {
        ...data,
        ...(actionId === 'daemon.filesystem.rename' ? { overwrite: data.overwrite === undefined ? false : data.overwrite } : {}),
        ...(actionId === 'daemon.filesystem.delete' ? { recursive: data.recursive === undefined ? false : data.recursive } : {}),
      };
      const parsed = (mutationId === 'daemon.filesystem.copy' ? FilesystemCopyInputSchema
        : filesystemMutationSchema(mutationId, incumbentPolicyScope)).safeParse(candidate);
      return parsed.success
        ? { accepted: true, input: parsed.data }
        : { accepted: false, response: filesystemMutationFailure('Invalid filesystem mutation input', 'invalid_input') };
    },
  });
}

export function registerPathMutationHandlers(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: FilesystemMutationDeps & FilesystemMutationActionIngress,
): void {
  registerFilesystemStatFileHandler(rpcHandlerManager, deps);

  registerFilesystemMutationActionHandlers(rpcHandlerManager, deps, [
    'daemon.filesystem.rename', 'daemon.filesystem.delete', 'daemon.filesystem.copy',
  ]);
}
