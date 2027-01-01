import { describe, expect, it } from 'vitest';

import {
  matchesAdmittedReviewVerificationAction,
  matchesAdmittedReviewVerificationSuggestion,
  ReviewVerificationScopeV1Schema,
  readReviewRunRequestV1,
} from './reviewRoundBindingV1.js';

describe('the admitted Review run binding', () => {
  it('binds a comparison start to exactly its named Review', () => {
    expect(readReviewRunRequestV1('review.tryIt.compare.start', { reviewId: 'review-1' })).toEqual({
      kind: 'start', discussionId: 'review-1',
    });
    expect(readReviewRunRequestV1('review.tryIt.compare.start', {})).toEqual({
      kind: 'start', discussionId: null,
    });
  });
});

describe('the admitted Browser verification scope', () => {
  const tryIt = {
    browserSessionId: 'repair-session',
    viewIds: ['first', 'second', 'anonymous'],
    profileIdsByView: { first: 'first-profile', second: 'second-profile' },
  };
  const open = {
    browserSessionId: 'repair-session', viewId: 'first', engineOverride: 'managed',
    profileId: 'first-profile', target: { kind: 'externalUrl', url: 'http://localhost:3000/page' },
  };

  it('requires a Review or a scoped Browser attempt, and keeps suggestion authority with the Review', () => {
    expect(ReviewVerificationScopeV1Schema.safeParse({ verify: true }).success).toBe(false);
    expect(ReviewVerificationScopeV1Schema.safeParse({ verify: true, tryIt, commentIds: ['finding'] }).success).toBe(false);
    const repair = ReviewVerificationScopeV1Schema.parse({ verify: true, tryIt });
    const suggestion = { disposition: 'suggest_fix' };
    expect(matchesAdmittedReviewVerificationSuggestion(repair, 'reviews.comments.setDisposition', suggestion)).toBe(false);
    const review = ReviewVerificationScopeV1Schema.parse({ verify: true, reviewId: 'review' });
    expect(matchesAdmittedReviewVerificationSuggestion(review, 'reviews.comments.setDisposition', {
      ...suggestion, reviewId: 'review',
    })).toBe(true);
  });

  it('only lets the repair open HTTP pages with the assigned view and profile', () => {
    const repair = ReviewVerificationScopeV1Schema.parse({ verify: true, tryIt });
    const allowsOpen = (input: unknown) => matchesAdmittedReviewVerificationAction(repair, 'browser.view.open', input);
    expect(allowsOpen(open)).toBe(true);
    expect(allowsOpen({ ...open, viewId: 'second', profileId: 'second-profile' })).toBe(true);
    expect(allowsOpen({ ...open, viewId: 'anonymous', profileId: undefined })).toBe(true);
    for (const change of [
      { profileId: 'second-profile' }, { profileId: undefined }, { viewId: 'anonymous' }, { viewId: 'another' },
      { browserSessionId: 'different' }, { viewerId: 'viewer' }, { openerViewId: 'opener' },
      { target: { kind: 'externalUrl', url: 'file:///tmp/page' } }, { currentUrl: 'data:text/plain,page' },
    ]) {
      expect(allowsOpen({ ...open, ...change })).toBe(false);
    }
    const review = ReviewVerificationScopeV1Schema.parse({ verify: true, reviewId: 'review',
      tryIt: { browserSessionId: 'repair-session', viewIds: ['first'], origin: 'https://review.example', profileId: 'first-profile' } });
    expect(matchesAdmittedReviewVerificationAction(review, 'browser.view.open', open)).toBe(false);
    expect(matchesAdmittedReviewVerificationAction(review, 'browser.view.open', {
      ...open, target: { ...open.target, url: 'https://review.example/page' },
    })).toBe(true);
  });
});
