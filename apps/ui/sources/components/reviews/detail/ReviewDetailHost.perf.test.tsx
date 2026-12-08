import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

it('projects reviewRosterOf, projectReviewRoundReviewers, reviewRoundUnfinishedReviewers, and projectReviewGlance without redundant recomputation', async () => {
  const reviewId = 'perf-review-detail';
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://review-perf.test',
    request: async () => Response.json({}, { status: 404 }),
  });

  const artifact: DecryptedArtifact = {
    id: reviewId,
    sourceServerId: fixture.scope.serverId,
    title: 'Perf review',
    isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Perf review' },
    body: JSON.stringify({
      v: 1,
      rounds: [1, 2, 3].map((ordinal) => ({
        ordinal,
        state: ordinal === 3 ? 'partial' : 'completed',
        startedAt: 1,
        finishedAt: 2,
        reviewerIds: ['claude-reviewer', 'codex-reviewer'],
        reviewerDisplayNames: { 'claude-reviewer': 'Claude', 'codex-reviewer': 'Codex' },
        runs: [],
      })),
    }),
    ownerAccountId: 'alice',
    access: 'owner',
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));

  const reviewRoundReviewers = await import('../reviewRoundReviewers');
  const reviewGlance = await import('./reviewGlance');
  const rosterSpy = vi.spyOn(reviewRoundReviewers, 'reviewRosterOf');
  const reviewersSpy = vi.spyOn(reviewRoundReviewers, 'projectReviewRoundReviewers');
  const unfinishedSpy = vi.spyOn(reviewRoundReviewers, 'reviewRoundUnfinishedReviewers');
  const glanceSpy = vi.spyOn(reviewGlance, 'projectReviewGlance');

  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');

  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    expect(screen.findByType(ReviewDetailView)).toBeDefined();

    // On initial mount with 3 rounds (round 3 partial):
    // - reviewRosterOf runs once (was 2x)
    expect(rosterSpy).toHaveBeenCalledTimes(1);
    // - projectReviewRoundReviewers runs once per round = 3 (was 4x+)
    expect(reviewersSpy).toHaveBeenCalledTimes(3);
    // - reviewRoundUnfinishedReviewers runs once per round = 3 (was 4x+)
    expect(unfinishedSpy).toHaveBeenCalledTimes(3);

    rosterSpy.mockClear();
    reviewersSpy.mockClear();
    unfinishedSpy.mockClear();
    glanceSpy.mockClear();

    // Switching to Runs tab reuses precomputed selectedRoundProjection inside ReviewRoundRuns
    // and keeps memoized glance/roster/unfinished stable (0 extra calls).
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs'));
    expect(rosterSpy).toHaveBeenCalledTimes(0);
    expect(reviewersSpy).toHaveBeenCalledTimes(0);
    expect(unfinishedSpy).toHaveBeenCalledTimes(0);
    expect(glanceSpy).toHaveBeenCalledTimes(0);

    // Switching back to Findings tab also does zero redundant projections.
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('findings'));
    expect(rosterSpy).toHaveBeenCalledTimes(0);
    expect(reviewersSpy).toHaveBeenCalledTimes(0);
    expect(unfinishedSpy).toHaveBeenCalledTimes(0);
    expect(glanceSpy).toHaveBeenCalledTimes(0);
  } finally {
    await screen.unmount();
  }
});
