import type { Prisma } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { workerLeaseExpiredWhere } from '@/app/workers/workerLeaseContract';
import { automationRunWithoutExecutionWhere } from './automationPersistenceSelect';
import { runAssignmentClaimWhere } from './automationRunClaimEligibility';
import { WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { AutomationTriggerKind } from './automationTypes';

export function expectedRunTriggerCauseWhere(expectedTriggerKind?: AutomationTriggerKind) {
    return expectedTriggerKind
        ? { causeKind: "trigger" as const, causeTriggerKind: expectedTriggerKind }
        : {};
}

/** A Run stays taken after its claim is released. */
export const automationRunTakenWhere = {
    OR: [{ claimedAt: { not: null } }, { attempt: { gt: 0 } }],
} satisfies Prisma.AutomationRunWhereInput;

/** An attempt survives a release of the original claim. */
export function hasAutomationRunBeenTaken(run: Readonly<{ claimedAt: Date | null; attempt: number }>): boolean {
    return run.claimedAt !== null || run.attempt > 0;
}

/** The shared claim CAS selects one executor before execution or custody refusal. */
export async function tryClaimAutomationRunInTx(params: {
    tx: Tx;
    runId: string;
    previousState: string;
    expectedRunRevision: number;
    executionInputEnvelope: string | null;
    /** As read with that revision. */
    errorCode?: string | null;
    firstFreeze?: Readonly<{ executionInputEnvelope: string; workflowDefinitionEnvelope: string | null }>;
    now: Date;
    machineId: string;
    leaseExpiresAt: Date;
    expectedTriggerKind?: AutomationTriggerKind;
}) {
    if (params.previousState === "queued") {
        return await params.tx.automationRun.updateMany({
            where: {
                ...(params.firstFreeze ? { ...automationRunWithoutExecutionWhere, workflowCustodyState: null } : {}),
                id: params.runId,
                state: "queued",
                revision: params.expectedRunRevision,
                executionInputEnvelope: params.executionInputEnvelope,
                ...expectedRunTriggerCauseWhere(params.expectedTriggerKind),
                assignments: runAssignmentClaimWhere(params.machineId),
            },
            data: {
                ...(params.firstFreeze ? { executionInputEnvelope: params.firstFreeze.executionInputEnvelope,
                    ...(params.firstFreeze.workflowDefinitionEnvelope !== null ? { workflowCustodyState: "pending" } : {}) } : {}),
                state: "claimed",
                // It waited for its computer until now. Whoever stopped a Run that only cleans up stays named.
                ...(params.errorCode === WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 ? { errorCode: null } : {}),
                workflowResumeRequestedRevision: null,
                claimedAt: params.now,
                claimedByMachineId: params.machineId,
                leaseExpiresAt: params.leaseExpiresAt,
                attempt: { increment: 1 },
                revision: { increment: 1 },
            },
        });
    }

    const previousState = params.previousState === "pause_requested"
        ? "pause_requested"
        : params.previousState === "running" ? "running" : "claimed";
    return await params.tx.automationRun.updateMany({
        where: {
            ...(params.firstFreeze ? { ...automationRunWithoutExecutionWhere, workflowCustodyState: null } : {}),
            id: params.runId,
            state: previousState,
            leaseExpiresAt: workerLeaseExpiredWhere(params.now),
            revision: params.expectedRunRevision,
            executionInputEnvelope: params.executionInputEnvelope,
            ...expectedRunTriggerCauseWhere(params.expectedTriggerKind),
            assignments: runAssignmentClaimWhere(params.machineId),
        },
        data: {
            ...(params.firstFreeze ? { executionInputEnvelope: params.firstFreeze.executionInputEnvelope,
                ...(params.firstFreeze.workflowDefinitionEnvelope !== null ? { workflowCustodyState: "pending" } : {}) } : {}),
            state: previousState === "pause_requested" ? "pause_requested" : "claimed",
            workflowResumeRequestedRevision: null,
            claimedAt: params.now,
            claimedByMachineId: params.machineId,
            leaseExpiresAt: params.leaseExpiresAt,
            attempt: { increment: 1 },
            revision: { increment: 1 },
        },
    });
}
