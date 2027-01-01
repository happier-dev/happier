import { workflowBodyOwnsConversation } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { AnalyticsViewSeriesInputV1Schema } from '@happier-dev/database-protocol/v1';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1, workflowSelectionChoosesEngineV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import {
  WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS,
  type WorkflowBlock,
  type WorkflowDefinitionV1,
  type WorkflowInputDefinition,
  type WorkflowLeafExecutionTargetV1,
  type WorkflowStep,
  type WorkflowStepExecutionSelection,
  type WorkflowValidationIssue,
  type WorkflowValidationResult,
  workflowChildLists,
  workflowDefinitionInvocationBlocksV1,
  workflowGroupInvocationBlocksV1,
  workflowInputToFieldHint,
  workflowProducerMayNotHaveRunV1,
  workflowRootHandlerStartV1,
} from '@happier-dev/protocol/workflows/workflowV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionHeldByExternalRestrictedV1 } from '@happier-dev/protocol/actions/externalRestrictedActions';
import { workflowStepWritesIntoExistingSessionV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { resolveWorkflowContextInputDefaultsV1 } from '@happier-dev/protocol/workflows';
import { findWorkflowStepRefusingSessionV1 } from '@happier-dev/protocol/workflows/workflowInputSessionV1';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { validateInputFieldSchema } from '@happier-dev/protocol/inputs/runtime';
import { selectWorkflowLexicalScope, type WorkflowLexicalScope, type WorkflowReferenceScope, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { previousCalendarMonth } from '@happier-dev/protocol/automations/automationSchedule';
import { readDeviceTimeZone } from '@/utils/datetime/cachedIntlFormatters';
import { workflowBlockReferenceLabel, workflowParallelBranchLabel } from './workflowBlockLabel';
export { bindWorkflowSessionConversation, resolveWorkflowSessionBinding } from './workflowAuthoringSessionBinding';
import { parseWorkflowInputTextDraft } from './workflowInputText';

import type { WorkflowEditorDraft } from './workflowEditorDraft';
import { projectWorkflowCaptureMetadata, type WorkflowCaptureMetadata } from './workflowCaptureMetadata';
import { findWorkflowBlock, getWorkflowBlockList, getWorkflowDraftBlockIndex, walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

/**
 * The canonical definition ↔ editor projection.
 *
 * The editor never invents a serialization: it hands its authored draft to the
 * one Protocol validator and stores what that validator normalizes. The same
 * validator runs again at the Action host before any save or start effect, so a
 * definition can never mean one thing here and another there.
 */

/** A workflow definition as carried by the Run start request. */
export function toWorkflowRunDefinition({ onRunFailure, alwaysAtEnd, pathPatterns, ...definition }: WorkflowDefinitionV1) {
  return {
    ...definition,
    inputs: [...definition.inputs],
    blocks: [...definition.blocks],
    ...(pathPatterns === undefined ? {} : { pathPatterns: [...pathPatterns] }),
    ...(onRunFailure === undefined ? {} : { onRunFailure: [...onRunFailure] }),
    ...(alwaysAtEnd === undefined ? {} : { alwaysAtEnd: [...alwaysAtEnd] }),
  };
}

/** The draft as the canonical validator sees it, before normalization. */
export function buildWorkflowDefinitionCandidate(draft: WorkflowEditorDraft): WorkflowDefinitionV1 {
  return {
    version: 1,
    ...(draft.starterOrigin === undefined ? {} : { starterOrigin: draft.starterOrigin }),
    ...(draft.pathPatterns === undefined ? {} : { pathPatterns: draft.pathPatterns }),
    ...(draft.purpose === undefined ? {} : { purpose: draft.purpose }),
    ...(draft.pullRequests === undefined ? {} : { pullRequests: draft.pullRequests }),
    ...(draft.automaticLocatorRepair === undefined ? {} : { automaticLocatorRepair: draft.automaticLocatorRepair }),
    inputs: draft.inputs.map(input => {
      if (input.unresolvedDefaultText === undefined) return input;
      const { unresolvedDefaultText: _unresolvedDefaultText, ...definition } = input;
      // Pass the invalid default to the canonical validator, without exporting editor text.
      return { ...definition, default: Number.NaN };
    }),
    defaults: draft.defaults,
    blocks: draft.blocks,
    ...(draft.onRunFailure === undefined ? {} : { onRunFailure: draft.onRunFailure }),
    ...(draft.alwaysAtEnd === undefined ? {} : { alwaysAtEnd: draft.alwaysAtEnd }),
    ...(draft.roles === undefined ? {} : { roles: draft.roles }),
    ...(draft.finalOutput === undefined ? {} : { finalOutput: draft.finalOutput }),
    ...(draft.observationFingerprint === undefined ? {} : { observationFingerprint: draft.observationFingerprint }),
    ...(draft.homeViewCheck === undefined ? {} : { homeViewCheck: draft.homeViewCheck }),
  };
}

/** Mounted reads expose unfinished numbers as JSON null alongside the original draft's validation issues. */
export function projectMountedWorkflowDraftDefinition(draft: WorkflowEditorDraft): JsonValue {
  return JSON.parse(JSON.stringify(buildWorkflowDefinitionCandidate(draft)));
}

export type WorkflowDraftValidation = WorkflowValidationResult;

/** Whether the workflow's defaults choose an Agent (directly or as an engine choice) for the steps that inherit it. */
export function workflowDefaultsChooseAgent(defaults: WorkflowDefinitionV1['defaults']): boolean {
  return defaults.agentTarget !== undefined || readWorkflowEngineChoiceV1(defaults) !== undefined;
}

/** Shared page/review projection: the workflow Agent is meaningful only while an Agent step uses it. */
export function readWorkflowBlockShape(definition: Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd'>): Readonly<{
  blockIds: readonly string[];
  showsWorkflowAgent: boolean;
  hasSteps: boolean;
  /**
   * An Agent step, a code step, or an Action that External / Restricted asks for: each takes the workflow's approval
   * profile. One already chosen always shows, so it can be changed.
   */
  usesApprovalProfile: boolean;
}> {
  const blocks = walkWorkflowBlocks(definition.blocks);
  // What runs when the run fails, or at the end, uses the same workflow settings as the main steps.
  const invoked = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition));
  const steps = invoked.filter((block) => block.kind === 'step');
  const defaultSet = workflowDefaultsChooseAgent(definition.defaults);
  const inherits = steps.some((step) => !workflowSelectionChoosesEngineV1(step.execution));
  return { blockIds: invoked.map((block) => block.id), showsWorkflowAgent: steps.length > 0 && (defaultSet || inherits),
    hasSteps: blocks.some((block) => block.kind === 'step'), usesApprovalProfile: definition.defaults.approvalProfileId !== undefined || invoked.some(takesWorkflowApprovalProfile) };
}

function takesWorkflowApprovalProfile(block: WorkflowBlock): boolean {
  if (block.kind !== 'action') return block.kind === 'step' || block.kind === 'code';
  const spec = findActionSpec(block.actionId);
  // A plugin Action's effect is known only from its Home's catalog, which this closed page does not load: it may change something.
  return spec === undefined || isActionHeldByExternalRestrictedV1(spec);
}

const seriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);
const seriesRequiredInputs = AnalyticsViewSeriesInputV1Schema.jsonSchema.required ?? [];

