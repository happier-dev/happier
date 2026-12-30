import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { WORKFLOW_RUN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@/sync/ops/actions/defaultActionExecutor';
import { renderScreen } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  buildReviewCommentFixture,
  storePlainReviewCommentFixture,
} from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ReviewGetHttpResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { WorkflowRunReview, useWorkflowRunResultReview } from './WorkflowRunReview';
import { WorkerUpdateCard } from '@/components/sessions/work/WorkerUpdateCard';
import { WorkflowRunFold } from '@/components/sessions/transcript/turns/WorkflowRunFold';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

const effects = vi.hoisted(() => ({ push: vi.fn() }));
// Navigation and authenticated HTTP are the boundaries; the Review list, comments, history and summary owners stay real.
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      router: { push: effects.push },
    }).module,
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const reviewId = 'hunt-review';
const workflowId = 'hunt-workflow';
const identity = 'a'.repeat(64);
const review = {
  reviewId,
  projectSourceId: null,
  workflowId,
  workflowRunId: 'hunt-run',
  subjectKind: 'repository',
  sourceKind: 'workflow',
  state: 'running',
  currentRoundOrdinal: 1,
  startedAt: 1,
  finishedAt: null,
  createdAt: 1,
  updatedAt: 2,
  counts: { total: 1, needsDecision: 1 },
};
let serverId = '';
let listRequests: unknown[] = [];
const storeReviewArtifact = (id: string, title: string) => homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
  id, title, isDecrypted: true, header: { kind: 'review.v1', v: 1, reviewId: id, title },
  body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: ['first'], runs: [] }] }),
  ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
}, 'alice'));

beforeEach(async () => {
  await homes.reset();
  listRequests = [];
  serverId = await homes.addHome({
    name: 'Hunts',
    serverUrl: 'https://hunts-run.test',
    accountId: 'alice',
    currentAccount: true,
  });
  publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://hunts-run.test', generation: 1 });
  storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
  storeReviewArtifact(reviewId, 'Security sweep');
  homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', {
    select: (input) => (input as { operation?: string }).operation === 'invocations.list'
      ? { body: { parentRevision: 1, invocations: [] } }
      : { status: 404, body: { error: 'not_found' } },
  });
  homes.answer(serverId, 'POST /v1/reviews/list', {
    select: (input) => {
      const body = (input ?? {}) as { workflowRunId?: string };
      listRequests.push(body);
      return {
        body: {
          items:
            body.workflowRunId === 'hunt-run'
              ? [
                  {
                    ...review,
                    needsYou: {
                      reviewId,
                      roundOrdinal: 1,
                      reason: 'review_needs_you',
                      needsYou: false,
                      requestedVerdict: false,
                      pendingDecisions: false,
                      canSubmitVerdict: false,
                    },
                  },
                ]
              : [],
          cursor: null,
        },
      };
    },
  });
  homes.answer(serverId, 'POST /v1/reviews/get', {
    body: {
      review,
      human: {
        reviewId,
        roundOrdinal: 1,
        requests: [],
        verdicts: [],
        needsYou: {
          reviewId,
          roundOrdinal: 1,
          reason: 'review_needs_you',
          needsYou: false,
          requestedVerdict: false,
          pendingDecisions: false,
          canSubmitVerdict: false,
        },
      },
    },
  });
  homes.answer(serverId, 'GET /v1/reviews/comments', {
    body: {
      items: [
        storePlainReviewCommentFixture(
          buildReviewCommentFixture({
            id: 'token-log',
            reviewId,
            accountId: 'alice',
            findingIdentity: identity,
            findingId: 'token-log',
            engineId: 'claude',
            finding: {
              id: 'token-log',
              title: 'Session token written to the daemon log',
              summary: 'Logged on reconnect.',
              severity: 'high',
              category: 'security',
            },
          }),
        ),
      ],
      cursor: null,
    },
  });
  homes.answer(serverId, 'POST /v1/reviews/history/list', {
    body: {
      previousReviewId: 'earlier',
      items: [
        {
          findingIdentity: identity,
          priorReviewCount: 2,
          priorRunCount: 2,
          firstObservedAt: 1,
          inCurrentReview: true,
          inPreviousReview: true,
          currentAppearances: [],
          previousAppearances: [],
          newSincePrevious: false,
          openReviewCount: 0,
        },
      ],
    },
  });
});
afterEach(async () => {
  await homes.reset();
  effects.push.mockClear();
});

