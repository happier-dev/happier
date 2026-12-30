import { act } from 'react';
import renderer from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { ReviewCommentV1 } from '@happier-dev/plugin-sdk/reviews';
import { useLivePluginResourceProjection, type PluginUiResourceProjection } from '@happier-dev/plugin-ui/hostApi';
import { PluginHostApiProviderInternal } from '../../../../../../packages/plugin-ui/src/hostApi/context';
import { useReviewCommentProposalsForEntry, type ReviewCommentProposalReadV1 } from '@happier-dev/plugin-ui/hostApi';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { resetReviewRunCommentsForTests } from '@/sync/domains/reviews/comments/reviewRunComments';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { standardCleanup } from '@/dev/testkit';

const projection: PluginUiResourceProjection<Readonly<{ comments: readonly ReviewCommentV1[] }>> = {
    decode: content => JSON.parse(new TextDecoder().decode(content.bytes)),
};
installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); resetReviewRunCommentsForTests(); await fixture?.dispose(); fixture = undefined; });

describe('Review proposal Resource sharing', () => {
    it('shares one initial GET across two proposal consumers and the summary, then continues the same window', async () => {
        const accountId = 'alice';
        const reviewId = 'proposal-sharing-review';
        const url = 'https://github.com/example/repository/pull/42';
        const first = buildReviewCommentFixture({ id: 'first', reviewId, state: 'proposed',
            linkedRefs: [{ kind: 'pullRequest', url }] });
        const next = buildReviewCommentFixture({ ...first, id: 'next', threadId: 'next' });
        const opened = buildReviewCommentFixture({ ...first, id: 'already-open', threadId: 'already-open', state: 'open' });
        const resolved = buildReviewCommentFixture({ ...first, id: 'resolved', threadId: 'resolved', state: 'resolved' });
        const updated = buildReviewCommentFixture({ ...first, body: 'Updated finding', serverRevision: 2 });
        let firstPageFinding = first;
        let refreshFails = false;
        const requests: URL[] = [];
        let releaseInitial!: () => void;
        const initialResponse = new Promise<void>(resolve => { releaseInitial = resolve; });
        let continuationFails = true;
        // Only the Home HTTP boundary is substituted. The real Action front door,
        // Review content opener, transport, shared comment window and Resource all run.
        const artifact = createPlainArtifactHttpFixture({ id: reviewId, title: 'Review sharing', isDecrypted: true,
            rawHeader: { kind: 'review.v1', v: 1, reviewId, title: 'Review sharing' },
            body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 }, accountId);
        fixture = await createSessionFilesViewFixture({ request: async url => {
                const requestUrl = new URL(String(url));
                if (requestUrl.pathname !== '/v1/reviews/comments') return null;
                expect(requestUrl.searchParams.get('reviewId')).toBe(reviewId);
                requests.push(requestUrl);
                if (!requestUrl.searchParams.has('cursor')) {
                    await initialResponse;
                    if (refreshFails) return Response.json({ error: 'offline' }, { status: 503 });
                    return Response.json({ items: [firstPageFinding, opened, resolved].map(storePlainReviewCommentFixture), cursor: 'next-page' });
                }
                if (continuationFails) { continuationFails = false; return Response.json({ error: 'offline' }, { status: 503 }); }
                return Response.json({ items: [storePlainReviewCommentFixture(next)], cursor: null });
            } });
        fixture.artifacts.replaceStoredRow(artifact);
        const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createPluginReviewFindingsHostReadStore } = await import('./pluginReviewFindingsHostRead');
        const { serverId } = fixture.scope;
        const scope = { serverId, accountId };
        const execute = createFrontDoorUiActionExecutor(undefined, { serverId, expectedAccountId: accountId });
        const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const resourceStore = createPluginReviewFindingsHostReadStore({ lifetime });
        const hostApi = { executeAction: execute, readResource: async () => { throw new Error('Host Resource is bound'); } } as unknown as PluginUiHostApi;
        const reads = new Map<string, ReviewCommentProposalReadV1>();
        let summary: readonly ReviewCommentV1[] | undefined;
        function Proposal({ name }: Readonly<{ name: string }>) {
            reads.set(name, useReviewCommentProposalsForEntry({ reviewId,
                linkedSessionIds: ['session-1', 'session-2'], entry: { kind: 'pullRequest', url } }));
            return null;
        }
        function Summary() {
            summary = useLivePluginResourceProjection({ hostRead: 'reviews.comments.list', input: { reviewId } },
                projection, snapshot => snapshot.value?.comments).value;
            return null;
        }
        let tree: renderer.ReactTestRenderer | undefined;
        try {
            await act(async () => {
                tree = renderer.create(<PluginHostApiProviderInternal hostApi={hostApi} resourceStore={resourceStore}>
                    <Proposal name="overview" /><Summary /><Proposal name="publication" />
                </PluginHostApiProviderInternal>);
            });
            await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));
            await act(async () => { releaseInitial(); });
            await vi.waitFor(() => expect(reads.get('publication')?.status).toBe('ready'));
            await vi.waitFor(() => expect(summary).toHaveLength(3));
            expect(requests).toHaveLength(1);
            expect(reads.get('overview')?.proposals.map(comment => comment.id)).toEqual(['first', 'already-open']);
            expect(summary?.map(comment => comment.id)).toEqual(['first', 'already-open', 'resolved']);

            const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
            firstPageFinding = updated;
            refreshFails = true;
            await act(async () => publishHomeAccountChange(serverId, [reviewId], {
                changeKinds: ['artifact'], artifactKinds: ['review.v1'],
            }));
            await vi.waitFor(() => expect(reads.get('publication')?.status).toBe('failed'));
            expect(reads.get('publication')?.proposals[0]?.body).toBe(first.body);
            refreshFails = false;
            await act(async () => { reads.get('publication')?.loadMore?.(); });
            await vi.waitFor(() => expect(reads.get('publication')).toMatchObject({
                status: 'ready', proposals: [{ body: updated.body }, { id: 'already-open' }],
            }));
            expect(requests.map(request => request.searchParams.get('cursor'))).toEqual([null, null, null]);

            await act(async () => { reads.get('publication')?.loadMore?.(); });
            await vi.waitFor(() => expect(reads.get('publication')?.status).toBe('failed'));
            expect(reads.get('publication')?.proposals.map(comment => comment.id)).toEqual(['first', 'already-open']);
            expect(reads.get('publication')?.loadMore).toEqual(expect.any(Function));
            await act(async () => { reads.get('publication')?.loadMore?.(); });
            await vi.waitFor(() => expect(reads.get('publication')?.proposals.map(comment => comment.id)).toEqual(['first', 'already-open', 'next']));
            expect(reads.get('overview')?.proposals.map(comment => comment.id)).toEqual(['first', 'already-open', 'next']);
            expect(summary?.map(comment => comment.id)).toEqual(['first', 'already-open', 'resolved', 'next']);
            expect(reads.get('publication')?.loadMore).toBeUndefined();
            expect(requests.map(request => request.searchParams.get('cursor'))).toEqual([null, null, null, 'next-page', 'next-page']);
        } finally {
            releaseInitial();
            act(() => tree?.unmount());
            resourceStore.dispose();
        }
    });

    it('settles to failed in one read without a retry storm when initial proposal load fails, and recovers on explicit retry', async () => {
        const accountId = 'alice';
        const reviewId = 'proposal-failure-settle-review';
        const url = 'https://github.com/example/repository/pull/5';
        const proposal = buildReviewCommentFixture({ id: 'prop-1', reviewId, state: 'proposed',
            linkedRefs: [{ kind: 'pullRequest', url }] });
        let attempts = 0;
        let shouldFail = true;
        const artifact = createPlainArtifactHttpFixture({ id: reviewId, title: 'Review failure settle', isDecrypted: true,
            rawHeader: { kind: 'review.v1', v: 1, reviewId, title: 'Review failure settle' },
            body: JSON.stringify({ v: 1, rounds: [] }), headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 }, accountId);
        fixture = await createSessionFilesViewFixture({ request: async requestUrlInput => {
            const requestUrl = new URL(String(requestUrlInput));
            if (requestUrl.pathname !== '/v1/reviews/comments') return null;
            attempts += 1;
            // Break an unguarded retry storm after 3 failed attempts so RED fails fast instead of spinning.
            // Use 409 so HTTP transport retry does not mask the Resource store's own retry count.
            if (shouldFail && attempts <= 3) return Response.json({ error: 'comments_unavailable' }, { status: 409 });
            return Response.json({ items: [storePlainReviewCommentFixture(proposal)], cursor: null });
        } });
        fixture.artifacts.replaceStoredRow(artifact);
        const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { createPluginReviewFindingsHostReadStore } = await import('./pluginReviewFindingsHostRead');
        const { serverId } = fixture.scope;
        const scope = { serverId, accountId };
        const execute = createFrontDoorUiActionExecutor(undefined, { serverId, expectedAccountId: accountId });
        const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const resourceStore = createPluginReviewFindingsHostReadStore({ lifetime });
        const hostApi = { executeAction: execute, readResource: async () => { throw new Error('Host Resource is bound'); } } as unknown as PluginUiHostApi;
        let currentRead: ReviewCommentProposalReadV1 | undefined;
        function Proposal() {
            currentRead = useReviewCommentProposalsForEntry({ reviewId, linkedSessionIds: [], entry: { kind: 'pullRequest', url } });
            return null;
        }
        let tree: renderer.ReactTestRenderer | undefined;
        try {
            // Let the fixture's background Sync finish its initial connect wake before mounting
            // so an unrelated catch-up wake does not conflate with Resource-store retry counts.
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
            await act(async () => {
                tree = renderer.create(<PluginHostApiProviderInternal hostApi={hostApi} resourceStore={resourceStore}>
                    <Proposal />
                </PluginHostApiProviderInternal>);
            });
            await vi.waitFor(() => expect(currentRead?.status).toBe('failed'), { timeout: 2000 });
            expect(attempts).toBe(1);
            // Wait long enough that an unguarded invalidation loop or backoff reread would fire again.
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
            expect(attempts).toBe(1);
            expect(currentRead?.status).toBe('failed');
            expect(currentRead?.loadMore).toEqual(expect.any(Function));

            shouldFail = false;
            await act(async () => { currentRead?.loadMore?.(); });
            await vi.waitFor(() => expect(currentRead?.status).toBe('ready'), { timeout: 2000 });
            expect(attempts).toBe(2);
            expect(currentRead?.proposals.map(comment => comment.id)).toEqual(['prop-1']);
        } finally {
            act(() => tree?.unmount());
            resourceStore.dispose();
        }
    });
});
