import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { ChangesResponseSchema, CurrentCursorResponseSchema } from '@happier-dev/protocol/changes';
import { createDeferred, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
// Resolve the lazy Changes graph before cases assert the tab's first frame (cold transforms outlast one press).
await import('../ReviewChangesHost');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

function reviewArtifact(id: string, title = 'Captured review'): Extract<DecryptedArtifact, { isDecrypted: true }> {
    return { id, title, isDecrypted: true, ownerAccountId: 'alice', access: 'owner', storageMode: 'plain',
        header: { kind: 'review.v1', v: 1, reviewId: id, title },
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

/** The stored rows predate the page: the Account's standby catch-up has no Artifact change to publish while a Review opens. */
function respondUnchangedAccount(path: string, searchParams: URLSearchParams): Response | null {
    if (path === '/v2/cursor') return Response.json(CurrentCursorResponseSchema.parse({ cursor: 0, changesFloor: 0 }));
    if (path === '/v2/changes') return Response.json(ChangesResponseSchema.parse({
        changes: [], nextCursor: Number(searchParams.get('after') ?? 0),
    }));
    return null;
}

it('explains a body read refusal when opening a Review by id and opens its recovered content on retry', async () => {
    const artifact = reviewArtifact('review-id-body-retry');
    let refused = true;
    fixture = await createSessionFilesViewFixture({ request: async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/reviews/get') {
            const response = detailResponse(artifact);
            return Response.json(refused ? { ...response, contentArtifact: undefined } : response);
        }
        if (path === `/v1/artifacts/${artifact.id}` && refused) {
            return Response.json({ error: 'database_transaction_conflict_exhausted', statusCode: 503 }, { status: 503 });
        }
        if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
        return null;
    } });
    const { ReviewDetailHost } = await import('./ReviewDetailHost');
    const screen = await fixture.render(<ReviewDetailHost reviewId={artifact.id} />);
    try {
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
        const key = reviewDetailKey({ serverId: fixture.scope.serverId, accountId: 'alice' }, artifact.id);
        await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).status).toBe('ready'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('review-detail:failed-action')).not.toBeNull());
        await screen.pressByTestIdAsync('review-detail:failed-details-toggle');
        expect(screen.getTextContent()).toContain('database_transaction_conflict_exhausted');
        expect(screen.getTextContent()).not.toContain('Captured review');
        refused = false;
        await screen.pressByTestIdAsync('review-detail:failed-action');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Captured review'));
        expect(screen.findByTestId('review-detail:failed')).toBeNull();
    } finally { await screen.unmount(); }
});

it.each(['metadata', 'body'] as const)('preserves the typed %s failure in a cold comments window', async refusedRead => {
    const artifact = reviewArtifact(`cold-${refusedRead}-refused-review`);
    const detailGate = createDeferred<void>();
    let commentsRequested = false;
    const { buildReviewCommentFixture, storePlainReviewCommentFixture } = await import('@/dev/testkit/fixtures/reviewComments');
    const stored = storePlainReviewCommentFixture(buildReviewCommentFixture({ reviewId: artifact.id, accountId: 'alice' }));
    const refuseRead = () => Response.json({ error: 'database_transaction_conflict_exhausted', statusCode: 503 }, { status: 503 });
    fixture = await createSessionFilesViewFixture({ request: async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/reviews/get') {
            await detailGate.promise;
            return refusedRead === 'metadata' ? refuseRead() : Response.json({ ...detailResponse(artifact), contentArtifact: undefined });
        }
        if (path === `/v1/artifacts/${artifact.id}`) return refuseRead();
        if (path === '/v1/reviews/comments') {
            commentsRequested = true;
            return Response.json({ items: [stored], cursor: 'next' });
        }
        return null;
    } });
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { observeReviewDetail, openedReviewDetailContent } = await import('@/sync/engine/reviews/detail');
    const { reviewDetailKey, subscribeReviewDetail } = await import('@/sync/store/domains/reviews/detail');
    const { createReviewCommentExecutor, loadReviewRunComments, readReviewRunComments, subscribeReviewRunComments } =
        await import('@/sync/domains/reviews/comments/reviewRunComments');
    const target = { scope: { serverId: fixture.scope.serverId, accountId: 'alice' }, reviewId: artifact.id };
    const stopSnapshot = subscribeReviewDetail(reviewDetailKey(target.scope, target.reviewId), () => {});
    const stopDetail = observeReviewDetail(target.scope, target.reviewId, { includeRecord: true });
    const stopComments = subscribeReviewRunComments(target, () => {});
    try {
        const pending = loadReviewRunComments({ ...target,
            execute: createReviewCommentExecutor(target.scope, openedReviewDetailContent(target.scope, target.reviewId)) });
        await waitForHomeGovernance(() => expect(commentsRequested).toBe(true));
        detailGate.resolve();
        await expect(pending).rejects.toMatchObject({ errorCode: 'database_transaction_conflict_exhausted' });
        expect(readReviewRunComments(target)).toMatchObject({
            status: 'failed', comments: [], cursor: null,
            failure: { errorCode: 'database_transaction_conflict_exhausted' },
        });
    } finally {
        detailGate.resolve();
        stopComments();
        stopDetail();
        stopSnapshot();
    }
});

