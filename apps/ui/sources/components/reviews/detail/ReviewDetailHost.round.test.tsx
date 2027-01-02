import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunGetRequestSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { t } from '@/text';
import { standardCleanup } from '@/dev/testkit';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import settledRound from '@/dev/testkit/fixtures/settledReviewRound.json';
import historicalRound from '@/dev/testkit/fixtures/historicalReviewRound.json';
import twoStepRound from '@/dev/testkit/fixtures/twoStepPartialReviewRound.json';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

// The round section (U8 R3 B2, lab `detail-rounds`): who reviewed, each by name with how it ended.
installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture:
  | Awaited<ReturnType<typeof createSessionFilesViewFixture>>
  | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

it('keeps captured historical Review A names with no individual state or timing and retains its aggregate notice', async () => {
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://review-round-reviewers.test',
    request: async (url) =>
      new URL(String(url)).pathname === '/v1/reviews/comments'
        ? Response.json({ items: [], cursor: null })
        : Response.json({}, { status: 404 }),
  });
  const artifact: DecryptedArtifact = {
    id: 'review-round-reviewers',
    sourceServerId: fixture.scope.serverId,
    title: 'Retry reconnect with backoff',
    isDecrypted: true,
    header: {
      kind: 'review.v1',
      v: 1,
      reviewId: 'review-round-reviewers',
      title: 'Retry reconnect with backoff',
    },
    body: JSON.stringify(historicalRound),
    ownerAccountId: 'alice',
    access: 'owner',
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(
    createPlainArtifactHttpFixture(artifact, 'alice'),
  );
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { t } = await import('@/text');
  const screen = await fixture.render(
    <ReviewDetailHost
      artifact={artifact}
      bodyState="ready"
      onRetry={() => {}}
    />,
  );
  const textOf = (testID: string) =>
    screen
      .findByTestId(testID)
      ?.findAll((node) => typeof node.type === 'string')
      .flatMap((node) => node.children)
      .filter((child): child is string => typeof child === 'string')
      .join(' ') ?? '';
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:participant:step-1-reviewer-1')).not.toBeNull());
    expect(textOf('review-detail:participant:step-1-reviewer-1')).toContain('Claude');
    // A one-reviewer Partial round names its reviewer even with no individual result (U8 R5 P8).
    expect(screen.findHostByTestId('review-detail:partial')).toBeNull();
    // The round card says the same outcome as the notice and Runs (U8 R6 P11).
    expect(textOf('review-detail:participant:step-1-reviewer-1')).toContain(t('reviewWalkthrough.collection.statePartial'));
    const { ReviewDetailView } = await import('./ReviewDetailView');
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs'));
    // Its only reviewer is the one that didn't finish (U8 R5 P8), on Runs as in the notice.
    expect(textOf('review-detail:run:step-1-reviewer-1')).toContain('Claude');
    expect(textOf('review-detail:run:step-1-reviewer-1')).toContain(t('reviewWalkthrough.collection.statePartial'));
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('activity'));
    expect(screen.findHostByTestId('review-activity:reviewer:1:step-1-reviewer-1')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it('recovers Activity reads while keeping loaded events and adding each later decision once', async () => {
  const reviewId = 'paged-review-activity';
  const { buildReviewCommentFixture, storePlainReviewCommentFixture } = await import('@/dev/testkit/fixtures/reviewComments');
  const first = buildReviewCommentFixture({ id: 'first-comment', reviewId, roundOrdinal: 1, createdAt: 5, updatedAt: 5 });
  const later = buildReviewCommentFixture({ id: 'later-comment', reviewId, roundOrdinal: 1, createdAt: 6, updatedAt: 7,
    finding: { id: 'later-finding', title: 'Later finding', summary: 'A retained finding.', category: 'correctness', severity: 'high' },
    reviewTriageStatus: 'accept', transitions: [{ transitionId: 'later-decision', fromState: 'open', toState: 'open',
      transitionedBy: { kind: 'user', userId: 'alice' }, transitionedAt: 7, reviewTriageStatus: 'accept' }] });
  const pages: { cursor: string | null; ok: boolean }[] = [];
  let serveFirstPage = false;
  let serveNextPage = false;
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname !== '/v1/reviews/comments') return Response.json({}, { status: 404 });
    const cursor = searchParams.get('cursor');
    const ok = cursor ? serveNextPage : serveFirstPage;
    pages.push({ cursor, ok });
    if (!ok) return Response.json({ error: 'unavailable' }, { status: 503 });
    return Response.json(cursor ? { items: [storePlainReviewCommentFixture(later)], cursor: null }
      : { items: [storePlainReviewCommentFixture(first)], cursor: 'next' });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Review activity', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Review activity' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 3, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const more = 'review-findings-load-more-comments';
  try {
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('activity'));
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:comments-retry')).not.toBeNull());
    const retained = 'review-activity:round:1:end';
    serveFirstPage = true;
    await screen.pressByTestIdAsync('review-detail:comments-retry');
    await vi.waitFor(() => expect(screen.findByTestId(more)).not.toBeNull());
    await screen.pressByTestIdAsync(more);
    await vi.waitFor(() => expect(screen.findHostByTestId(more)?.props.accessibilityLabel).toBe(t('common.retry')));
    expect(screen.findHostByTestId(retained)).not.toBeNull();
    serveNextPage = true;
    await screen.pressByTestIdAsync(more);
    await vi.waitFor(() => expect(screen.findHostByTestId('review-activity:transition:later-decision')).not.toBeNull());
    expect(screen.findHostByTestId(retained)).not.toBeNull();
    expect(pages).toContainEqual({ cursor: null, ok: false });
    expect(pages).toContainEqual({ cursor: 'next', ok: false });
    expect(pages.filter(page => page.ok).map(page => page.cursor)).toEqual([null, 'next']);
  } finally { await screen.unmount(); }
});

