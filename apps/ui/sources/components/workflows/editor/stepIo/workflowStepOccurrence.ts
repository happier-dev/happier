import {
  findWorkflowBlockListRef,
  type WorkflowBlockListRef,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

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
    default:
      return null;
  }
}

/**
 * The occurrence a step's Test step and output pin address while it is edited (Plan D `OD-D1`): its block with the
 * coordinator's scope from the outside in. A lane carries its branch, a Repeat its first round, an If nothing. A list
 * the coordinator does not scope (the workflow's own lists, a group, a failure path) ends the walk.
 */
export function resolveWorkflowStepOccurrencePath(
  draft: WorkflowEditorDraft,
  blockId: string,
): WorkflowInvocationPathV1 {
  const scope: WorkflowInvocationScopeEntry[] = [];
  let current = blockId;
  for (;;) {
    const list = findWorkflowBlockListRef(draft, current);
    const parent = list === null ? null : enclosing(list);
    if (parent === null) break;
    if (parent.entry !== null) scope.unshift(parent.entry);
    current = parent.ownerId;
  }
  return { blockId, scope };
}
