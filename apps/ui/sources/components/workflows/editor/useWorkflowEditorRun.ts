import * as React from 'react';
import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useWorkflowRunInvocationHistory } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

/** One inspected Run supplies both the bodyless index and its accepted placement to the editor. */
export function useWorkflowEditorRun(runId: string | null, accountLifetime?: ServerAccountScopeLifetime | null) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const visible = useDestinationVisibility();
    const history = useWorkflowRunInvocationHistory(runId, lifetime);
    const runStoreKey = runId === null || lifetime === null ? null : workflowRunStoreKey(runId, lifetime.scope);
    const runScope = React.useMemo(
        () => ({ workflowRunDetailsById: runStoreKey ? [runStoreKey] as const : [] as readonly string[] }),
        [runStoreKey],
    );
    const detail = useStorage(state => runStoreKey === null ? undefined
        : state.workflowRunDetailsById[runStoreKey], runScope);
    const { attempt, reportFailure } = history;
    useHostActivelyViewedEffect((activelyViewed) => {
        if (runId === null || detail !== undefined || lifetime === null || !visible || !activelyViewed) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const isCurrent = () => !controller.signal.aborted && lifetime.isCurrent();
        void createWorkflowRunDetailActions({ accountLifetime: lifetime }).getRun(runId, controller.signal, { includeUsage: false })
            .then(opened => { if (isCurrent()) publishOpenedWorkflowRunDetail(opened, lifetime.scope); })
            .catch(error => { if (isCurrent()) reportFailure(error); });
        return () => { controller.abort(); retirement.dispose(); };
    }, [attempt, detail, lifetime, reportFailure, runId, visible]);
    return { history, detail, lifetime };
}
