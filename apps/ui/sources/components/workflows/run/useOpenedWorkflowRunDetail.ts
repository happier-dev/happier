import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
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
): WorkflowRunGetResultV1 | undefined {
    const detail = useRetainedWorkflowRunDetail(runId, lifetime);
    useRefreshWorkflowRunDetail(runId, lifetime, detail, { attempt, reportFailure, enabled });
    return detail;
}

type WorkflowRunDetailReadFailure = Readonly<{
    runId: string | null;
    lifetime: ServerAccountScopeLifetime | null;
    error: unknown;
}>;

/** Use the exact read's failure until an authorized Run arrives or the reader retries. */
export function useWorkflowRunDetailRead(
    runId: string | null,
    lifetime: ServerAccountScopeLifetime | null,
    enabled = true,
): Readonly<{
    detail: WorkflowRunGetResultV1 | undefined;
    failure: WorkflowRunDetailReadFailure | undefined;
    retry: () => void;
}> {
    const [attempt, setAttempt] = React.useState<{
        count: number;
        failure?: WorkflowRunDetailReadFailure;
    }>({ count: 0 });
    const reportFailure = React.useCallback((error: unknown) =>
        setAttempt(current => ({ ...current, failure: { runId, lifetime, error } })), [runId, lifetime]);
    const detail = useOpenedWorkflowRunDetail(runId, lifetime, { attempt: attempt.count, reportFailure, enabled });
    const failure = detail === undefined && attempt.failure?.runId === runId && attempt.failure.lifetime === lifetime
        ? attempt.failure : undefined;
    return { detail, failure, retry: React.useCallback(() => setAttempt(current => ({ count: current.count + 1 })), []) };
}

export function useRetainedWorkflowRunDetail(runId: string | null, lifetime: ServerAccountScopeLifetime | null): WorkflowRunGetResultV1 | undefined {
    const runStoreKey = runId === null || lifetime === null ? null : workflowRunStoreKey(runId, lifetime.scope);
    const runScope = React.useMemo(
        () => ({ workflowRunDetailsById: runStoreKey ? [runStoreKey] as const : [] as readonly string[] }),
        [runStoreKey],
    );
    return useStorage(state => runStoreKey === null ? undefined
        : state.workflowRunDetailsById[runStoreKey], runScope);
}

export function useRefreshWorkflowRunDetail(
    runId: string | null,
    lifetime: ServerAccountScopeLifetime | null,
    detail: ReturnType<typeof useRetainedWorkflowRunDetail>,
    { attempt, reportFailure, enabled = true }: Readonly<{
        attempt: number;
        reportFailure: (error: unknown) => void;
        enabled?: boolean;
    }>,
): void {
    const visible = useDestinationVisibility();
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
}
