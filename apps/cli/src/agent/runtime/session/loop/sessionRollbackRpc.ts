import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { createSessionLifecycleRpcActionExecutor } from '@/rpc/handlers/sessionLifecycleActionExecutor';
import { dispatchActionFromRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildSessionRunnerUnavailableRefusal, RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { CheckpointCodeRollbackActionRequestSchema } from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';
import type { CheckpointCodeRollbackRequest, CheckpointCodeRollbackResult, SessionRollbackRpcParams, SessionRollbackRpcResult } from '@happier-dev/protocol';
import { SessionRollbackRpcParamsSchema } from '@happier-dev/protocol/sessions/rollback';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

export type SessionRollbackRuntimeFacet = Readonly<{
  /** False while the runner has registered its methods but its Agent runtime is not up yet. */
  runtimeBound?: boolean;
  rollbackConversation?: (request: SessionRollbackRpcParams) => Promise<SessionRollbackRpcResult>;
  checkpointCodeRollback?: (request: CheckpointCodeRollbackRequest) => Promise<CheckpointCodeRollbackResult>;
}>;

export function resolveSessionRollbackRuntimeFacet(runtime: unknown): SessionRollbackRuntimeFacet | null {
  if (!runtime || typeof runtime !== 'object') {
    return null;
  }
  const candidate = runtime as Partial<SessionRollbackRuntimeFacet>;
  return typeof candidate.rollbackConversation === 'function'
    ? { rollbackConversation: candidate.rollbackConversation.bind(runtime) }
    : null;
}

/** A runner without its runtime asks for another try; a bound runtime without the method does not offer it. */
function rewindMethodUnavailable(facet: SessionRollbackRuntimeFacet | null) {
  const refusal = facet === null || facet.runtimeBound === false ? buildSessionRunnerUnavailableRefusal()
    : { error: 'This Agent cannot rewind this conversation.', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
  return { ok: false as const, ...refusal };
}

export function registerSessionRollbackRpcHandler(
  rpcHandlerManager: RpcHandlerRegistrar,
  resolveRuntimeFacet: () => SessionRollbackRuntimeFacet | null,
): void {
  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_ROLLBACK, async (raw: unknown, context) => {
    const parsed = SessionRollbackRpcParamsSchema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, errorCode: 'invalid_request', errorMessage: 'Invalid params' } satisfies SessionRollbackRpcResult;
    }
    const dispatched = await dispatchActionFromRpc({
      actionId: 'session.rollback',
      input: parsed.data,
      callerAuthority: context?.callerAuthority ?? 'account_automation',
      ...(context?.localActionContext ? { localActionContext: context.localActionContext } : {}),
      executor: createSessionLifecycleRpcActionExecutor({
        'session.rollback': async (request: unknown) => {
          const runtimeFacet = resolveRuntimeFacet();
          if (!runtimeFacet?.rollbackConversation) {
            const { error: errorMessage, ...refusal } = rewindMethodUnavailable(runtimeFacet);
            return { ...refusal, errorMessage } satisfies SessionRollbackRpcResult;
          }
          return await runtimeFacet.rollbackConversation(request as SessionRollbackRpcParams);
        },
      }),
    });
    if (!dispatched.ok) {
      return {
        ok: false,
        errorCode: dispatched.errorCode,
        errorMessage: dispatched.error,
      } satisfies SessionRollbackRpcResult;
    }
    return dispatched.result as SessionRollbackRpcResult;
  });

  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_CHECKPOINT_CODE_ROLLBACK, async (raw: unknown, context) => {
    const parsed = CheckpointCodeRollbackActionRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        status: 'unavailable',
        changedPaths: [],
        skippedPaths: [],
        receipts: ['checkpoint.rollback_aborted'],
        diagnostics: ['invalid_request'],
      } satisfies CheckpointCodeRollbackResult;
    }
    const dispatched = await dispatchActionFromRpc({
      actionId: 'session.checkpoint_code_rollback',
      input: parsed.data,
      callerAuthority: context?.callerAuthority ?? 'account_automation',
      ...(context?.localActionContext ? { localActionContext: context.localActionContext } : {}),
      executor: createSessionLifecycleRpcActionExecutor({
        'session.checkpoint_code_rollback': async (request: unknown) => {
          const runtimeFacet = resolveRuntimeFacet();
          if (!runtimeFacet?.checkpointCodeRollback) {
            return {
              status: 'unavailable',
              changedPaths: [],
              skippedPaths: [],
              receipts: ['checkpoint.rollback_aborted'],
              diagnostics: [RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE],
            } satisfies CheckpointCodeRollbackResult;
          }
          return await runtimeFacet.checkpointCodeRollback(request as CheckpointCodeRollbackRequest);
        },
      }),
    });
    if (!dispatched.ok) {
      return {
        status: 'unavailable',
        changedPaths: [],
        skippedPaths: [],
        receipts: ['checkpoint.rollback_aborted'],
        diagnostics: [dispatched.errorCode, dispatched.error],
      } satisfies CheckpointCodeRollbackResult;
    }
    return dispatched.result as CheckpointCodeRollbackResult;
  });
}
