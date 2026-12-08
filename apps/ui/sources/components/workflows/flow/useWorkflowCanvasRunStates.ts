import * as React from 'react';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import {
  projectWorkflowFlowRunStates,
  projectWorkflowInvocationStructure,
} from '@/components/workflows/run/workflowInvocationStructure';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

import type { WorkflowFlowNodeRunState } from './workflowFlowProjection';

/**
 * The inspected Run's state on each canvas tile, from the bodyless invocation index alone: N status
 * updates read N index pages and open no invocation body. Placement is the Run screen's structure owner.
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
  const facts = useStorage((state) =>
    runId === null
      ? undefined
      : state.workflowRunInvocationsByRunId[workflowRunStoreKey(runId, scope)]
          ?.factsById,
  );
  return React.useMemo(() => {
    if (facts === undefined || definition === null) return undefined;
    const invocations = Object.values(facts);
    const structure = projectWorkflowInvocationStructure({
      definition,
      frozenChildren,
      invocations,
    });
    return projectWorkflowFlowRunStates({ invocations, structure });
  }, [definition, facts, frozenChildren]);
}
