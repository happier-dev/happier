import { ACTION_INVOKE_ACTION_ID_V1 } from '../actions/invokeActionIdV1.js';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '../actions/projectActionIdsV1.js';
import { DISCUSSION_READ_ACTION_ID_V1 } from '../discussions/actionIds.js';
import { readWorkflowShellCommandInputV1 } from './workflowMachineCommandInputV1.js';
import { WorkflowStarterOriginV1Schema } from './workflowStarterOriginV1.js';
import { WORKFLOW_SESSION_CONTEXT_FIELD_TYPES_V1 } from './workflowReferenceV1.js';
import { declaresWorkflowReadingReportV1, isWorkflowReadingReportActionV1,
  WORKFLOW_READING_RESULT_FIELD_V1 } from './workflowReportDeclarationV1.js';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '../actions/actionIdsBrowser.js';
import { BrowserRequestRulesV1Schema } from '../browser/requestRules/v1.js';
import { readWorkflowBrowserDefaultFieldsV1 } from '../actions/specs/browser.js';
import { resolveAutomationEventFilterScalarLeafV1, resolveAutomationEventPayloadSchemaPathV1 } from '../automations/automationEventV1.js';
import type { WorkflowTriggerEventDeclarationV1 } from './workflowTriggerEventReferenceV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { findActionSpec, hasRegisteredActionOptionsSourceId } from '../actions/actionSpecs.js';
import { resolveWorkflowActionInputV1 } from '../actions/actionCatalog.js';
import { resolveEffectiveActionInputFields } from '../actions/actionInputHintsRuntime.js';
import { projectActionInputIssueMessage, readActionInputFieldNames } from '../actions/executor/actionInputValidation.js';
import { readInputPath } from '../inputs/inputPredicates.js';
import { readWorkflowLocatorRepairSearchStepV1 } from './workflowLocatorRepairV1.js';

import {
  WorkflowBlockSchema,
  WorkflowIngressSchema,
  WorkflowDefinitionPurposeV1Schema,
  WorkflowSavedFromV1Schema,
  omitWorkflowSavedFromV1,
  WorkflowPullRequestPolicyV1Schema,
  WorkflowTestPathPatternsV1Schema,
  WorkflowInputDefinitionSchema,
  WorkflowDefaultsV1Schema,
  WORKFLOW_AGENT_STEP_ONLY_SELECTION_FIELD_IDS,
  workflowChildLists,
  workflowDefinitionInvocationBlocksV1,
  workflowGroupInvocationBlocksV1,
  workflowProducerMayNotHaveRunV1,
  workflowRootHandlerStartV1,
  canWorkflowBlockProduceWorkspaceV1,
  type WorkflowActionFieldBindingV1,
  type WorkflowBlock,
  type WorkflowEvaluatorLeafV1,
  type WorkflowInputDefinition,
  type WorkflowDefinitionV1,
  type WorkflowIngressContextV1,
  type WorkflowStep,
  type WorkflowStepSelectionV1,
  type WorkflowLeafV1,
  type WorkflowTargetValidationState,
  type WorkflowValidationIssue,
  type WorkflowValidationIssueCode,
  type WorkflowValidationResult,
} from './workflowV1.js';
import {
  collectWorkflowConditionValueReferences, isWorkflowSeriesCondition,
  selectWorkflowLexicalScope, selectWorkflowLoopTrailingScope,
  WorkflowAuthoredResultReferenceSchema,
  WorkflowValueReferenceSchema,
  type WorkflowCondition,
  type WorkflowLexicalScope,
  type WorkflowReferenceScope,
  type WorkflowValueReference,
} from './workflowReferenceV1.js';
import { workflowBodyOwnsConversation } from './workflowInvocationStructureV1.js';
import { readWorkflowWorkspaceProducerRef } from './workflowWorkspaceV1.js';
import {
  createWorkflowResultFieldLocator, findWorkflowStepFailureOwnerId, getWorkflowDraftBlockIndex,
  readWorkflowAuthoredComparisonField, readWorkflowAuthoredInputType, readWorkflowAuthoredItemType, resolveWorkflowDraftResultPathTarget,
  resolveWorkflowItemsReferenceInScope, walkWorkflowBlocks,
} from './workflowDefinitionEditV1.js';
import { findInvalidWorkflowCodeResultDeclaration, projectWorkflowBlockResultFields, readWorkflowClosedResultFieldNames } from './workflowResultFieldsV1.js';
import { areSameAgentRoutingIdentityV1, buildQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import type { AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from './workflowStepSelectionV1.js';
import { WorkflowRoleV1Schema } from '../prompts/roles/rolesV1.js';
import { MENTION_KIND_V1 } from '../runtime/input/mentionRefV1.js';
import { readWorkflowStepInputIndexV1 } from './workflowComposerDocumentV1.js';
import { listWorkflowActionTextInputIndexesV1 } from './workflowActionTextV1.js';
import { parseWorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import { resolveBuiltinWorkflowDefinitionV1 } from './builtins/catalog.js';
import { projectActionWorkflowSelectionInputV1, readActionWorkflowTargetInputFieldV1 } from '../actions/executor/agentStartAdmission.js';
import { NotificationsDataViewOpenV1Schema } from '../account/notifications/notifyMeV1.js';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '../actions/actionIds.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/invocation.js';
import { usesOrderedWorkflowMetricAlert } from './workflowMetricAnomalyV1.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../actions/notificationConfigurationActionIds.js';

/**
 * Normalization and semantic validation for the canonical workflow definition.
 *
 * The same functions back `workflow.validate`, the editor's local feedback and
 * the Action host's pre-effect check before save or start. There is no second
 * validator: a disagreement here would be a split-brain, not a convenience.
 */

/**
 * Loose outer envelope for the ingress dialect. Its members are parsed against
 * their own canonical schemas below so each failure keeps its exact path and
 * issue code instead of collapsing into one union error.
 */
const WorkflowIngressEnvelopeSchema = lazyZodSchema(() => z.strictObject({
  version: z.optional(z.literal(1)),
  purpose: z.optional(WorkflowDefinitionPurposeV1Schema),
  pullRequests: z.optional(WorkflowPullRequestPolicyV1Schema),
  automaticLocatorRepair: z.optional(z.boolean()),
  starterOrigin: z.optional(WorkflowStarterOriginV1Schema),
  savedFrom: z.optional(WorkflowSavedFromV1Schema),
  pathPatterns: z.optional(WorkflowTestPathPatternsV1Schema),
  inputs: z.optional(z.array(WorkflowInputDefinitionSchema)),
  defaults: z.optional(z.unknown()),
  roles: z.optional(z.array(WorkflowRoleV1Schema)),
  blocks: z.array(z.unknown()).check(z.minLength(1)),
  onRunFailure: z.optional(z.array(z.unknown())),
  alwaysAtEnd: z.optional(z.array(z.unknown())),
  finalOutput: z.optional(WorkflowAuthoredResultReferenceSchema),
  observationFingerprint: z.optional(WorkflowValueReferenceSchema),
  homeViewCheck: WorkflowIngressSchema.shape.homeViewCheck,
}));

const WorkflowIngressBlocksSchema = lazyZodSchema(() => {
  const blockList = z.array(WorkflowBlockSchema);
  return z.strictObject({
    blocks: blockList,
    onRunFailure: z.optional(blockList),
    alwaysAtEnd: z.optional(blockList),
  });
});

function issue(
  code: WorkflowValidationIssueCode,
  path: string,
  message: string,
  blockId?: string,
): WorkflowValidationIssue {
  return blockId === undefined
    ? { code, path, message, severity: 'error' }
    : { code, path, message, blockId, severity: 'error' };
}

/** Escapes a path segment for the JSON-pointer-like issue path. */
function joinPath(prefix: string, ...segments: ReadonlyArray<string | number>): string {
  let path = prefix;
  for (const segment of segments) {
    path += `/${String(segment).replace(/~/g, '~0').replace(/\//g, '~1')}`;
  }
  return path;
}

// ---------------------------------------------------------------------------
// Ingress normalization
// ---------------------------------------------------------------------------

/** Escapes a container path so an assigned id stays inside `WorkflowBlockIdSchema`. */
function escapeAssignedIdPathSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9]/g, '_');
}

/**
 * Deterministic id for a string ingress block: `wf-<parent-path>-step-<ordinal>`.
 *
 * The parent path is the chain of enclosing container segments — empty at the
 * root, `<parallelId>.<branchId>` inside a branch, `<loopId>.body` inside a loop
 * body and `<ifId>.then` / `<ifId>.otherwise` inside a conditional branch — with
 * non-alphanumeric characters escaped to `_`. The algorithm never hashes prompt
 * text and never uses a database row id, so re-normalizing the same authored
 * document is a no-op and a saved document keeps its assigned ids through
 * rename and reorder.
 */
export function assignWorkflowIngressBlockId(params: Readonly<{
  parentPath: string;
  ordinal: number;
  takenIds: ReadonlySet<string>;
}>): string {
  const base = `wf-${escapeAssignedIdPathSegment(params.parentPath)}-step-${params.ordinal}`;
  if (!params.takenIds.has(base)) return base;
  let suffix = 2;
  while (params.takenIds.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** Every id an authored object block already claims, so an assigned id never collides. */
function collectAuthoredIngressIds(value: unknown, into: Set<string>): void {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      for (const entry of current) pending.push(entry);
      continue;
    }
    if (!isRecord(current)) continue;
    if (typeof current['id'] === 'string') into.add(current['id']);
    for (const entry of Object.values(current)) pending.push(entry);
  }
}

/**
 * Expands prompt-only string entries into text-only steps at every block-list
 * position, assigning each a deterministic scoped id. Structured blocks are
 * returned untouched — an authored id is never rewritten.
 */
function expandIngressStringBlocks(envelope: z.infer<typeof WorkflowIngressEnvelopeSchema>) {
  const takenIds = new Set<string>();
  collectAuthoredIngressIds([envelope.blocks, envelope.onRunFailure, envelope.alwaysAtEnd], takenIds);
  const expanded = { ...envelope };
  const pending: Array<Readonly<{
    source: readonly unknown[];
    target: unknown[];
    parentPath: string;
  }>> = [];
  for (const key of ['blocks', 'onRunFailure', 'alwaysAtEnd'] as const) {
    const source = envelope[key];
    if (source === undefined) continue;
    const target: unknown[] = new Array(source.length);
    expanded[key] = target;
    pending.push({ source, target, parentPath: key === 'blocks' ? '' : key });
  }

  while (pending.length > 0) {
    const { source, target, parentPath } = pending.pop()!;
    for (let index = 0; index < source.length; index += 1) {
      const entry = source[index];
      if (typeof entry === 'string') {
        const id = assignWorkflowIngressBlockId({ parentPath, ordinal: index, takenIds });
        takenIds.add(id);
        target[index] = {
          kind: 'step',
          id,
          document: { text: entry, references: [], attachments: [] },
          input: [],
          result: { kind: 'text' },
        } satisfies WorkflowStep;
        continue;
      }
      if (!isRecord(entry)) {
        target[index] = entry;
        continue;
      }

      const ownId = typeof entry['id'] === 'string' ? entry['id'] : '';
      if (entry['kind'] === 'parallel' && Array.isArray(entry['branches'])) {
        const branches = entry['branches'].map((branch) => {
          if (!isRecord(branch) || !Array.isArray(branch['blocks'])) return branch;
          const blocks: unknown[] = new Array(branch['blocks'].length);
          const branchId = typeof branch['id'] === 'string' ? branch['id'] : '';
          pending.push({ source: branch['blocks'], target: blocks, parentPath: `${ownId}.${branchId}` });
          return { ...branch, blocks };
        });
        target[index] = { ...entry, branches };
        continue;
      }
      const next = { ...entry };
      for (const { blocks: source, path } of workflowChildLists(entry, true)) {
        const children: unknown[] = new Array(source.length);
        let targetOwner: Record<string, unknown> = next;
        const [last, ...parents] = path.map(String).reverse();
        for (const segment of parents.reverse()) {
          const owner = targetOwner[segment];
          const copy = isRecord(owner) ? { ...owner } : {};
          targetOwner[segment] = copy;
          targetOwner = copy;
        }
        targetOwner[last!] = children;
        pending.push({ source, target: children, parentPath: `${ownId}.${path.join('.')}` });
      }
      target[index] = next;
    }
  }

  return expanded;
}

