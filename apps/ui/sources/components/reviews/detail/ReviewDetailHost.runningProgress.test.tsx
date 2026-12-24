import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { freezeActionCompletionContractV1, prepareActionCompletionV1, readActionCompletionRunObservationV1, resumeActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { reviewStartCompletion } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { WorkflowProgressEnvelopeV1Schema, type WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { standardCleanup } from '@/dev/testkit';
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
type ReviewerStep = Readonly<{ native: NativeRun }> | Readonly<{ lifecycle: WorkflowInvocationLifecycleV1 }>;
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
    ...('result' in ended ? { result: ended.result } : {}) });
  return { index, envelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: 'alice', runId, recordId: id, sequence: index.sequence,
      parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress })) };
}

type StoredSteps = readonly Awaited<ReturnType<typeof reviewerStep>>[];

/** `null` steps: the run's steps can't be read. */
async function openRunningReview(initial: StoredSteps | null) {
  let steps = initial;
  const operations: (string | undefined)[] = [];
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://running-review-progress.test', request: async (url, init) => {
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
  getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'alice', state: 'running' }))]);
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds,
      reviewerDisplayNames: { [reviewerIds[0]!]: 'claude', [reviewerIds[1]!]: 'codex' }, runs: [{ kind: 'workflow', runId }] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const textOf = (id: string) => screen.findByTestId(id)?.findAll(node => typeof node.type === 'string')
    .flatMap(node => node.children).filter((child): child is string => typeof child === 'string').join(' ') ?? '';
  const serverId = fixture.scope.serverId;
  // A reviewer's row goes by its own native run once its step recorded one, else by its place in the round.
  const rowText = (reviewer: number) => textOf(`review-detail:run:native-${reviewerIds[reviewer]}`) || textOf(`review-detail:run:${reviewerIds[reviewer]}`);
  return { screen, t, textOf, rowText, operations,
    openRuns: () => act(async () => screen.findByType(ReviewDetailView).props.onSelectTab('runs')),
    /** The run writes its steps and wakes the Account, as a running Review does. */
    write: async (next: StoredSteps | null) => {
      steps = next;
      await act(async () => publishHomeAccountChange(serverId, [`workflow-run:${runId}`]));
    },
  };
}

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
