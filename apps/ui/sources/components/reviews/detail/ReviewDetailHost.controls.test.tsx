import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ReviewReviewersSetInputV1Schema, type ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { standardCleanup } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentPrepareMutationRequestV1Schema,
  ReviewCommentPrepareMutationResponseV1Schema, ReviewCommentCommitMutationRequestV1Schema,
  type ReviewCommentPrepareMutationResponseV1 } from '@happier-dev/protocol/reviews/comments/mutation';
import { readReviewFindingDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

it('mounts semantic finding selection, filter, tab and open commands against the opened Review', async () => {
  const reviewId = 'semantic-review-controls';
  const root = buildReviewCommentFixture({ id: 'semantic-root', threadId: 'semantic-root', reviewId,
    accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: '4'.repeat(64),
    finding: { id: 'semantic-finding', title: 'Semantic finding', summary: 'Opened finding', severity: 'high', category: 'correctness' } });
  const accepted = buildReviewCommentFixture({ id: 'semantic-accepted', threadId: 'semantic-accepted', reviewId,
    accountId: 'alice', state: 'open', reviewTriageStatus: 'accept', roundOrdinal: 1, findingIdentity: '5'.repeat(64),
    finding: { id: 'semantic-accepted-finding', title: 'Accepted finding', summary: 'Already accepted', severity: 'high', category: 'correctness' } });
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://semantic-review-controls.test', request: async url => {
    if (new URL(String(url)).pathname === '/v1/reviews/comments') return Response.json({ items: [root, accepted].map(storePlainReviewCommentFixture), cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Semantic controls', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Semantic controls' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { ReviewFindingRow } = await import('@/components/sessions/reviews/findings/ReviewFindingRow');
  let commands: ReturnType<typeof useCurrentUiContextComposedCommands> = [];
  function ObserveCommands() { commands = useCurrentUiContextComposedCommands(); return null; }
  function OpenReview() {
    const { binding } = useServerCredentialAccountScopeBinding(artifact.sourceServerId);
    return <CurrentUiContextCommandsProvider authority={binding}>
      <ObserveCommands /><ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />
    </CurrentUiContextCommandsProvider>;
  }
  const screen = await fixture.render(<OpenReview />);
  const invoke = async (description: string, input: Record<string, string | string[]>) => {
    const command = commands.find(row => row.description?.includes(description))?.command;
    if (command?.kind !== 'hostLocal') throw new Error(`Missing mounted Review command: ${description}`);
    await act(async () => { expect(await command.invoke({ input, signal: new AbortController().signal,
      context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
  };
  try {
    await vi.waitFor(() => expect(screen.findAllByType(ReviewFindingRow)).toHaveLength(2));
    await invoke('Select canonical finding roots', { rowIds: [root.id] });
    expect(screen.findHostByTestId(`review-findings:select:${root.id}`)?.props.accessibilityState.checked).toBe(true);
    await invoke('Filter findings', { filter: 'accept' });
    expect(screen.findAllByType(ReviewFindingRow).map(row => row.props.rowId)).toEqual([accepted.id]);
    await invoke('Filter findings', { filter: 'all' });
    await invoke('Open a finding', { commentId: root.id });
    expect(screen.findAllByType(ReviewFindingRow).find(row => row.props.rowId === root.id)?.props.expanded).toBe(true);
    await invoke('Open a Review tab', { tab: 'activity' });
    expect(screen.findByType(ReviewDetailView).props.activeTab).toBe('activity');
    await invoke('Open a Review tab', { tab: 'findings' });
    expect(screen.findHostByTestId(`review-findings:select:${root.id}`)?.props.accessibilityState.checked).toBe(true);
  } finally { await screen.unmount(); }
});

it('leads with one Implement primary while findings await, and keeps selection behind Select', async () => {
  const reviewId = 'one-primary-review';
  const pending = buildReviewCommentFixture({ id: 'pending-root', threadId: 'pending-root', reviewId,
    accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: '6'.repeat(64),
    finding: { id: 'pending-finding', title: 'Pending finding', summary: 'Waiting for a decision', severity: 'high', category: 'correctness' } });
  const accepted = buildReviewCommentFixture({ id: 'accepted-root', threadId: 'accepted-root', reviewId,
    accountId: 'alice', state: 'open', reviewTriageStatus: 'accept', roundOrdinal: 1, findingIdentity: '7'.repeat(64),
    finding: { id: 'accepted-finding', title: 'Accepted finding', summary: 'To implement', severity: 'high', category: 'correctness' } });
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://one-primary-review.test', request: async url => {
    if (new URL(String(url)).pathname === '/v1/reviews/comments') return Response.json({ items: [pending, accepted].map(storePlainReviewCommentFixture), cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'One primary', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'One primary' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { ReviewFindingRow } = await import('@/components/sessions/reviews/findings/ReviewFindingRow');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.findAllByType(ReviewFindingRow)).toHaveLength(2));
    // One primary: the header names the fixes; no second Implement inside the tab, New round waits in "…".
    expect(screen.findByType(ReviewDetailView).props.primaryAction?.title).toBe(t('runPage.review.implementFixes', { count: 1 }));
    expect(screen.findHostByTestId('review-detail:implement')).toBeNull();
    // At rest each finding shows its status glyph only; Select reveals the checkboxes.
    expect(screen.findHostByTestId('review-findings:select:pending-root')).toBeNull();
    await screen.pressByTestIdAsync('review-findings:select-mode');
    expect(screen.findHostByTestId('review-findings:select:pending-root')?.props.accessibilityState.checked).toBe(false);
    const selectingView = screen.findByType(ReviewDetailView).props;
    await screen.pressByTestIdAsync('review-findings:select:pending-root');
    expect(screen.findByType(ReviewDetailView).props).toBe(selectingView);
    expect(screen.findHostByTestId('review-detail:implement-primary')).toBeNull();
    // Selecting, the row is the checkbox: its check takes the glyph's place, so it no longer opens the finding.
    expect(screen.findHostByTestId('review-finding-toggle:pending-root')).toBeNull();
    // The bottom bar holds the decision verbs only; applying the decided fixes stays the header's one primary.
    expect(screen.findHostByTestId('review-detail:bulk:accept')).not.toBeNull();
    expect(screen.findHostByTestId('review-detail:bulk:implement')).toBeNull();
    await screen.pressByTestIdAsync('review-findings:select:pending-root');
    expect(screen.findHostByTestId('review-detail:implement-primary')).not.toBeNull();
  } finally { await screen.unmount(); }
});

it.each([
  { name: 'shows the implementation commit as history without a Fixed filter or another implementation', paginated: false },
  { name: 'keeps New round in the menu', paginated: true },
])('recorded implementation history - $name', async ({ paginated }) => {
  const reviewId = paginated ? 'paged-decision-review' : 'fixed-finding-review';
  const roundSummary = 'Captured round verification';
  const implementationCommit = 'a'.repeat(40);
  const fixed = buildReviewCommentFixture({ id: 'fixed-root', threadId: 'fixed-root', reviewId,
    accountId: 'alice', state: 'resolved', reviewTriageStatus: 'accept', roundOrdinal: 1, findingIdentity: '8'.repeat(64),
    finding: { id: 'fixed-finding', title: 'Fixed finding', summary: 'Already fixed', severity: 'high', category: 'correctness' },
    evidence: [{ kind: 'commit', sha: implementationCommit }] });
  const pending = buildReviewCommentFixture({ id: 'still-pending', threadId: 'still-pending', reviewId,
    accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: '9'.repeat(64),
    finding: { id: 'still-pending-finding', title: 'Pending finding', summary: 'Waiting', severity: 'medium', category: 'correctness' } });
  const human: ReviewHumanStateV1 = { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
    needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: true, requestedVerdict: false,
      pendingDecisions: true, canSubmitVerdict: false } };
  const commentCursors: (string | null)[] = [];
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname === '/v1/reviews/get') return Response.json({
      review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
        counts: { total: 2, needsDecision: 1 } }, human });
    if (pathname === '/v1/reviews/comments') {
      const cursor = searchParams.get('cursor');
      commentCursors.push(cursor);
      const page = !paginated ? { items: [fixed, pending], cursor: null }
        : cursor === 'next-page' ? { items: [pending], cursor: null } : { items: [fixed], cursor: 'next-page' };
      return Response.json({ ...page, items: page.items.map(storePlainReviewCommentFixture) });
    }
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Fixed finding', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Fixed finding' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [], summary: roundSummary }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { ReviewFindingRow } = await import('@/components/sessions/reviews/findings/ReviewFindingRow');
  const { t } = await import('@/text');
  let commands: ReturnType<typeof useCurrentUiContextComposedCommands> = [];
  function ObserveCommands() { commands = useCurrentUiContextComposedCommands(); return null; }
  function OpenReview() {
    const { binding } = useServerCredentialAccountScopeBinding(artifact.sourceServerId);
    return <CurrentUiContextCommandsProvider authority={binding}>
      <ObserveCommands />
      <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />
    </CurrentUiContextCommandsProvider>;
  }
  const screen = await fixture.render(<OpenReview />);
  try {
    const rows = () => screen.findAllByType(ReviewFindingRow).map(row => row.props.rowId);
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(2);
      if (paginated) expect(screen.findByType(ReviewDetailView).props.detailPending).toBe(false);
    });
    if (paginated) {
      expect(commentCursors).toEqual([null, 'next-page']);
      const view = screen.findByType(ReviewDetailView);
      expect.soft(view.props.primaryAction ?? null, 'the Review reports one finding still awaiting a decision').toBeNull();
      expect.soft(view.props.menu.some((item: { id: string }) => item.id === 'new-round')).toBe(true);
      const readsBeforeRuns = [...commentCursors];
      const command = commands.find(row => row.description?.includes('Open a Review tab'))?.command;
      if (command?.kind !== 'hostLocal') throw new Error('Missing mounted Review tab command');
      await act(async () => {
        expect(await command.invoke({ input: { tab: 'runs' }, signal: new AbortController().signal,
          context: { surface: 'agent' } })).toMatchObject({ ok: true });
      });
      const runsView = screen.findByType(ReviewDetailView);
      expect(runsView.props.activeTab).toBe('runs');
      expect(screen.findHostByTestId('review-detail:panel:runs')).not.toBeNull();
      expect.soft(runsView.props.primaryAction ?? null, 'Runs uses the same admitted pending count').toBeNull();
      expect.soft(runsView.props.menu.some((item: { id: string }) => item.id === 'new-round')).toBe(true);
      expect(commentCursors).toEqual(readsBeforeRuns);
      return;
    }
    const row = screen.findAllByType(ReviewFindingRow).find(item => item.props.rowId === fixed.id)!;
    expect(row.props.resolution).toBe(t('reviewWalkthrough.detail.fixedIn', { sha: implementationCommit.slice(0, 7) }));
    expect(row.props.decisionEditable).toBe(false);
    // Nothing is left to implement and one finding still waits: no header primary, no Implement anywhere.
    const view = screen.findByType(ReviewDetailView);
    expect(view.props.primaryAction ?? null).toBeNull();
    expect(view.props.menu.some((item: { id: string }) => item.id === 'implement')).toBe(false);
    // Totals belong to the filter chips; the shared glance keeps the verdict followed by the round's facts.
    expect(screen.findHostByTestId('review-findings:filter:all')?.props.accessibilityLabel).toBe(`${t('common.all')} 2`);
    expect(screen.findHostByTestId('review-findings:filter:fixed')).toBeNull();
    const facts = screen.findHostByTestId('review-detail:facts');
    expect(facts?.children).toEqual([roundSummary]);
    const verdict = screen.findHostByTestId('review-detail:glance');
    const lines = verdict?.findAll(node => typeof node.type === 'string'
      && (node.props.testID === 'review-detail:facts' || node.children.includes(view.props.glance.sentence)));
    expect(lines?.map(node => node === facts ? 'facts' : 'verdict')).toEqual(['verdict', 'facts']);
  } finally { await screen.unmount(); }
});

it('offers no primary from a Review still loading: never New round, and no placeholder until the real one lands (G, U8 R5 B6)', async () => {
  const reviewId = 'loading-primary-review';
  const accepted = buildReviewCommentFixture({ id: 'loading-accepted', threadId: 'loading-accepted', reviewId,
    accountId: 'alice', state: 'open', reviewTriageStatus: 'accept', roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
    finding: { id: 'loading-accepted-finding', title: 'Accepted finding', summary: 'To implement', severity: 'high', category: 'correctness' } });
  const human: ReviewHumanStateV1 = { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
    needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
      pendingDecisions: false, canSubmitVerdict: false } };
  const gate = () => { let open!: () => void; const opened = new Promise<void>(resolve => { open = resolve; }); return { open, opened }; };
  const detailRead = gate();
  const commentsRead = gate();
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://loading-primary-review.test', request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/get') {
      await detailRead.opened;
      return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 } }, human });
    }
    if (path === '/v1/reviews/comments') {
      await commentsRead.opened;
      return Response.json({ items: [accepted].map(storePlainReviewCommentFixture), cursor: null });
    }
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Loading primary', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Loading primary' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const newRound = t('reviewWalkthrough.detail.newRound');
  const primary = () => screen.findAllByType(ReviewDetailView)[0]?.props.primaryAction ?? null;
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    // Neither the person's state nor the findings are known: nothing is offered, least of all New round.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(primary()?.title ?? null).not.toBe(newRound);
    expect(primary()?.onPress ? primary()?.disabled === true || primary()?.loading === true : true).toBe(true);
    // The person is known, the findings are not: no primary yet, and no grey placeholder held for one (U8 R5 B6).
    await act(async () => { detailRead.open(); });
    await vi.waitFor(() => expect(screen.findAllByType(ReviewDetailView)).toHaveLength(1));
    expect(primary()).toBeNull();
    // Both known: the real primary takes the same slot.
    await act(async () => { commentsRead.open(); });
    await vi.waitFor(() => expect(primary()?.title).toBe(t('runPage.review.implementFixes', { count: 1 })));
    expect(primary()?.loading ?? false).toBe(false);
  } finally { await screen.unmount(); }
});

