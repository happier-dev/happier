import type { ExecutionRunStructuredRunRef} from '@happier-dev/protocol/messages/structured/executionRunStructuredRunRef';
import type { ReviewFollowUpFailureCode } from '@happier-dev/protocol/execution/runs/index';
import type { ExecutionRunLifecycleV1 } from '@happier-dev/protocol/execution/runs/executionRunLifecycleV1';

import { t } from '@/text';

export type ReviewFollowUpAvailability =
    | Readonly<{ available: true }>
    /** `session`: the reviewer worked in this Session, so it is asked there. */
    | Readonly<{ available: false; reason: string; session?: Readonly<{ sessionId: string; serverId: string | null }>; retry?: () => void }>;

export function reviewFollowUpMachineUnavailable(retry?: () => void): ReviewFollowUpAvailability {
    return { available: false, reason: t('session.reviewFindings.questionsMachineUnavailable'), retry };
}

/**
 * Project the Run lifecycle when available. Older responses and sealed summaries
 * only provide the retention policy. The runtime admits each follow-up.
 */
export function resolveReviewFollowUpAvailability(runRef: ExecutionRunStructuredRunRef,
    context?: Readonly<{ machineId: string | null; lifecycle?: ExecutionRunLifecycleV1 }>): ReviewFollowUpAvailability {
    if (context && (!context.machineId || context.lifecycle?.state === 'unavailable')) {
        return { available: false, reason: describeReviewFollowUpFailure('review_follow_up_resume_unavailable') };
    }
    if (runRef.retentionPolicy === 'resumable') return { available: true };
    return { available: false, reason: t('runPage.review.followUpUnavailable.notResumable') };
}

/** The words for a refused `review.follow_up`, by the runtime's typed reason. */
export function describeReviewFollowUpFailure(errorCode: ReviewFollowUpFailureCode | undefined): string {
    switch (errorCode) {
        case 'review_follow_up_not_resumable':
        case 'execution_run_action_not_supported':
            return t('runPage.review.followUpUnavailable.notResumable');
        case 'review_follow_up_ended':
            return t('runPage.review.followUpUnavailable.ended');
        case 'review_follow_up_resume_unavailable':
            return t('runPage.review.followUpUnavailable.resumeUnavailable');
        case 'execution_run_busy':
            return t('runPage.review.followUpUnavailable.busy');
        default:
            return t('runPage.review.followUpUnavailable.failed');
    }
}