export function validateWorkflowEditorDraft(
  draft: WorkflowEditorDraft,
  options?: Parameters<typeof validateWorkflowDefinition>[1],
): WorkflowDraftValidation {
  const targetIssues = [...(options?.targetIssues ?? [])];
  for (const block of getWorkflowDraftBlockIndex(draft).blocksById.values()) {
    if (block.kind !== 'action' || block.actionId !== seriesActionId) continue;
    // The series contract is bundled with the editor. Its required bindings can
    // be checked before the daemon materializes their values.
    for (const field of seriesRequiredInputs) {
      if (Object.hasOwn(block.input, field)) continue;
      targetIssues.push({ code: 'missing_required_input', blockId: block.id, path: `/input/${field}`,
        message: `Input "${field}" needs a value.`, severity: 'error' });
    }
  }
  return validateWorkflowDefinition(buildWorkflowDefinitionCandidate(draft), { ...options, targetIssues });
}

/** The first blocking issue, which is what the page-level action reason names. */
export function firstBlockingWorkflowIssue(
  validation: WorkflowDraftValidation,
): WorkflowValidationIssue | null {
  return validation.issues.find((issue) => issue.severity === 'error') ?? null;
}

/**
 * The innermost authored block an issue belongs to.
 *
 * Semantic issues name their block; structural parse issues (an empty prompt,
 * an unresolved number) carry only the JSON-pointer path, so this walks that
 * path through the draft's own structure. Reading the path is what lets the
 * editor show and focus such a repair at its block instead of only at the page.
 */
