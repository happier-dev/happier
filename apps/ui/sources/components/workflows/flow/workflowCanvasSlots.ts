import type { HappierWorkMapSlot } from '@happier-dev/plugin-ui/presentation';
import type {
  WorkflowBlockListRef,
  WorkflowBlockSlot,
  WorkflowDefinitionDraftV1,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type {
  WorkflowFlowNode,
  WorkflowFlowProjection,
} from './workflowFlowProjection';

export type WorkflowCanvasDraftIndex = Readonly<{
  blocksById: ReadonlyMap<string, WorkflowBlock>;
  placeByBlockId: ReadonlyMap<
    string,
    Readonly<{ list: WorkflowBlockListRef; index: number }>
  >;
  parentBlockIdByBlockId: ReadonlyMap<string, string | null>;
  hasPositionalBranches: boolean;
}>;

const draftIndexCache = new WeakMap<
  WorkflowDefinitionDraftV1,
  WorkflowCanvasDraftIndex
>();

function listOwnerId(ref: WorkflowBlockListRef): string | undefined {
  switch (ref.kind) {
    case 'root':
    case 'onRunFailure':
    case 'alwaysAtEnd':
      return undefined;
    case 'loopBody':
      return ref.loopId;
    case 'parallelBranch':
      return ref.parallelId;
    case 'ifThen':
    case 'ifOtherwise':
      return ref.ifId;
    case 'groupBody':
    case 'groupAlways':
      return ref.groupId;
    case 'stepFailure':
      return ref.stepId;
  }
}

function getIndexedBlockList(
  draft: WorkflowDefinitionDraftV1,
  index: WorkflowCanvasDraftIndex,
  ref: WorkflowBlockListRef,
): readonly WorkflowBlock[] | null {
  if (ref.kind === 'root') return draft.blocks;
  if (ref.kind === 'onRunFailure' || ref.kind === 'alwaysAtEnd') {
    return draft[ref.kind] ?? [];
  }
  const owner = index.blocksById.get(listOwnerId(ref)!);
  if (owner === undefined) return null;
  if (ref.kind === 'loopBody') return owner.kind === 'loop' ? owner.body : null;
  if (ref.kind === 'parallelBranch') {
    return owner.kind === 'parallel'
      ? (owner.branches.find((branch) => branch.id === ref.branchId)?.blocks ??
          null)
      : null;
  }
  if (ref.kind === 'groupBody' || ref.kind === 'groupAlways') {
    return owner.kind === 'group'
      ? ref.kind === 'groupBody'
        ? owner.body
        : (owner.always ?? [])
      : null;
  }
  if (ref.kind === 'stepFailure') {
    return 'onFailure' in owner && owner.onFailure
      ? (owner.onFailure.steps ?? [])
      : null;
  }
  return owner.kind === 'if'
    ? ref.kind === 'ifThen'
      ? owner.then
      : owner.otherwise
    : null;
}

/** Single-pass index of block locations and containment per draft object identity. */
export function getWorkflowCanvasDraftIndex(
  draft: WorkflowDefinitionDraftV1,
): WorkflowCanvasDraftIndex {
  const cached = draftIndexCache.get(draft);
  if (cached !== undefined) return cached;

  const blocksById = new Map<string, WorkflowBlock>();
  const placeByBlockId = new Map<
    string,
    Readonly<{ list: WorkflowBlockListRef; index: number }>
  >();
  const parentBlockIdByBlockId = new Map<string, string | null>();
  let hasPositionalBranches = false;

  const visitList = (
    blocks: readonly WorkflowBlock[],
    listRef: WorkflowBlockListRef,
    parentBlockId: string | null,
  ): void => {
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i]!;
      blocksById.set(block.id, block);
      placeByBlockId.set(block.id, { list: listRef, index: i });
      parentBlockIdByBlockId.set(block.id, parentBlockId);
      if (block.runWhen === 'failure' || block.runWhen === 'always') {
        hasPositionalBranches = true;
      }
      switch (block.kind) {
        case 'parallel':
          for (const branch of block.branches) {
            visitList(
              branch.blocks,
              {
                kind: 'parallelBranch',
                parallelId: block.id,
                branchId: branch.id,
              },
              block.id,
            );
          }
          break;
        case 'loop':
          visitList(
            block.body,
            { kind: 'loopBody', loopId: block.id },
            block.id,
          );
          if (block.repetition.kind === 'evaluate') {
            const evaluator = block.repetition.evaluator;
            blocksById.set(evaluator.id, evaluator);
            parentBlockIdByBlockId.set(evaluator.id, block.id);
            if (
              evaluator.runWhen === 'failure' ||
              evaluator.runWhen === 'always'
            ) {
              hasPositionalBranches = true;
            }
            if (evaluator.onFailure?.steps) {
              visitList(
                evaluator.onFailure.steps,
                { kind: 'stepFailure', stepId: evaluator.id },
                evaluator.id,
              );
            }
          }
          break;
        case 'if':
          visitList(block.then, { kind: 'ifThen', ifId: block.id }, block.id);
          visitList(
            block.otherwise,
            { kind: 'ifOtherwise', ifId: block.id },
            block.id,
          );
          break;
        case 'group':
          visitList(
            block.body,
            { kind: 'groupBody', groupId: block.id },
            block.id,
          );
          if (block.always) {
            visitList(
              block.always,
              { kind: 'groupAlways', groupId: block.id },
              block.id,
            );
          }
          break;
        case 'step':
        case 'action':
        case 'workflow':
        case 'wait':
        case 'code':
          if (block.onFailure?.steps) {
            visitList(
              block.onFailure.steps,
              { kind: 'stepFailure', stepId: block.id },
              block.id,
            );
          }
          break;
        case 'finish':
          break;
      }
    }
  };

  visitList(draft.blocks, { kind: 'root' }, null);
  if (draft.onRunFailure) {
    visitList(draft.onRunFailure, { kind: 'onRunFailure' }, null);
  }
  if (draft.alwaysAtEnd) {
    visitList(draft.alwaysAtEnd, { kind: 'alwaysAtEnd' }, null);
  }

  const index: WorkflowCanvasDraftIndex = {
    blocksById,
    placeByBlockId,
    parentBlockIdByBlockId,
    hasPositionalBranches,
  };
  draftIndexCache.set(draft, index);
  return index;
}