type IngressNormalizationOutcome =
  | Readonly<{ kind: 'parsed'; definition: WorkflowDefinitionV1 }>
  | Readonly<{ kind: 'issues'; issues: readonly WorkflowValidationIssue[] }>;

function mapZodIssueCode(zodIssue: z.core.$ZodIssue): WorkflowValidationIssueCode {
  const path = zodIssue.path.map((segment) => String(segment));
  if (zodIssue.code === 'unrecognized_keys') return 'unknown_field';
  if (path[0] === 'version') return 'invalid_version';
  const last = path[path.length - 1];
  if (last === 'id') return 'invalid_id';
  if (path.includes('attachments')) return 'unsupported_persisted_attachment';
  if (path.includes('maxConcurrent')) return 'invalid_max_concurrent';
  if (path.includes('repetition')) return 'invalid_repetition';
  if (path.includes('onlyWhen') || path.includes('when') || path.includes('stopWhen')) return 'invalid_condition';
  if (path.includes('result')) return 'invalid_result_contract';
  if (last === 'showProvisionalResult' && zodIssue.code === 'custom') return 'provisional_result_with_review';
  // The remaining structural failures are malformed authored values. The closed
  // Protocol union has no generic parse code, and `invalid_input` is its
  // "this authored value cannot be accepted" member.
  return 'invalid_input';
}