export function resolveWorkflowIssueBlockId(
  draft: WorkflowEditorDraft,
  issue: Pick<WorkflowValidationIssue, 'path' | 'blockId'>,
): string | null {
  if (issue.blockId !== undefined) return issue.blockId;
  const segments = issue.path.split('/').filter((segment) => segment.length > 0);
  const root = segments[0];
  if (root !== 'blocks' && root !== 'onRunFailure' && root !== 'alwaysAtEnd') return null;
  let list = draft[root] ?? [];
  let block: WorkflowBlock | null = null;
  let index = 1;
  while (index < segments.length) {
    const position = Number(segments[index]);
    const candidate = Number.isInteger(position) ? list[position] : undefined;
    if (candidate === undefined) break;
    block = candidate;
    index += 1;
    if (candidate.kind === 'loop' && candidate.repetition.kind === 'evaluate'
      && segments[index] === 'repetition' && segments[index + 1] === 'evaluator') {
      block = candidate.repetition.evaluator;
      index += 2;
    }
    const child = workflowChildLists(block).find(({ path }) => (
      path.every((part, offset) => String(part) === segments[index + offset])
    ));
    if (child === undefined) break;
    list = child.blocks;
    index += child.path.length;
  }
  return block?.id ?? null;
}

export function workflowIssuesForBlock(
  validation: WorkflowDraftValidation,
  blockId: string,
  draft?: WorkflowEditorDraft,
): readonly WorkflowValidationIssue[] {
  return validation.issues.filter((issue) => (
    draft === undefined ? issue.blockId === blockId : resolveWorkflowIssueBlockId(draft, issue) === blockId
  ));
}

export function buildWorkflowEditorDraftFromDefinition(params: Readonly<WorkflowCaptureMetadata & {
  draftId: string;
  name: string;
  definition: WorkflowDefinitionV1;
  storeCopy?: WorkflowDefinitionMetadataV1['storeCopy'];
  storeBundle?: WorkflowEditorDraft['storeBundle'];
  editability?: WorkflowEditorDraft['editability'];
}>): WorkflowEditorDraft {
  const { version: _version, ...definition } = params.definition;
  return {
    ...definition,
    draftId: params.draftId,
    name: params.name,
    ...(params.editability === undefined ? {} : { editability: params.editability }),
    ...projectWorkflowCaptureMetadata(params),
    ...(params.storeCopy === undefined ? {} : { storeCopy: params.storeCopy }),
    ...(params.storeBundle === undefined ? {} : { storeBundle: params.storeBundle }),
  };
}

// ---------------------------------------------------------------------------
// Inheritance
// ---------------------------------------------------------------------------

/** Value-only authoring fields. Roles and execution placement are bound by run admission, not a view. */
export function resolveEffectiveWorkflowStepExecution(
  draft: Readonly<Pick<WorkflowEditorDraft, 'defaults'>>,
  step: WorkflowStep,
): WorkflowStepExecutionSelection {
  return resolveWorkflowStepSelectionV1({ defaults: draft.defaults, step: step.execution, purpose: 'authoring' }).selection;
}

/**
 * What says where a step runs, as admission reads it: the step or a Session it writes into, else the step it continues,
 * else its Role. `null` where nothing of its own does, so the workflow's choice for all steps counts.
 */
export type WorkflowStepRunsIn = WorkflowLeafExecutionTargetV1['kind']
  | Readonly<{ roleId: string; workflowRoles: WorkflowEditorDraft['roles'] }> | null;

export function readWorkflowStepRunsIn(
  draft: Readonly<Pick<WorkflowEditorDraft, 'blocks' | 'defaults' | 'roles' | 'onRunFailure' | 'alwaysAtEnd'>>,
  step: WorkflowStep,
): WorkflowStepRunsIn {
  // Two steps that continue each other across rounds follow the first one's own choice.
  const followed = new Set<string>();
  let current = step;
  for (;;) {
    followed.add(current.id);
    const { conversation } = resolveEffectiveWorkflowStepExecution(draft, current);
    if ((current.execution?.participant ?? draft.defaults.participant) !== undefined
      || conversation?.kind === 'existing_session' || conversation?.kind === 'origin_session') return 'session';
    if (current.execution?.executionTarget !== undefined) return current.execution.executionTarget.kind;
    if (conversation?.kind === 'from_step') {
      const producer = followed.has(conversation.producer.blockId) ? null : findWorkflowBlock(draft, conversation.producer.blockId);
      if (producer?.kind !== 'step') return null;
      current = producer;
      continue;
    }
    const engine = readWorkflowEngineChoiceV1(draft.defaults, current.execution);
    return engine && 'roleId' in engine ? { roleId: engine.roleId, workflowRoles: draft.roles } : null;
  }
}

/** The approval profile chosen on the workflow itself; `null` chooses the person's own settings. */
export function readWorkflowApprovalProfileId(draft: Pick<WorkflowDefinitionV1, 'defaults'> | null): string | null | undefined {
  return draft?.defaults.approvalProfileId;
}

