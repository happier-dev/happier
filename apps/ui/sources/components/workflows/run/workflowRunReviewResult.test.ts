import { describe, expect, it } from 'vitest';

import {
  workflowHasCollectOutcomesPolicy,
  workflowResultNamesReview,
  workflowRunMayProduceReview,
  workflowRunReviewIsResult,
  workflowStepResultShownByRunReview,
} from './workflowRunReviewResult';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

describe('workflowResultNamesReview', () => {
  it('reads a final output that carries the produced Review as that Review', () => {
    // A Hunt's final output is its review.start result, which names the Review it settled.
    expect(
      workflowResultNamesReview(
        { review: { reviewRound: { reviewId: 'review-1', roundOrdinal: 1 } } },
        'review-1',
      ),
    ).toBe(true);
    expect(
      workflowResultNamesReview([{ reviewId: 'review-1' }], 'review-1'),
    ).toBe(true);
  });

  it('keeps any other final output as the result it is', () => {
    expect(
      workflowResultNamesReview({ summary: 'Fixed both findings' }, 'review-1'),
    ).toBe(false);
    expect(
      workflowResultNamesReview(
        { reviewRound: { reviewId: 'another-review' } },
        'review-1',
      ),
    ).toBe(false);
    expect(workflowResultNamesReview(undefined, 'review-1')).toBe(false);
  });
});

describe('workflowStepResultShownByRunReview', () => {
  const base = {
    producedReviewId: 'review-1',
    finalOutputIsReview: true,
    finalOutputInvocationId: 'final',
    selectedInvocationId: 'final',
    selectedStartsReview: false,
  } as const;

  it('leaves out the raw record of a step whose result the embedded Review already shows', () => {
    expect(workflowStepResultShownByRunReview(base)).toBe(true);
    expect(
      workflowStepResultShownByRunReview({
        ...base,
        selectedInvocationId: 'reviewer',
        selectedStartsReview: true,
      }),
    ).toBe(true);
  });

  it('keeps the result pane where no Review of this Run shows it', () => {
    // Another round of an existing Review: the run has no Review of its own to embed.
    expect(
      workflowStepResultShownByRunReview({ ...base, producedReviewId: null }),
    ).toBe(false);
    expect(
      workflowStepResultShownByRunReview({
        ...base,
        finalOutputIsReview: false,
      }),
    ).toBe(false);
    expect(
      workflowStepResultShownByRunReview({
        ...base,
        selectedInvocationId: 'other',
      }),
    ).toBe(false);
  });
});

describe('workflowRunReviewIsResult (U8 R6 R4b)', () => {
  it('reads the produced Review as the Run\'s answer when the Run declares no other result', () => {
    expect(workflowRunReviewIsResult({ reviewId: 'review-1', result: undefined })).toBe(true);
    expect(workflowRunReviewIsResult({ reviewId: 'review-1', result: { review: { reviewId: 'review-1' } } })).toBe(true);
  });

  it('keeps a seeded Report as the Run\'s answer when the Run produces a separate Review', () => {
    expect(workflowRunReviewIsResult({ reviewId: 'review-1', result: { summary: 'The source Run report' } })).toBe(false);
  });
});

describe('workflowStepResultShownByRunReview for the producing step (U8 R6 R4b)', () => {
  it('leaves out the raw record of a step whose result names the embedded Review', () => {
    expect(workflowStepResultShownByRunReview({ producedReviewId: 'review-1', finalOutputIsReview: true,
      finalOutputInvocationId: null, selectedInvocationId: 'step-3', selectedStartsReview: false,
      selectedResult: { status: 'accepted', review: { reviewId: 'review-1', roundOrdinal: 1 } } })).toBe(true);
    expect(workflowStepResultShownByRunReview({ producedReviewId: 'review-1', finalOutputIsReview: true,
      finalOutputInvocationId: null, selectedInvocationId: 'step-2', selectedStartsReview: false,
      selectedResult: { workspace: '/tmp/pr' } })).toBe(false);
  });
});

describe('workflowRunMayProduceReview and workflowHasCollectOutcomesPolicy (W3U-02)', () => {
  it('identifies only Runs capable of producing a Review', () => {
    const plain = createWorkflowDefinitionFixture({
      blocks: [{ kind: 'step', id: 's1', document: { text: 'Plain', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    });
    expect(workflowRunMayProduceReview({ definition: null, frozenChildren: undefined, invocations: [], result: undefined })).toBe(false);
    expect(workflowRunMayProduceReview({ definition: plain, frozenChildren: {}, invocations: [], result: undefined })).toBe(false);
    expect(workflowRunMayProduceReview({ definition: plain, frozenChildren: {}, invocations: [], result: { reviewId: 'r-1' } })).toBe(true);
    expect(workflowRunMayProduceReview({
      definition: plain, frozenChildren: {},
      invocations: [createWorkflowInvocationIndexFixture({ lifecycle: 'waiting_for_review' })], result: undefined,
    })).toBe(true);
    expect(workflowRunMayProduceReview({
      definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'action', id: 'a1', actionId: 'review.start', input: {} }] }),
      frozenChildren: {}, invocations: [], result: undefined,
    })).toBe(true);
  });

  it('detects collect_outcomes failure policy only where the frozen graph contains it', () => {
    const step = {
      kind: 'step' as const, id: 's1',
      document: { text: 'Check', references: [], attachments: [] }, input: [], result: { kind: 'text' as const },
    };
    const failStop = createWorkflowDefinitionFixture({
      blocks: [{ kind: 'parallel', id: 'p1', failurePolicy: 'fail_stop', branches: [{ id: 'b1', blocks: [step] }] }],
    });
    const collect = createWorkflowDefinitionFixture({
      blocks: [{ kind: 'parallel', id: 'p1', failurePolicy: 'collect_outcomes', branches: [{ id: 'b1', blocks: [step] }] }],
    });
    expect(workflowHasCollectOutcomesPolicy(failStop, {})).toBe(false);
    expect(workflowHasCollectOutcomesPolicy(collect, {})).toBe(true);
    expect(workflowHasCollectOutcomesPolicy({ ...failStop, onRunFailure: collect.blocks }, {})).toBe(true);
  });
});