function issuesFromZodError(error: z.core.$ZodError<unknown>, pathPrefix = ''): readonly WorkflowValidationIssue[] {
  return error.issues.flatMap((zodIssue) => {
    const path = joinPath(pathPrefix, ...zodIssue.path.map(String));
    const owner: unknown = 'params' in zodIssue ? zodIssue.params?.workflowBlockId : undefined;
    const blockId = typeof owner === 'string' ? owner : undefined;
    const [document, attachments, index] = zodIssue.path.slice(-3);
    if (document === 'document' && attachments === 'attachments' && typeof index === 'number'
      && zodIssue.code === 'unrecognized_keys' && zodIssue.keys.includes('content')) {
      return issue('unsupported_persisted_attachment', joinPath(path, 'content'),
        'Staged media must have a durable Account-backed reference before it can be saved in a workflow.', blockId);
    }
    const code = mapZodIssueCode(zodIssue);
    if (zodIssue.code === 'unrecognized_keys') {
      const fields = readActionInputFieldNames(zodIssue.keys);
      const issues = fields.map(field => issue(code, joinPath(path, field), 'Unrecognized input field', blockId));
      if (fields.length < zodIssue.keys.length) issues.push(issue(code, path, 'Unrecognized input fields', blockId));
      return issues;
    }
    const message = zodIssue.code === 'custom' ? zodIssue.message : projectActionInputIssueMessage(zodIssue);
    return issue(code, path, message, blockId);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Accepts the ingress dialect (prompt-only string blocks, omitted version and
 * defaults) and produces exactly one canonical definition. Structured blocks
 * require the current explicit execution and failure-policy fields.
 */
function normalizeIngressShape(
  input: unknown,
  context: WorkflowIngressContextV1 | undefined,
): IngressNormalizationOutcome {
  const parsedEnvelope = WorkflowIngressEnvelopeSchema.safeParse(input);
  if (!parsedEnvelope.success) {
    return { kind: 'issues', issues: issuesFromZodError(parsedEnvelope.error) };
  }
  const envelope = parsedEnvelope.data;

  // Blocks and defaults are parsed against their own schemas rather than
  // through the ingress union, so an unrecognized key or a structured block
  // missing its id produces its exact path-addressed code instead of one
  // opaque union failure.
  const memberIssues: WorkflowValidationIssue[] = [];
  const parsedDefaults = WorkflowDefaultsV1Schema.safeParse(envelope.defaults ?? {});
  if (!parsedDefaults.success) {
    for (const parsedIssue of issuesFromZodError(parsedDefaults.error, '/defaults')) {
      memberIssues.push(parsedIssue);
    }
  }

  // Strings are expanded everywhere a block may appear, before any strict parse,
  // so the canonical schema only ever sees structured blocks with real ids.
  const expanded = expandIngressStringBlocks(envelope);

  // Canonical parsing and normalization share one stack-safe structural owner.
  const parsedStructural = WorkflowIngressBlocksSchema.safeParse({
    blocks: expanded.blocks, onRunFailure: expanded.onRunFailure, alwaysAtEnd: expanded.alwaysAtEnd,
  });
  if (!parsedStructural.success) memberIssues.push(...issuesFromZodError(parsedStructural.error));

  if (memberIssues.length > 0) return { kind: 'issues', issues: memberIssues };

  if (!parsedStructural.success) return { kind: 'issues', issues: memberIssues };
  const { blocks, onRunFailure, alwaysAtEnd } = parsedStructural.data;

  const defaults = parsedDefaults.success ? parsedDefaults.data : {};
  const effectiveDefaults = defaults.agentTarget === undefined && readWorkflowEngineChoiceV1(defaults) === undefined && context?.agentTarget !== undefined
    ? { ...defaults, agentTarget: context.agentTarget }
    : defaults;

  // Every member (envelope, inputs, defaults, blocks, finalOutput) already
  // parsed through its canonical schema above, so the candidate is exactly
  // the canonical definition shape without a recursive reparse.
  const candidate: WorkflowDefinitionV1 = {
    version: 1 as const,
    ...(envelope.purpose === undefined ? {} : { purpose: envelope.purpose }),
    ...(envelope.pullRequests === undefined ? {} : { pullRequests: envelope.pullRequests }),
    ...(envelope.automaticLocatorRepair === undefined ? {} : { automaticLocatorRepair: envelope.automaticLocatorRepair }),
    ...(envelope.starterOrigin === undefined ? {} : { starterOrigin: envelope.starterOrigin }),
    ...(envelope.savedFrom === undefined ? {} : { savedFrom: envelope.savedFrom }),
    ...(envelope.pathPatterns === undefined ? {} : { pathPatterns: envelope.pathPatterns }),
    inputs: envelope.inputs ?? [],
    defaults: effectiveDefaults,
    ...(envelope.roles === undefined ? {} : { roles: envelope.roles }),
    blocks,
    ...(onRunFailure === undefined ? {} : { onRunFailure }),
    ...(alwaysAtEnd === undefined ? {} : { alwaysAtEnd }),
    ...(envelope.finalOutput === undefined ? {} : { finalOutput: envelope.finalOutput }),
    ...(envelope.observationFingerprint === undefined ? {} : { observationFingerprint: envelope.observationFingerprint }),
    ...(envelope.homeViewCheck === undefined ? {} : { homeViewCheck: envelope.homeViewCheck }),
  };

  return { kind: 'parsed', definition: candidate };
}

/**
 * Public normalization entry point. Returns the canonical definition or the
 * path-addressed issues that prevented it. Block members parse stack-safely
 * above, so a deeply nested valid definition normalizes instead of
 * overflowing the call stack; no nesting limit is enforced.
 */
export function normalizeWorkflowIngress(
  input: unknown,
  context?: WorkflowIngressContextV1,
): IngressNormalizationOutcome {
  return normalizeIngressShape(input, context);
}

// ---------------------------------------------------------------------------
// Semantic walk
// ---------------------------------------------------------------------------

type ScopeLevel = Readonly<{
  /** Ordered members of this block list. */
  blocks: readonly WorkflowBlock[];
  /** Branch ids each parallel member exposes as an addressable producer. */
  branchIdsByIndex: ReadonlyMap<number, readonly string[]>;
  /** An exists guard has established these producers before entering this branch. */
  availableProducers?: ReadonlySet<string>;
  /** Authored loop mode used by the canonical lexical selector. */
  loop?: WorkflowLexicalScope['loop'];
  parallelBranch?: true;
  evaluator?: WorkflowEvaluatorLeafV1;
}>;

type WalkState = {
  readonly definition: WorkflowDefinitionV1;
  readonly forAuthoring?: boolean;
  readonly allowOutsideServiceRecording?: boolean;
  readonly triggerEvents?: readonly WorkflowTriggerEventDeclarationV1[];
  readonly replacedTriggerEvents?: ValidateWorkflowDefinitionOptions['replacedTriggerEvents'];
  readonly issues: WorkflowValidationIssue[];
  readonly seenIds: Map<string, string>;
  readonly workflowInputByName: ReadonlyMap<string, WorkflowInputDefinition>;
  readonly numberInputNames: ReadonlySet<string>;
  readonly workflowDefaults: WorkflowStepSelectionV1;
  readonly levels: ScopeLevel[];
  /** Index currently being visited at each level; parallel to `levels`. */
  readonly positions: number[];
  readonly handlerStarts: Map<ScopeLevel, number>;
  /** Producers whose closed named-field result declares exactly these first path segments. */
  readonly closedResultFields: ReadonlyMap<string, ReadonlySet<string>>;
  readonly locateResultField: ReturnType<typeof createWorkflowResultFieldLocator>;
};

function recordId(state: WalkState, id: string, path: string): void {
  const existing = state.seenIds.get(id);
  if (existing !== undefined) {
    state.issues.push(issue('duplicate_id', path, `Block id "${id}" is already used at ${existing}.`, id));
    return;
  }
  state.seenIds.set(id, path);
}

/** Earliest member position that exposes each id (a block's own, or a branch of a parallel block). */
const producerPositionsByLevel = new WeakMap<ScopeLevel, ReadonlyMap<string, number>>();

/** Whether `id` is produced by a member before `exclusivePosition`; one index per level, not a scan per reference. */
function isProducerAvailableAt(level: ScopeLevel, exclusivePosition: number, id: string): boolean {
  let positions = producerPositionsByLevel.get(level);
  if (positions === undefined) {
    const built = new Map<string, number>();
    level.blocks.forEach((block, index) => {
      if (!built.has(block.id)) built.set(block.id, index);
      for (const branchId of level.branchIdsByIndex.get(index) ?? []) if (!built.has(branchId)) built.set(branchId, index);
    });
    producerPositionsByLevel.set(level, positions = built);
  }
  const position = positions.get(id);
  return position !== undefined && position < Math.min(exclusivePosition, level.blocks.length);
}

type ResolvedScope =
  | Readonly<{ kind: 'resolved'; level: ScopeLevel; exclusivePosition: number; previous: boolean }>
  | Readonly<{ kind: 'unresolvable'; message: string }>;

function resolveReferenceScope(state: WalkState, scope: WorkflowReferenceScope): ResolvedScope {
  const selected = selectWorkflowLexicalScope(state.levels, scope);
  if (selected.kind === 'item') {
    const parent = state.levels[selected.levelIndex]!;
    if (isProducerAvailableAt(parent, state.positions[selected.levelIndex]!, selected.loop.id)) {
      const blocks = selected.loop.body;
      return { kind: 'resolved', level: buildScopeLevel(blocks, null), exclusivePosition: blocks.length, previous: false };
    }
    return { kind: 'unresolvable', message: 'The selected for-each loop must precede this block.' };
  }
  if (selected.kind !== 'invalid') {
    const level = state.levels[selected.levelIndex]!;
    return {
      kind: 'resolved', level, previous: selected.kind === 'previous_iteration',
      exclusivePosition: selected.kind === 'previous_iteration'
        ? level.blocks.length
        : state.positions[selected.levelIndex]!,
    };
  }
  return {
    kind: 'unresolvable',
    message: 'The selected lexical scope is unavailable or has no sequential previous iteration.',
  };
}

function validateClosedResultField(
  state: WalkState, reference: WorkflowValueReference, path: string, blockId?: string, requireResultPath = false,
): void {
  const location = state.locateResultField(reference);
  if (location === null) return;
  const declared = state.closedResultFields.get(location.producerBlockId);
  // Reports and required Action values must resolve their paths into an Agent result.
  const isReadingField = location.field === WORKFLOW_READING_RESULT_FIELD_V1;
  const producer = isReadingField || (requireResultPath && declared === undefined)
    ? getWorkflowDraftBlockIndex(state.definition).blocksById.get(location.producerBlockId) : undefined;
  if (isReadingField && declaresWorkflowReadingReportV1(producer)) return;
  if (location.outsideAnswer || (declared !== undefined && !declared.has(location.field))
    || (isReadingField && producer?.kind === 'action' && isWorkflowReadingReportActionV1(producer.actionId))
    || (producer?.kind === 'step' && projectWorkflowBlockResultFields(producer)?.kind === 'text')) {
    state.issues.push(issue(
      'missing_reference',
      joinPath(path, 'path', location.pathIndex),
      `"${location.producerBlockId}" does not return a field named "${location.field}".`,
      blockId,
    ));
  }
}

function validateValueReference(
  state: WalkState,
  reference: WorkflowValueReference,
  path: string,
  blockId: string | undefined,
  options?: Readonly<{ allowUnrunProducer?: boolean; allowOptionalResult?: boolean; allowSessionContext?: boolean; conditionOperand?: boolean; allowStructuredTriggerEvent?: boolean; allowMetricSeriesRange?: boolean; allowProducerSession?: boolean; conversationProducer?: boolean; requireResultPath?: boolean }>,
): void {
  if (reference.kind === 'result' && reference.optional === true && !options?.allowOptionalResult) {
    state.issues.push(issue('invalid_reference_scope', path, 'Optional results require an Agent input, an entire Action field, or an observation fingerprint.', blockId));
    return;
  }
  switch (reference.kind) {
    case 'step_failure':
      if (blockId === undefined || findWorkflowStepFailureOwnerId(state.definition, blockId) === undefined) {
        state.issues.push(issue('invalid_reference_scope', path,
          'The failed step cause is available only in that step’s error branch.', blockId));
      }
      return;
    case 'metric_series_range':
      if (!options?.allowMetricSeriesRange) state.issues.push(issue('invalid_reference_scope', path,
        'Metric series ranges are available only in Action input bindings.', blockId));
      return;
    case 'discussion_context':
    case 'session_context':
      if (!options?.allowSessionContext) {
        state.issues.push(issue('invalid_reference_scope', path,
          'Conversation context is only available in Agent or Action input bindings.', blockId));
      } else if (reference.kind === 'session_context' && reference.session) {
        validateValueReference(state, reference.session, joinPath(path, 'session'), blockId,
          { allowOptionalResult: true, allowProducerSession: true, requireResultPath: true });
      }
      return;
    case 'session_context_field':
      if (reference.field === 'goal.revision') {
        if (!options?.allowProducerSession) {
          state.issues.push(issue('invalid_reference_scope', path,
            'A judged Goal revision is available only in Action input bindings.', blockId));
        } else {
          validateValueReference(state, { kind: 'result', producer: reference.producer, path: [] }, path, blockId,
            { conversationProducer: true });
        }
        return;
      }
      if (!options?.conditionOperand) state.issues.push(issue('invalid_reference_scope', path,
        'Session context fields are only available in conditions.', blockId));
      return;
    case 'trigger_event': {
      // Stored reads are structural. Save passes the intended/current trigger set explicitly.
      if (state.triggerEvents === undefined) return;
      const declared = state.triggerEvents.find(candidate => sameStrictJsonValue(candidate.event, reference.event));
      if (!declared && state.replacedTriggerEvents?.some(event => sameStrictJsonValue(event, reference.event))) {
        state.issues.push(issue('missing_required_input', joinPath(path, 'event'), 'The replaced Event no longer supplies this value.', blockId));
      } else if (!declared || declared.payloadSchema === null) {
        state.issues.push({ ...issue('missing_reference', path, 'The Event declaration is unavailable in this workflow trigger set.', blockId), severity: 'warning' });
      } else {
        const pointer = joinPath('', ...reference.path);
        if (reference.path.length === 0 || reference.path.some(segment => typeof segment !== 'string')
          || (options?.allowStructuredTriggerEvent
            ? resolveAutomationEventPayloadSchemaPathV1(declared.payloadSchema, pointer).length === 0
            : resolveAutomationEventFilterScalarLeafV1(declared.payloadSchema, pointer).kind !== 'declared')) {
          state.issues.push(issue('invalid_input', path, options?.allowStructuredTriggerEvent
            ? 'The Event path must select a declared payload field.' : 'The Event path must select a declared scalar leaf.', blockId));
        }
      }
      return;
    }
    case 'literal':
      return;
    case 'input': {
      if (!state.workflowInputByName.has(reference.name)) {
        state.issues.push(issue(
          'missing_reference',
          joinPath(path, 'name'),
          `No workflow input named "${reference.name}" is declared.`,
          blockId,
        ));
      }
      return;
    }
    case 'item': {
      const insideItemsLoop = state.levels.some((level) => level.loop?.kind === 'items');
      if (!insideItemsLoop) {
        state.issues.push(issue(
          'invalid_reference_scope',
          path,
          'The current item is only available inside a for-each loop.',
          blockId,
        ));
      }
      return;
    }
    case 'iteration': {
      const insideLoop = state.levels.some((level) => level.loop !== undefined);
      if (!insideLoop) {
        state.issues.push(issue(
          'invalid_reference_scope',
          path,
          'Iteration facts are only available inside a loop.',
          blockId,
        ));
      }
      return;
    }
    case 'loop_trailing_count': {
      const selected = selectWorkflowLoopTrailingScope(state.levels, reference.producer.scope);
      if (!selected || !isProducerAvailableAt(state.levels[selected.levelIndex]!,
        selected.previous ? Infinity : state.positions[selected.levelIndex]!, reference.producer.blockId)) {
        state.issues.push(issue('invalid_reference_scope', path,
          'Trailing counts require an available producer in the selected loop body.', blockId));
        return;
      }
      validateClosedResultField(state, reference, path, blockId);
      return;
    }
    case 'result':
    case 'workspace':
    case 'session': {
      if (reference.kind === 'session' && !options?.allowProducerSession) {
        state.issues.push(issue('invalid_reference_scope', path,
          'A producer Session is available only in Action input bindings.', blockId));
        return;
      }
      const scope = reference.producer.scope;
      if (scope.kind === 'item') {
        validateValueReference(state, scope.index, joinPath(path, 'producer', 'scope', 'index'), blockId);
      }
      const resolved = resolveReferenceScope(state, scope);
      if (resolved.kind === 'unresolvable') {
        state.issues.push(issue(
          'invalid_reference_scope',
          joinPath(path, 'producer', 'scope'),
          resolved.message,
          blockId,
        ));
        return;
      }
      const evaluator = resolved.previous && resolved.level.evaluator?.id === reference.producer.blockId
        ? resolved.level.evaluator : undefined;
      if (!evaluator && !isProducerAvailableAt(resolved.level, resolved.exclusivePosition, reference.producer.blockId)) {
        const known = state.seenIds.has(reference.producer.blockId);
        state.issues.push(known
          ? issue(
            'invalid_reference_scope',
            joinPath(path, 'producer', 'blockId'),
            `"${reference.producer.blockId}" does not complete before this block in the selected scope.`,
            blockId,
          )
          : issue(
            'missing_reference',
            joinPath(path, 'producer', 'blockId'),
            `No block named "${reference.producer.blockId}" is available here.`,
            blockId,
          ));
        return;
      }
      const sourcePosition = producerPositionsByLevel.get(resolved.level)?.get(reference.producer.blockId);
      const producer = evaluator ?? (sourcePosition === undefined ? undefined : resolved.level.blocks[sourcePosition]);
      if (reference.kind === 'workspace' && !options?.allowUnrunProducer && !canWorkflowBlockProduceWorkspaceV1(producer)) {
        state.issues.push(issue('missing_reference', path, `"${reference.producer.blockId}" does not provide a workspace.`, blockId));
        return;
      }
      if (options?.conversationProducer || reference.kind === 'session') {
        if (reference.producer.blockId === blockId) {
          state.issues.push(issue('invalid_reference_scope', joinPath(path, 'producer', 'blockId'),
            `"${blockId}" does not complete before this block in the selected scope.`, blockId));
          return;
        }
        if (producer?.kind !== 'step') {
          state.issues.push(issue('invalid_reference_scope', joinPath(path, 'producer', 'blockId'),
            'Bind Action or Workflow inputs directly; a Session conversation belongs to an Agent step.', blockId));
          return;
        }
        if (reference.kind === 'session'
          && (producer.execution?.conversation ?? state.workflowDefaults.conversation)?.kind !== 'fresh') {
          state.issues.push(issue('invalid_reference_scope', joinPath(path, 'producer', 'blockId'),
            'Choose an Agent step that starts a fresh Session in this Run.', blockId));
          return;
        }
      }
      if (reference.kind === 'result') {
        validateClosedResultField(state, reference, path, blockId, options?.requireResultPath === true && !reference.optional);
      }
      const handlerStart = state.handlerStarts.get(resolved.level);
      if (workflowProducerMayNotHaveRunV1(sourcePosition, handlerStart)
        && !options?.allowUnrunProducer && !state.levels.some(level => level.availableProducers?.has(reference.producer.blockId))) {
        state.issues.push({ ...issue('referenced_step_did_not_run', path,
          'This handler can run before the referenced step has run.', blockId), severity: 'warning' });
      }
      return;
    }
  }
}

function readComparisonOperandType(
  state: WalkState,
  reference: WorkflowValueReference,
  usage: 'fixed-value' | 'ordering',
): 'number' | 'boolean' | 'string' | 'object' | undefined {
  // Frozen definitions keep the operand types their ordering check has always recognized.
  if (usage === 'ordering' && !state.forAuthoring
    && reference.kind !== 'literal' && reference.kind !== 'loop_trailing_count' && reference.kind !== 'session_context_field') {
    return undefined;
  }
  switch (reference.kind) {
    case 'literal': {
      const type = typeof reference.value;
      if (type === 'number' || type === 'string' || type === 'boolean') {
        return usage === 'ordering' || type === 'number' ? type : undefined;
      }
      return usage === 'ordering' ? 'object' : undefined;
    }
    case 'loop_trailing_count':
      return readWorkflowAuthoredComparisonField(reference)?.type === 'number' ? 'number' : undefined;
    case 'session_context_field': {
      const type = WORKFLOW_SESSION_CONTEXT_FIELD_TYPES_V1[reference.field];
      return usage === 'ordering' || type === 'number' ? type : undefined;
    }
    case 'input': {
      const type = readWorkflowAuthoredInputType(state.workflowInputByName.get(reference.name), reference.path);
      if (type === 'number') return type;
      if (!state.forAuthoring) return undefined;
      return type === 'text' ? 'string' : type;
    }
    case 'iteration':
      return reference.field !== 'stopReason' ? 'number' : undefined;
    case 'item': {
      if (reference.field !== 'value') return 'number';
      if (reference.path?.length) return undefined;
      const source = resolveWorkflowItemsReferenceInScope(state.definition, state.levels);
      const type = readWorkflowAuthoredItemType(state.definition, source);
      return type === 'text' ? 'string' : type;
    }
    case 'trigger_event': {
      const schema = state.triggerEvents?.find(candidate => sameStrictJsonValue(candidate.event, reference.event))?.payloadSchema;
      if (!schema || reference.path.length === 0 || reference.path.some(segment => typeof segment !== 'string')) return undefined;
      const candidates = resolveAutomationEventPayloadSchemaPathV1(schema, joinPath('', ...reference.path));
      return candidates.length > 0 && candidates.every(candidate =>
        candidate.some(part => part.type === 'number' || part.type === 'integer')) ? 'number' : undefined;
    }
    case 'result': {
      const target = resolveWorkflowDraftResultPathTarget(state.definition, reference.producer.blockId, reference.path);
      const type = readWorkflowAuthoredComparisonField(reference, target ?? undefined)?.type;
      if (type === 'number' || type === 'boolean') return type;
      return state.forAuthoring && (type === 'text' || type === 'choice') ? 'string' : undefined;
    }
    default:
      return undefined;
  }
}

function validateCondition(
  state: WalkState,
  condition: WorkflowCondition,
  path: string,
  blockId: string,
  allowSessionContextFields = false,
  allowDirectNotificationAnomaly = false,
): void {
  const pending: WorkflowCondition[] = [condition];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current.kind !== 'all' && current.kind !== 'any' && current.kind !== 'not') {
      for (const reference of collectWorkflowConditionValueReferences(current)) {
        validateValueReference(state, reference, path, blockId, {
          conditionOperand: allowSessionContextFields, allowUnrunProducer: current.kind === 'exists',
        });
      }
    }
    if (current.kind === 'list_changed') {
      const index = producerPositionsByLevel.get(state.levels[0]!)?.get(current.producer.blockId);
      const source = index === undefined ? undefined : state.levels[0]?.blocks[index];
      if (!allowDirectNotificationAnomaly || current !== condition || state.levels.length !== 1
        || current.producer.scope.kind !== 'current' || source?.kind !== 'action'
        || source.actionId !== DISCUSSION_READ_ACTION_ID_V1 || source.input.askedRequestFields === undefined) {
        state.issues.push(issue('invalid_condition', path,
          'A list change must directly guard Notify me and use an earlier Discussion Action that selects request fields.', blockId));
      }
    } else if (isWorkflowSeriesCondition(current) && (!allowDirectNotificationAnomaly || current !== condition)) {
      state.issues.push(issue('invalid_condition', path,
        'A metric series condition must directly guard a notification Action.', blockId));
    } else if (current.kind === 'compare') {
      const fixedLeftType = current.right.kind === 'literal'
        ? readComparisonOperandType(state, current.left, 'fixed-value')
        : undefined;
      if (current.right.kind === 'literal') {
        const type = fixedLeftType;
        const rightType = typeof current.right.value;
        if (type === 'number' && typeof current.right.value === 'string') {
          const unfinished = /^[\s.-]*$/u.test(current.right.value);
          state.issues.push(issue(unfinished ? 'missing_required_input' : 'invalid_condition', path, 'A number comparison needs a number.', blockId));
          continue;
        }
        if (type !== undefined && type !== rightType
          && (rightType === 'string' || rightType === 'number' || rightType === 'boolean')) {
          state.issues.push(issue('invalid_condition', path, 'This condition cannot be compared.', blockId));
          continue;
        }
      }
      if (current.operator === 'eq' || current.operator === 'neq') continue;
      const leftType = (state.forAuthoring ? fixedLeftType : undefined)
        ?? readComparisonOperandType(state, current.left, 'ordering');
      const rightType = readComparisonOperandType(state, current.right, 'ordering');
      if (leftType !== undefined && rightType !== undefined) {
        const comparable = leftType === rightType && (leftType === 'number' || leftType === 'string');
        if (!comparable) {
          state.issues.push(issue(
            'invalid_condition',
            path,
            `"${current.operator}" needs two numbers or two strings to compare.`,
            blockId,
          ));
        }
      }
    } else if (current.kind === 'all' || current.kind === 'any') {
      for (const nested of current.conditions) pending.push(nested);
    } else if (current.kind === 'not') {
      pending.push(current.condition);
    }
  }
}

/**
 * Value-only: validation reads the merged selection fields, never the admission baseline, which
 * would rebuild and re-parse the shared Agent target key once per step.
 */
function readMergedStepSelection(defaults: WorkflowStepSelectionV1, execution: WorkflowStepSelectionV1 | undefined) {
  const withoutEngine = (selection: WorkflowStepSelectionV1) => {
    const { engine: _engine, roleId: _roleId, participant: _participant, executionTarget: _target, ...fields } = selection;
    return fields;
  };
  return resolveWorkflowStepSelectionV1({ defaults: withoutEngine(defaults),
    step: execution === undefined ? undefined : withoutEngine(execution), purpose: 'authoring' }).selection;
}

function validateStepExecution(state: WalkState, step: Exclude<WorkflowLeafV1, { kind: 'finish' }>, path: string): void {
  const execution = step.execution;
  // Roles are resolved at admission. Static validation recognizes the chosen Role
  // without consulting mutable Account settings or choosing a target class.
  const engine = readWorkflowEngineChoiceV1(state.workflowDefaults, execution);
  const participant = execution?.participant ?? state.workflowDefaults.participant;
  if (participant) {
    if (participant.kind === 'item' && participant.roster) {
      const roster = state.workflowInputByName.get(participant.roster);
      if (!roster?.multiple || !roster.inputType || !('hostType' in roster.inputType) || roster.inputType.hostType !== 'agentParticipant') {
        state.issues.push(issue('invalid_input', joinPath(path, 'execution', 'participant', 'roster'),
          'A result-selected participant requires a declared executable participant roster.', step.id));
      }
    }
    validateValueReference(state, participant.kind === 'input' ? { kind: 'input', name: participant.name } : participant,
      joinPath(path, 'execution', 'participant'), step.id);
    if (step.kind !== 'step') state.issues.push(issue('invalid_input', joinPath(path, 'execution', 'participant'),
      'Executable participants belong to Agent steps.', step.id));
    const declaredType = participant.kind === 'input' ? state.workflowInputByName.get(participant.name)?.inputType : undefined;
    if (participant.kind === 'input' && (!declaredType || !('hostType' in declaredType)
      || declaredType.hostType !== 'agentParticipant')) {
      state.issues.push(issue('invalid_input', joinPath(path, 'execution', 'participant'),
        'Participant binding requires a declared executable participant input.', step.id));
    }
  }
  if (engine && 'kind' in engine) {
    validateValueReference(state, engine.kind === 'input' ? { kind: 'input', name: engine.name } : engine,
      joinPath(path, 'execution', 'engine'), step.id);
    // Actions bind their own published inputs. Dynamic execution choices are
    // consumed by Agent leaves, not by the Action input projection.
    if (step.kind === 'action') state.issues.push(issue('invalid_input', joinPath(path, 'execution', 'engine'),
      'Bind the Action inputs directly, or use an Agent step for an engine binding.', step.id));
  }
  const effective = readMergedStepSelection(state.workflowDefaults, execution);
  const boundConversation = effective.conversation?.kind === 'origin_session' || effective.conversation?.kind === 'existing_session'
    || effective.conversation?.kind === 'input';
  if (effective.conversation?.kind === 'input') {
    validateValueReference(state, { kind: 'input', name: effective.conversation.name }, joinPath(path, 'execution', 'conversation'), step.id);
    if (step.kind !== 'step') state.issues.push(issue('invalid_input', joinPath(path, 'execution', 'conversation'),
      'Bind Action or Workflow inputs directly; a Session conversation belongs to an Agent step.', step.id));
    if (state.workflowInputByName.get(effective.conversation.name)?.multiple) {
      state.issues.push(issue('invalid_input', joinPath(path, 'execution', 'conversation'),
        'A conversation requires a single Session input.', step.id));
    }
  }
  if (step.kind === 'step' && effective.agentTarget == null && effective.profileId == null && !engine && !participant && !boundConversation
    && (execution?.permissionMode !== 'read-only' || readWorkflowLocatorRepairSearchStepV1(state.definition)?.step !== step)) {
    state.issues.push(issue(
      'target_unavailable',
      joinPath(path, 'execution', 'agentTarget'),
      'This step has no Agent. Choose a workflow default Agent or set one on the step.',
      step.id,
    ));
  }
  if (execution?.executionTarget?.kind === 'detached_run' && boundConversation) {
    state.issues.push(issue('invalid_input', joinPath(path, 'execution', 'executionTarget'),
      'A conversation bound to a Session requires a Session target.', step.id));
  }

  const effectiveConversation = effective.conversation;
  if (step.kind === 'step' && step.inputMode === 'none'
    && ((effectiveConversation?.kind !== 'fresh' && effectiveConversation?.kind !== 'existing_session') || execution?.executionTarget?.kind === 'detached_run'
      || state.workflowDefaults.executionTarget?.kind === 'detached_run'
      || step.document.text !== '' || step.document.references.length !== 0 || step.document.attachments.length !== 0
      || step.input.length !== 0 || step.result.kind !== 'text')) {
    state.issues.push(issue('invalid_input', joinPath(path, 'inputMode'),
      'Inputless acquisition requires a fresh or existing Session and no input or structured result.', step.id));
  }
  if (step.kind === 'step' && effectiveConversation?.kind !== 'fresh' && effectiveConversation?.kind !== 'existing_session') {
    for (const field of ['environmentVariables', 'providerSessionResume'] as const) {
      if (effective[field] !== undefined) state.issues.push(issue('target_unavailable',
        joinPath(path, 'execution', field), 'Agent launch configuration requires a fresh or existing Session conversation.', step.id));
    }
  }
  if (boundConversation
    && execution?.workspace?.kind === 'new_worktree') {
    state.issues.push(issue(
      'conversation_workspace_mismatch',
      joinPath(path, 'execution', 'workspace'),
      'An existing Session keeps its current workspace and cannot use a new workflow worktree.',
      step.id,
    ));
  }

  if (effectiveConversation?.kind === 'from_step') {
    validateValueReference(
      state,
      { kind: 'result', producer: effectiveConversation.producer, path: [] },
      joinPath(path, 'execution', 'conversation'),
      step.id,
      { conversationProducer: true },
    );
  }
  if (execution?.workspace !== undefined) {
    if (execution.workspace.kind === 'new_worktree' && execution.workspace.taskStart) {
      validateValueReference(state, { kind: 'result', producer: execution.workspace.taskStart, path: [] },
        joinPath(path, 'execution', 'workspace', 'taskStart'), step.id);
    }
    if (execution.workspace.kind === 'new_worktree' && execution.workspace.baseRevision) {
      validateValueReference(state, execution.workspace.baseRevision, joinPath(path, 'execution', 'workspace', 'baseRevision'),
        step.id, { allowOptionalResult: true });
    }
    const producer = readWorkflowWorkspaceProducerRef(execution.workspace);
    if (producer !== null) {
      validateValueReference(
        state,
        step.kind === 'wait' ? { kind: 'result', producer, path: [] } : { kind: 'workspace', producer, field: 'directory' },
        joinPath(path, 'execution', 'workspace'),
        step.id,
      );
    }
  }
}

function validateMetricReaction(
  state: WalkState,
  step: WorkflowStep | Extract<WorkflowLeafV1, { kind: 'workflow' | 'action' }>,
  path: string,
): void {
  if (step.metricReaction) {
    const position = state.positions.at(-1)!;
    const blocks = state.definition.blocks;
    if ('homeThreshold' in step.metricReaction) {
      if (!state.definition.homeViewCheck || state.levels.length !== 1 || blocks[position] !== step
        || step.onlyWhen || step.runWhen !== undefined) {
        state.issues.push(issue('invalid_condition', joinPath(path, 'metricReaction'),
          'A Home metric investigation must run at the root of the bound check Workflow.', step.id));
      }
      return;
    }
    const notify = blocks[position - 1];
    const condition = notify?.kind === 'action' ? notify.onlyWhen : undefined;
    const series = isWorkflowSeriesCondition(condition) ? condition.series : undefined;
    const producer = series?.kind === 'result' && series.producer.scope.kind === 'current'
      ? blocks.slice(0, position - 1).find(block => block.id === series.producer.blockId) : undefined;
    const openBinding = notify?.kind === 'action' ? notify.input.open : undefined;
    let matchesReading = false;
    if (producer?.kind === 'action' && series?.kind === 'result') {
      if (producer.actionId === formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1)) {
        const source = producer.input.viewRef?.kind === 'literal' && isRecord(producer.input.viewRef.value)
          ? producer.input.viewRef.value : null;
        const revision = isRecord(source?.revision) ? source.revision : null;
        const open = openBinding?.kind === 'literal'
          ? NotificationsDataViewOpenV1Schema.safeParse(openBinding.value).data : undefined;
        matchesReading = series.path.length === 0 && open !== undefined
          && open.artifactId === source?.artifactId && open.revision === revision?.bodyVersion;
      } else {
        matchesReading = (producer.actionId === ACTION_INVOKE_ACTION_ID_V1 || producer.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1)
          && declaresWorkflowReadingReportV1(producer)
          && series.path.length === 1 && series.path[0] === WORKFLOW_READING_RESULT_FIELD_V1
          && openBinding === undefined && !Object.values(step.metricReaction.crossingInputs ?? {}).includes('view');
      }
    }
    if (state.levels.length !== 1 || blocks[position] !== step || step.onlyWhen || step.runWhen !== 'always'
      || (step.kind === 'step' && step.inputMode === 'none') || notify?.kind !== 'action' || notify.id !== step.metricReaction.notifyBlockId
      || notify.actionId !== NOTIFICATION_NOTIFY_ME_ACTION_ID || !isWorkflowSeriesCondition(condition)
      || !usesOrderedWorkflowMetricAlert(condition) || !matchesReading) {
      state.issues.push(issue('invalid_condition', joinPath(path, 'metricReaction'),
        'A metric investigation must follow the ordered notification for the same reading.', step.id));
    }
  }
}

