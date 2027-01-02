import { isTerminalWorkflowInvocationLifecycleV1, type WorkflowRunInvocationIndexV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { isWorkflowAttentionInvocation, isWorkflowRunStopPending, type WorkflowInvocationCoverageKind } from '@/components/workflows/presentation/workflowLifecyclePresentation';

type PermissionHold = Extract<WorkflowRunSummaryV1['heldStep'], { kind: 'child_session_permission' }>;

type RunSteps = Readonly<{
    run: WorkflowRunSummaryV1;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    coverageOf: (invocationId: string) => WorkflowInvocationCoverageKind | undefined;
    /** The step whose Resume was pressed and isn't answered yet. */
    pendingRetryInvocationId?: string | null;
    cancelRequested?: boolean;
}>;

/** The accepted retry publishes its pending replacement before history can retire the previous hold. */
export function findQueuedWorkflowRetry({ run, invocations, cancelRequested }: Pick<RunSteps, 'run' | 'invocations' | 'cancelRequested'>): WorkflowRunInvocationIndexV1 | undefined {
    return (run.state === 'queued' || run.state === 'claimed') && !run.attentionRequired && !run.invocationAttentionRequired
        && !isWorkflowRunStopPending({ ...run, cancelRequested })
        ? invocations.find((entry) => entry.lifecycle === 'pending' && entry.attempt !== '0') : undefined;
}

export function readWorkflowPermissionHold({ run, pendingRetryInvocationId, queuedRetry }: Pick<RunSteps, 'run' | 'pendingRetryInvocationId'> & Readonly<{
    queuedRetry: WorkflowRunInvocationIndexV1 | undefined;
}>): PermissionHold | null {
    const held = run.heldStep;
    return queuedRetry === undefined && held?.kind === 'child_session_permission' && held.invocationId !== pendingRetryInvocationId ? held : null;
}

/** The steps that hold the Run, without the one that was just resumed. */
export function listWorkflowAttentionSteps({ runState, invocations, coverageOf, pendingRetryInvocationId, cancelRequested, queuedRetry }: Omit<RunSteps, 'run'> & Readonly<{
    runState: WorkflowRunSummaryV1['state']; queuedRetry: WorkflowRunInvocationIndexV1 | undefined;
}>): readonly WorkflowRunInvocationIndexV1[] {
    return queuedRetry !== undefined ? [] : invocations.filter((entry) => entry.id !== pendingRetryInvocationId
        && isWorkflowAttentionInvocation(entry, coverageOf(entry.id), runState, cancelRequested));
}

/** Interrupted steps ask nobody for a review or an approval: each only waits to be resumed. */
export function holdsOnlyInterruptedWorkflowSteps({ attentionSteps, permissionHold, invocations, coverageOf }: Pick<RunSteps, 'invocations' | 'coverageOf'> & Readonly<{
    attentionSteps: readonly WorkflowRunInvocationIndexV1[]; permissionHold: PermissionHold | null;
}>): boolean {
    return attentionSteps.length > 0 && permissionHold === null
        && invocations.every((row) => (row.lifecycle !== 'waiting_for_review' && row.lifecycle !== 'waiting_for_approval')
            || coverageOf(row.id) === 'structural');
}

/**
 * Resuming one of several hands the Run to its computer again, which parks it on the others until it reports
 * them interrupted: all that time the Run is interrupted, and each can still go on.
 */
export function isWorkflowRunParkedOnInterruptedSteps(state: WorkflowRunSummaryV1['state'], onlyInterruptedSteps: boolean): boolean {
    return onlyInterruptedSteps && (state === 'waiting_for_review' || state === 'queued' || state === 'claimed');
}

export type WorkflowRunResumption = Readonly<{
    /** Resume was pressed, and its computer hasn't taken the Run again yet. */
    resuming: boolean;
    parked: boolean;
    /** The resumed steps the Run goes on with, in all their attempts while resuming; the others only wait to be resumed. */
    resumedInvocationIds: readonly string[];
}>;

/** How a Run goes on after Resume, for a page that tells it in words of its own. */
export function readWorkflowRunResumption(steps: RunSteps): WorkflowRunResumption {
    const queuedRetry = findQueuedWorkflowRetry(steps);
    const resumingId = steps.pendingRetryInvocationId ?? queuedRetry?.id;
    if (resumingId !== undefined) {
        // A page that hasn't opened the new attempt yet still knows the one it replaces.
        const step = steps.invocations.find((entry) => entry.id === resumingId);
        return { resuming: true, parked: false, resumedInvocationIds: step === undefined ? [resumingId] : steps.invocations.flatMap((entry) =>
            entry.parentRecordId === step.parentRecordId && entry.memberOrdinal === step.memberOrdinal ? [entry.id] : []) };
    }
    const only = holdsOnlyInterruptedWorkflowSteps({ ...steps, permissionHold: readWorkflowPermissionHold({ ...steps, queuedRetry }),
        attentionSteps: listWorkflowAttentionSteps({ ...steps, runState: steps.run.state, queuedRetry }) });
    return { resuming: false, parked: isWorkflowRunParkedOnInterruptedSteps(steps.run.state, only),
        resumedInvocationIds: only && steps.run.state === 'running' ? steps.invocations.flatMap((entry) => entry.attempt !== '0'
            && entry.lifecycle !== 'needs_attention' && !isTerminalWorkflowInvocationLifecycleV1(entry.lifecycle) ? [entry.id] : []) : [] };
}
