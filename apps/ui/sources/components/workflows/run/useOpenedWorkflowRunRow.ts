import * as React from 'react';

import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useActiveServerAccountScopeLifetime, useWorkflowRun } from '@/sync/store/hooks';

/**
 * One exact Run with its accepted inputs and recorded result, read through the Account-scoped Run row owner.
 *
 * A mounted reader follows the Run until it settles. The store keeps the settled body for other surfaces.
 * Addressed readers bring the credential binding from their parent. Without one, only the matching active Home is read.
 */
export function useOpenedWorkflowRunRow(
  runId: string | null,
  serverId: string | null | undefined,
  options: Readonly<{ includeUsage?: boolean; accountLifetime?: ServerAccountScopeLifetime | null }> = {},
): Readonly<{ row: ReturnType<typeof useWorkflowRun>; scope: ServerAccountScope | null; loading: boolean; failure: unknown; retry: () => void }> {
  const { includeUsage = true, accountLifetime } = options;
  const addressed = accountLifetime !== undefined;
  const activeLifetime = useActiveServerAccountScopeLifetime(!addressed && runId !== null);
  const lifetime = addressed ? accountLifetime : activeLifetime;
  const scope = lifetime?.scope ?? null;
  const workflowsAvailable = useWorkflowsAvailability(addressed ? { scopeKind: 'spawn', serverId } : undefined).available;
  const readable =
    runId !== null &&
    workflowsAvailable &&
    scope !== null &&
    typeof serverId === 'string' &&
    areServerProfileIdentifiersEquivalent(scope.serverId, serverId);
  const row = useWorkflowRun(readable ? runId : null, { scope });
  const [unreadable, setUnreadable] = React.useState<Readonly<{ runId: string; lifetime: ServerAccountScopeLifetime; attempt: number; error: unknown }> | null>(null);
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  const summaryTerminal = row?.summary ? isTerminalWorkflowRunState(row.summary.state) : false;
  const detailTerminal = row?.detail ? isTerminalWorkflowRunState(row.detail.run.state) : false;
  const detailCurrent = row?.detail !== undefined && (!summaryTerminal || detailTerminal);
  React.useEffect(() => {
    if (!readable || runId === null || !lifetime || (detailCurrent && (!addressed || detailTerminal))) return;
    let pending: AbortController | undefined;
    const retirement = lifetime.onRetire(() => pending?.abort());
    const actions = createWorkflowRunDetailActions({ accountLifetime: lifetime });
    const read = () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void actions.getRun(runId, controller.signal, { includeUsage }).then(
        detail => {
          if (!controller.signal.aborted && lifetime.isCurrent()) publishOpenedWorkflowRunDetail(detail, lifetime.scope);
        },
        (error: unknown) => {
          if (!controller.signal.aborted && lifetime.isCurrent()) setUnreadable({ runId, lifetime, attempt, error });
        },
      );
    };
    if (!detailCurrent) read();
    // A secondary Home's wake can arrive before any Run summary has been materialized locally.
    const unsubscribe = addressed ? subscribeVisibleWorkflowRunListInvalidation({
      lifetime, runId,
      isVisibleWindowLoaded: () => true,
      invalidate: ({ summaryCurrent }) => { if (!summaryCurrent) read(); },
    }) : undefined;
    return () => {
      unsubscribe?.();
      retirement.dispose();
      pending?.abort();
    };
  }, [addressed, attempt, detailCurrent, detailTerminal, includeUsage, lifetime, readable, runId, summaryTerminal]);
  const missing = readable && row?.detail === undefined;
  const failed = missing && unreadable?.runId === runId && unreadable.lifetime === lifetime && unreadable.attempt === attempt;
  return { row, scope: readable ? scope : null, loading: missing && !failed, failure: failed ? unreadable.error : null, retry };
}
