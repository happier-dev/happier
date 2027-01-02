import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { resolveWorkflowRunReuseAvailability } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunAgainRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { readRepeatResultSources } from './repeatResultSources';

/** "Repeat it exactly…": the Run that made a result, opened in its own Run again window; null where the viewer may not repeat it. */
export function useRepeatExactly(detail: WorkflowRunGetResultV1 | undefined, accountLifetime: ServerAccountScopeLifetime | null):
    Readonly<{ withFiles: boolean; open: () => void }> | null {
    const router = useRouter();
    const serverId = accountLifetime?.scope.serverId;
    const workflows = useWorkflowsAvailability({ scopeKind: 'spawn', serverId });
    const reachability = useMachinePresenceSummary(serverId ?? '', detail?.run.machineId ?? null, accountLifetime,
        (left, right) => left.reachability === right.reachability).reachability;
    if (!detail || !accountLifetime || !workflows.available) return null;
    const { run, callerAccess, acceptedContext, testStep } = detail;
    const { canRepeatExactly } = resolveWorkflowRunReuseAvailability({
        run, canEdit: accountLifetime.isCurrent() && callerAccess.canEdit, hasAcceptedContext: true, source: acceptedContext.source, ...(testStep ? { testStep } : {}),
        repeatExactly: acceptedContext.repeatSettings?.repeatExactly,
        ...(reachability === 'unknown' ? {} : { machineReachable: reachability === 'reachable' }),
    });
    return canRepeatExactly ? {
        withFiles: readRepeatResultSources({ kind: 'workflow_run', run: detail }).some(source => source.icon === 'file'),
        open: () => { if (accountLifetime.isCurrent()) router.push(createWorkflowRunAgainRoute(run.id, accountLifetime.scope.serverId) as never); },
    } : null;
}