function validateStep(
  state: WalkState,
  step: WorkflowStep,
  path: string,
  options?: Readonly<{ requireDecisionResult?: boolean }>,
): void {
  validateStepExecution(state, step, path);
  validateMetricReaction(state, step, path);
  if (step.discussionReplyTo) {
    validateValueReference(state, { kind: 'result', producer: step.discussionReplyTo, path: [] },
      joinPath(path, 'discussionReplyTo'), step.id);
  }
  validateDocumentInputs(state, step, path);
  step.imageInputs?.forEach((reference, index) => {
    validateValueReference(state, reference, joinPath(path, 'imageInputs', index), step.id, { allowOptionalResult: true });
  });
  if (step.onlyWhen !== undefined) {
    validateCondition(state, step.onlyWhen, joinPath(path, 'onlyWhen'), step.id, options?.requireDecisionResult === true);
  }
  if (options?.requireDecisionResult === true && (step.result.kind !== 'decision'
    || !step.result.decisions.includes('continue') || step.result.decisions.length < 2)) {
    state.issues.push(issue(
      'invalid_result_contract',
      joinPath(path, 'result'),
      'An evaluator must declare continue and at least one terminal decision.',
      step.id,
    ));
  }
  if (step.result.kind === 'json' && !isRecord(step.result.schema)) {
    state.issues.push(issue(
      'invalid_result_contract',
      joinPath(path, 'result', 'schema'),
      'A structured result contract needs a JSON Schema object.',
      step.id,
    ));
  }
}

