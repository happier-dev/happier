import { describe, expect, it } from 'vitest';

import { ReviewTryItReportV1Schema } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { collectReviewTryItViews, joinReviewTryItReport, type ReviewTryItViewFacts } from './reviewTryItReport';
import { renderWorkflowSessionStepInput } from './sessionStepExecutor';

const round = { reviewId: 'ledger-review', roundOrdinal: 2 };
const tryIt = { app: { url: 'https://ledger.example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' as const }] };
const reviewerId = 'tester-1';

it('reads the view named in the current invocation’s prompt and never reuses the retry’s earlier view', async () => {
  const promptParams: Parameters<typeof renderWorkflowSessionStepInput>[0] = { input: { text: 'Try Ledger.', values: [
    { kind: 'review_session.v1', reviewerId, tryIt },
    { reviewRound: round },
  ] }, result: { kind: 'text' } };
  const viewFromPrompt = (prompt: string) => JSON.parse(prompt.match(/Try only these targets[^\n]*: (\[.*\])/)![1]!)[0].viewId;
  const priorPrompt = renderWorkflowSessionStepInput({ ...promptParams, invocationRecordId: 'prior-invocation' });
  const priorView = viewFromPrompt(priorPrompt);
  const retryPrompt = renderWorkflowSessionStepInput({ ...promptParams, invocationRecordId: 'retry-invocation',
    input: { ...promptParams.input, renderedText: priorPrompt } });
  const retryView = viewFromPrompt(retryPrompt);
  const previousFact: ReviewTryItViewFacts = { actions: [{ requestId: 'prior-check', actionId: 'browser.automation.check',
    status: 'succeeded', check: { met: true, expected: 'Saved', observed: 'Saved' } }], recordings: [] };
  const request = { round, reviewerId, sessionId: 'same-conversation', tryIt, invocationRecordId: 'retry-invocation',
    read: async ({ viewId }: { viewId: string }) => {
      if (viewId === priorView) return previousFact;
      expect(viewId).toBe(retryView);
      return { actions: [], recordings: [] };
    } };
  const retryFacts = await collectReviewTryItViews(request);
  expect(retryView).not.toBe(priorView);
  expect(retryFacts.get('desktop')?.actions).toEqual([]);
});

