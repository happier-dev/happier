import type {
    ReviewCommentStateV1,
    ReviewCommentV1,
} from '@happier-dev/protocol/reviews/comments/v1';

import type { ReviewCommentsState } from './store';
import { reviewCommentActorIdentityV1 } from '@happier-dev/protocol/reviews/comments/queries';

export type ReviewCommentFilters = Readonly<{
    engineId?: string;
    runId?: string;
    states?: readonly ReviewCommentStateV1[];
    authorKind?: ReviewCommentV1['author']['kind'];
    authorId?: string;
    filePath?: string;
}>;

function isSettledReviewComment(comment: ReviewCommentV1): boolean {
    return comment.state === 'resolved' || comment.state === 'dismissed'
        || comment.flags.redacted === true || Boolean(comment.tombstone);
}

/** Settled comments are History. A reply to one stays with it, and is no open comment of its own. */
export function partitionReviewComments(comments: readonly ReviewCommentV1[]): Readonly<{
    active: readonly ReviewCommentV1[];
    history: readonly ReviewCommentV1[];
}> {
    const settledIds = new Set(comments.filter(isSettledReviewComment).map(comment => comment.id));
    const active: ReviewCommentV1[] = [];
    const history: ReviewCommentV1[] = [];
    for (const comment of comments) {
        const settled = settledIds.has(comment.id)
            || (comment.parentCommentId != null && settledIds.has(comment.parentCommentId));
        (settled ? history : active).push(comment);
    }
    return { active, history };
}

function commentFilePath(comment: ReviewCommentV1): string | null {
    return 'filePath' in comment.anchor ? comment.anchor.filePath : null;
}

function matchesFilters(comment: ReviewCommentV1, filters: ReviewCommentFilters): boolean {
    if (filters.engineId && comment.engineId !== filters.engineId) return false;
    if (filters.runId && comment.runId !== filters.runId) return false;
    if (filters.states && filters.states.length > 0 && !filters.states.includes(comment.state)) return false;
    if (filters.authorKind && comment.author.kind !== filters.authorKind) return false;
    if (filters.authorId && reviewCommentActorIdentityV1(comment.author) !== filters.authorId) return false;
    if (filters.filePath && commentFilePath(comment) !== filters.filePath) return false;
    return true;
}

export function selectReviewComments(
    state: ReviewCommentsState,
    filters: ReviewCommentFilters = {},
): readonly ReviewCommentV1[] {
    return state.ids
        .map((id) => state.byId[id])
        .filter((comment): comment is ReviewCommentV1 => Boolean(comment))
        .filter((comment) => matchesFilters(comment, filters))
        .sort((left, right) => right.updatedAt - left.updatedAt);
}