it('shows findings at once and holds the People row in place while its read loads, so the tabs never move (FINALISE B2)', async () => {
  const reviewId = 'steady-tabs-review';
  // One person was asked: their People row is the owner's data and arrives with the read.
  const human: ReviewHumanStateV1 = { reviewId, roundOrdinal: 1, verdicts: [],
    requests: [{ id: 'steady-bob', roundOrdinal: 1, principal: { kind: 'account', accountId: 'bob' }, required: true, needsAccess: false }],
    needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
      pendingDecisions: false, canSubmitVerdict: false } };
  let openDetail!: () => void;
  const detailOpened = new Promise<void>(resolve => { openDetail = resolve; });
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://steady-tabs-review.test', request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/get') {
      await detailOpened;
      return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } }, human });
    }
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  // One round, two scored reviewers: the round section and the score line come from the Review record itself.
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Steady tabs', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Steady tabs' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
      reviewerIds: ['steady-reviewer-1', 'steady-reviewer-2'], runs: [], reviewerQuality: [
        { reviewerId: 'steady-reviewer-1', displayName: 'Codex', score: 4, rationale: 'Clean.' },
        { reviewerId: 'steady-reviewer-2', score: 2, rationale: 'Untested.' }] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  // The record-backed header keeps its order when the People read lands.
  const fromRecord = () => [
    screen.findHostByTestId('review-detail:header') ? 'header' : null,
    screen.findHostByTestId('review-detail:glance') || screen.findHostByTestId('review-detail:glance:pending') ? 'glance' : null,
    screen.findHostByTestId('review-detail:quality') ? 'quality' : null,
    screen.findHostByTestId('review-detail:group:reviewers') ? 'reviewers' : null,
  ].filter(Boolean);
  const block = () => ({ people: screen.findHostByTestId('review-detail:group:people') !== null,
    peoplePending: screen.findHostByTestId('review-detail:group:people:pending') !== null,
    tabs: screen.findHostByTestId('review-detail:tab:findings') !== null,
    findings: screen.findHostByTestId('review-detail:panel:findings') !== null });
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    const loading = fromRecord();
    expect(loading).toEqual(['header', 'glance', 'quality', 'reviewers']);
    expect(block()).toEqual({ people: true, peoplePending: true, tabs: true, findings: true });
    expect(screen.findAllByType(ReviewDetailView)[0]?.props.primaryAction?.title ?? null).not.toBe(t('reviewWalkthrough.detail.newRound'));
    await act(async () => { openDetail(); });
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:glance')).not.toBeNull());
    expect(block()).toEqual({ people: true, peoplePending: false, tabs: true, findings: true });
    expect(fromRecord()).toEqual(loading);
  } finally { await screen.unmount(); }
});

