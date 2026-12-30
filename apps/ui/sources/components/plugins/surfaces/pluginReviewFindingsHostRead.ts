import { createPluginUiResourceStore, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceRefreshOptions } from '@happier-dev/plugin-ui/hostApi';
import type { HappierReviewFindingWindow } from '@happier-dev/plugin-ui';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { projectReviewFindingRoots } from '@/components/reviews/finding/reviewFindingRoots';
import { observeReviewCommentChanges } from '@/sync/domains/reviews/comments/commentChanges';
import {
    ensureReviewRunComments, loadReviewRunComments, loadMoreReviewRunComments, markReviewRunCommentsFailed,
    readReviewRunComments, subscribeReviewRunComments,
} from '@/sync/domains/reviews/comments/reviewRunComments';

/** Admitted Resources borrow the same finite window and pushed revisions as native Reviews. */
export function createPluginReviewFindingsHostReadStore(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
}>): PluginUiResourceStore {
    const targetFor = (resource: Parameters<PluginUiResourceStore['getEntry']>[0]) => {
        if (typeof resource === 'string' || !('hostRead' in resource) || resource.hostRead !== 'reviews.comments.list') {
            throw Object.assign(new Error('Unsupported Review finding read'), { code: 'unsupported_method', retryable: false });
        }
        return { scope: input.lifetime.scope, reviewId: resource.input.reviewId };
    };
    const store = createPluginUiResourceStore({ accountLifetime: input.lifetime, client: {
        async readResource(resource) {
            const target = targetFor(resource);
            // Once loaded, the owner can project its current rows even while a continuation is pending.
            // A settled failure also stays visible until explicit recovery.
            let snapshot = readReviewRunComments(target);
            if (snapshot.status === 'idle' || snapshot.status === 'loading') {
                try { await ensureReviewRunComments(target); }
                catch (error) {
                    throw error instanceof Error ? Object.assign(error, { retryable: false })
                        : Object.assign(new Error('review_run_comments_unavailable'), { retryable: false });
                }
                snapshot = readReviewRunComments(target);
            }
            const window = { ...snapshot,
                ...projectReviewFindingRoots(target.reviewId, snapshot.comments) } satisfies HappierReviewFindingWindow;
            const bytes = new TextEncoder().encode(JSON.stringify(window));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
        async watchResource(resource, listener, options) {
            if (options?.signal?.aborted) return { dispose() {} };
            const target = targetFor(resource);
            const unsubscribe = subscribeReviewRunComments(target, () => {
                const snapshot = readReviewRunComments(target);
                if (snapshot.status === 'loaded' || snapshot.status === 'failed') {
                    listener({ kind: 'invalidated' });
                }
            });
            const release = observeReviewCommentChanges({ ...target,
                readComments: () => readReviewRunComments(target).comments,
                reload: () => loadReviewRunComments(target),
                // The window owner keeps the read's typed cause beside its rows or withdraws them; pass it unchanged.
                onReadFailed: error => markReviewRunCommentsFailed(target, error),
            });
            const dispose = () => {
                release(); unsubscribe(); options?.signal?.removeEventListener('abort', dispose);
            };
            options?.signal?.addEventListener('abort', dispose, { once: true });
            if (options?.signal?.aborted) dispose();
            return { dispose };
        },
    } });
    return {
        getEntry(resource) {
            const entry = store.getEntry(resource);
            const refresh = async (options?: PluginUiResourceRefreshOptions) => {
                await (options?.continuation ? loadMoreReviewRunComments : loadReviewRunComments)(targetFor(resource));
                return entry.refresh();
            };
            return { ...entry, refresh, select(projection, selector) {
                return { ...entry.select(projection, selector), refresh: async (options?: PluginUiResourceRefreshOptions) => { await refresh(options); } };
            } };
        },
        dispose: store.dispose,
    } satisfies PluginUiResourceStore;
}
