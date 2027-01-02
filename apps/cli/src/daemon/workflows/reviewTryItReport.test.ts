import { describe, expect, it, onTestFinished } from 'vitest';

import { readReviewTryItMomentV1, projectReviewTryItFeaturesV1, ReviewTryItReportV1Schema } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { createBrowserAutomationDaemonService } from '@/daemon/browser/automation/service';
import { prepareReviewRoundV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { captureWorkflowDefinitionV1 } from '@happier-dev/protocol/actions/executor/workflowDefinitionCapture';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';

import { collectReviewTryItViews, joinReviewTryItReport, type ReviewTryItViewFacts } from './reviewTryItReport';
import { readAssistantTurnOutcomeAfterCurrentUserTurn, resultFromAssistantTurnOutcome } from '@happier-dev/session-core/transcript';
import { classifyWorkflowSessionInputResult } from './stepExecution';
import { projectWorkflowSessionReviewResult } from './reviewSessionStep';
import { renderWorkflowSessionStepInput } from './sessionStepExecutor';

const round = { reviewId: 'ledger-review', roundOrdinal: 2 };
const tryIt = { app: { url: 'https://ledger.example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' as const }] };
const reviewerId = 'tester-1';

it('keeps one report action per protected entry instead of one per printable key', () => {
  const requestIds = ['first-key', 'second-key', 'other-field'];
  const actions = requestIds.map((requestId, index) => ({
    requestId, actionId: 'browser.automation.press' as const, status: 'succeeded' as const,
    withheldOperand: { protection: 'protected' as const, locator: index === 2 ? '#backup' : '#password' },
  }));
  const { tryIt: report } = joinReviewTryItReport({ round, reviewerId, tryIt,
    answer: { tryIt: { notCovered: [], scenarios: [{ scenarioId: 'signin', title: 'Sign in', steps: [{
      stepId: 'enter', targetId: 'desktop', title: 'Enter credentials', verdict: 'passed', requestIds,
    }] }] } },
    views: new Map([['desktop', { actions, recordings: [] }]]) });
  expect(report.steps[0]?.actions).toEqual([actions[0], actions[2]]);
});

it.each([
  ['nothing in it', [], ['Checkout']],
  ['a gap in it', ['Dark mode', ' '], ['Checkout', 'Dark mode']],
])('keeps the whole report when a tester adds fields nobody asked for, %s', (_name, besideScenario, notCovered) => {
  const step = { targetId: 'desktop', requestIds: [] as string[] };
  const answer = (verdict: string) => ({
    findings: [{ id: 'F1', tryItStep: { scenarioId: 'save-filter', stepId: 'after-reload', targetId: 'desktop', title: 'Check Paid' } }],
    tryIt: { notCovered: ['Checkout'], scenarios: [{ scenarioId: 'save-filter', title: 'Keep the filter', notCovered: besideScenario, steps: [
      { ...step, stepId: 'save', title: 'Press Save filter', verdict: 'passed', requestIds: ['save-1'] },
      { ...step, stepId: 'after-reload', title: 'Check Paid', verdict, expected: 'paid', observed: 'All', requestIds: ['check-1'], note: 'again' },
    ] }] },
  });
  const views: ReadonlyMap<string, ReviewTryItViewFacts> = new Map([['desktop', { recordings: [], actions: [
    { requestId: 'save-1', actionId: 'browser.automation.click', status: 'succeeded' },
    { requestId: 'check-1', actionId: 'browser.automation.check', status: 'succeeded', check: { met: false, expected: 'paid', observed: 'All' } },
  ] }]]);
  const { tryIt: report, evidence } = joinReviewTryItReport({ round, reviewerId, tryIt, views, answer: answer('failed') });
  expect(report.steps.map(({ stepId, verdict }) => [stepId, verdict])).toEqual([['save', 'passed'], ['after-reload', 'failed']]);
  expect(report.notCovered).toEqual(notCovered);
  expect(evidence.get('F1')).toMatchObject({ scenarioId: 'save-filter', stepId: 'after-reload' });
  // A verdict we don't know may mean anything, so it never reads as one of ours.
  expect(joinReviewTryItReport({ round, reviewerId, tryIt, views, answer: answer('mostly') }).tryIt.steps).toEqual([]);
});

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