it('holds the round section above the tabs while the Review record itself loads, so the tabs land where they stay (FINALISE B2)', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://cold-review.test', request: async () => Response.json({}, { status: 404 }) });
  const { ReviewDetailState } = await import('./ReviewDetailView');
  const screen = await fixture.render(<ReviewDetailState kind="loading" />);
  try {
    const order = ['review-detail:glance:pending', 'review-detail:loading:round', 'review-detail:tab:findings']
      .filter(id => screen.findHostByTestId(id) !== null);
    expect(order).toEqual(['review-detail:glance:pending', 'review-detail:loading:round', 'review-detail:tab:findings']);
  } finally { await screen.unmount(); }
});

it('keeps the People row when nobody was asked, saying so, so a cold open never shifts the tabs up (FINALISE B2)', async () => {
  const reviewId = 'nobody-asked-review';
  const human: ReviewHumanStateV1 = { reviewId, roundOrdinal: 1, verdicts: [], requests: [],
    needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
      pendingDecisions: false, canSubmitVerdict: false } };
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://nobody-asked-review.test', request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/get') return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository',
      sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
      counts: { total: 0, needsDecision: 0 } }, human });
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Nobody asked', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Nobody asked' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['step-1-reviewer-1'], runs: [],
      reviewerDisplayNames: { 'step-1-reviewer-1': 'Codex' } }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:people:none')).not.toBeNull());
    expect(screen.findHostByTestId('review-detail:group:people')).not.toBeNull();
    expect(screen.findHostByTestId('review-detail:group:people:pending')).toBeNull();
    // Nobody was asked, so nothing is done: the row draws no check mark.
    const { ReviewDetailView } = await import('./ReviewDetailView');
    const groups = screen.findByType(ReviewDetailView).props.rounds[0]!.groups as readonly { id: string; status: string }[];
    expect(groups.find(group => group.id === 'people')?.status).toBe('waiting');
  } finally { await screen.unmount(); }
});