it('shows the Review its run produced, with findings so far and how many earlier runs saw each', async () => {
  const screen = await renderScreen(
    <WorkflowRunReview
      runId="hunt-run"
      scope={{ serverId, accountId: 'alice' }}
      enabled
      testID="run-review"
    />,
  );
  try {
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(
        'Session token written to the daemon log',
      ),
    );
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(
        t('reviewWalkthrough.detail.historyEarlierRuns', { count: 2 }),
      ),
    );
    expect(listRequests).toContainEqual(
      expect.objectContaining({ workflowRunId: 'hunt-run' }),
    );
    await screen.pressByTestIdAsync('review-summary:open');
    expect(effects.push).toHaveBeenCalledWith(
      expect.stringContaining(reviewId),
    );
  } finally {
    await screen.unmount();
  }
});

it('keeps an open finding that this Hunt did not report again, leading to the earlier Review that decides it', async () => {
  const current = { findingIdentity: identity, priorReviewCount: 0, priorRunCount: 0, firstObservedAt: 1, inCurrentReview: true,
    inPreviousReview: false, currentAppearances: [], previousAppearances: [], newSincePrevious: true, openReviewCount: 0 };
  const earlier = { ...current, inCurrentReview: false, inPreviousReview: true, newSincePrevious: false, priorReviewCount: 1, priorRunCount: 1 };
  homes.answer(serverId, 'POST /v1/reviews/history/list', { body: { previousReviewId: 'review-earlier', items: [current,
    { ...earlier, findingIdentity: 'b'.repeat(64), openReviewCount: 1, latestOpen: { reviewId: 'review-earlier', commentId: 'left-open', createdAt: 1 } },
    // Decided in its own Review: nothing to do, so nothing to show.
    { ...earlier, findingIdentity: 'decided' }] } });
  storeReviewArtifact('review-earlier', 'Security sweep of 3 June');
  homes.answer(serverId, 'GET /v1/reviews/comments', { select: (_body, request) => {
    const asked = new URL(request.url).searchParams.get('reviewId');
    return { body: { cursor: null, items: asked !== 'review-earlier' ? [] : [storePlainReviewCommentFixture(buildReviewCommentFixture({
      id: 'left-open', reviewId: 'review-earlier', accountId: 'alice', findingIdentity: 'b'.repeat(64), findingId: 'left-open',
      finding: { id: 'left-open', title: 'Upload path is not checked', summary: 'Any path is written.', severity: 'high', category: 'security' } }))] } };
  } });
  const page = (settled: boolean) => <WorkflowRunReview runId="hunt-run" scope={{ serverId, accountId: 'alice' }} enabled showEarlierOpen={settled} />;
  const screen = await renderScreen(page(true));
  try {
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Upload path is not checked'));
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.earlierOpenNote'));
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.findingUnreadable'));
    await screen.pressByTestIdAsync('review-earlier-open:left-open');
    expect(effects.push).toHaveBeenCalledWith(expect.stringMatching(/review-earlier.*left-open/));
    // A Hunt still at work may yet report it again.
    await act(async () => { screen.update(page(false)); });
    expect(screen.getTextContent()).not.toContain('Upload path is not checked');
  } finally {
    await screen.unmount();
  }
});

it('shows nothing for a run that produced no Review of its own', async () => {
  const screen = await renderScreen(
    <WorkflowRunReview
      runId="unrelated-run"
      scope={{ serverId, accountId: 'alice' }}
      enabled
      testID="run-review"
    />,
  );
  try {
    await waitForHomeGovernance(() =>
      expect(listRequests).toContainEqual(
        expect.objectContaining({ workflowRunId: 'unrelated-run' }),
      ),
    );
    expect(screen.findHostByTestId('run-review')).toBeNull();
    expect(homes.requestsFor('/v1/reviews/get')).toHaveLength(0);
  } finally {
    await screen.unmount();
  }
});

