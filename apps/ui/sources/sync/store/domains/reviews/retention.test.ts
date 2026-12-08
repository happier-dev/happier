import { describe, expect, it } from 'vitest';
import { applyReviewDetail, getReviewDetailSnapshot, retireReviewDetail, subscribeReviewDetail, type ReviewDetailData } from './detail';
import { applyReviewHistory, getReviewHistorySnapshot, retireReviewHistory, subscribeReviewHistory } from './history';

const data: ReviewDetailData = {
    review: { reviewId: 'retained', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
        counts: { total: 0, needsDecision: 0 } },
    human: { reviewId: 'retained', roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId: 'retained', roundOrdinal: 1,
        reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
};

describe('decrypted Review snapshot lifetime', () => {
    it('keeps data for remaining listeners, evicts at the last release, and publishes retirement', () => {
        const owners = [
            { key: 'detail-lifecycle', apply: () => applyReviewDetail('detail-lifecycle', data),
                get: () => getReviewDetailSnapshot('detail-lifecycle'), subscribe: subscribeReviewDetail, retire: retireReviewDetail },
            { key: 'history-lifecycle', apply: () => applyReviewHistory('history-lifecycle', { matches: [] }),
                get: () => getReviewHistorySnapshot('history-lifecycle'), subscribe: subscribeReviewHistory, retire: retireReviewHistory },
        ];
        for (const owner of owners) {
            let notices = 0;
            const release = owner.subscribe(owner.key, () => { notices++; });
            const other = owner.subscribe(owner.key, () => {});
            owner.apply();
            const opened = owner.get();
            release();
            expect(owner.get()).toBe(opened);
            other();
            expect(owner.get().data).toBeNull();
            const mounted = owner.subscribe(owner.key, () => { notices++; });
            owner.apply();
            owner.retire(owner.key);
            expect(owner.get().data).toBeNull();
            expect(notices).toBe(3);
            mounted();
        }
    });
});
