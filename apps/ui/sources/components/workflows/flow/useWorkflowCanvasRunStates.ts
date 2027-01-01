import * as React from 'react';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import {
  createWorkflowInvocationStructureProjector,
  projectWorkflowFlowRunStates,
  projectWorkflowHeldActions,
  readCurrentWorkflowInvocationProgress,
} from '@/components/workflows/run/workflowInvocationStructure';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowRunInvocationProgress } from '@/sync/domains/workflows/workflowInvocationReads';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useStorage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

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
    accountLifetime?: ServerAccountScopeLifetime | undefined;
    retryAttempt?: number | undefined;
    reportFailure?: ((error: unknown) => void) | undefined;
  }>,
): ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]> | undefined {
  const { runId, definition, frozenChildren, accountLifetime, retryAttempt, reportFailure } = input;
  const scope = accountLifetime?.scope ?? input.scope;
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
  const { runStates, unopened } = React.useMemo(() => {
    const unopened: Array<{ id: string; contentRevision: string }> = [];
    if (facts === undefined || projectStructure === null) {
      previousRef.current = undefined;
      return { runStates: undefined, unopened };
    }
    const invocations = projectWorkflowHeldActions(Object.values(facts));
    const progressByInvocationId = new Map<string, WorkflowProgressEnvelopeV1>();
    for (const invocation of invocations) {
      const progress = readCurrentWorkflowInvocationProgress(invocation, invocation.opened);
      if (progress) progressByInvocationId.set(invocation.id, progress);
    }
    const structure = projectStructure({ invocations, progressByInvocationId,
      onUnopenedBranch: ({ id, contentRevision }) => unopened.push({ id, contentRevision }),
    });
    const next = projectWorkflowFlowRunStates({ invocations, structure, progressByInvocationId });
    const previous = previousRef.current;
    if (previous === undefined) {
      previousRef.current = next;
      return { runStates: next, unopened };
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
    return { runStates: result, unopened };
  }, [facts, projectStructure]);

  const unopenedRef = React.useRef(unopened);
  unopenedRef.current = unopened;
  const openSignature = JSON.stringify(unopened);
  useHostActivelyViewedEffect((viewed) => {
    if (!viewed || runId === null || !accountLifetime || unopenedRef.current.length === 0) return;
    const controller = new AbortController();
    void readWorkflowRunInvocationProgress({ runId, accountLifetime, signal: controller.signal,
      invocationIds: unopenedRef.current.map(({ id }) => id),
    }).catch(error => {
      if (!controller.signal.aborted && accountLifetime.isCurrent()) reportFailure?.(error);
    });
    return () => controller.abort();
  }, [accountLifetime, openSignature, reportFailure, retryAttempt, runId]);
  return runStates;
}