it.each([
  ['ACP_CATALOG_UNAVAILABLE', 'settings.acpCatalogUnavailable'],
  ['agent_isolation_unavailable', 'errors.agentIsolationUnavailable'],
] as const)('shows %s on its failed Review card', async (failureCode, messageKey) => {
  homes.answer(serverId, 'POST /v1/reviews/get', { body: {
    review: { ...review, state: 'failed', finishedAt: 3, counts: { total: 0, needsDecision: 0 } },
    human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
      needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
  } });
  homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: [], cursor: null } });
  const screen = await renderScreen(<WorkflowRunReview runId="hunt-run" scope={{ serverId, accountId: 'alice' }}
    enabled workflowFailureCode={failureCode} />);
  try {
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t(messageKey)));
  } finally { await screen.unmount(); }
});

it('keeps reviewer outcomes on the Round card without repeating them beside the Workflow findings', async () => {
  homes.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
    id: reviewId, title: 'Security sweep', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Security sweep' },
    body: JSON.stringify({ v: 1, rounds: [{
      ordinal: 1, state: 'partial', startedAt: 1, finishedAt: 3, reviewerIds: ['first', 'second'], runs: [],
      reviewerOutcomes: [
        { reviewerId: 'first', displayName: 'First reviewer', outcome: 'completed' },
        { reviewerId: 'second', displayName: 'Unavailable reviewer', outcome: 'failed',
          reason: { run: 'launch_failed', errorCode: 'connected_service_run_materialization_blocked' } },
      ],
    }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 3,
  }, 'alice'));
  homes.answer(serverId, 'POST /v1/reviews/get', { body: {
    review: { ...review, state: 'partial', finishedAt: 3 },
    human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [],
      needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
  } });
  const screen = await renderScreen(<WorkflowRunReview runId="hunt-run" scope={{ serverId, accountId: 'alice' }} enabled />);
  try {
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain('Session token written to the daemon log');
      expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.reviewersDidntFinish', { names: 'Unavailable reviewer', count: 1 }));
    });
  } finally { await screen.unmount(); }
});

it('finds a Review by its workflowRunId while keeping a seeded Report as the result', async () => {
  function Result() {
    const result = useWorkflowRunResultReview({ runId: 'hunt-run', scope: { serverId, accountId: 'alice' },
      result: 'seeded Report', enabled: true });
    return <span>{JSON.stringify(result)}</span>;
  }
  const screen = await renderScreen(<Result />);
  try {
    await waitForHomeGovernance(() => expect(JSON.parse(screen.getTextContent())).toMatchObject({ reviewId, isResult: false }));
  } finally { await screen.unmount(); }
});