type WorkflowStepLineageSource = Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd'>;

/**
 * The approval choices of the steps that write into a Session that exists before the Run, each once: undefined where a
 * step follows the Workflow, null where it chose the Account's settings.
 */
export function readExistingSessionStepApprovalChoices(definition: WorkflowStepLineageSource): readonly (string | null | undefined)[] {
  const writes = readWorkflowStepLineage(definition);
  return [...new Set(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
    .flatMap((block) => block.kind === 'step' && writes(block) ? [block.execution?.approvalProfileId] : []))];
}

/** The Protocol's Session lineage for one step: a step continuing another writes wherever that one does. */
export function workflowStepWritesIntoExistingSession(definition: WorkflowStepLineageSource, step: WorkflowStep): boolean {
  return readWorkflowStepLineage(definition)(step);
}

function readWorkflowStepLineage(definition: WorkflowStepLineageSource): (step: WorkflowStep) => boolean {
  const steps = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
    .flatMap((block) => block.kind === 'step' ? [[block.id, block] as const] : []));
  const known = new Map<string, boolean>();
  const writes = (step: WorkflowStep): boolean => {
    const settled = known.get(step.id);
    if (settled !== undefined) return settled;
    known.set(step.id, false); // A continuation cycle never reaches an existing Session.
    const result = workflowStepWritesIntoExistingSessionV1(resolveEffectiveWorkflowStepExecution(definition, step).conversation, (producerId) => {
      const producer = steps.get(producerId);
      return producer !== undefined && writes(producer);
    });
    known.set(step.id, result);
    return result;
  };
  return writes;
}

/** Summarize only conversation placement shared by the authored body. */
export function resolveWorkflowBodyConversationSummary(
  draft: Readonly<Pick<WorkflowEditorDraft, 'defaults'>>,
  container: Extract<WorkflowBlock, { kind: 'parallel' | 'loop' }>,
): 'shared' | 'separate' | null {
  const blocks = walkWorkflowBlocks(container.kind === 'parallel'
    ? container.branches.flatMap(branch => branch.blocks) : container.body);
  const steps = blocks.filter(block => block.kind === 'step');
  if (steps.length === 0) return null;
  if (steps.every(step => step.execution?.conversation?.kind === 'shared_run')) return 'shared';

  const choices = steps.map(step => resolveEffectiveWorkflowStepExecution(draft, step).conversation?.kind);
  const inherits = (choice: typeof choices[number]) => choice === undefined || choice === 'shared_run';
  // A step that explicitly chooses the Run conversation bypasses the inherited body owner.
  if (steps.some(step => step.execution?.conversation?.kind === 'shared_run')) return null;
  const ownsConversation = workflowBodyOwnsConversation(container);
  if (container.kind === 'parallel') {
    return ownsConversation && choices.every(choice => inherits(choice) || choice === 'fresh') ? 'separate' : null;
  }

  // The item summary also promises that the steps inside each item share a single conversation.
  if (!choices.every(inherits)
    || blocks.some(block => (block.kind === 'parallel' || block.kind === 'loop') && workflowBodyOwnsConversation(block))) return null;
  return ownsConversation ? 'separate' : 'shared';
}

/** The Session-authoring fields a step overrode, in the editor's chip order. */
export function listWorkflowStepOverriddenFields(
  step: WorkflowStep,
): readonly (typeof WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS)[number][] {
  const execution = step.execution;
  if (execution === undefined) return [];
  return WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS.filter((field) => Object.hasOwn(execution, field));
}

// ---------------------------------------------------------------------------
// Reference vocabulary
// ---------------------------------------------------------------------------

export type WorkflowProducerOption = Readonly<{
  blockId: string;
  label: string;
  scope: WorkflowReferenceScope;
  /** True when the producer is a parallel branch rather than an ordinary block. */
  isBranch: boolean;
  mayNotHaveRun?: true;
  unavailableReason?: 'runs_later' | 'another_lane' | 'another_scope';
}>;

/**
 * The producers a consumer may reference in its own scope, in authored order.
 *
 * Selectable candidates are valid enclosing/current/prior scopes. A prompt's
 * discovery menu may also explain unavailable producers as disabled rows.
 */
type ConsumerScopeLevel = WorkflowLexicalScope & Readonly<{
  position: number;
  handlerStart?: number;
}>;

/**
 * Which part of a block is consuming. A loop's continuation (`stopWhen`, the
 * evaluator) runs after each round, so it resolves inside the body with every
 * body member complete; everything else resolves where the block sits.
 */
