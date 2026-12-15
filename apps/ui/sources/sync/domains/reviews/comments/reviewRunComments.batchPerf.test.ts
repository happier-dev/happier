import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import {
    loadReviewRunComments,
    readReviewRunComments,
    recordReviewCommentWrites,
    resetReviewRunCommentsForTests,
    subscribeReviewRunComments,
} from './reviewRunComments';

afterEach(() => {
    resetReviewRunCommentsForTests();
});

function makeComments(count: number, revision = 1): ReviewCommentV1[] {
    return Array.from({ length: count }, (_, index) => ({
        ...buildReviewCommentFixture({
            id: `comment-${index}`,
            sessionId: 'sess-batch',
            runId: 'run-batch',
            state: 'proposed',
            serverRevision: revision,
        }),
        accountId: 'account-batch',
        reviewId: 'review-batch',
        findingId: `finding-${index}`,
    }));
}

describe('reviewRunComments batched reconciliation cost contract', () => {
    it('notifies a loaded window once per bulk write instead of once per comment', async () => {
        const scope = { serverId: 'server-batch', accountId: 'account-batch' } as const;
        const target = { scope, reviewId: 'review-batch' } as const;
        const initial = makeComments(40, 1);

        const unsub = subscribeReviewRunComments(target, () => {});
        try {
            await loadReviewRunComments({
                ...target,
                execute: async () => ({ items: initial, cursor: null }),
            });
            expect(readReviewRunComments(target).comments).toHaveLength(40);

            let notifications = 0;
            const unsubCounter = subscribeReviewRunComments(target, () => {
                notifications += 1;
            });
            try {
                const updated = initial.map(comment => ({
                    ...comment,
                    state: 'open' as const,
                    reviewTriageStatus: 'accept' as const,
                    serverRevision: 2,
                }));
                recordReviewCommentWrites(updated, scope);
                console.info('Review comment batch publications (40 writes)', notifications);
                expect(notifications).toBe(1);
                const snap = readReviewRunComments(target);
                expect(snap.comments).toHaveLength(40);
                expect(snap.comments.every(c => c.serverRevision === 2 && c.reviewTriageStatus === 'accept')).toBe(true);
            } finally {
                unsubCounter();
            }
        } finally {
            unsub();
        }
    });

    it('notifies a peer window once when another window loads 40 newer comments', async () => {
        const scope = { serverId: 'server-batch', accountId: 'account-batch' } as const;
        const reviewTarget = { scope, reviewId: 'review-batch' } as const;
        const runTarget = { scope, reviewId: 'review-batch', runId: 'run-batch' } as const;
        const initial = makeComments(40, 1);

        let peerNotifications = 0;
        const unsubReview = subscribeReviewRunComments(reviewTarget, () => {
            peerNotifications += 1;
        });
        const unsubRun = subscribeReviewRunComments(runTarget, () => {});
        try {
            await loadReviewRunComments({
                ...reviewTarget,
                execute: async () => ({ items: initial, cursor: null }),
            });
            peerNotifications = 0;

            const newer = makeComments(40, 2);
            await loadReviewRunComments({
                ...runTarget,
                execute: async () => ({ items: newer, cursor: null }),
            });
            console.info('Review comment batch publications (40 peer reads)', peerNotifications);
            expect(peerNotifications).toBe(1);
            expect(readReviewRunComments(reviewTarget).comments.every(c => c.serverRevision === 2)).toBe(true);
        } finally {
            unsubRun();
            unsubReview();
        }
    });
});