it('replaces the first page when retrying stale Findings', async () => {
  const reviewId = 'refresh-review-findings';
  const { buildReviewCommentFixture, storePlainReviewCommentFixture } = await import('@/dev/testkit/fixtures/reviewComments');
  const first = buildReviewCommentFixture({ id: 'first-comment', reviewId, roundOrdinal: 1,
    findingIdentity: 'a'.repeat(64), finding: { id: 'finding', title: 'Validate unchecked input', summary: 'Check the input.',
      category: 'correctness', severity: 'high' } });
  const corrected = { ...first, finding: { ...first.finding!, title: 'Validate unchecked response' } };
  const cursors: (string | null)[] = [];
  let page = first;
  let unavailable = false;
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname !== '/v1/reviews/comments') return Response.json({}, { status: 404 });
    const cursor = searchParams.get('cursor');
    cursors.push(cursor);
    return unavailable || cursor !== null ? Response.json({ error: 'unavailable' }, { status: 409 })
      : Response.json({ items: [storePlainReviewCommentFixture(page)], cursor: page === first ? 'next' : null });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Review findings', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Review findings' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 3, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const more = 'review-findings-load-more-comments';
  try {
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('findings'));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(first.finding!.title));
    await vi.waitFor(() => expect(screen.findHostByTestId(more)?.props.accessibilityLabel).toBe(t('common.retry')));

    page = corrected;
    unavailable = true;
    await act(async () => publishHomeAccountChange(artifact.sourceServerId!, [reviewId], {
      changeKinds: ['artifact'], artifactKinds: ['review.v1'],
    }));
    const retry = 'review-detail:comments-retry';
    await vi.waitFor(() => expect(screen.findHostByTestId(retry)).not.toBeNull());
    expect(screen.findHostByTestId(more)).toBeNull();

    unavailable = false;
    const beforeRetry = cursors.length;
    await screen.pressByTestIdAsync(retry);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(corrected.finding.title));
    expect(screen.getTextContent()).not.toContain(first.finding!.title);
    expect(screen.findHostByTestId(retry)).toBeNull();
    expect(cursors.slice(beforeRetry)).toEqual([null]);
  } finally { await screen.unmount(); }
});

