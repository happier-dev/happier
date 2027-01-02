import { describe, expect, it } from 'vitest';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '../actions/actionIdsBrowser.js';
import { BrowserAutomationActionRequestV1Schema } from '../browser/automation/v1.js';
import { ReviewTryItReportV1Schema, type ReviewTryItStepResultV1 } from '../reviews/reviewTryItV1.js';
import { WorkflowReviewCaptureResultV1Schema } from './workflowDiscussionCaptureV1.js';
import { captureWorkflowReviewV1 } from './workflowReviewCaptureV1.js';

import { resolveWorkflowRunStartInputsV1 } from './workflowStartPreparationV1.js';

const scenario = { scenarioId: 'ledger', targetId: 'desktop', attempt: 1 };
const expected = 'The saved filter survives a reload';

function action(actionKind: 'queryElements' | 'check', payload: object) {
  return { actionId: `browser.automation.${actionKind}`, requestId: actionKind, status: 'succeeded' as const,
    input: BrowserAutomationActionRequestV1Schema.parse({
      v: 1, automationRequestId: actionKind, browserSessionId: 'review-session', viewId: 'review-page',
      navigationGeneration: 1, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'review' },
      actionKind, payload, timeoutMs: 2000,
    }) };
}

const query = action('queryElements', { locator: '#invoices' });
const check = action('check', { locator: '#invoices', expect: { kind: 'visible' } });

const nameFill = { actionId: 'browser.automation.secret.fill', requestId: 'name-fill', status: 'succeeded' as const };
const codeFill = { actionId: 'computer.secret.fill', requestId: 'code-fill', status: 'succeeded' as const };
const secretInput = (name: string) => ({
  name, valueType: 'json', required: false, inputType: { hostType: 'savedSecretReference' },
});

function capture(steps: readonly Partial<ReviewTryItStepResultV1>[], viewport?: { width: number; height: number },
  selection: Partial<typeof scenario> & { row?: string } = {}, roundOrdinal = 1, reviewerId = 'tester', title: string | null = 'Ledger') {
  const selected = { ...scenario, ...selection };
  const report = ReviewTryItReportV1Schema.parse({
    v: 1, targets: [{ targetId: selected.targetId, kind: 'browser', ...(viewport ? { viewport } : {}) }], scenarios: title === null ? [] : [{ scenarioId: 'ledger', title }],
    recordings: [], notCovered: [],
    steps: steps.map((step, index) => ({
      ...selected, stepId: `step-${index + 1}`, occurrence: 1, title: 'Reload', verdict: 'passed',
      verification: 'self_reported', moments: [], actions: [query], ...step,
    })),
  });
  return WorkflowReviewCaptureResultV1Schema.parse(captureWorkflowReviewV1({
    kind: 'review', reviewId: 'review', reviewerId, roundOrdinal, scenarios: [selected],
  }, report)).drafts[0]!;
}