export type WorkflowReferenceConsumer = Readonly<{ continuation?: boolean }>;
/** A definition observation reads a root producer after it completes, outside any nested invocation. */
export type WorkflowReferenceConsumerTarget = string | Readonly<{ kind: 'workflow_observation' }>;

function workflowLoopBodyScope(loop: Extract<WorkflowBlock, { kind: 'loop' }>, position: number): ConsumerScopeLevel {
  const { repetition } = loop;
  return { blocks: loop.body, position, loop: {
    blockId: loop.id,
    kind: repetition.kind,
    ...(repetition.kind === 'items' ? { execution: repetition.execution } : {}),
  } };
}

/** Enclosing invocation lists ordered from the root to the consumer's own list. */
export function locateWorkflowConsumerLevels(
  draft: WorkflowEditorDraft,
  consumerBlockId: WorkflowReferenceConsumerTarget,
  consumer: WorkflowReferenceConsumer = {},
): readonly ConsumerScopeLevel[] | null {
  if (typeof consumerBlockId !== 'string') return [{ blocks: draft.blocks, position: draft.blocks.length }];
  const index = getWorkflowDraftBlockIndex(draft);
  const block = index.blocksById.get(consumerBlockId);
  if (!block) return null;
  const levels: ConsumerScopeLevel[] = [];
  if (consumer.continuation === true && block.kind === 'loop') {
    levels.push(workflowLoopBodyScope(block, block.body.length));
  }
  for (let id: string | undefined = consumerBlockId; id !== undefined; id = index.parentBlockIdByBlockId.get(id)) {
    const parentId = index.parentBlockIdByBlockId.get(id);
    const parent = parentId === undefined ? undefined : index.blocksById.get(parentId);
    const place = index.placeByBlockId.get(id);
    if (place === undefined) {
      if (parent?.kind !== 'loop') return null;
      levels.push(workflowLoopBodyScope(parent, parent.body.length));
    } else if (place.list.kind === 'onRunFailure' || place.list.kind === 'alwaysAtEnd') {
      const handlerStart = workflowRootHandlerStartV1(draft, place.list.kind);
      levels.push({ blocks: workflowDefinitionInvocationBlocksV1(draft),
        position: handlerStart + place.index, handlerStart });
    } else if (place.list.kind === 'groupAlways' && parent?.kind === 'group') {
      const handlerStart = parent.body.length;
      levels.push({ blocks: workflowGroupInvocationBlocksV1(parent),
        position: handlerStart + place.index, handlerStart });
    } else if (place.list.kind === 'loopBody' && parent?.kind === 'loop') {
      levels.push(workflowLoopBodyScope(parent, place.index));
    } else {
      const blocks = getWorkflowBlockList(draft, place.list, ownerId => index.blocksById.get(ownerId));
      if (blocks === null) return null;
      levels.push({ blocks, position: place.index });
    }
  }
  return levels.reverse();
}

export type WorkflowReferenceScopeFacts = Readonly<{
  /** Iteration facts (`iteration` references) are available inside any loop. */
  insideLoop: boolean;
  /** The current item (`item` references) is available only inside a for-each loop. */
  insideItemsLoop: boolean;
  /**
   * The consumer runs inside a parallel branch, so siblings may execute at the
   * same time as it — which is what makes a shared workspace a shared write.
   */
  insideParallel: boolean;
}>;

/**
 * Which loop-scoped reference kinds a consumer may author, mirroring the
 * canonical validator's scope rule so the picker never offers a reference the
 * validator would then reject.
 */
export function resolveWorkflowReferenceScopeFacts(
  draft: WorkflowEditorDraft,
  consumerBlockId: WorkflowReferenceConsumerTarget,
  consumer?: WorkflowReferenceConsumer,
): WorkflowReferenceScopeFacts {
  const levels = locateWorkflowConsumerLevels(draft, consumerBlockId, consumer) ?? [];
  return {
    insideLoop: levels.some((level) => level.loop !== undefined),
    insideItemsLoop: levels.some((level) => level.loop?.kind === 'items'),
    // Every level but the consumer's own names an enclosing block.
    insideParallel: levels.slice(0, -1).some((level) => level.blocks[level.position]?.kind === 'parallel'),
  };
}

export function resolveWorkflowItemsReference(
  draft: WorkflowEditorDraft,
  consumerBlockId: WorkflowReferenceConsumerTarget,
  consumer?: WorkflowReferenceConsumer,
): WorkflowValueReference | undefined {
  const scope = locateWorkflowConsumerLevels(draft, consumerBlockId, consumer)
    ?.filter((level) => level.loop?.kind === 'items').at(-1);
  if (scope?.loop === undefined) return undefined;
  const loop = getWorkflowDraftBlockIndex(draft).blocksById.get(scope.loop.blockId);
  return loop?.kind === 'loop' && loop.repetition.kind === 'items' ? loop.repetition.items : undefined;
}

