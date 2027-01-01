import type { BrokerRentalWorkflowRunV1, BrokerRentalWorkflowStartV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { AccountArmedWorkflowGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';

import { readManagedAdmissionState, readManagedBrokerRental } from '@/app/machines/managed/managedRows';
import type { Tx } from '@/storage/inTx';

/** Currentness for the Workflow and trigger signed in a manual rental Start. */
export async function readManualBrokerRentalWorkflowInTx(tx: Tx, input: Readonly<{
    workflow: BrokerRentalWorkflowStartV1;
    accountId: string;
    homeId: string;
    brokerId: string;
    presetId: string;
}>) {
    const { workflow, accountId, homeId, brokerId, presetId } = input;
    const trigger = await tx.automationTrigger.findFirst({
        where: {
            id: workflow.triggerId, automationId: workflow.automationId, kind: 'schedule', enabled: true, deletedAt: null,
            automation: { accountId, enabled: true, deletedAt: null, templateVersion: workflow.templateVersion },
        },
        select: { revision: true, automation: { select: { armedWorkflowGrant: true } } },
    });
    if (!trigger) return null;
    const stored = AccountArmedWorkflowGrantV1Schema.safeParse(trigger.automation.armedWorkflowGrant);
    if (!stored.success) return null;
    const grant = stored.data;
    if (grant.issuerMode !== 'private_provision_broker') return null;
    const rental = grant.brokerRental;
    if (!rental || !('permission' in rental) || grant.accountId !== accountId || grant.homeId !== homeId
        || grant.automationId !== workflow.automationId || grant.templateVersion !== workflow.templateVersion
        || rental.brokerId !== brokerId || rental.presetId !== presetId
        || rental.triggerId !== workflow.triggerId || rental.triggerRevision !== trigger.revision) return null;
    return rental;
}

/** The installed, signed rental may place only its one pressed Workflow Run. */
export async function readPressedManualBrokerRentalWorkflowInTx(tx: Tx, input: Readonly<{
    rental: BrokerRentalWorkflowRunV1;
    runId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    homeId: string;
}>) {
    const { rental, runId, accountId, machineId, installationId, homeId } = input;
    if (rental.operationId !== runId) return null;
    const row = await tx.managedMachine.findFirst({
        where: { id: rental.managedId, admittedActionRequestId: runId, homeId, custodianAccountId: accountId,
            creationState: 'active', allocation: 'bound', archivedAt: null, desired: { not: 'delete' },
            enrolledMachineId: machineId, enrolledMachine: { accountId, installationId, accessClass: 'restricted' } },
        select: { presetId: true, admittedInput: true, enrolledMachine: { select: { signInId: true } } },
    });
    if (!row?.presetId) return null;
    const admitted = readManagedAdmissionState(row.admittedInput);
    const signed = readManagedBrokerRental(admitted);
    const start = signed?.input;
    const press = signed?.press.request;
    if (!press || press.operationId !== runId || press.homeId !== homeId || press.requester.accountId !== accountId
        || !start?.workflow || start.retention.kind !== 'run' || start.retention.endsAt <= Date.now()
        || !admitted.brokerRentalAnswer || !admitted.brokerRentalEnrollment
        || admitted.brokerRentalEnrollment.signInId !== row.enrolledMachine?.signInId) return null;
    if (admitted.creationScopeRetention?.endedAt !== undefined || !await readManualBrokerRentalWorkflowInTx(tx, {
        workflow: start.workflow, accountId, homeId, brokerId: press.brokerId, presetId: row.presetId,
    })) return { kind: 'refused' } as const;
    return { kind: 'current', workflow: start.workflow } as const;
}
