import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1, readBrowserVoiceActionBindingV1 } from '../actions/actionIdsBrowser.js';
import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '../actions/specs/browser.js';
import { BrowserAutomationActionRequestV1Schema, BrowserCheckPayloadV1Schema, hasPortableBrowserAutomationOperandsV1, readBrowserPrintablePressKey, type BrowserAutomationActionRequestV1 } from '../browser/automation/v1.js';
import { BROWSER_VIEWPORT_PRESETS, BrowserViewportEmulationV1Schema, browserViewportEmulationForSizeV1, type BrowserViewportEmulationV1, type BrowserViewportV1 } from '../browser/input/v1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { type JsonObject, type JsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { projectReviewTryItExpectationsV1, reviewTryItExpectationKeyV1, reviewTryItRoundExpectationIdV1, reviewTryItStepAddressKeyV1, type ReviewTryItActionV1, type ReviewTryItReportV1, type ReviewTryItStepAddressV1, type ReviewTryItStepResultV1 } from '../reviews/reviewTryItV1.js';
import { WorkflowReviewCaptureReasonV1Schema, type WorkflowReviewCaptureRequestV1, type WorkflowReviewCaptureResultV1 } from './workflowDiscussionCaptureV1.js';
import type { WorkflowActionLeafV1, WorkflowActionValueReferenceV1, WorkflowDefinitionV1, WorkflowInputDefinition } from './workflowV1.js';

export const WORKFLOW_BROWSER_SIZE_INPUT_V1 = 'browser_size';
export const WORKFLOW_BROWSER_SIZE_ITEM_BINDING_V1 = { kind: 'item', field: 'value', path: ['emulation'] } as const;

export function isWorkflowBrowserSizeItemBindingV1(value: unknown): boolean {
  return pluginJsonValuesEqual(value, WORKFLOW_BROWSER_SIZE_ITEM_BINDING_V1);
}
export type WorkflowBrowserSizeV1 = Readonly<{ name?: string; width: number; height: number }>;

function readFixedBrowserEmulation(value: unknown): Exclude<BrowserViewportEmulationV1, { kind: 'fitViewer' }> | undefined {
  const size = BrowserViewportEmulationV1Schema.safeParse(value);
  return size.success && size.data.kind !== 'fitViewer' ? size.data : undefined;
}

export function readWorkflowBrowserSizeV1(value: unknown): Omit<WorkflowBrowserSizeV1, 'name'> | undefined {
  const size = readFixedBrowserEmulation(value);
  if (!size) return undefined;
  const { width, height } = size.kind === 'preset' ? BROWSER_VIEWPORT_PRESETS[size.presetId] : size;
  return { width, height };
}

/** Recognizes a named size item authored by the suite's size picker. */
export function readWorkflowBrowserSizeItemV1(value: unknown): (WorkflowBrowserSizeV1 & Readonly<{ name: string }>) | undefined {
  const item = readRecord(value);
  if (Object.keys(item).length !== 2 || typeof item.name !== 'string' || !item.name.trim()) return undefined;
  const size = readWorkflowBrowserSizeV1(item.emulation);
  return size && { ...size, name: item.name };
}

/** Recognizes the optional, observed Browser size question on a saved test. */
export function readWorkflowBrowserSizeInputV1(inputs: readonly WorkflowInputDefinition[]):
  Readonly<{ name: typeof WORKFLOW_BROWSER_SIZE_INPUT_V1; default: BrowserViewportEmulationV1 }> | undefined {
  const field = inputs.find(input => input.name === WORKFLOW_BROWSER_SIZE_INPUT_V1);
  if (!field || field.required || field.valueType !== 'json' || field.multiple || field.inputType ||
      field.enum || field.defaultFrom) return undefined;
  const size = readFixedBrowserEmulation(field.default);
  return size && { name: WORKFLOW_BROWSER_SIZE_INPUT_V1, default: size };
}

type CaptureDraft = WorkflowReviewCaptureResultV1['drafts'][number];
type ComparisonCapture = { baseUrl: URL; appOrigin?: string; omissions: Record<string, JsonValue> };
const comparisonOmissionsInput = 'comparison_omissions';
type ReviewReplayOperand = { field: string; value: string; inputValue?: JsonValue };
export type ReviewCapturedRequest = { request: BrowserAutomationActionRequestV1; operand: ReviewReplayOperand | null };
export type ReviewCapturedRequests = ReadonlyMap<ReviewTryItActionV1, ReviewCapturedRequest>;
const literal = (value: JsonValue) => ({ kind: 'literal', value } as const);
const input = (name: string) => ({ kind: 'input', name } as const);