it('retains the chosen feature in the terminal receipt and reopened Review on an early failure', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const { reviewRound } = await records.start({ reviewId: round.reviewId, title: 'Review', subjectKind: 'repository',
    sourceKind: 'workflow', reviewerIds: [reviewerId], startedAt: 1 });
  const result = projectWorkflowSessionReviewResult({ input: { values: [
    { reviewRound },
    { kind: 'review_session.v1', reviewerId, tryIt: { ...tryIt, chosenFeatures: [
      { name: 'basket', title: 'Basket', reason: 'Uses price' },
    ] } },
  ] } }, { kind: 'failed', code: 'invalid_output' });
  expect(result.kind).toBe('completed');
  if (result.kind !== 'completed') throw new Error('Review receipt missing');
  const outcome = (result.result as { perEngineOutcome: Array<{ key: string; outcome: 'failed'; errorCode: string }> }).perEngineOutcome[0]!;
  await records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 2, runs: [], reviewerOutcomes: [outcome] });
  const record = await records.read(reviewRound.reviewId);
  expect(record?.rounds[0]?.reviewerOutcomes?.[0]?.tryIt).toMatchObject({
    scenarios: [{ scenarioId: 'basket', title: 'Basket', reason: 'Uses price' }], steps: [],
  });
});

it.each(['receipt', 'receipt.md'])('keeps the automatic selection %s as the same feature after an early failure', async name => {
  const values: Parameters<typeof projectWorkflowSessionReviewResult>[0]['input']['values'] = [{ reviewRound: round }, { kind: 'review_session.v1', reviewerId, tryIt, chooseFeatures: true }];
  const selection = (name: string) => JSON.stringify({ chosenFeatures: [{ name, title: 'Receipt', reason: 'Shows price' }] });
  const row = (seq: number, runtimeTurnId: string, text: string) => ({
    id: 'answer-' + seq, seq, content: { t: 'plain' as const, v: {
      role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'text', text } }, meta: { runtimeTurnId },
    } },
  });
  const rows = [row(2, 'other-turn', selection('wrong.md')), row(3, 'accepted-turn', selection(name)),
    row(4, 'accepted-turn', 'The browser is unavailable.')];
  const outcome = await readAssistantTurnOutcomeAfterCurrentUserTurn({
    localId: 'input', materializedSeq: 1, acceptedTurnId: 'accepted-turn',
    hostTurn: { turnId: 'accepted-turn', status: 'failed', startedAt: 1, updatedAt: 5, terminalAt: 5,
      workflowInvocation: { runId: 'workflow', invocationRecordId: 'invocation' },
      transcriptAnchors: { startUserMessageSeq: 1, endSeqInclusive: 5 } },
    transcript: { openContent: content => content.t === 'plain' ? content.v : null,
      readPage: async ({ afterSeq }) => rows.filter(row => row.seq > afterSeq) },
  });
  expect(outcome.kind).toBe('failed');
  if (outcome.kind !== 'failed') throw new Error('Failure missing');
  expect(resultFromAssistantTurnOutcome(outcome, { serverId: 'home', sessionId: 'tester' })).toEqual({
    kind: 'failed', message: 'Current turn failed',
  });
  const observation = classifyWorkflowSessionInputResult(outcome);
  if (observation.kind !== 'failed') throw new Error('Failure missing');
  const result = projectWorkflowSessionReviewResult({ input: { values } }, observation,
    observation.firstAssistantText);
  expect(result).toMatchObject({ kind: 'completed', result: { perEngineOutcome: [{ outcome: 'failed', tryIt: {
    scenarios: [{ scenarioId: 'receipt', title: 'Receipt', reason: 'Shows price' }], steps: [],
  } }] } });
});

