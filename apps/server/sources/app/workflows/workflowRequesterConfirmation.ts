import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';

import { resolveEffectiveMachineAccessClassInTx } from '@/app/machines/machineAccess';
import type { Tx } from '@/storage/inTx';

export type WorkflowRequesterConfirmedRoot = Pick<ExternalActionExecutionAuthorizationBindingV1,
  'accountId' | 'machineId' | 'installationId' | 'fullRequesterStart'> & Readonly<{
    workflowRequesterConfirmation: NonNullable<ExternalActionExecutionAuthorizationBindingV1['workflowRequesterConfirmation']>;
}>;

function workflowStartClaimId(runId: string): string {
    // Signed worker claim nonces are digests. A direct Start spends a Run id.
    return `workflow-start:${runId}`;
}

export async function isWorkflowRequesterConfirmationCurrentInTx(tx: Tx, root: WorkflowRequesterConfirmedRoot): Promise<boolean> {
    const { runId, requesterDisclosure } = root.workflowRequesterConfirmation;
    const machine = await tx.machine.findUnique({ where: { id: root.machineId },
        select: { accountId: true, installationId: true } });
    if (machine?.accountId !== requesterDisclosure.custodianAccountId
        || machine.installationId !== root.installationId) return false;
    const effectiveClass = await resolveEffectiveMachineAccessClassInTx(tx, {
        machineId: root.machineId, actorAccountId: root.accountId,
    });
    if (effectiveClass !== requesterDisclosure.effectiveAccessClass) return false;
    return !await tx.automationRun.findUnique({ where: { id: runId }, select: { id: true } })
        && !await tx.automationWorkerClaimReceipt.findUnique({
            where: { id: workflowStartClaimId(runId) }, select: { id: true },
        });
}

/** Call under the direct Run publication lock, in the same transaction as creation. */
export async function spendWorkflowRequesterConfirmationInTx(tx: Tx, root: WorkflowRequesterConfirmedRoot): Promise<boolean> {
    if (!await isWorkflowRequesterConfirmationCurrentInTx(tx, root)) return false;
    await tx.automationWorkerClaimReceipt.create({
        data: {
            id: workflowStartClaimId(root.workflowRequesterConfirmation.runId),
            accountId: root.accountId, machineId: root.machineId, machineInstallationId: root.installationId,
            // The disposition is single admission. Retain the receipt even when the person deletes their Run.
            claimResultJson: '{"kind":"workflow_start"}', expiresAt: null,
        },
        select: { id: true },
    });
    return true;
}