it('uses the same persisted reviewer results on the round, Runs, notice and Activity despite running execution markers, and opens each reviewer\'s own Run', async () => {
  // Stored output captured from the real P02 round start/settlement producer; no internal reader is mocked.
  const reviewId = 'sealed-review';
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://sealed-review.test', request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }),
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return { run: ExecutionRunPublicStateSchema.parse({
        runId: ExecutionRunGetRequestSchema.parse(request.payload).runId, callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 5000 }) };
      return undefined;
    } });
  // As the daemon's Workflow settlement saves a detached reviewer's Run (Machine, no Session), beside a native reviewer
  // whose Run its Session saved.
  const round = settledRound.rounds[0]!;
  const record = { ...settledRound, rounds: [{ ...round, runs: [{ ...round.runs[0]!, machineId: 'native-review-machine' },
    { ...round.runs[1]!, sessionId: fixture.session.id }] }] };
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Addition', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Addition' }, body: JSON.stringify(record),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const { formatElapsedDuration } = await import('@/components/machines/durationWords');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  try {
    await vi.waitFor(() => expect(textOf('review-detail:participant:first')).toContain(t('reviewWalkthrough.collection.statePartial')));
    // UI refinements 12:32Z: retained partial work needs warning attention, not failure severity.
    expect(screen.findByType(ReviewDetailView).props.rounds[0].groups[0].participants
      .find((reviewer: { id: string }) => reviewer.id === 'first')?.tone).toBe('attention');
    expect(textOf('review-detail:participant:second')).toContain(t('reviewWalkthrough.collection.stateCompleted'));
    expect(screen.findHostByTestId('review-detail:partial')).toBeNull();
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('activity'));
    await vi.waitFor(() => {
      expect(textOf('review-activity:reviewer:1:first')).toContain('Claude reviewer');
      expect(textOf('review-activity:reviewer:1:second')).toContain('Codex reviewer');
    });
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs'));
    expect(textOf('review-detail:run:claude')).toContain('Claude reviewer');
    expect(textOf('review-detail:run:claude')).toContain(t('reviewWalkthrough.collection.statePartial'));
    expect(textOf('review-detail:run:claude')).toContain(formatElapsedDuration(7000));
    expect(textOf('review-detail:run:claude')).not.toContain(t('reviewWalkthrough.collection.stateRunning'));
    expect(textOf('review-detail:run:codex')).toContain(t('reviewWalkthrough.collection.stateCompleted'));
    expect(textOf('review-detail:run:codex')).toContain(formatElapsedDuration(3000));
    // Each reviewer opens its own Run: the Session's Run page, or the detached Run on its exact Home and Machine.
    const { router } = await import('expo-router');
    const { Modal } = await import('@/modal');
    const { SessionExecutionRunDetailsView } = await import('@/components/sessions/runs/details/SessionExecutionRunDetailsView');
    vi.mocked(router.push).mockClear();
    vi.mocked(Modal.show).mockClear();
    await screen.pressByTestIdAsync('review-detail:run:codex');
    await vi.waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith(
      `/session/${encodeURIComponent(fixture!.session.id)}/runs/codex?serverId=${encodeURIComponent(fixture!.scope.serverId)}`));
    expect(Modal.show).not.toHaveBeenCalled();
    const detachedReviewer = screen.findByTestId('review-detail:run:claude');
    expect(detachedReviewer?.props.onPress ?? detachedReviewer?.props.onClick).toBeTypeOf('function');
    await screen.pressByTestIdAsync('review-detail:run:claude');
    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      component: SessionExecutionRunDetailsView,
      props: expect.objectContaining({ sessionId: null, serverId: fixture!.scope.serverId,
        workspace: { machineId: 'native-review-machine' }, runId: 'claude' }) })));
    expect(router.push).toHaveBeenCalledTimes(1);
  } finally { await screen.unmount(); }
});

it('says what the reviewers of a Document read', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://document-review.test' });
  const { ReviewRoundRuns } = await import('./ReviewDetailHost');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewRoundRuns subjectKind="document"
    scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }}
    round={{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['first'], reviewerDisplayNames: { first: 'Claude reviewer' },
      runs: [], reviewerOutcomes: [{ reviewerId: 'first', outcome: 'completed' }] }}
  />);
  try {
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.reviewersReadDocument'));
  } finally { await screen.unmount(); }
});

it('says a reviewer whose Agent is not signed in needs that, and leads to that Agent on its own Machine', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://signed-out-reviewer.test' });
  const { ReviewRoundRuns } = await import('./ReviewDetailHost');
  const { router } = await import('expo-router');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewRoundRuns
    scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }}
    round={{ ordinal: 1, state: 'failed', startedAt: 1, finishedAt: 2, reviewerIds: ['step-1-reviewer-1'],
      reviewerAgentIds: { 'step-1-reviewer-1': 'claude' },
      runs: [{ kind: 'execution', runId: 'signed-out-run', machineId: 'review-machine' }],
      reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', runId: 'signed-out-run', outcome: 'failed', reason: { run: 'failed',
        errorCode: 'execution_run_failed', runtimeIssue: { code: 'provider_endpoint_auth_required', source: 'auth_error',
          failureCause: { phase: 'authentication', failureReason: 'authentication_required' } } } }] }}
  />);
  try {
    vi.mocked(router.push).mockClear();
    expect(screen.getTextContent()).toContain(t('session.agentAuthRequired.title', { agent: 'Claude' }));
    await screen.pressByTestIdAsync('review-detail:run-sign-in:step-1-reviewer-1');
    expect(router.push).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/claude.*review-machine/));
  } finally { await screen.unmount(); }
});

