import { HostedWakeCredentialV1Schema, type HostedWakeCredentialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { decryptBytes, encryptBytes } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';
import { ManagedMachineError, readManagedAdmissionState, type StoredManagedMachine } from './managedRows';

type MadeComputerScope = Pick<StoredManagedMachine, 'homeId' | 'custodianAccountId' | 'id' | 'admittedActionRequestId'>;

function storagePath(row: MadeComputerScope): string[] {
    return ['storage', 'managed_machine_hosted_wake_credential',
        row.homeId, row.custodianAccountId, row.id, row.admittedActionRequestId];
}

function assertMadeComputerCredentialDeployment(): void {
    if (isHappierCloudCredentialDeployment()) throw new ManagedMachineError('broker_operation_unavailable');
}

/**
 * Seals the connected account's key an encrypted Account gave for a scheduled computer on that computer's own row, in the write
 * that makes the row. The saved trigger may be turned off, saved again or deleted long before the computer is.
 */
export function sealMadeComputerCredential(row: MadeComputerScope, credential: HostedWakeCredentialV1): string {
    assertMadeComputerCredentialDeployment();
    const bytes = new TextEncoder().encode(JSON.stringify(HostedWakeCredentialV1Schema.parse(credential)));
    try {
        return encodeBase64(encryptBytes(storagePath(row), bytes));
    } finally {
        bytes.fill(0);
    }
}

function openSealed(row: MadeComputerScope, sealed: string): HostedWakeCredentialV1 | null {
    assertMadeComputerCredentialDeployment();
    let bytes: Uint8Array | undefined;
    try {
        bytes = decryptBytes(storagePath(row), new Uint8Array(decodeBase64(sealed)));
        return HostedWakeCredentialV1Schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    } catch {
        // The cause could quote what was sealed.
        warn({ module: 'made-computer-credential', managedId: row.id }, 'Failed to open the provider key of a made computer');
        return null;
    } finally {
        bytes?.fill(0);
    }
}

/** The same key for the same computer under its new request, whose name the seal carries. One that doesn't open is dropped. */
export function resealMadeComputerCredential(row: MadeComputerScope, sealed: string, admittedActionRequestId: string): string | undefined {
    const credential = openSealed(row, sealed);
    return credential ? sealMadeComputerCredential({ ...row, admittedActionRequestId }, credential) : undefined;
}

/**
 * The only place that opens it: to stop, start, keep and delete a computer that was made, never to make one or to start a Run.
 * `null`: its account was disconnected or has another key now. `undefined`: this row holds no copy.
 */
export async function openMadeComputerCredentialInTx(tx: Tx, row: MadeComputerScope & Pick<StoredManagedMachine, 'allocation' | 'admittedInput'>) {
    const sealed = readManagedAdmissionState(row.admittedInput).hostedWakeCredentialSealed;
    if (sealed === undefined || row.allocation !== 'bound' && row.allocation !== 'may-exist') return undefined;
    const credential = openSealed(row, sealed);
    const { isCurrentHostedWakeCredentialInTx } = await import('@/app/automations/automationArmingGrant');
    if (!credential || !await isCurrentHostedWakeCredentialInTx(tx, row.custodianAccountId, credential)) return null;
    return { secretValue: credential.token, hostedWakeConfiguration: credential.configuration?.values ?? {} };
}
