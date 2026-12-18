import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionListResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { ReviewListRequestV1Schema, ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await import('@/sync/ops/actions/defaultActionExecutor');
const { clearDiscussionRepositoryRegistryForTests } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
const { useMyWorkSources } = await import('./useMyWorkSources');

afterEach(async () => { standardCleanup(); clearDiscussionRepositoryRegistryForTests(); await homes.reset(); });

function discussionPage(id: string, accountId: string, nextCursor: string | null) {
    return DiscussionListResponseV1Schema.parse({ discussions: [{ id, ownerAccountId: accountId, encryptionMode: 'plain', anchor: null,
        access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null,
        titleContent: { t: 'plain', v: { v: 1, title: id } }, latestMessage: { id: 'root', localId: id, seq: 1, authorAccountId: accountId,
            accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 1 },
        messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0, openCommentCount: null,
        recentAuthorAccountIds: [accountId], archivedAt: null, capabilities: { postMessages: true, rename: true,
            archive: true, restore: false, askAgent: false, sendToSession: false, manageAccess: false, leave: false } }], nextCursor });
}

function reviewPage(id: string, cursor: string | null) {
    return ReviewListResponseV1Schema.parse({ items: [{ reviewId: id, projectSourceId: null, workflowId: null, subjectKind: 'repository',
        sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
        counts: { total: 1, needsDecision: 0 }, needsYou: { reviewId: id, roundOrdinal: 1, reason: 'review_needs_you',
            needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }], cursor });
}

describe('My work mixed collection', () => {
    it('does not create or read a list client for an unselected kind', async () => {
        const home = await homes.addHome({ name: 'Home', serverUrl: 'https://mixed-hidden.test', accountId: 'alice', currentAccount: true });
        const selected = [home];
        const { useServerCredentialAccountScopeStates } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const discussionClient = vi.spyOn(await import('@/sync/api/discussions/discussionActions'), 'createDiscussionClient');
        const actionClient = vi.spyOn(await import('@/sync/ops/actions/scopedHomeActionExecutor'), 'scopedHomeActionExecutor');
        const reviewClients = () => actionClient.mock.calls.filter(([, options]) => options?.hostActionApprovalLifetime?.actionId === 'reviews.list');
        const reviewList = await import('@/sync/store/domains/reviews/list');
        const reviewKey = vi.spyOn(reviewList, 'reviewListKey');
        const reviewSnapshot = vi.spyOn(reviewList, 'getReviewListSnapshot');
        homes.answer(home, `GET ${DISCUSSION_HTTP_PATHS_V1.collection}`, { body: discussionPage('alice', 'alice', null) });
        homes.answer(home, 'POST /v1/reviews/list', { body: reviewPage('alice-review', null) });
        const hook = await renderHook(input => ({
            home: useServerCredentialAccountScopeStates(selected).get(home),
            work: useMyWorkSources(selected, input),
        }), { initialProps: { active: true, discussions: false, reviews: false } });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().home?.resolution.kind).toBe('bound'));
            expect(discussionClient).toHaveBeenCalledTimes(0);
            expect(reviewClients()).toHaveLength(0);
            expect(reviewKey).toHaveBeenCalledTimes(0);
            expect(reviewSnapshot).toHaveBeenCalledTimes(0);

            await hook.rerender({ active: true, discussions: true, reviews: false });
            await waitForHomeGovernance(() => expect(hook.getCurrent().work.snapshots[0]?.snapshot.status).toBe('ready'));
            expect(discussionClient).toHaveBeenCalledTimes(1);
            expect(reviewClients()).toHaveLength(0);
            expect(reviewKey).toHaveBeenCalledTimes(0);
            expect(reviewSnapshot).toHaveBeenCalledTimes(0);

            await hook.rerender({ active: true, discussions: false, reviews: true });
            await waitForHomeGovernance(() => expect(hook.getCurrent().work.snapshots[0]?.snapshot.status).toBe('ready'));
            expect(discussionClient).toHaveBeenCalledTimes(1);
            expect(reviewClients()).toHaveLength(1);
            expect(reviewKey).toHaveBeenCalled();
            expect(reviewSnapshot).toHaveBeenCalled();
        } finally {
            await hook.unmount();
            discussionClient.mockRestore();
            actionClient.mockRestore();
            reviewKey.mockRestore();
            reviewSnapshot.mockRestore();
        }
    });

    it('keeps the signed-out Home visible without making list requests for it', async () => {
        const home = await homes.addHome({ name: 'Signed out', serverUrl: 'https://mixed-signed-out.test', accountId: null });
        const hook = await renderHook(() => useMyWorkSources([home], { active: true, discussions: true, reviews: true }));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().unboundHomes).toEqual(new Map([[home, { kind: 'signed_out' }]]));
            });
            expect(homes.requests.filter(request => request.path.includes('/v1/discussions') || request.path.includes('/v1/reviews'))).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('demands only shown kinds, retains successful Homes during a scoped failure, and pages each source independently', async () => {
        const left = await homes.addHome({ name: 'Left', serverUrl: 'https://mixed-left.test', accountId: 'alice', currentAccount: true });
        const right = await homes.addHome({ name: 'Right', serverUrl: 'https://mixed-right.test', accountId: 'bea' });
        let failRightReview = true;
        for (const [serverId, who] of [[left, 'alice'], [right, 'bea']] as const) {
            homes.answer(serverId, `GET ${DISCUSSION_HTTP_PATHS_V1.collection}`, { select: (_input, request) => {
                const params = new URL(request.url).searchParams;
                expect(params.get('scope')).toBe('myWork');
                return { body: params.has('cursor') ? discussionPage(`${who}-later`, who, null) : discussionPage(who, who, 'more') };
            } });
            homes.answer(serverId, 'POST /v1/reviews/list', { select: input => {
                const query = ReviewListRequestV1Schema.parse(input);
                expect(query.scope).toBe('myWork');
                if (serverId === right && failRightReview) return { status: 500, body: { error: 'internal_error' } };
                return { body: query.cursor ? reviewPage(`${who}-review-later`, null) : reviewPage(`${who}-review`, 'more') };
            } });
        }

        const selected = [left, right];
        const visible = { active: true, discussions: true, reviews: false };
        const requestsAt = (pathname: string) => homes.requests.filter(({ path }) => path.split('?')[0] === pathname);
        const hook = await renderHook(input => useMyWorkSources(selected, input), { initialProps: { ...visible, active: false } });
        try {
            const discussions = () => hook.getCurrent().snapshots.filter(entry => entry.kind === 'discussions');
            const reviews = () => hook.getCurrent().snapshots.filter(entry => entry.kind === 'reviews');
            expect(discussions().every(entry => entry.snapshot.status === 'idle')).toBe(true);
            expect(requestsAt(DISCUSSION_HTTP_PATHS_V1.collection)).toEqual([]);

            await hook.rerender(visible);
            await waitForHomeGovernance(() => expect(discussions().flatMap(entry => entry.snapshot.items.map(row => row.id)).sort()).toEqual(['alice', 'bea']));
            expect(requestsAt('/v1/reviews/list')).toEqual([]);
            expect(requestsAt(DISCUSSION_HTTP_PATHS_V1.attention)).toEqual([]);

            const all = { ...visible, reviews: true };
            await hook.rerender(all);
            await waitForHomeGovernance(() => expect(reviews().find(entry => entry.source.binding.serverId === right)?.snapshot.status).toBe('error'));
            expect(reviews().find(entry => entry.source.binding.serverId === left)?.snapshot.items?.map(row => row.reviewId)).toEqual(['alice-review']);
            expect(discussions().every(entry => entry.snapshot.status === 'ready')).toBe(true);
            expect(requestsAt(DISCUSSION_HTTP_PATHS_V1.collection)).toHaveLength(2);

            failRightReview = false;
            await act(async () => { await reviews().find(entry => entry.source.binding.serverId === right)!.source.retry(); });
            await act(async () => { await reviews().find(entry => entry.source.binding.serverId === right)!.source.loadMore(); });
            const { reviewRows } = hook.getCurrent();
            await act(async () => { await discussions().find(entry => entry.source.binding.serverId === left)!.source.loadMore(); });
            expect(reviewRows).toHaveLength(3);
            expect(hook.getCurrent().reviewRows).toBe(reviewRows);
            expect(reviews().find(entry => entry.source.binding.serverId === right)?.snapshot.items?.map(row => row.reviewId)).toEqual(['bea-review', 'bea-review-later']);
            expect(discussions().flatMap(entry => entry.snapshot.items.map(row => row.id)).sort()).toEqual(['alice', 'alice-later', 'bea']);
            expect(requestsAt('/v1/reviews/list')).toHaveLength(4);
            expect(requestsAt(DISCUSSION_HTTP_PATHS_V1.collection)).toHaveLength(3);
            await hook.rerender({ ...all, active: false });
            const covered = hook.getCurrent().snapshots;
            await act(async () => {
                await discussions().find(entry => entry.source.binding.serverId === right)!.source.loadMore();
            });
            expect(hook.getCurrent().snapshots).toBe(covered);
            await hook.rerender(all);
            expect(discussions().flatMap(entry => entry.snapshot.items.map(row => row.id)).sort())
                .toEqual(['alice', 'alice-later', 'bea', 'bea-later']);
            expect(requestsAt(DISCUSSION_HTTP_PATHS_V1.attention)).toEqual([]);
        } finally { await hook.unmount(); }
    });
});
