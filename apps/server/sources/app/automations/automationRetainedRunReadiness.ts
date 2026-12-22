import type { AutomationRunReadinessHoldV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { isPlainMachineDataKeyMarker } from '@happier-dev/protocol/machines/machineStoredContent';

import { readAccountResourceRecipientAdmissionsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { isMachineContentRootUpgradeReady } from '@/app/machines/machineContentRootReadiness';
import { ownPersistentMachineContentReaderWhere } from '@/app/machines/machinePredecessorInstallations';
import type { Tx } from '@/storage/inTx';

import { retainedV2OriginKindForRun } from './automationRunCauseCodec';
import { readRetainedAutomationRunExecutionInputForWorkflowAdmission } from './automationStoredContentRead';

export function isUnstartedRetainedAutomationRun(
    run: Readonly<{ state: string; attempt: number; cloudJobKind: string | null;
        workflowCustodyState: string | null; workflowAcceptedSnapshotEnvelope: string | null }>,
    mode: 'plain' | 'e2ee' | null,
): boolean {
    return mode === 'e2ee' && run.state === 'queued' && run.attempt === 0 && run.cloudJobKind === null
        && run.workflowCustodyState === null && run.workflowAcceptedSnapshotEnvelope === null;
}

export function readRetainedAutomationRunInput(
    run: Parameters<typeof retainedV2OriginKindForRun>[0] & Readonly<{ executionInputEnvelope: string | null }>,
    mode: 'plain' | 'e2ee',
) {
    const raw = run.executionInputEnvelope;
    return raw === null ? null : readRetainedAutomationRunExecutionInputForWorkflowAdmission({
        raw, mode, retainedV2OriginKind: retainedV2OriginKindForRun(run),
    });
}

/** Read the readiness of the first Workflow writer along the already-admitted route. */
export async function readRetainedAutomationRunHoldInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machine?: Readonly<{ machineId: string; installationId: string }>;
}>): Promise<AutomationRunReadinessHoldV1 | null> {
    const recipient = (await readAccountResourceRecipientAdmissionsInTx(tx, [input.accountId])).get(input.accountId);
    if (recipient?.status !== 'available') {
        return { reason: 'recipient_unavailable', recipientReason: recipient?.reason ?? 'encryption_inconsistent' };
    }
    if (!input.machine) return null;
    const machine = await tx.machine.findFirst({
        where: {
            id: input.machine.machineId, accountId: input.accountId, installationId: input.machine.installationId,
            ...ownPersistentMachineContentReaderWhere,
        },
        select: {
            id: true, installationId: true, installationPublicKey: true, installationXWingPublicKey: true,
            signInId: true, dataEncryptionKey: true, contentRootUpgradeV1: true,
        },
    });
    if (!machine || machine.installationPublicKey?.byteLength !== 32 || isPlainMachineDataKeyMarker(machine.dataEncryptionKey)) return null;
    return isMachineContentRootUpgradeReady(machine, recipient.value.signedXWingRecipient.binding)
        ? null
        : { reason: 'machine_delivery_pending', machineId: machine.id };
}