export function listWorkflowProducerOptions(
  draft: WorkflowEditorDraft,
  consumerBlockId: WorkflowReferenceConsumerTarget,
  consumer?: WorkflowReferenceConsumer,
  presentation?: Readonly<{ includeUnavailable?: boolean }>,
): readonly WorkflowProducerOption[] {
  type Level = ConsumerScopeLevel;

  const levels = locateWorkflowConsumerLevels(draft, consumerBlockId, consumer);
  if (levels === null) return [];

  const options: WorkflowProducerOption[] = [];
  const appendCandidates = (level: Level, scope: WorkflowReferenceScope, limit: number): void => {
    for (let position = 0; position < limit; position += 1) {
      const block = level.blocks[position]!;
      const availability = workflowProducerMayNotHaveRunV1(position, level.handlerStart)
        ? { mayNotHaveRun: true } as const : {};
      options.push({ blockId: block.id, label: workflowBlockReferenceLabel(block), scope, isBranch: false, ...availability });
      if (block.kind === 'parallel' && typeof consumerBlockId === 'string') {
        block.branches.forEach((branch, index) => {
          options.push({ blockId: branch.id, label: workflowParallelBranchLabel(branch.name, index + 1), scope, isBranch: true, ...availability });
        });
      }
    }
  };

  for (let index = levels.length - 1; index >= 0; index -= 1) {
    const distance = levels.length - 1 - index;
    appendCandidates(
      levels[index]!,
      distance === 0 ? { kind: 'current' } : { kind: 'outer', levels: distance },
      levels[index]!.position,
    );
  }
  for (const level of levels) {
    if (level.loop === undefined) continue;
    const scope = { kind: 'previous_iteration', loopBlockId: level.loop.blockId } as const;
    if (selectWorkflowLexicalScope(levels, scope).kind === 'previous_iteration') {
      appendCandidates(level, scope, level.blocks.length);
    }
  }
  if (presentation?.includeUnavailable === true && typeof consumerBlockId === 'string') {
    const represented = new Set(options.map(option => option.blockId));
    const enclosing = new Set(levels.flatMap(level => {
      const block = level.blocks[level.position];
      return block === undefined ? [] : [block.id];
    }));
    const later = new Set(levels.flatMap(level =>
      walkWorkflowBlocks(level.blocks.slice(level.position + 1)).map(block => block.id)));
    const siblingLanes = new Set(levels.flatMap((level, index) => {
      const block = level.blocks[level.position];
      return block?.kind === 'parallel'
        ? block.branches.flatMap(branch => branch.blocks === levels[index + 1]?.blocks
          ? [] : walkWorkflowBlocks(branch.blocks).map(candidate => candidate.id))
        : [];
    }));
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft))) {
      if (represented.has(block.id) || enclosing.has(block.id) || block.id === consumerBlockId) continue;
      options.push({
        blockId: block.id, label: workflowBlockReferenceLabel(block),
        scope: { kind: 'current' }, isBranch: false,
        unavailableReason: later.has(block.id) ? 'runs_later' : siblingLanes.has(block.id) ? 'another_lane' : 'another_scope',
      });
    }
  }
  return options;
}

/** The producers whose conversation a step may continue. Only an Agent step has one; an Action, code or a wait doesn't. */
export function listWorkflowConversationProducerOptions(
  draft: WorkflowEditorDraft,
  consumerBlockId: WorkflowReferenceConsumerTarget,
): readonly WorkflowProducerOption[] {
  return listWorkflowProducerOptions(draft, consumerBlockId)
    .filter(option => option.blockId !== consumerBlockId && findWorkflowBlock(draft, option.blockId)?.kind === 'step');
}

/**
 * An existing Session a step may continue, as the host's canonical Session
 * candidacy and machine-target owners project it. The editor is controlled and
 * reads no store, so the host supplies these; the exact Machine is part of the
 * option because the conversation selection records it and the coordinator
 * refuses a Session on another Machine.
 */
export type WorkflowExistingSessionOption = Readonly<{
  sessionId: string;
  machineId: string;
  label: string;
  /** The Session's Agent, for its mark; absent when it records none. */
  agentId?: string | null;
  /** "Agent · Machine": what tells two Sessions with the same title apart. */
  contextLabel?: string | null;
}>;