it('carries chosen features into a failed-only round even if every prior step is retried', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const workflowRunId = '93b93f67-8387-490a-87e0-53bee0638454';
  const start = { reviewId: round.reviewId, title: 'Review', subjectKind: 'repository' as const,
    sourceKind: 'workflow' as const, reviewerIds: [reviewerId], tryItReviewerIds: [reviewerId], startedAt: 1 };
  const { reviewRound } = await records.start(start);
  const chosenFeatures = [{ name: 'basket', title: 'Basket', reason: 'Uses price' },
    { name: 'receipt', title: 'Receipt', reason: 'Shows price' }];
  const answer = (verdict: string) => ({ tryIt: { notCovered: [], scenarios: [
    { scenarioId: 'basket', title: 'Basket', steps: [{ stepId: 'open', targetId: 'desktop', title: 'Open', verdict, requestIds: [] }] },
  ] } });
  const previous = joinReviewTryItReport({ round: reviewRound, reviewerId, tryIt: { ...tryIt, chosenFeatures },
    answer: answer('failed'), views: new Map() }).tryIt;
  await records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [{ kind: 'workflow', runId: workflowRunId }],
    reviewerOutcomes: [{ key: reviewerId, outcome: 'completed', tryIt: previous }] });
  const retry = await records.start({ ...start, startedAt: 3, newRound: true, retryFailedTryIt: true, replayWorkflowRunId: workflowRunId });
  const current = joinReviewTryItReport({ round: retry.reviewRound, reviewerId, tryIt,
    retry: retry.tryItRetry?.[reviewerId], answer: answer('passed'), views: new Map() }).tryIt;
  await records.settle({ ...retry.reviewRound, outcome: 'completed', finishedAt: 4, runs: [],
    reviewerOutcomes: [{ key: reviewerId, outcome: 'completed', tryIt: current }] });
  const record = await records.read(reviewRound.reviewId);
  expect(record?.rounds[1]?.reviewerOutcomes?.[0]?.tryIt).toMatchObject({
    scenarios: chosenFeatures.map(({ name, title, reason }) => ({ scenarioId: name, title, reason })),
    steps: [{ scenarioId: 'basket', verdict: 'passed' }],
  });
});

it('starts Failed only for an unreached feature even when every tried step passed', async () => {
  const reviewRecords = createInMemoryReviewRecordPortV1();
  const workflowRunId = '93b93f67-8387-490a-87e0-53bee0638454';
  const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Try the app.', reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'tester' } }], steps: [{ kind: 'try', instructions: 'Try the app.',
    reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'tester' } }], tryIt }] });
  const reviewerId = 'step-1-reviewer-1';
  const { reviewRound } = await prepareReviewRoundV1({ reviewInput, reviewStart: { reviewId: round.reviewId,
    title: 'Review', subjectKind: 'repository', sourceKind: 'workflow', reviewerIds: [reviewerId] } },
  { reviewRecords, startedAt: 1, captureComparison: async () => { throw new Error('No comparison for this Review'); } });
  // A report read back from the ordinary artifact, independently of selection input parsing.
  const prior = ReviewTryItReportV1Schema.parse({ v: 1, targets: tryIt.targets, recordings: [], notCovered: [],
    scenarios: [{ scenarioId: 'basket', title: 'Basket', reason: 'Uses price' },
      { scenarioId: 'receipt', title: 'Receipt', reason: 'Shows price' }],
    steps: [{ scenarioId: 'basket', targetId: 'desktop', stepId: 'open', occurrence: 1, attempt: 1,
      title: 'Open basket', verdict: 'passed', verification: 'checked', actions: [], moments: [] }] });
  await reviewRecords.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [{ kind: 'workflow', runId: workflowRunId }],
    reviewerOutcomes: [{ key: reviewerId, outcome: 'completed', tryIt: prior }] });
  const second = await prepareReviewRoundV1({ reviewInput, reviewRound, previousRoundContext: { tryItScope: 'failed_only', runId: workflowRunId } },
    { reviewRecords, startedAt: 3, captureComparison: async () => { throw new Error('No comparison for this Review'); } });
  expect(second.tryItRetry?.[reviewerId]).toEqual([
    expect.objectContaining({ scenarioId: 'receipt', targetId: 'desktop', title: 'Receipt', steps: [] }),
  ]);
  const result = joinReviewTryItReport({ round: second.reviewRound, reviewerId, tryIt, retry: second.tryItRetry?.[reviewerId],
    answer: { tryIt: { notCovered: [], scenarios: [
      { scenarioId: 'receipt', title: 'Receipt', steps: [{ stepId: 'print', targetId: 'desktop', title: 'Print receipt', verdict: 'passed', requestIds: [] }] },
      { scenarioId: 'basket', title: 'Basket', steps: [{ stepId: 'reopen', targetId: 'desktop', title: 'Reopen basket', verdict: 'failed', requestIds: [] }] },
    ] } }, views: new Map() }).tryIt;
  expect(result.steps.map(step => step.stepId)).toEqual(['print']);
  await reviewRecords.settle({ ...second.reviewRound, outcome: 'completed', finishedAt: 4, runs: [],
    reviewerOutcomes: [{ key: reviewerId, outcome: 'completed', tryIt: result }] });
  const reopened = await reviewRecords.read(round.reviewId);
  expect(reopened?.rounds[1]?.reviewerOutcomes?.[0]?.tryIt).toMatchObject({
    scenarios: prior.scenarios,
    steps: [{ stepId: 'open', verdict: 'passed', carriedFrom: { roundOrdinal: 1 } }, { stepId: 'print', verdict: 'passed' }],
  });
});