it('opens a running detached reviewer\'s own Run on its Machine, not the Workflow that runs it', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://running-detached-review.test' });
  const { ReviewRoundRuns } = await import('./ReviewDetailHost');
  const { ExecutionRunRow } = await import('@/components/sessions/runs/ExecutionRunRow');
  const { SessionExecutionRunDetailsView } = await import('@/components/sessions/runs/details/SessionExecutionRunDetailsView');
  const { router } = await import('expo-router');
  const { Modal } = await import('@/modal');
  const run = ExecutionRunPublicStateSchema.parse({
    runId: 'claude', callId: 'call', sidechainId: 'side', intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
    runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 5000,
  });
  const screen = await fixture.render(<ReviewRoundRuns
    scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }}
    round={{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: ['first'],
      reviewerDisplayNames: { first: 'Claude reviewer' }, runs: [
        { kind: 'workflow', runId: '44444444-4444-4444-8444-444444444444' },
        { kind: 'execution', runId: run.runId, machineId: fixture.scope.machineId },
      ] }}
    reads={new Map([[run.runId, { run, findingsCount: null, unavailableReason: null }]])}
  />);
  try {
    vi.mocked(router.push).mockClear();
    vi.mocked(Modal.show).mockClear();
    const row = screen.findByType(ExecutionRunRow);
    expect(row.props.onPress).toBeTypeOf('function');
    await act(async () => { row.props.onPress(); });
    // RED opens the Workflow route. GREEN opens the reviewer's exact detached Run through the shared opener.
    expect(router.push).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      component: SessionExecutionRunDetailsView,
      props: expect.objectContaining({ sessionId: null, serverId: fixture!.scope.serverId,
        workspace: { machineId: fixture!.scope.machineId }, runId: run.runId }) })));
    await screen.pressByTestIdAsync('review-detail:runs:workflow');
    expect(router.push).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('44444444-4444-4444-8444-444444444444'));
  } finally { await screen.unmount(); }
});

it('names two same-Agent reviewers by step everywhere, counts Runs by its rows and offers Retry both (captured Review 5bee0f3e)', async () => {
  const reviewId = '5bee0f3e-394c-463f-b1f8-ed1f0142d611';
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://two-step-partial.test', request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }) });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' }, body: JSON.stringify(twoStepRound),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  const first = t('reviewWalkthrough.detail.reviewerInStep', { name: 'Claude', step: 1 });
  const second = t('reviewWalkthrough.detail.reviewerInStep', { name: 'Claude', step: 2 });
  try {
    // Inside its step group a reviewer reads by its Agent alone: the group already says the step (J5 N5).
    await vi.waitFor(() => expect(textOf('review-detail:participant:step-1-reviewer-1')).toContain('Claude'));
    expect(textOf('review-detail:participant:step-1-reviewer-1')).not.toContain(first);
    expect(textOf('review-detail:participant:step-2-reviewer-1')).not.toContain(second);
    expect(textOf('review-detail:participant:step-1-reviewer-1')).toContain(t('reviewWalkthrough.collection.statePartial'));
    // Retry stays in the coverage line; no second warning repeats the round card.
    expect(screen.findHostByTestId('review-detail:partial')).toBeNull();
    expect(textOf('review-detail:partial:retry')).toContain(t('reviewWalkthrough.detail.retryUnfinished', { count: 2 }));
    const view = screen.findByType(ReviewDetailView);
    expect(view.props.tabs.find((tab: { id: string }) => tab.id === 'runs')?.count).toBe(2);
    await act(async () => view.props.onSelectTab('runs'));
    expect(textOf('review-detail:runs')).toContain(t('reviewWalkthrough.detail.reviewers'));
    expect(textOf('review-detail:run:run_request_f212387f05a3a279d3258266e81d74c93e70d34ef5024eae0c5fa7d8d566655f')).toContain(first);
    // The Workflow run is the section's way to its run, not a third row.
    expect(screen.findAllByTestId('review-detail:runs:workflow').length).toBeGreaterThan(0);
    expect(screen.findByTestId('review-detail:run:bc6b38d7-13ba-4f73-bf98-771ccff08ed8')).toBeNull();
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('activity'));
    expect(textOf('review-activity:reviewer:1:step-2-reviewer-1')).toContain(second);
  } finally { await screen.unmount(); }
});

