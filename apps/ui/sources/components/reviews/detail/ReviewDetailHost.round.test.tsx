import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunGetRequestSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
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
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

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
    await vi.waitFor(() => expect(textOf('review-detail:participant:step-1-reviewer-1')).toContain(first));
    expect(textOf('review-detail:participant:step-2-reviewer-1')).toContain(second);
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
    runs: [{ kind: 'workflow', runId: '22222222-2222-4222-8222-222222222222' }],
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
    expect(screen.findHostByTestId('review-detail:partial')).toBeNull();
    expect(textOf('review-detail:partial:retry')).toContain(t('reviewWalkthrough.detail.retryReviewer', { name: stepTwo }));
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs'));
    expect(textOf('review-detail:run:run-2')).toContain(stepTwo);
    expect(textOf('review-detail:run:run-2')).toContain(t('settingsProviders.errors.modelNotFoundDescription'));
    const refusal = screen.findAllByType((await import('@/components/ui/surfaces/SurfaceStateCard')).SurfaceStateCard)
      .find(node => node.props.diagnosticCode === 'provider_model_not_found');
    expect(refusal?.props.diagnosticDetail).toContain('settled-reviewer-request');
    expect(refusal?.props.diagnosticDetail).toContain('review.start');
    expect(textOf('review-detail:participant:step-2-reviewer-1')).toContain(t('settingsProviders.errors.modelNotFoundDescription'));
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
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const { joinHappierFacts } = await import('@happier-dev/plugin-ui/presentation');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  const stopped = t('reviewWalkthrough.collection.stateCancelled');
  const errorCodes = (id: string) => screen.findByTestId(`review-detail:run:${id}`)?.findAllByType(SurfaceStateCard)
    .map(card => card.props.diagnosticCode);
  try {
    await vi.waitFor(() => expect(textOf('review-detail:participant:agent')).toContain(stopped));
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs'));
    expect(textOf('review-detail:run:failed')).toContain(t('settingsProviders.errors.modelNotFoundDescription'));
    expect(errorCodes('failed')).toEqual(['provider_model_not_found']);
    // The outcome is the whole story: no error card for the withdrawn input, and the word once.
    for (const id of ['agent', 'engine']) {
      expect.soft(textOf(`review-detail:run:${id}`)).toContain(stopped);
      expect.soft(textOf(`review-detail:run:${id}`)).not.toContain(joinHappierFacts(stopped, stopped));
      expect.soft(errorCodes(id)).toEqual([]);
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
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:stop')).toBeNull());
    expect(sourceOperations).not.toContainEqual(expect.objectContaining({ operation: 'invocations.list' }));
    expect(activeOperations).toEqual([]);
    expect(getStorage().getState().workflowRunsById[workflowRunStoreKey(runId, activeScope)]?.summary).toEqual(activeRun);
    expect(sourceOperations.some(input => input && typeof input === 'object' && 'operation' in input && input.operation === 'list')).toBe(!cached);
    expect(sourceOperations.some(input => input && typeof input === 'object' && 'operation' in input && input.operation === 'get')).toBe(false);
  } finally { await screen.unmount(); await source.dispose(); }
});
