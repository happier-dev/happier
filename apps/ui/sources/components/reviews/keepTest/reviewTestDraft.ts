import type { SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { isBundledAgentId } from '@happier-dev/agents';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, readBrowserVoiceActionBindingV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { BrowserAutomationActionKindV1Schema, BrowserAutomationActionRequestV1Schema, BrowserCheckPayloadV1Schema, hasPortableBrowserAutomationOperandsV1, type BrowserCheckExpectationV1 } from '@happier-dev/protocol/browser/automation/v1';
import { workflowTestCheckResultContractV1 } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { WorkflowReviewCaptureResultV1 } from '@happier-dev/protocol/workflows/workflowDiscussionCaptureV1';
import type { WorkflowActionLeafV1, WorkflowDefinitionV1, WorkflowInputDefinition, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

import type { AgentId } from '@/agents/catalog/catalog';
import { readTryItActionUrl } from '../tryIt/tryItReport';

type Captured = WorkflowReviewCaptureResultV1['drafts'][number];

/** What the person decided for a step that can't be replayed as the tester did it, or whose text stays out of the test. */
export type ReviewTestDecision = 'agent' | 'secret' | 'leave_out';
/** By step key; by `reviewTestCheckKey` where the question is who checks the step, and `leave_out` leaves only the check out. */
export type ReviewTestDecisions = Readonly<Record<string, ReviewTestDecision | undefined>>;

/** A text of the tester's that the saved test contains. */
export type ReviewTestText = Readonly<{
  /** The recorded Action it belongs to, by its place in the step. */
  at: number;
  does: 'types' | 'chooses' | 'opens' | 'expects';
  value: string;
  /** One more key of the text before it: a PIN pressed key by key is one text. */
  continues: boolean;
  /** An address in the app: the test has it at its own one. */
  inApp: boolean;
  /** Read from the tester's Session for this sheet alone: the input it becomes the value of, and that value. */
  proposed: Readonly<{ inputName: string; inputValue: WorkflowInputDefinition['default'] }> | null;
}>;

export type ReviewTestStep = Readonly<{
  key: string;
  step: ReviewTryItStepResultV1;
  /** Set while the captured steps alone don't replay it. */
  open: 'agent' | 'secret' | null;
  /** Why it is open: a secret was entered, a protected field was used, its text can't be read, it was kept back, it can't be replayed, or the tester didn't get to do it. */
  why: 'secret' | 'protected' | 'unreadable' | 'withheld' | 'agent' | 'notDone' | null;
  /** A Saved Secret can stand in for what was entered. */
  takesSecret: boolean;
  /** The recorded page checks this step replays. */
  checks: number;
  /** Nothing recorded proves what the tester reported (`step`), or what the whole test comes to (`test`). */
  needsCheck: Readonly<{ of: 'step' | 'test'; expected: string; /** The tester didn't say what to expect, so the person does. */ written: boolean }> | null;
  texts: readonly ReviewTestText[];
  /** Actions of the captured definition that replay it, in order, with their place in the step. */
  leaves: readonly Readonly<{ leaf: WorkflowActionLeafV1; at: number }>[];
  /** Places of the recorded Actions that nothing replays. */
  missing: readonly number[];
  /** The input the capture names for the secret entered at a place. */
  secretInputs: ReadonlyMap<number, string>;
}>;

export const reviewTestStepKey = (step: Pick<ReviewTryItStepResultV1, 'stepId' | 'occurrence'>): string =>
  step.occurrence === 1 ? step.stepId : `${step.stepId}:${step.occurrence}`;

export const reviewTestCheckKey = (step: Pick<ReviewTestStep, 'key'>): string => `${step.key}:check`;

const actionKind = (action: ReviewTryItStepResultV1['actions'][number]) => readBrowserVoiceActionBindingV1(action.actionId)?.kind;
const isFill = (action: ReviewTryItStepResultV1['actions'][number] | undefined): boolean => {
  const kind = action && actionKind(action);
  return kind === 'type' || kind === 'setValue' || isKey(action);
};
/** A single printable key, which is kept back like typed text; Enter and shortcuts are not. */
const isKey = (action: ReviewTryItStepResultV1['actions'][number] | undefined): boolean =>
  action?.withheldOperand !== undefined && actionKind(action) === 'press';
/** Where the keys pressed one after another begin, for any place among them; every other Action stands alone. */
function readProtectedLocator(action: ReviewTryItStepResultV1['actions'][number] | undefined): string | undefined {
  const operand = action?.withheldOperand;
  return operand?.protection === 'protected' ? operand.locator : undefined;
}

function entryStart(step: ReviewTryItStepResultV1, at: number): number {
  const locator = readProtectedLocator(step.actions[at]);
  let start = at;
  while (isKey(step.actions[start]) && isKey(step.actions[start - 1])
    && readProtectedLocator(step.actions[start - 1]) === locator) start -= 1;
  return start;
}

const checkOf = (of: 'step' | 'test', expected: string | undefined): ReviewTestStep['needsCheck'] => ({ of, expected: expected ?? '', written: expected === undefined });

/** Whether a Saved Secret stands in for what was entered at a place: everything else the step holds stays in the test. */
export function isSecretPlace(item: Pick<ReviewTestStep, 'step' | 'open' | 'missing'>, at: number): boolean {
  const start = entryStart(item.step, at);
  return item.open === null ? isFill(item.step.actions[at]) : item.missing.some(place => entryStart(item.step, place) === start);
}

/** The captured definition read back per step of the report: each recorded Action became one leaf or one open entry. */
export function readReviewTestSteps(captured: Captured, steps: readonly ReviewTryItStepResultV1[]): readonly ReviewTestStep[] {
  const leaves = captured.definition?.blocks.filter((block): block is WorkflowActionLeafV1 => block.kind === 'action') ?? [];
  let next = 0;
  const read = steps.map((step): ReviewTestStep => {
    const own = <T extends Readonly<{ stepId?: string; occurrence?: number }>>(items: readonly T[] | undefined) =>
      items?.filter(item => item.stepId === step.stepId && item.occurrence === step.occurrence) ?? [];
    const issues = own(captured.unresolved);
    const unproven = issues.find(item => item.reason === 'needs_check');
    const open = issues.filter(item => item !== unproven);
    const proposals = own(captured.proposedOperands);
    const proposalOf = (at: number) => proposals.find(item => item.requestId === step.actions[at]?.requestId);
    const placed = open.flatMap(item => item.actionIndex === undefined ? [] : [item.actionIndex]);
    const keptBack = step.actions.flatMap((action, at) => (action.input === undefined || action.withheldOperand) && !proposalOf(at) ? [at] : []);
    // A capture without places: the Actions kept back are the gaps where they account for every one of them.
    const missing = placed.length === open.length ? placed : keptBack.length === open.length ? keptBack : [];
    const replayed = leaves.slice(next, next + Math.max(0, step.actions.length - open.length));
    next += replayed.length;
    const places = step.actions.flatMap((_, at) => missing.includes(at) ? [] : [at]);
    const ownLeaves = replayed.map((leaf, index) => ({ leaf, at: places[index]! }));
    const isSecret = (at: number) => open.some(item => item.reason === 'needs_saved_secret' && (item.actionIndex === at || placed.length === 0 && missing.length === open.length));
    const onlyFills = missing.length > 0 && missing.every(at => isSecret(at) || isFill(step.actions[at]));
    const withheld = keptBack.some(at => step.actions[at]!.status === 'succeeded' && (isFill(step.actions[at]) || actionKind(step.actions[at]!) === 'navigate'));
    const has = (reason: Captured['unresolved'][number]['reason']) => open.some(item => item.reason === reason);
    const texts = missing.length === open.length ? places.flatMap((at, index) => {
      const text = readText(step, at, proposalOf(at));
      return text ? [{ ...text, continues: places[index - 1] === at - 1 && entryStart(step, at) < at }] : [];
    }) : [];
    return { key: reviewTestStepKey(step), step, leaves: ownLeaves, missing, texts,
      checks: replayed.filter(leaf => leaf.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1).length,
      open: open.length === 0 ? null : onlyFills && (has('needs_saved_secret') || has('protected_operand')) ? 'secret' : 'agent',
      why: open.length === 0 ? null : has('needs_saved_secret') ? 'secret' : has('protected_operand') ? 'protected'
        : has('session_operand_unavailable') ? 'unreadable' : withheld ? 'withheld'
        : (step.verdict === 'could_not_do' || step.verdict === 'not_run') && !step.actions.some(action => action.status === 'succeeded') ? 'notDone' : 'agent',
      takesSecret: open.length > 0 ? onlyFills && (withheld || has('needs_saved_secret') || has('protected_operand')) : texts.filter(text => text.does === 'types' && !text.continues).length === 1,
      secretInputs: new Map(open.flatMap(item => item.actionIndex === undefined || item.suggestedInput === undefined ? [] : [[item.actionIndex, item.suggestedInput]])),
      needsCheck: unproven ? checkOf('step', unproven.expected) : null };
  });
  const last = read.at(-1);
  // Nothing in the whole test checks anything: that is asked once, where the test ends.
  const unchecked = captured.unresolved.find(item => item.stepId === undefined && item.reason === 'needs_check');
  return last && unchecked && read.every(item => item.needsCheck === null) ? [...read.slice(0, -1), { ...last, needsCheck: checkOf('test', unchecked.expected) }] : read;
}

/** Who checks the step is asked once it is clear that nobody does: an Agent that does the step checks it too. */
export function asksForCheck(item: ReviewTestStep, decisions: ReviewTestDecisions): boolean {
  const decision = decisions[item.key];
  return item.needsCheck !== null && (decision === 'secret' || decision === undefined && item.open === null);
}

export function isUndecided(item: ReviewTestStep, decisions: ReviewTestDecisions): boolean {
  if (item.open !== null && decisions[item.key] === undefined) return true;
  const check = decisions[reviewTestCheckKey(item)];
  // A check of nothing in particular is none.
  return asksForCheck(item, decisions) && (check === undefined || check === 'agent' && !item.needsCheck?.expected.trim());
}

/** Each run looks whether the step came out as the tester expected: by its recorded check, or by the Agent that does it. */
export function isStepChecked(item: ReviewTestStep, decisions: ReviewTestDecisions): boolean {
  const decision = decisions[item.key];
  if (decision === 'agent') return Boolean(item.step.expected);
  if (decision === 'leave_out' || item.open && decision === undefined) return false;
  return asksForCheck(item, decisions) ? decisions[reviewTestCheckKey(item)] === 'agent' : item.checks > 0 && item.step.verification !== 'self_reported';
}

/** Whether anything of the scenario is left to replay or decide. */
export function canKeepReviewTest(captured: Captured): boolean {
  return captured.definition !== null && (captured.definition.blocks.length > 1 || captured.unresolved.length > 0);
}

const recordedUrl = (step: ReviewTryItStepResultV1, index?: number): URL | null => {
  for (const action of index === undefined ? step.actions : step.actions.slice(index, index + 1)) {
    const url = readTryItActionUrl(action);
    if (url) return url;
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

/** What a recorded check expects. */
function recordedCheck({ actionId, input: recorded }: ReviewTryItStepResultV1['actions'][number]): BrowserCheckExpectationV1 | undefined {
  if (actionId !== BROWSER_AUTOMATION_CHECK_ACTION_ID_V1) return undefined;
  const request = BrowserAutomationActionRequestV1Schema.safeParse(recorded);
  return BrowserCheckPayloadV1Schema.safeParse(request.success ? request.data.payload : recorded).data?.expect;
}

const isUrl = (value: string) => /^https?:\/\//i.test(value);

type Proposal = NonNullable<Captured['proposedOperands']>[number];
function readText(step: ReviewTryItStepResultV1, at: number, proposal: Proposal | undefined): Omit<ReviewTestText, 'continues'> | null {
  const action = step.actions[at]!;
  const kind = actionKind(action);
  const does = isFill(action) ? 'types' : kind === 'select' ? 'chooses' : kind === 'navigate' ? 'opens' : kind === 'check' ? 'expects' : null;
  if (!does) return null;
  if (proposal) {
    const { inputName, inputValue = proposal.value, value } = proposal;
    const ofPage = inputValue !== null && typeof inputValue === 'object' && 'kind' in inputValue && inputValue.kind === 'url';
    return { at, does, value, inApp: (does === 'opens' || ofPage) && isUrl(value), proposed: { inputName, inputValue } };
  }
  const request = BrowserAutomationActionRequestV1Schema.safeParse(action.input).data;
  const expected = recordedCheck(action);
  const value = does === 'opens' ? recordedUrl(step, at)?.href : does === 'expects' ? expected && 'value' in expected ? expected.value : undefined
    : request?.actionKind === 'type' ? request.payload.text : request?.actionKind === 'setValue' || request?.actionKind === 'select' ? request.payload.value : undefined;
  return typeof value === 'string' ? { at, does, value, inApp: (does === 'opens' || expected?.kind === 'url') && isUrl(value), proposed: null } : null;
}

/** The text as the test holds it at its own address; nothing while each run asks for the address. */
export function writtenText(text: ReviewTestText, address: string): string | null {
  if (!text.inApp) return text.value;
  return address ? onAddress(new URL(text.value), address) : null;
}

const input = (name: string) => ({ kind: 'input', name } as const);
const fallback = (declared: WorkflowInputDefinition, value: WorkflowInputDefinition['default']): WorkflowInputDefinition =>
  ({ ...declared, required: false, default: value });

const agentTargetOf = (agentId: AgentId | null) => agentId && isBundledAgentId(agentId)
  ? { kind: 'agent' as const, identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId] } : null;

function agentStep(item: ReviewTestStep, id: string, task: 'step' | 'secret' | 'check', agentId: AgentId | null, inputs: WorkflowStep['input']): WorkflowStep {
  const { title } = item.step;
  const secret = task === 'secret';
  const expected = secret ? undefined : (task === 'check' ? item.needsCheck?.expected : item.step.expected)?.trim();
  const agentTarget = agentTargetOf(agentId);
  const text = [
    { step: `Do one step of a test in the browser page that is already open: “${title}”.`,
      secret: `Do only the confidential fill in the browser page that is already open, for “${title}”.`,
      check: 'Look at the browser page that is already open and change nothing in it.' }[task],
    ...(!secret && expected ? [`${task === 'check' ? 'This' : 'Then this'} must hold: ${expected}`] : []),
    'The inputs are the browser session ID and the view ID of that page. Work only in it, with the Browser Actions.',
    ...(secret ? ['The third input names a Saved Secret. Enter it with the confidential secret fill; never ask for, read or repeat its value.'] : []),
    expected
      ? 'After observing the page, return a check with met (true if the expectation holds, false if it does not), expected (the expectation), and observed (what you saw). If you could not observe it, explain why without returning a check.'
      : `Report completion only if ${secret ? 'the fill succeeds' : 'the step is done'}. If it fails, say why.`,
  ].join('\n');
  return { kind: 'step', id, name: title, document: { text, references: [], attachments: [] },
    execution: agentTarget ? { agentTarget } : { participant: input('agent') },
    input: inputs,
    result: expected ? workflowTestCheckResultContractV1()
      : { kind: 'json', schema: { type: 'object', required: ['completed'], additionalProperties: false,
        properties: { completed: { type: 'boolean', const: true } } } } };
}

/** An older capture tied each leaf to the last. A portable leaf can stand alone when its predecessor is left out. */
function withoutLegacyCaptureGeneration(leaf: WorkflowActionLeafV1, action: ReviewTryItStepResultV1['actions'][number],
  text: ReviewTestText | undefined): WorkflowActionLeafV1 {
  const { navigationGeneration, payload, ...otherInputs } = leaf.input;
  if (navigationGeneration?.kind !== 'result' || !payload || leaf.input.dialogResponse) return leaf;
  const authoredKind = leaf.input.actionKind;
  const kind = authoredKind?.kind === 'literal' ? BrowserAutomationActionKindV1Schema.safeParse(authoredKind.value).data : undefined;
  const operands = payload.kind === 'literal' ? readRecord(payload.value)
    : payload.kind === 'object' ? Object.fromEntries(Object.entries(payload.fields).map(([field, reference]) => [
      field, reference.kind === 'literal' ? reference.value : field === 'expect' ? text?.proposed?.inputValue ?? recordedCheck(action) : undefined,
    ])) : null;
  if (!kind || !operands || !hasPortableBrowserAutomationOperandsV1({ actionKind: kind, payload: operands })) return leaf;
  return { ...leaf, input: { ...otherInputs, payload } };
}

/**
 * The definition the person saves: the captured one with their decisions. A step given to an Agent is done by it whole,
 * a Saved Secret replaces only what was entered, at its place, and a step left out is gone whole.
 */
export function buildReviewTest(params: Readonly<{
  definition: WorkflowDefinitionV1;
  steps: readonly ReviewTestStep[];
  decisions: ReviewTestDecisions;
  /** The app's address (a whole URL); empty asks for it at each run. */
  address: string;
  agentId: AgentId | null;
  savedSecrets?: ReadonlyMap<string, SharedSavedSecretReferenceSelectionV1>;
}>): Readonly<{ definition: WorkflowDefinitionV1;
  /** The step of the report that each block replays, by the block's id. */
  stepOf: ReadonlyMap<string, string>;
  /** How many of the tester's expectations each run measures. */
  checks: number;
  /** The blocks that settle their step: its one recorded check, or the Agent that does or checks the step. */
  decidedBy: ReadonlySet<string> }> {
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
  const decidedBy = new Set<string>();
  const secrets: WorkflowInputDefinition[] = [];
  const captureNames = new Set(steps.flatMap(item => [...item.secretInputs.values()]));
  // An ordinary text the person takes out for a secret has no input of the capture's: it goes on in the capture's own count.
  const freeSecretName = (): string => {
    const taken = (name: string) => captureNames.has(name) || secrets.some(secret => secret.name === name);
    let name = 'saved_secret';
    for (let count = 2; taken(name); count += 1) name = `saved_secret_${count}`;
    return name;
  };
  let checks = 0;
  steps.forEach((item, index) => {
    const decision = decisions[item.key] ?? (item.open ? 'leave_out' : null);
    let entered = 0;
    const addReplacement = (id: string, task: 'step' | 'secret' | 'check', at?: number) => {
      const secret = task === 'secret' ? item.secretInputs.get(at!) ?? freeSecretName() : null;
      if (secret) {
        entered += 1;
        const reference = params.savedSecrets?.get(secret);
        secrets.push({ name: secret, valueType: 'json', required: reference === undefined, inputType: { hostType: 'savedSecretReference' },
          ...(reference === undefined ? {} : { default: reference }),
          presentation: { title: entered === 1 ? item.step.title : `${item.step.title} (${entered})` } });
      }
      stepOf.set(id, item.key);
      const expected = task === 'check' ? item.needsCheck?.expected : task === 'step' ? item.step.expected : undefined;
      if (expected?.trim()) decidedBy.add(id);
      const locator = at === undefined ? undefined : readProtectedLocator(item.step.actions[at]);
      if (secret && locator) {
        kept.push({ kind: 'action', id, actionId: BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, input: {
          locator: { kind: 'literal', value: locator },
          savedSecretReference: input(secret),
        } });
      } else {
        kept.push(agentStep(item, id, task, agentId, [...browser, ...(secret ? [input(secret)] : [])]));
      }
    };
    if (decision === 'leave_out' || decision === 'agent') {
      for (const { leaf } of item.leaves) dropped.add(leaf.id);
      if (decision === 'agent') addReplacement(`agent_${index + 1}`, 'step');
      return;
    }
    checks += item.checks;
    item.step.actions.forEach((action, at) => {
      const leaf = item.leaves.find(own => own.at === at)?.leaf;
      if (decision === 'secret' && isSecretPlace(item, at)) {
        if (leaf) dropped.add(leaf.id);
        // Keys pressed one after another are one secret, entered once.
        if (entryStart(item.step, at) === at) {
          const prefix = readProtectedLocator(action) ? 'fill' : 'agent';
          addReplacement(`${prefix}_${index + 1}_${at + 1}`, 'secret', at);
        }
        return;
      }
      if (!leaf) return;
      stepOf.set(leaf.id, item.key);
      if (actionKind(action) === 'check') decidedBy.add(leaf.id);
      const text = item.texts.find(own => own.at === at);
      kept.push(withoutLegacyCaptureGeneration(leaf, action, text));
      const written = text ? writtenText(text, address) : null;
      if (!text || written === null) return;
      const expected = text.does === 'expects' ? text.proposed?.inputValue ?? recordedCheck(action) : null;
      defaults.set(text.proposed?.inputName ?? `${leaf.id}_${text.does === 'expects' ? 'expected' : 'url'}`,
        expected !== null && typeof expected === 'object' ? { ...expected, value: written } : written);
    });
    if (asksForCheck(item, decisions) && decisions[reviewTestCheckKey(item)] === 'agent') { checks += 1; addReplacement(`check_${index + 1}`, 'check'); }
  });
  const inputs = definition.inputs.flatMap((declared): WorkflowInputDefinition[] => {
    if (declared.name === 'saved_secret' || captureNames.has(declared.name)) return [];
    if (declared.name === 'app_url') return [address ? fallback(declared, address) : declared];
    if (dropped.has(declared.name.replace(/_(url|expected|operand)$/, ''))) return [];
    const value = defaults.get(declared.name);
    return [value === undefined ? declared : fallback(declared, value)];
  });
  inputs.push(...secrets);
  if (kept.some(block => block.kind === 'step' && block.execution?.participant)) {
    inputs.push({ name: 'agent', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } });
  }
  // No recorded step asks an Agent. "Find a repair" does later: this one has just worked with the app, while the default one may be missing there.
  const repairAgent = agentTargetOf(agentId);
  return { definition: { ...definition, inputs, ...(repairAgent ? { defaults: { ...definition.defaults, agentTarget: repairAgent } } : {}), blocks: [...definition.blocks.filter(block => block.kind !== 'action'), ...kept] }, stepOf, checks, decidedBy };
}
