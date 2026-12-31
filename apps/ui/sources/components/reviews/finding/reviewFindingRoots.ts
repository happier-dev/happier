import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { projectReviewFindingRoundStatusV1, readReviewFindingFoundAgainReasonV1, reviewCommentFindingScopeV1, reviewFindingFoundAgainReasonV1, type ReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import { isReviewFindingFixedV1, readReviewFindingDecisionV1, reviewTriageNeedsDecisionV1, type ReviewFindingDecisionV1, type ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { sortReviewFindingRows } from '@/components/sessions/reviews/findings/reviewFindingsMerge';

export function isOpenReviewFinding(finding: Readonly<{
    appearance?: ReviewFindingRoundStatusV1 | null;
    decision: ReviewFindingDecisionV1 | 'undecided';
    fixed?: boolean;
    /** `wasFixedFindingFoundAgain`: what is marked fixed isn't, so it is open. */
    foundAgain?: boolean;
}>): boolean {
    return finding.appearance !== 'looks_addressed' && finding.decision !== 'reject' && (!finding.fixed || finding.foundAgain === true);
}

/** The shared rule for a finding on the page: put off until later, or with an open question, it still needs a person. */
export function reviewFindingNeedsDecision(finding: Readonly<{ decision: ReviewFindingDecisionV1 | 'undecided'; fixed?: boolean }>): boolean {
    return reviewTriageNeedsDecisionV1(finding.decision === 'undecided' ? undefined : finding.decision, finding.fixed ? 'resolved' : undefined);
}

/**
 * The finding stood as Fixed when the round began, and that round found it again. Marked fixed later, the round read
 * the code before that fix and says nothing about it.
 */
export function wasFixedFindingFoundAgain(comment: Pick<ReviewCommentV1, 'state' | 'transitions'>,
    appearance: ReviewFindingRoundStatusV1 | null, round: Readonly<{ startedAt: number }>): boolean {
    if (appearance !== 'still_there') return false;
    const changes = comment.transitions.filter(change => change.fromState !== change.toState);
    const atStart = changes.filter(change => change.transitionedAt <= round.startedAt).at(-1);
    return atStart?.toState === 'resolved' && (comment.state !== 'resolved' || changes.at(-1) === atStart);
}

/** How many findings are open, and how many of those a round found again although they were marked fixed. */
export type ReviewOpenCounts = Readonly<{ open: number; foundAgain: number; /** Of the found again: still marked fixed. */ stillFixed: number }>;

export function countOpenReviewFindings(findings: readonly Parameters<typeof isOpenReviewFinding>[0][]): ReviewOpenCounts {
    const open = findings.filter(isOpenReviewFinding);
    const foundAgain = open.filter(finding => finding.foundAgain);
    return { open: open.length, foundAgain: foundAgain.length, stillFixed: foundAgain.filter(finding => finding.fixed).length };
}

/** Where a saved finding stands after a round, from its stored comment alone. */
export function readReviewFindingStanding(comment: ReviewCommentV1,
    round: Parameters<typeof projectReviewFindingRoundStatusV1>[1] & Readonly<{ startedAt: number }>,
    rounds: Parameters<typeof projectReviewFindingRoundStatusV1>[2], pendingDecision?: ReviewTriageStatus) {
    const appearance = projectReviewFindingRoundStatusV1(comment, round, rounds);
    return { appearance, decision: readReviewFindingDecisionV1(comment.reviewTriageStatus, comment.state, pendingDecision),
        fixed: isReviewFindingFixedV1(comment.state, pendingDecision), foundAgain: wasFixedFindingFoundAgain(comment, appearance, round) };
}

export function buildReviewFindingTaskDraft(rows: readonly Readonly<{
    rowId: string;
    finding: Pick<NonNullable<ReviewCommentV1['finding']>, 'title'>;
    taskOrigin: Readonly<{ reviewId: string; findingIds: readonly string[] }> | null;
}>[], rowIds: readonly string[]) {
    const selected = new Set(rowIds);
    const selectedRows = rows.filter(row => selected.has(row.rowId));
    const reviewId = selectedRows[0]?.taskOrigin?.reviewId;
    if (!reviewId || selectedRows.length !== selected.size || selectedRows.some(row => row.taskOrigin?.reviewId !== reviewId)) return null;
    const findingIds = [...new Set(selectedRows.flatMap(row => row.taskOrigin?.findingIds ?? []))];
    return {
        originReview: { reviewId, findingIds },
        ...(selectedRows.length === 1 ? { title: selectedRows[0]!.finding.title } : {}),
    };
}

/** Durable roots and sealed payloads shared by native detail and embedded summaries. */
export function projectReviewFindingRoots(
    reviewId: string,
    comments: readonly ReviewCommentV1[],
    roundOrdinal?: number,
): Readonly<{
    roots: readonly ReviewCommentV1[];
    rows: readonly Readonly<{ rowId: string; finding: NonNullable<ReviewCommentV1['finding']>; comment: ReviewCommentV1 }>[];
    unavailableFindings: readonly ReviewCommentV1[];
}> {
    const roots = comments.filter(comment => {
        const identity = reviewCommentFindingScopeV1(comment);
        if (identity?.[0] !== 'review' || identity[1] !== reviewId) return false;
        if (roundOrdinal === undefined) return true;
        if (comment.roundOrdinal !== undefined && comment.roundOrdinal <= roundOrdinal) return true;
        if (comment.appearances?.length) return comment.appearances.some(appearance => appearance.roundOrdinal <= roundOrdinal);
        // Keep legacy roots whose first round was not recorded.
        return comment.roundOrdinal === undefined;
    });
    return {
        roots,
        rows: sortReviewFindingRows(roots.flatMap(comment => comment.finding
            ? [{ rowId: comment.id, finding: comment.finding, comment }] : [])),
        unavailableFindings: roots.filter(comment => !comment.finding),
    };
}

/** Later reviewer appearances cannot rewrite an earlier round's finding conversation. */
export function projectReviewFindingThreadComments(
    comments: readonly ReviewCommentV1[],
    roundOrdinal: number,
    rounds?: readonly Readonly<{ ordinal: number }>[],
): readonly ReviewCommentV1[] {
    const laterRoundReasons = new Set(rounds?.flatMap(round =>
        round.ordinal > roundOrdinal ? [reviewFindingFoundAgainReasonV1(round.ordinal)] : []));
    const visible = comments.filter(comment => {
        if (!comment.parentCommentId || comment.author.kind === 'user') return true;
        const foundAgain = readReviewFindingFoundAgainReasonV1(comment);
        if (foundAgain === undefined) return true;
        const testOnly = comment.body === foundAgain
            && comment.evidence?.some(entry => entry.kind === 'test' && 'expected' in entry);
        return !testOnly && !laterRoundReasons.has(foundAgain);
    });
    return visible.length === comments.length ? comments : visible;
}