it.each(['cold', 'warm'] as const)('keeps "…" on the header\'s trailing edge before and after the primary arrives, with the primary to its left (G4, %s)', async open => {
  const reviewId = `trailing-more-${open}`;
  const human: ReviewHumanStateV1 = { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
    needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: true, requestedVerdict: true,
      pendingDecisions: false, canSubmitVerdict: true } };
  let openDetail!: () => void;
  const detailOpened = open === 'warm' ? Promise.resolve() : new Promise<void>(resolve => { openDetail = resolve; });
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://trailing-more-${open}.test`, request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/get') {
      await detailOpened;
      return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } }, human });
    }
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Trailing more', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Trailing more' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { t } = await import('@/text');
  const submit = t('reviewWalkthrough.detail.submitReview');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  // The header's controls in drawing order: "…" must be the last one, whatever stands before it.
  const headerControls = () => {
    const header = JSON.stringify(screen.findHostByTestId('review-detail:header') ? screen.tree.toJSON() : null);
    const more = header.indexOf('"review-detail:more"');
    const primary = header.indexOf(`"accessibilityLabel":${JSON.stringify(submit)}`);
    return { more: more >= 0, primary: primary >= 0, moreTrailing: more >= 0 && (primary < 0 || more > primary) };
  };
  try {
    if (open === 'cold') {
      await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:more')).not.toBeNull());
      expect(headerControls()).toEqual({ more: true, primary: false, moreTrailing: true });
      await act(async () => { openDetail(); });
    }
    await vi.waitFor(() => expect(headerControls().primary).toBe(true));
    expect(headerControls()).toEqual({ more: true, primary: true, moreTrailing: true });
  } finally { await screen.unmount(); }
});

