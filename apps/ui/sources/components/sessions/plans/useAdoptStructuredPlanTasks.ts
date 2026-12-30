import * as React from 'react';
import { InternalTaskCreateOutputSchema, type InternalTaskPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PlanOutputTaskV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { selectSessionDisplayNameSource, storage } from '@/sync/domains/state/storage';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { readSessionOwnTitle } from '@/utils/sessions/sessionUtils';

type PlanTaskSource = ReturnType<typeof InternalTaskPlanCreateInputSchema.parse>['plan']['source'];

/** Both person approval surfaces submit the same graph to the bound Account's Task owner. */
export function useAdoptStructuredPlanTasks(sessionId: string, serverId?: string | null) {
    const home = serverId ?? resolveServerIdForSessionIdFromLocalCache(sessionId);
    const { binding, executeValue } = useMountedActionExecution(home);
    return React.useCallback(async (source: PlanTaskSource, tasks: PlanOutputTaskV1[]) => {
        if (!binding) throw new Error('task_scope_mismatch');
        const lead = selectSessionDisplayNameSource(storage.getState(), sessionId, binding.scope.serverId);
        const title = lead && readSessionOwnTitle(lead);
        const result = InternalTaskCreateOutputSchema.parse(await executeValue('tasks.internal.create', {
            plan: { source, sessionId, tasks, ...(title ? { title } : {}) },
        }, { confirmed: true, retainEffectResult: true }));
        if (result.status !== 'plan_applied') throw new Error('reason' in result ? result.reason : 'task_plan_unavailable');
        return { tasks: result.tasks, jobTaskId: result.jobTaskId };
    }, [binding, executeValue, sessionId]);
}