it.each([
  ['hunt-run', [{ reviewerId: 'step-1-reviewer-1', outcome: 'partial' }, { reviewerId: 'step-1-reviewer-2', outcome: 'failed' }]],
  ['retry-run', [{ reviewerId: 'step-1-reviewer-2', outcome: 'completed' }]],
] as const)('reopens %s with its own round outcomes', async (runId, reviewers) => {
  const storedArtifact = createPlainArtifactHttpFixture({
    id: reviewId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' },
    body: JSON.stringify({ v: 1, rounds: [
      { ordinal: 1, state: 'partial', startedAt: 1, finishedAt: 3,
        reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2'], runs: [{ kind: 'workflow', runId: 'hunt-run' }],
        reviewerOutcomes: [
          { reviewerId: 'step-1-reviewer-1', outcome: 'partial' },
          { reviewerId: 'step-1-reviewer-2', outcome: 'failed', reason: { run: 'failed', errorCode: 'provider_model_not_found' } },
        ] },
      { ordinal: 2, state: 'completed', startedAt: 4, finishedAt: 5,
        reviewerIds: ['step-1-reviewer-2'], runs: [{ kind: 'workflow', runId: 'retry-run' }],
        reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-2', outcome: 'completed' }] },
    ] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 5,
  }, 'alice');
  homes.artifacts(serverId).replaceStoredRow(storedArtifact);
  homes.answer(serverId, 'POST /v1/reviews/list', { select: input => {
    const request = input as { workflowRunId?: string };
    listRequests.push(request);
    return { body: { items: request.workflowRunId === 'hunt-run' || request.workflowRunId === 'retry-run'
      ? [{ ...review, state: 'completed', currentRoundOrdinal: 2, finishedAt: 5,
        needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
          requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } }] : [], cursor: null } };
  } });
  const detail = {
    review: { ...review, subjectKind: 'comparison', state: 'completed', currentRoundOrdinal: 2, finishedAt: 5 },
    human: { reviewId, roundOrdinal: 2, requests: [], verdicts: [],
      needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false,
        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
  };
  homes.answer(serverId, 'POST /v1/reviews/get', { body: detail });
  homes.answer(serverId, 'POST /v1/reviews/get?includeContentArtifact=true', { body: ReviewGetHttpResponseV1Schema.parse({
    ...detail, contentArtifact: projectArtifactBoundaryReadRow(storedArtifact),
  }) });
  function Result() {
    const result = useWorkflowRunResultReview({ runId, scope: { serverId, accountId: 'alice' },
      result: { reviewId }, enabled: true });
    return <span>{JSON.stringify(result)}</span>;
  }
  const screen = await renderScreen(<Result />);
  try {
    await waitForHomeGovernance(() => {
      const result = JSON.parse(screen.getTextContent());
      expect(result).toMatchObject({ reviewId, reviewers });
      expect(result.reviewers).toHaveLength(reviewers.length);
    });
  } finally { await screen.unmount(); }
});

it('opens a zero-turn habit fold as its linked Review summary, retaining the way into its Run', async () => {
  const navigate = vi.fn();
  const source = { ...createTestSessionTranscriptSource({ serverId, navigate }), kind: 'app' as const };
  const screen = await renderWithSessionTranscriptSource(
    <WorkflowRunFold turnId="habit-turn" run={{ runId: 'hunt-run', turnCount: 0 }} serverId={serverId}>
      {null}
    </WorkflowRunFold>, source,
  );
  try {
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Session token written to the daemon log'));
    await screen.pressByTestIdAsync('review-summary:open');
    expect(effects.push).toHaveBeenCalledWith(expect.stringContaining(reviewId));
    await screen.pressByTestIdAsync('workflow-run-review:open-run');
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining('hunt-run'));
    await screen.update(<WorkflowRunFold turnId="habit-turn" run={{ runId: 'unrelated-run', turnCount: 0 }} serverId={serverId}>
      {null}
    </WorkflowRunFold>);
    await waitForHomeGovernance(() => expect(listRequests).toContainEqual(expect.objectContaining({ workflowRunId: 'unrelated-run' })));
    expect(screen.findHostByTestId('review-summary:open')).toBeNull();
    expect(screen.getTextContent()).toContain(t('workflows.run.open'));
  } finally { await screen.unmount(); }
});

it('says what a finished Review found on its Run card, never its stored record', async () => {
  const own = await renderWithSessionTranscriptSource(<WorkerUpdateCard serverId={serverId} at={1} update={{
    v: 1, workerKind: 'workflow_run', workerId: 'hunt-run', ownerState: 'succeeded', wake: 'finished', headline: 'Finished',
    result: JSON.stringify({ review }), canInspect: true, transcriptPointer: { kind: 'workflow_run', runId: 'hunt-run' },
  }} />, { ...createTestSessionTranscriptSource({ serverId, navigate: effects.push }), kind: 'app' as const });
  try {
    await waitForHomeGovernance(() => expect(own.getTextContent()).toContain('Session token written to the daemon log'));
    expect(own.getTextContent()).not.toContain('{');
    await own.pressByTestIdAsync('review-summary:open');
    expect(effects.push).toHaveBeenCalledWith(expect.stringContaining(reviewId));
  } finally { await own.unmount(); }
});

it('keeps a read-only transcript fold from looking up a private Review through the active Account', async () => {
  const screen = await renderWithSessionTranscriptSource(
    <WorkflowRunFold turnId="public-turn" run={{ runId: 'hunt-run', turnCount: 0 }} serverId={serverId}>
      {null}
    </WorkflowRunFold>, createTestSessionTranscriptSource({ serverId, navigate: effects.push }),
  );
  try {
    expect(screen.getTextContent()).toContain(t('workflows.run.open'));
    expect(screen.findHostByTestId('review-summary:open')).toBeNull();
    expect(listRequests).toEqual([]);
  } finally { await screen.unmount(); }
});

function publishRunningReviewAndConverge(runId: string, state: 'running' | 'interrupted' | 'failed' = 'running'): void {
  const definition = createWorkflowDefinitionFixture();
  publishOpenedWorkflowRunDetail(WorkflowRunGetResultV1Schema.parse({
    run: createWorkflowRunSummaryFixture({ id: runId, state, origin: { kind: 'direct' } }),
    definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
    acceptedContext: {
      startedBy: 'user', source: { kind: 'catalog', ref: 'builtin:review-and-converge', version: 1 }, inputs: {},
      machineId: 'machine-1', executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
      workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' },
    },
  }), { serverId, accountId: 'alice' });
}

it.each(['running', 'failed'] as const)(
  'shows Findings from a %s linked Review on the Review & converge card without a second failure sentence',
  async (reviewState) => {
  if (reviewState === 'failed') {
    const failed = { ...review, state: 'failed', finishedAt: 3, counts: { total: 1, needsDecision: 0 } };
    const needsYou = { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
      requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false };
    homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [{ ...failed, needsYou }], cursor: null } });
    homes.answer(serverId, 'POST /v1/reviews/get', { body: { review: failed,
      human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou } } });
  }
  publishRunningReviewAndConverge('hunt-run');
  const source = { ...createTestSessionTranscriptSource({ serverId, navigate: vi.fn() }), kind: 'app' as const };
  let commits = 0;
  const fold = (
    <React.Profiler id="fold" onRender={() => { commits += 1; }}>
      <WorkflowRunFold turnId="review-turn" run={{ runId: 'hunt-run', turnCount: 0 }} serverId={serverId}>
        {null}
      </WorkflowRunFold>
    </React.Profiler>
  );
  const screen = await renderWithSessionTranscriptSource(fold, source);
  try {
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-review-round:hunt-run')).not.toBeNull());
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Session token written to the daemon log'));
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.historyEarlierRuns', { count: 2 })));
    // Another Run's update does not reach this card: it reads only its own Run and its own linked Review.
    if (reviewState === 'failed') {
      await waitForHomeGovernance(() => expect(screen.getTextContent())
        .toContain(t('reviewWalkthrough.detail.findingsCount', { count: 1 })));
    }
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.glanceFailed'));
    const settled = commits;
    publishRunningReviewAndConverge('unrelated-run');
    await screen.update(fold);
    expect(commits).toBe(settled);
  } finally { await screen.unmount(); }
});