it.each([
  { name: 'has answered this round', access: 'owner', asked: true, offered: true },
  { name: 'has Edit and was not asked', access: 'edit', asked: false, offered: true },
  { name: 'has View and was not asked', access: 'view', asked: false, offered: false },
] as const)('keeps Submit review in "…" for a person who $name ($offered), so the next step can lead', async ({ access, asked, offered }) => {
  const reviewId = `answered-review-${access}`;
  const verdicts = [
    { accountId: 'alice', roundOrdinal: 1, verdict: 'approve', body: 'Earlier review' },
    { accountId: 'bob', roundOrdinal: 2, verdict: 'comment', body: 'A different review' },
    { accountId: 'alice', roundOrdinal: 2, verdict: 'request_changes', body: 'Please add coverage' },
  ] as const;
  const writes: unknown[] = [];
  let human: ReviewHumanStateV1 = { reviewId, roundOrdinal: 2,
    requests: asked ? [{ id: 'me', roundOrdinal: 2, principal: { kind: 'account', accountId: 'alice' }, required: true, needsAccess: false }] : [],
    verdicts: asked ? verdicts.map(({ body, ...verdict }) => ({ ...verdict, submittedAt: 1, revision: 1,
      content: { t: 'plain', v: { reviewId, roundOrdinal: verdict.roundOrdinal, accountId: verdict.accountId, revision: 1, body } },
    })) : [],
    needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
      pendingDecisions: false, canSubmitVerdict: asked } };
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://answered-review-${access}.test`, request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v1/reviews/${reviewId}/verdicts`) {
      const input = JSON.parse(String(init?.body));
      writes.push(input);
      human = { ...human, verdicts: human.verdicts.map(row => row.accountId === 'alice' && row.roundOrdinal === 2
        ? { ...row, verdict: input.verdict, revision: row.revision + 1, content: input.content } : row) };
      return Response.json(human);
    }
    if (path === '/v1/reviews/get') return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository',
      sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 2, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
      counts: { total: 0, needsDecision: 0 } }, human });
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Answered', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Answered' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] },
      { ordinal: 2, state: 'completed', startedAt: 2, finishedAt: 3, reviewerIds: [], runs: [] } ] }),
    ownerAccountId: access === 'owner' ? 'alice' : 'bob', access, storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const submit = t('reviewWalkthrough.detail.submitReview');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    const view = () => screen.findByType(ReviewDetailView).props;
    const entry = () => view().menu.find((item: { id: string }) => item.id === 'submit');
    if (!offered) {
      await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:people:none')).not.toBeNull());
      expect(entry()).toBeUndefined();
      expect(view().primaryAction?.title).not.toBe(submit);
      return;
    }
    await vi.waitFor(() => expect(entry()).toMatchObject({ title: submit }));
    expect(view().primaryAction?.title).not.toBe(submit);
    await act(async () => { entry().onSelect(); });
    expect(view().submit, 'a changed mind still opens the same form').not.toBeNull();
    if (asked) {
      await vi.waitFor(() => expect(screen.findHostByTestId('review-submit:body')?.props.value).toBe('Please add coverage'));
      await act(async () => { screen.changeTextByTestId('review-submit:body', 'Please add boundary coverage'); });
      await screen.pressByTestIdAsync('review-submit:send');
      await vi.waitFor(() => expect(writes).toEqual([expect.objectContaining({ verdict: 'request_changes',
        content: { t: 'plain', v: expect.objectContaining({ body: 'Please add boundary coverage' }) } })]));
      await vi.waitFor(() => expect(screen.findHostByTestId('review-submit:body')).toBeNull());
      await act(async () => { publishHomeAccountChange(fixture!.scope.serverId, [reviewId], { changeKinds: ['artifact'],
        artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })], feedPageConsumed: true }); });
      await vi.waitFor(() => expect(view().rounds[1].groups.find((group: { id: string }) => group.id === 'people')
        .participants.some((person: { body?: string }) => person.body === 'Please add boundary coverage')).toBe(true));
      await act(async () => { entry().onSelect(); });
      await vi.waitFor(() => expect(screen.findHostByTestId('review-submit:body')?.props.value).toBe('Please add boundary coverage'));
      await screen.pressByTestIdAsync('review-submit:verdict:approve');
      await screen.pressByTestIdAsync('review-submit:send');
      await vi.waitFor(() => expect(writes[1]).toEqual(expect.objectContaining({ verdict: 'approve',
        content: { t: 'plain', v: expect.objectContaining({ body: 'Please add boundary coverage' }) } })));
    }
  } finally { await screen.unmount(); }
});

