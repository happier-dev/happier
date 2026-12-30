import { describe, expect, it } from 'vitest';

import { changeReviewReviewersV1, reviewReviewerIdsForStartV1, reviewReviewersForEngineIdsV1, ReviewStartInputSchema } from './reviewStart.js';

describe('the engine-id reviewer roster', () => {
  it('is the roster the canonical Review start admits, one selection per chosen engine in order', () => {
    const reviewers = reviewReviewersForEngineIdsV1(['engine-a', 'engine-b']);
    const admitted = ReviewStartInputSchema.parse({ reviewers, instructions: 'Review.' });

    expect(admitted.reviewers).toEqual([
      { kind: 'engine', engineId: 'engine-a' },
      { kind: 'engine', engineId: 'engine-b' },
    ]);
    expect(reviewReviewerIdsForStartV1(admitted)).toHaveLength(2);
  });

  it('applies only the edited engine options when the same reviewer runs another round', () => {
    const review = ReviewStartInputSchema.parse({ instructions: 'Review.', modelId: 'shared-model',
      reviewers: [{ kind: 'engine', engineId: 'engine-a', roleId: 'inspector', options: { depth: 2 } },
        { kind: 'engine', engineId: 'engine-b', options: { depth: 3 } }] });
    const changed = changeReviewReviewersV1(review, { 'step-1-reviewer-1': { kind: 'options', options: { depth: 5 } } });
    expect(changed?.reviewers).toEqual([
      { kind: 'engine', engineId: 'engine-a', roleId: 'inspector', modelId: 'shared-model', options: { depth: 5 } },
      { kind: 'engine', engineId: 'engine-b', modelId: 'shared-model', options: { depth: 3 } },
    ]);
  });

  it('puts another engine in one place without moving the shared model to it or away from the others', () => {
    const review = ReviewStartInputSchema.parse({ instructions: 'Review.', scope: 'repository', modelId: 'shared-model',
      sourceSession: { serverId: 'home', sessionId: 'source-session' }, reviewers: [
      { kind: 'engine', engineId: 'engine-a', roleId: 'security', includeSessionTranscript: true },
      { kind: 'engine', engineId: 'engine-b' },
    ] });
    const changed = changeReviewReviewersV1(review, { 'step-1-reviewer-1': { kind: 'engine', engineId: 'engine-c' } });

    expect(changed?.reviewers).toEqual([
      { kind: 'engine', engineId: 'engine-c', roleId: 'security', includeSessionTranscript: true },
      { kind: 'engine', engineId: 'engine-b', modelId: 'shared-model' },
    ]);
    expect(changed).not.toHaveProperty('modelId');
    expect(changeReviewReviewersV1(review, { 'step-2-reviewer-1': { kind: 'engine', engineId: 'engine-c' } })).toBeNull();
  });
});