function validateDocumentInputs(
  state: WalkState,
  leaf: Readonly<{ id: string; document: WorkflowStep['document']; input?: readonly WorkflowValueReference[] }>,
  path: string,
): void {
  const bindings = leaf.input ?? [];
  const invalidBindings = new Map<number, WorkflowValidationIssue>();
  bindings.forEach((reference, index) => {
    const issueCount = state.issues.length;
    validateValueReference(state, reference, joinPath(path, 'input', index), leaf.id,
      { allowOptionalResult: true, allowSessionContext: true });
    const bindingIssue = state.issues[issueCount];
    if (bindingIssue) invalidBindings.set(index, bindingIssue);
  });
  leaf.document.references.forEach((mention, index) => {
    if (mention.kind !== MENTION_KIND_V1.workflowInput) return;
    const bindingIndex = readWorkflowStepInputIndexV1(mention.ref);
    const tokenPath = joinPath(path, 'document', 'references', index, 'ref');
    if (bindingIndex === null || bindingIndex >= bindings.length) {
      state.issues.push(issue('invalid_input', tokenPath, 'This token has no Workflow input binding.', leaf.id));
      return;
    }
    const bindingIssue = invalidBindings.get(bindingIndex);
    if (bindingIssue) state.issues.push({ ...bindingIssue, path: tokenPath });
  });
}

function validateNonAgentLeaf(
  state: WalkState,
  leaf: Extract<WorkflowLeafV1, { kind: 'action' | 'workflow' | 'wait' }>,
  path: string,
  allowAggregateCondition = false,
): void {
  validateStepExecution(state, leaf, path);
  if (leaf.kind !== 'wait') validateMetricReaction(state, leaf, path);
  for (const field of WORKFLOW_AGENT_STEP_ONLY_SELECTION_FIELD_IDS) {
    if (leaf.execution?.[field] !== undefined) state.issues.push(issue('invalid_input',
      joinPath(path, 'execution', field), 'Agent launch configuration belongs to an Agent step.', leaf.id));
  }
  if (leaf.onlyWhen !== undefined) {
    validateCondition(state, leaf.onlyWhen, joinPath(path, 'onlyWhen'), leaf.id, allowAggregateCondition,
      leaf.kind === 'action' && leaf.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID);
  }
  if (leaf.kind === 'wait') {
    validateDocumentInputs(state, leaf, path);
    if (leaf.waitEndsAtFrom !== undefined) {
      validateValueReference(state, leaf.waitEndsAtFrom, joinPath(path, 'waitEndsAtFrom'), leaf.id);
    }
    return;
  }
  if (leaf.kind === 'action' && leaf.canvasDiscussionPublication) {
    for (const [role, producer] of Object.entries(leaf.canvasDiscussionPublication)) {
      validateValueReference(state, { kind: 'result', producer, path: [] },
        joinPath(path, 'canvasDiscussionPublication', role), leaf.id);
    }
  }
  validateLeafInputContract(state, leaf, path);
  for (const [field, binding] of Object.entries(leaf.input)) {
    const commandInput = leaf.kind === 'action' && readWorkflowShellCommandInputV1(leaf.actionId, field, binding);
    if (commandInput) {
      const declared = state.workflowInputByName.get(commandInput);
      // An executable value must appear among the inputs submitted for review.
      // An optional empty default lets a conditional command step stay inactive.
      if (declared?.valueType !== 'string' || declared.inputType
        || declared.default !== undefined && declared.default !== '') {
        state.issues.push(issue('invalid_input', joinPath(path, 'input', field),
          'A shell command must be a whole ordinary string input without an executable default.', leaf.id));
      }
    }
    if (binding.kind === 'text') {
      validateActionTextBinding(state, binding, joinPath(path, 'input', field), leaf.id);
      continue;
    }
    const references = binding.kind === 'object' ? Object.entries(binding.fields)
      : binding.kind === 'list' ? binding.items.map((reference, index) => [index, reference] as const) : [[null, binding] as const];
    references.forEach(([key, reference]) => {
      if (reference.kind !== 'origin_session_id') {
        validateValueReference(state, reference,
          joinPath(path, 'input', field, ...(key === null ? [] : [binding.kind === 'object' ? 'fields' : 'items', key])), leaf.id,
          { allowOptionalResult: leaf.kind === 'action' && key === null,
            allowSessionContext: leaf.kind === 'action', allowStructuredTriggerEvent: leaf.kind === 'action',
            allowMetricSeriesRange: leaf.kind === 'action', allowProducerSession: leaf.kind === 'action',
            requireResultPath: leaf.kind === 'action' });
      }
    });
  }
}

/** Values inside Action text use the prompt's token contract: each record binds an existing, valid value. */
function validateActionTextBinding(
  state: WalkState,
  binding: Extract<WorkflowActionFieldBindingV1, { kind: 'text' }>,
  path: string,
  blockId: string,
): void {
  const invalidBindings = new Map<number, WorkflowValidationIssue>();
  const usedBindings = new Set(listWorkflowActionTextInputIndexesV1(binding.document));
  binding.input.forEach((reference, index) => {
    if (reference.kind === 'origin_session_id') return;
    const issueCount = state.issues.length;
    validateValueReference(state, reference, joinPath(path, 'input', index), blockId,
      { allowSessionContext: true, allowProducerSession: true, requireResultPath: usedBindings.has(index) });
    const bindingIssue = state.issues[issueCount];
    if (bindingIssue) invalidBindings.set(index, bindingIssue);
  });
  binding.document.references.forEach((mention, index) => {
    const tokenPath = joinPath(path, 'document', 'references', index, 'ref');
    if (mention.kind !== MENTION_KIND_V1.workflowInput) {
      state.issues.push(issue('invalid_input', tokenPath, 'Only workflow values can be inserted in an Action field.', blockId));
      return;
    }
    const bindingIndex = readWorkflowStepInputIndexV1(mention.ref);
    if (bindingIndex === null || bindingIndex >= binding.input.length) {
      state.issues.push(issue('invalid_input', tokenPath, 'This token has no Workflow input binding.', blockId));
      return;
    }
    const bindingIssue = invalidBindings.get(bindingIndex);
    if (bindingIssue) state.issues.push({ ...bindingIssue, path: tokenPath });
  });
}

function matchesWorkflowInputValue(input: WorkflowInputDefinition, value: unknown): boolean {
  return (input.valueType === 'json' || typeof value === input.valueType)
    && (input.enum === undefined || (typeof value === 'string' && input.enum.includes(value)));
}

