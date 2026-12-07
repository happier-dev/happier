import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { readInputPath } from '@happier-dev/protocol/inputs';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import type { Tx } from '@/storage/inTx';
import { readManagedAdmissionState, type StoredManagedMachine } from './managedRows';

/** One Home predicate for native binding and cache eligibility on retained guests. */
export async function hasUniqueManagedNativeResourceInTx(tx: Tx,
    row: Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'controllerMachineId' | 'controllerInstallationId'>,
    resource: NonNullable<ManagedMachineV1['resource']>, identityPath: string): Promise<boolean> {
    const nativeId = readInputPath(resource.value, identityPath);
    if (typeof nativeId !== 'string' && typeof nativeId !== 'number') return false;
    const collision = await tx.managedMachine.findFirst({ where: {
        id: { not: row.id }, homeId: row.homeId, custodianAccountId: row.custodianAccountId,
        controllerMachineId: row.controllerMachineId, controllerInstallationId: row.controllerInstallationId,
        allocation: 'bound', creationState: 'active', archivedAt: null,
        AND: [
            { resource: jsonPathEquals(['contributionRef', 'pluginId'], resource.contributionRef.pluginId) },
            { resource: jsonPathEquals(['contributionRef', 'localId'], resource.contributionRef.localId) },
            { resource: jsonPathEquals(['value', ...identityPath.split('.')], nativeId) },
        ],
    }, select: { id: true } });
    return collision === null;
}

/** A report refuses known aliases; a cache read additionally requires every active peer to be comparable. */
export async function readManagedNativeResourceCommitmentStatusInTx(tx: Tx,
    row: Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'controllerMachineId' | 'controllerInstallationId'>,
    commitment: string): Promise<'unique' | 'duplicate' | 'unproven'> {
    const peers = await tx.managedMachine.findMany({ where: {
        id: { not: row.id }, homeId: row.homeId, custodianAccountId: row.custodianAccountId,
        controllerMachineId: row.controllerMachineId, controllerInstallationId: row.controllerInstallationId,
        allocation: 'bound', creationState: 'active', archivedAt: null,
        admittedInput: jsonPathEquals(['acquisitionMode'], 'resource-bound'),
    }, select: { admittedInput: true } });
    let unproven = false;
    for (const peer of peers) {
        const peerCommitment = readManagedAdmissionState(peer.admittedInput).resourceIdentityCommitment;
        if (peerCommitment === commitment) return 'duplicate';
        if (!peerCommitment) unproven = true;
    }
    return unproven ? 'unproven' : 'unique';
}
