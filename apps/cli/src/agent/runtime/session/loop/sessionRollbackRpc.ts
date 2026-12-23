import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { createSessionLifecycleRpcActionExecutor } from '@/rpc/handlers/sessionLifecycleActionExecutor';
import { dispatchActionFromRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { projectActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildSessionRunnerUnavailableRefusal, RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { CheckpointCodeRollbackActionRequestSchema } from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';
import { SessionCheckpointRequestV1Schema, SessionRestoreRequestV1Schema } from '@happier-dev/protocol/sessions/control/checkpoints/v1';
import type { CheckpointCodeRollbackRequest, CheckpointCodeRollbackResult, SessionCheckpointRequestV1, SessionCheckpointResultV1, SessionRollbackRpcParams, SessionRollbackRpcResult, SessionRestoreRequestV1, SessionRestoreResultV1 } from '@happier-dev/protocol';
import { SessionRollbackRpcParamsSchema } from '@happier-dev/protocol/sessions/rollback';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

export type SessionRollbackRuntimeFacet = Readonly<{
  /** False while the runner has registered its methods but its Agent runtime is not up yet. */
  runtimeBound?: boolean;
  rollbackConversation?: (request: SessionRollbackRpcParams) => Promise<SessionRollbackRpcResult>;
  checkpointCodeRollback?: (request: CheckpointCodeRollbackRequest) => Promise<CheckpointCodeRollbackResult>;
  sessionCheckpoint?: (request: SessionCheckpointRequestV1) => Promise<SessionCheckpointResultV1>;
  sessionRestore?: (request: SessionRestoreRequestV1) => Promise<SessionRestoreResultV1>;
}>;

export function resolveSessionRollbackRuntimeFacet(runtime: unknown): SessionRollbackRuntimeFacet | null {
  if (!runtime || typeof runtime !== 'object') {
    return null;
  }
  const candidate = runtime as Partial<SessionRollbackRuntimeFacet>;
  const resolved: SessionRollbackRuntimeFacet = {
    ...(typeof candidate.rollbackConversation === 'function'
      ? { rollbackConversation: candidate.rollbackConversation.bind(runtime) }
      : {}),
    ...(typeof candidate.sessionCheckpoint === 'function'
      ? { sessionCheckpoint: candidate.sessionCheckpoint.bind(runtime) }
      : {}),
    ...(typeof candidate.sessionRestore === 'function'
      ? { sessionRestore: candidate.sessionRestore.bind(runtime) }
      : {}),
  };
  return Object.keys(resolved).length > 0 ? resolved : null;
}

/** A runner without its runtime asks for another try; a bound runtime without the method does not offer it. */
function rewindMethodUnavailable(
  facet: SessionRollbackRuntimeFacet | null,
  operation: 'rewind this conversation' | 'create a checkpoint' | 'restore a checkpoint',
) {
  const refusal = facet === null || facet.runtimeBound === false ? buildSessionRunnerUnavailableRefusal()
    : { error: `This Agent cannot ${operation}.`, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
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
            const { error: errorMessage, ...refusal } = rewindMethodUnavailable(runtimeFacet, 'rewind this conversation');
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

  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_CHECKPOINT, async (raw: unknown, context) => {
    const parsed = SessionCheckpointRequestV1Schema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: 'invalid_request',
        error: 'invalid_request',
      } satisfies SessionCheckpointResultV1;
    }
    const dispatched = await dispatchActionFromRpc({
      actionId: 'session.checkpoint',
      input: parsed.data,
      callerAuthority: context?.callerAuthority ?? 'account_automation',
      ...(context?.localActionContext ? { localActionContext: context.localActionContext } : {}),
      executor: createSessionLifecycleRpcActionExecutor({
        'session.checkpoint': async (request: unknown) => {
          const runtimeFacet = resolveRuntimeFacet();
          if (!runtimeFacet?.sessionCheckpoint) {
            return rewindMethodUnavailable(runtimeFacet, 'create a checkpoint') satisfies ActionExecuteFailure;
          }
          return await runtimeFacet.sessionCheckpoint(request as SessionCheckpointRequestV1);
        },
      }),
    });
    if (!dispatched.ok) {
      return projectActionExecuteFailure(dispatched);
    }
    return dispatched.result as SessionCheckpointResultV1;
  });

  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_RESTORE, async (raw: unknown, context) => {
    const parsed = SessionRestoreRequestV1Schema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: 'invalid_request',
        error: 'invalid_request',
      } satisfies SessionRestoreResultV1;
    }
    const dispatched = await dispatchActionFromRpc({
      actionId: 'session.restore',
      input: parsed.data,
      callerAuthority: context?.callerAuthority ?? 'account_automation',
      ...(context?.localActionContext ? { localActionContext: context.localActionContext } : {}),
      executor: createSessionLifecycleRpcActionExecutor({
        'session.restore': async (request: unknown) => {
          const runtimeFacet = resolveRuntimeFacet();
          if (!runtimeFacet?.sessionRestore) {
            return rewindMethodUnavailable(runtimeFacet, 'restore a checkpoint') satisfies ActionExecuteFailure;
          }
          return await runtimeFacet.sessionRestore(request as SessionRestoreRequestV1);
        },
      }),
    });
    if (!dispatched.ok) {
      return projectActionExecuteFailure(dispatched);
    }
    return dispatched.result as SessionRestoreResultV1;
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
