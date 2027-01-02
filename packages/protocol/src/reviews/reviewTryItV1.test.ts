import { describe, expect, it } from 'vitest';
import { ReviewCommentEvidenceV1Schema } from './comments/v1.js';
import { createInMemoryReviewRecordPortV1 } from './reviewArtifactV1.testkit.js';
import { ReviewReviewerOutcomeV1Schema } from './reviewPublicationEvidence.js';
import { findReviewTryItStepV1, retriedReviewTryItExpectationsV1, type ReviewTryItReportV1 } from './reviewTryItV1.js';

const address = { scenarioId: 'saved-filter', stepId: 'reload', targetId: 'desktop', occurrence: 1, attempt: 1 };

function report(verdict: 'passed' | 'failed'): ReviewTryItReportV1 {
  const step = { title: 'The filter is still there after a reload', actions: [], moments: [] };
  return { v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }, { targetId: 'phone', kind: 'browser', viewport: { width: 390, height: 844 } }],
    scenarios: [{ scenarioId: 'saved-filter', title: 'Keep a saved filter' }],
    steps: [
      { ...address, ...step, verdict },
      { ...address, ...step, attempt: 2, verdict: 'passed' },
      { ...address, ...step, targetId: 'phone', verdict: 'passed' },
      { ...address, ...step, row: 'eur', verdict: 'passed' },
    ], recordings: [], notCovered: [] };
}

describe('Try it evidence', () => {
  it('keeps two testers\' opposite results for the same step apart', () => {
    const outcomes = [['step-1-reviewer-1', 'failed'], ['step-1-reviewer-2', 'passed']] as const;
    const stored = outcomes.map(([key, verdict]) => ReviewReviewerOutcomeV1Schema.parse({ key, outcome: 'completed', tryIt: report(verdict) }));
    const evidence = ReviewCommentEvidenceV1Schema.parse({ kind: 'tryIt', reviewId: 'review', roundOrdinal: 1,
      reviewerId: 'step-1-reviewer-1', ...address });
    if (evidence.kind !== 'tryIt') throw new Error('Expected a tried step');
    const own = stored.find(outcome => outcome.key === evidence.reviewerId)!;
    expect(findReviewTryItStepV1(own.tryIt!, evidence)?.verdict).toBe('failed');
  });

  it('finds only the attempt, row and target it names', () => {
    const tried = report('failed');
    expect(findReviewTryItStepV1(tried, address)).toBe(tried.steps[0]);
    expect(findReviewTryItStepV1(tried, { ...address, attempt: 2 })).toBe(tried.steps[1]);
    expect(findReviewTryItStepV1(tried, { ...address, targetId: 'phone' })).toBe(tried.steps[2]);
    expect(findReviewTryItStepV1(tried, { ...address, row: 'eur' })).toBe(tried.steps[3]);
    expect(findReviewTryItStepV1(tried, { ...address, occurrence: 2 })).toBeNull();
  });

  it('leaves a duplicate retained address unresolved without losing the next attempt', () => {
    const tried = report('failed');
    const duplicate = { ...tried, steps: [...tried.steps, tried.steps[0]!] };
    expect(findReviewTryItStepV1(duplicate, address)).toBeNull();
    expect(findReviewTryItStepV1(duplicate, { ...address, attempt: 2 })).toBe(tried.steps[1]);
  });

  it('retries a chosen feature that neither split size reached', async () => {
    const records = createInMemoryReviewRecordPortV1();
    const base = report('failed');
    const tried: ReviewTryItReportV1 = { ...base, sourceTurnsByTarget: {},
      scenarios: [{ scenarioId: address.scenarioId, title: 'Saved filters', reason: 'Selected from the App Map' }],
      steps: base.steps.filter(({ attempt, row }) => attempt === 1 && row === undefined)
        .map(step => ({ ...step, verdict: 'not_run' })) };
    const input = { reviewId: 'review', title: 'Review', subjectKind: 'repository', sourceKind: 'workflow',
      reviewerIds: ['qa'], tryItReviewerIds: ['qa'] } as const;
    const first = await records.start({ ...input, startedAt: 1, workflowRunId: 'first' });
    await records.settle({ ...first.reviewRound, outcome: 'completed', finishedAt: 2, runs: [{ kind: 'workflow', runId: 'first' }],
      reviewerOutcomes: [{ key: 'qa', outcome: 'completed', tryIt: tried }] });
    const retry = await records.start({ ...input, startedAt: 3, newRound: true, workflowRunId: 'second',
      replayWorkflowRunId: 'first', retryFailedTryIt: true });
    expect(retry.tryItRetry?.qa?.map(({ targetId }) => targetId)).toEqual(['desktop', 'phone']);
  });

  it('prepares the round with the expectations "Failed only" counts, by the latest try of each', async () => {
    const records = createInMemoryReviewRecordPortV1();
    const base = report('failed');
    const { scenarioId: _scenario, stepId: _step, ...at } = address;
    const step = (scenarioId: string, verdict: ReviewTryItReportV1['steps'][number]['verdict'], attempt = 1) =>
      ({ ...at, scenarioId, stepId: scenarioId, attempt, title: scenarioId, verdict, actions: [], moments: [] });
    const tried: ReviewTryItReportV1 = { ...base,
      scenarios: ['recovered', 'relapsed', 'blocked', 'unreached'].map(scenarioId => ({ scenarioId, title: scenarioId })),
      steps: [step('recovered', 'failed'), step('recovered', 'passed', 2), step('relapsed', 'passed'), step('relapsed', 'failed', 2),
        step('blocked', 'could_not_do'), step('unreached', 'not_run')] };
    const input = { reviewId: 'review', title: 'Review', subjectKind: 'repository', sourceKind: 'workflow', reviewerIds: ['qa'], tryItReviewerIds: ['qa'] } as const;
    const first = await records.start({ ...input, startedAt: 1, workflowRunId: 'first' });
    await records.settle({ ...first.reviewRound, outcome: 'completed', finishedAt: 2, runs: [{ kind: 'workflow', runId: 'first' }],
      reviewerOutcomes: [ReviewReviewerOutcomeV1Schema.parse({ key: 'qa', outcome: 'completed', tryIt: tried })] });
    const next = await records.start({ ...input, startedAt: 3, newRound: true, workflowRunId: 'second', replayWorkflowRunId: 'first', retryFailedTryIt: true });
    const counted = retriedReviewTryItExpectationsV1(tried).map(({ scenarioId }) => scenarioId);
    expect(counted).toEqual(['relapsed', 'blocked']);
    expect(next.tryItRetry?.qa?.map(({ scenarioId }) => scenarioId)).toEqual(counted);
  });
});
