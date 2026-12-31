import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewListResponseV1Schema, type ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';

export type ReviewRoundsFixture = readonly Readonly<{ state: 'running' | 'completed'; finishedAt: number | null; /** Its own people were asked, and the reader hasn't answered. */ asksYou?: true; /** Findings the reader still has to decide. */ toDecide?: number }>[];

/** What a plain Home answers to `reviews.list` with round evidence: each Review with its stored rounds. */
export function createReviewListResponseFixture(reviews: readonly Readonly<{
    reviewId: string; sourceSessionId: string; rounds: ReviewRoundsFixture;
}>[], ownerAccountId: string): ReviewListResponseV1 {
    return ReviewListResponseV1Schema.parse({ cursor: null, items: reviews.map(({ reviewId, sourceSessionId, rounds }) => {
        const roundOrdinal = rounds.length;
        const { asksYou = false, toDecide = 0, ...current } = rounds[roundOrdinal - 1]!;
        const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: `Look at ${reviewId}` });
        const body = JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: rounds.map(({ state, finishedAt }, index) => ({
            ordinal: index + 1, startedAt: 1, state, finishedAt, reviewerIds: ['one', 'two', 'three'], runs: [],
        })) }));
        return {
            reviewId, projectSourceId: null, workflowId: null, workflowRunId: null, subjectKind: 'comparison', sourceKind: 'direct',
            sourceSessionId, currentRoundOrdinal: roundOrdinal, startedAt: 1, ...current, createdAt: 1, updatedAt: 2,
            counts: { total: toDecide, needsDecision: toDecide },
            needsYou: { reviewId, roundOrdinal, reason: 'review_needs_you', needsYou: asksYou || toDecide > 0,
                requestedVerdict: asksYou, pendingDecisions: toDecide > 0, canSubmitVerdict: asksYou },
            roundEvidence: {
                contentArtifact: projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture({ id: reviewId, title: header.title, isDecrypted: true,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2, rawHeader: header, body }, ownerAccountId)),
                rounds: [{ roundOrdinal, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false }],
            },
        };
    }) });
}
