import { SCM_OPERATION_ERROR_CODES, ScmCommitCreateResponseSchema } from '@happier-dev/protocol/scm';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { PluginUiActionFailureV1 } from '@happier-dev/protocol/plugins/ui/client';
import { isTeamSeatPendingV1 } from '@happier-dev/protocol/teams';
import { presentDemoUnavailableNotice } from '@/components/ui/surfaces/demoUnavailablePresentation';
import { Modal } from '@/modal';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { readSafeFailureDetails } from '@/utils/errors/actionFailureDetails';
import { presentActionExecutionFailure, type FailurePresentationOptions } from './resolveActionExecutionFailureMessage';

/** UI callbacks preserve typed refusals and distinguish pending approval from completion. */
export function presentActionExecutionResult(result: ActionExecuteResult, actionId?: string): void {
    if (!result.ok) {
        alertActionExecutionFailure(result);
    } else if (isDeferredApprovalResult(result)) {
        Modal.alert(t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description'));
    } else if (isTeamSeatPendingV1(result.result)) {
        Modal.alert(t('teams.billing.requestedTitle'), t('teams.billing.waitsOnSeats'));
    } else if (actionId === 'scm.commit.create') {
        const commit = ScmCommitCreateResponseSchema.safeParse(result.result);
        if (commit.success && !commit.data.success && commit.data.errorCode === SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED) {
            alertActionFailure({ code: commit.data.errorCode, reason: t('errors.scmNothingToCommit') });
        }
    }
}

export function alertActionExecutionFailure(failure: PluginUiActionFailureV1, options?: FailurePresentationOptions & Readonly<{
    fallbackMessage?: string;
    title?: string;
    recovery?: Parameters<typeof alertActionFailure>[0]['recovery'];
    alert?: Parameters<typeof alertActionFailure>[1];
}>): void {
    if (isDemoUnavailable(failure)) {
        presentDemoUnavailableNotice();
        return;
    }
    alertActionFailure({
        title: options?.title,
        reason: presentActionExecutionFailure(failure, options?.fallbackMessage, options).reason,
        code: failure.errorCode,
        requestId: failure.requestId,
        context: {
            ...readSafeFailureDetails(failure.details),
            ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
        },
        failureCause: failure.failureCause,
        recovery: options?.recovery,
    }, options?.alert);
}
