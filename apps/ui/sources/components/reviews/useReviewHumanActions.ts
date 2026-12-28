import * as React from 'react';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import type {
    ReviewHumanStateV1,
    ReviewRequestedReviewerInputV1,
    ReviewVerdictKindV1,
} from '@happier-dev/protocol/reviews/reviewHumanV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { refreshReviewDetail } from '@/sync/engine/reviews/detail';

/** Shared Review host controls use the opened round and the viewer's mounted Account binding. */
export function useReviewHumanActions(scope: ServerAccountScope | null, human: ReviewHumanStateV1 | null) {
    const { execute, ready, approval, isCurrent } = useMountedActionExecution(human === null ? null : scope);
    const reviewId = human?.reviewId;
    const roundOrdinal = human?.roundOrdinal;
    const binding = React.useMemo(() => reviewId === undefined || roundOrdinal === undefined ? null
        : { reviewId, roundOrdinal }, [reviewId, roundOrdinal]);
    const actions = React.useMemo(() => binding === null || !human || !scope ? null : {
        setReviewers: (reviewers: readonly ReviewRequestedReviewerInputV1[]) =>
            execute(REVIEW_HUMAN_ACTION_IDS_V1.setReviewers, { ...binding, reviewers }),
        submitVerdict: async (verdict: ReviewVerdictKindV1, body?: string, opened = human) => {
            const result = await execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
                { reviewId: opened.reviewId, roundOrdinal: opened.roundOrdinal, verdict, ...(body === undefined ? {} : { body }) },
                { executorOptions: { openedReviewHumanState: { scope, state: opened } } });
            if (!result.ok && result.errorCode === 'review_verdict_revision_mismatch' && isCurrent()) {
                // Refresh the opened view for a new explicit submission. Preserve this refusal and its draft.
                await refreshReviewDetail(scope, opened.reviewId).catch(() => { /* The detail owner presents its read failure. */ });
            }
            return result;
        },
    }, [binding, execute, human, isCurrent, scope]);

    return { ready, approval, setReviewers: actions?.setReviewers, submitVerdict: actions?.submitVerdict };
}
