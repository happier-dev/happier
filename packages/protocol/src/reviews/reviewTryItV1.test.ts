import { describe, expect, it } from 'vitest';
import { ReviewCommentEvidenceV1Schema } from './comments/v1.js';
import { ReviewReviewerOutcomeV1Schema } from './reviewPublicationEvidence.js';
import { findReviewTryItStepV1, type ReviewTryItReportV1 } from './reviewTryItV1.js';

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
});