/** Check only authored facts; future bindings are validated when their values exist. */
function validateLeafInputContract(
  state: Pick<WalkState, 'definition' | 'allowOutsideServiceRecording' | 'issues' | 'workflowDefaults'>,
  leaf: Extract<WorkflowLeafV1, { kind: 'action' | 'workflow' }>,
  path: string,
): void {
  const values: Record<string, unknown> = {};
  const deferredFields = new Set<string>();
  for (const [field, binding] of Object.entries(leaf.input)) {
    if (binding.kind === 'literal') values[field] = binding.value;
    else if (binding.kind === 'list' && binding.items.every((item) => item.kind === 'literal')) {
      values[field] = binding.items.map((item) => item.kind === 'literal' ? item.value : undefined);
    } else if (binding.kind === 'object' && Object.values(binding.fields).every((item) => item.kind === 'literal')) {
      values[field] = Object.fromEntries(Object.entries(binding.fields).map(([key, item]) => [key, item.kind === 'literal' ? item.value : undefined]));
    } else deferredFields.add(field);
  }
  if (leaf.kind === 'action') {
    if (leaf.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set) {
      const rules = BrowserRequestRulesV1Schema.safeParse(values.rules).data;
      if (rules?.services.some(service => service.record !== undefined)
        && (!state.allowOutsideServiceRecording || state.definition.purpose !== 'suite'
          || Object.hasOwn(leaf.input, 'browserSessionId')
          || !state.definition.blocks.some(block => block.kind === 'group' && block.purpose === 'setup'
            && block.body.some(child => child.id === leaf.id)))) {
        state.issues.push(issue('invalid_input', joinPath(path, 'input', 'rules'),
          'Outside service recordings must be started for one Run.', leaf.id));
      }
    }
    const spec = findActionSpec(leaf.actionId);
    if (!spec) return; // Contributed contracts are resolved by the admission materializer.
    for (const field of Object.keys(spec.contextualDefaults ?? {})) {
      if (!Object.hasOwn(leaf.input, field)) deferredFields.add(field);
    }
    for (const field of readWorkflowBrowserDefaultFieldsV1(leaf.actionId, leaf.input)) deferredFields.add(field);
    const engine = readWorkflowEngineChoiceV1(state.workflowDefaults, leaf.execution);
    const targetField = readActionWorkflowTargetInputFieldV1(leaf.actionId);
    // Admission resolves the authored Role and supplies its native target.
    // Explicit target bindings and all other required inputs remain checked.
    if (engine && 'roleId' in engine && targetField && !Object.hasOwn(leaf.input, targetField)) deferredFields.add(targetField);
    const selection = resolveWorkflowStepSelectionV1({ defaults: state.workflowDefaults, step: leaf.execution, purpose: 'authoring' }).selection;
    const projected = projectActionWorkflowSelectionInputV1(leaf.actionId, values, selection);
    // A future authored value overrides selection; do not validate inherited
    // data as though it were that binding's final value.
    for (const field of deferredFields) delete projected[field];
    const authoring = resolveWorkflowActionInputV1(spec);
    const parsed = authoring.inputSchema.safeParse(projected);
    // A required text field has not been supplied by an empty editor value.
    // Keep optional empty text and future references intact; this is the same
    // authoring contract consumed by Ready, Save and Run admission.
    for (const field of resolveEffectiveActionInputFields(authoring, projected)) {
      if (!field.required || deferredFields.has(field.path.split('.')[0]!)) continue;
      const value = readInputPath(projected, field.path);
      if (typeof value === 'string' && value.trim().length === 0
        && (parsed.success || !parsed.error.issues.some(error => error.path.map(String).join('.') === field.path))) {
        state.issues.push(issue('invalid_input', joinPath(path, 'input', ...field.path.split('.')),
          `Input "${field.path}" needs a value.`, leaf.id));
      }
    }
    if (parsed.success) return;
    for (const error of parsed.error.issues) {
      // A missing future-bound field is not a missing authored binding. Root and
      // cross-field custom refinements targeting an absent field cannot decide
      // a partially bound input either.
      if ((error.path.length === 0 && deferredFields.size > 0)
        || deferredFields.has(String(error.path[0]))
        || (error.code === 'custom' && deferredFields.size > 0 && !Object.hasOwn(projected, String(error.path[0])))) continue;
      const inputPath = joinPath(path, 'input', ...error.path.map(String));
      if (error.code === 'unrecognized_keys') {
        for (const key of error.keys) {
          state.issues.push(issue(mapZodIssueCode(error), joinPath(inputPath, key), error.message, leaf.id));
        }
      } else {
        state.issues.push(issue('invalid_input', inputPath, error.message, leaf.id));
      }
    }
    return;
  }
  const ref = parseWorkflowDefinitionRefV1(leaf.workflowRef);
  const child = ref?.kind === 'builtin' ? resolveBuiltinWorkflowDefinitionV1(ref.id) : null;
  if (!child) return; // Saved/plugin/unavailable children do not imply an empty input contract.
  for (const input of child.definition.inputs) {
    if (deferredFields.has(input.name)) continue;
    const value = values[input.name];
    if (!Object.hasOwn(values, input.name)) {
      // The start fills an input with a context default (the Session that started it).
      if (input.required && input.defaultFrom !== 'origin_session') state.issues.push(issue('invalid_input', joinPath(path, 'input', input.name),
        `Input "${input.name}" needs a binding.`, leaf.id));
    } else if (input.required && typeof value === 'string' && value.trim().length === 0) {
      state.issues.push(issue('invalid_input', joinPath(path, 'input', input.name),
        `Input "${input.name}" needs a value.`, leaf.id));
    } else if (!matchesWorkflowInputValue(input, value)) {
      state.issues.push(issue('invalid_input', joinPath(path, 'input', input.name),
        `Input "${input.name}" does not match its declared values.`, leaf.id));
    }
  }
}

/** Revalidate the authored Action input when a revision keeps every binding and its scope intact. */
export function validateWorkflowActionLiteralInputV1(
  definition: WorkflowDefinitionV1, leaf: Extract<WorkflowLeafV1, { kind: 'action' }>,
): readonly WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  validateLeafInputContract({ definition, workflowDefaults: definition.defaults, issues }, leaf, joinPath('/blocks', leaf.id));
  return issues;
}

function buildScopeLevel(
  blocks: readonly WorkflowBlock[],
  loop: NonNullable<WorkflowLexicalScope['loop']> | null,
  evaluator?: WorkflowEvaluatorLeafV1,
): ScopeLevel {
  const branchIdsByIndex = new Map<number, readonly string[]>();
  blocks.forEach((block, index) => {
    if (block.kind === 'parallel') {
      branchIdsByIndex.set(index, block.branches.map((branch) => branch.id));
    }
  });
  return {
    blocks,
    branchIdsByIndex,
    ...(loop ? { loop } : {}),
    ...(evaluator ? { evaluator } : {}),
  };
}

function collectDeclaredIds(state: WalkState, blocks: readonly WorkflowBlock[], path: string): void {
  type IdWalkTask =
    | Readonly<{ kind: 'block'; block: WorkflowBlock; path: string }>
    | Readonly<{
      kind: 'branch';
      branch: Extract<WorkflowBlock, { kind: 'parallel' }>['branches'][number];
      path: string;
    }>;
  const pending: IdWalkTask[] = [];
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    pending.push({ kind: 'block', block: blocks[index]!, path: joinPath(path, index) });
  }
  while (pending.length > 0) {
    const task = pending.pop()!;
    if (task.kind === 'branch') {
      recordId(state, task.branch.id, joinPath(task.path, 'id'));
      for (let index = task.branch.blocks.length - 1; index >= 0; index -= 1) {
        pending.push({
          kind: 'block',
          block: task.branch.blocks[index]!,
          path: joinPath(task.path, 'blocks', index),
        });
      }
      continue;
    }
    const { block, path: blockPath } = task;
    recordId(state, block.id, joinPath(blockPath, 'id'));
    if ('onFailure' in block && block.onFailure?.steps) {
      for (let index = block.onFailure.steps.length - 1; index >= 0; index -= 1) {
        pending.push({ kind: 'block', block: block.onFailure.steps[index]!, path: joinPath(blockPath, 'onFailure', 'steps', index) });
      }
    }
    switch (block.kind) {
      case 'step':
      case 'action':
      case 'workflow':
      case 'wait':
      case 'code':
      case 'finish':
        break;
      case 'parallel':
        for (let branchIndex = block.branches.length - 1; branchIndex >= 0; branchIndex -= 1) {
          const branch = block.branches[branchIndex]!;
          pending.push({ kind: 'branch', branch, path: joinPath(blockPath, 'branches', branchIndex) });
        }
        break;
      case 'loop':
        if (block.repetition.kind === 'evaluate') {
          pending.push({ kind: 'block', block: block.repetition.evaluator, path: joinPath(blockPath, 'repetition', 'evaluator') });
        }
        for (let index = block.body.length - 1; index >= 0; index -= 1) {
          pending.push({ kind: 'block', block: block.body[index]!, path: joinPath(blockPath, 'body', index) });
        }
        break;
      case 'if':
        for (let index = block.otherwise.length - 1; index >= 0; index -= 1) {
          pending.push({ kind: 'block', block: block.otherwise[index]!, path: joinPath(blockPath, 'otherwise', index) });
        }
        for (let index = block.then.length - 1; index >= 0; index -= 1) {
          pending.push({ kind: 'block', block: block.then[index]!, path: joinPath(blockPath, 'then', index) });
        }
        break;
      case 'group':
        for (const { blocks, path } of workflowChildLists(block).reverse()) {
          for (let index = blocks.length - 1; index >= 0; index -= 1) {
            pending.push({ kind: 'block', block: blocks[index]!, path: joinPath(blockPath, ...path, index) });
          }
        }
        break;
    }
  }
}

/** Only successful exists operands in an AND prove a producer available in its then branch. */
function guardedExistsProducers(condition: WorkflowCondition): ReadonlySet<string> {
  const available = new Set<string>();
  const pending = [condition];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current.kind === 'all') pending.push(...current.conditions);
    else if (current.kind === 'exists' && 'producer' in current.value && current.value.producer) available.add(current.value.producer.blockId);
  }
  return available;
}

type ValidationWalkTask =
  | Readonly<{ kind: 'enter'; level: ScopeLevel; path: string; first?: number; end?: number }>
  | Readonly<{ kind: 'leave'; handlerLevel?: ScopeLevel }>
  | Readonly<{ kind: 'block'; block: WorkflowBlock; path: string; position: number }>
  | Readonly<{
    kind: 'loop_continuation';
    level: ScopeLevel;
    block: Extract<WorkflowBlock, Readonly<{ kind: 'loop' }>>;
    repetitionPath: string;
  }>;

function validateOneAtATime(state: WalkState, block: WorkflowBlock, path: string): void {
  if (!('oneAtATime' in block) || !block.oneAtATime) return;
  if (state.levels.some(level => level.parallelBranch
    || (level.loop?.kind === 'items' && level.loop.execution === 'parallel'))) return;
  state.issues.push({ ...issue('one_at_a_time_outside_parallel', joinPath(path, 'oneAtATime'),
    'One at a time applies inside parallel work.', block.id), severity: 'warning' });
}

