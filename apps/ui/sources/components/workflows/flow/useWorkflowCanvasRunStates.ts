import * as React from 'react';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import {
  createWorkflowInvocationStructureProjector,
  projectWorkflowFlowRunStates,
  readCurrentWorkflowInvocationProgress,
} from '@/components/workflows/run/workflowInvocationStructure';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useStorage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

import type { WorkflowFlowNodeRunState } from './workflowFlowProjection';

const EMPTY_STORAGE_SCOPE = Object.freeze({});

/**
 * The inspected Run's state on each canvas tile. Placement uses the same structure owner as the Run
 * screen, with current opened progress where available to resolve the selected sides of conditionals.
 */
export function useWorkflowCanvasRunStates(
  input: Readonly<{
    runId: string | null;
    definition: WorkflowDefinitionV1 | null;
    frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>> | undefined;
    scope?: ServerAccountScope | undefined;
  }>,
): ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]> | undefined {
  const { runId, definition, frozenChildren, scope } = input;
  const storeKey = runId === null ? null : workflowRunStoreKey(runId, scope);
  const invocationScope = React.useMemo(
    () => (storeKey === null ? EMPTY_STORAGE_SCOPE : { workflowRunInvocationsByRunId: [storeKey] as const }),
    [storeKey],
  );
  const facts = useStorage(
    (state) => (storeKey === null ? undefined : state.workflowRunInvocationsByRunId[storeKey]?.factsById),
    invocationScope,
  );
  // Index the frozen Run definition once per definition/children identity rather than re-walking it on every status tick.
  const projectStructure = React.useMemo(
    () =>
      definition === null
        ? null
        : createWorkflowInvocationStructureProjector({
            definition,
            frozenChildren,
          }),
    [definition, frozenChildren],
  );
  const previousRef = React.useRef<
    ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]> | undefined
  >(undefined);
  return React.useMemo(() => {
    if (facts === undefined || projectStructure === null) {
      previousRef.current = undefined;
      return undefined;
    }
    const invocations = Object.values(facts);
    const progressByInvocationId = new Map<string, WorkflowProgressEnvelopeV1>();
    for (const invocation of invocations) {
      const progress = readCurrentWorkflowInvocationProgress(invocation, invocation.opened);
      if (progress) progressByInvocationId.set(invocation.id, progress);
    }
    const structure = projectStructure({ invocations, progressByInvocationId });
    const next = projectWorkflowFlowRunStates({ invocations, structure, progressByInvocationId });
    const previous = previousRef.current;
    if (previous === undefined) {
      previousRef.current = next;
      return next;
    }
    // Retain unchanged per-node arrays so a single-step live status tick keeps 49/50 node identities intact.
    let same = previous.size === next.size;
    const retained = new Map<string, readonly WorkflowFlowNodeRunState[]>();
    for (const [nodeId, states] of next) {
      const prior = previous.get(nodeId);
      const kept = retainDeep(prior, states);
      if (kept !== prior) same = false;
      retained.set(nodeId, kept);
    }
    const result = same ? previous : retained;
    previousRef.current = result;
    return result;
  }, [facts, projectStructure]);
}
