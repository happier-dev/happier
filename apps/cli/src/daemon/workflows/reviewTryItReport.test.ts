import { describe, expect, it } from 'vitest';

import { ReviewTryItReportV1Schema } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { joinReviewTryItReport, type ReviewTryItViewFacts } from './reviewTryItReport';

describe('Try it report', () => {
  it('joins only the step’s view, keeps recorder moments, and uses the host check', () => {
    const round = { reviewId: 'ledger-review', roundOrdinal: 2 };
    const address = { scenarioId: 'saved-filters', stepId: 'reload', targetId: 'phone', row: 'open', occurrence: 2, attempt: 3 };
    const { scenarioId, ...stepAddress } = address;
    const result = joinReviewTryItReport({
      round, reviewerId: 'tester-1', machineId: 'review-machine',
      tryIt: { app: { url: 'https://ledger.example.test' }, targets: [
        { targetId: 'phone', kind: 'browser', viewport: { width: 412, height: 839 } },
        { targetId: 'desktop', kind: 'browser', viewport: { width: 1920, height: 1080 } },
      ] },
      answer: { tryIt: { scenarios: [{ scenarioId, title: 'Saved filters', steps: [{
        ...stepAddress, title: 'Reload', verdict: 'passed',
        requestIds: ['phone-check', 'desktop-check', 'phone-check', 'lost-to-restart'],
      }] }], notCovered: [] }, findings: [
        { id: 'real', tryItStep: address }, { id: 'different-row', tryItStep: { ...address, row: 'paid' } },
      ] },
      views: new Map<string, ReviewTryItViewFacts>([
        ['phone', {
          viewport: { width: 390, height: 844 },
          actions: [{ requestId: 'phone-check', actionId: 'browser.automation.check', status: 'succeeded',
            check: { met: false, expected: 'Open invoices', observed: 'All invoices' } }],
          recordings: [{ recordingId: 'phone-film', coverage: 'partial', chapters: [{
            v: 1, chapterId: 'phone-check', startOffsetMs: 42, endOffsetMs: 50, status: 'succeeded',
            requesterClass: 'agent', actionKind: 'check', diagnosticsRefs: [],
          }] }],
        }],
        ['desktop', {
          actions: [{ requestId: 'desktop-check', actionId: 'browser.automation.check', status: 'succeeded',
            check: { met: true, expected: 'Open invoices', observed: 'Open invoices' } }], recordings: [],
        }],
      ]),
    });
    expect(ReviewTryItReportV1Schema.parse(result.tryIt)).toMatchObject({
      targets: [
        { targetId: 'phone', machineId: 'review-machine', viewport: { width: 390, height: 844 } },
        { targetId: 'desktop', machineId: 'review-machine' },
      ],
      steps: [{ ...address, verdict: 'failed', expected: 'Open invoices', observed: 'All invoices',
        actions: [{ requestId: 'phone-check' }], moments: [{ recordingId: 'phone-film', chapterId: 'phone-check' }],
        reason: expect.stringMatching(/desktop-check.*lost-to-restart/),
      }],
    });
    expect(result.tryIt.targets[1]).not.toHaveProperty('viewport');
    expect([...result.evidence]).toEqual([['real', { ...round, ...address, reviewerId: 'tester-1' }]]);
  });
});
