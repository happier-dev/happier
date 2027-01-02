import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { freezeActionCompletionContractV1, prepareActionCompletionV1, readActionCompletionRunObservationV1, resumeActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { reviewStartCompletion } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunGetRequestSchema, ExecutionRunGetResponseSchema, ExecutionRunPublicStateSchema, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { standardCleanup } from '@/dev/testkit';
import { createComputerSecretFillApprovalArtifact } from '@/dev/testkit/fixtures/computerSecretFillApprovalFixture';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

// A running round stores only its Workflow reference, so the page reads each reviewer's end from that run's own steps.
installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

const reviewId = 'running-review';
const runId = '33333333-3333-4333-8333-333333333333';
const rootId = '33333333-3333-4333-8333-333333333300';
const reviewRound = { reviewId, roundOrdinal: 1 };
// The composed Review the start Action admits: its definition, and the reviewer ids its round stores.
const reviewInput = ReviewStartInputSchema.parse({ sessionId: 's1', instructions: 'Review it.',
  reviewers: [{ kind: 'engine', engineId: 'claude' }, { kind: 'engine', engineId: 'codex' }] });
const reviewerIds = reviewReviewerIdsForStartV1(reviewInput);
const reviewerBlockIds = buildReviewStepsWorkflowV1(reviewInput, reviewRound).definition.blocks
  .flatMap(block => block.kind === 'parallel' ? block.branches.flatMap(branch => branch.blocks.map(leaf => leaf.id)) : []);

type NativeRun = Parameters<typeof readActionCompletionRunObservationV1>[0];
/** A step by the native run it waited for (that run decides how the step ends), or by a lifecycle of its own. */
type ReviewerStep = Readonly<{ native: NativeRun }> | Readonly<{ lifecycle: WorkflowInvocationLifecycleV1; /** The native run it waits for. */ awaits?: string;
  /** The Session of its own that the step runs in, and whether that waits for a permission. */ session?: Readonly<{ permission: boolean }> }>;
const finished = (evidence: Readonly<Record<string, unknown>>) => ({ native: { run: { status: 'succeeded' },
  latestToolResult: { reviewedFingerprint: null, commentIds: [], materialization: { kind: 'complete' }, ...evidence } } }) as const satisfies ReviewerStep;
const published = finished({ reviewOutcome: 'complete' });
const providerFailed = { native: { run: { status: 'failed', error: { code: 'provider_failed' } } } } as const satisfies ReviewerStep;
/** What a person's Stop on one reviewer's run leaves behind. */
const stoppedByPerson = { native: { run: { status: 'cancelled' } } } as const satisfies ReviewerStep;
const running = { lifecycle: 'running' } as const satisfies ReviewerStep;

/** The `review.start` step's own completion of one native reviewer run. */
async function completeReviewStart(key: string, native: NativeRun) {
  const prepared = prepareActionCompletionV1(reviewStartCompletion, { ok: true, result: { intent: 'review', sessionId: null, reviewRound,
    results: [{ key, ok: true, result: { runId: `native-${key}` } }] } });
  if (prepared.kind !== 'awaiting') throw new Error('The reviewer launch was not retained');
  const completion = await resumeActionCompletionV1({ actionId: 'review.start', state: prepared.state,
    completion: freezeActionCompletionContractV1(reviewStartCompletion), resolveDeclaration: () => reviewStartCompletion,
    observeRun: async () => readActionCompletionRunObservationV1(native) });
  if (completion.kind !== 'completed') throw new Error(`The reviewer step did not complete: ${completion.kind}`);
  return { lifecycle: completion.kind, result: completion.value };
}

/** One reviewer's step as the run stores it. */
async function reviewerStep(reviewer: number, step: ReviewerStep, revision: string, options?: Readonly<{ sequence?: number; superseded?: true }>) {
  const sequence = options?.sequence ?? reviewer + 1;
  const id = `33333333-3333-4333-8333-3333333333${10 + sequence}`;
  const ended = 'native' in step ? await completeReviewStart(reviewerIds[reviewer]!, step.native) : { lifecycle: step.lifecycle };
  const lifecycle = options?.superseded ? 'superseded' : ended.lifecycle;
  const index = createWorkflowInvocationIndexFixture({ id, runId, sequence: String(sequence), parentRecordId: rootId,
    memberOrdinal: String(reviewer), lifecycle, contentRevision: revision });
  const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
    invocationPath: { blockId: reviewerBlockIds[reviewer]!, scope: [] }, attempt: '0', logicalInvocationRecordId: id,
    ...('awaits' in step && step.awaits ? { execution: { kind: 'action', actionId: REVIEW_START_ACTION_ID_V1, actionRequestId: `request-${id}`, localInputId: `input-${id}`, input: {},
      output: { intent: 'review', sessionId: null, results: [{ key: reviewerIds[reviewer], ok: true, result: { runId: step.awaits } }] },
      awaitedRuns: [{ key: reviewerIds[reviewer], runId: step.awaits }] } } : {}),
    ...('session' in step && step.session ? { execution: { kind: 'session', sessionId: `session-${id}`, localInputId: `input-${id}` },
      ...(step.session.permission ? { sessionPermissionPending: true } : {}) } : {}),
    ...('result' in ended ? { result: ended.result } : {}) });
  return { index, envelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: 'alice', runId, recordId: id, sequence: index.sequence,
      parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress })) };
}