/**
 * Exact O(1)-amortized check matching `moveWorkflowBlockToSlot` admissibility without cloning or
 * rebuilding the draft on every slot render or pointer move frame.
 */
export function canMoveWorkflowBlockToSlot(
  draft: WorkflowDefinitionDraftV1,
  blockId: string,
  slot: WorkflowBlockSlot,
): boolean {
  const index = getWorkflowCanvasDraftIndex(draft);
  if (index.hasPositionalBranches) return false;
  if (!index.blocksById.has(blockId) || !index.placeByBlockId.has(blockId)) {
    return false;
  }
  const destination = getIndexedBlockList(draft, index, slot.list);
  if (
    destination === null ||
    !Number.isSafeInteger(slot.index) ||
    slot.index < 0 ||
    slot.index > destination.length
  ) {
    return false;
  }
  let ownerId: string | null | undefined = listOwnerId(slot.list);
  while (ownerId !== undefined && ownerId !== null) {
    if (ownerId === blockId) return false;
    ownerId = index.parentBlockIdByBlockId.get(ownerId) ?? null;
  }
  if (
    destination[slot.index]?.id === blockId ||
    destination[slot.index - 1]?.id === blockId
  ) {
    return false;
  }
  return true;
}

/**
 * The authored block list a canvas node holds, when the draft can take a block there: a group's
 * steps, a loop's body, one lane, an If's Yes or Otherwise. A child workflow's nodes are its own
 * definition, read-only here, so their scoped ids never match a list in this draft.
 */
export function resolveWorkflowCanvasNodeList(
  projection: WorkflowFlowProjection,
  node: WorkflowFlowNode,
): WorkflowBlockListRef | null {
  switch (node.kind) {
    case 'group':
      return node.nodeId === node.blockId
        ? { kind: 'groupBody', groupId: node.blockId }
        : null;
    case 'loop':
      return node.nodeId === node.blockId
        ? { kind: 'loopBody', loopId: node.blockId }
        : null;
    case 'thenBranch':
      return node.nodeId === `${node.blockId}#then`
        ? { kind: 'ifThen', ifId: node.blockId }
        : null;
    case 'otherwiseBranch':
      return node.nodeId === `${node.blockId}#otherwise`
        ? { kind: 'ifOtherwise', ifId: node.blockId }
        : null;
    case 'branch': {
      const parallel =
        node.parentNodeId === null
          ? undefined
          : projection.nodesById.get(node.parentNodeId);
      return parallel !== undefined &&
        parallel.nodeId === parallel.blockId &&
        node.nodeId === `${parallel.blockId}#${node.blockId}`
        ? {
            kind: 'parallelBranch',
            parallelId: parallel.blockId,
            branchId: node.blockId,
          }
        : null;
    }
    default:
      return null;
  }
}

/** A sibling that is itself a block of this draft (not an evaluator, lane or child-workflow node). */
function blockPlace(
  index: WorkflowCanvasDraftIndex,
  node: WorkflowFlowNode | undefined,
) {
  if (
    node === undefined ||
    node.kind === 'evaluator' ||
    node.nodeId !== node.blockId
  )
    return null;
  return index.placeByBlockId.get(node.blockId) ?? null;
}

/**
 * Where a connection on the canvas puts a block: after the block above it, else before the block
 * below it, else into its container's own list (an empty lane or branch). The answer is the draft's
 * own list reference, so insert and move commit through the one edit owner.
 */
export function resolveWorkflowCanvasSlot(
  draft: WorkflowDefinitionDraftV1,
  projection: WorkflowFlowProjection,
  slot: HappierWorkMapSlot,
): WorkflowBlockSlot | null {
  const draftIndex = getWorkflowCanvasDraftIndex(draft);
  const parent =
    slot.parentNodeId === null
      ? null
      : (projection.nodesById.get(slot.parentNodeId) ?? null);
  if (slot.parentNodeId !== null && parent === null) return null;
  const siblingIds =
    parent === null ? projection.rootNodeIds : parent.childNodeIds;
  const sibling = (index: number) => {
    const id = siblingIds[index];
    return id === undefined ? undefined : projection.nodesById.get(id);
  };
  const before = blockPlace(draftIndex, sibling(slot.index - 1));
  if (before !== null) return { list: before.list, index: before.index + 1 };
  const after = blockPlace(draftIndex, sibling(slot.index));
  if (after !== null) return after;
  const list =
    parent === null
      ? { kind: 'root' as const }
      : resolveWorkflowCanvasNodeList(projection, parent);
  const blocks =
    list === null ? null : getIndexedBlockList(draft, draftIndex, list);
  if (list === null || blocks === null) return null;
  return { list, index: slot.index === 0 ? 0 : blocks.length };
}