// The calls and the answer of a real tester (Muse Spark), which sends an Action's input as JSON text.
it('turns the recorded steps of a real tester into a test that needs no decision', async () => {
  const sessionId = 'tester-session';
  const invocationRecordId = 'invocation';
  const records = createInMemoryReviewRecordPortV1();
  const { reviewRound } = await records.start({ reviewId: round.reviewId, title: 'Review', subjectKind: 'repository',
    sourceKind: 'workflow', reviewerIds: [reviewerId], startedAt: 1 });
  const viewId = reviewTryItViewIdV1(reviewRound, reviewerId, 'desktop', invocationRecordId);
  const calls = ([
    ['sel-paid', 'select', { locator: '#invoice-status', value: 'paid' }],
    ['tap-save', 'tap', { locator: '#save-filter' }],
    ['snap3', 'snapshot', undefined],
    ['nav-reload', 'navigate', { kind: 'url', url: 'http://127.0.0.1:39430/' }],
    ['check-filter', 'check', { locator: '#summary', expect: { kind: 'text', match: 'contains', value: 'paid' } }],
  ] as const).map(([automationRequestId, actionKind, payload]) => ({ v: 1, automationRequestId, browserSessionId: sessionId, viewId,
    navigationGeneration: 0, requestedBy: 'agent', requesterRef: { kind: 'session', id: sessionId }, actionKind, timeoutMs: 30_000,
    ...(payload ? { payload } : {}) }));
  const service = createBrowserAutomationDaemonService({ adapter: { adapterKind: 'chromiumSidecar',
    execute: async call => ({ status: 'succeeded', fidelity: 'cdp', trustedInput: true, resultSummary: call.actionKind === 'check'
      ? { check: { met: false, expected: 'paid', observed: 'All invoice statuses' } } : {} }) } });
  onTestFinished(() => service.dispose());
  for (const call of calls) {
    expect(await service.execute(BrowserAutomationActionRequestV1Schema.parse(call), { callerSessionId: sessionId },
      `browser.automation.${call.actionKind}`)).toMatchObject({ status: 'succeeded' });
  }
  const { tryIt: report } = joinReviewTryItReport({ round: reviewRound, reviewerId, machineId: 'machine', tryIt,
    answer: { findings: [], tryIt: { notCovered: [], scenarios: [{ scenarioId: 'filter', title: 'Saved filter survives a reload', steps: [
      { stepId: 'select-paid', targetId: 'desktop', title: 'Select Paid', verdict: 'passed', requestIds: ['sel-paid'] },
      { stepId: 'save-filter', targetId: 'desktop', title: 'Click Save filter', verdict: 'passed', requestIds: ['tap-save', 'snap3'] },
      { stepId: 'reload', targetId: 'desktop', title: 'Reload', verdict: 'failed', requestIds: ['nav-reload', 'check-filter'] },
    ] }] } },
    views: new Map([['desktop', { actions: service.readReviewActions({ browserSessionId: sessionId, viewId }), recordings: [] }]]) });
  expect(JSON.stringify(report.steps[0])).not.toContain('"paid"');

  await records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [], reviewerOutcomes: [{ key: reviewerId,
    outcome: 'completed', materialization: { kind: 'complete' },
    tryIt: { ...report, sourceTurn: { sessionId, invocationRecordId, startSeqInclusive: 1, endSeqInclusive: calls.length } } }] });
  const captured = await captureWorkflowDefinitionV1({ kind: 'review', ...reviewRound,
    reviewerId, scenarios: [{ scenarioId: 'filter', targetId: 'desktop', attempt: 1 }] },
  { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' }, { reviewRecords: () => records },
  async () => { throw new Error('Unexpected borrowed Review read'); },
  async actionId => ({ ok: true, result: actionId === 'session.status.get' ? { session: { id: sessionId, archivedAt: null } } : {
    ok: true, sessionId, hasMore: false, nextCursor: null,
    diagnostics: { rawRowsScanned: calls.length, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 },
    items: calls.map((call, index) => ({ id: String(index), seq: index + 1, createdAt: index, semanticRole: 'tool', role: 'tool', kind: 'tool_call',
      raw: { role: 'agent', content: { type: 'acp', data: { type: 'tool-call', callId: call.automationRequestId, name: 'mcp__happier__action_execute',
        input: { actionId: `browser.automation.${call.actionKind}`, input: JSON.stringify(call) } } } } })),
  } }));
  expect(captured).toMatchObject({ drafts: [{ unresolved: [],
    proposedOperands: [{ stepId: 'select-paid', requestId: 'sel-paid', value: 'paid' }] }] });
});

