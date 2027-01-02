import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProviderCatalogAdmissionError } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { mutateProviderConnection, type ProviderActionApprovalOptions } from '@/providers/actions/client';
import { buildProviderConnectionEnableMutation } from '@/providers/connection/enableMutation';
import { readProviderCatalogForMutationInContext } from '@/sync/api/account/apiProviderCatalog';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

async function readFirstSessionProviderCatalog(account: LazyActionAccountContext, signal?: AbortSignal) {
    const snapshot = await readProviderCatalogForMutationInContext(account, signal);
    if (snapshot.status === 'ready') return snapshot.catalog;
    const { code } = createProviderCatalogAdmissionError(snapshot);
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false });
}

export async function firstSessionProviderNeedsMachineGrant(
    account: LazyActionAccountContext, connectionId: string, signal?: AbortSignal,
): Promise<boolean> {
    const catalog = await readFirstSessionProviderCatalog(account, signal);
    return catalog.connections.some(connection => connection.id === connectionId)
        && !catalog.accountGrants.some(grant => grant.connectionId === connectionId);
}

export async function enableFirstSessionProviderOnNewMachine(input: Readonly<{
    account: LazyActionAccountContext;
    approval: ProviderActionApprovalOptions;
    connectionId: string;
    freshCreationRequestId: string | undefined;
    machine: Pick<ManagedMachineReadSnapshotV1, 'creationRequestId' | 'custodianAccountId' | 'enrollmentAccountId'> & Readonly<{ enrolledMachineId: string }>;
}>): Promise<boolean> {
    const { account, approval, connectionId, freshCreationRequestId, machine } = input;
    if (!freshCreationRequestId || machine.creationRequestId !== freshCreationRequestId
        || machine.custodianAccountId !== account.accountId
        || (machine.enrollmentAccountId ?? machine.custodianAccountId) !== account.accountId) return false;

    const catalog = await readFirstSessionProviderCatalog(account, approval.signal);
    const machineId = machine.enrolledMachineId;
    if (!catalog.connections.some(connection => connection.id === connectionId)
        || catalog.accountGrants.some(grant => grant.connectionId === connectionId)) return false;
    if (catalog.machineGrants.some(grant => grant.connectionId === connectionId && grant.machineId === machineId)) return true;

    const result = await mutateProviderConnection({ serverId: account.serverId, request: buildProviderConnectionEnableMutation({
        connectionId, access: 'machine', machineId, enabled: true,
    }) }, { ...approval, confirmed: true });
    if (result.status === 'error') throw Object.assign(new Error(result.error.code), result.error);
    return true;
}
