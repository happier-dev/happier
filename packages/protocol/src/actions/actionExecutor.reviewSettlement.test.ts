import { describe, expect, it } from 'vitest';
import { createActionExecutor } from './actionExecutor.js';
import { REVIEW_SETTLE_ROUND_ACTION_ID_V1 } from './actionIds.js';
import { createReviewRecordPortV1, type ReviewArtifactTransportV1 } from '../reviews/reviewArtifactV1.js';

describe('Review workflow settlement', () => {
  it.each(['complete', 'missing', 'other-round', 'denied', 'denied-and-missing'] as const)('folds %s collected results without treating a workflow handle as review coverage', async mode => {
    let row: Awaited<ReturnType<ReviewArtifactTransportV1['read']>> = null;
    let writes = 0;
    const records = createReviewRecordPortV1({
      read: async () => row,
      create: async input => { writes++; row = { ...input, revision: { headerVersion: writes, bodyVersion: writes } }; return row; },
      update: async input => { writes++; row = { ...input, revision: { headerVersion: writes, bodyVersion: writes } }; return { ok: true, revision: row.revision }; },
    });
    const { reviewRound: reviewRound } = await records.start({ reviewId: 'review', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: ['first', 'second'], startedAt: 1 });
    const receipt = (key: string) => ({ reviewRound: key === 'second' && mode === 'other-round'
      ? { ...reviewRound, roundOrdinal: 2 } : reviewRound, reviewedFingerprint: null, commentIds: [],
      perEngineOutcome: [mode === 'denied' || mode === 'denied-and-missing'
        ? { key, outcome: 'failed', errorCode: 'resource_forbidden' }
        : { key, outcome: 'completed', materialization: { kind: 'complete' } }] });
    const result = await createActionExecutor({ reviewRecords: () => records }).execute('review.settle_round', {
      reviewRound, reviewerResults: [[{ status: 'completed', results: { first: receipt('first') } },
        mode === 'missing' || mode === 'denied-and-missing' ? { status: 'failed', reason: 'review_unavailable' }
          : { status: 'completed', results: { second: receipt('second') } }]],
    }, { surface: 'ui', actionCaller: { kind: 'workflowRun', runId: 'workflow-run',
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } } });
    const expectedState = {
      complete: 'completed', missing: 'partial', 'other-round': 'partial', denied: 'failed', 'denied-and-missing': 'failed',
    }[mode];
    expect((await records.read(reviewRound.reviewId))?.rounds[0]).toMatchObject({
      state: expectedState, runs: [{ kind: 'workflow', runId: 'workflow-run' }],
    });
    expect(result).toMatchObject(mode === 'denied' || mode === 'denied-and-missing'
      ? { ok: false, errorCode: 'resource_forbidden' }
      : { ok: true, result: reviewRound });
    expect(writes).toBe(2);
  });
});

it('retains every question and assumption with reviewer provenance through Workflow settlement', async () => {
  const { createInMemoryReviewRecordPortV1 } = await import('../reviews/reviewArtifactV1.testkit.js');
  const records = createInMemoryReviewRecordPortV1();
  const { reviewRound: reviewRound } = await records.start({ reviewId: 'questions', title: 'Questions', subjectKind: 'repository',
    sourceKind: 'workflow', reviewerIds: ['first', 'second'], reviewerDisplayNames: { first: 'Security', second: 'Correctness' }, startedAt: 1 });
  const questionSummary = { runRef: { runId: 'run', callId: 'call', backendId: 'claude' },
    questions: [{ id: 'q', text: 'Which boundary?', status: 'open' }, { id: 'q2', text: 'Who owns it?', status: 'answered' }],
    assumptions: [{ id: 'a', text: 'Single writer' }] };
  const executor = createActionExecutor({ reviewRecords: () => records });
  const input = {
    reviewRound, reviewerResults: [{ reviewRound, reviewedFingerprint: null, commentIds: [],
      perEngineOutcome: [{ key: 'first', runId: 'run', outcome: 'completed', materialization: { kind: 'complete' }, questionSummary },
        { key: 'second', runId: 'run2', outcome: 'completed', materialization: { kind: 'complete' },
          questionSummary: { ...questionSummary, runRef: { ...questionSummary.runRef, runId: 'run2' } } }] }],
  };
  const cli = { surface: 'cli' as const, authority: 'account_automation' as const };
  await expect(executor.execute('action.spec.get', { id: REVIEW_SETTLE_ROUND_ACTION_ID_V1 }, cli))
    .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
  await expect(executor.execute('action.spec.get', { id: REVIEW_SETTLE_ROUND_ACTION_ID_V1 }, { ...cli, workflowActionContractRead: true }))
    .resolves.toMatchObject({ ok: true, result: { actionSpec: { id: REVIEW_SETTLE_ROUND_ACTION_ID_V1 } } });
  await expect(executor.execute(REVIEW_SETTLE_ROUND_ACTION_ID_V1, input, cli))
    .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
  const result = await executor.execute(REVIEW_SETTLE_ROUND_ACTION_ID_V1, input, {
    surface: 'agent', actionCaller: { kind: 'workflowRun', runId: 'workflow-run',
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } } });
  expect(result.ok).toBe(true);
  expect((await records.read('questions'))?.rounds[0]?.reviewerQuestionSummaries).toEqual([
    { reviewerId: 'first', ...questionSummary },
    { reviewerId: 'second', ...questionSummary, runRef: { ...questionSummary.runRef, runId: 'run2' } },
  ]);
});
