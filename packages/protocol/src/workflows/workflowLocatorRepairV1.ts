import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { WorkflowArtifactRevisionV1Schema } from './workflowIdsV1.js';
import { WorkflowRepositoryDigestV1Schema } from './workflowDefinitionRefV1.js';
import { WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1 } from '../actions/actionIds.js';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '../actions/actionIdsBrowser.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { WorkflowInvocationRecordIdSchema, WorkflowRunIdV1Schema } from './workflowIdsV1.js';
import { deriveWorkflowReplacementId } from './workflowInvocationIdentityV1.js';
import { readBrowserVoiceActionBindingV1 } from '../actions/actionIdsBrowser.js';
import { normalizeBrowserAutomationLocator } from '../browser/automation/locators.js';
import { BrowserOpenViewCommandV1Schema } from '../browser/control/v1.js';
import { BrowserViewportEmulationV1Schema } from '../browser/input/v1.js';
import { BrowserExternalUrlTargetV1Schema } from '../browser/target/v1.js';
import { isJsonObject, projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonObject, type JsonValue } from '../json/strictJsonValue.js';
import { readAuthoredSessionModelSelection } from '../teams/credentials/sessionBindingIntentV1.js';
import { createWorkflowAuthoredOccurrenceLocatorV1 } from './workflowInvocationStructureV1.js';
import type { WorkflowInvocationPathV1 } from './workflowProgressV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1 } from './workflowV1.js';
import type { WorkflowResolvedStepSelectionV1 } from './workflowStepSelectionV1.js';

type Locator = string | JsonObject;
type ActionLeaf = Extract<WorkflowBlock, { kind: 'action' }>;

export function readWorkflowLocatorOperandPathV1(payloadKind: unknown) {
  if (payloadKind === 'literal') return ['input', 'payload', 'value', 'locator'] as const;
  if (payloadKind === 'object') return ['input', 'payload', 'fields', 'locator', 'value'] as const;
  return undefined;
}

export function readWorkflowLocatorV1(leaf: ActionLeaf): Locator | null {
  if (readBrowserVoiceActionBindingV1(leaf.actionId)?.access !== 'use') return null;
  const payload = leaf.input.payload;
  const value = payload?.kind === 'literal' && isJsonObject(payload.value)
    ? payload.value.locator
    : payload?.kind === 'object' && payload.fields.locator?.kind === 'literal' ? payload.fields.locator.value : undefined;
  return readLiteralLocator(value);
}

/** Input is a leaf from the canonical authored definition, before execution is resolved. */
export function fingerprintWorkflowLocatorRepairLeafV1(leaf: ActionLeaf): string | undefined {
  if (readWorkflowLocatorV1(leaf) === null) return undefined;
  const payload = leaf.input.payload;
  const withoutLocator = payload?.kind === 'literal' && isJsonObject(payload.value)
    ? { ...payload, value: { ...payload.value, locator: null } }
    : payload?.kind === 'object' && payload.fields.locator?.kind === 'literal'
      ? { ...payload, fields: { ...payload.fields, locator: { ...payload.fields.locator, value: null } } }
      : undefined;
  return computeCanonicalDomainSeparatedHexDigest('workflow.locator-repair.authored-leaf.v1', [
    createCanonicalJsonSigningInput(projectNativeJsonValueForTransport({ ...leaf, input: { ...leaf.input, payload: withoutLocator } })),
  ]);
}

function readLiteralLocator(value: JsonValue | undefined): Locator | null {
  if (typeof value !== 'string' && !isJsonObject(value)) return null;
  return normalizeBrowserAutomationLocator({ locator: value }) ? value : null;
}