function validateBlockList(state: WalkState, initialLevel: ScopeLevel, initialPath: string, range?: Readonly<{ first: number; end: number }>): void {
  const pending: ValidationWalkTask[] = [{ kind: 'enter', level: initialLevel, path: initialPath, ...range }];
  while (pending.length > 0) {
    const task = pending.pop()!;
    if (task.kind === 'leave') {
      state.levels.pop();
      state.positions.pop();
      if (task.handlerLevel !== undefined) state.handlerStarts.delete(task.handlerLevel);
      continue;
    }
    if (task.kind === 'enter') {
      state.levels.push(task.level);
      state.positions.push(0);
      const first = task.first ?? 0;
      if (first > 0) state.handlerStarts.set(task.level, first);
      pending.push({ kind: 'leave', ...(first > 0 ? { handlerLevel: task.level } : {}) });
      for (let index = (task.end ?? task.level.blocks.length) - 1; index >= first; index -= 1) {
        pending.push({
          kind: 'block',
          block: task.level.blocks[index]!,
          path: joinPath(task.path, index - first),
          position: index,
        });
      }
      continue;
    }
    if (task.kind === 'loop_continuation') {
      state.levels.push(task.level);
      state.positions.push(task.level.blocks.length);
      pending.push({ kind: 'leave' });
      const repetition = task.block.repetition;
      if (repetition.kind === 'until') {
        validateCondition(state, repetition.stopWhen, joinPath(task.repetitionPath, 'stopWhen'), task.block.id, true);
      } else if (repetition.kind === 'evaluate') {
        const path = joinPath(task.repetitionPath, 'evaluator');
        validateOneAtATime(state, repetition.evaluator, path);
        if (repetition.evaluator.kind === 'step') {
          validateStep(state, repetition.evaluator, path, { requireDecisionResult: true });
        } else {
          validateNonAgentLeaf(state, repetition.evaluator, path, true);
        }
        if (repetition.evaluator.onFailure?.steps?.length) {
          pending.push({ kind: 'enter', level: buildScopeLevel(repetition.evaluator.onFailure.steps, null),
            path: joinPath(path, 'onFailure', 'steps') });
        }
      }
      continue;
    }

    state.positions[state.positions.length - 1] = task.position;
    const { block, path: blockPath } = task;
    validateOneAtATime(state, block, blockPath);
    if ('onFailure' in block && block.onFailure?.steps?.length) {
      pending.push({ kind: 'enter', level: buildScopeLevel(block.onFailure.steps, null),
        path: joinPath(blockPath, 'onFailure', 'steps') });
    }
    switch (block.kind) {
      case 'step':
        validateStep(state, block, blockPath);
        break;
      case 'action':
      case 'workflow':
      case 'wait': {
        validateNonAgentLeaf(state, block, blockPath);
        break;
      }
      case 'code': {
        validateStepExecution(state, block, blockPath);
        if (block.output?.kind === 'json') {
          for (const { path, message } of findInvalidWorkflowCodeResultDeclaration(block.output.schema)) {
            state.issues.push(issue('invalid_result_contract', joinPath(blockPath, 'output', 'schema', ...path), message, block.id));
          }
        }
        if (block.onlyWhen !== undefined) {
          validateCondition(state, block.onlyWhen, joinPath(blockPath, 'onlyWhen'), block.id);
        }
        block.input.forEach((reference, index) => {
          validateValueReference(state, reference, joinPath(blockPath, 'input', index), block.id, {
            allowSessionContext: true,
            allowStructuredTriggerEvent: true,
          });
        });
        break;
      }
      case 'finish': {
        if (block.onlyWhen !== undefined) {
          validateCondition(state, block.onlyWhen, joinPath(blockPath, 'onlyWhen'), block.id);
        }
        if (block.summary !== undefined) {
          validateValueReference(state, block.summary, joinPath(blockPath, 'summary'), block.id);
        }
        break;
      }
      case 'parallel': {
        if (block.onlyWhen !== undefined) {
          validateCondition(state, block.onlyWhen, joinPath(blockPath, 'onlyWhen'), block.id);
        }
        for (let branchIndex = block.branches.length - 1; branchIndex >= 0; branchIndex -= 1) {
          const branch = block.branches[branchIndex]!;
          pending.push({
            kind: 'enter',
            level: { ...buildScopeLevel(branch.blocks, null), parallelBranch: true },
            path: joinPath(blockPath, 'branches', branchIndex, 'blocks'),
          });
        }
        break;
      }
      case 'loop': {
        if (block.onlyWhen !== undefined) {
          validateCondition(state, block.onlyWhen, joinPath(blockPath, 'onlyWhen'), block.id);
        }
        const repetition = block.repetition;
        const repetitionPath = joinPath(blockPath, 'repetition');
        if ((repetition.kind === 'until' || repetition.kind === 'evaluate')
          && typeof repetition.maxIterations !== 'number'
          && !state.numberInputNames.has(repetition.maxIterations.name)) {
          state.issues.push(issue('invalid_input', joinPath(repetitionPath, 'maxIterations'),
            'A round limit must reference a declared number input.', block.id));
        }
        if (repetition.kind === 'until' && typeof repetition.maxElapsedMs === 'object'
          && !state.numberInputNames.has(repetition.maxElapsedMs.name)) {
          state.issues.push(issue('invalid_input', joinPath(repetitionPath, 'maxElapsedMs'),
            'An elapsed time limit must reference a declared number input.', block.id));
        }
        if (repetition.kind === 'count') {
          validateValueReference(state, repetition.count, joinPath(repetitionPath, 'count'), block.id);
          if (repetition.count.kind === 'literal') {
            const count = repetition.count.value;
            if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
              state.issues.push(issue(
                'invalid_repetition',
                joinPath(repetitionPath, 'count'),
                'A repeat count must be a nonnegative whole number.',
                block.id,
              ));
            }
          }
        }
        if (repetition.kind === 'items') {
          validateValueReference(state, repetition.items, joinPath(repetitionPath, 'items'), block.id);
          if (repetition.items.kind === 'literal' && !Array.isArray(repetition.items.value)) {
            state.issues.push(issue(
              'invalid_repetition',
              joinPath(repetitionPath, 'items'),
              'A for-each list must be a list.',
              block.id,
            ));
          }
          if (repetition.execution === 'sequential' && repetition.maxConcurrent !== undefined) {
            state.issues.push(issue(
              'invalid_max_concurrent',
              joinPath(repetitionPath, 'maxConcurrent'),
              'Maximum concurrent items applies only to parallel items.',
              block.id,
            ));
          }
        }
        const bodyLevel = buildScopeLevel(block.body, {
          blockId: block.id,
          kind: repetition.kind,
          ...(repetition.kind === 'items' ? { execution: repetition.execution } : {}),
        }, repetition.kind === 'evaluate' ? repetition.evaluator : undefined);
        if (repetition.kind === 'until' || repetition.kind === 'evaluate') {
          pending.push({ kind: 'loop_continuation', level: bodyLevel, block, repetitionPath });
        }
        pending.push({ kind: 'enter', level: bodyLevel, path: joinPath(blockPath, 'body') });
        break;
      }
      case 'if': {
        validateCondition(state, block.when, joinPath(blockPath, 'when'), block.id, true);
        pending.push({
          kind: 'enter',
          level: buildScopeLevel(block.otherwise, null),
          path: joinPath(blockPath, 'otherwise'),
        });
        pending.push({
          kind: 'enter',
          level: { ...buildScopeLevel(block.then, null),
            availableProducers: guardedExistsProducers(block.when) },
          path: joinPath(blockPath, 'then'),
        });
        break;
      }
      case 'group': {
        if (block.onlyWhen) validateCondition(state, block.onlyWhen, joinPath(blockPath, 'onlyWhen'), block.id);
        const members = workflowGroupInvocationBlocksV1(block);
        const level = buildScopeLevel(members, null);
        if (members.length > block.body.length) pending.push({ kind: 'enter', level,
          path: joinPath(blockPath, 'always'), first: block.body.length });
        pending.push({ kind: 'enter', level, path: joinPath(blockPath, 'body'), end: block.body.length });
        break;
      }
    }
  }
}

function validateInputs(state: WalkState, definition: WorkflowDefinitionV1): void {
  const seen = new Set<string>();
  definition.inputs.forEach((input, index) => {
    const path = joinPath('/inputs', index);
    if (seen.has(input.name)) {
      state.issues.push(issue('invalid_input', joinPath(path, 'name'), `Input "${input.name}" is declared twice.`));
    }
    seen.add(input.name);
    if (input.optionsSourceId !== undefined && !hasRegisteredActionOptionsSourceId(input.optionsSourceId)) {
      state.issues.push(issue('invalid_input', joinPath(path, 'optionsSourceId'), 'This Action options source is not registered.'));
    }
    if (input.default !== undefined) {
      if (!matchesWorkflowInputValue(input, input.default)) {
        state.issues.push(issue(
          'invalid_input',
          joinPath(path, 'default'),
          `The default value for "${input.name}" is not a ${input.valueType}.`,
        ));
      }
    }
  });
}

function validateFinalOutput(state: WalkState, definition: WorkflowDefinitionV1): void {
  const finalOutput = definition.finalOutput;
  if (finalOutput === undefined) return;
  const path = '/finalOutput';
  if (finalOutput.optional === true) {
    state.issues.push(issue('invalid_reference_scope', path, 'The final output cannot be an optional result.'));
    return;
  }
  if (finalOutput.producer.scope.kind !== 'current') {
    state.issues.push(issue(
      'invalid_reference_scope',
      joinPath(path, 'producer', 'scope'),
      'The final output must name a top-level block of this workflow.',
    ));
    return;
  }
  const rootLevel = buildScopeLevel(definition.blocks, null);
  if (!isProducerAvailableAt(rootLevel, rootLevel.blocks.length, finalOutput.producer.blockId)) {
    state.issues.push(state.seenIds.has(finalOutput.producer.blockId)
      ? issue(
        'invalid_reference_scope',
        joinPath(path, 'producer', 'blockId'),
        `"${finalOutput.producer.blockId}" is nested inside another block and cannot be the final output.`,
      )
      : issue(
        'missing_reference',
        joinPath(path, 'producer', 'blockId'),
        `No block named "${finalOutput.producer.blockId}" exists in this workflow.`,
      ));
    return;
  }
  validateClosedResultField(state, finalOutput, path, undefined, true);
}

const ROOT_CONVERSATION = '$root';

function isSameAgent(left: AgentExecutionTargetV1, right: AgentExecutionTargetV1): boolean {
  return left.definitionId === right.definitionId && areSameAgentRoutingIdentityV1(
    buildQualifiedPluginContributionKey(left.identity), buildQualifiedPluginContributionKey(right.identity));
}

/**
 * Steps whose Agent the executor is sure to refuse: an earlier step has certainly started the
 * conversation they share with another Agent. Only Start asks. Saved Workflows with such steps stay
 * readable and editable. A Role, Preset, participant or binding chooses its Agent at the start, and a
 * step that may be skipped or may fail without stopping the Run proves no conversation, so neither counts.
 */