it('shows a Stop reviewing refusal on the transcript card and allows another attempt', async () => {
  const runId = 'hunt-run';
  publishRunningReviewAndConverge(runId);
  let stopAttempt = 0;
  homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', {
    select: (input) => {
      const request = input as { operation?: string; runId?: string };
      if (request.operation === 'invocations.list') return { body: { parentRevision: 1, invocations: [] } };
      if (request.operation !== 'cancel') return { status: 404, body: { error: 'not_found' } };
      expect(request.runId).toBe(runId);
      stopAttempt += 1;
      if (stopAttempt === 1) return { status: 409, body: { error: 'currentness_conflict' } };
      const run = createWorkflowRunSummaryFixture({ id: runId, origin: { kind: 'direct' }, revision: 2 });
      return { body: { run, intent: 'cancel_requested' } };
    },
  });
  const source = { ...createTestSessionTranscriptSource({ serverId, navigate: vi.fn() }), kind: 'app' as const };
  const screen = await renderWithSessionTranscriptSource(
    <WorkflowRunFold turnId="review-turn" run={{ runId, turnCount: 0 }} serverId={serverId}>{null}</WorkflowRunFold>, source);
  const stop = `workflow-review-round:${runId}-stop`;
  const error = `${stop}-control-error`;
  try {
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(stop)).not.toBeNull());
    await screen.pressByTestIdAsync(stop);
    await waitForHomeGovernance(() => expect(stopAttempt).toBe(1));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(error)).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('workflows.problem.runMovedOn'));

    await homes.requireUiApproval(serverId, WORKFLOW_RUN_CANCEL_ACTION_ID_V1);
    const confirmation = holdNativeConfirmation();
    await screen.pressByTestIdAsync(stop);
    await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
    await act(async () => { confirmation.settle(false); });
    await waitForHomeGovernance(() => expect(screen.findByTestId(stop)?.props.disabled).toBe(false));
    expect(screen.findHostByTestId(error)).toBeNull();
    expect(stopAttempt).toBe(1);

    await homes.setActionPolicy(serverId, WORKFLOW_RUN_CANCEL_ACTION_ID_V1, 'ui', 'allowed');
    await screen.pressByTestIdAsync(stop);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(stop)).toBeNull());
    expect(stopAttempt).toBe(2);
  } finally { await screen.unmount(); }
});