it('opens a known Review from one bundled detail read without a standalone Artifact body read', async () => {
    const artifact = reviewArtifact('bundled-review-latency');
    const detailResponseGate = createDeferred<void>();
    const requests: { path: string; search: string; body: unknown }[] = [];
    fixture = await createSessionFilesViewFixture({ request: async (url, init) => {
        const { pathname: path, search } = new URL(String(url));
        requests.push({ path, search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
        if (path === '/v1/reviews/get') {
            await detailResponseGate.promise;
            return Response.json(detailResponse(artifact));
        }
        if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
        return null;
    } });
    const { ArtifactView } = await import('@/components/artifacts/ArtifactView');
    const screen = await fixture.render(<ArtifactView artifactId={artifact.id}
        artifact={{ ...artifact, body: undefined, sourceServerId: fixture.scope.serverId }} presentation="page" />);
    try {
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
        const key = reviewDetailKey({ serverId: fixture.scope.serverId, accountId: 'alice' }, artifact.id);
        await waitForHomeGovernance(() => expect(requests.filter(request =>
            request.path === '/v1/reviews/get' || request.path === '/v1/reviews/comments').map(request => request.path).sort())
            .toEqual(['/v1/reviews/comments', '/v1/reviews/get']));
        detailResponseGate.resolve();
        await waitForHomeGovernance(() => expect(['ready', 'error']).toContain(getReviewDetailSnapshot(key).status));
        expect(getReviewDetailSnapshot(key).error).toBeNull();
        expect(screen.findByTestId('review-detail:tab:changes')).not.toBeNull();
        expect(requests.filter(request => request.path === '/v1/reviews/get').map(({ search, body }) => ({ search, body })))
            .toEqual([{ search: '?includeContentArtifact=true', body: { reviewId: artifact.id } }]);
        expect(requests.filter(request => request.path === '/v1/artifacts/read'
            || request.path === `/v1/artifacts/${artifact.id}`)).toEqual([]);
    } finally { detailResponseGate.resolve(); await screen.unmount(); }
});

it('publishes unrelated My Work rows while the selected Review body is held', async () => {
    const selected = reviewArtifact('generic-cold-review');
    const artifact = { ...selected, body: `${selected.body}${' '.repeat(96 * 1024)}` };
    const other = reviewArtifact('another-my-work-review', 'Unrelated ready Review');
    const releaseBody = createDeferred<void>();
    const reads: { projection?: string; artifactIds: string[] }[] = [];
    const reviewReads: string[] = [];
    fixture = await createSessionFilesViewFixture({ request: async (url, init) => {
        const { pathname, search, searchParams } = new URL(String(url));
        const unchanged = respondUnchangedAccount(pathname, searchParams);
        if (unchanged) return unchanged;
        if (pathname === `/v1/artifacts/${artifact.id}`) {
            reads.push({ artifactIds: [artifact.id] });
            await releaseBody.promise;
        }
        if (pathname === '/v1/artifacts/read') {
            const input = JSON.parse(String(init?.body)) as typeof reads[number];
            reads.push(input);
            if (input.projection !== 'headers' && input.artifactIds.includes(artifact.id)) await releaseBody.promise;
        }
        if (pathname === '/v1/reviews/list') {
            return Response.json({ items: [artifact, other].map(row => {
                const { review, human } = detailResponse(row);
                return { ...review, needsYou: human.needsYou };
            }), cursor: null });
        }
        if (pathname === '/v1/reviews/get') {
            reviewReads.push(pathname + search);
            return Response.json({ ...detailResponse(artifact), contentArtifact: undefined });
        }
        if (pathname === '/v1/reviews/comments') {
            reviewReads.push(pathname);
            return Response.json({ items: [], cursor: null });
        }
        return null;
    } });
    for (const row of [artifact, other]) fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(row, 'alice'));
    const { ArtifactView } = await import('@/components/artifacts/ArtifactView');
    const { refreshReviewList } = await import('@/sync/engine/reviews/list');
    const { getReviewListSnapshot, reviewListKey } = await import('@/sync/store/domains/reviews/list');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { readReviewRunComments } = await import('@/sync/domains/reviews/comments/reviewRunComments');
    const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
    const { useArtifact } = await import('@/sync/domains/state/storage');
    const selection = { scope: 'myWork' as const, limit: REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 };
    const key = reviewListKey(scope, selection);
    function ActiveArtifactEntry() {
        return <ArtifactView artifactId={artifact.id} artifact={useArtifact(artifact.id)} presentation="page" />;
    }
    const screen = await fixture.render(<ActiveArtifactEntry />);
    try {
        await waitForHomeGovernance(() => expect(reads.some(read => read.artifactIds.includes(artifact.id))).toBe(true));
        const myWork = refreshReviewList(scope, selection);
        try {
            await waitForHomeGovernance(() => expect(reads.filter(read => read.projection === 'headers')
                .flatMap(read => read.artifactIds)).toEqual([other.id]));
            // My Work consumes this page and its titles directly, even while it refreshes.
            await vi.waitFor(() => {
                const page = getReviewListSnapshot(key);
                expect(page.items?.map(row => row.reviewId), 'first My Work page while the selected body is held')
                    .toContain(other.id);
                expect(page.openedTitles?.get(other.id)).toBe(other.title);
                expect(page.openedTitles?.has(artifact.id)).toBe(false);
            }, { timeout: 5000 });
        } finally {
            releaseBody.resolve();
            await myWork;
        }
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('review-detail:header')).not.toBeNull();
            expect(readReviewRunComments({ scope, reviewId: artifact.id }).status).toBe('loaded');
        });
        expect(getReviewListSnapshot(key).openedTitles).toEqual(new Map([
            [artifact.id, artifact.title], [other.id, other.title],
        ]));
        expect(reads.filter(read => read.projection === 'headers').flatMap(read => read.artifactIds)).toEqual([other.id]);
        expect(reads.filter(read => !read.projection).flatMap(read => read.artifactIds)).toEqual([artifact.id]);
        expect(reviewReads.sort()).toEqual(['/v1/reviews/comments', '/v1/reviews/get']);
    } finally { releaseBody.resolve(); await screen.unmount(); }
});