it.each(['clear', 'conflict', 'round advances'] as const)('keeps verdict submission consistent when %s', async (scenario) => {
  const reviewId = 'verdict-draft';
  const original = { accountId: 'alice', roundOrdinal: 1, verdict: 'request_changes', submittedAt: 1, revision: 1,
    content: { t: 'plain', v: { reviewId, roundOrdinal: 1, accountId: 'alice', revision: 1, body: 'Saved summary' } } } as const;
  let verdict: ReviewHumanStateV1['verdicts'][number] = original;
  let roundOrdinal = 1;
  let metadataReads = 0;
  const writes: Array<{ roundOrdinal: number; expectedRevision?: number; verdict: typeof verdict.verdict; content?: typeof verdict.content }> = [];
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://verdict-draft.test', request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    const human = () => ({ reviewId, roundOrdinal, requests: [], verdicts: [verdict],
      needsYou: { reviewId, roundOrdinal, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
        pendingDecisions: false, canSubmitVerdict: false } });
    if (path === `/v1/reviews/${reviewId}/verdicts`) {
      const input = JSON.parse(String(init?.body)) as typeof writes[number];
      writes.push(input);
      if (input.roundOrdinal !== roundOrdinal) return Response.json({ error: 'review_round_not_admitted' }, { status: 409 });
      if (input.expectedRevision !== undefined && input.expectedRevision !== verdict.revision) {
        return Response.json({ error: 'review_verdict_revision_mismatch' }, { status: 409 });
      }
      if (input.verdict !== verdict.verdict || input.content !== undefined) {
        verdict = { ...verdict, verdict: input.verdict, revision: verdict.revision + 1, content: input.content };
      }
      return Response.json(human());
    }
    if (path === '/v1/reviews/get') {
      metadataReads += 1;
      return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository',
        sourceKind: 'direct', state: 'completed', currentRoundOrdinal: roundOrdinal, startedAt: 1, finishedAt: 2,
        createdAt: 1, updatedAt: roundOrdinal, counts: { total: 0, needsDecision: 0 } }, human: human() });
    }
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Review draft', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Review draft' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  const publish = () => publishHomeAccountChange(fixture!.scope.serverId, [reviewId], { changeKinds: ['artifact'],
    artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })], feedPageConsumed: true });
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { ReviewSubmitPanel } = await import('./ReviewSubmitPanel');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const view = () => screen.findByType(ReviewDetailView).props;
  const entry = () => view().menu.find((item: { id: string }) => item.id === 'submit');
  const draft = () => screen.findHostByTestId('review-submit:body')?.props.value;
  const open = async (initial: string) => {
    await vi.waitFor(() => expect(entry()).toBeDefined());
    await act(async () => { entry().onSelect(); });
    await vi.waitFor(() => expect(draft()).toBe(initial));
  };
  try {
    await open('Saved summary');
    await act(async () => { screen.changeTextByTestId('review-submit:body', scenario === 'clear' ? '' : 'My draft'); });
    if (scenario === 'clear') {
      await screen.pressByTestIdAsync('review-submit:send');
      await vi.waitFor(() => expect(draft()).toBeUndefined());
      expect(writes[0]).toMatchObject({ expectedRevision: 1, verdict: 'request_changes',
        content: { t: 'plain', v: { body: '', revision: 2 } } });
      await act(async () => { publish(); });
      await vi.waitFor(() => expect(metadataReads).toBeGreaterThan(1));
      await open('');
      await screen.pressByTestIdAsync('review-submit:send');
      await vi.waitFor(() => expect(draft()).toBeUndefined());
      expect(writes[1]).toEqual(expect.objectContaining({ expectedRevision: 2, verdict: 'request_changes' }));
      expect(writes[1]).not.toHaveProperty('content');
      expect(verdict.revision).toBe(2);
    } else if (scenario === 'conflict') {
      verdict = { ...original, verdict: 'approve', revision: 2,
        content: { t: 'plain', v: { ...original.content.v, revision: 2, body: 'From another device' } } };
      await act(async () => { publish(); });
      await vi.waitFor(() => expect(view().rounds[0].groups.find((group: { id: string }) => group.id === 'people')
        .participants.some((person: { body?: string }) => person.body === 'From another device')).toBe(true));
      const readsBeforeSubmit = metadataReads;
      await screen.pressByTestIdAsync('review-submit:send');
      await vi.waitFor(() => expect(writes[0]?.expectedRevision).toBe(1));
      expect(verdict).toMatchObject({ verdict: 'approve', revision: 2 });
      expect(draft()).toBe('My draft');
      await vi.waitFor(() => expect(metadataReads).toBeGreaterThan(readsBeforeSubmit));
      const { t } = await import('@/text');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('approvals.databaseConflictFailure')));
      await screen.pressByTestIdAsync('review-submit:send');
      await vi.waitFor(() => expect(verdict).toMatchObject({ verdict: 'request_changes', revision: 3,
        content: { t: 'plain', v: { body: 'My draft' } } }));
    } else {
      roundOrdinal = 2;
      const updated = { ...artifact, bodyVersion: 2, seq: 2, updatedAt: 2, body: JSON.stringify({ v: 1, rounds: [
        { ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] },
        { ordinal: 2, state: 'completed', startedAt: 2, finishedAt: 3, reviewerIds: [], runs: [] },
      ] }) };
      fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(updated, 'alice'));
      await screen.update(fixture.wrap(<ReviewDetailHost artifact={updated} bodyState="ready" onRetry={() => {}} />));
      await act(async () => { publish(); });
      await vi.waitFor(() => expect(view().selectedRound).toBe(2));
      expect(draft()).toBe('My draft');
      expect(screen.findByType(ReviewSubmitPanel).props.roundOrdinal).toBe(1);
      expect(screen.findHostByTestId('review-submit:send')?.props.accessibilityState.disabled).toBe(true);
      expect(writes).toEqual([]);
    }
  } finally { await screen.unmount(); }
});