type StoredSteps = readonly Awaited<ReturnType<typeof reviewerStep>>[];

/** `null` steps: the run's steps can't be read. */
async function openRunningReview(initial: StoredSteps | null, readRun?: (runId: string) => ExecutionRunPublicState,
  answerQuestion?: () => void, questionOfferByRun = new Map<string, NonNullable<ReturnType<typeof ExecutionRunGetResponseSchema.parse>['questionOffers']>[number]>(),
  page?: Readonly<{ /** This round's reviewers that try the app. */ tryItReviewerIds?: readonly string[];
    /** What the Home keeps before the page opens. */ prepare?: (home: Awaited<ReturnType<typeof createSessionFilesViewFixture>>) => void }>) {
  let steps = initial;
  const operations: (string | undefined)[] = [];
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://running-review-progress.test',
    ...(answerQuestion ? { settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'execution.run.permission.respond': ['ui'] } } } } : {}),
    rpc: request => {
    if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
    if (answerQuestion && request.method === RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND) {
      answerQuestion();
      return { ok: true };
    }
    return readRun && request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET
      ? (() => {
        const input = ExecutionRunGetRequestSchema.parse(request.payload);
        const run = readRun(input.runId);
        return { run, ...(input.includeStructured && questionOfferByRun.has(input.runId)
          ? { questionOffers: [questionOfferByRun.get(input.runId)] } : {}) };
      })() : undefined;
  }, request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
    if (path !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
    const input = JSON.parse(String(init?.body)) as { operation?: string; progressEnvelopes?: boolean; knownContentRevisions?: Record<string, string> };
    operations.push(input.operation);
    if (input.operation !== 'invocations.list' || steps === null) return Response.json({}, { status: 404 });
    const selected = steps.filter(step => input.knownContentRevisions?.[step.index.id] !== step.index.contentRevision);
    return Response.json({ invocations: selected.map(step => step.index), parentRevision: 1, ...(input.progressEnvelopes ? {
      keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'alice', access: 'owner',
        encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, visibleTeamId: null, recipients: [],
        ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      progressEnvelopesByInvocationId: Object.fromEntries(selected.map(step => [step.index.id, step.envelope])) } : {}) });
  } });
  const { getStorage } = await import('@/sync/domains/state/storage');
  const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
  const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
  getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'alice', state: 'running', machineId: 'm1' }))]);
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds,
      ...(page?.tryItReviewerIds ? { tryItReviewerIds: page.tryItReviewerIds } : {}),
      reviewerDisplayNames: { [reviewerIds[0]!]: 'claude', [reviewerIds[1]!]: 'codex' }, runs: [{ kind: 'workflow', runId }] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  page?.prepare?.(fixture);
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  const serverId = fixture.scope.serverId;
  // A reviewer's row goes by its own native run once its step recorded one, else by its place in the round.
  const rowText = (reviewer: number) => textOf(`review-detail:run:native-${reviewerIds[reviewer]}`) || textOf(`review-detail:run:${reviewerIds[reviewer]}`);
  const { notifyExecutionRunActivity } = await import('@/sync/runtime/executionRuns/executionRunActivityBus');
  return { screen, t, textOf, rowText, operations,
    runReads: () => fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET).length,
    /** The Machine says this native run moved on. */
    wakeRun: (native: string) => act(async () => notifyExecutionRunActivity({ serverId, machineId: 'm1' }, { runId: native })),
    openRuns: () => act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs')),
    /** The run writes its steps and wakes the Account, as a running Review does. */
    write: async (next: StoredSteps | null) => {
      steps = next;
      await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${runId}`]));
    },
  };
}

it('answers a waiting reviewer from a round that stores only its Workflow run', async () => {
  const nativeRunId = 'native-question';
  const nativeRun = ExecutionRunPublicStateSchema.parse({ runId: nativeRunId, callId: 'call', sidechainId: 'side', intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
    runClass: 'bounded', ioMode: 'streaming', status: 'running', startedAtMs: 1 });
  const reply = ExecutionRunGetResponseSchema.parse({ run: nativeRun,
    questionOffers: [{ requestId: 'native-request', questions: [{ id: 'path', prompt: 'Which path should the worker take?',
      type: 'singleChoice', required: true, allowCustom: false,
      choices: [{ id: 'direct', label: 'Direct' }, { id: 'scenic', label: 'Scenic' }] }] }] });
  const offers = new Map([[nativeRunId, reply.questionOffers![0]!]]);
  const { screen, wakeRun } = await openRunningReview([
    await reviewerStep(0, { lifecycle: 'waiting_for_approval', awaits: nativeRunId }, '1'),
    await reviewerStep(1, published, '1'),
  ], () => nativeRun, () => { offers.delete(nativeRunId); }, offers);
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Which path should the worker take?'));
    await screen.pressByTestIdAsync('ask-user-question.option:0:1');
    await screen.pressByTestIdAsync('ask-user-question.submit');
    await vi.waitFor(() => expect(fixture!.requests.filter(request => request.method === RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND))
      .toMatchObject([{ targetId: 'm1', payload: { runId: nativeRunId, requestId: 'native-request', answers: { path: ['scenic'] } } }]));
    await wakeRun(nativeRunId);
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Which path should the worker take?'));
  } finally { await screen.unmount(); }
});

const progress = (done: number) => ['reviewWalkthrough.detail.glanceRunningProgress', { done, total: 2 }] as const;

it('counts a running Review\'s reviewers from its Workflow run as each one ends, and says how on its row', async () => {
  const { screen, t, textOf, rowText, openRuns, write } = await openRunningReview([await reviewerStep(0, running, '1'), await reviewerStep(1, running, '1')]);
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t(...progress(0))));
    await write([await reviewerStep(0, published, '2'), await reviewerStep(1, running, '1')]);
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t(...progress(1))));
    await openRuns();
    expect(rowText(0)).toContain(t('reviewWalkthrough.collection.stateCompleted'));
    expect(rowText(1)).not.toContain(t('reviewWalkthrough.collection.stateCompleted'));
  } finally { await screen.unmount(); }
});

it('says how far a reviewer\'s own tool is, beside its name and on its row, and moves on with it', async () => {
  let index = 3;
  const opened = await openRunningReview([await reviewerStep(0, { ...running, awaits: 'native-slices' }, '1'), await reviewerStep(1, { ...running, awaits: 'native-prompt' }, '1')],
    native => ExecutionRunPublicStateSchema.parse({ runId: native, callId: 'call', sidechainId: 'side', intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      ...(native === 'native-slices' ? { reviewProgress: { kind: 'slice', phase: 'start', index, total: 12 } } : {}) }));
  const { screen, t, textOf, rowText, openRuns, runReads, wakeRun } = opened;
  const at = (part: number) => t('reviewWalkthrough.detail.reviewerProgress', { index: part, total: 12 });
  try {
    await vi.waitFor(() => expect(textOf(`review-detail:participant:${reviewerIds[0]}`)).toContain(at(3)));
    expect(textOf('review-detail:glance')).toBe(t(...progress(0)));
    await openRuns();
    await vi.waitFor(() => expect(rowText(0)).toContain(at(3)));
    // A reviewer whose tool names no position keeps its plain state.
    expect(rowText(1)).not.toContain('12');
    const before = runReads();
    index = 4;
    await wakeRun('native-slices');
    await vi.waitFor(() => expect(rowText(0)).toContain(at(4)));
    // One change is one read of that one run.
    expect(runReads()).toBe(before + 1);
  } finally { await screen.unmount(); }
});

it('says under a running Hunt\'s verdict how far each reviewer\'s own tool is', async () => {
  const needsYou = { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false };
  const positions: Record<string, number> = { 'native-slices': 3, 'native-scan': 40 };
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://running-hunt.test', rpc: request => {
    if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
    if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET) return undefined;
    const { runId: native } = ExecutionRunGetRequestSchema.parse(request.payload);
    return { run: ExecutionRunPublicStateSchema.parse({ runId: native, callId: 'call', sidechainId: 'side', intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: native === 'native-scan' ? 'codex' : 'claude' }, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      reviewProgress: { kind: 'scan', index: positions[native]!, total: 900 } }) };
  }, request: async url => new URL(String(url)).pathname === '/v1/reviews/get' ? Response.json({
    review: { reviewId, projectSourceId: null, workflowId: null, workflowRunId: runId, subjectKind: 'repository', sourceKind: 'workflow', state: 'running',
      currentRoundOrdinal: 1, startedAt: 1, finishedAt: null, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
    human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou } })
    : new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }) });
  // A Hunt starts all its reviewers in one step, so that step names every native run.
  const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
    invocationPath: { blockId: 'review', scope: [] }, attempt: '0', logicalInvocationRecordId: rootId, execution: { kind: 'action',
      actionId: REVIEW_START_ACTION_ID_V1, actionRequestId: 'request', localInputId: 'input', input: {},
      output: { intent: 'review', sessionId: null, results: [] },
      awaitedRuns: [{ key: 'first', runId: 'native-slices' }, { key: 'second', runId: 'native-scan' }] } });
  const { readRunningReviewerRuns } = await import('../runningReviewerProgress');
  const { WorkflowRunReview } = await import('@/components/workflows/run/WorkflowRunReview');
  const { t } = await import('@/text');
  expect(readRunningReviewerRuns([{ lifecycle: 'completed', progress }, { lifecycle: 'superseded', progress }], 'm1')).toEqual([]);
  const runningReviewers = readRunningReviewerRuns([{ lifecycle: 'running', progress }], 'm1');
  const screen = await fixture.render(<WorkflowRunReview runId={runId} scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} enabled reviewId={reviewId} workflowId={null}
    runningReviewers={runningReviewers} />);
  try {
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.reviewerProgress', { name: 'Claude', index: 3, total: 900 }));
      expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.reviewerProgress', { name: 'Codex', index: 40, total: 900 }));
    });
  } finally { await screen.unmount(); }
});

it.each<readonly [string, ReviewerStep, 'stateFailed' | 'stateCancelled' | 'statePartial']>([
  ['a step that failed before it left a receipt', { lifecycle: 'failed' }, 'stateFailed'],
  ['a stopped step', { lifecycle: 'cancelled' }, 'stateCancelled'],
  ['a reviewer a person stopped, though its step completed', stoppedByPerson, 'stateCancelled'],
  ['a reviewer that read only part of the change', finished({ reviewOutcome: 'partial' }), 'statePartial'],
])('says how %s ended while the other still runs', async (_case, step, state) => {
  const { screen, t, textOf, rowText, openRuns } = await openRunningReview([await reviewerStep(0, running, '1'), await reviewerStep(1, step, '1')]);
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t(...progress(1))));
    await openRuns();
    const ended = t(`reviewWalkthrough.collection.${state}`);
    expect(rowText(1)).toContain(ended);
    expect(rowText(0)).not.toContain(ended);
  } finally { await screen.unmount(); }
});

it('says a reviewer waits for approval and leads to the Workflow run that asks', async () => {
  const waiting = { lifecycle: 'waiting_for_approval' } as const satisfies ReviewerStep;
  const { screen, t, textOf, rowText, openRuns, write } = await openRunningReview([await reviewerStep(0, running, '1'), await reviewerStep(1, waiting, '1')]);
  const label = t('sessionAgentActivity.attention.permission');
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toContain(label));
    // Answering is the page's one main action; Stop waits under "…".
    const { ReviewDetailView } = await import('./ReviewDetailView');
    const view = () => screen.findByType(ReviewDetailView).props;
    expect(view().primaryAction).toMatchObject({ testID: 'review-detail:waiting-run', title: t('inbox.work.detail.openApproval') });
    expect(view().menu.map((item: { id: string }) => item.id)).toContain('stop');
    await openRuns();
    expect(rowText(1)).toContain(label);
    expect(rowText(0)).not.toContain(label);
    // Answered: it reviews again.
    await write([await reviewerStep(0, running, '1'), await reviewerStep(1, running, '2')]);
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t(...progress(0))));
    expect(view().primaryAction?.testID).not.toBe('review-detail:waiting-run');
    expect(view().menu.map((item: { id: string }) => item.id)).not.toContain('stop');
  } finally { await screen.unmount(); }
});

it.each([
  ['asks a question', false, 'sessionAgentActivity.attention.userAction', 'session.reviewFindings.actions.answerQuestion'],
  ['asks for a permission', true, 'sessionAgentActivity.attention.permission', 'inbox.work.detail.openApproval'],
] as const)('says what a reviewer whose own Session %s waits for', async (_what, permission, label, action) => {
  const waiting = { lifecycle: 'waiting_for_approval', session: { permission } } as const satisfies ReviewerStep;
  const { screen, t, textOf, rowText, openRuns } = await openRunningReview([await reviewerStep(0, running, '1'), await reviewerStep(1, waiting, '1')]);
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toContain(t(label)));
    const { ReviewDetailView } = await import('./ReviewDetailView');
    expect(screen.findByType(ReviewDetailView).props.primaryAction).toMatchObject({ testID: 'review-detail:waiting-run', title: t(action) });
    // A key without a text shows itself.
    expect(t(action)).not.toBe(action);
    await openRuns();
    expect(rowText(1)).toContain(t(label));
  } finally { await screen.unmount(); }
});

const testerSessionId = 'session-33333333-3333-4333-8333-333333333312';
const testerWorks = { lifecycle: 'running', session: { permission: false } } as const satisfies ReviewerStep;

it.each([
  ['after the password went in', 'executed'],
  ['after the person declined', 'rejected'],
] as const)('says at the tester that it waits for a password, opens the question in one press, and goes back %s', async (_when, answer) => {
  const { Modal } = await import('@/modal');
  const show = vi.spyOn(Modal, 'show');
  const scopeOf = (home: NonNullable<typeof fixture>) => ({ serverId: home.scope.serverId, accountId: 'alice' });
  const { screen, t, textOf, rowText, openRuns } = await openRunningReview([await reviewerStep(0, running, '1'), await reviewerStep(1, testerWorks, '1')],
    undefined, undefined, undefined, { tryItReviewerIds: [reviewerIds[1]!], prepare: home => {
      for (const [id, sessionId] of [['password', testerSessionId], ['elsewhere', 'another-session']] as const) {
        home.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(createComputerSecretFillApprovalArtifact({ id, sessionId, scope: scopeOf(home) }), 'alice'));
      }
    } });
  const waits = t('approvals.waitingForPassword');
  const open = t('inbox.work.detail.openApproval');
  const request = expect.objectContaining({ props: expect.objectContaining({ artifactId: 'password', serverId: fixture!.scope.serverId }) });
  try {
    expect(waits).not.toBe('approvals.waitingForPassword');
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toContain(waits));
    const { getStorage } = await import('@/sync/domains/state/storage');
    // The tester's Session was never loaded on this device.
    expect(getStorage().getState().sessions[testerSessionId]).toBeUndefined();
    const { ReviewDetailView } = await import('./ReviewDetailView');
    const view = () => screen.findByType(ReviewDetailView).props;
    expect(view().primaryAction).toMatchObject({ testID: 'review-detail:waiting-run', title: open });
    await act(async () => view().primaryAction!.onPress!());
    expect(show).toHaveBeenLastCalledWith(request);
    await openRuns();
    expect(rowText(1)).toContain(waits);
    expect(rowText(0)).not.toContain(waits);
    expect(screen.findByTestId(`review-detail:run-open-approval:${reviewerIds[0]}`)).toBeNull();
    show.mockClear();
    await screen.pressByTestIdAsync(`review-detail:run-open-approval:${reviewerIds[1]}`);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenLastCalledWith(request);

    const answered = createComputerSecretFillApprovalArtifact({ id: 'password', sessionId: testerSessionId, scope: scopeOf(fixture!), status: answer });
    fixture!.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(answered, 'alice'));
    await act(async () => getStorage().getState().updateArtifact(answered));
    await vi.waitFor(() => expect(rowText(1)).not.toContain(waits));
    expect(rowText(1)).toContain(t('reviewWalkthrough.detail.runningSince', { time: '' }).trim().split(' ')[0]!);
    expect(textOf('review-detail:glance')).toBe(t('reviewWalkthrough.detail.everyone.runningProgress', { done: 0, total: 2 }));
    expect(screen.findByTestId(`review-detail:run-open-approval:${reviewerIds[1]}`)).toBeNull();
    expect(view().primaryAction?.testID).not.toBe('review-detail:waiting-run');
  } finally { show.mockRestore(); await screen.unmount(); }
});

it('offers nothing to open to somebody whose Account was not asked', async () => {
  const { screen, t, textOf, rowText, openRuns } = await openRunningReview([await reviewerStep(0, running, '1'), await reviewerStep(1, testerWorks, '1')],
    undefined, undefined, undefined, { tryItReviewerIds: [reviewerIds[1]!] });
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t('reviewWalkthrough.detail.everyone.runningProgress', { done: 0, total: 2 })));
    await openRuns();
    expect(rowText(1)).not.toContain(t('approvals.waitingForPassword'));
    expect(screen.findByTestId(`review-detail:run-open-approval:${reviewerIds[1]}`)).toBeNull();
  } finally { await screen.unmount(); }
});

it.each([
  ['asks a question', { kind: 'user_action_required', requestIds: ['ask'] }, 'sessionAgentActivity.attention.userAction', 'session.reviewFindings.actions.answerQuestion'],
  ['asks for a permission', { kind: 'permission_required', requestIds: ['shell'] }, 'sessionAgentActivity.attention.permission', 'inbox.work.detail.openApproval'],
] as const)('says what a reviewer whose own Run %s waits for, while its step only says that it waits', async (_what, attention, label, action) => {
  const { screen, t, textOf, rowText, openRuns } = await openRunningReview([await reviewerStep(0, running, '1'),
    await reviewerStep(1, { lifecycle: 'waiting_for_approval', awaits: 'native-asks' }, '1')],
  native => ExecutionRunPublicStateSchema.parse({ runId: native, callId: 'call', sidechainId: 'side', intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
    runClass: 'bounded', ioMode: 'streaming', status: 'running', startedAtMs: 1, attention }));
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toContain(t(label)));
    const { ReviewDetailView } = await import('./ReviewDetailView');
    expect(screen.findByType(ReviewDetailView).props.primaryAction).toMatchObject({ testID: 'review-detail:waiting-run', title: t(action) });
    expect(t(action)).not.toBe(action);
    await openRuns();
    expect(rowText(1)).toContain(t(label));
  } finally { await screen.unmount(); }
});

it('counts a retried reviewer by its newest attempt', async () => {
  const { screen, t, textOf } = await openRunningReview([
    await reviewerStep(0, published, '1'), await reviewerStep(1, providerFailed, '1', { superseded: true }),
    await reviewerStep(1, running, '1', { sequence: 3 })]);
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t(...progress(1))));
  } finally { await screen.unmount(); }
});

it('keeps the count it read when a later refresh fails, and goes on counting when the next one answers', async () => {
  const first = await reviewerStep(0, published, '1');
  const { screen, t, textOf, operations, write } = await openRunningReview([first, await reviewerStep(1, running, '1')]);
  const reads = () => operations.filter(operation => operation === 'invocations.list').length;
  try {
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t(...progress(1))));
    const before = reads();
    await write(null);
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
    // The refusal settles through the response body and the read's own catch.
    for (let turn = 0; turn < 20; turn += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(textOf('review-detail:glance')).toBe(t(...progress(1)));
    await write([first, await reviewerStep(1, published, '2')]);
    await vi.waitFor(() => expect(textOf('review-detail:glance')).toBe(t(...progress(2))));
  } finally { await screen.unmount(); }
});