it.each([true, false])('changes shape once as the cold round map read settles (success: %s)', async (succeeds) => {
  const runId = succeeds ? 'cold-review-ready' : 'cold-review-unavailable';
  const held = createDeferred<void>();
  homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', {
    select: (input) => (input as { operation?: string }).operation === 'invocations.list'
      ? { respondAfter: held.promise, ...(succeeds ? { body: { parentRevision: 1, invocations: [] } }
        : { status: 403, body: { error: 'run_access_denied' } }) }
      : { respondAfter: held.promise, status: 404, body: { error: 'not_found' } },
  });
  const source = { ...createTestSessionTranscriptSource({ serverId, navigate: vi.fn() }), kind: 'app' as const };
  const screen = await renderWithSessionTranscriptSource(
    <WorkflowRunFold turnId="review-turn" run={{ runId, turnCount: 0 }} serverId={serverId}>{null}</WorkflowRunFold>, source);
  const card = `workflow-review-round:${runId}`;
  const shape = () => screen.findHostByTestId(`${card}-map-unavailable`) !== null ? 'unavailable'
    : screen.findHostByTestId(card) === null ? 'placeholder'
    : screen.findAll(node => typeof node.type === 'string' &&
      String(node.props.testID ?? '').startsWith(`${card}-map`)).length > 0 ? 'full' : 'header-only';
  try {
    expect(screen.getTextContent()).toContain(t('common.loading'));
    const shapes = [shape()];
    await act(async () => publishRunningReviewAndConverge(runId));
    shapes.push(shape());
    await act(async () => held.resolve());
    await waitForHomeGovernance(() => expect(shape()).not.toBe('placeholder'));
    shapes.push(shape());
    expect(shapes.filter((value, index) => value !== shapes[index - 1])).toEqual(['placeholder', succeeds ? 'full' : 'unavailable']);
  } finally {
    held.resolve();
    await screen.unmount();
  }
});

