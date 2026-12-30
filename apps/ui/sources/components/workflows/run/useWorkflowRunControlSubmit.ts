import * as React from 'react';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { workflowRunRowFromSummary, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';

export type WorkflowRunControlKind = 'pause' | 'resume' | 'cancel';

/** One Run's boundary controls: one press at a time, against the newest revision the App knows. */
export function useWorkflowRunControlSubmit({ runId, revision, accountLifetime, canEdit }: Readonly<{
    runId: string | null;
    revision: number | undefined;
    accountLifetime: ServerAccountScopeLifetime | null;
    canEdit: boolean;
}>) {
    const mounted = useMountedRef();
    const [pendingControl, setPendingControl] = React.useState<WorkflowRunControlKind | null>(null);
    const [controlError, setControlError] = React.useState<WorkflowProblemPresentation | null>(null);
    const [cancelRequestReceipt, setCancelRequestReceipt] = React.useState(false);
    const pendingControlRef = React.useRef<object | null>(null);
    React.useEffect(() => {
        pendingControlRef.current = null;
        setPendingControl(null);
        setControlError(null);
        setCancelRequestReceipt(false);
        return () => { pendingControlRef.current = null; };
    }, [accountLifetime, runId]);
    const submitControl = React.useCallback(async (kind: WorkflowRunControlKind) => {
        if (!canEdit || !runId || !accountLifetime?.isCurrent() || pendingControlRef.current !== null) return;
        const token = {};
        pendingControlRef.current = token;
        setPendingControl(kind);
        setControlError(null);
        const owns = () => mounted.current && pendingControlRef.current === token && accountLifetime.isCurrent();
        try {
            const actions = createWorkflowRunDetailActions({ accountLifetime });
            const known = getStorage().getState().workflowRunsById[workflowRunStoreKey(runId, accountLifetime.scope)]?.summary?.revision ?? revision;
            if (known === undefined) return;
            const input = { runId, expectedRevision: known };
            const result = await (kind === 'pause' ? actions.pauseCurrentRun(input, owns)
                : kind === 'resume' ? actions.resumeRun({ ...input, mode: 'boundary' }) : actions.cancelRun(input));
            if (!owns()) return;
            getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(result.run)], accountLifetime.scope);
            // Acceptance can precede cancellation: present the canonical receipt until the Run settles.
            if (result.intent === 'cancel_requested') setCancelRequestReceipt(true);
        } catch (error) {
            if (error instanceof WorkflowActionError && isActionApprovalDeclinedErrorCode(error.rawCode)) return;
            if (owns()) setControlError(resolveWorkflowProblemPresentation(error, 'run'));
        } finally {
            if (pendingControlRef.current === token) {
                pendingControlRef.current = null;
                if (mounted.current) setPendingControl(null);
            }
        }
    }, [accountLifetime, canEdit, mounted, revision, runId]);
    return { submitControl, pendingControl, controlError, cancelRequestReceipt };
}
