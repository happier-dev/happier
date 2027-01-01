import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { isFailureOfHomeItself, isFailureToReachHome, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isExplicitlyRetryableError, readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { HappyError } from '@/utils/errors/errors';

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
  const homeFailed = failure ? isFailureToReachHome(failure) || isFailureOfHomeItself(failure)
    : isExplicitlyRetryableError(error) || readServerUnreachableFetchCode(error) !== null;
  alertActionFailure({
    reason: homeFailed ? t('workflows.readState.storageBody')
      : resolveActionExecutionErrorMessage(failure, t('capabilities.store.community.publish.errors.invalid_payload'), { transportTarget: 'home' }),
    code: failure?.errorCode ?? (error instanceof HappyError ? error.code : null) ?? null,
    requestId: failure?.requestId, failureCause: failure?.failureCause,
    ...(homeFailed ? { recovery } : {}),
  });
}
