import * as React from 'react';

import { useOpenedWorkflowRunRow } from '@/components/workflows/run/useOpenedWorkflowRunRow';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

import { hasReviewRunEnded, useReviewContinuation } from './reviewContinuation';
import { isReviewImproveRun } from './reviewImprove';

/**
 * The Run that says how a Review that fixes and reviews again stands after its latest round: that round's own Run, or the
 * last one that went on from it. `running` and `unknown` say whether a fix may still be changing the work.
 */
export function useReviewImproveRun(input: Readonly<{
  /** The settled latest round's Run. */
  roundRunId: string | null;
  lifetime: ServerAccountScopeLifetime | null;
  /** Only the Review's starter is told that no fix is running. To anybody else, a Run they may not open looks the same. */
  startedByViewer: boolean;
}>): Readonly<{
  runId: string | null;
  continuationSourceRunId: string | null;
  row: Pick<NonNullable<ReturnType<typeof useOpenedWorkflowRunRow>['row']>, 'detail' | 'summary'> | null;
  running: boolean;
  /** Not read yet, or not readable: nothing may be said or offered that needs a standing change. */
  unknown: boolean;
  /** Why it could not be read. */
  unreadable: unknown;
  refresh: () => void;
}> {
  const { roundRunId, lifetime, startedByViewer } = input;
  const serverId = lifetime?.scope.serverId;
  const roundRun = useOpenedWorkflowRunRow(roundRunId, serverId, { includeUsage: false, accountLifetime: lifetime });
  const { detail, summary } = roundRun.row ?? {};
  const state = detail && isReviewImproveRun(detail) ? summary?.state ?? detail.run.state : null;
  const ended = state !== null && hasReviewRunEnded(state);
  const continuation = useReviewContinuation(ended ? roundRunId : null, lifetime);
  const runId = continuation.runningRunId ?? continuation.sourceRunId ?? roundRunId;
  // The Home's own answer about this Run settles it; every other failure leaves open whether it still works.
  const roundRunRefused = roundRun.failure instanceof WorkflowActionError
    && (roundRun.failure.code === 'run_not_found' || roundRun.failure.code === 'run_access_denied');
  const unreadable = startedByViewer ? continuation.failure ?? (roundRunRefused ? null : roundRun.failure) : null;
  const { retry } = roundRun;
  const { refresh: follow } = continuation;
  const refresh = React.useCallback(() => { retry(); follow(); }, [follow, retry]);
  return {
    runId,
    continuationSourceRunId: continuation.runningRunId === null ? continuation.sourceRunId : null,
    row: runId === roundRunId ? roundRun.row : continuation.detail
      ? { detail: continuation.detail, summary: continuation.detail.run } : null,
    running: continuation.runningRunId !== null || (state !== null && !ended),
    unknown: startedByViewer && (unreadable !== null || roundRun.loading || (ended && continuation.sourceRunId === null)),
    unreadable,
    refresh,
  };
}
