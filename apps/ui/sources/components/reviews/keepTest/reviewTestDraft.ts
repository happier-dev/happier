import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { isBundledAgentId } from '@happier-dev/agents';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, readBrowserVoiceActionBindingV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { BrowserAutomationActionRequestV1Schema, BrowserCheckPayloadV1Schema, type BrowserCheckExpectationV1 } from '@happier-dev/protocol/browser/automation/v1';
import type { WorkflowReviewCaptureResultV1 } from '@happier-dev/protocol/workflows/workflowDiscussionCaptureV1';
import type { WorkflowActionLeafV1, WorkflowDefinitionV1, WorkflowInputDefinition, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

import type { AgentId } from '@/agents/catalog/catalog';

type Captured = WorkflowReviewCaptureResultV1['drafts'][number];

/** What the person decided for a step that can't be replayed as the tester did it. */
export type ReviewTestDecision = 'agent' | 'secret' | 'leave_out';
export type ReviewTestDecisions = Readonly<Record<string, ReviewTestDecision | undefined>>;

export type ReviewTestStep = Readonly<{
  key: string;
  step: ReviewTryItStepResultV1;
  /** Set while the captured steps alone don't replay it. */
  open: 'agent' | 'secret' | null;
  /** The tester's host kept back what a step that worked entered: typed text, which a Saved Secret can stand in for, or an address. */
  withheld: 'text' | 'address' | null;
  /** The recorded page checks this step replays. */
  checks: number;
  /** Actions of the captured definition that replay it, in order. */
  leaves: readonly WorkflowActionLeafV1[];
}>;

export const reviewTestStepKey = (step: Pick<ReviewTryItStepResultV1, 'stepId' | 'occurrence'>): string =>
  step.occurrence === 1 ? step.stepId : `${step.stepId}:${step.occurrence}`;

/** The captured definition read back per step of the report: each recorded Action became one leaf or one open entry. */
export function readReviewTestSteps(captured: Captured, steps: readonly ReviewTryItStepResultV1[]): readonly ReviewTestStep[] {
  const leaves = captured.definition?.blocks.filter((block): block is WorkflowActionLeafV1 => block.kind === 'action') ?? [];
  let next = 0;
  return steps.map(step => {
    const open = captured.unresolved.filter(item => item.stepId === step.stepId && item.occurrence === step.occurrence);
    const own = leaves.slice(next, next + Math.max(0, step.actions.length - open.length));
    next += own.length;
    const keptBack = step.actions.flatMap(action => action.input === undefined && action.status === 'succeeded'
      ? readBrowserVoiceActionBindingV1(action.actionId)?.kind ?? [] : []);
    return { key: reviewTestStepKey(step), step, leaves: own, checks: own.filter(leaf => leaf.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1).length,
      open: open.some(item => item.reason === 'needs_saved_secret') ? 'secret' : open.length > 0 ? 'agent' : null,
      withheld: keptBack.some(kind => kind === 'type' || kind === 'setValue') ? 'text' : keptBack.includes('navigate') ? 'address' : null };
  });
}

/** Each run looks whether the step came out as the tester expected: by its recorded check, or by the Agent that does it. */
export function isStepChecked(item: ReviewTestStep, decisions: ReviewTestDecisions): boolean {
  if (item.open) return decisions[item.key] === 'agent' && Boolean(item.step.expected);
  return item.checks > 0 && item.step.verification !== 'self_reported';
}

/** Whether anything of the scenario is left to replay or decide. */
export function canKeepReviewTest(captured: Captured): boolean {
  return captured.definition !== null && (captured.definition.blocks.length > 1 || captured.unresolved.length > 0);
}

const recordedUrl = (step: ReviewTryItStepResultV1, index?: number): URL | null => {
  for (const { input } of index === undefined ? step.actions : step.actions.slice(index, index + 1)) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) continue;
    const holder = 'payload' in input && input.payload !== null && typeof input.payload === 'object' ? input.payload
      : 'target' in input && input.target !== null && typeof input.target === 'object' ? input.target : input;
    if (!('url' in holder) || typeof holder.url !== 'string') continue;
    try {
      const url = new URL(holder.url);
      if (url.host) return url;
    } catch { /* The tester's own words, not an address. */ }
  }
  return null;
};

/** Where the tester's app answered; a test opens there again. */
export function readReviewTestAddress(steps: readonly ReviewTryItStepResultV1[]): string {
  for (const step of steps) {
    const url = recordedUrl(step);
    if (url) return url.origin;
  }
  return '';
}

// The tester's host records only an address it found nothing private in.
const onAddress = (url: URL, address: string) => `${new URL(address).origin}${url.pathname}${url.search}${url.hash}`;

