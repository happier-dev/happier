import { readSessionDirectoryKind } from '../../../sessions/metadata/sessionDirectoryV1.js';
import { sessionUsesCloudRuntime } from '../../../sessions/metadata/compat/runtimeDescriptorMetadata.js';
import { SessionDeleteResultSchema } from '../../../sessions/control/contract.js';
import { readSessionStopConfirmationFailure } from './stopConfirmation.js';
import type { AdmittedActionInputById } from '../../actionSpecs.js';
import { ActionExecuteResultSchema } from '../../actionExecutionResult.js';
import { sessionDeleteStopChild } from '../../specs/session/state.js';
import { completeActionResult } from '../resultProjection.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';

/** Only recorded managed files warrant an offline deletion disclosure. Home refusals pass through. */
export function completeOfflineSessionDelete(result: ActionExecuteResult, machineId: string, metadata: unknown): ActionExecuteResult {
  if (!result.ok || readSessionDirectoryKind(metadata) !== 'managed') return result;
  return { ...result, result: { ...SessionDeleteResultSchema.parse(result.result), filesNotRemoved: { machineId } } };
}

/** Native cleanup retains the extant Session; Home authorizes its final deletion. */
export async function executeSessionDelete(params: Readonly<{
  input: AdmittedActionInputById['session.delete'];
  context: ActionExecutorContext;
  deps: Pick<ActionExecutorDeps, 'homeDomainAction' | 'detachedSessionDelete' | 'sessionDelete'>;
  isDeferredApprovalResult(result: ActionExecuteResult): boolean;
}>): Promise<ActionExecuteResult> {
  const { input, context, deps } = params;
  if ('runId' in input) {
    if (!deps.detachedSessionDelete) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.delete' };
    return completeActionResult(await deps.detachedSessionDelete({ input, context }));
  }
  const home = deps.homeDomainAction;
  if (!home) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.delete' };
  const deleteFromHome: Parameters<NonNullable<ActionExecutorDeps['sessionDelete']>>[0]['deleteFromHome'] = async (beforeDelete, sessionMetadata) => {
    const remove = async (): Promise<ActionExecuteResult> => {
      const prepared = await beforeDelete?.();
      if (prepared && !prepared.ok) return prepared;
      if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      const result = completeActionResult(await home({ actionId: 'session.delete', input, context,
        ...(context.signal ? { signal: context.signal } : {}) }));
      return !result.ok && result.errorCode === 'session_absent' ? { ok: true, result: { success: true } } : result;
    };
    const initial = await remove();
    if (initial.ok || initial.errorCode !== 'session_active') return initial;
    if (!context.hostReviewedChild) return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
    const stopIntent = sessionUsesCloudRuntime(sessionMetadata) ? 'lifecycle_control' : 'explicit_stop';
    const stopped = await context.hostReviewedChild.invoke(sessionDeleteStopChild(input.sessionId, stopIntent));
    if (!stopped.ok || params.isDeferredApprovalResult(stopped)) return stopped;
    if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const stopFailure = readSessionStopConfirmationFailure(input.sessionId, stopped.result);
    if (stopFailure) return stopFailure;
    return await remove();
  };
  if (!deps.sessionDelete) return deleteFromHome();
  const nativeResult = await deps.sessionDelete({ input, context, deleteFromHome });
  const actionResult = ActionExecuteResultSchema.safeParse(nativeResult);
  return actionResult.success ? actionResult.data : completeActionResult(nativeResult);
}