describe('Try it report', () => {
  it('keeps safe check reasons and the tester’s words except for a protected check', () => {
    const { tryIt: report } = joinReviewTryItReport({
      round, reviewerId, machineId: 'review-machine', tryIt,
      answer: { tryIt: { scenarios: [{ scenarioId: 'form', title: 'Form',
        steps: ['missing', 'different', 'protected'].map(id => ({
          stepId: id, title: id, verdict: 'failed', targetId: 'desktop',
          requestIds: [id], expected: 'Tester expectation', observed: 'Tester observation',
        })) }], notCovered: [] }, findings: [] },
      views: new Map([['desktop', { actions: ([
        { requestId: 'missing', withheldOperand: { protection: 'unobserved' },
          check: { met: false, kind: 'value', reason: 'no matching element' } },
        { requestId: 'different', withheldOperand: { protection: 'unobserved' },
          check: { met: false, kind: 'value', reason: 'the value was different' } },
        { requestId: 'protected', withheldOperand: { protection: 'protected' },
          check: { met: false, kind: 'text', reason: 'protected element' } },
      ] as const).map(fact => ({ ...fact, actionId: 'browser.automation.check', status: 'succeeded' })), recordings: [] }]]),
    });
    expect.soft(report.steps).toMatchObject([
      { stepId: 'missing', expected: 'Tester expectation', observed: 'Tester observation', reason: 'no matching element' },
      { stepId: 'different', expected: 'Tester expectation', observed: 'Tester observation', reason: 'the value was different' },
      { stepId: 'protected', reason: 'protected element' },
    ]);
    const protectedStep = report.steps.find(step => step.stepId === 'protected');
    expect(protectedStep).toBeDefined();
    expect(protectedStep?.expected).toBeUndefined();
    expect(protectedStep?.observed).toBeUndefined();
  });

  it('only credits a uniquely claimed Check and preserves its other results and findings', () => {
    const address = { scenarioId: 'ledger', targetId: 'desktop' };
    const steps = [
      { stepId: 'duplicate', requestIds: ['single'] },
      { stepId: 'duplicate', requestIds: [], occurrence: 1, attempt: 1 },
      { stepId: 'shared-one', requestIds: ['shared'] },
      { stepId: 'shared-two', requestIds: ['shared'] },
      { stepId: 'repeated-in-view', requestIds: ['repeated'] },
      { stepId: 'multiple-checks', requestIds: ['failed', 'passed'] },
      { stepId: 'self-reported', requestIds: ['unknown'] },
      { stepId: 'checked', requestIds: ['independent'] },
    ];
    const findings = ['duplicate', 'shared-one', 'repeated-in-view', 'multiple-checks', 'checked']
      .map(stepId => ({ id: stepId, tryItStep: { ...address, stepId } }));
    const check = (requestId: string, met = true): ReviewTryItViewFacts['actions'][number] => ({
      requestId, actionId: 'browser.automation.check', status: 'succeeded',
      check: { met, expected: 'saved', observed: met ? 'saved' : 'missing' },
    });
    const { tryIt: report, evidence } = joinReviewTryItReport({
      round, reviewerId, machineId: 'review-machine', tryIt,
      answer: { tryIt: { scenarios: [{ scenarioId: address.scenarioId, title: 'Ledger', steps: steps.map(step => ({
        title: step.stepId, targetId: address.targetId, verdict: 'passed', ...step,
      })) }], notCovered: ['Second account'] },
      findings: [...findings, { id: 'repeated-finding', tryItStep: { ...address, stepId: 'checked' } },
        { id: 'repeated-finding' }] },
      views: new Map([['desktop', { actions: [check('single'), check('shared'),
        { requestId: 'repeated', actionId: 'browser.automation.check', status: 'succeeded', ambiguousRequestId: true },
        check('failed', false), check('passed'), check('independent', false)], recordings: [] }]]),
    });
    expect(ReviewTryItReportV1Schema.parse(report).steps.map(({ stepId, verdict, verification, actions }) => ({
      stepId, verdict, verification, actions: actions.map(action => action.requestId),
    }))).toEqual([
      { stepId: 'shared-one', verdict: 'could_not_do', verification: 'unavailable', actions: [] },
      { stepId: 'shared-two', verdict: 'could_not_do', verification: 'unavailable', actions: [] },
      { stepId: 'repeated-in-view', verdict: 'could_not_do', verification: 'unavailable', actions: [] },
      { stepId: 'multiple-checks', verdict: 'could_not_do', verification: 'unavailable', actions: [] },
      { stepId: 'self-reported', verdict: 'passed', verification: 'self_reported', actions: [] },
      { stepId: 'checked', verdict: 'failed', verification: 'checked', actions: ['independent'] },
    ]);
    expect(report.notCovered).toEqual(['Second account']);
    expect([...evidence.keys()]).toEqual(['checked']);
  });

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
          actions: [{ requestId: 'phone-check', actionId: 'browser.automation.check', status: 'succeeded', timelineEntryId: 'phone-event',
            check: { met: false, expected: 'Open invoices', observed: 'All invoices' } }],
          recordings: [{ recordingId: 'phone-film', coverage: 'partial', chapters: [{
            v: 1, chapterId: 'phone-event', startOffsetMs: 42, endOffsetMs: 50, status: 'succeeded',
            requesterClass: 'agent', actionKind: 'check', diagnosticsRefs: [],
          }, {
            v: 1, chapterId: 'phone-check', startOffsetMs: 51, endOffsetMs: 60, status: 'succeeded',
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
        actions: [{ requestId: 'phone-check' }], moments: [{ recordingId: 'phone-film', chapterId: 'phone-event' }],
        reason: expect.stringMatching(/desktop-check.*lost-to-restart/),
      }],
    });
    expect(result.tryIt.targets[1]).not.toHaveProperty('viewport');
    expect(result.tryIt.recordings[0]?.chapters.map(chapter => chapter.chapterId)).toEqual(['phone-event']);
    expect([...result.evidence]).toEqual([['real', { ...round, ...address, reviewerId: 'tester-1' }]]);
  });
});