export function readWorkflowStartIssuesV1(definition: WorkflowDefinitionV1): WorkflowValidationIssue[] {
  const { defaults } = definition;
  const issues: WorkflowValidationIssue[] = [];
  type Started = Map<string, AgentExecutionTargetV1>;

  const visitStep = (step: WorkflowStep, path: string, conversationOwner: string, started: Started, certain: boolean) => {
    const { execution } = step;
    const conversation = execution?.conversation ?? defaults.conversation;
    if ((conversation && conversation.kind !== 'shared_run') || step.metricReaction
      || readWorkflowEngineChoiceV1(defaults, execution) || (execution?.participant ?? defaults.participant)) return;
    const { agentTarget, profileId } = readMergedStepSelection(defaults, execution);
    if (!agentTarget || profileId != null) return;
    // Only the step's own choice of the Run conversation leaves the parallel work around it.
    const owner = execution?.conversation?.kind === 'shared_run' ? ROOT_CONVERSATION : conversationOwner;
    // Sessions and background runs keep separate conversations; without a choice the Run decides for all alike.
    const key = `${owner}:${execution?.executionTarget?.kind ?? 'run'}`;
    const first = started.get(key);
    if (first === undefined) {
      if (certain && step.onFailure?.then !== 'continue') started.set(key, agentTarget);
    } else if (!isSameAgent(first, agentTarget)) {
      issues.push(issue('conversation_workspace_mismatch', joinPath(path, 'execution', 'agentTarget'),
        `"${step.name ?? step.id}" uses a different Agent than an earlier step in the same conversation. Choose the same Agent, or a separate conversation.`,
        step.id));
    }
  };

  const visit = (blocks: readonly WorkflowBlock[], path: string, owner: string, started: Started): void => {
    for (const [index, block] of blocks.entries()) {
      const at = joinPath(path, index);
      if ('runWhen' in block && block.runWhen === 'failure') continue;
      const certain = !('onlyWhen' in block && block.onlyWhen !== undefined);
      if (block.kind === 'finish' && certain) return;
      // What skippable work starts is unknown to the steps after it.
      const reached = certain ? started : new Map(started);
      if ('onFailure' in block && block.onFailure?.steps) {
        visit(block.onFailure.steps, joinPath(at, 'onFailure', 'steps'), owner, new Map(started));
      }
      switch (block.kind) {
        case 'step':
          visitStep(block, at, owner, started, certain);
          break;
        case 'group': {
          const before = new Map(started);
          visit(block.body, joinPath(at, 'body'), owner, reached);
          if (block.always) visit(block.always, joinPath(at, 'always'), owner, before);
          break;
        }
        case 'if':
          visit(block.then, joinPath(at, 'then'), owner, new Map(started));
          visit(block.otherwise, joinPath(at, 'otherwise'), owner, new Map(started));
          break;
        case 'parallel':
          block.branches.forEach((branch, branchIndex) => visit(branch.blocks, joinPath(at, 'branches', branchIndex, 'blocks'),
            workflowBodyOwnsConversation(block) ? at + branchIndex : owner, new Map(started)));
          break;
        case 'loop': {
          const { repetition } = block;
          // A list or a count can be empty; the other loops run their first round.
          const round = repetition.kind === 'until' || repetition.kind === 'evaluate' ? reached : new Map(started);
          const bodyOwner = workflowBodyOwnsConversation(block) ? at : owner;
          visit(block.body, joinPath(at, 'body'), bodyOwner, round);
          if (repetition.kind === 'evaluate') {
            const { evaluator } = repetition;
            if (evaluator.kind === 'step') {
              visitStep(evaluator, joinPath(at, 'repetition', 'evaluator'), bodyOwner, round, evaluator.onlyWhen === undefined);
            }
          }
          break;
        }
      }
    }
  };
  visit(definition.blocks, '/blocks', ROOT_CONVERSATION, new Map());
  // Handlers also run when the steps before them never started.
  for (const key of ['onRunFailure', 'alwaysAtEnd'] as const) {
    if (definition[key]) visit(definition[key], `/${key}`, ROOT_CONVERSATION, new Map());
  }
  return issues;
}

export type ValidateWorkflowDefinitionOptions = Readonly<{
  /** Check newly authored scalar comparisons while preserving older saved definitions at read and execution time. */
  forAuthoring?: boolean;
  /** Also report what only a whole new start refuses; saving and reading never ask. */
  forStart?: true;
  allowOutsideServiceRecording?: boolean;
  triggerEvents?: readonly WorkflowTriggerEventDeclarationV1[];
  /** A saved Event replaced in this edit must no longer be the sole source of any operand. */
  replacedTriggerEvents?: readonly WorkflowTriggerEventDeclarationV1['event'][];
  /** Trusted host context; used only when the definition supplies no effective value. */
  context?: WorkflowIngressContextV1;
  /**
   * Contextual target diagnostics resolved by the caller (machine reachability,
   * Agent availability). Absence is reported as `not_requested`, and an
   * unavailable check never withholds the normalized definition.
   */
  targetValidation?: WorkflowTargetValidationState;
  /**
   * Host-resolved diagnostics about state the portable definition cannot carry:
   * target reachability and Agent availability, and live composer custody such
   * as staged attachment bytes an authoring surface is still holding. They join
   * the definition's own issues so one owner decides validity.
   */
  targetIssues?: readonly WorkflowValidationIssue[];
}>;

/** The authored-source comparison used by admission rejoin and Plan review recovery. */
export function matchesWorkflowAcceptedDefinitionV1(
  acceptedAuthoredDefinition: WorkflowDefinitionV1,
  proposal: unknown,
  options: ValidateWorkflowDefinitionOptions = {},
): boolean {
  const checked = validateWorkflowDefinition(proposal, options);
  return checked.valid && checked.normalizedDefinition !== undefined
    && sameStrictJsonValue(omitWorkflowSavedFromV1(acceptedAuthoredDefinition), omitWorkflowSavedFromV1(checked.normalizedDefinition));
}

/**
 * Normalizes and semantically validates a workflow definition or its ingress
 * dialect. `normalizedDefinition` is present whenever parsing and normalization
 * succeed, even when target diagnostics are unavailable.
 */
export function validateWorkflowDefinition(
  input: unknown,
  options: ValidateWorkflowDefinitionOptions = {},
): WorkflowValidationResult {
  return validateWorkflowDefinitionWithSchemaRefusal(input, options);
}

/** Let admission return the structural issues before authoring diagnostics inspect the draft. */
export function validateWorkflowDefinitionWithSchemaRefusal(
  input: unknown,
  options: ValidateWorkflowDefinitionOptions,
  refuseSchema?: (issues: readonly WorkflowValidationIssue[]) => never,
): WorkflowValidationResult {
  const targetValidation = options.targetValidation ?? 'not_requested';
  const targetIssues = options.targetIssues ?? [];
  const normalized = normalizeWorkflowIngress(input, options.context);
  if (normalized.kind === 'issues') {
    if (refuseSchema) return refuseSchema(normalized.issues);
    // One pass reports every issue (DESIGN-7 P3): when the only structural faults are prompts not
    // written yet or input defaults that cannot be read, the semantic walk still runs over the same
    // draft with those stood in, so field issues are counted now rather than surfacing after the
    // first repair. A wrong default hides the prompts' own issues, hence the loop; every stand-in
    // settles its issue, so it ends. The stand-in never becomes a normalized definition.
    const structuralIssues = [...normalized.issues];
    let standIn = withUnreadableValuesStoodIn(input, normalized.issues);
    while (standIn !== null) {
      const reparsed = normalizeWorkflowIngress(standIn, options.context);
      if (reparsed.kind === 'parsed') {
        const structural = new Set(structuralIssues.map((entry) => entry.path));
        const semantic = collectSemanticIssues(reparsed.definition, options).filter((entry) => !structural.has(entry.path));
        return { valid: false, issues: [...structuralIssues, ...semantic, ...targetIssues], targetValidation };
      }
      structuralIssues.push(...reparsed.issues);
      standIn = withUnreadableValuesStoodIn(standIn, reparsed.issues);
    }
    return { valid: false, issues: [...structuralIssues, ...targetIssues], targetValidation };
  }

  const definition = normalized.definition;
  const issues = [...collectSemanticIssues(definition, options),
    ...(options.forStart ? readWorkflowStartIssuesV1(definition) : []), ...targetIssues];
  const valid = issues.every((entry) => entry.severity !== 'error');
  return { valid, normalizedDefinition: definition, issues, targetValidation };
}

/** The canonical semantic walk over a parsed definition: inputs, ids, blocks, final output. */
function collectSemanticIssues(definition: WorkflowDefinitionV1, options: ValidateWorkflowDefinitionOptions): WorkflowValidationIssue[] {
  const invocationBlocks = workflowDefinitionInvocationBlocksV1(definition);
  const state: WalkState = {
    definition,
    forAuthoring: options.forAuthoring,
    allowOutsideServiceRecording: options.allowOutsideServiceRecording,
    triggerEvents: options.triggerEvents,
    replacedTriggerEvents: options.replacedTriggerEvents,
    issues: [],
    seenIds: new Map<string, string>(),
    workflowInputByName: new Map(definition.inputs.map((declared) => [declared.name, declared])),
    numberInputNames: new Set(definition.inputs.filter((declared) => declared.valueType === 'number').map((declared) => declared.name)),
    workflowDefaults: definition.defaults,
    levels: [],
    positions: [],
    handlerStarts: new Map(),
    locateResultField: createWorkflowResultFieldLocator(invocationBlocks),
    closedResultFields: new Map(walkWorkflowBlocks(invocationBlocks).flatMap((block) => {
      const fields = readWorkflowClosedResultFieldNames(block);
      return fields === null ? [] : [[block.id, fields] as const];
    })),
  };
  validateInputs(state, definition);
  collectDeclaredIds(state, definition.blocks, '/blocks');
  const level = buildScopeLevel(invocationBlocks, null);
  validateBlockList(state, level, '/blocks', { first: 0, end: definition.blocks.length });
  for (const key of ['onRunFailure', 'alwaysAtEnd'] as const) {
    const handler = definition[key];
    if (!handler?.length) continue;
    collectDeclaredIds(state, handler, `/${key}`);
    const first = workflowRootHandlerStartV1(definition, key);
    validateBlockList(state, level, `/${key}`, { first, end: first + handler.length });
  }
  validateFinalOutput(state, definition);
  if (definition.observationFingerprint !== undefined) {
    state.levels.push(level);
    state.positions.push(definition.blocks.length);
    validateValueReference(state, definition.observationFingerprint, '/observationFingerprint', undefined, {
      allowStructuredTriggerEvent: true,
      allowOptionalResult: true,
    });
    state.levels.pop();
    state.positions.pop();
  }
  return state.issues;
}

/** Any non-empty text satisfies the composer document schema; it is never shown or stored. */
const EMPTY_PROMPT_STAND_IN = '.';

/** An input's own default, which an editor draft can hold as text its type cannot read. */
const INPUT_DEFAULT_PATH = /^\/inputs\/\d+\/default$/;

/**
 * A copy of the ingress with each empty prompt (`…/document/text`) replaced by a stand-in and each
 * unreadable input default left out (the two structural issues an editor draft routinely carries),
 * or `null` when an issue is anything else (then the walk cannot see the draft as authored and only
 * the structural issues are reported).
 */
function withUnreadableValuesStoodIn(input: unknown, issues: readonly WorkflowValidationIssue[]): unknown | null {
  if (issues.length === 0 || !issues.every((entry) => entry.path.endsWith('/document/text') || INPUT_DEFAULT_PATH.test(entry.path))) return null;
  const copy: unknown = structuredClone(input);
  for (const entry of issues) {
    let node: unknown = copy;
    const segments = entry.path.split('/').filter((segment) => segment.length > 0);
    for (const segment of segments.slice(0, -1)) {
      node = typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[segment] : undefined;
    }
    if (typeof node !== 'object' || node === null) return null;
    if (INPUT_DEFAULT_PATH.test(entry.path)) {
      if (!Object.hasOwn(node, 'default')) return null;
      delete (node as Record<string, unknown>).default;
      continue;
    }
    const document = node as Record<string, unknown>;
    if (typeof document.text !== 'string' || document.text.trim().length > 0) return null;
    document.text = EMPTY_PROMPT_STAND_IN;
  }
  return copy;
}