it.each([
  { ending: 'goal with unreadable opinion', result: { kind: 'stop_condition', arm: 0 }, selected: null, says: t('workflows.runState.succeeded') },
  { ending: 'goal with agreement', result: { kind: 'stop_condition', arm: 0 }, selected: 'otherwise', says: t('workflows.triggerRunFold.goalReached') },
  { ending: 'goal with disagreement', result: { kind: 'stop_condition', arm: 0 }, selected: 'then', says: t('workflows.triggerRunFold.secondOpinionDisagreed') },
  { ending: 'goal that changed before it was complete', result: { kind: 'stop_condition', arm: 0 }, selected: 'otherwise', completion: 'failed', says: t('goalControl.standing.stillOpen') },
  { ending: 'budget', result: { kind: 'stop_condition', arm: 1 }, selected: undefined, says: t('workflows.triggerRunFold.outOfBudget') },
  { ending: 'no progress', result: { kind: 'stop_condition', arm: 2 }, selected: undefined, says: t('workflows.triggerRunFold.noProgress', { count: 3 }) },
  { ending: 'round limit', result: { kind: 'exhausted', rounds: 2 }, selected: undefined, says: t('workflows.triggerRunFold.stoppedAfterRounds', { count: 2 }) },
] as const)('shows the Keep going ending and reads second-opinion history only for a finished goal ($ending)', async ({ ending, result, selected, says, ...rest }) => {
  const runId = `kept-goal-${ending.replaceAll(' ', '-')}`;
  const definition = getBuiltinWorkflowCatalogV1().find((entry) => entry.id === 'builtin:keep-going')!.definition;
  // The rows a finished Run lists: each names its parent and place; the branch an "if" took stays in its content.
  const row = (id: string, parent: string | null, memberOrdinal: string, sequence: string) => createWorkflowInvocationIndexFixture({
    id: `${runId}-${id}`, runId, sequence, memberOrdinal, lifecycle: 'completed', parentRecordId: parent && `${runId}-${parent}` });
  // The opinion belongs to the round that asked for it: an earlier round's disagreement isn't the ending.
  const round = (index: number, sequence: number) => [row(`round-${index}`, 'turns', String(index), String(sequence)),
    row(`goal-met-${index}`, `round-${index}`, '2', String(sequence + 1)), row(`opinion-${index}`, `goal-met-${index}`, '0', String(sequence + 2))];
  const decision = row('decision', 'goal-met-1', '1', '13');
  const invocations = [row('root', null, '0', '1'), row('turns', 'root', '0', '2'), ...round(0, 3), row('earlier', 'goal-met-0', '1', '6'),
    row('told', 'earlier', '0', '7'), ...round(1, 10), decision,
    { ...row('branch', 'decision', '0', '14'), ...('completion' in rest ? { lifecycle: rest.completion } : {}) },
    ...(selected === 'otherwise' && !('completion' in rest) ? [row('detach', 'decision', '1', '15')] : [])];
  const history = createDeferred<void>();
  homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', {
    select: (input) => {
      const request = input as { operation?: string; progressEnvelopes?: boolean };
      if (request.operation !== 'invocations.list') return { status: 404, body: { error: 'not_found' } };
      if (request.progressEnvelopes !== true) return { respondAfter: history.promise, body: { parentRevision: 1, invocations } };
      if (selected == null) return { status: 403, body: { error: 'run_access_denied' } };
      return { body: { parentRevision: 1, invocations: [decision],
        progressEnvelopesByInvocationId: { [decision.id]: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'alice', runId, recordId: decision.id,
            sequence: decision.sequence, parentRecordId: decision.parentRecordId, memberOrdinal: decision.memberOrdinal, attempt: '0' },
          progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: decision.id,
            invocationPath: { blockId: 'second-opinion-disagreed', scope: [] }, blockKind: 'if', attempt: '0',
            container: { kind: 'if', selected, nextBlockOrdinal: '1' } }) })) },
        keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain',
          dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
          ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }) } };
    },
  });
  publishOpenedWorkflowRunDetail(WorkflowRunGetResultV1Schema.parse({
    run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'alice', state: 'succeeded', origin: { kind: 'direct' },
      workflowCustodyState: 'settled', finishedAt: '2026-09-08T10:00:00.000Z' }),
    definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
    result, finalOutputInvocationId: `${runId}-turns`,
    acceptedContext: {
      startedBy: 'user', source: { kind: 'catalog', ref: 'builtin:keep-going', version: 1 }, inputs: { secondOpinion: true },
      machineId: 'machine-1', executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
      workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' },
    },
  }), { serverId, accountId: 'alice' });
  const source = { ...createTestSessionTranscriptSource({ serverId, navigate: vi.fn() }), kind: 'app' as const };
  const screen = await renderWithSessionTranscriptSource(
    <WorkflowRunFold turnId="goal-turn" run={{ runId, turnCount: 2 }} serverId={serverId}>{null}</WorkflowRunFold>, source);
  const outcomes = ['workflows.runState.succeeded', 'workflows.triggerRunFold.goalReached',
    'workflows.triggerRunFold.secondOpinionDisagreed', 'goalControl.standing.stillOpen'] as const;
  const said = () => outcomes.map((key) => t(key)).filter((label) => screen.getTextContent().includes(label));
  const historyReads = () => homes.requestsFor('/v3/automations/runs/workflow-storage')
    .filter(({ input }) => (input as { operation?: string }).operation === 'invocations.list');
  try {
    if (selected === undefined) {
      expect(screen.getTextContent()).toContain(says);
      expect(historyReads()).toHaveLength(0);
      return;
    }
    await waitForHomeGovernance(() => expect(historyReads().length).toBeGreaterThan(0));
    expect(said()).toEqual([t('workflows.runState.succeeded')]);
    await act(async () => history.resolve());
    await waitForHomeGovernance(() => expect(homes.requestsFor('/v3/automations/runs/workflow-storage')
      .some(({ input }) => (input as { progressEnvelopes?: boolean }).progressEnvelopes === true)).toBe(true));
    await waitForHomeGovernance(() => expect(said()).toEqual([says]));
  } finally {
    history.resolve();
    await screen.unmount();
  }
});