describe('capturing an honest Browser test', () => {
  it('identifies the report expectation across testers and attempts, with separate targets, rows and rounds', () => {
    const checked = [{ verification: 'checked', actions: [check] }] satisfies Partial<ReviewTryItStepResultV1>[];
    const origin = (selection?: Parameters<typeof capture>[2], round?: number, tester?: string, title?: string) =>
      Reflect.get(capture(checked, undefined, selection, round, tester, title).definition!, 'savedFrom');
    const original = origin();
    expect(original).toEqual({ reviewId: 'review', expectationId: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(origin({ attempt: 2 }, 1, 'other-tester')).toEqual(original);
    expect(origin({ targetId: 'phone' })).not.toEqual(original);
    expect(origin({ row: 'mobile' })).not.toEqual(original);
    expect(origin({}, 2)).not.toEqual(original);
    expect(origin({}, 1, 'other-tester', 'Other expectation')).not.toEqual(original);
  });

  it('uses the displayed expectation for a retry when the report has no scenario title', () => {
    const checked = { verification: 'checked', actions: [check] } satisfies Partial<ReviewTryItStepResultV1>;
    const steps = [
      { ...checked, attempt: 1, title: 'The original title' },
      { ...checked, attempt: 2, title: 'A renamed retry step' },
    ] satisfies Partial<ReviewTryItStepResultV1>[];
    const first = capture(steps, undefined, {}, 1, 'tester', null).definition!;
    const retry = capture(steps, undefined, { attempt: 2 }, 1, 'tester', null).definition!;
    expect(Reflect.get(first, 'savedFrom')).toMatchObject({ reviewId: 'review' });
    expect(Reflect.get(retry, 'savedFrom')).toEqual(Reflect.get(first, 'savedFrom'));
    const unlisted = capture([{ ...checked, title: 'An unrelated expectation' }], undefined, {}, 1, 'tester', null).definition!;
    expect(Reflect.get(unlisted, 'savedFrom')).not.toEqual(Reflect.get(first, 'savedFrom'));
  });

  it('lets a standalone replay answer the optional Browser size and defaults to the observed size', () => {
    const seen = { kind: 'custom', width: 390, height: 844 };
    const custom = { kind: 'custom', width: 900, height: 700 };
    const draft = capture([{ actions: [check] }], { width: seen.width, height: seen.height });
    expect(draft.definition?.inputs).toContainEqual(expect.objectContaining({
      name: 'browser_size', valueType: 'json', required: false, default: seen,
    }));
    expect(draft.definition?.blocks[0]).toMatchObject({
      body: [{ input: { emulation: { kind: 'input', name: 'browser_size' } } }],
    });
    const inputs = { app_url: 'https://shop.example/' };
    expect(resolveWorkflowRunStartInputsV1(draft.definition!, inputs).browser_size).toEqual(seen);
    expect(resolveWorkflowRunStartInputsV1(draft.definition!, { ...inputs, browser_size: custom }).browser_size).toEqual(custom);
    expect(capture([{ actions: [check] }]).definition?.inputs.map(input => input.name)).toEqual(['app_url']);
  });

  it('keeps a failed query step open with its expected text even when the next step recorded a check', () => {
    const draft = capture([{ verdict: 'failed', expected }, { verification: 'checked', actions: [check] }]);
    expect(draft.unresolved).toEqual([{ stepId: 'step-1', occurrence: 1, name: 'Reload', reason: 'needs_check', expected }]);
    const replay = draft.definition?.blocks.slice(1);
    expect(replay).toMatchObject([
      { actionId: query.actionId }, { actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 },
    ]);
    for (const step of replay ?? []) {
      expect(step).not.toHaveProperty('input.navigationGeneration');
    }
  });

  it.each([expected, undefined])('leaves a draft open when passed steps only replay queries (expected: %s)', expected => {
    const draft = capture([{}, { expected }]);
    expect(draft.unresolved).toEqual([{ name: 'Ledger', reason: 'needs_check', ...(expected === undefined ? {} : { expected }) }]);
  });

  it.each(['failed', 'succeeded'] as const)('does not use a %s check request as proof of a reported failure', status => {
    const draft = capture([{ verdict: 'failed', expected, actions: [query, { ...check, status }] }]);
    expect(draft.unresolved).toContainEqual({ stepId: 'step-1', occurrence: 1, name: 'Reload', reason: 'needs_check', expected });
  });

  it('places a Saved Secret at the original fill and keeps the measured check operands', () => {
    const fill = { actionId: 'browser.automation.secret.fill', requestId: 'confidential-fill', status: 'succeeded' as const };
    const draft = capture([{ verdict: 'failed', verification: 'checked', actions: [query, fill, check, query] }]);
    expect(draft.unresolved).toEqual([{
      stepId: 'step-1', occurrence: 1, name: 'Reload', reason: 'needs_saved_secret', actionIndex: 1, suggestedInput: 'saved_secret',
    }]);
    expect(draft.definition?.blocks.slice(1)).toMatchObject([
      { actionId: query.actionId },
      { actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1,
        input: { payload: { kind: 'literal', value: { locator: '#invoices', expect: { kind: 'visible' } } } } },
      { actionId: query.actionId },
    ]);
  });

  it('gives secret fills in different steps distinct Saved Secret inputs', () => {
    const draft = capture([{ actions: [nameFill] }, { actions: [codeFill, check] }]);
    expect(draft.definition?.inputs).toEqual([
      expect.objectContaining({ name: 'app_url' }), secretInput('saved_secret'), secretInput('saved_secret_2'),
    ]);
    expect(draft.unresolved).toMatchObject([
      { stepId: 'step-1', actionIndex: 0, suggestedInput: 'saved_secret' },
      { stepId: 'step-2', actionIndex: 0, suggestedInput: 'saved_secret_2' },
    ]);
  });

  it('gives two secret fills within one step distinct inputs and preserves the original check', () => {
    const draft = capture([{ actions: [nameFill, query, codeFill, check] }]);
    expect(draft.definition?.inputs).toEqual([
      expect.objectContaining({ name: 'app_url' }), secretInput('saved_secret'), secretInput('saved_secret_2'),
    ]);
    expect(draft.unresolved).toMatchObject([
      { stepId: 'step-1', actionIndex: 0, suggestedInput: 'saved_secret' },
      { stepId: 'step-1', actionIndex: 2, suggestedInput: 'saved_secret_2' },
    ]);
    expect(draft.definition?.blocks.slice(1)).toMatchObject([
      { actionId: query.actionId }, { actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 },
    ]);
  });

  it('shares the numbering across explicit and protected fills and does not offer a secret for a protected check', () => {
    const protectedOperand = { protection: 'protected' as const };
    const type = { actionId: 'browser.automation.type', requestId: 'typed', status: 'succeeded' as const, withheldOperand: protectedOperand };
    const setValue = { ...type, actionId: 'browser.automation.setValue', requestId: 'set-value' };
    const protectedCheck = { ...type, actionId: check.actionId, requestId: 'protected-check' };
    const draft = capture([{ actions: [type, nameFill, protectedCheck] }, { actions: [setValue, check] }]);
    expect(draft.definition?.inputs).toEqual([
      expect.objectContaining({ name: 'app_url' }), secretInput('saved_secret'), secretInput('saved_secret_2'), secretInput('saved_secret_3'),
    ]);
    expect(draft.unresolved).toEqual([
      { stepId: 'step-1', occurrence: 1, name: 'Reload', reason: 'protected_operand', actionIndex: 0, suggestedInput: 'saved_secret' },
      { stepId: 'step-1', occurrence: 1, name: 'Reload', reason: 'needs_saved_secret', actionIndex: 1, suggestedInput: 'saved_secret_2' },
      { stepId: 'step-1', occurrence: 1, name: 'Reload', reason: 'protected_operand', actionIndex: 2 },
      { stepId: 'step-2', occurrence: 1, name: 'Reload', reason: 'protected_operand', actionIndex: 0, suggestedInput: 'saved_secret_3' },
    ]);
  });
});
