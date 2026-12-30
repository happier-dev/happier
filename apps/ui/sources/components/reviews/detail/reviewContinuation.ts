import * as React from 'react';

import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { deriveReviewContinuationRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import type { WorkflowRunStateV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useWorkflowRun } from '@/sync/store/hooks';

/** Nothing of the Run works any more, so another round may start from it: an interrupted one runs nothing either. */
export function hasReviewRunEnded(state: WorkflowRunStateV1): boolean {
  return isTerminalWorkflowRunState(state) || state === 'interrupted';
}

type ReviewContinuation = Readonly<{
  /** The last Run that ended: another round starts from it. */
  sourceRunId: string;
  /** The Run that already goes on from it. */
  runningRunId: string | null;
  /** The last Run read on the way; null when nothing went on. */
  detail: WorkflowRunGetResultV1 | null;
}>;

/**
 * Where a Review goes on. A round's Run names its one continuation, but the Review names that Run only once its own round
 * starts, and one that stopped before never does. Only the Home's "no such Run" ends the way; any other failure is thrown.
 */
export async function followReviewContinuation(
  runId: string,
  readRun: (runId: string) => Promise<WorkflowRunGetResultV1>,
): Promise<ReviewContinuation> {
  let latest: ReviewContinuation = { sourceRunId: runId, runningRunId: null, detail: null };
  for (;;) {
    const next = deriveReviewContinuationRunIdV1(latest.sourceRunId);
    try {
      const detail = await readRun(next);
      if (!hasReviewRunEnded(detail.run.state)) return { ...latest, runningRunId: next, detail };
      latest = { sourceRunId: next, runningRunId: null, detail };
    } catch (error) {
      if (error instanceof WorkflowActionError && error.code === 'run_not_found') return latest;
      throw error;
    }
  }
}

/**
 * The opened page's reading of it, from a Run that ended (`runId` is null until then). The Run it waits for is watched
 * through the Account's Run changes, so a start elsewhere and an end are read when they happen.
 */
export function useReviewContinuation(runId: string | null, lifetime: ServerAccountScopeLifetime | null): Readonly<{
  /** Null until the way is read to its end. */
  sourceRunId: string | null;
  runningRunId: string | null;
  detail: WorkflowRunGetResultV1 | null;
  failure: unknown;
  refresh: () => void;
}> {
  const [attempt, refresh] = React.useReducer((value: number) => value + 1, 0);
  const [read, setRead] = React.useState<Readonly<{ runId: string; lifetime: ServerAccountScopeLifetime; attempt: number }
    & ({ found: ReviewContinuation } | { error: unknown })> | null>(null);
  const current = read && read.runId === runId && read.lifetime === lifetime ? read : null;
  const found = current && 'found' in current ? current.found : null;
  const sourceRunId = found?.sourceRunId ?? runId;
  const watchedId = found?.runningRunId ?? (sourceRunId === null ? null : deriveReviewContinuationRunIdV1(sourceRunId));
  const watched = useWorkflowRun(watchedId, { scope: lifetime?.scope ?? null })?.summary;
  React.useEffect(() => {
    if (!lifetime || watchedId === null) return;
    return subscribeVisibleWorkflowRunListInvalidation({
      lifetime, runId: watchedId,
      isVisibleWindowLoaded: () => true,
      invalidate: ({ summaryCurrent }) => { if (!summaryCurrent) refresh(); },
    });
  }, [lifetime, watchedId]);
  const moved = found !== null && watched != null && (found.runningRunId === null || hasReviewRunEnded(watched.state));
  const due = current === null || current.attempt !== attempt || moved;
  React.useEffect(() => {
    if (runId === null || lifetime === null || !due) return;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    const settle = (result: { found: ReviewContinuation } | { error: unknown }) => {
      if (!controller.signal.aborted && lifetime.isCurrent()) setRead({ runId, lifetime, attempt, ...result });
    };
    const actions = createWorkflowRunDetailActions({ accountLifetime: lifetime });
    void followReviewContinuation(runId, async next => {
      const detail = await actions.getRun(next, controller.signal, { includeUsage: false });
      if (!controller.signal.aborted && lifetime.isCurrent()) publishOpenedWorkflowRunDetail(detail, lifetime.scope);
      return detail;
    }).then(result => settle({ found: result }), (error: unknown) => settle({ error }));
    return () => { retirement.dispose(); controller.abort(); };
  }, [attempt, due, lifetime, runId]);
  return { sourceRunId: due ? null : found?.sourceRunId ?? null, runningRunId: found?.runningRunId ?? null, detail: found?.detail ?? null,
    failure: current && 'error' in current && !due ? current.error : null, refresh };
}
