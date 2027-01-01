import {
  findWorkflowBlock,
  findWorkflowStepFailureOwnerId,
  getWorkflowDraftBlockIndex,
  removeWorkflowBlock,
  resolveWorkflowBranchLeafResultPathTarget,
  resolveWorkflowDraftResultPathTarget,
  rewriteWorkflowBlockReferences,
  type WorkflowBlockListRef,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
  compareWorkflowAuthoredOccurrenceOrderV1,
  createWorkflowAuthoredOccurrenceLocatorV1,
  resolveWorkflowExecutionSeedTargetV1,
} from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { readWorkflowWorkspaceReferenceDescriptorV1, type WorkflowInvocationPathV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { declaresWorkflowReadingReportV1, WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import { readWorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readWorkflowValuePathV1, selectWorkflowLoopTrailingScope, type WorkflowAuthoredProducerRef, type WorkflowAuthoredResultReference, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { walkWorkflowBlocks, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { firstBlockingWorkflowIssue, locateWorkflowConsumerLevels, resolveWorkflowIssueBlockId, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { findWorkflowPinnedOutput, type WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';
import type { WorkflowTestStepRequest } from './WorkflowStepIoOverlay';

/** Only this cut and its inputs cross into a private Test step start. */
export function projectWorkflowTestStepCut(request: WorkflowTestStepRequest) {
  return {
    fromOccurrencePath: request.fromOccurrencePath,
    ...(request.seed === undefined ? {} : { seed: request.seed }),
    ...(request.eventSourceRunId === undefined ? {} : { eventSourceRunId: request.eventSourceRunId }),
    ...(request.mockOutputs.length === 0 ? {} : { mockOutputs: [...request.mockOutputs] }),
  };
}

/** A child Workflow has its own block identities, even when a block ID matches this draft. */
export function workflowEditorBlockIdForRunOccurrence(path: WorkflowInvocationPathV1): string | null {
  return path.scope.some(entry => entry.kind === 'workflow') ? null : path.blockId;
}

/** The step of this draft that called the child Workflow an occurrence ran in; null for a step of the draft itself. */
export function workflowEditorCallingBlockIdForRunOccurrence(path: WorkflowInvocationPathV1): string | null {
  return path.scope.find(entry => entry.kind === 'workflow')?.blockId ?? null;
}

type WorkflowInvocationScopeEntry = WorkflowInvocationPathV1['scope'][number];

/** The block that owns a list, and the scope entry an invocation inside that list carries for it, if any. */
function enclosing(
  list: WorkflowBlockListRef,
): Readonly<{
  ownerId: string;
  entry: WorkflowInvocationScopeEntry | null;
}> | null {
  switch (list.kind) {
    case 'loopBody':
      return {
        ownerId: list.loopId,
        entry: { kind: 'iteration', blockId: list.loopId, index: 0 },
      };
    case 'parallelBranch':
      return {
        ownerId: list.parallelId,
        entry: {
          kind: 'branch',
          blockId: list.parallelId,
          branchId: list.branchId,
        },
      };
    case 'ifThen':
    case 'ifOtherwise':
      return { ownerId: list.ifId, entry: null };
    case 'groupBody':
    case 'groupAlways':
      return { ownerId: list.groupId, entry: null };
    case 'stepFailure':
      return { ownerId: list.stepId, entry: null };
    default:
      return null;
  }
}

/**
 * The occurrence a step's Test step and output pin address while it is edited (Plan D `OD-D1`): its block with the
 * coordinator's scope from the outside in. A lane carries its branch, a Repeat its first round, and unscoped containers
 * (If, Group, step failure path) preserve their outer scope without adding a marker. The workflow's own root lists end
 * the walk.
 */
export function resolveWorkflowStepOccurrencePath(
  draft: WorkflowEditorDraft,
  blockId: string,
): WorkflowInvocationPathV1 {
  const scope: WorkflowInvocationScopeEntry[] = [];
  const index = getWorkflowDraftBlockIndex(draft);
  let current = blockId;
  for (;;) {
    const place = index.placeByBlockId.get(current);
    if (place === undefined) {
      // An evaluator runs inside its Repeat, but is not a movable Canvas slot.
      const ownerId = index.parentBlockIdByBlockId.get(current);
      const owner = ownerId === undefined ? undefined : index.blocksById.get(ownerId);
      if (owner?.kind !== 'loop' || owner.repetition.kind !== 'evaluate' || owner.repetition.evaluator.id !== current) break;
      scope.unshift({ kind: 'iteration', blockId: owner.id, index: 0 });
      current = owner.id;
      continue;
    }
    const parent = enclosing(place.list);
    if (parent === null) break;
    if (parent.entry !== null) scope.unshift(parent.entry);
    current = parent.ownerId;
  }
  return { blockId, scope };
}

/**
 * Resolve a producer's occurrence path in the context of the currently inspected consumer occurrence.
 * A previous-iteration reference in the first item has no occurrence to open.
 */
export function resolveWorkflowProducerOccurrencePath(
  draft: WorkflowEditorDraft,
  producer: WorkflowAuthoredProducerRef,
  consumerOccurrencePath: WorkflowInvocationPathV1,
  selectedItemIndex?: JsonValue,
): WorkflowInvocationPathV1 | null {
  const fallback = resolveWorkflowStepOccurrencePath(draft, producer.blockId);
  const scope = fallback.scope.map((entry) => consumerOccurrencePath.scope.find(
    (candidate) => candidate.kind === entry.kind && candidate.blockId === entry.blockId,
  ) ?? entry);
  if (producer.scope.kind === 'previous_iteration') {
    const { loopBlockId } = producer.scope;
    const consumerIteration = consumerOccurrencePath.scope.find(
      (entry) => entry.kind === 'iteration' && entry.blockId === loopBlockId,
    );
    const index = scope.findIndex((entry) => entry.kind === 'iteration' && entry.blockId === loopBlockId);
    if (consumerIteration?.kind !== 'iteration' || consumerIteration.index === 0 || index < 0) return null;
    scope[index] = { ...consumerIteration, index: consumerIteration.index - 1 };
  }
  if (producer.scope.kind === 'item') {
    const { loopBlockId, index: selector } = producer.scope;
    const index = selector.kind === 'literal' ? selector.value : selectedItemIndex;
    const position = scope.findIndex((entry) => entry.kind === 'iteration' && entry.blockId === loopBlockId);
    if (position < 0 || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return null;
    scope[position] = { kind: 'iteration', blockId: loopBlockId, index };
  }
  return { blockId: producer.blockId, scope };
}

function workflowBranchResultReference<T extends WorkflowTestStepResultReference>(
  draft: WorkflowEditorDraft,
  reference: T,
): T {
  const branch = getWorkflowDraftBlockIndex(draft).branchesById.get(reference.producer.blockId);
  const target = branch === undefined ? null : resolveWorkflowBranchLeafResultPathTarget(branch, reference.path);
  return target === null ? reference : {
    ...reference, producer: { ...reference.producer, blockId: target.block.id },
    path: reference.path.slice(target.pathIndex),
  };
}

function readLoopRepetitionInput(draft: WorkflowEditorDraft, blockId: string): Readonly<{
  kind: 'items' | 'count';
  reference: WorkflowValueReference;
}> | undefined {
  const loop = findWorkflowBlock(draft, blockId);
  if (loop?.kind !== 'loop') return undefined;
  const { repetition } = loop;
  if (repetition.kind === 'items') return { kind: 'items', reference: repetition.items };
  if (repetition.kind === 'count') return { kind: 'count', reference: repetition.count };
  return { kind: 'count', reference: typeof repetition.maxIterations === 'number'
    ? { kind: 'literal', value: repetition.maxIterations }
    : repetition.maxIterations };
}

function workflowReadingResultPathIndex(draft: WorkflowEditorDraft, reference: WorkflowAuthoredResultReference): number | undefined {
  if (!reference.path.includes(WORKFLOW_READING_RESULT_FIELD_V1)) return undefined;
  const target = resolveWorkflowDraftResultPathTarget(draft, reference.producer.blockId, reference.path);
  return target && reference.path[target.pathIndex] === WORKFLOW_READING_RESULT_FIELD_V1
    && declaresWorkflowReadingReportV1(target.block) ? target.pathIndex : undefined;
}

/**
 * Project a value at this occurrence. The caller supplies recorded or submitted inputs and
 * the result and progress belonging to that same context.
 */
export function readWorkflowOccurrenceValue(params: Readonly<{
  draft: WorkflowEditorDraft;
  reference: WorkflowValueReference;
  consumerOccurrencePath: WorkflowInvocationPathV1;
  inputs?: Readonly<Record<string, JsonValue>> | undefined;
  triggerEventValues?: WorkflowRunGetResultV1['triggerEventValues'];
  readProducerProgress?: (path: WorkflowInvocationPathV1) => WorkflowProgressEnvelopeV1 | undefined;
  pins?: readonly WorkflowPinnedOutput[];
  readResult?: (path: WorkflowInvocationPathV1, reference: WorkflowAuthoredResultReference) => JsonValue | undefined;
}>): JsonValue | undefined {
  const { draft, reference, consumerOccurrencePath, inputs, triggerEventValues, pins, readProducerProgress, readResult } = params;
  switch (reference.kind) {
    case 'literal':
      return reference.value;
    case 'trigger_event':
      return readWorkflowTriggerEventValueV1(triggerEventValues, reference);
    case 'input': {
      const value = inputs?.[reference.name];
      if (value === undefined) return undefined;
      return reference.path && reference.path.length > 0
        ? readWorkflowValuePathV1(value, reference.path)
        : value;
    }
    case 'result': {
      const result = workflowBranchResultReference(draft, reference);
      const { scope } = result.producer;
      const selectedItemIndex = scope.kind === 'item' ? readWorkflowOccurrenceValue({ ...params, reference: scope.index }) : undefined;
      const producerPath = resolveWorkflowProducerOccurrencePath(
        draft,
        result.producer,
        consumerOccurrencePath,
        selectedItemIndex,
      );
      if (producerPath === null) return undefined;
      const pin = pins === undefined ? null : findWorkflowPinnedOutput(pins, producerPath);
      const readingPathIndex = workflowReadingResultPathIndex(draft, result);
      if (readingPathIndex !== undefined) {
        if (readResult) {
          readResult(producerPath, result);
          return undefined;
        }
        // Values opens the direct producer (including a resolved parallel branch leaf).
        // A pin replaces the occurrence's ordinary result and supplies no Reading.
        const reading = readingPathIndex === 0 && pin === null ? readProducerProgress?.(producerPath)?.reading : undefined;
        return reading === undefined ? undefined : readWorkflowValuePathV1(projectNativeJsonValueForTransport(reading), result.path.slice(1));
      }
      const base = readResult !== undefined ? readResult(producerPath, result)
        : pin !== null ? pin.output : readProducerProgress?.(producerPath)?.result;
      if (base === undefined) return undefined;
      return result.path.length > 0 ? readWorkflowValuePathV1(base, result.path) : base;
    }
    case 'item':
    case 'iteration': {
      const { scope } = consumerOccurrencePath;
      for (let index = scope.length - 1; index >= 0; index--) {
        const marker = scope[index];
        if (marker?.kind !== 'iteration') continue;
        let repetition = reference.kind === 'item' ? readLoopRepetitionInput(draft, marker.blockId) : undefined;
        // A count or evaluator loop keeps the item from the nearest enclosing For each.
        if (reference.kind === 'item' && repetition?.kind !== 'items') continue;
        if (reference.field === 'index') return marker.index;
        if (reference.field === 'position') return marker.index + 1;
        if (reference.field === 'stopReason') return null;
        repetition ??= readLoopRepetitionInput(draft, marker.blockId);
        if (!repetition) return undefined;
        const input = readWorkflowOccurrenceValue({
          ...params,
          reference: repetition.reference,
          consumerOccurrencePath: { blockId: marker.blockId, scope: scope.slice(0, index) },
        });
        if (repetition.kind === 'count') return typeof input === 'number' ? input : undefined;
        if (!Array.isArray(input)) return undefined;
        if (reference.field !== 'value') return input.length;
        const value = input[marker.index];
        if (value === undefined) return undefined;
        return reference.path && reference.path.length > 0 ? readWorkflowValuePathV1(value, reference.path) : value;
      }
      return undefined;
    }
    case 'workspace': {
      const producerPath = resolveWorkflowProducerOccurrencePath(draft, reference.producer, consumerOccurrencePath);
      if (producerPath === null) return undefined;
      const descriptor = readWorkflowWorkspaceReferenceDescriptorV1(readProducerProgress?.(producerPath));
      return descriptor?.[reference.field];
    }
    case 'step_failure': {
      const blockId = findWorkflowStepFailureOwnerId(draft, consumerOccurrencePath.blockId);
      const failedPath = blockId === undefined ? null
        : resolveWorkflowProducerOccurrencePath(draft, { blockId, scope: { kind: 'current' } }, consumerOccurrencePath);
      const reason = failedPath === null ? undefined : readProducerProgress?.(failedPath)?.reason;
      if (reason === undefined) return undefined;
      const cause = reason.failureCause ?? { errorCode: reason.code };
      return reference.field === 'cause' ? cause : cause.errorCode ?? reason.code;
    }
    default:
      return undefined;
  }
}

function draftAsStructuralDefinition(draft: WorkflowEditorDraft): WorkflowDefinitionV1 {
  return {
    version: 1,
    inputs: [...draft.inputs],
    defaults: draft.defaults,
    blocks: [...draft.blocks],
    ...(draft.onRunFailure ? { onRunFailure: [...draft.onRunFailure] } : {}),
    ...(draft.alwaysAtEnd ? { alwaysAtEnd: [...draft.alwaysAtEnd] } : {}),
  };
}

export function canTestWorkflowStepOccurrence(
  draft: WorkflowEditorDraft,
  path: WorkflowInvocationPathV1,
): boolean {
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(draftAsStructuralDefinition(draft), {});
  return resolveWorkflowExecutionSeedTargetV1(locate, path, 'test_step') !== undefined;
}

/**
 * Keep only device pins whose occurrence is strictly upstream (`before`) of the selected Test Step cut,
 * using the canonical protocol occurrence-order owner so selected or later pins never fail cut validation.
 */
export function filterWorkflowTestStepMockOutputs(params: Readonly<{
  draft: WorkflowEditorDraft;
  fromOccurrencePath: WorkflowInvocationPathV1;
  pins: readonly WorkflowPinnedOutput[];
}>): readonly WorkflowPinnedOutput[] {
  if (params.pins.length === 0) return params.pins;
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(
    draftAsStructuralDefinition(params.draft),
    {},
  );
  const target = locate(params.fromOccurrencePath);
  if (!target) return [];
  const filtered: WorkflowPinnedOutput[] = [];
  const seen = new Set<string>();
  for (const pin of params.pins) {
    const candidate = locate(pin.occurrencePath);
    if (!candidate) continue;
    if (compareWorkflowAuthoredOccurrenceOrderV1(candidate.order, target.order) !== 'before') {
      continue;
    }
    const key = JSON.stringify(pin.occurrencePath);
    if (seen.has(key)) continue;
    seen.add(key);
    filtered.push(pin);
  }
  return filtered;
}

/** The blocks around this one, inside out. */
function enclosingBlockIds(draft: WorkflowEditorDraft, blockId: string): readonly string[] {
  const { parentBlockIdByBlockId } = getWorkflowDraftBlockIndex(draft);
  const ids: string[] = [];
  for (let id = parentBlockIdByBlockId.get(blockId); id !== undefined; id = parentBlockIdByBlockId.get(id)) ids.push(id);
  return ids;
}

/** Calls back with what a Test step of this block reads: its own fields, and those of the containers it starts in. */
function visitTestStepReads(draft: WorkflowEditorDraft, blockId: string, visit: Readonly<{
  result: (reference: WorkflowTestStepResultReference) => void;
  producer: (producer: WorkflowAuthoredProducerRef) => void;
}>): void {
  const { blocksById } = getWorkflowDraftBlockIndex(draft);
  const visitProducer = (producer: WorkflowAuthoredProducerRef): WorkflowAuthoredProducerRef => {
    visit.producer(producer);
    return producer;
  };
  const read = (block: WorkflowBlock): void => {
    rewriteWorkflowBlockReferences(block, {
      reference: (reference) => {
        if (reference.kind === 'result' || reference.kind === 'loop_trailing_count') visit.result(reference);
        return reference;
      },
      producer: visitProducer,
      inputName: (name) => name,
      child: (child) => child,
    });
  };
  const target = blocksById.get(blockId);
  if (target === undefined) return;
  // The tested step starts whatever its own condition says, so that condition reads nothing.
  read('onlyWhen' in target ? { ...target, onlyWhen: undefined } : target);
  for (const id of enclosingBlockIds(draft, blockId)) {
    const container = blocksById.get(id);
    if (container !== undefined && container.kind !== 'step') read(container);
  }
}

type WorkflowTestStepResultReference = Extract<WorkflowValueReference, { kind: 'result' | 'loop_trailing_count' }>;

export type WorkflowTestStepResultRead = Readonly<{
  occurrencePath: WorkflowInvocationPathV1;
  requireCompletedLoop?: true;
  optional?: true;
}>;

type ReadTestStepResult = (occurrencePath: WorkflowInvocationPathV1) => JsonValue | undefined;

export type WorkflowTestStepResultPlan = Readonly<{
  reads: readonly WorkflowTestStepResultRead[];
  missingInputs: readonly string[];
}>;

export function createWorkflowTestStepResultPlanner(draft: WorkflowEditorDraft, fromOccurrencePath: WorkflowInvocationPathV1) {
  const references = new Set<WorkflowTestStepResultReference>();
  visitTestStepReads(draft, fromOccurrencePath.blockId, {
    result: reference => references.add(workflowBranchResultReference(draft, reference)),
    producer: () => {},
  });
  const dynamic = [...references].some(({ producer: { scope } }) => scope.kind === 'item' && scope.index.kind !== 'literal');
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(draftAsStructuralDefinition(draft), {});
  const target = locate(fromOccurrencePath);
  const { parentBlockIdByBlockId, blocksById } = getWorkflowDraftBlockIndex(draft);
  const evaluatorOwnerId = parentBlockIdByBlockId.get(fromOccurrencePath.blockId);
  const evaluatorOwner = evaluatorOwnerId === undefined ? undefined : blocksById.get(evaluatorOwnerId);
  const evaluatorHistory = evaluatorOwner?.kind === 'loop' && evaluatorOwner.repetition.kind === 'evaluate'
    && evaluatorOwner.repetition.evaluator.id === fromOccurrencePath.blockId ? evaluatorOwner.repetition.history : undefined;
  const evaluatorRound = evaluatorHistory === undefined || evaluatorHistory === 'none' ? -1
    : fromOccurrencePath.scope.findIndex(part => part.kind === 'iteration' && part.blockId === evaluatorOwnerId);

  return {
    dynamic,
    plan(
      inputs?: Readonly<Record<string, JsonValue>>,
      knownResult?: ReadTestStepResult,
      pinsOverSeed?: readonly WorkflowPinnedOutput[],
    ): WorkflowTestStepResultPlan {
      const paths = new Map<string, WorkflowTestStepResultRead>();
      const missingInputs = new Set<string>();
      for (const reference of references) {
        const { producer: { blockId, scope } } = reference;
        const optional = reference.kind === 'loop_trailing_count' ? true : reference.optional;
        const readResult = (occurrencePath: WorkflowInvocationPathV1, result: WorkflowTestStepResultReference): JsonValue | undefined => {
          const producer = locate(occurrencePath);
          if (producer === undefined || target === undefined
            || compareWorkflowAuthoredOccurrenceOrderV1(producer.order, target.order) !== 'before') return undefined;
          const seedPin = pinsOverSeed === undefined ? null : findWorkflowPinnedOutput(pinsOverSeed, occurrencePath);
          if (result.kind === 'result' && workflowReadingResultPathIndex(draft, result) !== undefined) {
            // An unseeded Test only has ordinary results. A pin replaces the seeded occurrence and its report.
            if (optional !== true && result.optional !== true && (pinsOverSeed === undefined || seedPin !== null)) {
              missingInputs.add(occurrencePath.blockId);
            }
            return undefined;
          }
          if (pinsOverSeed !== undefined) return seedPin?.output;
          const key = JSON.stringify(occurrencePath);
          const previous = paths.get(key);
          const optionalRead = (optional === true || (result.kind === 'result' && result.optional === true)) && (previous === undefined || previous.optional === true);
          const requireCompletedLoop = result.producer.scope.kind === 'item' || previous?.requireCompletedLoop === true;
          paths.set(key, { occurrencePath, ...(optionalRead ? { optional: true } : {}),
            ...(requireCompletedLoop ? { requireCompletedLoop: true } : {}) });
          return knownResult?.(occurrencePath);
        };
        if (reference.kind === 'loop_trailing_count') {
          const levels = locateWorkflowConsumerLevels(draft, fromOccurrencePath.blockId) ?? [];
          const selection = selectWorkflowLoopTrailingScope(levels, scope);
          const loop = selection === undefined ? undefined : levels[selection.levelIndex]?.loop;
          const path = resolveWorkflowProducerOccurrencePath(draft, reference.producer, fromOccurrencePath);
          if (path === null || loop === undefined) continue;
          const position = path.scope.findIndex(part => part.kind === 'iteration' && part.blockId === loop.blockId);
          const first = path.scope[position];
          if (first?.kind !== 'iteration') continue;
          for (let index = first.index; index >= 0; index--) {
            readResult({ ...path, scope: path.scope.map((part, depth) => depth === position ? { ...first, index } : part) }, reference);
          }
          continue;
        }
        const index = scope.kind === 'item' && scope.index.kind !== 'literal'
          && (knownResult !== undefined || pinsOverSeed !== undefined)
          ? readWorkflowOccurrenceValue({
            draft, reference: scope.index, consumerOccurrencePath: fromOccurrencePath, inputs, readResult,
          }) : undefined;
        const path = resolveWorkflowProducerOccurrencePath(draft, reference.producer, fromOccurrencePath, index);
        if (path !== null) readResult(path, reference);
        else if (pinsOverSeed === undefined && scope.kind === 'item' && optional !== true) missingInputs.add(blockId);
      }
      const round = fromOccurrencePath.scope[evaluatorRound];
      if (pinsOverSeed === undefined && round?.kind === 'iteration') {
        const latest = evaluatorHistory === 'latest';
        for (let offset = 0; offset < round.index; offset++) {
          const index = latest ? round.index - 1 - offset : offset;
          const occurrencePath = { blockId: fromOccurrencePath.blockId,
            scope: fromOccurrencePath.scope.map((part, depth) => depth === evaluatorRound ? { ...round, index } : part) };
          const key = JSON.stringify(occurrencePath);
          if (!paths.has(key)) paths.set(key, { occurrencePath, ...(latest ? { optional: true } : {}) });
          if (latest && knownResult?.(occurrencePath) !== undefined) break;
        }
      }
      return { reads: [...paths.values()], missingInputs: [...missingInputs] };
    },
  };
}

/** The earlier results independent of the submitted Test inputs. */
export function listWorkflowTestStepResultReads(
  draft: WorkflowEditorDraft,
  fromOccurrencePath: WorkflowInvocationPathV1,
): readonly WorkflowTestStepResultRead[] {
  return createWorkflowTestStepResultPlanner(draft, fromOccurrencePath).plan().reads;
}

/**
 * The draft a Test step starts: the authored one without the unfinished steps this test never reaches. What it runs, the
 * containers around it and the steps it reads stay, so their problems still stop it. A test that reuses a Run keeps every
 * earlier step in its place, as that Run is matched by position.
 */
export function draftForWorkflowTestStep(
  draft: WorkflowEditorDraft,
  test: Readonly<{ fromOccurrencePath: WorkflowInvocationPathV1; seed?: unknown }>,
): WorkflowEditorDraft {
  const { blockId } = test.fromOccurrencePath;
  const { blocksById } = getWorkflowDraftBlockIndex(draft);
  const target = blocksById.get(blockId);
  if (target === undefined) return draft;
  const kept = new Set([...walkWorkflowBlocks([target]).map((block) => block.id), ...enclosingBlockIds(draft, blockId)]);
  const keepProducer = (producer: WorkflowAuthoredProducerRef) => {
    kept.add(producer.blockId);
    for (const id of enclosingBlockIds(draft, producer.blockId)) kept.add(id);
  };
  visitTestStepReads(draft, blockId, {
    result: reference => keepProducer(workflowBranchResultReference(draft, reference).producer),
    producer: keepProducer,
  });
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(draftAsStructuralDefinition(draft), {});
  const targetOrder = locate(test.fromOccurrencePath)?.order;
  const reachedBefore = (id: string): boolean => {
    const order = locate(resolveWorkflowStepOccurrencePath(draft, id))?.order;
    return order === undefined || targetOrder === undefined
      || compareWorkflowAuthoredOccurrenceOrderV1(order, targetOrder) !== 'after';
  };
  let next = draft;
  for (;;) {
    const issue = firstBlockingWorkflowIssue(validateWorkflowEditorDraft(next));
    if (issue === null) return next;
    if (issue.path.startsWith('/finalOutput') && next.finalOutput !== undefined) {
      const { finalOutput: _unreached, ...rest } = next;
      next = rest;
      continue;
    }
    const ownerId = resolveWorkflowIssueBlockId(next, issue);
    if (ownerId === null || kept.has(ownerId) || (test.seed !== undefined && reachedBefore(ownerId))) return next;
    const removal = removeWorkflowBlock(next, ownerId);
    if (removal.removed === null) return next;
    next = removal.draft;
  }
}
