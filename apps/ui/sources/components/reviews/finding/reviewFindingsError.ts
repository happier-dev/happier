import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ComponentProps } from 'react';

import type { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { isFailureOfHomeItself, isFailureToReachHome, isUncausedFailureCode, presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { ReviewUnsavedChoice, useReviewFindingsModel } from './useReviewFindingsModel';

type FailureLine = Pick<ComponentProps<typeof SurfaceStateCard>, 'title' | 'reason' | 'diagnosticCode' | 'diagnosticDetail' | 'action'>;

function technicalLines(failure: ActionExecuteFailure | null): string[] {
    return (failure ? presentActionExecutionFailure(failure).technicalDetails : [])
        .flatMap(detail => detail.key === 'code' ? [] : [`${detail.label}: ${detail.value}`]);
}

/** Why the last action on a Review's findings didn't get through, for the card both finding lists draw under them. */
export function presentReviewFindingsError(model: Pick<ReturnType<typeof useReviewFindingsModel>, 'error' | 'failure'>): FailureLine | null {
    if (!model.error) return null;
    return { title: t('common.error'), reason: model.error, diagnosticCode: model.failure?.errorCode,
        diagnosticDetail: technicalLines(model.failure).join('\n') || undefined };
}

/**
 * What didn't get through, with its cause only when it has one in words: an exception's text stays in Technical details,
 * and that the Home didn't answer is the page's own line, which goes when it answers again.
 */
function sayWhatFailed(title: string, failure: ActionExecuteFailure | null): FailureLine {
    const technical = technicalLines(failure);
    const text = failure?.error.trim() ?? '';
    const words = failure ? resolveActionExecutionErrorMessage(failure, '') : '';
    const unworded = failure !== null && (isFailureToReachHome(failure) || (words === text && (isFailureOfHomeItself(failure) || isUncausedFailureCode(failure.errorCode))));
    if (unworded && text && text !== failure.errorCode) technical.unshift(`${t('approvals.failureTechnicalLabels.reason')}: ${text}`);
    return { title, reason: unworded ? undefined : words || undefined, diagnosticCode: failure?.errorCode,
        diagnosticDetail: technical.join('\n') || undefined };
}

export function presentUnsavedReviewChoice({ failure, retry }: ReviewUnsavedChoice): FailureLine {
    return { ...sayWhatFailed(t('runPage.review.couldNotSaveChoice'), failure),
        ...(retry ? { action: { testID: 'review-findings:choice-retry', label: t('common.retry'), onPress: retry } } : {}) };
}

/** The findings, or more of them, couldn't be read. */
export function presentReviewFindingsReadFailure(failure: ActionExecuteFailure | undefined): FailureLine {
    return sayWhatFailed(t('runPage.review.findingsUnavailable'), failure ?? null);
}
