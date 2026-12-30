import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import {
  buildReviewCommentFixture,
  storePlainReviewCommentFixture,
} from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const [
  { PluginUiPresentationHostProviderInternal },
  { createPluginUiPrivatePresentationHost },
  { ReviewDetailHost },
  { ReviewDetailView },
  { ReviewFindingRow },
] = await Promise.all([
  import('../../../../../../packages/plugin-ui/src/presentationHost/context'),
  import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost'),
  import('./ReviewDetailHost'),
  import('./ReviewDetailView'),
  import('@/components/sessions/reviews/findings/ReviewFindingRow'),
]);
const { CurrentUiContextCommandsProvider, useCurrentUiContextCommandInventory } =
  await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
const { useRouter } = await import('expo-router');
const { reviewViewRoute } = await import('@/components/artifacts/artifactViewRoute');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
let fixture:
  | Awaited<ReturnType<typeof createSessionFilesViewFixture>>
  | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  vi.unstubAllGlobals();
  fixture = undefined;
});

async function setupBoundRound(namedReviewer = false, card?: Readonly<{
  onSettled: () => void; comments: Readonly<{ answered: Promise<void>; status: number }> }>, detailless = false) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: fine)' || query === '(hover: hover)',
    addEventListener() {}, removeEventListener() {},
  }));
  const reviewId = 'embedded-pr-review';
  const first = buildReviewCommentFixture({
    id: 'round-1-finding',
    threadId: 'round-1-finding',
    reviewId,
    accountId: 'alice',
    state: 'open',
    roundOrdinal: 1,
    findingIdentity: '6'.repeat(64),
    finding: {
      id: 'round-1',
      title: 'Timer survives a manual reconnect',
      summary: 'Delay carries over',
      severity: 'high',
      category: 'correctness',
    },
  });
  const second = buildReviewCommentFixture({
    id: 'round-2-finding',
    threadId: 'round-2-finding',
    reviewId,
    accountId: 'alice',
    state: 'open',
    roundOrdinal: 2,
    findingIdentity: '7'.repeat(64),
    ...(detailless ? { anchor: { kind: 'line' as const, filePath: 'src/retry.ts', line: 3 }, body: 'Saved without its details' } : { finding: {
      id: 'round-2',
      title: 'Later round finding',
      summary: 'Only in round 2',
      severity: 'low',
      category: 'correctness',
    } }),
  });
  const requests: string[] = [];
  let storedRow: ReturnType<typeof createPlainArtifactHttpFixture> | undefined;
  // The Home's `review.get` response (ReviewGetResponseV1), bundling the record Artifact when the reader asks for it.
  const reviewGet = {
    review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'pull_request', sourceKind: 'direct',
      state: 'completed', currentRoundOrdinal: 2, startedAt: 1, finishedAt: 3, createdAt: 1, updatedAt: 3,
      counts: { total: 2, needsDecision: 2 } },
    human: { reviewId, roundOrdinal: 2, requests: namedReviewer ? [{
      id: 'named-reviewer', roundOrdinal: 2, principal: { kind: 'account', accountId: 'invited-reviewer' },
      required: false, needsAccess: false,
    }] : [], verdicts: [],
      needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: true,
        requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: false } },
  };
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://embedded-pr-review.test',
    request: async (url, init) => {
      const parsed = new URL(String(url));
      requests.push(`${parsed.pathname} ${typeof init?.body === 'string' ? init.body : ''}`);
      if (parsed.pathname === '/v1/reviews/get')
        return Response.json(parsed.searchParams.get('includeContentArtifact') === 'true' && storedRow
          ? { ...reviewGet, contentArtifact: projectArtifactBoundaryReadRow(storedRow) } : reviewGet);
      if (parsed.pathname === '/v1/reviews/comments') await card?.comments.answered;
      if (parsed.pathname === '/v1/reviews/comments' && card && card.comments.status !== 200)
        return Response.json({}, { status: card.comments.status });
      if (parsed.pathname === '/v1/reviews/comments')
        // One more page waits behind the first, so the page's own paging control shows.
        return Response.json(parsed.searchParams.get('cursor')
          ? { items: [], cursor: null }
          : { items: [first, second].map(storePlainReviewCommentFixture), cursor: 'next-comments' });
      return Response.json({}, { status: 404 });
    },
  });
  const round = (ordinal: number) => ({
    ordinal,
    state: 'completed',
    startedAt: ordinal,
    finishedAt: ordinal + 1,
    reviewerIds: ['step-1-reviewer-1'],
    runs: [],
    reviewerQuality: [
      {
        reviewerId: 'step-1-reviewer-1',
        displayName: 'Codex',
        score: 3,
        rationale: `Round ${ordinal} reason.`,
      },
    ],
  });
  const artifact: DecryptedArtifact = {
    id: reviewId,
    sourceServerId: fixture.scope.serverId,
    title: 'Retry reconnect',
    isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Retry reconnect' },
    body: JSON.stringify({ v: 1, rounds: [round(1), round(2)] }),
    ownerAccountId: 'alice',
    access: 'owner',
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  storedRow = createPlainArtifactHttpFixture(artifact, 'alice');
  fixture.artifacts.replaceStoredRow(storedRow);
  const host: PluginUiPresentationHost = createPluginUiPrivatePresentationHost(undefined, { markdownWorkspace: {
    target: { kind: 'session', sessionId: 'pull-request-page' }, serverId: fixture.scope.serverId } });
  const embedded = (
    <PluginUiPresentationHostProviderInternal host={host}>
      {host.renderReviewRoundFindings!({ reviewId, roundOrdinal: detailless ? 2 : 1, onSettled: card?.onSettled })}
    </PluginUiPresentationHostProviderInternal>
  );
  return { view: fixture, embedded, reviewId, first, second, requests };
}

