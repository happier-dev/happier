import {
  findWorkflowBlockListRef,
  type WorkflowBlockListRef,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
  compareWorkflowAuthoredOccurrenceOrderV1,
  createWorkflowAuthoredOccurrenceLocatorV1,
} from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowPinnedOutput } from '@/sync/domains/workflows/workflowPinnedOutputs';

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

/**
 * Resolve a producer's occurrence path in the context of the currently inspected consumer occurrence.
 * Any enclosing loop or parallel scope shared with the consumer inherits the consumer's exact iteration/branch.
 */
export function resolveWorkflowProducerOccurrencePath(
  draft: WorkflowEditorDraft,
  producerBlockId: string,
  consumerOccurrencePath: WorkflowInvocationPathV1,
): WorkflowInvocationPathV1 {
  const fallback = resolveWorkflowStepOccurrencePath(draft, producerBlockId);
  if (fallback.scope.length === 0 || consumerOccurrencePath.scope.length === 0) {
    return fallback;
  }
  const scope = fallback.scope.map((entry) => {
    const match = consumerOccurrencePath.scope.find(
      (candidate) => candidate.kind === entry.kind && candidate.blockId === entry.blockId,
    );
    return match ?? entry;
  });
  return { blockId: producerBlockId, scope };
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
