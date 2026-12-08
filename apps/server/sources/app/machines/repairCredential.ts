import { randomBytes } from 'node:crypto';
import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeMachineRepairSetupReceiptDigestV1, type MachineRepairSetupReceiptV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { decryptString, encryptString } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';
import { hasManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { repairSetupStatusForMachine } from './repairCredentialState';

function formatRepairTrustedHostKey(address: string, port: number | null, hostKey: string): string {
    const host = port && port !== 22 ? `[${address}]:${port}` : address;
    return `${host} ${hostKey}`;
}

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

export type RotateRepairCredentialResult =
    | Readonly<{ ok: true; publicKey: string }>
    | Readonly<{ ok: false; error: 'machine_unavailable' | 'repair_not_enrolled' }>;

/** Replaces the dedicated repair identity and clears activation until a new signed receipt lands. */
export async function rotateRepairCredentialInTx(
    tx: Tx,
    accountId: string,
    machineId: string,
): Promise<RotateRepairCredentialResult> {
    const machine = await tx.machine.findUnique({
        where: { id: machineId },
        select: { accountId: true, revokedAt: true, replacedByMachineId: true },
    });
    if (!machine || machine.accountId !== accountId || machine.revokedAt !== null || machine.replacedByMachineId !== null) {
        return { ok: false, error: 'machine_unavailable' };
    }
    if (!await hasManagedServerEnrollmentInTx(tx, accountId, machineId)) {
        return { ok: false, error: 'repair_not_enrolled' };
    }
    const pair = createManagedBootstrapSshKeyPair({ randomBytes });
    const encryptedPrivateKey = encryptString(['machine-repair', machineId], pair.privateKey);
    await tx.machineRepairCredential.upsert({
        where: { machineId },
        create: { machineId, publicKey: pair.publicKey, encryptedPrivateKey },
        update: {
            publicKey: pair.publicKey,
            encryptedPrivateKey,
            installationId: null,
            address: null,
            port: null,
            hostKey: null,
            activatedAt: null,
        },
    });
    return { ok: true, publicKey: pair.publicKey };
}

export type RevokeRepairCredentialResult =
    | Readonly<{ ok: true; revoked: boolean }>
    | Readonly<{ ok: false; error: 'machine_unavailable' }>;

/** Idempotently deletes the dedicated repair credential for an owned Machine. */
export async function revokeRepairCredentialInTx(
    tx: Tx,
    accountId: string,
    machineId: string,
): Promise<RevokeRepairCredentialResult> {
    const machine = await tx.machine.findUnique({
        where: { id: machineId },
        select: { accountId: true },
    });
    if (!machine || machine.accountId !== accountId) {
        return { ok: false, error: 'machine_unavailable' };
    }
    const deleted = await tx.machineRepairCredential.deleteMany({
        where: { machineId, machine: { accountId } },
    });
    return { ok: true, revoked: deleted.count > 0 };
}

/** Deletes all MachineRepairCredential rows for Machines owned by an Account during erasure. */
export async function eraseManagedServerRepairCredentialsInTx(
    tx: Tx,
    accountId: string,
): Promise<number> {
    const deleted = await tx.machineRepairCredential.deleteMany({
        where: { machine: { accountId } },
    });
    return deleted.count;
}

export type OpenedRepairCredentialResult =
    | Readonly<{
        ok: true;
        address: string;
        port?: number;
        privateKey: string;
        trustedHostKey: string;
    }>
    | Readonly<{ ok: false; error: 'machine_unavailable' | 'repair_not_enrolled' | 'repair_credential_not_ready' }>;

/** Opens the sealed repair credential only when the current installation has activated its target and pin. */
export async function openActiveRepairCredentialInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; machineId: string }>,
): Promise<OpenedRepairCredentialResult> {
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: {
            accountId: true,
            installationId: true,
            revokedAt: true,
            replacedByMachineId: true,
            repairCredential: {
                select: {
                    installationId: true,
                    encryptedPrivateKey: true,
                    address: true,
                    port: true,
                    hostKey: true,
                    activatedAt: true,
                },
            },
        },
    });
    if (!machine || machine.accountId !== input.accountId || machine.revokedAt !== null || machine.replacedByMachineId !== null) {
        return { ok: false, error: 'machine_unavailable' };
    }
    if (!await hasManagedServerEnrollmentInTx(tx, input.accountId, input.machineId)) {
        return { ok: false, error: 'repair_not_enrolled' };
    }
    const credential = machine.repairCredential;
    if (!credential || repairSetupStatusForMachine(credential, machine.installationId) !== 'ready'
        || !credential.address || !credential.hostKey) {
        return { ok: false, error: 'repair_credential_not_ready' };
    }
    const privateKey = decryptString(['machine-repair', input.machineId], credential.encryptedPrivateKey);
    return {
        ok: true,
        address: credential.address,
        ...(credential.port !== null ? { port: credential.port } : {}),
        privateKey,
        trustedHostKey: formatRepairTrustedHostKey(credential.address, credential.port, credential.hostKey),
    };
}
