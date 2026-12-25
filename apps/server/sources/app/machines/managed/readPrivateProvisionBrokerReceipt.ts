import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    PrivateProvisionBrokerLifecycleResultV1Schema,
    derivePrivateProvisionBrokerIdsV1,
    verifyPrivateProvisionBrokerArmV1,
    verifyPrivateProvisionBrokerOperationReceiptV1,
    type PrivateProvisionBrokerLifecycleRequestV1,
    type PrivateProvisionBrokerOperationReceiptV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import type { Tx } from '@/storage/inTx';

import { ManagedMachineError, readManagedAdmissionState, StoredPrivateProvisionBrokerSchema, type StoredManagedMachine } from './managedRows';

export function throwPrivateProvisionRefusal(failure: ActionExecuteFailure): never {
    if (failure.errorCode === 'broker_operation_unavailable' || failure.errorCode === 'broker_operation_outcome_uncertain') {
        throw createActionExecuteFailureError(failure);
    }
    throw new ManagedMachineNativeRefusal(failure.errorCode);
}

/** Carry the admitted occurrence to the broker that owns the native resource. */
export function readPrivateProvisionLifecycleRequest(
    row: Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'admittedActionRequestId' | 'admittedInput'>,
    intent: PrivateProvisionBrokerLifecycleRequestV1['intent'],
): PrivateProvisionBrokerLifecycleRequestV1 {
    const stored = readManagedAdmissionState(row.admittedInput).privateProvisionBroker;
    if (!stored) throw new ManagedMachineError('automation_rearm_required');
    const { arm: { brokerId, armId, homeId, accountId }, scheduledFor } = stored;
    const { runId, managedId } = derivePrivateProvisionBrokerIdsV1(stored.arm, scheduledFor);
    if (managedId !== row.id || runId !== row.admittedActionRequestId || homeId !== row.homeId || accountId !== row.custodianAccountId) {
        throw new ManagedMachineError('automation_rearm_required');
    }
    return { v: 1, operation: 'managed.lifecycle', brokerId, armId, scheduledFor, intent };
}

export function submitPrivateProvisionLifecycle(
    row: Parameters<typeof readPrivateProvisionLifecycleRequest>[0],
    intent: PrivateProvisionBrokerLifecycleRequestV1['intent'],
    signal: AbortSignal,
) {
    return submitPrivateProvisionLifecycleRequest(readPrivateProvisionLifecycleRequest(row, intent), signal);
}

export async function submitPrivateProvisionLifecycleRequest(
    request: PrivateProvisionBrokerLifecycleRequestV1, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env,
) {
    const result = await submitPrivateBrokerRequest(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
        request, PrivateProvisionBrokerLifecycleResultV1Schema, signal, env);
    if ('ok' in result) throwPrivateProvisionRefusal(result);
    return result;
}

/** Asks the Broker to let this computer exist longer. Its answer may change nothing about the signed receipt but the deadline. */
export async function renewPrivateProvisionBrokerReceipt(
    row: Parameters<typeof readPrivateProvisionLifecycleRequest>[0], leaseExpiresAt: number, signal: AbortSignal,
): Promise<PrivateProvisionBrokerOperationReceiptV1> {
    const request = readPrivateProvisionLifecycleRequest(row, 'renew');
    const { arm, scheduledFor, receipt } = StoredPrivateProvisionBrokerSchema.parse(readManagedAdmissionState(row.admittedInput).privateProvisionBroker);
    const result = await submitPrivateProvisionLifecycleRequest({ ...request, leaseExpiresAt }, signal);
    if (result.state !== 'renewed') throw new ManagedMachineError('provider_unavailable');
    const { expiresAt, receiptSignature } = result.receipt;
    if (!sameStrictJsonValue(result.receipt, { ...receipt, expiresAt, receiptSignature }) || expiresAt < receipt.expiresAt
        || !await verifyPrivateProvisionBrokerOperationReceiptV1(result.receipt, { arm, scheduledFor })) {
        throw new ManagedMachineError('automation_rearm_required');
    }
    return result.receipt;
}

/** Project the exact admitted receipt for this guest. Home needs only its signed public data. */
export async function readPrivateProvisionBrokerReceiptInTx(tx: Tx, input: Readonly<{
    accountId: string;
    homeId: string;
    runId: string;
    presetId: string;
    managedId: string;
    admittedInput: unknown;
}>) {
    const stored = readManagedAdmissionState(input.admittedInput)?.privateProvisionBroker;
    if (stored === undefined) return { kind: 'absent' } as const;
    const parsed = StoredPrivateProvisionBrokerSchema.safeParse(stored);
    if (!parsed.success) return { kind: 'invalid' } as const;
    const { arm, scheduledFor, receipt } = parsed.data;
    const { runId, managedId } = derivePrivateProvisionBrokerIdsV1(arm, scheduledFor);
    if (arm.homeId !== input.homeId || arm.accountId !== input.accountId || runId !== input.runId
        || arm.presetId !== input.presetId || managedId !== input.managedId
        || arm.armingDelegation.capability !== 'restrictedEnrollmentAndFirstRun') return { kind: 'invalid' } as const;

    const account = await readCurrentAccountPqBindingInTx(tx, input.accountId);
    if (!account || account.binding.homeId !== input.homeId || account.binding.mlDsa65Pk !== arm.accountSigningPublicKey
        || !await verifyPrivateProvisionBrokerArmV1(arm)
        || !await verifyPrivateProvisionBrokerOperationReceiptV1(receipt, { arm, scheduledFor })) return { kind: 'invalid' } as const;
    return { kind: 'verified', arm, receipt, accountMlDsa65Pk: account.binding.mlDsa65Pk } as const;
}
