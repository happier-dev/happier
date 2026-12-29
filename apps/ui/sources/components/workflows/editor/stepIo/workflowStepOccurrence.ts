import {
  getWorkflowDraftBlockIndex,
  removeWorkflowBlock,
  rewriteWorkflowBlockReferences,
  type WorkflowBlockListRef,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
  compareWorkflowAuthoredOccurrenceOrderV1,
  createWorkflowAuthoredOccurrenceLocatorV1,
  resolveWorkflowExecutionSeedTargetV1,
} from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowAuthoredProducerRef, WorkflowAuthoredResultReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { walkWorkflowBlocks, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { firstBlockingWorkflowIssue, resolveWorkflowIssueBlockId, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';
import type { WorkflowTestStepRequest } from './WorkflowStepIoOverlay';

/** Only this cut and its inputs cross into a private Test step start. */
export function projectWorkflowTestStepCut(request: WorkflowTestStepRequest) {
  return {
    fromOccurrencePath: request.fromOccurrencePath,
    ...(request.seed === undefined ? {} : { seed: request.seed }),
    ...(request.mockOutputs.length === 0 ? {} : { mockOutputs: [...request.mockOutputs] }),
  };
}

/** A child Workflow has its own block identities, even when a block ID matches this draft. */
export function workflowEditorBlockIdForRunOccurrence(path: WorkflowInvocationPathV1): string | null {
  return path.scope.some(entry => entry.kind === 'workflow') ? null : path.blockId;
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
  result: (reference: WorkflowAuthoredResultReference) => void;
  producer: (producer: WorkflowAuthoredProducerRef) => void;
}>): void {
  const { blocksById } = getWorkflowDraftBlockIndex(draft);
  const read = (block: WorkflowBlock): void => {
    rewriteWorkflowBlockReferences(block, {
      reference: (reference) => {
        if (reference.kind === 'result') visit.result(reference);
        if ('producer' in reference) visit.producer(reference.producer);
        return reference;
      },
      producer: (producer) => { visit.producer(producer); return producer; },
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

export type WorkflowTestStepResultRead = Readonly<{
  occurrencePath: WorkflowInvocationPathV1;
  requireCompletedLoop?: true;
  optional?: true;
}>;

/** The earlier results a Test step reads, with required references taking precedence for the same occurrence. */
export function listWorkflowTestStepResultReads(
  draft: WorkflowEditorDraft,
  fromOccurrencePath: WorkflowInvocationPathV1,
): readonly WorkflowTestStepResultRead[] {
  const paths = new Map<string, WorkflowTestStepResultRead>();
  visitTestStepReads(draft, fromOccurrencePath.blockId, {
    result: (reference) => {
      const path = resolveWorkflowProducerOccurrencePath(draft, reference.producer, fromOccurrencePath);
      if (path === null) return;
      const key = JSON.stringify(path);
      const previous = paths.get(key);
      const optional = reference.optional === true && (previous === undefined || previous.optional === true);
      const requireCompletedLoop = reference.producer.scope.kind === 'item' || previous?.requireCompletedLoop === true;
      paths.set(key, { occurrencePath: path, ...(optional ? { optional: true } : {}),
        ...(requireCompletedLoop ? { requireCompletedLoop: true } : {}) });
    },
    producer: () => {},
  });
  if (paths.size === 0) return [];
  const locate = createWorkflowAuthoredOccurrenceLocatorV1(draftAsStructuralDefinition(draft), {});
  const target = locate(fromOccurrencePath);
  if (target === undefined) return [];
  return [...paths.values()].filter(({ occurrencePath }) => {
    const producer = locate(occurrencePath);
    return producer !== undefined && compareWorkflowAuthoredOccurrenceOrderV1(producer.order, target.order) === 'before';
  });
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
  visitTestStepReads(draft, blockId, { result: () => {}, producer: (producer) => {
    kept.add(producer.blockId);
    for (const id of enclosingBlockIds(draft, producer.blockId)) kept.add(id);
  } });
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