/** Root-level producers, which are the only eligible final-output selections. */
export function listWorkflowFinalOutputOptions(
  draft: WorkflowEditorDraft,
): readonly WorkflowProducerOption[] {
  const options: WorkflowProducerOption[] = [];
  for (const block of draft.blocks) {
    options.push({ blockId: block.id, label: workflowBlockReferenceLabel(block), scope: { kind: 'current' }, isBranch: false });
    if (block.kind === 'parallel') {
      block.branches.forEach((branch, index) => {
        options.push({ blockId: branch.id, label: workflowParallelBranchLabel(branch.name, index + 1),
          scope: { kind: 'current' }, isBranch: true });
      });
    }
  }
  return options;
}

// ---------------------------------------------------------------------------
// Declared inputs
// ---------------------------------------------------------------------------

export type WorkflowRunInputValue = Readonly<{ name: string; value: JsonValue | undefined }>;

export type WorkflowRunInputFieldState = Readonly<{
  definition: WorkflowInputDefinition;
  value: JsonValue | undefined;
  /** Blocking means Run stays unavailable until it is repaired. */
  blocking: boolean;
  errorCode: 'missing_required_input' | 'invalid_input' | null;
  minimumItemsNeeded?: number;
  /** The start fills this Session in when it happens; a chosen one still wins. */
  filledByOriginSession?: true;
  /** Each scheduled start fills in the month before it, read in this zone; a chosen month still wins. */
  filledByScheduleInZone?: string;
  /** A step works somewhere else with this choice, so an existing Session can't be it. */
  needsNewAgent?: true;
}>;

/** The input's own rule when each start takes the calendar month before it; null for every other input. */
export function readPreviousMonthDefault(definition: Pick<WorkflowInputDefinition, 'defaultFrom'>) {
  return typeof definition.defaultFrom === 'object' ? definition.defaultFrom : null;
}

/**
 * Projects the Run-now sheet in authored declaration order. Required status
 * marks a field and blocks the command; it never reorders the form.
 */
export function projectWorkflowRunInputFields(params: Readonly<{
  inputs: readonly WorkflowInputDefinition[];
  /** The Workflow these inputs belong to: its steps decide whether an Agent input may be an existing Session. */
  definition?: Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd'>;
  values: Readonly<Record<string, JsonValue | undefined>>;
  /** Uncommitted text buffers; seeded values above are already semantic JSON. */
  rawTextValues?: Readonly<Record<string, string>>;
  /** Host context supplies only defaults; an explicitly chosen input always wins. */
  originSession?: ActionSessionAddressV1;
  /** A Session-creation trigger binds this context only after the Session is born. */
  deferOriginSessionDefault?: boolean;
  /** A schedule can bind this default using its zone, or using the Workflow fallback when null. */
  admittedScheduleTimezone?: string | null;
  /** A start by hand at this moment: a month the Workflow takes from its start is filled in and stays editable. */
  startsByHandAt?: number;
}>): readonly WorkflowRunInputFieldState[] {
  const values = resolveWorkflowContextInputDefaultsV1({ inputs: [...params.inputs] },
    Object.fromEntries(Object.entries(params.values).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined)),
    params.originSession);
  return params.inputs.map((definition): WorkflowRunInputFieldState => {
    const filledByOriginSession = params.deferOriginSessionDefault === true && definition.defaultFrom === 'origin_session';
    const previousMonth = readPreviousMonthDefault(definition);
    const filledByScheduleInZone = previousMonth === null || params.admittedScheduleTimezone === undefined ? undefined
      : params.admittedScheduleTimezone ?? previousMonth.timeZone;
    const requiresValue = definition.required && !filledByOriginSession && filledByScheduleInZone === undefined;
    const needsNewAgent = params.definition !== undefined && definition.inputType !== undefined && 'hostType' in definition.inputType
      && definition.inputType.hostType === 'agentParticipant' && findWorkflowStepRefusingSessionV1(params.definition, definition.name) !== undefined;
    const filled = { ...(filledByOriginSession ? { filledByOriginSession } as const : {}),
      ...(filledByScheduleInZone === undefined ? {} : { filledByScheduleInZone }), ...(needsNewAgent ? { needsNewAgent } as const : {}) };
    const rawText = params.rawTextValues?.[definition.name];
    const draft = rawText === undefined ? null : parseWorkflowInputTextDraft(definition, rawText);
    if (draft?.invalid) return { definition, value: undefined, blocking: true, errorCode: 'invalid_input', ...filled };
    const supplied = draft === null ? values[definition.name] : draft.value;
    const value = supplied !== undefined ? supplied : previousMonth !== null && params.startsByHandAt !== undefined
      ? previousCalendarMonth(params.startsByHandAt, previousMonth.timeZone ?? readDeviceTimeZone() ?? undefined) : definition.default;
    if (value === undefined) return {
      definition,
      value,
      blocking: requiresValue,
      errorCode: requiresValue ? 'missing_required_input' : null,
      ...(requiresValue && definition.minItems !== undefined ? { minimumItemsNeeded: definition.minItems } : {}),
      ...filled,
    };
    const matchesValueType = definition.valueType === 'json'
      || (definition.valueType === 'string' && typeof value === 'string')
      || (definition.valueType === 'number' && typeof value === 'number')
      || (definition.valueType === 'boolean' && typeof value === 'boolean');
    const matches = matchesValueType
      && !(needsNewAgent && [value].flat().some(choice => normalizeAuthoredExecutableParticipantSelectionV1(choice)?.kind === 'session')) && (!definition.inputType || !('hostType' in definition.inputType)
      || validateInputFieldSchema({ field: workflowInputToFieldHint(definition), value }).status === 'valid');
    const minimumItemsNeeded = matches && definition.minItems !== undefined
      && (!Array.isArray(value) || value.length < definition.minItems) ? definition.minItems : undefined;
    const blocking = !matches || minimumItemsNeeded !== undefined;
    return {
      definition,
      value,
      blocking,
      errorCode: blocking ? 'invalid_input' : null,
      ...(minimumItemsNeeded === undefined ? {} : { minimumItemsNeeded }),
      ...filled,
    };
  });
}