// FINALISE B3: a pull request's embedded Review decides, answers and pages through the Review page's own finding
// composition, opened on the round the pull request is bound to. It mounts through the plugin presentation host's real
// seam (a Review id and the host's Home, no Artifact in hand), so the record comes from the Review detail read over the
// Home HTTP and Artifact boundary fixtures, as the Home serves them.
it("embeds the bound round's findings with the Review page's decisions, paging and each reviewer's reason", async () => {
  const { view, embedded, reviewId, first, requests } = await setupBoundRound();
  const screen = await view.render(embedded);
  const textOf = (testID: string) => screen.findByTestId(testID)?.findAll((node) => typeof node.type === 'string')
    .flatMap((node) => node.children).filter((child): child is string => typeof child === 'string').join('') ?? '';
  try {
    // The bound round's own findings; a later round's finding stays with its round.
    await vi.waitFor(() =>
      expect(
        screen.findAllByType(ReviewFindingRow).map((row) => row.props.rowId),
      ).toEqual([first.id]),
    { timeout: 10_000 });
    const row = () => screen.findAllByType(ReviewFindingRow).find((item) => item.props.rowId === first.id)!;
    // The page's own decision control and expansion, not a read-only copy.
    expect(row().props.decisionEditable).toBe(true);
    expect(screen.findHostByTestId('review-findings:select-mode'), 'embedded Review should offer per-row decisions without bulk Select').toBeNull();
    await act(async () => { row().props.onToggleExpanded(first.id); });
    await vi.waitFor(() => expect(row().props.expanded).toBe(true));
    // No page chrome: the pull request owns the heading.
    expect(screen.findAllByType(ReviewDetailView)).toHaveLength(0);
    expect(
      screen.findHostByTestId('review-findings-load-more-comments'),
    ).not.toBeNull();
    // Each reviewer's reason for the bound round, behind the Review page's own disclosure.
    await screen.pressByTestIdAsync('review-detail:quality-each');
    await vi.waitFor(() =>
      expect(
        screen.findHostByTestId(
          'review-detail:quality-reviewer:step-1-reviewer-1',
        ),
      ).not.toBeNull(),
    { timeout: 10_000 });
    // The bound round's reason, not the last round's.
    expect(textOf('review-detail:quality-reviewer:step-1-reviewer-1')).toContain('Round 1 reason.');
    // The PR page shows no audience or People, so the embedded Review reads neither.
    const pageOnlyReads = () => requests.filter((request) => request.includes('/access/grants')
      || request.includes('/v1/session-access/principals'));
    expect(pageOnlyReads()).toEqual([]);
  } finally {
    await screen.unmount();
  }
  // Control: the Review page itself makes the audience read this probe looks for, so the zero above is a real zero.
  const page = await view.render(<ReviewDetailHost reviewId={reviewId} serverId={view.scope.serverId} />);
  try {
    await vi.waitFor(() => {
      expect(requests.some((request) => request.includes('/access/grants'))).toBe(true);
      expect(page.findHostByTestId('review-findings:select-mode')).not.toBeNull();
    },
      { timeout: 10_000 });
  } finally {
    await page.unmount();
  }
});

// Plan 06 §4: "One by one" stands in both places. In a pull request more findings wait behind "Load more"; the walk is a
// page of its own and reads them there, so the offer neither waits for them nor opens anything inside the tab.
it('opens the one-by-one page from a pull request while more findings wait to be loaded', async () => {
  const { view, embedded, reviewId } = await setupBoundRound();
  const screen = await view.render(embedded);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-findings:one-by-one')).not.toBeNull(), { timeout: 10_000 });
    expect(screen.findHostByTestId('review-findings-load-more-comments')).not.toBeNull();
    const { push } = useRouter();
    vi.mocked(push).mockClear();
    await screen.pressByTestIdAsync('review-findings:one-by-one');
    expect(push).toHaveBeenCalledExactlyOnceWith(reviewViewRoute(reviewId, { serverId: view.scope.serverId, roundOrdinal: 1, oneByOne: true }));
    expect(screen.findHostByTestId('review-detail:embedded')).not.toBeNull();
  } finally {
    await screen.unmount();
  }
});