it('keeps the step-2 name in round 2 and says why it did not finish (U8 R5 P7, reason)', async () => {
  const reviewId = 'two-round-review';
  const first = twoStepRound.rounds[0]!;
  const second = { ...first, ordinal: 2, startedAt: first.finishedAt + 1, finishedAt: first.finishedAt + 9000,
    reviewerIds: ['step-2-reviewer-1'], reviewerDisplayNames: { 'step-2-reviewer-1': 'claude' },
    runs: [{ kind: 'workflow', runId: '22222222-2222-4222-8222-222222222222' }, { kind: 'execution', machineId: 'm1', runId: 'run-2' }],
    reviewerOutcomes: [{ reviewerId: 'step-2-reviewer-1', displayName: 'claude', outcome: 'failed', runId: 'run-2',
      startedAt: first.finishedAt + 2, finishedAt: first.finishedAt + 8000, reason: { run: 'launch_failed', errorCode: 'provider_model_not_found',
        requestId: 'settled-reviewer-request', details: { reason: 'model_not_found' }, failureCause: { phase: 'review.start',
          errorClass: 'HttpStatusError', errorCode: 'provider_model_not_found', httpStatus: 404 } } }] };
  // The findings read never answers; the round, notice and Runs speak from the record alone.
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://two-round.test', request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? new Promise<Response>(() => {}) : Response.json({}, { status: 404 }) });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' }, body: JSON.stringify({ v: 1, rounds: [first, second] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  const stepTwo = t('reviewWalkthrough.detail.reviewerInStep', { name: 'Claude', step: 2 });
  try {
    await vi.waitFor(() => expect(textOf('review-detail:participant:step-2-reviewer-1')).toContain(stepTwo));
    expect(screen.findByType(ReviewDetailView).props.rounds[1].groups[0].participants[0].tone).toBe('failed');
    expect(screen.findByType(ReviewDetailView).props.meta).toContainEqual({ key: 'round', text: t('reviewWalkthrough.detail.round', { round: 2 }) });
    expect(screen.findHostByTestId('review-detail:partial')).toBeNull();
    // Its model can't be found, so the same reviewer again would stop again.
    expect(textOf('review-detail:partial:retry')).toContain(t('reviewWalkthrough.detail.chooseAnotherModel'));
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs'));
    expect(textOf('review-detail:run:run-2')).toContain(stepTwo);
    expect(textOf('review-detail:run:run-2')).toContain(t('settingsProviders.errors.modelNotFoundDescription'));
    // The row opens the run; its technical details are a second control, beside the row's press and never inside it.
    const row = screen.findByTestId('review-detail:run:run-2');
    expect(row?.props.onPress ?? row?.props.onClick).toBeTypeOf('function');
    const details = screen.findHostByTestId('review-detail:run-details:step-2-reviewer-1');
    expect(details).not.toBeNull();
    expect(row!.findAll(node => node === details)).toEqual([]);
    await screen.pressByTestIdAsync('review-detail:run-details:step-2-reviewer-1');
    const shown = screen.getTextContent();
    for (const value of ['provider_model_not_found', 'settled-reviewer-request', 'review.start']) expect(shown).toContain(value);
    expect(textOf('review-detail:participant:step-2-reviewer-1')).toContain(t('settingsProviders.errors.modelNotFoundDescription'));
    expect(screen.findHostByTestId('review-detail:run-change-model:step-2-reviewer-1')).not.toBeNull();
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectRound(1));
    expect(screen.findHostByTestId('review-detail:run-retry:step-2-reviewer-1')).toBeNull();
    expect(screen.findHostByTestId('review-detail:partial:retry')).toBeNull();
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectRound(2));
    expect(screen.findHostByTestId('review-detail:run-change-model:step-2-reviewer-1')).not.toBeNull();
  } finally { await screen.unmount(); }
});

