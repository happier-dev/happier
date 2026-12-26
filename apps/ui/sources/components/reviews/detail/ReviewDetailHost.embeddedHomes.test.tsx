import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const [{ PluginUiPresentationHostProviderInternal }, { createPluginUiPrivatePresentationHost }, { ReviewFindingRow }] = await Promise.all([
  import('../../../../../../packages/plugin-ui/src/presentationHost/context'),
  import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost'),
  import('@/components/sessions/reviews/findings/ReviewFindingRow'),
  // Load the module graph outside the credential test. The embedded paging case measures the cold load.
  import('./ReviewDetailHost'),
]);

type Home = Readonly<{ fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>; reads: string[] }>;
let homes: Home[] = [];
afterEach(async () => {
  standardCleanup();
  for (const home of homes.reverse()) await home.fixture.dispose();
  homes = [];
});

const REVIEW_ID = 'same-review-id';
const FINDING_ID = 'opened-finding';

/** A Home holding its own Review under the shared id, so opening it on the wrong Home shows the other Review. */
async function createHome(name: string): Promise<Home> {
  const finding = buildReviewCommentFixture({ id: FINDING_ID, threadId: FINDING_ID, reviewId: REVIEW_ID, accountId: 'alice',
    state: 'open', roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
    finding: { id: 'finding', title: `Finding on ${name}`, summary: 'Captured evidence', severity: 'high', category: 'correctness' } });
  const title = `Review on ${name}`;
  const header = { kind: 'review.v1', v: 1, reviewId: REVIEW_ID, title };
  const reads: string[] = [];
  let row: ReturnType<typeof createPlainArtifactHttpFixture> | undefined;
  const fixture = await createSessionFilesViewFixture({ serverUrl: `https://${name}.test`,
    request: async url => {
    const { pathname } = new URL(String(url));
    if (pathname.startsWith('/v1/reviews/')) reads.push(pathname);
    if (pathname === '/v1/reviews/get') return Response.json({
      review: { reviewId: REVIEW_ID, projectSourceId: null, workflowId: null, subjectKind: 'pull_request', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 1 } },
      human: { reviewId: REVIEW_ID, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId: REVIEW_ID, roundOrdinal: 1,
        reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: false } },
      ...(row ? { contentArtifact: projectArtifactBoundaryReadRow(row) } : {}) });
    if (pathname === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(finding)], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: REVIEW_ID, sourceServerId: fixture.scope.serverId, title, isDecrypted: true, header,
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  row = createPlainArtifactHttpFixture(artifact, 'alice');
  fixture.artifacts.replaceStoredRow(row);
  fixture.storage.getState().addArtifact(artifact);
  const home = { fixture, reads };
  homes.push(home);
  return home;
}

/** The pull request's Review lives on `review-home`; the person is currently on `current-home`. */
async function createHomes() {
  const review = await createHome('review-home');
  const current = await createHome('current-home');
  expect(review.fixture.scope.serverId).not.toBe(current.fixture.scope.serverId);
  return { review, current };
}

async function renderEmbeddedReview(review: Home, current: Home) {
  const host: PluginUiPresentationHost = createPluginUiPrivatePresentationHost(undefined, { markdownWorkspace: {
    target: { kind: 'session', sessionId: 'pull-request-page' }, serverId: review.fixture.scope.serverId } });
  return await current.fixture.render(<PluginUiPresentationHostProviderInternal host={host}>
    {host.renderReviewRoundFindings!({ reviewId: REVIEW_ID, roundOrdinal: 1 })}
  </PluginUiPresentationHostProviderInternal>);
}


it("opens the embedded Review on its own Home after credentials resolve and never falls back when signed out", async () => {
  const { review, current } = await createHomes();
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const readCredentials = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
  let releaseCredentials!: () => void;
  const credentialsHeld = new Promise<void>(resolve => { releaseCredentials = resolve; });
  let addressedLookupStarted = false;
  const held = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (...input) => {
    if (input[0] === review.fixture.home.serverUrl) {
      addressedLookupStarted = true;
      await credentialsHeld;
    }
    return await readCredentials(...input);
  });
  onTestFinished(() => { releaseCredentials(); held.mockRestore(); });

  const addressedReads = review.reads.length;
  const activeReads = current.reads.length;
  const screen = await renderEmbeddedReview(review, current);
  try {
    await vi.waitFor(() =>
      expect(addressedLookupStarted || current.reads.length > activeReads).toBe(true), { timeout: 10_000 });
    expect(current.reads.slice(activeReads), 'embedded Review read the active Home while its own credentials were pending').toEqual([]);
    expect(screen.findByTestId('review-detail:loading')).not.toBeNull();
    expect(review.reads).toHaveLength(addressedReads);
    expect(screen.findAllByType(ReviewFindingRow)).toHaveLength(0);

    await act(async () => { releaseCredentials(); });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Finding on review-home'), { timeout: 10_000 });
    expect(review.reads.slice(addressedReads)).toContain('/v1/reviews/get');
    expect(review.reads.slice(addressedReads)).toContain('/v1/reviews/comments');
    expect(current.reads).toHaveLength(activeReads);
  } finally {
    releaseCredentials();
    await screen.unmount();
  }

  await TokenStorage.removeCredentialsForServerUrl(review.fixture.home.serverUrl, { serverId: review.fixture.scope.serverId });
  const lastAddressedRead = review.reads.length;
  const reopened = await renderEmbeddedReview(review, current);
  try {
    await vi.waitFor(() => expect(reopened.findByTestId('review-detail-signed-out')).not.toBeNull(), { timeout: 10_000 });
    expect(reopened.findByTestId('review-detail:loading')).toBeNull();
    expect(current.reads.slice(activeReads), 'reopened Review read the active Home after its own Home signed out').toEqual([]);
    expect(review.reads).toHaveLength(lastAddressedRead);
    expect(reopened.findAllByType(ReviewFindingRow)).toHaveLength(0);
  } finally {
    await reopened.unmount();
  }
});