it('offers no way to Changes inside another page, which has no Changes to show', async () => {
  const { view, embedded, second } = await setupBoundRound(false, undefined, true);
  const screen = await view.render(embedded);
  const testID = `review-detail:unavailable-finding:${second.id}`;
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId(testID)).not.toBeNull(), { timeout: 10_000 });
    expect(screen.getTextContent()).toContain('Saved without its details');
    expect(screen.findByTestId(`${testID}:action`)).toBeNull();
  } finally {
    await screen.unmount();
  }
});

// The card that embeds the Review shows its own buttons once told: with the findings, or with the failure that stands in
// for them, so a refused read never leaves the card without a way on.
it.each([['the findings', 200], ['the failed read', 500]] as const)('tells the embedding card once %s can be drawn', async (_what, status) => {
  let answer: () => void = () => {};
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const onSettled = vi.fn();
  const { view, embedded } = await setupBoundRound(false, { onSettled, comments: { answered, status } });
  const screen = await view.render(embedded);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-findings:loading')).not.toBeNull(), { timeout: 10_000 });
    expect(onSettled).not.toHaveBeenCalled();
    await act(async () => { answer(); });
    await vi.waitFor(() => expect(onSettled).toHaveBeenCalled(), { timeout: 10_000 });
    expect(screen.findHostByTestId('review-findings:loading')).toBeNull();
    expect(screen.findAllByType(ReviewFindingRow)).toHaveLength(status === 200 ? 1 : 0);
  } finally {
    answer();
    await screen.unmount();
  }
});

function CaptureReviewCommands(props: Readonly<{
  serverId: string;
  children: React.ReactNode;
  capture: (inventory: ReturnType<typeof useCurrentUiContextCommandInventory>) => void;
}>) {
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  return <CurrentUiContextCommandsProvider authority={binding}>
    <CaptureReviewCommandInventory capture={props.capture} />
    {props.children}
  </CurrentUiContextCommandsProvider>;
}

function CaptureReviewCommandInventory({ capture }: Readonly<{ capture: (inventory: ReturnType<typeof useCurrentUiContextCommandInventory>) => void }>) {
  const inventory = useCurrentUiContextCommandInventory();
  React.useEffect(() => capture(inventory), [capture, inventory]);
  return null;
}

it('keeps page commands and People reads out of an embedded pull request Review', async () => {
  const { view, embedded, reviewId, first, requests } = await setupBoundRound(true);
  let inventory: ReturnType<typeof useCurrentUiContextCommandInventory> | undefined;
  const capture = (current: ReturnType<typeof useCurrentUiContextCommandInventory>) => { inventory = current; };
  const pageOnlyCommandKeys = () => inventory?.read().flatMap(({ command }) =>
    command.kind === 'hostLocal' && command.key?.startsWith('review.detail.') ? [command.key] : []) ?? [];
  const isAudienceOrPeopleRead = (request: string) => request.includes('/access/grants')
    || request.includes('/v1/session-access/principals/resolve');
  const screen = await view.render(<CaptureReviewCommands serverId={view.scope.serverId} capture={capture}>
    {embedded}
  </CaptureReviewCommands>);
  try {
    await vi.waitFor(() => {
      const rows = screen.findAllByType(ReviewFindingRow);
      expect(rows.map((row) => row.props.rowId)).toEqual([first.id]);
      expect(rows[0]?.props.decisionEditable).toBe(true);
    }, { timeout: 10_000 });
    expect(pageOnlyCommandKeys()).toEqual([]);
    await screen.pressByTestIdAsync('review-findings:filter:undecided');
    expect(screen.findHostByTestId('review-findings:filter:undecided')?.props.accessibilityState.checked).toBe(true);
    await screen.pressByTestIdAsync('review-findings:filter:all');
    expect(screen.findHostByTestId('review-findings:filter:all')?.props.accessibilityState.checked).toBe(true);
    expect(requests.filter(isAudienceOrPeopleRead)).toEqual([]);
    expect(screen.findHostByTestId('review-findings:select-mode')).toBeNull();
  } finally {
    await screen.unmount();
  }
  const pageOpenedAt = requests.length;
  const page = await view.render(<CaptureReviewCommands serverId={view.scope.serverId} capture={capture}>
    <ReviewDetailHost reviewId={reviewId} serverId={view.scope.serverId} />
  </CaptureReviewCommands>);
  try {
    await vi.waitFor(() => {
      expect(pageOnlyCommandKeys()).toContain('review.detail.tab');
      expect(pageOnlyCommandKeys()).toContain('review.detail.filter_findings');
      expect(page.findHostByTestId('review-findings:select-mode')).not.toBeNull();
      expect(requests.slice(pageOpenedAt).some((request) => request.includes('/v1/session-access/principals/resolve'))).toBe(true);
    }, { timeout: 10_000 });
  } finally {
    await page.unmount();
  }
});