/** The `workflow.run.start` input map, omitting values the author left unset. */
export function buildWorkflowRunStartInputs(
  fields: readonly WorkflowRunInputFieldState[],
): Readonly<Record<string, JsonValue>> | undefined {
  const entries = fields
    .filter((field): field is WorkflowRunInputFieldState & { value: JsonValue } => field.value !== undefined)
    .map((field) => [field.definition.name, field.value] as const);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

// ---------------------------------------------------------------------------
// Save eligibility
// ---------------------------------------------------------------------------

export type WorkflowSaveBlockedReason =
  | 'name_required'
  | 'unsupported_persisted_attachment'
  | 'definition_invalid';

/**
 * Save is unavailable only for reasons the author can act on, and the reason is
 * specific: a staged-media attachment without a durable Account reference blocks
 * Save rather than being silently dropped.
 */
export function resolveWorkflowSaveBlockedReason(params: Readonly<{
  draft: WorkflowEditorDraft;
  validation: WorkflowDraftValidation;
}>): WorkflowSaveBlockedReason | null {
  if (params.draft.name.trim().length === 0) return 'name_required';
  if (params.validation.issues.some((issue) => issue.code === 'unsupported_persisted_attachment')) {
    return 'unsupported_persisted_attachment';
  }
  return params.validation.valid ? null : 'definition_invalid';
}

/**
 * Why a page-level command cannot make progress right now.
 *
 * Run now, Schedule and Export share this one owner so a disabled control can
 * always name its cause. A control that cannot say why it is inert is the
 * silent no-op UX §3.3 forbids, and three local predicates would drift.
 */
export type WorkflowCommandBlockedReason =
  | WorkflowSaveBlockedReason
  /** No exact Machine and project folder has been resolved for this draft. */
  | 'target_required'
  /** The same command is already in flight; duplicate submission is refused. */
  | 'pending'
  /** The workflow has no steps yet: there is nothing to run (Run now draws disabled, lab states-v-empty). */
  | 'steps_required';

export function resolveWorkflowRunBlockedReason(params: Readonly<{
  draft: Pick<WorkflowEditorDraft, 'blocks'>;
  validation: WorkflowDraftValidation;
  /** True only when an exact Machine and a non-empty project directory exist. */
  targetResolved: boolean;
  pending?: boolean;
}>): WorkflowCommandBlockedReason | null {
  if (params.pending === true) return 'pending';
  // Before the Machine: with no steps, choosing where to run would lead nowhere.
  if (params.draft.blocks.length === 0) return 'steps_required';
  if (!params.targetResolved) return 'target_required';
  return params.validation.valid ? null : 'definition_invalid';
}

/**
 * Export serializes through the canonical definition codec, which rejects an
 * invalid draft. Refusing before the press is truthful; alerting after it is
 * the failure this replaces. A name is not required to export.
 */
export function resolveWorkflowExportBlockedReason(params: Readonly<{
  validation: WorkflowDraftValidation;
}>): WorkflowCommandBlockedReason | null {
  return params.validation.valid ? null : 'definition_invalid';
}
