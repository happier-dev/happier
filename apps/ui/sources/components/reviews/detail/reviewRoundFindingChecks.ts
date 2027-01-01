import {
    matchesReviewFindingCheckedComparisonV1,
    readReviewFindingChecksV1,
    type ReviewCommentActorRefV1,
    type ReviewCommentV1,
    type ReviewFindingCheckV1,
} from '@happier-dev/protocol/reviews/comments/v1';
import { isReviewFindingFoundAgainReplyV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { findReviewTryItStepV1, type ReviewTryItStepRefV1, type ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { reviewRoundReviewerIdentity, type reviewRosterOf } from '../reviewRoundReviewers';
import { readTryItMoment, type TryItMoment } from '../tryIt/tryItReport';
import { readFindingTryItSteps } from '../tryIt/useReviewTryIt';

type Round = ReviewArtifactV1['rounds'][number];
type TestEvidence = Extract<Extract<ReviewFindingCheckV1['check'], { kind: 'tried' }>['evidence'], { kind: 'test' }>;
type TryItEvidence = Readonly<{
    kind: 'tryIt';
    ref: ReviewTryItStepRefV1;
    step: ReviewTryItStepResultV1;
    moment: TryItMoment | null;
}>;
type TriedEvidence = TestEvidence | TryItEvidence;

type FindingReviewer = Readonly<{ kind: 'reviewer'; reviewerId: string; displayName: string }>;
type FindingChecker = ReviewCommentActorRefV1 | FindingReviewer;

export type ReviewDetailFindingCheck = Readonly<
    | { kind: 'unknown' }
    | { kind: 'read'; by: ReviewCommentActorRefV1; at: number }
    | { kind: 'tried'; by: FindingChecker; at?: number; evidence: TriedEvidence }
>;

export type ReviewDetailRoundFindingChecks = Readonly<{
    byFindingId: ReadonlyMap<string, ReviewDetailFindingCheck>;
    /** `tried` was recorded while it ran; `reported` is what a reviewer says it tried. */
    counts?: Readonly<{ tried: number; reported: number; read: number }>;
}>;

export type RoundFindingCheckWindow = Readonly<{
    comments: readonly ReviewCommentV1[];
    threadComments?: readonly ReviewCommentV1[];
    complete: boolean;
}>;

/** Whether Happier recorded what was tried. A reviewer's own test is its word. */
export function isRecordedFindingCheck(check: ReviewDetailFindingCheck): boolean {
    return check.kind === 'tried' && check.evidence.kind === 'tryIt';
}

const UNKNOWN: ReviewDetailFindingCheck = { kind: 'unknown' };

/** One check per finding, using only the already opened findings and this round's recorded outcomes. */
export function projectReviewRoundFindingChecks(round: Round, window: RoundFindingCheckWindow,
    roster?: ReturnType<typeof reviewRosterOf>): ReviewDetailRoundFindingChecks {
    const outcomes = round.reviewerOutcomes ?? [];
    const executionRuns = new Set(outcomes.map(outcome => outcome.runId));
    const reviewers = new Map(outcomes.map(outcome => [outcome.reviewerId, outcome]));
    const counts = { tried: 0, reported: 0, read: 0 };
    const byFindingId = new Map<string, ReviewDetailFindingCheck>();
    const reviewerActor = (reviewerId: string): FindingReviewer => ({
        kind: 'reviewer',
        reviewerId,
        displayName: reviewRoundReviewerIdentity(round, reviewerId, roster).name,
    });

    const resolveTryIt = (ref: ReviewTryItStepRefV1, comment: ReviewCommentV1): TryItEvidence | undefined => {
        if (ref.reviewId !== comment.reviewId || ref.roundOrdinal !== round.ordinal) return;
        const report = reviewers.get(ref.reviewerId)?.tryIt;
        if (!report) return;
        const step = findReviewTryItStepV1(report, ref);
        if (!step || step.verdict === 'not_run' || step.carriedFrom) return;
        const moment = readTryItMoment(report, step);
        if (step.verification === 'checked' || step.actions.length > 0 || moment) {
            return { kind: 'tryIt', ref, step, moment };
        }
    };

    const roots = new Map(window.comments.map(comment => [comment.id, comment]));
    const reported = new Map<string, Extract<ReviewDetailFindingCheck, { kind: 'tried' }>>();
    for (const reply of window.threadComments ?? []) {
        const { author, parentCommentId } = reply;
        if (!parentCommentId || reply.flags.redacted || reply.tombstone || author.kind !== 'executionRun') continue;
        const root = roots.get(parentCommentId);
        if (!root || root.flags.redacted || root.tombstone || root.reviewId !== reply.reviewId || !isReviewFindingFoundAgainReplyV1(reply, round.ordinal)) continue;
        const reviewerIds = new Set(root.appearances?.flatMap(entry =>
            entry.roundOrdinal === round.ordinal && entry.runId === author.runId ? [entry.reviewerId] : []));
        if (reviewerIds.size === 0 || reply.createdAt <= (reported.get(root.id)?.at ?? -1)) continue;
        const reviewerId = reviewerIds.size === 1 ? reviewerIds.values().next().value : undefined;
        const evidence = reply.evidence?.find(entry => entry.kind === 'test' && 'expected' in entry);
        if (evidence) {
            reported.set(root.id, { kind: 'tried', by: reviewerId ? reviewerActor(reviewerId) : author, at: reply.createdAt, evidence });
        }
    }

    for (const comment of window.comments) {
        let tried = reported.get(comment.id);
        let read: Extract<ReviewDetailFindingCheck, { kind: 'read' }> | undefined;
        for (const entry of readReviewFindingChecksV1(comment)) {
            const { at, by, check, comparison, roundOrdinal, source } = entry;
            const belongsToRound = roundOrdinal !== undefined
                ? roundOrdinal === round.ordinal
                : by.kind === 'workflow' && by.executionRunId !== undefined && executionRuns.has(by.executionRunId);
            if (!belongsToRound || (comparison && !matchesReviewFindingCheckedComparisonV1(comparison, round))) continue;

            const evidence = check.kind === 'tried'
                ? check.evidence.kind === 'test' ? check.evidence : resolveTryIt(check.evidence, comment)
                : undefined;
            if (evidence) {
                if (tried && at <= (tried.at ?? 0)) continue;
                // A Workflow author can describe a shared run, so name a reviewer only from its exact origin.
                const originReviewerIds = source === 'reviewer' ? new Set(comment.appearances?.flatMap(appearance =>
                    appearance.roundOrdinal === round.ordinal && appearance.runId === comment.runId ? [appearance.reviewerId] : [])) : undefined;
                const originReviewerId = originReviewerIds?.size === 1 ? originReviewerIds.values().next().value : undefined;
                tried = { kind: 'tried', by: originReviewerId ? reviewerActor(originReviewerId) : by, at, evidence };
            } else if (!read || at > read.at) {
                read = { kind: 'read', by, at };
            }
        }
        if (!tried) {
            for (const ref of readFindingTryItSteps(comment)) {
                const evidence = resolveTryIt(ref, comment);
                if (!evidence) continue;
                const { reviewerId } = ref;
                tried = { kind: 'tried', by: reviewerActor(reviewerId), at: reviewers.get(reviewerId)?.finishedAt, evidence };
                break;
            }
        }
        const check = tried ?? read ?? UNKNOWN;
        if (check.kind !== 'unknown') counts[check.kind === 'read' ? 'read' : isRecordedFindingCheck(check) ? 'tried' : 'reported'] += 1;
        byFindingId.set(comment.id, check);
    }
    return { byFindingId, ...(window.complete && counts.tried + counts.reported + counts.read > 0 ? { counts } : {}) };
}
