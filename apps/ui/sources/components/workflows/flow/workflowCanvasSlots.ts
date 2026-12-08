import type { HappierWorkMapSlot } from '@happier-dev/plugin-ui/presentation';
import {
  findWorkflowBlockListRef,
  getWorkflowBlockList,
  type WorkflowBlockListRef,
  type WorkflowBlockSlot,
  type WorkflowDefinitionDraftV1,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import type {
  WorkflowFlowNode,
  WorkflowFlowProjection,
} from './workflowFlowProjection';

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
  draft: WorkflowDefinitionDraftV1,
  node: WorkflowFlowNode | undefined,
) {
  if (
    node === undefined ||
    node.kind === 'evaluator' ||
    node.nodeId !== node.blockId
  )
    return null;
  const list = findWorkflowBlockListRef(draft, node.blockId);
  const blocks = list === null ? null : getWorkflowBlockList(draft, list);
  const index = blocks?.findIndex((block) => block.id === node.blockId) ?? -1;
  return list === null || index < 0 ? null : { list, index };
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
  const before = blockPlace(draft, sibling(slot.index - 1));
  if (before !== null) return { list: before.list, index: before.index + 1 };
  const after = blockPlace(draft, sibling(slot.index));
  if (after !== null) return after;
  const list =
    parent === null
      ? { kind: 'root' as const }
      : resolveWorkflowCanvasNodeList(projection, parent);
  const blocks = list === null ? null : getWorkflowBlockList(draft, list);
  if (list === null || blocks === null) return null;
  return { list, index: slot.index === 0 ? 0 : blocks.length };
}