/** Captures a fixed Browser Open size as a test input, preserving authored inputs and bindings. */
export function captureWorkflowBrowserSizeV1(
  inputs: readonly WorkflowInputDefinition[], open: WorkflowActionLeafV1,
  viewport?: Pick<BrowserViewportV1, 'width' | 'height'> | null,
): Readonly<{ inputs: readonly WorkflowInputDefinition[]; open: WorkflowActionLeafV1 }> {
  if (inputs.some(field => field.name === WORKFLOW_BROWSER_SIZE_INPUT_V1)) return { inputs, open };
  const existing = open.input.emulation;
  if (existing && existing.kind !== 'literal') return { inputs, open };
  const size = readFixedBrowserEmulation(existing ? existing.value : viewport && browserViewportEmulationForSizeV1(viewport));
  if (!size) return { inputs, open };
  return {
    inputs: [...inputs, { name: WORKFLOW_BROWSER_SIZE_INPUT_V1, valueType: 'json', required: false, default: size }],
    open: { ...open, input: { ...open.input, emulation: input(WORKFLOW_BROWSER_SIZE_INPUT_V1) } },
  };
}

function stringInput(name: string, description: string): WorkflowInputDefinition {
  return { name, description, required: true, valueType: 'string' };
}

export function reviewCaptureScenarioKey({ scenarioId, targetId, row, attempt }: CaptureDraft['scenario']): string {
  return JSON.stringify([scenarioId, targetId, row, attempt]);
}

