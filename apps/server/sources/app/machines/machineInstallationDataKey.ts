import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readMachineInstallationRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import type { Tx } from '@/storage/inTx';

type MachineKey = Readonly<{ accountId: string; machineId: string }>;

/**
 * The Machine data key sealed to the Machine's own installation
 * (`machineInstallationDataKeyV1`, purpose `machine`), beside the Account seal
 * in `dataEncryptionKey`. Only the custodian Account reads or writes it; the
 * installation identity owner clears it when the installation recipient changes.
 */
async function readCurrentMachineInTx(tx: Tx, input: MachineKey) {
    const machine = await tx.machine.findUnique({
        where: { accountId_id: { accountId: input.accountId, id: input.machineId } },
        select: { revokedAt: true, replacedByMachineId: true, installationDataEncryptionKey: true },
    });
    return machine && classifyMachineAvailabilityState(machine) === 'available' ? machine : null;
}

export async function readMachineInstallationDataKeyInTx(
    tx: Tx,
    input: MachineKey,
): Promise<Readonly<{ ok: true; installationDataEncryptionKey: Uint8Array | null }> | Readonly<{ ok: false; reason: 'not-found' }>> {
    const machine = await readCurrentMachineInTx(tx, input);
    return machine ? { ok: true, installationDataEncryptionKey: machine.installationDataEncryptionKey } : { ok: false, reason: 'not-found' };
}

/** Set once per installation, so a credential cannot replace a working envelope with one that does not open. */
export async function setMachineInstallationDataKeyInTx(
    tx: Tx,
    input: MachineKey & Readonly<{ installationDataEncryptionKey: Uint8Array }>,
): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; reason: 'not-found' | 'already-set' | 'machine-recipient-unavailable' }>> {
    if (!await readCurrentMachineInTx(tx, input)) return { ok: false, reason: 'not-found' };
    const recipient = await readMachineInstallationRecipientInTx(tx, { machineId: input.machineId });
    if (readEncryptedDataKeyEnvelopeV1Tag(input.installationDataEncryptionKey) !== ENCRYPTED_DATA_KEY_OTHER_TAG
        || recipient.status !== 'available' || !recipient.binding) {
        return { ok: false, reason: 'machine-recipient-unavailable' };
    }
    const { count } = await tx.machine.updateMany({
        where: { id: input.machineId, accountId: input.accountId, installationDataEncryptionKey: null },
        data: { installationDataEncryptionKey: new Uint8Array(input.installationDataEncryptionKey) },
    });
    return count === 1 ? { ok: true } : { ok: false, reason: 'already-set' };
}
