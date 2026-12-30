import * as React from 'react';

import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { refreshWorkflowRunInvocationHistory } from '@/sync/domains/workflows/workflowInvocationReads';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

export type WorkflowRunInvocationHistoryRead = Readonly<{
  /** Advances on every wake and retry: an exact occurrence read keyed on it re-reads with the index. */
  attempt: number;
  pending: boolean;
  failure: unknown;
  retry: () => void;
  reportFailure: (error: unknown) => void;
}>;

/**
 * One inspected Run's bodyless invocation index, kept current while its host is viewed: the paged
 * Action, the retained fact store and the Home wake the Run screen uses. Status reads only the index;
 * an occurrence's content is opened separately, for the one occurrence that is demanded.
 */
export function useWorkflowRunInvocationHistory(
  runId: string | null,
  accountLifetime?: ServerAccountScopeLifetime | null,
  /** `includeContent`: a page that shows every row's own result reads them with the index, in the same request. */
  options?: Readonly<{ includeContent?: true }>,
): WorkflowRunInvocationHistoryRead {
  const activeLifetime = useActiveServerAccountScopeLifetime();
  const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
  const visible = useDestinationVisibility();
  const includeContent = options?.includeContent;
  const [attempt, setAttempt] = React.useState(0);
  const [failure, setFailure] = React.useState<unknown>(null);
  const [pending, setPending] = React.useState(false);
  useHostActivelyViewedEffect(
    (activelyViewed) => {
      if (runId === null || !visible || !activelyViewed || lifetime === null)
        return;
      const controller = new AbortController();
      const isCurrent = () =>
        !controller.signal.aborted && lifetime.isCurrent();
      const retirement = lifetime.onRetire(() => controller.abort());
      const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({
        lifetime,
        runId,
        isVisibleWindowLoaded: () => true,
        invalidate: () => setAttempt((value) => value + 1),
      });
      setPending(true);
      setFailure(null);
      void refreshWorkflowRunInvocationHistory({
        runId,
        accountLifetime: lifetime,
        signal: controller.signal,
        ...(includeContent ? { includeContent } : {}),
      })
        .catch((error: unknown) => {
          if (isCurrent()) setFailure(error);
        })
        .finally(() => {
          if (isCurrent()) setPending(false);
        });
      return () => {
        controller.abort();
        retirement.dispose();
        unsubscribe();
      };
    },
    [runId, lifetime, attempt, visible, includeContent],
  );
  const retry = React.useCallback(() => setAttempt((value) => value + 1), []);
  return { attempt, pending, failure, retry, reportFailure: setFailure };
}
