import { randomBytes } from 'node:crypto';
import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeMachineRepairSetupReceiptDigestV1, type MachineRepairSetupReceiptV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { encryptString } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';
import { hasManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { repairSetupStatusForMachine } from './repairCredentialState';

/** Enrollment prepares a dedicated identity; only a signed setup receipt may activate its target. */
export async function readOrCreateRepairPublicKeyInTx(tx: Tx, machineId: string): Promise<string | undefined> {
    const existing = await tx.machineRepairCredential.findUnique({ where: { machineId }, select: {
        publicKey: true, installationId: true, activatedAt: true, address: true, hostKey: true,
        machine: { select: { installationId: true } },
    } });
    if (existing) return repairSetupStatusForMachine(existing, existing.machine.installationId) === 'ready'
        ? undefined : existing.publicKey;
    const pair = createManagedBootstrapSshKeyPair({ randomBytes });
    await tx.machineRepairCredential.create({ data: {
        machineId, publicKey: pair.publicKey,
        encryptedPrivateKey: encryptString(['machine-repair', machineId], pair.privateKey),
    } });
    return pair.publicKey;
}

/** A settled native Apply from the exact current installation activates only its pending identity. */
export async function activateRepairCredentialInTx(tx: Tx, accountId: string,
    receipt: MachineRepairSetupReceiptV1): Promise<'activated' | 'refused'> {
    const machine = await tx.machine.findUnique({ where: { id: receipt.machineId }, select: {
        accountId: true, installationId: true, installationPublicKey: true, revokedAt: true, replacedByMachineId: true,
    } });
    if (!machine || machine.accountId !== accountId || !machine.installationId || !machine.installationPublicKey
        || machine.installationId !== receipt.installationId || machine.revokedAt || machine.replacedByMachineId
        || !verifyMachineInstallationProof({ payload: { version: 1, machineId: receipt.machineId,
            installationId: receipt.installationId, accountId,
            machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1({
                machineId: receipt.machineId, installationId: receipt.installationId, publicKey: receipt.publicKey,
                address: receipt.address, port: receipt.port, hostKey: receipt.hostKey,
            }) } }, proof: receipt.proof,
            publicKey: encodeBase64(machine.installationPublicKey, 'base64url') })) return 'refused';
    if (!await hasManagedServerEnrollmentInTx(tx, accountId, receipt.machineId)) return 'refused';
    const updated = await tx.machineRepairCredential.updateMany({ where: {
        machineId: receipt.machineId, publicKey: receipt.publicKey,
    }, data: { installationId: receipt.installationId, address: receipt.address, port: receipt.port,
        hostKey: receipt.hostKey, activatedAt: new Date() } });
    return updated.count === 1 ? 'activated' : 'refused';
}
