import * as React from 'react';
import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

/** Open an exact Run into the Account's retained detail store while this surface needs it. */
export function useOpenedWorkflowRunDetail(
    runId: string | null,
    lifetime: ServerAccountScopeLifetime | null,
    { attempt, reportFailure, enabled = true }: Readonly<{
        attempt: number;
        reportFailure: (error: unknown) => void;
        enabled?: boolean;
    }>,
) {
    const visible = useDestinationVisibility();
    const runStoreKey = runId === null || lifetime === null ? null : workflowRunStoreKey(runId, lifetime.scope);
    const runScope = React.useMemo(
        () => ({ workflowRunDetailsById: runStoreKey ? [runStoreKey] as const : [] as readonly string[] }),
        [runStoreKey],
    );
    const detail = useStorage(state => runStoreKey === null ? undefined
        : state.workflowRunDetailsById[runStoreKey], runScope);
    useHostActivelyViewedEffect((activelyViewed) => {
        if (runId === null || detail !== undefined || lifetime === null || !enabled || !visible || !activelyViewed) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const isCurrent = () => !controller.signal.aborted && lifetime.isCurrent();
        void createWorkflowRunDetailActions({ accountLifetime: lifetime }).getRun(runId, controller.signal, { includeUsage: false })
            .then(opened => { if (isCurrent()) publishOpenedWorkflowRunDetail(opened, lifetime.scope); })
            .catch(error => { if (isCurrent()) reportFailure(error); });
        return () => { controller.abort(); retirement.dispose(); };
    }, [attempt, detail, enabled, lifetime, reportFailure, runId, visible]);
    return detail;
}