it.each(['interrupted', 'failed'] as const)('waits for the %s Run facts before showing its transcript card', async (state) => {
  const runId = `staged-${state}-run`;
  const exactRead = createDeferred<void>();
  homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', {
    select: (input) => ({
      status: 404, body: { error: 'not_found' },
      ...((input as { operation?: string })?.operation === 'get' ? { respondAfter: exactRead.promise } : {}),
    }),
  });
  const failed = { ...review, workflowRunId: runId, state: 'failed', finishedAt: 3, counts: { total: 0, needsDecision: 0 } };
  const needsYou = { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
    requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false };
  homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [{ ...failed, needsYou }], cursor: null } });
  homes.answer(serverId, 'POST /v1/reviews/get', { body: { review: failed,
    human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou } } });
  homes.answer(serverId, 'GET /v1/reviews/comments', { body: { items: [], cursor: null } });
  const source = { ...createTestSessionTranscriptSource({ serverId, navigate: vi.fn() }), kind: 'app' as const };
  const screen = await renderWithSessionTranscriptSource(
    <WorkflowRunFold turnId="review-turn" run={{ runId, turnCount: 0 }} serverId={serverId}>{null}</WorkflowRunFold>, source);
  const assertLoading = () => {
    expect(screen.getTextContent()).toContain(t('common.loading'));
    expect(screen.findHostByTestId(`workflow-review-round:${runId}`)).toBeNull();
    expect(screen.findByTestId(`workflow-run-fold-open:${runId}`)).toBeNull();
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.glanceFailed'));
  };
  try {
    assertLoading();
    await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
      createWorkflowRunSummaryFixture({ id: runId, state, origin: { kind: 'direct' } }),
    )]));
    assertLoading();
    await act(async () => publishRunningReviewAndConverge(runId, state));
    const open = state === 'interrupted' ? `workflow-review-round:${runId}-open` : `workflow-run-fold-open:${runId}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(open)).not.toBeNull());
    await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/reviews/list').length).toBeGreaterThan(0));
    expect(screen.findByTestId(open)).not.toBeNull();
    expect(screen.findByTestId('review-summary:open')).toBeNull();
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.glanceFailed'));
  } finally {
    await screen.unmount();
    exactRead.resolve();
  }
});

it('reuses a resolved reviewId and workflowId without querying /v1/reviews/list a second time', async () => {
  const screen = await renderScreen(
    <WorkflowRunReview
      runId="hunt-run"
      scope={{ serverId, accountId: 'alice' }}
      enabled
      reviewId={reviewId}
      workflowId={workflowId}
      testID="run-review"
    />,
  );
  try {
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(
        'Session token written to the daemon log',
      ),
    );
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(
        t('reviewWalkthrough.detail.historyEarlierRuns', { count: 2 }),
      ),
    );
    expect(listRequests).toHaveLength(0);
  } finally {
    await screen.unmount();
  }
});