/** What a recorded check of the page's own address expects, at the address this test uses. */
function recordedUrlCheck(step: ReviewTryItStepResultV1, index: number, address: string): BrowserCheckExpectationV1 | null {
  const action = step.actions[index];
  if (action?.actionId !== BROWSER_AUTOMATION_CHECK_ACTION_ID_V1) return null;
  const request = BrowserAutomationActionRequestV1Schema.safeParse(action.input);
  const expect = BrowserCheckPayloadV1Schema.safeParse(request.success ? request.data.payload : action.input).data?.expect;
  if (expect?.kind !== 'url') return null;
  if (!/^https?:\/\//i.test(expect.value)) return expect;
  return address ? { ...expect, value: onAddress(new URL(expect.value), address) } : null;
}

const input = (name: string) => ({ kind: 'input', name } as const);
const fallback = (declared: WorkflowInputDefinition, value: WorkflowInputDefinition['default']): WorkflowInputDefinition =>
  ({ ...declared, required: false, default: value });

/** A step an Agent does in the test's own page, and the generation the next recorded step continues from. */
function agentStep(item: ReviewTestStep, id: string, secret: boolean, agentId: AgentId | null,
  browser: WorkflowStep['input']): WorkflowStep {
  const { expected, title } = item.step;
  const text = [
    `Do one step of a test in the browser page that is already open: “${title}”.`,
    ...(expected ? [`Then this must hold: ${expected}`] : []),
    'The inputs are the browser session ID and the view ID of that page. Work only in it, with the Browser Actions.',
    ...(secret ? ['The third input names a Saved Secret. Enter it with the confidential secret fill; never ask for, read or repeat its value.'] : []),
    'Answer with the page’s navigation generation after the step. If the step can’t be done, or what must hold doesn’t, give no such answer and say what you saw.',
  ].join('\n');
  return { kind: 'step', id, name: title, document: { text, references: [], attachments: [] },
    execution: agentId && isBundledAgentId(agentId) ? { agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId] } }
      : { participant: input('agent') },
    input: [...browser, ...(secret ? [input('saved_secret')] : [])],
    result: { kind: 'json', schema: { type: 'object', required: ['navigationGeneration'], additionalProperties: false,
      properties: { navigationGeneration: { type: 'integer', minimum: 0 } } } } };
}

/**
 * The definition the person saves: the captured one with their decisions. A step given to an Agent is done by it whole,
 * so its order holds; a step left out is gone whole. Every later step continues from the one before it.
 */
export function buildReviewTest(params: Readonly<{
  definition: WorkflowDefinitionV1;
  steps: readonly ReviewTestStep[];
  decisions: ReviewTestDecisions;
  /** The app's address (a whole URL); empty asks for it at each run. */
  address: string;
  agentId: AgentId | null;
}>): Readonly<{ definition: WorkflowDefinitionV1;
  /** The step of the report that each block replays, by the block's id. */
  stepOf: ReadonlyMap<string, string> }> {
  const { address, agentId, decisions, definition, steps } = params;
  const kept: WorkflowDefinitionV1['blocks'][number][] = [];
  const defaults = new Map<string, WorkflowInputDefinition['default']>();
  const dropped = new Set<string>();
  const browser = ([
    ['browser_session_id', 'browserSessionId'],
    ['view_id', 'viewId'],
  ] as const).map(([name, field]): WorkflowStep['input'][number] => definition.inputs.some(declared => declared.name === name)
    ? input(name)
    : { kind: 'result', producer: { blockId: 'open_app', scope: { kind: 'current' } },
      path: ['open_page', 'events', 'last', field] });
  const stepOf = new Map<string, string>();
  let usesSecret = false;
  let previous: WorkflowActionLeafV1['input'][string] | null = null;
  steps.forEach((item, index) => {
    const decision = item.open ? decisions[item.key] ?? 'leave_out' : null;
    if (decision !== null) {
      for (const leaf of item.leaves) dropped.add(leaf.id);
      if (decision === 'leave_out') return;
      const id = `agent_${index + 1}`;
      usesSecret ||= decision === 'secret';
      stepOf.set(id, item.key);
      kept.push(agentStep(item, id, decision === 'secret', agentId, browser));
      previous = { kind: 'result', producer: { blockId: id, scope: { kind: 'current' } }, path: ['navigationGeneration'] };
      return;
    }
    item.leaves.forEach((leaf, at) => {
      stepOf.set(leaf.id, item.key);
      kept.push(previous ? { ...leaf, input: { ...leaf.input, navigationGeneration: previous } } : leaf);
      previous = { kind: 'result', producer: { blockId: leaf.id, scope: { kind: 'current' } }, path: ['navigationGenerationAfter'] };
      const url = recordedUrl(item.step, at);
      if (address && url) defaults.set(`${leaf.id}_url`, onAddress(url, address));
      const expected = recordedUrlCheck(item.step, at, address);
      if (expected) defaults.set(`${leaf.id}_expected`, expected);
    });
  });
  const inputs = definition.inputs.flatMap((declared): WorkflowInputDefinition[] => {
    if (declared.name === 'saved_secret') return [];
    if (declared.name === 'app_url') return [address ? fallback(declared, address) : declared];
    if (dropped.has(declared.name.replace(/_(url|expected)$/, ''))) return [];
    const value = defaults.get(declared.name);
    return [value === undefined ? declared : fallback(declared, value)];
  });
  if (usesSecret) inputs.push({ name: 'saved_secret', valueType: 'json', required: true, inputType: { hostType: 'savedSecretReference' } });
  if (kept.some(block => block.kind === 'step' && block.execution?.participant)) {
    inputs.push({ name: 'agent', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } });
  }
  return { definition: { ...definition, inputs, blocks: [...definition.blocks.filter(block => block.kind !== 'action'), ...kept] }, stepOf };
}
