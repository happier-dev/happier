import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1, readBrowserVoiceActionBindingV1 } from '../actions/actionIdsBrowser.js';
import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '../actions/specs/browser.js';
import { BrowserAutomationActionRequestV1Schema, BrowserCheckPayloadV1Schema, readBrowserPrintablePressKey, type BrowserAutomationActionRequestV1 } from '../browser/automation/v1.js';
import { normalizeBrowserAutomationLocator } from '../browser/automation/locators.js';
import { type JsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import type { ReviewTryItActionV1, ReviewTryItReportV1, ReviewTryItStepResultV1 } from '../reviews/reviewTryItV1.js';
import type { WorkflowReviewCaptureRequestV1, WorkflowReviewCaptureResultV1 } from './workflowDiscussionCaptureV1.js';
import type { WorkflowActionLeafV1, WorkflowActionValueReferenceV1, WorkflowInputDefinition } from './workflowV1.js';

type CaptureDraft = WorkflowReviewCaptureResultV1['drafts'][number];
type ReviewReplayOperand = { field: string; value: string; inputValue?: JsonValue };
export type ReviewCapturedRequest = { request: BrowserAutomationActionRequestV1; operand: ReviewReplayOperand | null };
export type ReviewCapturedRequests = ReadonlyMap<ReviewTryItActionV1, ReviewCapturedRequest>;
const literal = (value: JsonValue) => ({ kind: 'literal', value } as const);
const input = (name: string) => ({ kind: 'input', name } as const);
const result = (blockId: string, path: (string | number)[]) => ({
  kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path,
});
const openedView = (...path: (string | number)[]) => result('open_app', ['open_page', ...path]);

function stringInput(name: string, description: string): WorkflowInputDefinition {
  return { name, description, required: true, valueType: 'string' };
}

export function reviewCaptureScenarioKey({ scenarioId, targetId, row, attempt }: CaptureDraft['scenario']): string {
  return JSON.stringify([scenarioId, targetId, row, attempt]);
}

/** An absent result marks a malformed call. Null marks a valid call without a withheld operand. */
export function readReviewReplayOperand({ actionKind, payload }: BrowserAutomationActionRequestV1): ReviewReplayOperand | null | undefined {
  switch (actionKind) {
    case 'check': {
      const check = BrowserCheckPayloadV1Schema.safeParse(payload);
      if (!check.success) return;
      const { expect } = check.data;
      if (expect.kind === 'value' || expect.kind === 'url') {
        return { field: 'expect', value: expect.value, inputValue: expect };
      }
      return null;
    }
    case 'press': {
      if (typeof payload.key !== 'string' || payload.key.length === 0) return;
      const key = readBrowserPrintablePressKey(payload);
      return key === undefined ? null : { field: 'key', value: key };
    }
    case 'type':
    case 'navigate':
    case 'select':
    case 'setValue': {
      const field = actionKind === 'type' ? 'text' : actionKind === 'navigate' ? 'url' : 'value';
      const value = payload[field];
      return typeof value === 'string' ? { field, value } : undefined;
    }
  }
}

function readStoredBrowserRequest(action: ReviewTryItActionV1): BrowserAutomationActionRequestV1 | undefined {
  if (!Object.hasOwn(BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS, action.actionId)) return;
  const schema = BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS[action.actionId as keyof typeof BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS];
  const recorded = BrowserAutomationActionRequestV1Schema.safeParse(action.input);
  if (recorded.success && schema.safeParse(recorded.data).success) return recorded.data;
}

/** Reuses semantic Browser operands and binds their authority and view to this draft's own execution. */
function replayBrowserStep(step: ReviewTryItStepResultV1, inputs: WorkflowInputDefinition[],
  actions: WorkflowActionLeafV1[], unresolved: CaptureDraft['unresolved'],
  recoveredRequests: ReviewCapturedRequests, proposedOperands: NonNullable<CaptureDraft['proposedOperands']>,
  addSavedSecretInput: () => string): void {
  const stepEvidence = { stepId: step.stepId, occurrence: step.occurrence, name: step.title };
  if (!step.actions.length) unresolved.push({ ...stepEvidence, reason: 'needs_agent' });
  let replaysObservedCheck = false;
  for (const [actionIndex, action] of step.actions.entries()) {
    const evidence = { ...stepEvidence, actionIndex };
    if (action.actionId === 'browser.automation.secret.fill' || action.actionId === 'computer.secret.fill') {
      unresolved.push({ ...evidence, reason: 'needs_saved_secret', suggestedInput: addSavedSecretInput() });
      continue;
    }
    const recovered = recoveredRequests.get(action);
    if (action.withheldOperand && !recovered?.operand) {
      const reason = action.withheldOperand.protection === 'protected' ? 'protected_operand' : 'session_operand_unavailable';
      const kind = readBrowserVoiceActionBindingV1(action.actionId)?.kind;
      unresolved.push({ ...evidence, reason, ...(reason === 'protected_operand' && (kind === 'type' || kind === 'setValue')
        ? { suggestedInput: addSavedSecretInput() } : {}) });
      continue;
    }
    const recorded = recovered?.request ?? readStoredBrowserRequest(action);
    if (!recorded || recorded.dialogResponse || 'reviewedClick' in recorded.payload
      || (recorded.timeoutMs === undefined && recorded.actionKind !== 'check')) {
      unresolved.push({ ...evidence, reason: 'needs_agent' });
      continue;
    }
    const { actionKind, timeoutMs, payload } = recorded;
    const coordinateOnly = ('x' in payload || 'y' in payload) && !normalizeBrowserAutomationLocator(payload);
    const dragWithoutLocators = actionKind === 'drag' && (!normalizeBrowserAutomationLocator({ locator: payload.from })
      || !normalizeBrowserAutomationLocator({ locator: payload.to }));
    const operands = StrictJsonValueSchema.safeParse(payload);
    if (!operands.success || coordinateOnly || dragWithoutLocators || actionKind === 'answerDialog'
      || actionKind === 'upload' || actionKind === 'download' || actionKind === 'getActionTimeline') {
      unresolved.push({ ...evidence, reason: 'needs_agent' });
      continue;
    }
    const id = `step_${actions.length + 1}`;
    const previous = actions.at(-1);
    let payloadBinding: WorkflowActionLeafV1['input'][string] = literal(operands.data);
    if (recovered?.operand) {
      const name = `${id}_operand`;
      const fields: Record<string, WorkflowActionValueReferenceV1> = Object.fromEntries(
        Object.entries(payload).map(([key, value]) => [key, literal(StrictJsonValueSchema.parse(value))]));
      const { field, value, inputValue } = recovered.operand;
      fields[field] = input(name);
      payloadBinding = { kind: 'object', fields };
      const definition = stringInput(name, `Value for ${step.title}`);
      inputs.push(inputValue === undefined ? definition : { ...definition, valueType: 'json' });
      proposedOperands.push({ stepId: step.stepId, occurrence: step.occurrence, requestId: action.requestId,
        inputName: name, value, ...(inputValue === undefined ? {} : { inputValue }) });
    } else if (actionKind === 'navigate') {
      const name = `${id}_url`;
      inputs.push(stringInput(name, `URL for ${step.title}`));
      payloadBinding = { kind: 'object', fields: { url: input(name) } };
    } else if (actionKind === 'check') {
      const expectation = BrowserCheckPayloadV1Schema.parse(payload).expect;
      if (expectation.kind === 'url') {
        const name = `${id}_expected`;
        inputs.push({ name, valueType: 'json', required: true, description: `URL expectation for ${step.title}` });
        payloadBinding = { kind: 'object', fields: { expect: input(name) } };
      }
    }
    actions.push({ kind: 'action', id, name: step.title, actionId: action.actionId, input: {
      v: literal(1),
      navigationGeneration: previous ? result(previous.id, ['navigationGenerationAfter'])
        : openedView('events', 'last', 'navigationGeneration'),
      requestedBy: literal('system'),
      actionKind: literal(actionKind),
      payload: payloadBinding,
      ...(timeoutMs === undefined ? {} : { timeoutMs: literal(timeoutMs) }),
    } });
    replaysObservedCheck ||= action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 && action.status === 'succeeded';
  }
  // The Review join marks a failed step as checked when the Browser observed an unmet check.
  const replaysFailedCheck = step.verdict === 'failed' && step.verification === 'checked' && replaysObservedCheck;
  if (step.verdict !== 'passed' && !replaysFailedCheck) {
    unresolved.push({ ...stepEvidence, reason: 'needs_check', ...(step.expected === undefined ? {} : { expected: step.expected }) });
  }
}

export function captureWorkflowReviewV1(request: WorkflowReviewCaptureRequestV1, report: ReviewTryItReportV1,
  recoveredRequests: ReviewCapturedRequests = new Map()): WorkflowReviewCaptureResultV1 {
  const titles = new Map(report.scenarios.map(scenario => [scenario.scenarioId, scenario.title]));
  const targets = new Map(report.targets.map(target => [target.targetId, target.kind]));
  const steps = new Map(request.scenarios.map(scenario => [reviewCaptureScenarioKey(scenario), [] as ReviewTryItStepResultV1[]]));
  for (const step of report.steps) steps.get(reviewCaptureScenarioKey(step))?.push(step);

  return { kind: 'review', drafts: request.scenarios.map(scenario => {
    const name = titles.get(scenario.scenarioId) ?? scenario.scenarioId;
    const selected = steps.get(reviewCaptureScenarioKey(scenario)) ?? [];
    if (targets.get(scenario.targetId) !== 'browser' || !selected.length) {
      return { scenario, name, definition: null, unresolved: [{ name, reason: selected.length ? 'unsupported_target' : 'missing_steps' }] };
    }
    const inputs = [stringInput('app_url', 'Address to open for this test')];
    let savedSecretCount = 0;
    const addSavedSecretInput = () => {
      savedSecretCount += 1;
      const name = savedSecretCount === 1 ? 'saved_secret' : `saved_secret_${savedSecretCount}`;
      inputs.push({ name, valueType: 'json', required: false, inputType: { hostType: 'savedSecretReference' } });
      return name;
    };
    const actions: WorkflowActionLeafV1[] = [];
    const unresolved: CaptureDraft['unresolved'] = [];
    const proposedOperands: NonNullable<CaptureDraft['proposedOperands']> = [];
    for (const step of selected) replayBrowserStep(step, inputs, actions, unresolved, recoveredRequests, proposedOperands, addSavedSecretInput);
    if (!actions.some(action => action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1)) {
      const expected = selected.at(-1)?.expected;
      unresolved.push({ name, reason: 'needs_check', ...(expected === undefined ? {} : { expected }) });
    }
    return { scenario, name, unresolved, proposedOperands, definition: {
      version: 1, purpose: 'test', inputs, defaults: {},
      blocks: [{ kind: 'group', id: 'open_app', name: 'Open the app', purpose: 'setup', body: [
        { kind: 'action', id: 'open_page', name: 'Open test browser view', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: {
          kind: literal('openView'), platform: literal('web'), engineOverride: literal('managed'), focus: literal(false),
          retireOnAbort: literal(true),
          target: { kind: 'object', fields: { kind: literal('externalUrl'), targetId: literal('app-under-test'), url: input('app_url') } },
        } },
      ] }, ...actions],
    } };
  }) };
}