/** Use the failed occurrence's retained authored graph, including the exact called definition. */
export function readWorkflowLocatorRepairTargetV1(
  root: WorkflowDefinitionV1,
  children: Readonly<Record<string, WorkflowDefinitionV1>>,
  path: WorkflowInvocationPathV1,
  reason: string | undefined,
) {
  if (reason !== 'selector_not_found' && reason !== 'selector_ambiguous') return null;
  const locateOccurrence = createWorkflowAuthoredOccurrenceLocatorV1(root, children);
  const found = locateOccurrence(path);
  if (found?.block.kind !== 'action') return null;
  const locator = readWorkflowLocatorV1(found.block);
  if (locator === null) return null;

  const childMarkerIndex = path.scope.map(marker => marker.kind).lastIndexOf('workflow');
  const childMarker = path.scope[childMarkerIndex];
  const childCall = childMarker && locateOccurrence({ blockId: childMarker.blockId, scope: path.scope.slice(0, childMarkerIndex) });
  return {
    definitionRef: childCall?.block.kind === 'workflow' ? childCall.block.workflowRef : null,
    definition: found.definition,
    path: { ...path, scope: path.scope.slice(childMarkerIndex + 1) },
    leafId: found.block.id,
    leaf: found.block,
    locator,
  };
}

type WorkflowLocatorRepairTargetV1 = NonNullable<ReturnType<typeof readWorkflowLocatorRepairTargetV1>>;

export function replaceWorkflowLocatorV1(target: WorkflowLocatorRepairTargetV1, locator: Locator): WorkflowDefinitionV1 | null {
  if (readLiteralLocator(locator) === null || sameStrictJsonValue(target.locator, locator)) return null;
  const definition = structuredClone(target.definition);
  const occurrence = createWorkflowAuthoredOccurrenceLocatorV1(definition, {})(target.path);
  if (occurrence?.block.kind !== 'action') return null;
  const payload = occurrence.block.input.payload;
  if (payload?.kind === 'literal' && isJsonObject(payload.value)) {
    occurrence.block.input.payload = { ...payload, value: { ...payload.value, locator } };
  } else if (payload?.kind === 'object') {
    occurrence.block.input.payload = { ...payload, fields: { ...payload.fields, locator: { kind: 'literal', value: locator } } };
  } else return null;

  return definition;
}

export const WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1 = 'find_replacement';

export const WorkflowLocatorRepairOccurrencesV1Schema = lazyZodSchema(() =>
  z.array(WorkflowInvocationRecordIdSchema).check(z.minLength(1), z.refine(ids => new Set(ids).size === ids.length)));

export const WorkflowLocatorRepairAcceptV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  occurrences: WorkflowLocatorRepairOccurrencesV1Schema,
}));

export const WorkflowLocatorRepairSearchV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowLocatorRepairAcceptV1Schema.shape,
  previousSearchRunId: z.optional(WorkflowRunIdV1Schema),
}));

export const WorkflowLocatorV1Schema = lazyZodSchema(() => z.union([z.string(), z.record(z.string(), StrictJsonValueSchema)])
  .check(z.refine(locator => readLiteralLocator(locator) !== null)));

const capturedLocatorFields = () => ({
  occurrence: WorkflowInvocationRecordIdSchema,
  definitionRef: z.string(),
  leafId: z.string(),
  oldLocator: WorkflowLocatorV1Schema,
});
const locatorRepairCapture = <Extra extends z.core.$ZodShape>(extra: Extra) => z.union([
  z.strictObject({ ...capturedLocatorFields(), ...extra, digest: WorkflowRepositoryDigestV1Schema }),
  z.strictObject({ ...capturedLocatorFields(), ...extra, revision: WorkflowArtifactRevisionV1Schema }),
  // The version the Run was accepted with, where the Run doesn't record which one that was.
  z.strictObject({ ...capturedLocatorFields(), ...extra }),
]);
const WorkflowLocatorRepairCaptureV1Schema = lazyZodSchema(() => locatorRepairCapture({}));
const locatorRepairBrowserFields = () => ({
  browserOpen: z.optional(z.strictObject({
    targetId: BrowserExternalUrlTargetV1Schema.shape.targetId,
    url: z.optional(BrowserExternalUrlTargetV1Schema.shape.url),
    profileId: BrowserOpenViewCommandV1Schema.shape.profileId,
  })),
  browserViewport: z.optional(BrowserViewportEmulationV1Schema),
});
const WorkflowLocatorRepairSearchTargetV1Schema = lazyZodSchema(() => locatorRepairCapture(locatorRepairBrowserFields()));

const WorkflowLocatorRepairSourceRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('no_repair'),
  occurrence: WorkflowInvocationRecordIdSchema,
  oldLocator: WorkflowLocatorV1Schema,
  reason: z.literal('source_refused'),
  errorCode: z.string(),
}));

export const WorkflowLocatorRepairStepV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('locator_repair.v1'),
  ...WorkflowLocatorRepairSearchV1Schema.shape,
  targets: z.array(WorkflowLocatorRepairSearchTargetV1Schema),
  refusals: z.optional(z.array(WorkflowLocatorRepairSourceRefusalV1Schema)),
}));
export type WorkflowLocatorRepairStepV1 = z.infer<typeof WorkflowLocatorRepairStepV1Schema>;
export type WorkflowLocatorRepairBrowserCaptureV1 = Pick<WorkflowLocatorRepairStepV1['targets'][number],
  'browserOpen' | 'browserViewport'>;

export function projectWorkflowLocatorRepairSourceV1(
  { browserOpen: _browserOpen, browserViewport: _browserViewport, ...source }: WorkflowLocatorRepairStepV1['targets'][number],
): z.infer<typeof WorkflowLocatorRepairCaptureV1Schema> {
  return source;
}

const reason = () => z.string().check(z.refine(reason => Boolean(reason.trim())));

export const WorkflowLocatorRepairAnswerV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ occurrence: WorkflowInvocationRecordIdSchema, locator: WorkflowLocatorV1Schema, reason: reason(),
    requestId: z.string().check(z.minLength(1)) }),
  // An Agent may also say a plain yes here and explain it beside it. That is still a clear answer.
  z.object({ occurrence: WorkflowInvocationRecordIdSchema, noRepair: z.union([reason(), z.literal(true)]), reason: z.optional(reason()) }),
]));

export const WorkflowLocatorRepairResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('locator_repair.v1'),
  repairs: z.array(z.union([
    z.strictObject({ kind: z.literal('verified'), occurrence: WorkflowInvocationRecordIdSchema,
      locator: WorkflowLocatorV1Schema, reason: reason(), source: WorkflowLocatorRepairCaptureV1Schema }),
    z.strictObject({ kind: z.literal('no_repair'), occurrence: WorkflowInvocationRecordIdSchema,
      reason: z.enum(['no_answer', 'no_replacement', 'browser_proof_unavailable', 'browser_proof_stale']), explanation: z.optional(reason()) }),
    WorkflowLocatorRepairSourceRefusalV1Schema,
  ])),
}));
export type WorkflowLocatorRepairResultV1 = z.infer<typeof WorkflowLocatorRepairResultV1Schema>;

export function workflowLocatorRepairViewIdV1(ordinal: number): string {
  return `locator-repair-${ordinal + 1}`;
}

export function workflowLocatorRepairSearchRunIdV1(runId: string, previousSearchRunId?: string): string {
  return deriveWorkflowReplacementId(previousSearchRunId === undefined
    ? ['workflow.locator_repair', runId]
    : ['workflow.locator_repair', runId, previousSearchRunId]);
}


/** The Run that accepting these repairs of one search starts. A reopened page or another device finds it by this id. */
export function workflowLocatorRepairAcceptedRunIdV1(searchRunId: string, occurrences: readonly string[]): string {
  return deriveWorkflowReplacementId([WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, searchRunId, [...occurrences].sort()]);
}

