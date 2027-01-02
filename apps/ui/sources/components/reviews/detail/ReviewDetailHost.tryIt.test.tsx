import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { reviewTryItRoundExpectationIdV1, type ReviewTryItStepRefV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { standardCleanup } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installBrowserClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';

let width = 1440;
installSessionFilesViewBoundaries({ platformOS: 'web', reactNativeOverrides: {
  useWindowDimensions: () => ({ width, height: 900, scale: 2, fontScale: 1 }) } });
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('./ReviewDetailHost');
await import('../tryIt/ReviewTryItReport');
await import('@/components/reviews/finding/ReviewFindingBody');
const { router } = await import('expo-router');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { readTryItStepRouteParam } = await import('../tryIt/tryItStepRoute');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { await standardCleanup(); await fixture?.dispose(); fixture = undefined; width = 1440; vi.mocked(router.push).mockClear(); vi.mocked(router.setParams).mockClear(); });

const stepOf = (reviewId: string): ReviewTryItStepRefV1 => ({ reviewId, roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename', stepId: 'rename-5',
  targetId: 'desktop', occurrence: 1, attempt: 1 });

async function open(reviewId: string, options: Readonly<{ tester?: boolean; failed?: boolean; story?: 'passed' | 'features_none'; sessionCheckout?: boolean; mapFails?: () => boolean; step?: string; focusThreadId?: string; access?: 'view'; checkout?: boolean; howToTry?: string; workflow?: boolean; onlyNotCovered?: string; savedTestId?: string }>) {
  const root = buildReviewCommentFixture({ id: 'qa-finding', threadId: 'qa-finding', reviewId, accountId: 'alice', state: 'open', roundOrdinal: 1,
    findingIdentity: 'a'.repeat(64), evidence: [{ kind: 'tryIt', ...stepOf(reviewId) }],
    finding: { id: 'qa-finding', title: 'Renaming shows every transaction', summary: 'The filter is lost', severity: 'high', category: 'correctness' } });
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`,
    ...(options.sessionCheckout ? {
      sessionId: 'reviewed-session', machineId: 'laptop', rootPath: '/work/ledger',
      rpc: ({ method, payload }: { method: string; payload: unknown }) => {
        if (typeof payload !== 'object' || !payload || !('path' in payload)
          || typeof payload.path !== 'string' || !payload.path.startsWith('/work/ledger/.happier/app')) return undefined;
        if (options.mapFails?.()) return { success: false, error: 'EIO' };
        if (method === RPC_METHODS.STAT_FILE) return { success: true, exists: true, kind: 'directory' };
        if (method === RPC_METHODS.LIST_DIRECTORY) return { success: true, entries: [{ type: 'file', name: 'filter.md', size: 60 }] };
        if (method === RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE || method === RPC_METHODS.READ_FILE) return { success: true, content: btoa('# Keep a filter\nYou know it works when the filter stays after reopening.\n') };
        return undefined;
      },
    } : {}),
    request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [storePlainReviewCommentFixture(root)], cursor: null })
      : Response.json({}, { status: 404 }) });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Add saved filters', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Add saved filters' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: options.failed ? 'failed' : 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['qa'], reviewerDisplayNames: { qa: 'QA' },
      ...(options.checkout || options.sessionCheckout ? { comparisonCapture: { target: { kind: 'machine', machineId: 'laptop' }, input: { cwd: options.sessionCheckout ? '/work/review-ledger' : '/work/ledger', ...(options.sessionCheckout ? { sessionId: 'reviewed-session' } : {}), comparisonId: 'c'.repeat(64), source: { kind: 'workingTree' } } } } : {}), runs: options.workflow ? [{ kind: 'workflow', runId: '11111111-1111-4111-8111-111111111111' }] : [],
      ...(options.failed ? { tryItReviewerIds: ['qa'] } : {}),
      reviewerOutcomes: [{ reviewerId: 'qa', outcome: options.failed ? 'failed' : 'completed', ...(options.failed || options.tester === false ? {} : { tryIt: options.onlyNotCovered ? { v: 1, targets: [], scenarios: [], recordings: [], steps: [], notCovered: [options.onlyNotCovered] }
        : { ...buildReviewTryItReportFixture({ recording: 'unavailable', story: options.story }), howToTry: options.howToTry } }) }] }] }),
    ownerAccountId: 'alice', access: options.access ?? 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  if (options.savedTestId) fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ ...artifact, id: options.savedTestId, title: 'Saving a filter',
    rawHeader: { kind: 'workflow-definition.v1', definitionId: options.savedTestId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saving a filter' }, purpose: 'test', previewSteps: ['Save it'],
      savedFrom: { reviewId, expectationId: reviewTryItRoundExpectationIdV1(1, { scenarioId: 'save', targetId: 'desktop', title: 'Saving a filter shows it in the sidebar' }) } } }, 'alice'));
  return await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} step={options.step} focusThreadId={options.focusThreadId} />);
}

it('opens the QA tab at the step its address names', async () => {
  const screen = await open('qa-step', { step: JSON.stringify(stepOf('qa-step')) });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:panel:qa')).not.toBeNull());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Still all 1,284'));
  } finally { await screen.unmount(); }
});

it('leaves the step out of the address once the person goes to another tab, so the same step can be opened again', async () => {
  const screen = await open('qa-leave', { step: JSON.stringify(stepOf('qa-leave')) });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:panel:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:findings');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:panel:findings')).not.toBeNull());
    expect(vi.mocked(router.setParams)).toHaveBeenLastCalledWith({ step: undefined });
  } finally { await screen.unmount(); }
});

it('opens the saved feature page through the captured Session when there is no tester turn', async () => {
  const screen = await open('qa-session-map', { story: 'features_none', sessionCheckout: true });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.getTextContent(), JSON.stringify(fixture?.requests.map(({ method, payload }) => ({ method, payload })))).toContain('the filter stays after reopening.'));
  } finally { await screen.unmount(); }
});

it('opens the saved test of an expectation instead of offering to save it again', async () => {
  const savedTestId = '00000000-0000-4000-8000-000000000007';
  const screen = await open('qa-saved-test', { story: 'passed', savedTestId });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:expectation:save')).not.toBeNull());
    await screen.pressByTestIdAsync('review-try-it:expectation:save');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:open-test')).not.toBeNull());
    await screen.pressByTestIdAsync('review-try-it:open-test');
    expect(vi.mocked(router.push)).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(router.push).mock.calls[0]![0])).toContain(savedTestId);
  } finally { await screen.unmount(); }
});

it('says in the report that the map can’t be read, and reads it again on Try again', async () => {
  let failing = true;
  const screen = await open('qa-map-unread', { story: 'features_none', sessionCheckout: true, mapFails: () => failing });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('appMap.unread')));
    expect(screen.getTextContent()).not.toContain('EIO');
    failing = false;
    await screen.pressByTestIdAsync('review-try-it:map-unread-action');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('the filter stays after reopening.'));
    expect(screen.getTextContent()).not.toContain(t('appMap.unread'));
  } finally { await screen.unmount(); }
});

it('opens one sheet for all that was tried', async () => {
  const show = vi.spyOn(Modal, 'show').mockReturnValue('sheet');
  const screen = await open('qa-keep-all', { story: 'passed' });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:keep-all')).not.toBeNull());
    await screen.pressByTestIdAsync('review-try-it:keep-all');
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    const { props } = show.mock.calls[0]![0] as unknown as { props: Record<string, unknown> };
    expect(props).toMatchObject({ reviewId: 'qa-keep-all', roundOrdinal: 1 });
    expect(props.onlyKey).toBeUndefined();
  } finally { show.mockRestore(); await screen.unmount(); }
});

it.each([['the owner', undefined, true, true], ['a reader', 'view', true, false], ['the owner of a round without a folder', undefined, false, false]] as const)('offers how to try the repository to %s only where it can be saved', async (_who, access, checkout, offered) => {
  const show = vi.spyOn(Modal, 'show').mockReturnValue('sheet');
  const screen = await open(`qa-how-${access}-${checkout}`, { story: 'passed', access, checkout, howToTry: 'Start with pnpm dev.' });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:how-to-try')).not.toBeNull());
    if (!offered) { expect(screen.findHostByTestId('review-try-it:how-to-try:open')).toBeNull(); return; }
    await screen.pressByTestIdAsync('review-try-it:how-to-try:open');
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    expect((show.mock.calls[0]![0] as unknown as { props: Record<string, unknown> }).props).toMatchObject({ checkout: { machineId: 'laptop', directory: '/work/ledger' } });
  } finally { show.mockRestore(); await screen.unmount(); }
});

it('does not offer a file for an older passing report with no tester instructions', async () => {
  const screen = await open('qa-no-how-to-try', { story: 'passed', checkout: true });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    expect(screen.findHostByTestId('review-try-it:how-to-try')).toBeNull();
  } finally { await screen.unmount(); }
});

it('calls a tester that could not start a tester', async () => {
  const screen = await open('tester-failed', { failed: true });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:runs')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:runs');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:runs')).not.toBeNull());
    expect(screen.getTextContent()).toContain('Testers');
    expect(screen.getTextContent()).not.toMatch(/reviewer|read the/i);
  } finally { await screen.unmount(); }
});

it('says what a tester could not cover when it carried out no step', async () => {
  const screen = await open('only-not-covered', { onlyNotCovered: 'The tester did not return a readable Try it report.' });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:not-covered')).not.toBeNull());
    expect(screen.getTextContent()).toContain('The tester did not return a readable Try it report.');
  } finally { await screen.unmount(); }
});

it('has no QA tab when nobody tried the app, whatever the address says', async () => {
  const screen = await open('no-tester', { tester: false, step: JSON.stringify(stepOf('no-tester')) });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:panel:findings')).not.toBeNull());
    expect(screen.findHostByTestId('review-detail:tab:qa')).toBeNull();
    expect(screen.findHostByTestId('review-detail:tab:findings')).not.toBeNull();
  } finally { await screen.unmount(); }
});

it.each([1440, 390])('leads from a finding to its step in one press at width %s', async layoutWidth => {
  width = layoutWidth;
  const reviewId = `finding-step-${layoutWidth}`;
  const screen = await open(reviewId, { focusThreadId: 'qa-finding' });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:show-step')).not.toBeNull());
    await screen.pressByTestIdAsync('review-try-it:show-step');
    const url = new URL(String(vi.mocked(router.push).mock.calls.at(-1)?.[0]), 'https://app.test');
    expect(url.pathname).toBe(`/reviews/${reviewId}`);
    expect(JSON.parse(url.searchParams.get('step')!)).toEqual(stepOf(reviewId));
  } finally { await screen.unmount(); }
});

it.each([['the owner', undefined, true], ['a reader', 'view', false]] as const)('offers Try again to %s only if they may start it', async (_who, access, offered) => {
  const screen = await open(`qa-again-${offered}`, { workflow: true, access });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:lead')).not.toBeNull());
    if (offered) await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:again')).not.toBeNull());
    else expect(screen.findHostByTestId('review-try-it:again')).toBeNull();
  } finally { await screen.unmount(); }
});

/** The comparison's window stands over the page. */
function showBigView(page: React.ReactElement) {
  type Big = { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
  let big: Big | null = null;
  let redraw = () => {};
  const show = vi.spyOn(Modal, 'show').mockImplementation(config => { big = config as unknown as Big; redraw(); return 'big'; });
  const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => { big = null; redraw(); });
  function Page() {
    const [, draw] = React.useReducer((count: number) => count + 1, 0);
    redraw = draw;
    return <>{page}{big ? <big.component {...big.props} onClose={() => {}} /> : null}</>;
  }
  return { page: <Page />, isOpen: () => big !== null, dispose: () => { show.mockRestore(); hide.mockRestore(); } };
}

it('compares the opened round, and shows each round its own comparison', async () => {
  const reviewId = 'qa-compare-rounds';
  const link = (round: number) => ({ runId: `22222222-2222-4222-8222-22222222222${round}`, baseUrl: `http://localhost:517${round}/` });
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }) });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Add saved filters', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Add saved filters' },
    // Round 3 has none yet.
    body: JSON.stringify({ v: 1, rounds: [1, 2, 3].map(ordinal => ({ ordinal, state: 'completed', startedAt: ordinal, finishedAt: ordinal + 1, reviewerIds: ['qa'], reviewerDisplayNames: { qa: 'QA' }, runs: [],
      reviewerOutcomes: [{ reviewerId: 'qa', outcome: 'completed', tryIt: { ...buildReviewTryItReportFixture({ recording: 'unavailable' }), ...(ordinal < 3 ? { comparison: link(ordinal) } : {}) } }] })) }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const big = showBigView(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const screen = await fixture.render(big.page);
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const openRound = (ordinal: number) => act(async () => screen.findByType(ReviewDetailView).props.onSelectRound(ordinal));
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    // The newest round's code stands on no known computer and nothing was compared, so there is nothing to offer.
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:lead')).not.toBeNull());
    expect(screen.findHostByTestId('review-try-it:compare')).toBeNull();
    for (const [round, other] of [[2, 1], [1, 2]] as const) {
      await openRound(round);
      await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:compare')).not.toBeNull());
      await screen.pressByTestIdAsync('review-try-it:compare');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(`localhost:517${round}`));
      expect(screen.getTextContent()).not.toContain(`localhost:517${other}`);
    }
    // The link names the step on screen in the opened round.
    const copied: string[] = [];
    installBrowserClipboardBoundary(async text => { copied.push(text); });
    await screen.pressByTestIdAsync('review-try-it:big:copy-link');
    await vi.waitFor(() => expect(copied).toHaveLength(1));
    const url = new URL(copied[0]!, 'https://app.test');
    expect(url.pathname).toBe(`/reviews/${reviewId}`);
    expect(url.searchParams.get('roundOrdinal')).toBe('1');
    expect(url.searchParams.get('compare')).toBe('1');
    const step = readTryItStepRouteParam(url.searchParams.get('step') ?? undefined, reviewId)!;
    expect(step).toMatchObject({ roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename' });
    expect(screen.findHostByTestId(`review-try-it:step:${step.stepId}`)).not.toBeNull();
    await openRound(3);
    expect(big.isOpen()).toBe(false);
    expect(screen.findHostByTestId('review-try-it:compare')).toBeNull();
    // Whoever opens the link stands before the same comparison; the bare step still opens the player.
    await screen.unmount();
    for (const shows of [true, false]) {
      const other = showBigView(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} roundOrdinal={1} step={url.searchParams.get('step')!} comparing={shows} />);
      const opened = await fixture.render(other.page);
      try {
        await vi.waitFor(() => expect(opened.findHostByTestId(`review-try-it:step:${step.stepId}`)).not.toBeNull());
        if (shows) await vi.waitFor(() => expect(opened.getTextContent()).toContain('localhost:5171'));
        expect(other.isOpen()).toBe(shows);
      } finally { await opened.unmount(); other.dispose(); }
    }
  } finally { await screen.unmount(); big.dispose(); }
});