it('revalidates the opened Review on a warm mount without reading its Artifact again', async () => {
    const artifact = reviewArtifact('reopened-review-latency');
    const baseline = detailResponse(artifact);
    const { computeReviewContentArtifactTagV1 } = await import('@happier-dev/protocol/reviews/reviewListV1');
    const tag = computeReviewContentArtifactTagV1(ArtifactHttpReadV1Schema.parse(baseline.contentArtifact));
    const reads: string[] = [];
    const standalone: string[] = [];
    let reopening = false;
    fixture = await createSessionFilesViewFixture({ request: async (url, init) => {
        const { pathname, searchParams } = new URL(String(url));
        const unchanged = respondUnchangedAccount(pathname, searchParams);
        if (unchanged) return unchanged;
        if (pathname === '/v1/reviews/get') {
            reads.push(searchParams.get('knownContentArtifactTag') ?? 'cold');
            if (searchParams.get('knownContentArtifactTag') === tag) {
                return Response.json({ ...baseline, contentArtifact: undefined, contentArtifactUnchanged: true });
            }
            return Response.json(baseline);
        }
        if (reopening && (pathname === `/v1/artifacts/${artifact.id}`
            || pathname === '/v1/artifacts/read' && JSON.parse(String(init?.body)).artifactIds.includes(artifact.id))) {
            standalone.push(pathname);
        }
        if (pathname === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
        return null;
    } });
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    const { ArtifactView } = await import('@/components/artifacts/ArtifactView');
    const { storage } = await import('@/sync/domains/state/storage');
    const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
    const { readReviewRunComments } = await import('@/sync/domains/reviews/comments/reviewRunComments');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
    const key = reviewDetailKey(scope, artifact.id);
    const cold = await fixture.render(<ArtifactView artifactId={artifact.id}
        artifact={{ ...artifact, body: undefined, sourceServerId: scope.serverId }} presentation="page" />);
    try {
        await waitForHomeGovernance(() => expect(storage.getState().artifacts[artifact.id]?.body).toBe(artifact.body));
        await waitForHomeGovernance(() => expect(readReviewRunComments({ scope, reviewId: artifact.id }).status).toBe('loaded'));
    } finally { await cold.unmount(); }
    expect(getReviewDetailSnapshot(key).status).toBe('idle');
    reopening = true;
    const warm = await fixture.render(<ArtifactView artifactId={artifact.id}
        artifact={storage.getState().artifacts[artifact.id]} presentation="page" />);
    try {
        await waitForHomeGovernance(() => expect(getReviewDetailSnapshot(key).status).toBe('ready'));
        await waitForHomeGovernance(() => expect(readReviewRunComments({ scope, reviewId: artifact.id }).status).toBe('loaded'));
        expect(warm.getTextContent()).toContain('Captured review');
        expect(reads).toEqual(['cold', tag]);
        expect(standalone).toEqual([]);
    } finally { await warm.unmount(); }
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
        const { pathname: path, searchParams } = new URL(String(url));
        const unchanged = respondUnchangedAccount(path, searchParams);
        if (unchanged) return unchanged;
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

/** `/reviews` opening its latest Review in place from the bundled detail, with its comments presented. */
async function renderLatestOpened(artifact: Extract<DecryptedArtifact, { isDecrypted: true }>, comments: readonly unknown[],
    stored: readonly Extract<DecryptedArtifact, { isDecrypted: true }>[] = [artifact]) {
    const headerReads: string[] = [];
    fixture = await createSessionFilesViewFixture({ request: async (url, init) => {
        const { pathname: path, searchParams } = new URL(String(url));
        const unchanged = respondUnchangedAccount(path, searchParams);
        if (unchanged) return unchanged;
        if (path === '/v1/artifacts/read') {
            headerReads.push(...((typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as { artifactIds?: string[] }).artifactIds ?? []);
        }
        const response = detailResponse(artifact);
        if (path === '/v1/reviews/list') return Response.json({ items: [{ ...response.review, needsYou: response.human.needsYou }], cursor: null });
        if (path === '/v1/reviews/get') return Response.json(response);
        if (path === '/v1/reviews/comments') return Response.json({ items: comments, cursor: null });
        return null;
    } });
    for (const row of stored) fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(row, 'alice'));
    const { ReviewsListHost } = await import('../ReviewsListHost');
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const screen = await fixture.render(<PluginSurfaceFocusEligibilityProvider active presentationActive>
        <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}><ReviewsListHost /></AppShellColumnContext.Provider>
    </PluginSurfaceFocusEligibilityProvider>);
    const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { readReviewRunComments } = await import('@/sync/domains/reviews/comments/reviewRunComments');
    await waitForHomeGovernance(() => expect(readReviewRunComments({ scope, reviewId: artifact.id }).status).toBe('loaded'));
    return { screen, scope, headerReads };
}

it('lends a Review\'s bundled codec only to its own comment list, never to another Review or another Account', async () => {
    const artifact = reviewArtifact('lent-codec-review');
    const other = reviewArtifact('lent-codec-other');
    const { buildReviewCommentFixture, storePlainReviewCommentFixture } = await import('@/dev/testkit/fixtures/reviewComments');
    const listed = storePlainReviewCommentFixture(buildReviewCommentFixture({ id: 'bundled-comment', reviewId: artifact.id,
        accountId: 'alice', body: 'Opened with the bundled codec.' }));
    const { screen, scope, headerReads } = await renderLatestOpened(artifact, [listed], [artifact, other]);
    try {
        const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
        const opened = getReviewDetailSnapshot(reviewDetailKey(scope, artifact.id)).data?.openedContent;
        // Minted for exactly this Review under exactly this Account.
        expect(opened && { artifactId: opened.artifactId, scope: opened.scope }).toEqual({ artifactId: artifact.id, scope });
        let lentReads = 0;
        const borrowCounting = (projection: NonNullable<typeof opened>) => ({ ...projection,
            read: async (signal?: AbortSignal) => { lentReads += 1; return await projection.read(signal); } });
        const { createReviewCommentExecutor } = await import('@/sync/domains/reviews/comments/reviewRunComments');
        const list = async (projection: NonNullable<typeof opened>, reviewId: string) => await createReviewCommentExecutor(scope,
            borrowCounting(projection))('reviews.comments.list', { reviewId, limit: 1 }) as { items: readonly { body: string }[] };
        // Its own Review: the comment opens and lists through the bundled codec, with no header read.
        const readsBefore = headerReads.length;
        expect((await list(opened!, artifact.id)).items.map(comment => comment.body)).toEqual(['Opened with the bundled codec.']);
        expect({ lentReads, headerReads: headerReads.slice(readsBefore) }).toEqual({ lentReads: 1, headerReads: [] });
        // Another Review, and the same Review under another Account, never borrow it: each resolves its
        // own material through the canonical header owner instead.
        // (This fixture lists the first Review's comment for any id; only the read path is asserted here.)
        await list(opened!, other.id).catch(() => undefined);
        await list({ ...opened!, scope: { ...scope, accountId: 'mallory' } }, artifact.id);
        expect({ lentReads, headerReads: headerReads.slice(readsBefore) }).toEqual({ lentReads: 1, headerReads: [other.id, artifact.id] });
    } finally { await screen.unmount(); }
});
