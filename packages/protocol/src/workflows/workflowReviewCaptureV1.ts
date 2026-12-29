import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '../actions/actionIdsBrowser.js';
import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '../actions/specs/browser.js';
import { BrowserAutomationActionRequestV1Schema, BrowserCheckPayloadV1Schema } from '../browser/automation/v1.js';
import { normalizeBrowserAutomationLocator } from '../browser/automation/locators.js';
import { type JsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import type { ReviewTryItReportV1, ReviewTryItStepResultV1 } from '../reviews/reviewTryItV1.js';
import type { WorkflowReviewCaptureRequestV1, WorkflowReviewCaptureResultV1 } from './workflowDiscussionCaptureV1.js';
import type { WorkflowActionLeafV1, WorkflowInputDefinition } from './workflowV1.js';

type CaptureDraft = WorkflowReviewCaptureResultV1['drafts'][number];
const literal = (value: JsonValue) => ({ kind: 'literal', value } as const);
const input = (name: string) => ({ kind: 'input', name } as const);
const result = (blockId: string, path: (string | number)[]) => ({
  kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path,
});
const openedView = (...path: (string | number)[]) => result('open_app', ['open_page', ...path]);

function stringInput(name: string, description: string): WorkflowInputDefinition {
  return { name, description, required: true, valueType: 'string' };
}

function scenarioKey({ scenarioId, targetId, row, attempt }: CaptureDraft['scenario']): string {
  return JSON.stringify([scenarioId, targetId, row, attempt]);
}

/** Reuses semantic Browser operands and binds their authority and view to this draft's own execution. */
function replayBrowserStep(step: ReviewTryItStepResultV1, inputs: WorkflowInputDefinition[],
  actions: WorkflowActionLeafV1[], unresolved: CaptureDraft['unresolved']): void {
  const evidence = { stepId: step.stepId, occurrence: step.occurrence, name: step.title };
  if (!step.actions.length) unresolved.push({ ...evidence, reason: 'needs_agent' });
  for (const action of step.actions) {
    if (action.actionId === 'browser.automation.secret.fill' || action.actionId === 'computer.secret.fill') {
      if (!inputs.some(item => item.name === 'saved_secret')) {
        inputs.push({ name: 'saved_secret', valueType: 'json', required: false, inputType: { hostType: 'savedSecretReference' } });
      }
      unresolved.push({ ...evidence, reason: 'needs_saved_secret', suggestedInput: 'saved_secret' });
      continue;
    }
    const recorded = BrowserAutomationActionRequestV1Schema.safeParse(action.input);
    const actionSchema = Object.hasOwn(BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS, action.actionId)
      ? BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS[action.actionId as keyof typeof BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS] : undefined;
    if (!recorded.success || !actionSchema?.safeParse(recorded.data).success
      || recorded.data.dialogResponse || 'reviewedClick' in recorded.data.payload
      || (recorded.data.timeoutMs === undefined && recorded.data.actionKind !== 'check')) {
      unresolved.push({ ...evidence, reason: 'needs_agent' });
      continue;
    }
    const { actionKind, timeoutMs, payload } = recorded.data;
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
    if (actionKind === 'navigate') {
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
  }
}

export function captureWorkflowReviewV1(request: WorkflowReviewCaptureRequestV1, report: ReviewTryItReportV1): WorkflowReviewCaptureResultV1 {
  const titles = new Map(report.scenarios.map(scenario => [scenario.scenarioId, scenario.title]));
  const targets = new Map(report.targets.map(target => [target.targetId, target.kind]));
  const steps = new Map(request.scenarios.map(scenario => [scenarioKey(scenario), [] as ReviewTryItStepResultV1[]]));
  for (const step of report.steps) steps.get(scenarioKey(step))?.push(step);

  return { kind: 'review', drafts: request.scenarios.map(scenario => {
    const name = titles.get(scenario.scenarioId) ?? scenario.scenarioId;
    const selected = steps.get(scenarioKey(scenario)) ?? [];
    if (targets.get(scenario.targetId) !== 'browser' || !selected.length) {
      return { scenario, name, definition: null, unresolved: [{ name, reason: selected.length ? 'unsupported_target' : 'missing_steps' }] };
    }
    const inputs = [stringInput('app_url', 'Address to open for this test')];
    const actions: WorkflowActionLeafV1[] = [];
    const unresolved: CaptureDraft['unresolved'] = [];
    for (const step of selected) replayBrowserStep(step, inputs, actions, unresolved);
    return { scenario, name, unresolved, definition: {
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