it('says Stopped once for every reviewer a stopped round withdrew, and keeps the cause of one that had failed', async () => {
  const { createReviewRecordPortV1 } = await import('@happier-dev/protocol/reviews/reviewArtifactV1');
  const { ReviewReviewerOutcomeV1Schema } = await import('@happier-dev/protocol/reviews/reviewPublicationEvidence');
  const reviewId = 'stopped-round';
  // The real record port in memory settles the round as the stopped Workflow does.
  let row: Awaited<ReturnType<Parameters<typeof createReviewRecordPortV1>[0]['read']>> = null;
  const records = createReviewRecordPortV1({ read: async () => row,
    create: async input => (row = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } }),
    update: async input => {
      row = { ...row!, header: input.header, body: input.body, revision: { headerVersion: 2, bodyVersion: row!.revision.bodyVersion + 1 } };
      return { ok: true, revision: row.revision };
    } });
  const { reviewRound } = await records.start({ reviewId, title: 'Code review', subjectKind: 'repository', sourceKind: 'workflow',
    reviewerIds: ['agent', 'engine', 'failed'], reviewerDisplayNames: { agent: 'claude', engine: 'codex', failed: 'opencode' }, startedAt: 1 });
  // What the daemon's `collectWorkflowReviewRoundOutcomes` returns on a whole-round Stop: an Agent's withdrawn input
  // carries `session_input_cancelled`, a review engine carries no code. That module is daemon-only, so these are supplied.
  await records.settle({ ...reviewRound, outcome: 'cancelled', finishedAt: 9, runs: [], reviewerOutcomes: [
    { key: 'agent', outcome: 'cancelled', errorCode: 'session_input_cancelled' },
    { key: 'engine', outcome: 'cancelled' },
    { key: 'failed', outcome: 'failed', errorCode: 'provider_model_not_found' },
  ].map(outcome => ReviewReviewerOutcomeV1Schema.parse(outcome)) });
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://stopped-round.test', request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }) });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' }, body: JSON.stringify({ v: 1, rounds: (await records.read(reviewId))!.rounds }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { joinHappierFacts } = await import('@happier-dev/plugin-ui/presentation');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  const stopped = t('reviewWalkthrough.collection.stateCancelled');
  const hasDetails = (id: string) => screen.findHostByTestId(`review-detail:run-details:${id}`) !== null;
  try {
    await vi.waitFor(() => expect(textOf('review-detail:participant:agent')).toContain(stopped));
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs'));
    expect(textOf('review-detail:run:failed')).toContain(t('settingsProviders.errors.modelNotFoundDescription'));
    expect(hasDetails('failed')).toBe(true);
    // The outcome is the whole story: no technical details for the withdrawn input, and the word once.
    for (const id of ['agent', 'engine']) {
      expect.soft(textOf(`review-detail:run:${id}`)).toContain(stopped);
      expect.soft(textOf(`review-detail:run:${id}`)).not.toContain(joinHappierFacts(stopped, stopped));
      expect.soft(hasDetails(id)).toBe(false);
    }
  } finally { await screen.unmount(); }
});

it('lets a running Review be stopped through its run, lists its running reviewer with a way to its run, and says nothing was found yet (U8 R6 RN1, RN2)', async () => {
  const reviewId = 'running-review';
  const runId = '33333333-3333-4333-8333-333333333333';
  const startedAt = Date.UTC(2026, 10, 22, 14, 2);
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://running-review.test', request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }) });
  const { getStorage } = await import('@/sync/domains/state/storage');
  const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
  const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
  // The Review's Workflow run as the run owner holds it (running, Stop available).
  getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: runId, state: 'running' }))]);
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt, finishedAt: null, reviewerIds: ['step-1-reviewer-1'],
      reviewerDisplayNames: { 'step-1-reviewer-1': 'claude' }, runs: [{ kind: 'workflow', runId }] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  try {
    await vi.waitFor(() => expect(screen.findByTestId('review-detail:findings-empty')).not.toBeNull());
    expect(textOf('review-detail:findings-empty')).toContain(t('reviewWalkthrough.detail.findingsNoneYet'));
    await vi.waitFor(() => expect(screen.findByType(ReviewDetailView).props.primaryAction?.title).toBe(t('workflows.transcriptCard.stopReviewing')));
    const view = screen.findByType(ReviewDetailView);
    expect(view.props.tabs.find((tab: { id: string }) => tab.id === 'runs')?.count).toBe(1);
    await act(async () => view.props.onSelectTab('runs'));
    expect(textOf('review-detail:run:step-1-reviewer-1')).toContain('Claude');
    expect(textOf('review-detail:run:step-1-reviewer-1')).toContain(t('reviewWalkthrough.collection.stateRunning'));
    expect(screen.findByTestId('review-detail:runs:empty')).toBeNull();
  } finally { await screen.unmount(); }
});

