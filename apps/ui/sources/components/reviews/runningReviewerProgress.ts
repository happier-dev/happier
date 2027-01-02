import { readReviewTryItStepPlacementV1 } from '@happier-dev/protocol/reviews/reviewStart';
import * as React from 'react';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isTerminalWorkflowInvocationLifecycleV1, type WorkflowInvocationLifecycleV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useExecutionRunHeaders } from '@/hooks/session/useExecutionRunHeaders';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { RunningTester } from './tryIt/useAddedTryItExpectations';
import type { ExecutionRunHeaderReference } from '@/sync/runtime/executionRuns/executionRunHeaderReads';

/** A reviewer still at work in a Workflow run, and the native run its step waits for. */
export type RunningReviewerRun = Readonly<{ reviewerId: string; source: ExecutionRunHeaderReference['source'] }>;
type ReviewStep = Readonly<{ lifecycle: WorkflowInvocationLifecycleV1; progress: WorkflowProgressEnvelopeV1 | null | undefined }>;

/** The native runs a Workflow run's own Review steps wait for, by reviewer (a Hunt's one step names all of its own). */
export function readRunningReviewerRuns(steps: readonly ReviewStep[], machineId: string | null | undefined): readonly RunningReviewerRun[] {
  return steps.flatMap(({ lifecycle, progress }) => {
    const execution = progress?.execution;
    if (lifecycle === 'superseded' || isTerminalWorkflowInvocationLifecycleV1(lifecycle)
      || execution?.kind !== 'action' || execution.actionId !== REVIEW_START_ACTION_ID_V1) return [];
    const { sessionId } = readRecord(execution.output);
    return (execution.awaitedRuns ?? []).flatMap(({ key, runId }): RunningReviewerRun[] => typeof sessionId === 'string'
      ? [{ reviewerId: key, source: { kind: 'execution_run', sessionId, runId } }]
      : machineId ? [{ reviewerId: key, source: { kind: 'execution_run', machineId, runId } }] : []);
  });
}

/** The testers still at work, each in the Session its step opened. */
export function readRunningTesters(steps: readonly ReviewStep[], testerIds: readonly string[] | undefined): readonly RunningTester[] {
  return readReviewTesterSessions(steps.filter(({ lifecycle }) => !isTerminalWorkflowInvocationLifecycleV1(lifecycle)), testerIds);
}

/** The tester Sessions this round opened, including those whose current attempt stopped. */
export function readReviewTesterSessions(steps: readonly ReviewStep[], testerIds: readonly string[] | undefined): readonly RunningTester[] {
  return steps.flatMap(({ lifecycle, progress }) => {
    const execution = progress?.execution;
    const blockId = progress?.invocationPath.blockId;
    const placement = blockId ? readReviewTryItStepPlacementV1(blockId) : undefined;
    const reviewerId = placement?.reviewerId ?? blockId;
    return !placement?.planner && lifecycle !== 'superseded' && execution?.kind === 'session'
      && reviewerId !== undefined && testerIds?.includes(reviewerId) ? [{ reviewerId, sessionId: execution.sessionId }] : [];
  });
}

/** Those runs as their computer last answered: read once through the shared Run header owner, then moved on by its pushes. */
export function useRunningReviewerRuns(lifetime: ServerAccountScopeLifetime | null,
  runs: readonly RunningReviewerRun[]): ReadonlyMap<string, ExecutionRunPublicState> {
  const references = React.useMemo(() => runs.map(({ source }) => ({ source, demanded: true, refreshKey: '' })), [runs]);
  const headers = useExecutionRunHeaders(lifetime, references);
  return React.useMemo(() => new Map(runs.flatMap(({ reviewerId, source }) => {
    const run = headers.owner?.read(source).run;
    return run?.status === 'running' ? [[reviewerId, run] as const] : [];
  })), [headers, runs]);
}