export function workflowLocatorRepairDefinitionV1(
  search: z.infer<typeof WorkflowLocatorRepairSearchV1Schema>,
  targets: readonly unknown[],
  tests: readonly WorkflowDefinitionV1[],
  selection?: Pick<WorkflowResolvedStepSelectionV1, 'agentTarget' | 'modelSelection' | 'connectedServices' | 'teamCredentialBindings'>,
  refusals: NonNullable<WorkflowLocatorRepairStepV1['refusals']> = [],
): WorkflowDefinitionV1 {
  const modelSelection = selection && readAuthoredSessionModelSelection(selection);
  const marker = WorkflowLocatorRepairStepV1Schema.parse({
    kind: 'locator_repair.v1', ...search, targets, ...(refusals.length > 0 ? { refusals } : {}),
  });
  const instructions = targets.map((_, index) => {
    const target = marker.targets[index];
    const test = tests[index];
    const leaf = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(test)).find(block => block.id === target.leafId);
    return { occurrence: target.occurrence, viewId: workflowLocatorRepairViewIdV1(index), leafId: target.leafId,
      failedStep: leaf?.kind === 'action' ? { name: leaf.name, actionId: leaf.actionId } : undefined,
      oldLocator: target.oldLocator, oldControl: normalizeBrowserAutomationLocator({ locator: target.oldLocator }), test };
  });
  return { version: 1, inputs: [{ name: 'repair', valueType: 'json', required: true }], defaults: {}, blocks: [{
    kind: 'step', id: WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1, name: 'Find replacement locators',
    execution: {
      ...(selection?.agentTarget !== undefined ? { agentTarget: selection.agentTarget } : {}),
      ...(modelSelection !== undefined ? { modelSelection } : {}),
      ...(selection?.connectedServices !== undefined ? { connectedServices: selection.connectedServices } : {}),
      conversation: { kind: 'fresh' },
      permissionMode: 'read-only',
    },
    document: { references: [], attachments: [], text: [
      'Investigate the failed Browser locators in the listed tests. Do not edit any files or change a test expectation.',
      'For each occurrence, use its named Browser view in your Session. Replay the steps before the failed step, then inspect the open page.',
      'Work out what the failed step was meant to do from its saved title, action, original locator and the steps and expectations around it. Use the original role, name and page context when available.',
      'Only propose a control when the evidence shows it has the same purpose and effect in this test, including what it acts on. A rename can fit when the surrounding UI and behavior support it. A similar label, the same role or a single match alone is insufficient.',
      'If there is no equivalent control or the evidence is insufficient, return {occurrence,noRepair}. Write noRepair as one short plain sentence for the person who owns the test: what you found and why it does not do this job. For example, a control that saves invoice filters cannot stand in for one that exports a CSV.',
      `Once you have identified an equivalent control, confirm it matches exactly once with ${BROWSER_AUTOMATION_CHECK_ACTION_ID_V1} on that view using payload {locator,expect:{kind:"count",value:1}}. This check only confirms that the locator is unique.`,
      'Answer with one JSON object. Its repairs array lists {occurrence,locator,reason,requestId} or {occurrence,noRepair}. For a replacement, explain the evidence that it performs the same job. The requestId is for the uniqueness check.',
      'Write each reason as one short plain sentence for the person who owns the test: what changed on the page and why this control does the same job, with its visible name, such as: The button is now called "Keep filter" and still saves the filter.',
      'Leave selectors, Action names and check results out of the reason.',
      JSON.stringify(instructions),
    ].join('\n') },
    input: [{ kind: 'literal', value: StrictJsonValueSchema.parse(marker) }],
    result: { kind: 'json', schema: { type: 'object', additionalProperties: true } },
  }] };
}

export function readWorkflowLocatorRepairSearchStepV1(definition: WorkflowDefinitionV1) {
  const step = definition.blocks.length === 1 ? definition.blocks[0] : undefined;
  if (step?.kind !== 'step' || step.id !== WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1 || step.execution?.conversation?.kind !== 'fresh') return null;
  const input = step.input?.[0];
  const marker = WorkflowLocatorRepairStepV1Schema.safeParse(input?.kind === 'literal' ? input.value : undefined);
  return marker.success ? { step, marker: marker.data } : null;
}
