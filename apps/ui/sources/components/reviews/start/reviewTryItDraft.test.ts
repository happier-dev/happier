import { describe, expect, it } from 'vitest';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { compileReviewTryItStep, createReviewTryItStep, readReviewTesterSizes, setReviewTesterSizes } from './reviewTryItDraft';

const session = (sessionId: string): ReviewReviewerSelectionV1 => ({ kind: 'session', session: { serverId: 'home', sessionId } });
const step = (...ids: string[]) => ({ ...createReviewTryItStep(), reviewers: ids.map(session) });
const shown = { appUrl: 'http://localhost:5173/', instructions: 'Check the filters' };

describe('Try it draft', () => {
  it('has no step to start without a tester', () => {
    expect(compileReviewTryItStep(step(), shown)).toBeNull();
  });

  it('starts with the app the sheet shows until the person chooses another', () => {
    expect(compileReviewTryItStep(step('a'), shown)).toEqual({
      kind: 'try', instructions: 'Check the filters', reviewers: [session('a')],
      tryIt: { app: { url: 'http://localhost:5173/' }, targets: [{ targetId: 'laptop', kind: 'browser', viewport: { width: 1280, height: 800 } }] },
    });
    const chosen = { ...step('a'), instructions: ' Rename ', tryIt: { ...step('a').tryIt, app: { url: 'http://localhost:4000/' } } };
    expect(compileReviewTryItStep(chosen, shown)).toMatchObject({ instructions: 'Rename', tryIt: { app: { url: 'http://localhost:4000/' } } });
  });

  it('keeps each tester its own browser sizes', () => {
    const next = setReviewTesterSizes(step('a', 'b'), 0, ['tablet', 'phone']);
    expect(readReviewTesterSizes(next, 0)).toEqual(['phone', 'tablet']);
    expect(readReviewTesterSizes(next, 1)).toEqual(['laptop']);
    expect(compileReviewTryItStep(next, shown)).toMatchObject({
      reviewers: [{ targetIds: ['phone', 'tablet'] }, { targetIds: ['laptop'] }],
      tryIt: { targets: [{ targetId: 'phone' }, { targetId: 'tablet' }, { targetId: 'laptop' }] },
    });
    expect(setReviewTesterSizes(next, 1, [])).toBe(next);
  });

  it('starts only the sizes its remaining testers take', () => {
    const both = setReviewTesterSizes(step('a', 'b'), 0, ['phone']);
    const compiled = compileReviewTryItStep({ ...both, reviewers: both.reviewers.slice(0, 1) }, shown);
    expect(compiled).toMatchObject({ reviewers: [session('a')], tryIt: { targets: [{ targetId: 'phone' }] } });
    expect(compiled?.reviewers[0]).not.toHaveProperty('targetIds');
  });
});