it.each(['linked failure', 'finished', 'stopped', 'unreachable', 'denied', 'settled'] as const)('reopens the direct Review with outcome %s', async mode => {
  const reachable = mode !== 'unreachable';
  const storedState = mode === 'settled' ? 'completed' : 'running';
  const reviewId = 'attached-managed-service-refusal';
  const runId = 'attached-review-run';
  const metadata = { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
    state: storedState, currentRoundOrdinal: 1, startedAt: 1, finishedAt: storedState === 'running' ? null : 3, createdAt: 1, updatedAt: 1,
    counts: { total: 0, needsDecision: 0 } };
  const needsYou = { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
    pendingDecisions: false, canSubmitVerdict: false };
  const error = { code: 'plugin_managed_service_establishment_failed', message: 'Managed service was refused.',
    runtimeIssueV1: { v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const,
      code: 're_link_required', source: 'dependency_failure' as const, occurredAt: 2 },
    failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: null } };
  const reads: string[] = [];
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://attached-managed-service-refusal.test',
    request: createSessionReadBatchFetchBoundary(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions/s1') return Response.json(createPlainSessionByIdResponseFixture(
        createSessionFixture({ id: 's1', metadata: { path: '/repo', host: 'test', machineId: 'm1' } })));
      if (path === '/v1/sessions/s1/turns') return Response.json({ v: 1, sessionId: 's1', updatedAt: 1, turns: [] });
      if (path === '/v1/reviews/get') return Response.json({
        review: metadata, human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou },
        contentArtifact: projectArtifactBoundaryReadRow(fixture!.artifacts.read(reviewId)!),
      });
      return path === '/v1/reviews/comments'
        ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 });
    }),
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET) return undefined;
      const input = ExecutionRunGetRequestSchema.parse(request.payload);
      reads.push(input.runId);
      if (mode === 'denied') return { ok: false, errorCode: 'permission_denied', error: 'Access denied' };
      if (!reachable) return { ok: false, errorCode: 'machine_offline', error: 'Disconnected' };
      return { run: ExecutionRunPublicStateSchema.parse({
        runId, callId: 'refused-review-call', sidechainId: 'refused-review-sidechain', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'streaming', startedAtMs: 1, finishedAtMs: 2,
        ...(mode === 'finished' ? { status: 'succeeded', summary: 'Nothing to change.' } : mode === 'stopped' ? { status: 'cancelled' } : { status: 'failed', error }),
      }) };
    },
  });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' },
    body: JSON.stringify({ v: 1, rounds: [
      { ordinal: 1, state: storedState, startedAt: 1, finishedAt: storedState === 'running' ? null : 3,
      reviewerIds: ['opencode'], runs: [{ kind: 'execution', runId, sessionId: 's1', machineId: fixture.scope.machineId }],
    }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost reviewId={reviewId} />);
  try {
    const view = () => screen.findByType(ReviewDetailView);
    if (storedState === 'completed') {
      await vi.waitFor(() => expect(view().props.rounds[0].state).toBe('completed'), { timeout: 5000 });
      await act(async () => { view().props.onSelectTab('runs'); });
      await vi.waitFor(() => expect(reads).toContain(runId), { timeout: 5000 });
      expect(view().props.rounds[0].state).toBe('completed');
      return;
    }
    await vi.waitFor(() => expect(reads).toContain(runId), { timeout: 5000 });
    if (mode === 'denied') {
      expect(view().props.rounds[0].state).toBe('running');
      expect(screen.findHostByTestId('review-detail:questions-unavailable')).toBeNull();
      return;
    }
    if (!reachable) {
      await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:questions-unavailable')).not.toBeNull(), { timeout: 5000 });
      expect(view().props.rounds[0].state).toBe('running');
      expect(view().props.primaryAction?.title).not.toBe(t('reviewWalkthrough.detail.newRound'));
      return;
    }
    if (mode === 'finished' || mode === 'stopped') {
      // Its record was never stored, so only the Run can say that it ended.
      await vi.waitFor(() => expect(view().props.rounds[0].state).toBe(mode === 'finished' ? 'completed' : 'cancelled'), { timeout: 5000 });
      await vi.waitFor(() => expect(view().props.primaryAction?.title).toBe(t('reviewWalkthrough.detail.newRound')), { timeout: 5000 });
      expect(fixture.artifacts.readPlainBody(reviewId)).toBe(artifact.body);
      return;
    }
    await vi.waitFor(() => expect(view().props.glance?.tone).toBe('failed'), { timeout: 5000 });
    expect(view().props.rounds[0].state).toBe('failed');
    await vi.waitFor(() => expect(view().props.primaryAction?.title).toBe(t('reviewWalkthrough.detail.newRound')), { timeout: 5000 });
    await act(async () => { view().props.onSelectTab('runs'); });
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:run-details:opencode')).not.toBeNull(), { timeout: 5000 });
    await screen.pressByTestIdAsync('review-detail:run-details:opencode');
    const shown = screen.getTextContent();
    for (const value of [error.code, error.failureCause.errorCode, t('settingsAccount.encryptionMachineKeyUnavailable', {
      name: t('machine.thisMachineInSentence'),
    })]) expect(shown).toContain(value);
    await act(async () => { view().props.onSelectTab('activity'); });
    await vi.waitFor(() => expect(screen.findHostByTestId('review-activity:round:1:end')).not.toBeNull(), { timeout: 5000 });
    expect(fixture.artifacts.readPlainBody(reviewId)).toBe(artifact.body);
  } finally { await screen.unmount(); }
});

