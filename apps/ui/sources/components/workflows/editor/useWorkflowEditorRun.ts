import { useOpenedWorkflowRunDetail } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { useWorkflowRunInvocationHistory } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';

/** One inspected Run supplies both the bodyless index and its accepted placement to the editor. */
export function useWorkflowEditorRun(runId: string | null, accountLifetime?: ServerAccountScopeLifetime | null) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const history = useWorkflowRunInvocationHistory(runId, lifetime);
    const detail = useOpenedWorkflowRunDetail(runId, lifetime, history);
    return { history, detail, lifetime };
}
