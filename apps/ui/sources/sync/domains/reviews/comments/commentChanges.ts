import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1, type ReviewCommentGetResponseV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ReviewCommentUiActionExecutor } from './api';
import { recordReviewCommentWrites, resolveReviewCommentExecutor } from './reviewRunComments';

const changedCommentReads = new Map<string, Promise<ReviewCommentV1>>();

/** Shared finite reads keep two mounted views from opening the same changed comment twice. */
function readChangedComment(scope: ServerAccountScope, commentId: string, reviewId: string | undefined, revision: number,
    execute?: ReviewCommentUiActionExecutor, appearanceCount?: number): Promise<ReviewCommentV1> {
    const key = `${serverAccountScopeKeySuffix(scope)}\u0000${commentId}`;
    const pending = changedCommentReads.get(key);
    if (pending) return pending.then(comment =>
        comment.serverRevision >= revision && (appearanceCount === undefined || (comment.appearances?.length ?? 0) >= appearanceCount)
            ? comment : readChangedComment(scope, commentId, reviewId, revision, execute, appearanceCount));
    const result = Promise.resolve().then(async () => {
        const response = await resolveReviewCommentExecutor(scope, execute)('reviews.comments.get', { commentId, ...(reviewId ? { reviewId } : {}), includeHistory: true }) as ReviewCommentGetResponseV1;
        recordReviewCommentWrites([response.comment], scope);
        return response.comment;
    }).finally(() => { if (changedCommentReads.get(key) === result) changedCommentReads.delete(key); });
    changedCommentReads.set(key, result);
    return result;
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
            const changes = event.reviewCommentChanges.filter(change => params.reviewId === change.reviewId
                || heldByKey.has(`${change.reviewId ?? ''}\u0000${change.commentId}`));
            // Once a wave exceeds one list page, the canonical page read is cheaper than
            // opening each record separately. Decide before issuing any targeted reads.
            if (changes.length > REVIEW_COMMENT_LIST_PAGE_LIMIT_MAX_V1) {
                void params.reload().catch(() => undefined);
                return;
            }
            for (const change of changes) {
                const comment = heldByKey.get(`${change.reviewId ?? ''}\u0000${change.commentId}`);
                if (comment && comment.serverRevision >= change.serverRevision
                    && (change.appearanceCount === undefined || (comment.appearances?.length ?? 0) >= change.appearanceCount)) continue;
                void readChangedComment(params.scope, change.commentId, change.reviewId, change.serverRevision, params.execute,
                    change.appearanceCount).catch(error => params.onReadFailed?.(error));
            }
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
