import type { ActionExecuteFailure } from '../actionExecutionResult.js';
import { readRpcErrorCode } from '../../rpc/errorIdentity.js';
import { normalizeActionExecutorThrownError } from '../executor/resultProjection.js';
import { ActionOperationFailureV1Schema, type ActionOperationFailureV1 } from './v1.js';

/** Retain the Action owner's safe diagnostic without serializing the exception. */
export function projectActionOperationFailure(error: unknown, fallback: string, phase?: string): ActionExecuteFailure & ActionOperationFailureV1 {
  const errorCode = readRpcErrorCode(error)
    ?? (error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : fallback);
  const projected = normalizeActionExecutorThrownError(error, phase);
  const evidence = {
    ...(projected.requestId === undefined ? {} : { requestId: projected.requestId }),
    ...(projected.effectAttempted === undefined ? {} : { effectAttempted: projected.effectAttempted }),
  };
  const diagnostic = ActionOperationFailureV1Schema.safeParse({ errorCode, error: projected.error,
    ...evidence, failureCause: projected.failureCause, ...(projected.details === undefined ? {} : { details: projected.details }) });
  return { ok: false, ...(diagnostic.success ? diagnostic.data : { errorCode, failureCause: projected.failureCause,
    ...evidence,
    error: errorCode === 'workspace_sync_prepare_failed' ? 'Workspace preparation failed; the diagnostic exceeds the operation error format' : errorCode }) };
}
