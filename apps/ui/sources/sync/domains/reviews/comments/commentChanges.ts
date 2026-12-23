import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1, type ReviewCommentGetResponseV1, type ReviewCommentListResponseV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ReviewCommentChange } from '@/sync/runtime/orchestration/changesPlanner';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ReviewCommentUiActionExecutor } from './api';
import { recordReviewCommentReads, resolveReviewCommentExecutor } from './reviewRunComments';

const changedCommentReads = new Map<string, Promise<ReviewCommentV1>>();

function includesChange(comment: ReviewCommentV1, change: ReviewCommentChange): boolean {
    return comment.serverRevision >= change.serverRevision
        && (change.appearanceCount === undefined || (comment.appearances?.length ?? 0) >= change.appearanceCount);
}

/** Share selected reads across mounted views without replacing their loaded pages. */
function readChangedComments(scope: ServerAccountScope, changes: readonly ReviewCommentChange[],
    execute?: ReviewCommentUiActionExecutor, onReadFailed?: (error: unknown) => void): void {
    const readKey = (commentId: string) => `${serverAccountScopeKeySuffix(scope)}\u0000${commentId}`;
    const newByReview = new Map<string, Set<string>>();
    const joined: Promise<ReviewCommentChange | undefined>[] = [];
    for (const change of changes) {
        const pending = changedCommentReads.get(readKey(change.commentId));
        if (pending) {
            joined.push(pending.then(comment => includesChange(comment, change) ? undefined : change,
                error => { onReadFailed?.(error); return undefined; }));
        } else {
            const ids = newByReview.get(change.reviewId) ?? new Set<string>();
            ids.add(change.commentId);
            newByReview.set(change.reviewId, ids);
        }
    }
    if (joined.length) void Promise.all(joined).then(outcomes => {
        readChangedComments(scope, outcomes.filter(change => change !== undefined), execute, onReadFailed);
    });
    if (newByReview.size === 0) return;
    const run = resolveReviewCommentExecutor(scope, execute);
    for (const [reviewId, selected] of newByReview) {
        const ids = [...selected];
        for (let offset = 0; offset < ids.length; offset += REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1) {
            const commentIds = ids.slice(offset, offset + REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1);
            const batch = commentIds.length < 2 ? undefined : Promise.resolve().then(async () => {
                const page = await run('reviews.comments.list', {
                    reviewId, commentIds, includeHistory: true, limit: commentIds.length,
                }) as ReviewCommentListResponseV1;
                recordReviewCommentReads(page.items, scope);
                return new Map(page.items.map(comment => [comment.id, comment]));
            });
            for (const commentId of commentIds) {
                const key = readKey(commentId);
                const result = Promise.resolve().then(async () => {
                    const selectedComment = batch ? (await batch).get(commentId) : undefined;
                    if (selectedComment) return selectedComment;
                    // A missing list row has no typed result. Preserve the exact read's refusal.
                    const response = await run('reviews.comments.get', { reviewId, commentId, includeHistory: true }) as ReviewCommentGetResponseV1;
                    recordReviewCommentReads([response.comment], scope);
                    return response.comment;
                }).finally(() => { if (changedCommentReads.get(key) === result) changedCommentReads.delete(key); });
                changedCommentReads.set(key, result);
                void result.catch(error => onReadFailed?.(error));
            }
        }
    }
}

/** Mounted comment slices consume the same parsed AccountChange owner and shared targeted read. */
export function observeReviewCommentChanges(params: Readonly<{
    scope: ServerAccountScope;
    reviewId?: string;
    readComments: () => readonly ReviewCommentV1[];
    execute?: ReviewCommentUiActionExecutor;
    reload: () => Promise<void>;
    /** The list owner already settles failures from reload; this reports targeted reads. */
    onReadFailed?: (error: unknown) => void;
}>): () => void {
    return subscribeHomeAccountChange(event => {
        const held = params.readComments();
        if (event.reviewCommentChanges !== undefined) {
            const heldByKey = new Map<string, ReviewCommentV1>();
            for (let i = 0; i < held.length; i += 1) {
                const comment = held[i]!;
                const key = `${comment.reviewId ?? ''}\u0000${comment.id}`;
                if (!heldByKey.has(key)) heldByKey.set(key, comment);
            }
            const changes = event.reviewCommentChanges.filter(change => {
                const comment = heldByKey.get(`${change.reviewId}\u0000${change.commentId}`);
                return comment ? !includesChange(comment, change) : params.reviewId === change.reviewId;
            });
            readChangedComments(params.scope, changes, params.execute, params.onReadFailed);
            return;
        }
        // Legacy/coarse repair has no comment ids; re-read only the demanded Review slice.
        if (!event.entityIds) {
            void params.reload().catch(() => undefined);
            return;
        }
        const reviewIdSet = new Set<string>();
        if (params.reviewId) reviewIdSet.add(params.reviewId);
        else {
            for (let i = 0; i < held.length; i += 1) {
                const revId = held[i]!.reviewId;
                if (revId) reviewIdSet.add(revId);
            }
        }
        if (event.entityIds.some(id => reviewIdSet.has(id))) void params.reload().catch(() => undefined);
    }, { serverIds: [params.scope.serverId], artifactKinds: [REVIEW_ARTIFACT_KIND_V1], includeCatchUpPending: 'recovery' });
}