describe('Try it report', () => {
  it('keeps every chosen feature by exact feature name across targets, even without steps', () => {
    const targets = [...tryIt.targets, { targetId: 'phone', kind: 'browser' as const }];
    const chosenFeatures = [
      { name: 'basket', title: 'Basket', reason: 'Uses price' },
      { name: 'receipt', title: 'Receipt', reason: 'Prints the price' },
      { name: 'export', title: 'Export', reason: 'Includes the price' },
    ];
    const step = (targetId: string) => ({ stepId: 'open', targetId, title: 'Open', verdict: 'passed', requestIds: [] });
    const answer = { tryIt: { notCovered: [], scenarios: [
      { scenarioId: 'basket', title: 'Basket', steps: targets.map(({ targetId }) => step(targetId)) },
      { scenarioId: 'bskt', title: 'Receipt', steps: [step('phone')] },
      { scenarioId: 'export', title: 'Export', steps: [step('desktop')] },
    ] } };
    const { tryIt: report } = joinReviewTryItReport({ round, reviewerId, tryIt: { ...tryIt, targets, chosenFeatures },
      answer, views: new Map() });
    const reopened = ReviewTryItReportV1Schema.parse(JSON.parse(JSON.stringify(report)));
    expect(reopened.scenarios).toEqual(chosenFeatures.map(({ name, title, reason }) => ({ scenarioId: name, title, reason })));
    expect(reopened.steps.map(({ scenarioId, targetId }) => [scenarioId, targetId])).toEqual([
      ['basket', 'desktop'], ['basket', 'phone'], ['export', 'desktop'],
    ]);
    expect(projectReviewTryItFeaturesV1([reopened])).toEqual([
      { scenarioId: 'basket', title: 'Basket', reason: 'Uses price', reached: true, reachedTargets: targets, notReachedTargets: [] },
      { scenarioId: 'receipt', title: 'Receipt', reason: 'Prints the price', reached: false, reachedTargets: [], notReachedTargets: targets },
      { scenarioId: 'export', title: 'Export', reason: 'Includes the price', reached: true,
        reachedTargets: [targets[0]], notReachedTargets: [targets[1]] },
    ]);
  });

  it('keeps an expectation added during a retry beside the retried ones', () => {
    const added = { scenarioId: 'added-one', title: 'Works offline' };
    const { tryIt: report } = joinReviewTryItReport({ round, reviewerId, tryIt, views: new Map(), added: [added],
      retry: [{ scenarioId: 'rename', targetId: 'desktop', title: 'Rename', steps: [{ stepId: 'r1', occurrence: 1, title: 'Rename it' }] }],
      answer: { tryIt: { notCovered: [], scenarios: ['rename', 'added-one', 'invented'].map(scenarioId => ({ scenarioId, title: scenarioId,
        steps: [{ stepId: scenarioId === 'rename' ? 'r1' : 's1', targetId: 'desktop', title: 'Step', verdict: 'passed', requestIds: [] }] })) } } });
    expect(report.scenarios).toEqual([{ scenarioId: 'rename', title: 'Rename' }, added]);
    expect(report.steps.map(step => [step.scenarioId, step.verdict])).toEqual([['rename', 'passed'], ['added-one', 'passed']]);
  });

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

  it.each([
    { scenario: 'every check failed', claimed: 'failed', met: [false, false], verdict: 'failed', observed: 'seen 0', actions: ['reload', 'check-0', 'check-1'] },
    { scenario: 'one failed and one only confirmed what the page shows instead', claimed: 'failed', met: [true, false], verdict: 'failed', observed: 'seen 1', actions: ['reload', 'check-1'] },
    { scenario: 'every check passed', claimed: 'passed', met: [true, true], verdict: 'passed', observed: 'seen 1', actions: ['reload', 'check-0', 'check-1'] },
    { scenario: 'every check failed although the tester says it passed', claimed: 'passed', met: [false, false], verdict: 'failed', observed: 'seen 0', actions: ['reload', 'check-0', 'check-1'] },
  ])('decides a step by several checks when $scenario', ({ claimed, met, verdict, observed, actions }) => {
    const { tryIt: report, evidence } = joinReviewTryItReport({ round, reviewerId, machineId: 'machine', tryIt,
      views: new Map([['desktop', { actions: [{ requestId: 'reload', actionId: 'browser.automation.reload', status: 'succeeded' },
        ...met.map((value, index) => ({ requestId: `check-${index}`, actionId: 'browser.automation.check' as const, status: 'succeeded' as const,
          check: { met: value, expected: `wanted ${index}`, observed: `seen ${index}` } }))], recordings: [] }]]),
      answer: { findings: [{ id: 'lost', tryItStep: { scenarioId: 'filter', stepId: 'reload', targetId: 'desktop' } }],
        tryIt: { notCovered: [], scenarios: [{ scenarioId: 'filter', title: 'Saved filter survives a reload', steps: [
          { stepId: 'reload', targetId: 'desktop', title: 'Reload', verdict: claimed, requestIds: ['reload', 'check-0', 'check-1'] }] }] } } });
    expect(ReviewTryItReportV1Schema.parse(report).steps).toMatchObject([{ verdict, verification: 'checked', observed }]);
    expect(report.steps[0]?.actions.map(action => action.requestId)).toEqual(actions);
    expect(evidence.get('lost')).toMatchObject({ stepId: 'reload' });
  });

  it('keeps a failed step and its finding when another expectation cites the same look at the page', () => {
    const { tryIt: report, evidence } = joinReviewTryItReport({ round, reviewerId, machineId: 'machine', tryIt, views: new Map([['desktop', {
      actions: [{ requestId: 'reload-page', actionId: 'browser.automation.reload', status: 'succeeded', timelineEntryId: 'reloaded' },
        { requestId: 'snap-after-reload', actionId: 'browser.automation.snapshot', status: 'succeeded' }],
      recordings: [{ recordingId: 'film', chapters: [{ chapterId: 'reloaded', startMs: 1, endMs: 2 }] }] } as unknown as ReviewTryItViewFacts]]),
      answer: { findings: [{ id: 'lost', tryItStep: { scenarioId: 'filter', stepId: 'reload', targetId: 'desktop' } }], tryIt: { notCovered: [], scenarios: [
        { scenarioId: 'filter', title: 'Saved filter survives a reload', steps: [
          { stepId: 'reload', targetId: 'desktop', title: 'Reload', verdict: 'failed', requestIds: ['reload-page', 'snap-after-reload'] }] },
        { scenarioId: 'add', title: 'The page shows Add invoice', steps: [
          { stepId: 'see-add', targetId: 'desktop', title: 'Add invoice is there', verdict: 'passed', requestIds: ['snap-after-reload'] }] },
      ] } } });
    expect(report.steps).toMatchObject([
      { stepId: 'reload', verdict: 'failed', moments: [{ recordingId: 'film', chapterId: 'reloaded' }] },
      { stepId: 'see-add', verdict: 'passed' },
    ]);
    expect(evidence.get('lost')).toMatchObject({ scenarioId: 'filter', stepId: 'reload' });
  });

  it.each(['semanticSnapshot', 'queryElements'] as const)('lets several expectations cite one %s', kind => {
    const step = (stepId: string) => ({ stepId, targetId: 'desktop', title: stepId, verdict: 'failed', requestIds: ['after-reload'] });
    const { tryIt: report } = joinReviewTryItReport({ round, reviewerId, machineId: 'machine', tryIt,
      views: new Map([['desktop', { actions: [{ requestId: 'after-reload', actionId: `browser.automation.${kind}`, status: 'succeeded' }], recordings: [] }]]),
      answer: { findings: [], tryIt: { notCovered: [], scenarios: [{ scenarioId: 'filter', title: 'Saved filter survives a reload', steps: [step('text'), step('row')] }] } } });
    expect(report.steps.map(({ verdict }) => verdict)).toEqual(['failed', 'failed']);
  });

  it('reads an empty row as no row, in a step and in the finding about it', () => {
    const address = { stepId: 'reload', targetId: 'desktop', row: '' };
    const { evidence, tryIt: report } = joinReviewTryItReport({ round, reviewerId, machineId: 'machine', tryIt,
      views: new Map([['desktop', { actions: [{ requestId: 'after-reload', actionId: 'browser.automation.snapshot', status: 'succeeded' }], recordings: [] }]]),
      answer: { findings: [{ id: 'lost', tryItStep: { scenarioId: 'filter', ...address } }], tryIt: { notCovered: [], scenarios: [{ scenarioId: 'filter',
        title: 'Saved filter survives a reload', steps: [{ ...address, title: 'Reload', verdict: 'failed', requestIds: ['after-reload'] }] }] } } });
    expect(ReviewTryItReportV1Schema.parse(report).steps).toMatchObject([{ stepId: 'reload', verdict: 'failed' }]);
    expect(evidence.get('lost')).toEqual({ ...round, reviewerId, scenarioId: 'filter', stepId: 'reload', targetId: 'desktop', occurrence: 1, attempt: 1 });
  });

  it('links a finding to the step that holds the request it names as proof', () => {
    const check = (requestId: string): ReviewTryItViewFacts['actions'][number] => ({ requestId, actionId: 'browser.automation.check',
      status: 'succeeded', check: { met: false, expected: 'saved', observed: 'missing' } });
    const step = (stepId: string, requestIds: string[]) => ({ stepId, targetId: 'desktop', title: stepId, verdict: 'failed', requestIds });
    const { evidence } = joinReviewTryItReport({ round, reviewerId, machineId: 'machine', tryIt,
      views: new Map([['desktop', { actions: [check('after-reload'), check('shared')], recordings: [] }]]),
      answer: { findings: [
        { id: 'named', test: { kind: 'test', testResultRef: 'after-reload' } },
        { id: 'shared', test: { kind: 'test', testResultRef: 'shared' } },
        { id: 'unknown', test: { kind: 'test', testResultRef: 'unit-tests' } },
        { id: 'wrong-step', tryItStep: { stepId: 'reload' }, test: { kind: 'test', testResultRef: 'after-reload' } },
      ], tryIt: { notCovered: [], scenarios: [{ scenarioId: 'filter', title: 'Saved filter survives a reload', steps: [
        step('reload', ['after-reload']), step('one', ['shared']), step('two', ['shared'])] }] } } });
    expect([...evidence.keys()]).toEqual(['named']);
    expect(evidence.get('named')).toMatchObject({ scenarioId: 'filter', stepId: 'reload', targetId: 'desktop' });
  });

  it.each([
    { met: [false, true], shown: 'first-check' },
    { met: [true, true], shown: 'second-check' },
  ])('shows each occurrence at the check that decided it, not at what the tester did afterwards ($shown)', ({ met, shown }) => {
    const done = (requestId: string, kind: 'check' | 'tap', check?: boolean) => ({ requestId, actionId: `browser.automation.${kind}` as const, status: 'succeeded' as const,
      timelineEntryId: requestId, ...(check === undefined ? {} : { check: { met: check, expected: 'Saved', observed: check ? 'Saved' : 'Not saved' } }) });
    const ids = ['first-check', 'second-check', 'tap'];
    const named = (occurrence: number) => ids.map(id => `${id}-${occurrence}`);
    const { tryIt } = joinReviewTryItReport({ round: { reviewId: 'r', roundOrdinal: 1 }, reviewerId: 'qa',
      tryIt: { app: { url: 'https://ledger.example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }] },
      answer: { tryIt: { scenarios: [{ scenarioId: 'save', title: 'Save', steps: [1, 2].map(occurrence => ({ stepId: 'save', targetId: 'desktop', occurrence,
        title: 'Save', verdict: met.includes(false) ? 'failed' : 'passed', requestIds: named(occurrence) })) }], notCovered: [] }, findings: [] },
      views: new Map<string, ReviewTryItViewFacts>([['desktop', {
        actions: [1, 2].flatMap(occurrence => named(occurrence).map((id, index) => done(id, index === 2 ? 'tap' : 'check', met[index]))),
        recordings: [{ recordingId: 'film', coverage: 'complete', chapters: [1, 2].flatMap(named).map((chapterId, index) => ({ v: 1, chapterId,
          startOffsetMs: index * 10, endOffsetMs: index * 10 + 5, status: 'succeeded', requesterClass: 'agent', actionKind: 'check', diagnosticsRefs: [] })) }] }]]) });
    expect(tryIt.steps.map(step => [step.occurrence, step.decidingChapterId, step.moments.length])).toEqual([[1, `${shown}-1`, 3], [2, `${shown}-2`, 3]]);
  });

  it.each([
    { case: 'missing', films: [['tap', 'other-check']], linked: [['film-0', 'tap']], still: null },
    { case: 'recorded twice within a film', films: [['tap', 'other-check', 'check', 'check']], linked: [['film-0', 'tap']], still: null },
    { case: 'recorded in two films', films: [['tap', 'check'], ['check']], still: null },
    { case: 'only in the earlier of two films', films: [['tap', 'check'], ['tap', 'other-check']], still: 15 },
    { case: 'only in a film that was lost', films: [['tap', 'check'], ['tap', 'other-check']], lost: 0, still: null },
  ])('resolves the picture and time when the deciding check is $case', ({ films, linked, still, lost }) => {
    const action = (requestId: string, kind: 'check' | 'tap', met?: boolean) => ({ requestId, actionId: `browser.automation.${kind}` as const, status: 'succeeded' as const,
      timelineEntryId: requestId, ...(met === undefined ? {} : { check: { met, expected: 'Paid', observed: met ? 'Paid' : 'All' } }) });
    const { tryIt } = joinReviewTryItReport({ round: { reviewId: 'r', roundOrdinal: 1 }, reviewerId: 'qa',
      tryIt: { app: { url: 'https://ledger.example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }] },
      answer: { tryIt: { scenarios: [{ scenarioId: 'filter', title: 'Filter', steps: [{ stepId: 'reload', targetId: 'desktop', title: 'Reload',
        verdict: 'failed', requestIds: ['tap', 'other-check', 'check'] }] }], notCovered: [] }, findings: [] },
      views: new Map<string, ReviewTryItViewFacts>([['desktop', {
        actions: [action('tap', 'tap'), action('other-check', 'check', true), action('check', 'check', false)],
        recordings: films.map((ids, film) => ({ recordingId: `film-${film}`, coverage: 'complete' as const,
          ...(film === lost ? {} : { mediaRef: { mediaKind: 'video' as const, mediaId: `media-${film}` } as never }),
          chapters: ids.map((chapterId, index) => ({ v: 1 as const, chapterId, startOffsetMs: index * 10, endOffsetMs: index * 10 + 5, status: 'succeeded' as const,
            requesterClass: 'agent' as const, actionKind: chapterId === 'tap' ? 'tap' as const : 'check' as const, diagnosticsRefs: [] })) })) }]]) });
    const step = tryIt.steps[0]!;
    expect(step).toMatchObject({ verification: 'checked', decidingChapterId: 'check' });
    if (linked) expect(step.moments.map(moment => [moment.recordingId, moment.chapterId])).toEqual(linked);
    const moment = readReviewTryItMomentV1(tryIt, step);
    if (still === null) expect(moment).toBeNull();
    else expect(moment).toMatchObject({ recording: { recordingId: 'film-0' }, atMs: still, stillAtMs: still });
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
