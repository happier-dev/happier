import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { isFailureToReachHome, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';

/** The item's public copy could not be prepared. A Home that didn't answer says so with Retry; the content isn't blamed. */
export function alertStorePreparationFailure(error: unknown, retry: () => void): void {
  const recovery = { label: t('common.retry'), onPress: retry };
  if (error instanceof WorkflowActionError) {
    const problem = resolveWorkflowProblemPresentation(error);
    alertActionFailure({
      reason: problem.message, code: error.rawCode, requestId: error.requestId, failureCause: error.failureCause,
      ...(problem.repair === 'retry' ? { recovery } : {}),
    });
    return;
  }
  const failure = parseActionExecuteFailure(error);
  const unreached = isFailureToReachHome(failure ?? {
    errorCode: 'action_failed', error: error instanceof Error ? error.message : '',
    failureCause: { errorClass: error instanceof TypeError ? 'TypeError' : null },
  });
  alertActionFailure({
    reason: resolveActionExecutionErrorMessage(unreached ? failure ?? error : failure,
      t('capabilities.store.community.publish.errors.invalid_payload'), { transportTarget: 'home' }),
    code: failure?.errorCode ?? null, requestId: failure?.requestId, failureCause: failure?.failureCause,
    ...(unreached ? { recovery } : {}),
  });
}