it('says the Review is shared, with whom through the Artifact audience owner, and offers Share and Delete in its "…"', async () => {
  const reviewId = 'shared-review-page';
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://shared-review-page.test', request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Shared review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Shared review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  fixture.artifacts.seedAccountGrant(reviewId, 'bob', 'view');
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    // A Team grant reads "Shared with ⟨Team⟩" through the same audience owner (useApprovalProfileAudience test).
    await vi.waitFor(() => expect(screen.findByType(ReviewDetailView).props.meta).toContainEqual(
      expect.objectContaining({ key: 'audience', text: t('artifacts.browser.facts.shared') })));
    const menu = screen.findByType(ReviewDetailView).props.menu.map((item: { id: string }) => item.id);
    expect(menu).toEqual(expect.arrayContaining(['share', 'delete']));
  } finally { await screen.unmount(); }
});

it.each([
  { decision: 'needs_refinement', expected: 'undecided' },
  { decision: 'defer', expected: 'defer' },
] as const)('returns an ignored native finding to $expected through the selected bulk Action and persisted read', async ({ decision, expected }) => {
  const reviewId = `native-bulk-${decision}`;
  const roots = ['selected', 'unselected'].map((id, index) => buildReviewCommentFixture({ id, threadId: id, reviewId,
    accountId: 'alice', state: 'dismissed', reviewTriageStatus: 'accept', roundOrdinal: 1,
    findingIdentity: String(index + 1).repeat(64), finding: { id: `finding-${id}`, title: id,
      summary: `Explanation for ${id}`, severity: 'high', category: 'correctness' } }));
  const stored = new Map(roots.map(root => [root.id, storePlainReviewCommentFixture(root)]));
  const prepared: ReviewCommentPrepareMutationResponseV1[] = [];
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/mutations/prepare')) {
      const request = ReviewCommentPrepareMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
      const derived = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: 'alice',
        actor: { kind: 'user', userId: 'alice' }, current: [...stored.values()].map(row => row.structural),
        runtime: { now: () => 10, createId: prefix => `${prefix}-selected` } });
      const response = ReviewCommentPrepareMutationResponseV1Schema.parse({ v: 1, request, receipt: 'native-bulk', replayed: false,
        ...derived, records: derived.records.map(record => ({ ...record, previous: { structural: stored.get(record.structural.id)!.structural,
          source: { v: 1, layout: 'canonical_v1', envelope: stored.get(record.structural.id)!.sensitiveEnvelope } } })) });
      prepared.push(response);
      return Response.json(response);
    }
    if (path.endsWith('/mutations/commit')) {
      const request = ReviewCommentCommitMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
      const response = prepared.at(-1)!;
      const comments = request.records.map(record => ({ v: 1 as const,
        structural: response.records.find(item => item.structural.id === record.commentId)!.structural,
        sensitiveEnvelope: record.sensitiveEnvelope }));
      for (const row of comments) stored.set(row.structural.id, row);
      return Response.json({ v: 1, replayed: false, failed: response.failed, bulkActionId: response.bulkActionId, comments });
    }
    if (path === '/v1/reviews/comments') return Response.json({ items: [...stored.values()], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Selected finding recovery', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Selected finding recovery' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewFindingRow } = await import('@/components/sessions/reviews/findings/ReviewFindingRow');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.findAllByType(ReviewFindingRow)).toHaveLength(2));
    await screen.pressByTestIdAsync('review-findings:select-mode');
    await screen.pressByTestIdAsync('review-findings:select:selected');
    await screen.pressByTestIdAsync(`review-detail:bulk:${decision}`);
    await vi.waitFor(() => expect(stored.get('selected')!.structural.state).toBe('open'));
    expect(prepared).toHaveLength(1);
    expect(prepared[0]!.request.mutation).toMatchObject({ actionId: 'reviews.comments.bulkTransition',
      input: { commentIds: ['selected'], reviewTriageStatus: decision } });
    const persisted = stored.get('selected')!;
    expect(persisted.sensitiveEnvelope.t).toBe('plain');
    if (persisted.sensitiveEnvelope.t !== 'plain') throw new Error('Expected plain fixture content');
    expect(readReviewFindingDecisionV1(persisted.structural.reviewTriageStatus, persisted.structural.state)).toBe(expected);
    expect(stored.get('unselected')!.structural.state).toBe('dismissed');
    await vi.waitFor(() => expect(screen.findAllByType(ReviewFindingRow).find(row => row.props.rowId === 'selected')?.props.decision).toBe(expected));
  } finally { await screen.unmount(); }
});

