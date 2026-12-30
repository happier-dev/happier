import { randomUUID } from 'node:crypto';
import { encodeHex } from 'privacy-kit';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import type { MachineInstallationPairingCandidateV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { ManagedForegroundPairingV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { consumeUnclaimedTerminalAuthRequestInTx } from '@/app/api/routes/auth/terminalAuthRequestLifecycle';
import {
    resolveTerminalAuthRequestPolicyFromEnv, terminalAuthRequestExpiresAt,
} from '@/app/api/routes/auth/terminalAuthRequestPolicy';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { sealContentForAccountRecipient } from '@/app/encryption/sealToAccountRecipient';
import type { Tx } from '@/storage/inTx';
import {
    invalidateManagedMachineInTx, lockManagedCreationResourceInTx, ManagedMachineError,
    readManagedAdmissionState, readManagedEnrollmentAccountId, readManagedJsonEqualityOperand, type StoredManagedMachine,
} from './managedRows';

type Attempt = Readonly<{ managedId: string; requestId: string; accountId: string }>;
type ForegroundBinding = Extract<NonNullable<ReturnType<typeof readManagedAdmissionState>['managedPairingBinding']>, { kind: 'foreground' }>;
type TerminalTimes = Readonly<{ createdAtMs: number; expiresAtMs: number }>;

export const HOSTED_FOREGROUND_PAIRING_REQUEST_PREFIX = 'hosted-foreground:';

/** Only Home's private insertion chooses this ID. It locates the row even after the pairing was withdrawn. */
export function readHostedForegroundPairingManagedId(terminalAuthRequestId: string): string | null {
    if (!terminalAuthRequestId.startsWith(HOSTED_FOREGROUND_PAIRING_REQUEST_PREFIX)) return null;
    return terminalAuthRequestId.slice(HOSTED_FOREGROUND_PAIRING_REQUEST_PREFIX.length, terminalAuthRequestId.lastIndexOf(':'));
}

function isActiveForegroundRow(row: StoredManagedMachine, { managedId, accountId, requestId }: Attempt): boolean {
    const admission = readManagedAdmissionState(row.admittedInput);
    return row.id === managedId && row.admittedActionRequestId === requestId && row.custodianAccountId === accountId
        && readManagedEnrollmentAccountId(row) === accountId && row.controllerMachineId === null
        && admission.homeFunding !== undefined && admission.homeCreation !== undefined && !admission.homeCreation.errorCode
        && row.creationState === 'active' && row.allocation === 'bound' && row.archivedAt === null && row.desired !== 'delete';
}

export function readHostedForegroundPairingBinding(row: Pick<StoredManagedMachine, 'admittedInput'>): ForegroundBinding | null {
    const binding = readManagedAdmissionState(row.admittedInput).managedPairingBinding;
    return binding && 'kind' in binding && binding.kind === 'foreground' ? binding : null;
}

export function projectHostedForegroundPairing(row: StoredManagedMachine, accountId: string): ManagedForegroundPairingV1 | undefined {
    if (!isActiveForegroundRow(row, { accountId, managedId: row.id, requestId: row.admittedActionRequestId }) || row.enrolledMachineId) return;
    const binding = readHostedForegroundPairingBinding(row);
    if (!binding?.sealedPairing) return;
    const { kind: _kind, sealedPairing, ...publicFacts } = binding;
    return { ...publicFacts, sealedPairing };
}

export async function readActiveHostedForegroundPairingInTx(tx: Pick<Tx, 'managedMachine'>, input: Attempt & Readonly<{
    terminalAuthRequestId: string; homeId: string; publicKeyHex: string;
}>) {
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedId } });
    if (!row || row.homeId !== input.homeId || !isActiveForegroundRow(row, input) || row.enrolledMachineId) return null;
    const binding = readHostedForegroundPairingBinding(row);
    if (!binding || binding.requestId !== input.requestId || binding.terminalAuthRequestId !== input.terminalAuthRequestId
        || binding.publicKeyHex !== input.publicKeyHex.toLowerCase()) return null;
    return { row, binding };
}

async function retainBindingInTx(tx: Tx, row: StoredManagedMachine, binding: ForegroundBinding,
    restrictedKeySelfBinding?: NonNullable<ReturnType<typeof readManagedAdmissionState>['restrictedKeySelfBinding']>): Promise<void> {
    const updated = await tx.managedMachine.updateMany({
        where: { id: row.id, admittedInput: { equals: readManagedJsonEqualityOperand(row.admittedInput) } },
        data: { admittedInput: { ...readManagedAdmissionState(row.admittedInput), managedPairingBinding: binding,
            ...(restrictedKeySelfBinding ? { restrictedKeySelfBinding } : {}) } },
    });
    if (updated.count !== 1) throw new ManagedMachineError('enrollment_retired');
    await invalidateManagedMachineInTx(tx, row);
}

export async function clearHostedForegroundPairingInTx(tx: Tx, terminalAuthRequestId: string): Promise<void> {
    const managedId = readHostedForegroundPairingManagedId(terminalAuthRequestId);
    if (!managedId) return;
    const row = await tx.managedMachine.findUnique({ where: { id: managedId } });
    const binding = row && readHostedForegroundPairingBinding(row);
    if (!row || !binding?.sealedPairing || binding.terminalAuthRequestId !== terminalAuthRequestId) return;
    const { sealedPairing: _sealedPairing, ...publicFacts } = binding;
    const updated = await tx.managedMachine.updateMany({
        where: { id: row.id, admittedInput: { equals: readManagedJsonEqualityOperand(row.admittedInput) } },
        data: { admittedInput: { ...readManagedAdmissionState(row.admittedInput), managedPairingBinding: publicFacts } },
    });
    if (updated.count === 1) await invalidateManagedMachineInTx(tx, row);
}

