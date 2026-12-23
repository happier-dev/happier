import { WORKFLOW_ADMISSION_REVIEW_SLOT_V1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import type { Tx } from '@/storage/inTx';
import type { Prisma } from '@prisma/client';

export const workflowTriggerAdmissionSlotWhere = {
    parentRecordId: WORKFLOW_ADMISSION_REVIEW_SLOT_V1.parentRecordId,
    sequence: BigInt(WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence),
    memberOrdinal: BigInt(WORKFLOW_ADMISSION_REVIEW_SLOT_V1.memberOrdinal),
} satisfies Prisma.WorkflowRunInvocationWhereInput;

export const approvedWorkflowTriggerAdmissionWhere = {
    causeTriggerKind: 'pluginEvent',
    occurrenceKey: { not: null },
    workflowInvocations: { some: { ...workflowTriggerAdmissionSlotWhere, lifecycle: 'completed' } },
} satisfies Prisma.AutomationRunWhereInput;

export const approvedWorkflowTriggerAdmissionSelect = {
    causeTriggerKind: true,
    occurrenceKey: true,
    workflowInvocations: { where: approvedWorkflowTriggerAdmissionWhere.workflowInvocations.some,
        take: 1, select: { id: true } },
} satisfies Prisma.AutomationRunSelect;

export async function hasPreSnapshotWorkflowTriggerAdmissionInTx(tx: Tx, accountId: string): Promise<boolean> {
    const hold = await tx.workflowRunInvocation.findFirst({
        where: { ...workflowTriggerAdmissionSlotWhere, run: { accountId, workflowAcceptedSnapshotEnvelope: null } },
        select: { id: true },
    });
    return hold !== null;
}
