import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { createDeferred, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

function reviewArtifact(id: string): Extract<DecryptedArtifact, { isDecrypted: true }> {
    return { id, title: 'Captured review', isDecrypted: true, ownerAccountId: 'alice', access: 'owner', storageMode: 'plain',
        header: { kind: 'review.v1', v: 1, reviewId: id, title: 'Captured review' },
        body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
}

function detailResponse(artifact: Extract<DecryptedArtifact, { isDecrypted: true }>) {
    const reviewId = artifact.id;
    return { review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
        counts: { total: 0, needsDecision: 0 } },
        human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 1,
            reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
        contentArtifact: projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture(artifact, 'alice')) };
}

it('opens a known Review from one bundled detail read without a standalone Artifact body read', async () => {
    const artifact = reviewArtifact('bundled-review-latency');
    const requests: { path: string; search: string; body: unknown }[] = [];
    fixture = await createSessionFilesViewFixture({ request: async (url, init) => {
        const { pathname: path, search } = new URL(String(url));
        requests.push({ path, search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
        if (path === '/v1/reviews/get') return Response.json(detailResponse(artifact));
        if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
        return null;
    } });
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    const { ArtifactView } = await import('@/components/artifacts/ArtifactView');
    const screen = await fixture.render(<ArtifactView artifactId={artifact.id}
        artifact={{ ...artifact, body: undefined, sourceServerId: fixture.scope.serverId }} presentation="page" />);
    try {
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
        const key = reviewDetailKey({ serverId: fixture.scope.serverId, accountId: 'alice' }, artifact.id);
        await waitForHomeGovernance(() => expect(['ready', 'error']).toContain(getReviewDetailSnapshot(key).status));
        expect(getReviewDetailSnapshot(key).error).toBeNull();
        expect(screen.findByTestId('review-detail:tab:changes')).not.toBeNull();
        expect(requests.filter(request => request.path === '/v1/reviews/get').map(({ search, body }) => ({ search, body })))
            .toEqual([{ search: '?includeContentArtifact=true', body: { reviewId: artifact.id } }]);
        expect(requests.filter(request => request.path === '/v1/artifacts/read')).toEqual([]);
    } finally { await screen.unmount(); }
});

it('lets the reader open Changes from its ready record while person metadata is still pending', async () => {
    const artifact = reviewArtifact('record-first-review-latency');
    const metadata = createDeferred<void>();
    const artifactReads: unknown[] = [];
    fixture = await createSessionFilesViewFixture({ request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/artifacts/read') artifactReads.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
        if (path === '/v1/reviews/get') {
            await metadata.promise;
            const response = detailResponse(artifact);
            return Response.json({ ...response, contentArtifact: undefined, human: { ...response.human,
                verdicts: [{ accountId: 'alice', roundOrdinal: 1, verdict: 'approve', revision: 1, submittedAt: 2,
                    content: { t: 'plain', v: { reviewId: artifact.id, roundOrdinal: 1, accountId: 'alice', revision: 1, body: 'Looks good' } } }] } });
        }
        if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
        return null;
    } });
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    const { ReviewDetailHost } = await import('./ReviewDetailHost');
    const screen = await fixture.render(<ReviewDetailHost artifact={{ ...artifact, sourceServerId: fixture.scope.serverId }}
        bodyState="ready" onRetry={() => {}} />);
    try {
        expect(screen.findByTestId('review-detail:tab:changes')).not.toBeNull();
        await screen.pressByTestIdAsync('review-detail:tab:changes');
        expect(screen.findByTestId('review-changes-unavailable')).not.toBeNull();
        expect(screen.findByTestId('review-detail:edit-reviewers')).toBeNull();
        metadata.resolve();
        const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(reviewDetailKey({ serverId: fixture!.scope.serverId, accountId: 'alice' }, artifact.id))
            .data?.human.verdicts[0]?.body).toBe('Looks good'));
        expect(artifactReads.length).toBeGreaterThan(0);
        expect(artifactReads.filter(input => (input as { projection?: string })?.projection !== 'headers')).toEqual([]);
    } finally { metadata.resolve(); await screen.unmount(); }
});

it('opens the latest Review while its collection title headers are still pending', async () => {
    const artifact = reviewArtifact('latest-before-headers');
    const headers = createDeferred<void>();
    const artifactReads: unknown[] = [];
    const reviewReads: string[] = [];
    fixture = await createSessionFilesViewFixture({ request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/artifacts/read') {
            artifactReads.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
            await headers.promise;
            return null;
        }
        const response = detailResponse(artifact);
        if (path === '/v1/reviews/list') return Response.json({ items: [{ ...response.review, needsYou: response.human.needsYou }], cursor: null });
        if (path === '/v1/reviews/get') { reviewReads.push(new URL(String(url)).search); return Response.json(response); }
        if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
        return null;
    } });
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    const { ReviewsListHost } = await import('../ReviewsListHost');
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    const screen = await fixture.render(<AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
        <ReviewsListHost />
    </AppShellColumnContext.Provider>);
    try {
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() => expect(screen.findByTestId('review-detail:header')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Captured review');
        expect(reviewReads).toEqual(['?includeContentArtifact=true']);
        expect(artifactReads.filter(input => (input as { projection?: string })?.projection !== 'headers')).toEqual([]);
    } finally { headers.resolve(); await screen.unmount(); }
});