export function reviewComparisonBlockIdV1(step: ReviewTryItStepAddressV1, actionIndex: number): string {
  const identity = JSON.stringify([reviewTryItStepAddressKeyV1(step), actionIndex]);
  return `step_${bytesToHex(sha256(utf8ToBytes(identity)))}`;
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
  addSavedSecretInput: () => string, comparison?: ComparisonCapture): void {
  const stepEvidence = { stepId: step.stepId, occurrence: step.occurrence, name: step.title };
  if (!step.actions.length) unresolved.push({ ...stepEvidence, reason: 'needs_agent' });
  let replaysObservedCheck = false;
  for (const [actionIndex, action] of step.actions.entries()) {
    const evidence = { ...stepEvidence, actionIndex };
    if (action.actionId === 'browser.automation.secret.fill' || action.actionId === 'computer.secret.fill') {
      unresolved.push({ ...evidence, reason: 'needs_saved_secret',
        ...(!comparison ? { suggestedInput: addSavedSecretInput() } : {}) });
      continue;
    }
    const recovered = recoveredRequests.get(action);
    if (action.withheldOperand && (action.withheldOperand.protection === 'protected' || !recovered?.operand)) {
      const reason = action.withheldOperand.protection === 'protected' ? 'protected_operand' : 'session_operand_unavailable';
      const kind = readBrowserVoiceActionBindingV1(action.actionId)?.kind;
      unresolved.push({ ...evidence, reason, ...(!comparison && reason === 'protected_operand' && (kind === 'type' || kind === 'setValue')
        ? { suggestedInput: addSavedSecretInput() } : {}) });
      continue;
    }
    const recorded = recovered?.request ?? readStoredBrowserRequest(action);
    if (!recorded || !hasPortableBrowserAutomationOperandsV1(recorded)
      || (recorded.timeoutMs === undefined && recorded.actionKind !== 'check')) {
      unresolved.push({ ...evidence, reason: 'needs_agent' });
      continue;
    }
    const { actionKind, timeoutMs, payload } = recorded;
    const operands = StrictJsonValueSchema.safeParse(payload);
    if (!operands.success) {
      unresolved.push({ ...evidence, reason: 'needs_agent' });
      continue;
    }
    const id = comparison ? reviewComparisonBlockIdV1(step, actionIndex) : `step_${actions.length + 1}`;
    let payloadBinding: WorkflowActionLeafV1['input'][string] = literal(operands.data);
    if (recovered?.operand && comparison) {
      const name = `${id}_operand`;
      const { value } = recovered.operand;
      let inputValue = operands.data;
      if (actionKind === 'navigate') {
        const original = URL.parse(value);
        if (!original || original.origin !== comparison.appOrigin) {
          unresolved.push({ ...evidence, reason: 'needs_agent' });
          continue;
        }
        const destination = new URL(comparison.baseUrl.origin);
        destination.pathname = original.pathname;
        destination.search = original.search;
        inputValue = { url: destination.href };
      }
      inputs.push({ name, valueType: 'json', required: true, description: `Value for ${step.title}` });
      proposedOperands.push({ stepId: step.stepId, occurrence: step.occurrence, requestId: action.requestId,
        inputName: name, value, inputValue });
      payloadBinding = input(name);
    } else if (recovered?.operand) {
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
    } else if (actionKind === 'navigate' && comparison) {
      payloadBinding = { kind: 'object', fields: { url: input('app_url') } };
    } else if (actionKind === 'navigate') {
      const name = `${id}_url`;
      inputs.push(stringInput(name, `URL for ${step.title}`));
      payloadBinding = { kind: 'object', fields: { url: input(name) } };
    } else if (actionKind === 'check') {
      const expectation = BrowserCheckPayloadV1Schema.parse(payload).expect;
      if (expectation.kind === 'url' && comparison) {
        unresolved.push({ ...evidence, reason: 'needs_agent' });
        continue;
      }
      if (expectation.kind === 'url') {
        const name = `${id}_expected`;
        inputs.push({ name, valueType: 'json', required: true, description: `URL expectation for ${step.title}` });
        payloadBinding = { kind: 'object', fields: { expect: input(name) } };
      }
    }
    actions.push({ kind: 'action', id, name: step.title, actionId: action.actionId,
      ...(comparison && action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 ? { onFailure: { then: 'continue' } } : {}),
      input: {
      v: literal(1),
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

export function captureWorkflowReviewV1(
  request: Pick<WorkflowReviewCaptureRequestV1, 'scenarios'> & Partial<Omit<WorkflowReviewCaptureRequestV1, 'scenarios'>>,
  report: ReviewTryItReportV1,
  recoveredRequests: ReviewCapturedRequests = new Map(), comparison?: ComparisonCapture): WorkflowReviewCaptureResultV1 {
  const titles = new Map(report.scenarios.map(scenario => [scenario.scenarioId, scenario.title]));
  const targets = new Map(report.targets.map(target => [target.targetId, target]));
  const steps = new Map(request.scenarios.map(scenario => [reviewCaptureScenarioKey(scenario), [] as ReviewTryItStepResultV1[]]));
  for (const step of report.steps) steps.get(reviewCaptureScenarioKey(step))?.push(step);

  const origin = !comparison && request.reviewId !== undefined && request.roundOrdinal !== undefined
    ? { reviewId: request.reviewId, roundOrdinal: request.roundOrdinal,
      rows: new Map(projectReviewTryItExpectationsV1(report).map(row => [row.key, row])) }
    : undefined;
  return { kind: 'review', drafts: request.scenarios.map(scenario => {
    const name = titles.get(scenario.scenarioId) ?? scenario.scenarioId;
    const selected = steps.get(reviewCaptureScenarioKey(scenario)) ?? [];
    const target = targets.get(scenario.targetId);
    if (target?.kind !== 'browser' || !selected.length) {
      return { scenario, name, definition: null, unresolved: [{ name, reason: selected.length ? 'unsupported_target' : 'missing_steps' }] };
    }
    const appInputs = [stringInput('app_url', 'Address to open for this test')];
    const emulation = comparison && target.viewport && browserViewportEmulationForSizeV1(target.viewport);
    const opening: WorkflowActionLeafV1 = {
      kind: 'action', id: 'open_page', name: 'Open test browser view', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: {
        kind: literal('openView'), platform: literal('web'), engineOverride: literal('managed'), focus: literal(false),
        retireOnAbort: literal(true),
        ...(emulation ? { emulation: literal(emulation) } : {}),
        target: { kind: 'object', fields: { kind: literal('externalUrl'), targetId: literal('app-under-test'), url: input('app_url') } },
      },
    };
    const captured = comparison ? { inputs: appInputs, open: opening }
      : captureWorkflowBrowserSizeV1(appInputs, opening, target.viewport);
    const inputs = [...captured.inputs];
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
    let stopped: CaptureDraft['unresolved'][number]['reason'] | undefined;
    for (const step of selected) {
      if (comparison && stopped) {
        comparison.omissions[reviewTryItStepAddressKeyV1(step)] = stopped;
        continue;
      }
      const actionStart = actions.length;
      const inputStart = inputs.length;
      const operandStart = proposedOperands.length;
      const unresolvedStart = unresolved.length;
      replayBrowserStep(step, inputs, actions, unresolved, recoveredRequests, proposedOperands, addSavedSecretInput, comparison);
      if (!comparison) continue;
      const omitted = unresolved.slice(unresolvedStart).filter(issue => issue.reason !== 'needs_check');
      stopped = omitted.find(issue => issue.actionIndex === undefined
        || step.actions[issue.actionIndex]?.actionId !== BROWSER_AUTOMATION_CHECK_ACTION_ID_V1)?.reason;
      if (stopped) {
        actions.length = actionStart;
        inputs.length = inputStart;
        proposedOperands.length = operandStart;
      }
      const reason = stopped ?? (actions.length === actionStart ? omitted[0]?.reason : undefined);
      if (reason) comparison.omissions[reviewTryItStepAddressKeyV1(step)] = reason;
    }
    if (!actions.some(action => action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1)) {
      const expected = selected.at(-1)?.expected;
      unresolved.push({ name, reason: 'needs_check', ...(expected === undefined ? {} : { expected }) });
    }
    const expectation = origin?.rows.get(reviewTryItExpectationKeyV1(scenario));
    return { scenario, name, unresolved, proposedOperands, definition: {
      version: 1, purpose: 'test', inputs, defaults: {},
      ...(origin && expectation ? { savedFrom: {
        reviewId: origin.reviewId,
        expectationId: reviewTryItRoundExpectationIdV1(origin.roundOrdinal, expectation),
      } } : {}),
      blocks: [{ kind: 'group', id: 'open_app', name: 'Open the app', purpose: 'setup', body: [captured.open] }, ...actions],
    } };
  }) };
}

export function selectReviewComparisonScenariosV1(report: ReviewTryItReportV1): CaptureDraft['scenario'][] {
  const targets = new Set(report.targets.filter(target => target.kind === 'browser').map(target => target.targetId));
  const selections = new Map<string, CaptureDraft['scenario']>();
  for (const { scenarioId, targetId, row, attempt } of report.steps) {
    if (!targets.has(targetId)) continue;
    const scenario = { scenarioId, targetId, ...(row === undefined ? {} : { row }), attempt };
    selections.set(reviewCaptureScenarioKey(scenario), scenario);
  }
  return [...selections.values()];
}

export function readReviewComparisonOmissionV1(inputs: JsonObject | undefined, step: ReviewTryItStepAddressV1) {
  const reason = WorkflowReviewCaptureReasonV1Schema.safeParse(
    readRecord(inputs?.[comparisonOmissionsInput])[reviewTryItStepAddressKeyV1(step)]);
  return reason.success ? reason.data : undefined;
}

export function captureReviewComparisonWorkflowV1(
  report: ReviewTryItReportV1, recovered: ReviewCapturedRequests, baseUrl: string,
  scenarios = selectReviewComparisonScenariosV1(report),
): { definition: WorkflowDefinitionV1; inputs: JsonObject } | null {
  const omissions: Record<string, JsonValue> = {};
  const { drafts } = captureWorkflowReviewV1({ scenarios }, report, recovered, {
    baseUrl: new URL(baseUrl), appOrigin: report.appOrigin, omissions,
  });
  type Parallel = Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'parallel' }>;
  const branches: Parallel['branches'][number][] = [];
  const definitions = [stringInput('app_url', 'Address to open for this test')];
  const inputs: Record<string, JsonValue> = { app_url: baseUrl };
  for (const [index, draft] of drafts.entries()) {
    if (!draft.definition) continue;
    const [setup, ...actions] = draft.definition.blocks;
    if (setup?.kind !== 'group') continue;
    const suffix = index + 1;
    branches.push({ id: `scenario_${suffix}`, name: draft.name, blocks: [
      { ...setup, id: `open_app_${suffix}`, body: setup.body.map(block => ({ ...block, id: `open_page_${suffix}` })) },
      ...actions,
    ] });
    definitions.push(...draft.definition.inputs.slice(1));
    for (const operand of draft.proposedOperands ?? []) inputs[operand.inputName] = operand.inputValue ?? operand.value;
  }
  if (!branches.length) return null;
  if (Object.keys(omissions).length) {
    definitions.push({ name: comparisonOmissionsInput, valueType: 'json', required: true });
    inputs[comparisonOmissionsInput] = omissions;
  }
  return { definition: {
    version: 1, purpose: 'test', inputs: definitions, defaults: {},
    blocks: [{ kind: 'parallel', id: 'comparison', failurePolicy: 'collect_outcomes', maxConcurrent: 1, branches }],
  }, inputs };
}