it.each([
  { failure: 'http', archived: false },
  { failure: 'transport', archived: false },
  { failure: 'http', archived: true },
])('edits the opened round’s people and preserves the draft ($failure, archived Group $archived)', async ({ failure, archived }) => {
  const reviewId = 'requested-people-review';
  const principal = archived ? { kind: 'group', teamId: 'team-one', groupId: 'group-one' } as const
    : { kind: 'account', accountId: 'bob' } as const;
  const control = archived ? 'review-people:required:group:team-one:group-one' : 'review-people:required:account:bob';
  const archivedNotice = 'review-detail:required-group-archived';
  const request = { id: 'requested-person', roundOrdinal: 2, principal, required: true, needsAccess: !archived,
    ...(archived ? { blockedReason: 'required_group_archived' as const } : {}) };
  let human: ReviewHumanStateV1 = { reviewId, roundOrdinal: 2,
    requests: [request],
    verdicts: [], needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
      requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } };
  const writes: unknown[] = [];
  let fail = true;
  let detailReads = 0;
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-detail-controls.test', request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/get') { detailReads += 1; return Response.json({
      review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct', state: 'completed',
        currentRoundOrdinal: 2, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } }, human }); }
    if (path === `/v1/reviews/${reviewId}/reviewers`) {
      writes.push(JSON.parse(String(init?.body)));
      if (fail) {
        if (failure === 'transport') throw new TypeError('Network request failed');
        return Response.json({ error: 'Unavailable' }, { status: 503 });
      }
      const input = ReviewReviewersSetInputV1Schema.parse({ reviewId, ...JSON.parse(String(init?.body)) });
      human = { ...human, requests: input.reviewers.map((reviewer, index) => ({ ...reviewer, id: `requested-${index}`,
        roundOrdinal: input.roundOrdinal, needsAccess: true })) };
      return Response.json(human);
    }
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Requested people', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Requested people' },
    body: JSON.stringify({ v: 1, rounds: [1, 2].map(ordinal => ({ ordinal, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] })) }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    const edit = () => screen.findByType(ReviewDetailView).props.menu.find((entry: { id: string }) => entry.id === 'edit-reviewers');
    if (archived) await vi.waitFor(() => expect(screen.findByTestId(archivedNotice)).not.toBeNull());
    await vi.waitFor(() => expect(edit()).toMatchObject({ disabled: false }));
    const admittedReads = detailReads;
    if (archived) {
      await screen.pressByTestIdAsync('review-detail:tab:changes');
      await screen.pressByTestIdAsync(`${archivedNotice}:action`);
    } else {
      expect(screen.findByTestId(archivedNotice)).toBeNull();
      expect(screen.findByType(ReviewDetailView).props.rounds[1].groups.find((group: { id: string }) => group.id === 'people').participants[0].qualifier).toContain(t('reviewWalkthrough.detail.needsAccess'));
      expect(screen.findHostByTestId('review-detail:people:share'), 'a person without access leads to sharing').not.toBeNull();
      await screen.pressByTestIdAsync('review-detail:tab:changes');
      await act(async () => { edit().onSelect(); });
    }
    await vi.waitFor(() => expect(screen.findHostByTestId(control)).not.toBeNull());
    // The draft opens in the round's People block, where the people it changes are listed.
    expect(screen.findHostByTestId('review-detail:round')!.findAllByProps({ testID: control })).not.toHaveLength(0);
    await screen.pressByTestIdAsync(control);
    await screen.pressByTestIdAsync('review-detail:tab:findings');
    expect(screen.findHostByTestId(control)?.props.accessibilityState.checked).toBe(false);
    await screen.pressByTestIdAsync('review-detail:tab:changes');
    expect(screen.findHostByTestId(control)?.props.accessibilityState.checked).toBe(false);
    await screen.pressByTestIdAsync('review-people:save');
    expect(writes).toEqual([{ roundOrdinal: 2, reviewers: [{ principal, required: false }] }]);
    expect(detailReads, 'failed reviewer mutation retains the admitted detail').toBe(admittedReads);
    expect(screen.findHostByTestId(control)?.props.accessibilityState.checked).toBe(false);
    expect(screen.findHostByTestId(control)?.props['aria-checked']).toBe(false);
    fail = false;
    await screen.pressByTestIdAsync('review-people:save');
    expect(writes).toHaveLength(2);
    expect(detailReads, 'successful mutation leaves refresh to AccountChange').toBe(admittedReads);
    expect(screen.findByTestId('review-people')).toBeNull();
    // The socket can deliver the committed change after the mutation HTTP reply.
    await act(async () => { publishHomeAccountChange(fixture!.scope.serverId, [reviewId], { changeKinds: ['artifact'],
      artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })], feedPageConsumed: true }); });
    await vi.waitFor(() => expect(screen.findByType(ReviewDetailView).props.rounds[1].groups.find((group: { id: string }) => group.id === 'people').participants[0].qualifier).toContain(t('reviewWalkthrough.detail.optional')));
    expect(screen.findByTestId(archivedNotice)).toBeNull();
    expect(detailReads).toBe(admittedReads + 1); // The producer's AccountChange adds one read; controls add none.
  } finally { await screen.unmount(); }
});
