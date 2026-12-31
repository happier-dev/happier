import type { ComponentProps } from 'react';

import type { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { isUncausedFailureCode, presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { useReviewFindingsModel } from './useReviewFindingsModel';

/**
 * Why the last action on a Review's findings didn't get through, for the card both finding lists draw. A choice that
 * wasn't saved says that, with its cause only when it has one in words; an exception's text stays in Technical details.
 */
export function presentReviewFindingsError(model: Pick<ReturnType<typeof useReviewFindingsModel>, 'error' | 'failure' | 'unsavedChoice'>)
    : Pick<ComponentProps<typeof SurfaceStateCard>, 'title' | 'reason' | 'diagnosticCode' | 'diagnosticDetail' | 'action'> | null {
    const { error, failure, unsavedChoice } = model;
    if (!error) return null;
    const technical = (failure ? presentActionExecutionFailure(failure).technicalDetails : [])
        .flatMap(detail => detail.key === 'code' ? [] : [`${detail.label}: ${detail.value}`]);
    const words = !unsavedChoice ? error : failure ? resolveActionExecutionErrorMessage(failure, '') : '';
    const text = failure?.error?.trim() ?? '';
    const unworded = unsavedChoice !== null && failure !== null && words === text && isUncausedFailureCode(failure.errorCode);
    if (unworded && text && text !== failure.errorCode) technical.unshift(`${t('approvals.failureTechnicalLabels.reason')}: ${text}`);
    return {
        title: unsavedChoice ? t('runPage.review.couldNotSaveChoice') : t('common.error'),
        reason: unworded ? undefined : words || undefined,
        diagnosticCode: failure?.errorCode,
        diagnosticDetail: technical.join('\n') || undefined,
        ...(unsavedChoice?.retry ? { action: { testID: 'review-findings:choice-retry', label: t('common.retry'), onPress: unsavedChoice.retry } } : {}),
    };
}
