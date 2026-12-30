import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { readReviewFindingFoundAgainReasonV1, reviewCommentFindingScopeV1, reviewFindingFoundAgainReasonV1, type ReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { ReviewFindingDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { sortReviewFindingRows } from '@/components/sessions/reviews/findings/reviewFindingsMerge';

export function isOpenReviewFinding(finding: Readonly<{
    appearance?: ReviewFindingRoundStatusV1 | null;
    decision: ReviewFindingDecisionV1 | 'undecided';
    fixed?: boolean;
}>): boolean {
    return finding.appearance !== 'looks_addressed' && finding.decision !== 'reject' && !finding.fixed;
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
    if (laterRoundReasons.size === 0) return comments;
    return comments.filter(comment => {
        if (!comment.parentCommentId || comment.author.kind === 'user') return true;
        const foundAgain = readReviewFindingFoundAgainReasonV1(comment);
        return foundAgain === undefined || !laterRoundReasons.has(foundAgain);
    });
}
