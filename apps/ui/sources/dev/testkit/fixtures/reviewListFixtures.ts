import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewListResponseV1Schema, type ReviewListResponseV1, type ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';

export type ReviewRoundsFixture = readonly Readonly<{ state: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled'; finishedAt: number | null; startedAt?: number; /** Its own people were asked, and the reader hasn't answered. */ asksYou?: true;
    /** Findings the reader still has to decide. */ toDecide?: number; changesRequested?: true; hasFinding?: boolean;
    /** The saved version of a document it read. */ subject?: Readonly<{ artifactId: string; bodyVersion: number }>;
    /** Who reviewed it, in order: the bundled Agent the round recorded, or null for one it recorded by its id alone. */ reviewers?: readonly (string | null)[];
    /** The Run that reviews it. */ runId?: string;
    /** Those of its reviewers that failed. */ failed?: readonly string[] }>[];

function describeReviewersFixture({ reviewers, failed = [], state }: ReviewRoundsFixture[number]) {
    if (!reviewers) return { reviewerIds: ['one', 'two', 'three'] };
    const recorded = reviewers.map((agent, index) => ({ reviewerId: `reviewer-${index + 1}`, ...(agent ? { agentId: `happier.agent.${agent}/${agent}` } : {}) }));
    return {
        reviewerIds: recorded.map(({ reviewerId }) => reviewerId),
        reviewerAgentIds: Object.fromEntries(recorded.flatMap(({ reviewerId, agentId }) => agentId ? [[reviewerId, agentId]] : [])),
        ...(state === 'running' ? {} : { reviewerOutcomes: recorded.map((reviewer, index) => ({ ...reviewer, outcome: failed.includes(reviewers[index] ?? '') ? 'failed' as const : 'completed' as const })) }),
    };
}

/** What a plain Home answers to `reviews.list` with round evidence: each Review with its stored rounds. */
export function createReviewListResponseFixture(reviews: readonly Readonly<{
    reviewId: string; sourceSessionId: string | null; rounds: ReviewRoundsFixture; updatedAt?: number; canReadEvidence?: false; cannotReadAddressedEvidence?: true;
}>[], ownerAccountId: string, cursor: string | null = null, addresses?: Exclude<ReviewListRequestV1['includeRoundEvidence'], true>): ReviewListResponseV1 {
    return ReviewListResponseV1Schema.parse({ cursor, items: reviews.map(({ reviewId, sourceSessionId, rounds, updatedAt = 2, canReadEvidence, cannotReadAddressedEvidence }) => {
        const roundOrdinal = rounds.length;
        const { asksYou = false, toDecide = 0, subject: reviewed, changesRequested: _changesRequested, hasFinding: _hasFinding, reviewers: _reviewers, failed: _failed, runId: _runId, ...current } = rounds[roundOrdinal - 1]!;
        const header = ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: `Look at ${reviewId}` });
        const body = JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: rounds.map(({ state, finishedAt, startedAt = 1, subject, reviewers, failed, runId }, index) => ({
            ...(subject ? { subject: { kind: 'document', ...subject } } : {}), ordinal: index + 1, startedAt, state, finishedAt, runs: runId ? [{ kind: 'execution', runId, machineId: 'review-machine' }] : [],
            ...describeReviewersFixture({ state, finishedAt, reviewers, failed }),
        })) }));
        return {
            reviewId, projectSourceId: null, workflowId: null, workflowRunId: null, subjectKind: reviewed ? 'document' : 'comparison', sourceKind: 'direct',
            sourceSessionId, currentRoundOrdinal: roundOrdinal, startedAt: 1, ...current, createdAt: 1, updatedAt,
            counts: { total: toDecide, needsDecision: toDecide },
            needsYou: { reviewId, roundOrdinal, reason: 'review_needs_you', needsYou: asksYou || toDecide > 0,
                requestedVerdict: asksYou, pendingDecisions: toDecide > 0, canSubmitVerdict: asksYou },
            roundEvidence: canReadEvidence === false || (addresses && cannotReadAddressedEvidence) ? undefined : {
                contentArtifact: projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture({ id: reviewId, title: header.title, isDecrypted: true,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2, rawHeader: header, body }, ownerAccountId)),
                rounds: (addresses?.filter(address => address.reviewId === reviewId).map(address => address.roundOrdinal) ?? [roundOrdinal])
                    .map(ordinal => {
                        const round = rounds[ordinal - 1];
                        return { roundOrdinal: ordinal, requiredRepliesSettled: true,
                            changesRequested: round?.changesRequested === true, hasOpenFinding: (round?.toDecide ?? 0) > 0,
                            ...(round?.hasFinding === undefined ? {} : { hasFinding: round.hasFinding }) };
                    }),
            },
        };
    }) });
}