export async function finishHostedForegroundPairingInTx(tx: Tx, input: Readonly<{
    row: StoredManagedMachine; binding: ForegroundBinding; seal: string;
}>): Promise<void> {
    const { sealedPairing: _sealedPairing, ...publicFacts } = input.binding;
    await retainBindingInTx(tx, input.row, publicFacts,
        { machineId: publicFacts.machineId, installationId: publicFacts.installationId, seal: input.seal });
}

export async function prepareHostedForegroundPairingInTx(tx: Tx, input: Attempt) {
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedId } });
    if (!row || !isActiveForegroundRow(row, input)) return { status: 'declined', code: 'enrollment_retired' } as const;
    if (row.enrolledMachineId) return { status: 'linked' } as const;
    const previous = readHostedForegroundPairingBinding(row);
    const policy = resolveTerminalAuthRequestPolicyFromEnv(process.env);
    let createdAt = new Date();
    if (previous) {
        const request = await tx.terminalAuthRequest.findUnique({ where: { id: previous.terminalAuthRequestId },
            select: { createdAt: true } });
        if (!request || Date.now() >= terminalAuthRequestExpiresAt(request.createdAt, policy)) {
            return { status: 'declined', code: 'auth_request_expired' } as const;
        }
        createdAt = request.createdAt;
    }
    return { status: 'prepare', homeId: row.homeId, accountId: input.accountId, managedId: row.id,
        createdAtMs: createdAt.getTime(), expiresAtMs: terminalAuthRequestExpiresAt(createdAt, policy) } as const;
}

/** Create the request and its allocation correlation together, before any approval can find either. */
export async function createHostedForegroundPairingInTx(tx: Tx, input: Attempt & TerminalTimes & Readonly<{
    pairing: TerminalTimes & Readonly<{ secret: string; publicKey: string }>;
    candidate: MachineInstallationPairingCandidateV1;
    claimSecretHash: string;
}>): Promise<void> {
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, input.accountId, 'content');
    await lockManagedCreationResourceInTx(tx, input.managedId);
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedId } });
    if (!row || !isActiveForegroundRow(row, input) || row.enrolledMachineId) throw new ManagedMachineError('enrollment_retired');
    const { candidate, pairing, claimSecretHash } = input;
    const { machineId, installationId } = candidate;
    const { homeId } = row;
    const { accountId, managedId, requestId } = input;
    const publicKey = Buffer.from(pairing.publicKey, 'base64');
    const createdAt = new Date(input.createdAtMs);
    const expiresAt = terminalAuthRequestExpiresAt(createdAt, resolveTerminalAuthRequestPolicyFromEnv(process.env));
    if (Date.now() >= expiresAt) throw new HostedForegroundPairingExpired();
    if (publicKey.length !== 32 || !candidate.supportsRestrictedMachine || !/^[A-Za-z0-9_-]{43}$/.test(claimSecretHash)
        || machineId !== deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId })
        || pairing.createdAtMs !== input.createdAtMs || pairing.expiresAtMs !== expiresAt || input.expiresAtMs !== expiresAt) {
        throw new ManagedMachineError('enrollment_retired');
    }
    const retained = readManagedAdmissionState(row.admittedInput).managedPairingBinding;
    if (retained) {
        if (!('kind' in retained) || !await consumeUnclaimedTerminalAuthRequestInTx(tx, retained.terminalAuthRequestId, 'replace')) {
            throw new ManagedMachineError('enrollment_retired');
        }
        await tx.accountSignIn.deleteMany({ where: { id: retained.terminalAuthRequestId, accountId } });
    }
    const recipient = await readAccountSealRecipientInTx(tx, accountId);
    if (recipient.kind !== 'legacy' && recipient.kind !== 'other') throw new ManagedMachineError('admission_unavailable');
    const terminalAuthRequestId = `${HOSTED_FOREGROUND_PAIRING_REQUEST_PREFIX}${managedId}:${randomUUID()}`;
    const terminalPublicKeyHex = encodeHex(publicKey);
    const publicKeyHex = terminalPublicKeyHex.toLowerCase();
    const tuple = { requestId, terminalAuthRequestId, machineId, installationId, publicKeyHex };
    const plaintext = Buffer.from(JSON.stringify({ homeId, accountId, managedId, ...tuple,
        publicKey: pairing.publicKey, secret: pairing.secret, createdAtMs: input.createdAtMs, expiresAtMs: expiresAt }));
    try {
        const sealed = await sealContentForAccountRecipient({ recipient, purpose: 'managed-foreground-pairing', plaintext });
        await tx.terminalAuthRequest.create({ data: {
            id: terminalAuthRequestId, publicKey: terminalPublicKeyHex, supportsV2: true, installationBindingCandidate: candidate,
            claimSecretHash, createdAt,
        } });
        await retainBindingInTx(tx, row, { kind: 'foreground', ...tuple,
            sealedPairing: { t: recipient.kind === 'other' ? 'encrypted-other' : 'encrypted', c: Buffer.from(sealed).toString('base64') } });
    } finally { plaintext.fill(0); }
}

class HostedForegroundPairingExpired extends Error {
    readonly code = 'auth_request_expired';
    constructor() { super('auth_request_expired'); }
}
