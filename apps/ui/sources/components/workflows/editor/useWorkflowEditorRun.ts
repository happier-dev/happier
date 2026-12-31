import { useRefreshWorkflowRunDetail, useRetainedWorkflowRunDetail } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { useWorkflowRunInvocationHistory } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime, useWorkflowRun } from '@/sync/domains/state/storage';

/** One inspected Run supplies the invocation history and its accepted placement to the editor. */
export function useWorkflowEditorRun(
    runId: string | null,
    accountLifetime?: ServerAccountScopeLifetime | null,
) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const detail = useRetainedWorkflowRunDetail(runId, lifetime);
    const row = useWorkflowRun(runId, { scope: lifetime?.scope ?? null });
    const history = useWorkflowRunInvocationHistory(runId, lifetime);
    useRefreshWorkflowRunDetail(runId, lifetime, detail, history);
    // Live updates reach the Run's row; the opened detail keeps the state it was read with.
    return { history, detail, lifetime, run: detail === undefined ? undefined : row?.summary ?? detail.run };
}
