import {
    deriveAccountEncryptionCurrentnessFromRow,
    isAccountContentKeyBindingRecoveryRequired,
    readCurrentAccountPqBindingInTx,
    type AccountEncryptionCurrentnessResult,
    type VerifiedAccountContentKeyBinding,
} from "@/app/encryption/accountContentKeyAdmission";

import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { projectVerifiedOtherResourceRecipientV1, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { MachineInstallationBindingV1Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineInstallationRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import type { AccountRecipientEnvelopeUnavailableReason } from '@happier-dev/protocol/account/encryptionMode';
export type { AccountRecipientEnvelopeUnavailableReason } from '@happier-dev/protocol/account/encryptionMode';

/**
 * Read the signed PQ recipient binding after the caller has admitted the Account
 * for a specific OTHER operation. A receiver verifies it against independent
 * Home, Account and locator pins. Ordinary row projections stay on their
 * existing key-free readiness contract.
 */
export { readAccountPqRecipientEnrollmentInTx } from "@/app/encryption/accountContentKeyAdmission";

export type AccountRecipientEnvelopeReadiness =
    | Readonly<{
        status: "available";
        binding: VerifiedAccountContentKeyBinding;
    }>
    | Readonly<{
        status: "unavailable";
        reason: AccountRecipientEnvelopeUnavailableReason;
    }>;

export type AccountRecipientEnvelopeReadinessRow = Readonly<{
    publicKey: string | null;
    encryptionMode: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
}>;

export type AccountRecipientEnvelopeReadinessReadScope = (
    account: AccountRecipientEnvelopeReadinessRow & Readonly<{ id: string }>,
) => AccountRecipientEnvelopeReadiness;

/**
 * Reuse signature verification only inside one captured read's projection.
 * Prisma repeats recipient Accounts as distinct objects in Session relations.
 * The full binding and persisted mode participate in identity, so even differing
 * rows for the same Account cannot borrow each other's verification. Nothing
 * survives the caller's read and the ordinary derivation remains the authority.
 */
export function createAccountRecipientEnvelopeReadinessReadScope(): AccountRecipientEnvelopeReadinessReadScope {
    const readinessByRow = new Map<string, AccountRecipientEnvelopeReadiness>();
    return (account) => {
        const key = JSON.stringify([
            account.id, account.publicKey, account.encryptionMode,
            account.contentPublicKey === null ? null : Buffer.from(account.contentPublicKey).toString("hex"),
            account.contentPublicKeySig === null ? null : Buffer.from(account.contentPublicKeySig).toString("hex"),
        ]);
        const existing = readinessByRow.get(key);
        if (existing !== undefined) return existing;
        const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
        readinessByRow.set(key, readiness);
        return readiness;
    };
}

/**
 * Projects one Account row onto the question Session key delivery actually
 * asks: can a Session data key be sealed to this Account right now, and if
 * not, is the truthful reason keyless plain use, ordinary setup, or an
 * inconsistent binding that needs repair?
 *
 * Readiness is derived from the canonical Account encryption currentness
 * owner, never from key presence alone, and never adds a status to the
 * Account currentness union. Account status and resource access are checked
 * separately before this projection is disclosed.
 */
export function deriveAccountRecipientEnvelopeReadinessFromRow(
    account: AccountRecipientEnvelopeReadinessRow,
    currentness: AccountEncryptionCurrentnessResult =
        deriveAccountEncryptionCurrentnessFromRow(account),
): AccountRecipientEnvelopeReadiness {
    if (currentness.status === "ready") {
        if (currentness.currentness.encryptionMode === "plain") {
            // A retained binding on a plain Account is not recipient readiness.
            return { status: "unavailable", reason: "plain_account" };
        }
        const {
            contentPublicKey,
            contentPublicKeySignature,
            contentPublicKeyFingerprint,
        } = currentness.currentness;
        if (
            contentPublicKey === null
            || contentPublicKeySignature === null
            || contentPublicKeyFingerprint === null
        ) {
            return {
                status: "unavailable",
                reason: "encryption_inconsistent",
            };
        }
        return {
            status: "available",
            binding: {
                contentPublicKey,
                contentPublicKeySignature,
                contentPublicKeyFingerprint,
            },
        };
    }

    return isAccountContentKeyBindingRecoveryRequired(account, currentness)
        ? { status: "unavailable", reason: "encryption_setup_required" }
        : { status: "unavailable", reason: "encryption_inconsistent" };
}


/** The recipient a Home-written seal may target for one Account right now. */
export type AccountSealRecipient =
    | Readonly<{ kind: "plain" }>
    | Readonly<{ kind: "legacy"; binding: VerifiedAccountContentKeyBinding }>
    | Readonly<{ kind: "other"; recipient: VerifiedOtherResourceRecipientV1 }>
    | Readonly<{ kind: "unavailable"; reason: AccountRecipientEnvelopeUnavailableReason }>;

/**
 * Once an Account writes current formats (or carries a recovery rotation
 * proof) its classical binding is retired: no Home write, and no Home-relayed
 * envelope another writer prepares, may target it.
 */
export function isAccountClassicalSealRetired(
    account: Readonly<{ accountScopedWriteV2At: Date | null; pqRecoveryRotationProofV1: unknown }>,
): boolean {
    return account.accountScopedWriteV2At !== null || account.pqRecoveryRotationProofV1 !== null;
}

/**
 * The one decision for content the Home itself seals to an Account (notices,
 * webhook deliveries, hosted Machine keys). It follows the Account's own write
 * policy: once `accountScopedWriteV2At` is set (PQ upgrade completed, or a
 * recovery rotation committed) the Home seals OTHER to the current signed PQ
 * binding; before that it seals LEGACY to the classical binding, which no
 * rotation proof can then have retired.
 */
export async function readAccountSealRecipientInTx(tx: Tx, accountId: string): Promise<AccountSealRecipient> {
    const account = await tx.account.findUnique({
        where: { id: accountId },
        select: {
            publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
            accountScopedWriteV2At: true, pqRecoveryRotationProofV1: true,
        },
    });
    if (!account) return { kind: "unavailable", reason: "encryption_inconsistent" };
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
    if (readiness.status === "unavailable") {
        return readiness.reason === "plain_account" ? { kind: "plain" } : { kind: "unavailable", reason: readiness.reason };
    }
    if (!isAccountClassicalSealRetired(account)) return { kind: "legacy", binding: readiness.binding };
    if (account.accountScopedWriteV2At === null) return { kind: "unavailable", reason: "encryption_inconsistent" };
    const current = await readCurrentAccountPqBindingInTx(tx, accountId);
    return current
        ? { kind: "other", recipient: projectVerifiedOtherResourceRecipientV1(current.binding) }
        : { kind: "unavailable", reason: "encryption_inconsistent" };
}

/** Legacy envelopes may only be written to Accounts whose classical binding is current. */
export function classicalRecipientEnvelopeWriteFilter() {
    return pqcWriterActivationEnabled
        ? { pqRecoveryRotationProofV1: { equals: getActivePrismaRuntime().DbNull } }
        : {};
}

/**
 * Account-mode conversion must keep its complete recipient set. A protected
 * writer refuses if any of the prepared classical envelopes is now stale.
 */
export async function canWriteClassicalRecipientEnvelopeSetInTx(
    tx: Tx,
    recipientIds: Iterable<string>,
): Promise<boolean> {
    if (!pqcWriterActivationEnabled) return true;
    const values = [...new Set(recipientIds)];
    for (const ids of portableQueryChunks({ values, bindingsPerValue: 1 })) {
        const eligible = await tx.account.count({
            where: { id: { in: [...ids] }, ...classicalRecipientEnvelopeWriteFilter() },
        });
        if (eligible !== ids.length) return false;
    }
    return true;
}

export async function readClassicalRecipientForEnvelopeWriteInTx(
    tx: Tx,
    recipientAccountId: string,
): Promise<AccountRecipientEnvelopeReadiness | null> {
    const recipient = await tx.account.findUnique({
        where: { id: recipientAccountId, ...classicalRecipientEnvelopeWriteFilter() },
        select: { publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    return recipient ? deriveAccountRecipientEnvelopeReadinessFromRow(recipient) : null;
}

export async function readClassicalRecipientsForEnvelopeWriteBatchInTx(
    tx: Tx,
    recipientAccountIds: readonly string[],
): Promise<ReadonlyMap<string, AccountRecipientEnvelopeReadiness>> {
    const result = new Map<string, AccountRecipientEnvelopeReadiness>();
    const uniqueIds = [...new Set(recipientAccountIds)];
    if (uniqueIds.length === 0) return result;
    const filter = classicalRecipientEnvelopeWriteFilter();
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const recipients = await tx.account.findMany({
            where: { id: { in: [...ids] }, ...filter },
            select: { id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
        });
        for (const recipient of recipients) {
            result.set(recipient.id, deriveAccountRecipientEnvelopeReadinessFromRow(recipient));
        }
    }
    return result;
}

export type MachineInstallationRecipientReadiness =
    | Readonly<{ status: "available"; recipient: MachineInstallationRecipientV1; installationXWingPublicKey: Uint8Array }>
    | Readonly<{ status: "unavailable"; reason: "switch_off" | "machine_unavailable" | "installation_unbound" }>;

/**
 * The Machine-installation arm of the recipient owner: a Session or Machine
 * data key may be sealed to a Machine's own installation only while that
 * Machine is current and holds an Account-signed binding of exactly its
 * stored installation keys. Registration verified the signature; a replaced
 * installation clears the binding, so the stored binding is the current one.
 */
export async function readMachineInstallationRecipientInTx(
    tx: Tx,
    input: Readonly<{ machineId: string }>,
): Promise<MachineInstallationRecipientReadiness> {
    if (!pqcWriterActivationEnabled) return { status: "unavailable", reason: "switch_off" };
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: { id: true, accountId: true, revokedAt: true, replacedByMachineId: true,
            installationId: true, installationXWingPublicKey: true, installationBinding: true },
    });
    if (!machine || classifyMachineAvailabilityState(machine) !== "available") {
        return { status: "unavailable", reason: "machine_unavailable" };
    }
    const binding = MachineInstallationBindingV1Schema.safeParse(machine.installationBinding);
    const xWing = machine.installationXWingPublicKey;
    if (!binding.success || !xWing || binding.data.machineId !== machine.id || binding.data.accountId !== machine.accountId
        || binding.data.installationId !== machine.installationId
        || binding.data.installationXWingPk !== encodeCanonicalBase64Url(xWing)) {
        return { status: "unavailable", reason: "installation_unbound" };
    }
    const { homeId, accountId, machineId, installationId } = binding.data;
    return { status: "available", recipient: { homeId, accountId, machineId, installationId },
        installationXWingPublicKey: new Uint8Array(xWing) };
}
