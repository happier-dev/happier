import { describe, expect, it, vi } from 'vitest';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { observeReviewCommentChanges } from '@/sync/domains/reviews/comments/commentChanges';
import { projectReviewRoundReviewers, reviewRosterOf } from './reviewRoundReviewers';
import { ReviewCommentCard } from './ReviewCommentCard';

describe('W60-DISC-REV-P4 Reviews cost contracts', () => {
    it('reconciles review comment changes in O(H + C) rather than O(C * H)', () => {
        let heldIdReads = 0;
        const heldCount = 400;
        const held: ReviewCommentV1[] = Array.from({ length: heldCount }, (_, i) => {
            const base: Record<string, unknown> = {
                reviewId: 'rev-1',
                serverRevision: 10,
                appearances: [],
            };
            Object.defineProperty(base, 'id', {
                enumerable: true,
                get() {
                    heldIdReads += 1;
                    return `c-${i}`;
                },
            });
            return base as unknown as ReviewCommentV1;
        });

        const execute = vi.fn(async () => ({ comment: { id: 'c-0', reviewId: 'rev-1', serverRevision: 11 } }));
        const reload = vi.fn(async () => {});
        const stop = observeReviewCommentChanges({
            scope: { serverId: 'srv-1', accountId: 'acc-1' },
            readComments: () => held,
            execute,
            reload,
        });

        try {
            const incomingChanges = Array.from({ length: 40 }, (_, i) => ({
                commentId: `c-${heldCount - 1 - i}`,
                reviewId: 'rev-1',
                serverRevision: 10,
                op: 'updated' as const,
            })) as unknown as NonNullable<Parameters<typeof publishHomeAccountChange>[2]>['reviewCommentChanges'];
            publishHomeAccountChange('srv-1', undefined, {
                artifactKinds: [REVIEW_ARTIFACT_KIND_V1],
                reviewCommentChanges: incomingChanges,
            });
            expect(execute).not.toHaveBeenCalled();
            expect(heldIdReads).toBeLessThanOrEqual(heldCount * 2);
        } finally {
            stop();
        }
    });

    it('projects round reviewers in O(R) instead of O(R^2) namesake scans', () => {
        const reviewerCount = 100;
        const reviewerIds = Array.from({ length: reviewerCount }, (_, i) => `rev-${i}`);
        let nameReads = 0;
        const reviewerDisplayNames: Record<string, string> = {};
        for (let i = 0; i < reviewerCount; i += 1) {
            const id = `rev-${i}`;
            const label = i % 2 === 0 ? 'Claude' : 'Codex';
            Object.defineProperty(reviewerDisplayNames, id, {
                enumerable: true,
                get() {
                    nameReads += 1;
                    return label;
                },
            });
        }
        const round = {
            state: 'completed' as const,
            reviewerIds,
            reviewerDisplayNames,
            reviewerAgentIds: {},
            reviewerOutcomes: undefined,
            runs: [],
        };
        const roster = reviewRosterOf([round]);
        const trackedRosterNames: Record<string, string> = {};
        for (let i = 0; i < reviewerCount; i += 1) {
            const id = `rev-${i}`;
            const label = (roster.reviewerDisplayNames ?? {})[id]!;
            Object.defineProperty(trackedRosterNames, id, {
                enumerable: true,
                get() {
                    nameReads += 1;
                    return label;
                },
            });
        }
        const trackedRoster = { ...roster, reviewerDisplayNames: trackedRosterNames };
        nameReads = 0;

        const projected = projectReviewRoundReviewers(round, undefined, trackedRoster);
        expect(projected).toHaveLength(reviewerCount);
        expect(projected[0]?.name).toContain('1');
        expect(projected[2]?.name).toContain('2');
        expect(nameReads).toBeLessThanOrEqual(reviewerCount * 4);
    });

    it('memoizes ReviewCommentCard so identical props skip re-renders', () => {
        const memoSymbol = Symbol.for('react.memo');
        expect((ReviewCommentCard as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoSymbol);
    });
});
