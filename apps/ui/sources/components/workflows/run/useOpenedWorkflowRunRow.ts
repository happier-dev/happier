import * as React from 'react';

import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useActiveServerAccountScope, useWorkflowRun } from '@/sync/store/hooks';

/**
 * One exact Run with its accepted inputs and recorded result, read through the Account-scoped Run row owner.
 *
 * Those are frozen once the Run settles, so a mounted reader opens the Run once and once more when its change-stream
 * summary turns terminal; the store keeps the body for every other surface. Another Home's Run is not read.
 * A read that failed keeps its cause until `retry`.
 */
export function useOpenedWorkflowRunRow(
  runId: string | null,
  serverId: string | null | undefined,
  options: Readonly<{ includeUsage?: boolean }> = {},
): Readonly<{ row: ReturnType<typeof useWorkflowRun>; scope: ServerAccountScope | null; loading: boolean; failure: unknown; retry: () => void }> {
  const { includeUsage = true } = options;
  const activeScope = useActiveServerAccountScope();
  const workflowsAvailable = useWorkflowsAvailability().available;
  const readable =
    runId !== null &&
    workflowsAvailable &&
    activeScope !== null &&
    typeof serverId === 'string' &&
    areServerProfileIdentifiersEquivalent(activeScope.serverId, serverId);
  const row = useWorkflowRun(readable ? runId : null);
  const [unreadable, setUnreadable] = React.useState<Readonly<{ runId: string; scope: ServerAccountScope; attempt: number; error: unknown }> | null>(null);
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  const summaryTerminal = row?.summary
    ? isTerminalWorkflowRunState(row.summary.state)
    : false;
  const detailCurrent =
    row?.detail !== undefined &&
    (!summaryTerminal || isTerminalWorkflowRunState(row.detail.run.state));
  React.useEffect(() => {
    if (!readable || detailCurrent) return;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime === null) return;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    void workflowRunDetailActions.getRun(runId, controller.signal, { includeUsage }).then(
      (detail) => {
        if (controller.signal.aborted || !lifetime.isCurrent()) return;
        publishOpenedWorkflowRunDetail(detail, lifetime.scope);
      },
      (error: unknown) => {
        if (!controller.signal.aborted && lifetime.isCurrent()) setUnreadable({ runId, scope: activeScope, attempt, error });
      },
    );
    return () => {
      retirement.dispose();
      controller.abort();
    };
  }, [activeScope, attempt, detailCurrent, includeUsage, readable, runId, summaryTerminal]);
  const missing = readable && row?.detail === undefined;
  const failed = missing && unreadable?.runId === runId && unreadable.scope === activeScope && unreadable.attempt === attempt;
  return { row: readable ? row : null, scope: readable ? activeScope : null, loading: missing && !failed,
    failure: failed ? unreadable.error : null, retry };
}