it.each([true, false])('stops a secondary Home Review through its source Account with a cached Run: %s', async cached => {
  const reviewId = 'secondary-home-review';
  const runId = '44444444-4444-4444-8444-444444444444';
  const { createWorkflowRunSummaryFixture, createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture } =
    await import('@/dev/testkit/fixtures/workflowRunFixtures');
  const { WorkflowRunControlResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
  const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'alice', machineId: 'm1', origin: { kind: 'direct' } });
  const stored = await createWorkflowRunListStorageFixture({ runs: [run], definition: createWorkflowDefinitionFixture({
    blocks: [{ kind: 'wait', id: 'review-wait', document: { text: 'Review in progress', references: [], attachments: [] } }],
  }) });
  const sourceOperations: unknown[] = [];
  const activeOperations: unknown[] = [];
  const source = await createSessionFilesViewFixture({ serverUrl: 'https://stop-review-source.test', accountId: 'alice',
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      if (path !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
      const input: unknown = JSON.parse(String(init?.body));
      sourceOperations.push(input);
      const operation = input && typeof input === 'object' && 'operation' in input ? input.operation : null;
      if (operation === 'list') return Response.json(stored);
      if (operation === 'get') return Response.json({ run, acceptedEnvelope: stored.acceptedEnvelopesByRunId[runId],
        checkpointEnvelope: null, resultEnvelope: null, keyCensus: stored.keyCensusByRunId[runId] });
      if (operation === 'invocations.list') return Response.json({ invocations: [], parentRevision: run.revision,
        keyCensus: stored.keyCensusByRunId[runId], progressEnvelopesByInvocationId: {} });
      if (operation === 'run-key.census') return Response.json(stored.keyCensusByRunId[runId]);
      if (operation === 'cancel') return Response.json(WorkflowRunControlResultV1Schema.parse({ run, intent: 'cancel_requested' }));
      return Response.json({}, { status: 404 });
    } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: source.scope.serverId, title: 'Secondary Home review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Secondary Home review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null,
      reviewerIds: [], runs: [{ kind: 'workflow', runId }] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  source.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://stop-review-active.test', accountId: 'bob', request: async (url, init) => {
    if (new URL(String(url)).pathname === '/v3/automations/runs/workflow-storage') activeOperations.push(JSON.parse(String(init?.body)));
    return Response.json({}, { status: 404 });
  } });
  const { getStorage } = await import('@/sync/domains/state/storage');
  const { workflowRunRowFromSummary, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
  const sourceScope = { serverId: source.scope.serverId, accountId: 'alice' };
  const activeScope = { serverId: fixture.scope.serverId, accountId: 'bob' };
  // The same Run id on another Account must neither hide Stop nor receive the mutation.
  const activeRun = createWorkflowRunSummaryFixture({ ...run, ownerAccountId: 'bob', state: 'succeeded', availability: { cancel: false } });
  getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(activeRun)], activeScope);
  if (cached) getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(run)], sourceScope);
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:stop')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:stop');
    await vi.waitFor(() => expect(sourceOperations).toContainEqual({ operation: 'cancel', runId, expectedRevision: run.revision }));
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:stop')?.props.accessibilityLabel)
      .toBe(t('workflows.run.stopping')));
    expect(sourceOperations).not.toContainEqual(expect.objectContaining({ operation: 'invocations.list' }));
    expect(activeOperations).toEqual([]);
    expect(getStorage().getState().workflowRunsById[workflowRunStoreKey(runId, activeScope)]?.summary).toEqual(activeRun);
    expect(sourceOperations.some(input => input && typeof input === 'object' && 'operation' in input && input.operation === 'list')).toBe(!cached);
    expect(sourceOperations.some(input => input && typeof input === 'object' && 'operation' in input && input.operation === 'get')).toBe(false);
  } finally { await screen.unmount(); await source.dispose(); }
});
