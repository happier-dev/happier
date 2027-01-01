import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';
import type { ScmComparisonCaptureOutput } from '@happier-dev/protocol/scm/diffSummary';
import type { ReviewRoundComparisonCaptureV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { standardCleanup } from '@/dev/testkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture:
  | Awaited<ReturnType<typeof createSessionFilesViewFixture>>
  | undefined;
let viewedLease: ReturnType<typeof import('@/sync/ops/scmDiffSummary/fileViewedSources').acquireScmFileViewedSource> | undefined;
afterEach(async () => {
  viewedLease?.release();
  viewedLease = undefined;
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

const PATHS = [
  'src/reconnectPolicy.ts',
  'src/jitter.ts',
  'docs/sync.md',
] as const;
const VIEWED_ACTIONS = {
  read: { action: { pluginId: 'example.forge', localId: 'read-viewed' } },
  set: { action: { pluginId: 'example.forge', localId: 'set-viewed' } },
};
const COMPARISON_ID = 'e'.repeat(64);
const PULL_REQUEST_URL = 'https://forge.example/example/repo/pull/2481';
const REVIEW_ID = 'review-quality-viewed';
const FINDINGS = [
  { id: 'chosen-finding', title: 'Jitter is never clamped', filePath: 'src/jitter.ts' },
  { id: 'other-finding', title: 'Reconnect skips the backoff', filePath: 'src/reconnectPolicy.ts' },
] as const;
const SOURCE = {
  kind: 'pullRequest',
  locator: {
    providerId: 'example.forge',
    repository: 'example/repo',
    number: 2481,
    fileViewedActions: VIEWED_ACTIONS,
  },
} as const;

function reviewArtifact(serverId: string, ownerAccountId: string, access: DecryptedArtifact['access']): Extract<DecryptedArtifact, { isDecrypted: true }> {
  const capture = {
    target: { kind: 'machine', machineId: 'm1' },
    input: { cwd: '/repo', comparisonId: COMPARISON_ID, source: SOURCE },
  } satisfies ReviewRoundComparisonCaptureV1;
  const rounds = [
    {
      ordinal: 1,
      state: 'completed',
      startedAt: 1,
      finishedAt: 2,
      reviewerIds: [
        'step-1-reviewer-1',
        'step-1-reviewer-2',
        'step-1-reviewer-3',
      ],
      runs: [],
      comparisonCapture: capture,
      reviewerQuality: [
        {
          reviewerId: 'step-1-reviewer-1',
          score: 4,
          rationale: 'Clean backoff with a cap and a give-up path.',
        },
        {
          reviewerId: 'step-1-reviewer-2',
          score: 2,
          rationale: 'The jitter clamp is untested.',
        },
        {
          reviewerId: 'step-1-reviewer-3',
          score: 3,
          rationale: 'Sound backoff; one retry can pass 2 s.',
        },
      ],
    },
  ];
  return {
    id: REVIEW_ID,
    sourceServerId: serverId,
    title: 'Retry reconnect with backoff',
    isDecrypted: true,
    header: {
      kind: 'review.v1',
      v: 1,
      reviewId: REVIEW_ID,
      title: 'Retry reconnect with backoff',
    },
    body: JSON.stringify({ v: 1, rounds }),
    ownerAccountId,
    access,
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
}

async function renderReview(
  settings?: Readonly<{ reviewQualityAggregation: 'lowest' | 'median' }>,
  viewedStates: readonly string[] = ['unviewed', 'viewed', 'viewed'],
  navigation?: import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation').PluginSurfaceDestinationNavigationBinding,
  access: DecryptedArtifact['access'] = 'owner',
) {
  const serverUrl = 'https://review-viewed.test';
  const ownerAccountId = access === 'owner' ? 'alice' : 'review-owner';
  const storedFindings = FINDINGS.map(({ id, title, filePath }, index) =>
    storePlainReviewCommentFixture(buildReviewCommentFixture({
      id, accountId: ownerAccountId, reviewId: REVIEW_ID, roundOrdinal: 1,
      findingId: id, findingIdentity: String(index).repeat(64), findingSeverity: 'high',
      author: { kind: 'workflow', runId: 'review-workflow' },
      appearances: [{ roundOrdinal: 1, reviewerId: 'step-1-reviewer-1', runId: 'review-workflow' }],
      anchor: { kind: 'file', filePath },
      finding: { id, title, summary: title, severity: 'high', category: 'correctness', filePath },
    })),
  );
  const viewed = new Map<string, string>(PATHS.map((path, index) => [path, viewedStates[index]!]));
  const comparison = ScmComparisonSchema.parse({
    id: COMPARISON_ID,
    source: SOURCE,
    repository: { rootPath: '/repo' },
    endpoints: { after: 'head' },
    freshness: 'current',
    pullRequest: { baseOid: 'base', url: PULL_REQUEST_URL },
    inventory: {
      state: 'complete',
      reasons: [],
      files: PATHS.map((path) => ({
        path,
        changeKind: 'modified',
        binary: false,
        generated: false,
        lockfile: false,
        evidence: {
          state: 'available',
          unifiedDiff: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`,
        },
        occurrences: [{ id: `${path}:1`, alias: `${path}:1`, path, position: 0,
          before: { startLine: 1, lineCount: 1 }, after: { startLine: 1, lineCount: 1 } }],
      })),
    },
  });
  fixture = await createSessionFilesViewFixture({
    serverUrl,
    rootPath: '/repo',
    settings,
    request: async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/reviews/comments') return Response.json({ items: storedFindings, cursor: null });
      if (path === '/v1/reviews/get') return Response.json({
        review: {
          reviewId: REVIEW_ID, projectSourceId: null, workflowId: null, subjectKind: 'pull_request', sourceKind: 'direct',
          state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
          counts: { total: storedFindings.length, needsDecision: storedFindings.length },
        },
        human: {
          reviewId: REVIEW_ID, roundOrdinal: 1, requests: [], verdicts: [],
          needsYou: { reviewId: REVIEW_ID, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
            requestedVerdict: false, pendingDecisions: access === 'owner', canSubmitVerdict: false },
        },
      });
      return null;
    },
    rpc: (request) =>
      request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
        ? ({
            success: true,
            comparison,
            metadata: { source: SOURCE, sourceKey: 'pr-2481' },
          } satisfies ScmComparisonCaptureOutput)
        : undefined,
  });
  // The forge's own Viewed marks: the pull request's Actions are the boundary. The Review joins the one shared
  // source keyed by those Actions and the Account, as every PR Files surface does.
  const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
  const { acquireScmFileViewedSource } = await import('@/sync/ops/scmDiffSummary/fileViewedSources');
  const binding = await resolveServerCredentialAccountScope(fixture.scope.serverId);
  if (binding.kind !== 'bound') throw new Error('The fixture Account must bind');
  viewedLease = acquireScmFileViewedSource({ actions: VIEWED_ACTIONS,
    scopeKey: JSON.stringify([binding.scope, binding.credentialKey]), isCurrent: () => true,
    execute: async (invocation) => invocation.action.localId === 'read-viewed'
      ? { kind: 'ready', headOid: 'head', files: PATHS.map((path) => ({ path, state: viewed.get(path) })) }
      : { kind: 'ready', path: (invocation.input as { path: string }).path, state: 'viewed' } });
  viewedLease.setActive(true);
  await viewedLease.source.refresh();
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { PluginSurfaceDestinationNavigationBindingProvider } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
  const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
  const artifact = reviewArtifact(fixture.scope.serverId, ownerAccountId, access);
  const storedArtifact = createPlainArtifactHttpFixture(artifact, ownerAccountId);
  fixture.artifacts.replaceStoredRow(ArtifactHttpReadV1Schema.parse(projectArtifactBoundaryReadRow(storedArtifact)));
  if (access === 'view') fixture.artifacts.seedAccountGrant(REVIEW_ID, 'alice', access);
  const content = <PluginSurfaceFocusEligibilityProvider active currentUiContextActive><ReviewDetailHost
      artifact={artifact}
      bodyState="ready"
      onRetry={() => {}}
    /></PluginSurfaceFocusEligibilityProvider>;
  return await fixture.render(navigation === undefined ? content :
    <PluginSurfaceDestinationNavigationBindingProvider binding={navigation}>{content}</PluginSurfaceDestinationNavigationBindingProvider>);
}


it("hides viewed files through the Review's Hide viewed and says what it hid until Show brings them back", async () => {
  const screen = await renderReview();
  const { DiffFilesListView } =
    await import('@/components/ui/code/diff/DiffFilesListView');
  const { WorkspaceScmReviewBody } =
    await import('@/components/projects/scm/WorkspaceScmReviewBody');
  const { ScmComparisonHeaderToggle } = await import('@/components/sessions/files/comparison/ScmComparisonBar');
  const { ScmFileViewedFact } = await import('@/components/sessions/files/comparison/ScmFileViewedMark');
  const hideViewedValue = () => screen.findAllByType(ScmComparisonHeaderToggle)
    .find((toggle) => toggle.props.testID === 'review-changes:hide-viewed')?.props.value;
  const listed = () =>
    screen
      .findAllByType(DiffFilesListView)[0]
      ?.props.files.map((file: { key: string }) => file.key) ?? [];
  try {
    await screen.pressByTestIdAsync('review-detail:tab:changes');
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const states = () => screen.findAllByType(SurfaceStateCard).map((card) => card.props.title).join('; ');
    await vi.waitFor(() => expect(screen.findAllByType(WorkspaceScmReviewBody), states()).toHaveLength(1), { timeout: 10_000 });
    // The native viewport boundary is measured by layout in the running app.
    await act(async () => {
      screen
        .findAllByType(WorkspaceScmReviewBody)[0]
        ?.findAll((node) => typeof node.props.onLayout === 'function')[0]
        ?.props.onLayout({ nativeEvent: { layout: { width: 1200, height: 800 } } });
    });
    await vi.waitFor(() => expect(listed(), states()).toEqual([...PATHS]), { timeout: 10_000 });
    await vi.waitFor(() =>
      expect(screen.findByTestId('scm-file-viewed-fact'), states()).not.toBeNull(),
    { timeout: 10_000 });
    await vi.waitFor(() => expect(screen.findAllByType(ScmFileViewedFact)[0]?.props.source).toBe(viewedLease?.source));
    expect(
      hideViewedValue(),
    ).toBe(false);
    await screen.pressByTestIdAsync('review-changes:hide-viewed');
    await vi.waitFor(() => expect(listed()).toEqual([PATHS[0]]));
    expect(
      hideViewedValue(),
    ).toBe(true);
    await screen.pressByTestIdAsync('review-detail:tab:findings');
    await screen.pressByTestIdAsync('review-detail:tab:changes');
    await vi.waitFor(() => expect(screen.findAllByType(WorkspaceScmReviewBody)).toHaveLength(1));
    expect(hideViewedValue()).toBe(true);
    expect(listed()).toEqual([PATHS[0]]);
    expect(
      screen.findAllByTestId('scm-review-viewed-hidden').length,
    ).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('scm-review-viewed-show');
    await vi.waitFor(() => expect(listed()).toEqual([...PATHS]));
    expect(
      hideViewedValue(),
    ).toBe(false);
  } finally {
    await screen.unmount();
  }
});

it('says what Hide viewed hid when it hid every file, instead of an empty list', async () => {
  const screen = await renderReview(undefined, ['viewed', 'viewed', 'viewed']);
  const { DiffFilesListView } = await import('@/components/ui/code/diff/DiffFilesListView');
  const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
  const listed = () => screen.findAllByType(DiffFilesListView)[0]?.props.files.map((file: { key: string }) => file.key) ?? [];
  try {
    await screen.pressByTestIdAsync('review-detail:tab:changes');
    await vi.waitFor(() => expect(screen.findAllByType(WorkspaceScmReviewBody)).toHaveLength(1), { timeout: 10_000 });
    await act(async () => {
      screen.findAllByType(WorkspaceScmReviewBody)[0]?.findAll((node) => typeof node.props.onLayout === 'function')[0]
        ?.props.onLayout({ nativeEvent: { layout: { width: 1200, height: 800 } } });
    });
    await vi.waitFor(() => expect(screen.findByTestId('scm-file-viewed-fact')).not.toBeNull(), { timeout: 10_000 });
    await screen.pressByTestIdAsync('review-changes:hide-viewed');
    await vi.waitFor(() => expect(listed()).toEqual([]));
    expect(screen.findAllByTestId('scm-review-viewed-hidden').length).toBeGreaterThan(0);
    expect(screen.findByTestId('changed-files-review-empty')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it('draws no names row when the round recorded no names and no reviewer has an outcome (REVIEW-PAGE-DELTA-1122 B)', async () => {
  const screen = await renderReview();
  const { Item } = await import('@/components/ui/lists/Item');
  try {
    await vi.waitFor(() => expect(screen.findAllByType(Item)
      .some((item) => item.props.testID === 'review-detail:group:reviewers')).toBe(true));
    // "Reviewer 1 · Reviewer 2" would only repeat "N reviewers"; places stay in Show all, where rows must be told apart.
    const reviewers = screen.findAllByType(Item).find((item) => item.props.testID === 'review-detail:group:reviewers');
    expect(reviewers?.props.bottomElement).toBeUndefined();
  } finally {
    await screen.unmount();
  }
});

it('says how many files changed since you viewed them when the head moved past your marks', async () => {
  const screen = await renderReview(undefined, ['dismissed', 'viewed', 'unviewed']);
  const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
  try {
    await screen.pressByTestIdAsync('review-detail:tab:changes');
    await vi.waitFor(() => expect(screen.findAllByType(WorkspaceScmReviewBody)).toHaveLength(1), { timeout: 10_000 });
    await act(async () => {
      screen.findAllByType(WorkspaceScmReviewBody)[0]?.findAll((node) => typeof node.props.onLayout === 'function')[0]
        ?.props.onLayout({ nativeEvent: { layout: { width: 1200, height: 800 } } });
    });
    // The shared fact sentence draws its count in its own run, so the words and the count are checked apart.
    await vi.waitFor(() => expect(textOf(screen, 'scm-comparison-changed-since-viewed'))
      .toContain('file changed since you viewed it'), { timeout: 10_000 });
    expect(textOf(screen, 'scm-comparison-changed-since-viewed')).toContain('1');
  } finally {
    await screen.unmount();
  }
});

function textOf(screen: Awaited<ReturnType<typeof renderReview>>, testID: string): string {
  const node = screen.findByTestId(testID);
  return node ? node.findAll((child) => typeof child.type === 'string').flatMap((child) => child.children)
    .filter((child): child is string => typeof child === 'string').join('') : '';
}

it.each(['owner', 'view'] as const)('opens publication with the chosen finding for the captured pull request when the Review has no Task (%s)', async (access) => {
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { createPluginUiResourceProjection } = await import('@/dev/testkit/fixtures/pluginUiResourceProjection');
  const openSurface = vi.fn<import('@/components/plugins/surfaces/openPluginSurface').PluginSurfaceOpenHandler>(async () => ({ ok: true }));
  const screen = await renderReview(undefined, undefined, {
    targetKind: 'app', projection: createPluginUiResourceProjection(true, 'app', 'destination'), openSurface,
    registerOwner: () => () => {},
  }, access);
  try {
    await waitForHomeGovernance(() => {
      for (const { title } of FINDINGS) expect(screen.getTextContent()).toContain(title);
    });
    expect(screen.findByTestId('review-findings:select-mode')).not.toBeNull();
    await screen.pressByTestIdAsync('review-findings:select-mode');
    await screen.pressByTestIdAsync(`review-findings:select:${FINDINGS[0].id}`);
    const requestChanges = screen.findByType(ReviewDetailView).props.menu.find(
      (action: { testID?: string }) => action.testID === 'review-detail:request-changes',
    );
    expect(requestChanges).toBeDefined();
    await act(async () => { await requestChanges.onSelect(); });
    expect(openSurface.mock.calls.map(([request, scope]) => ({ input: request.input, scope }))).toEqual([{
      input: { resource: { kind: 'pullRequest', url: PULL_REQUEST_URL,
        publishReview: { reviewId: REVIEW_ID, commentIds: [FINDINGS[0].id] } },
        reviewPublication: { roundOrdinal: 1, verdict: 'requestChanges' } },
      scope: { serverId: fixture?.scope.serverId, accountId: 'alice' },
    }]);
  } finally {
    await screen.unmount();
  }
});
