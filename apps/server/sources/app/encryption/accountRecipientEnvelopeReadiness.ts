import {
    deriveAccountEncryptionCurrentnessFromRow,
    isAccountContentKeyBindingRecoveryRequired,
    readAccountResourceRecipientAdmissionsInTx,
    type AccountEncryptionCurrentnessResult,
    type VerifiedAccountContentKeyBinding,
} from "@/app/encryption/accountContentKeyAdmission";

import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import type { AccountRecipientEnvelopeUnavailableReason } from '@happier-dev/protocol/account/encryptionMode';
export type { AccountRecipientEnvelopeUnavailableReason } from '@happier-dev/protocol/account/encryptionMode';

/**
 * Read the signed PQ recipient binding after the caller has admitted the Account
 * for a specific OTHER operation. A receiver verifies it against independent
 * Home, Account and locator pins. Ordinary row projections stay on their
 * existing key-free readiness contract.
 */
export { readAccountPqRecipientEnrollmentInTx } from "@/app/encryption/accountContentKeyAdmission";
export { readMachineInstallationRecipientInTx, type MachineInstallationRecipientReadiness } from "@/app/encryption/accountContentKeyAdmission";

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

/** Recovery rotation retires the classical E2EE recipient key. */
export function isAccountClassicalSealRetired(
    account: Readonly<{ encryptionMode: string | null; pqRecoveryRotationProofV1: unknown }>,
): boolean {
    return account.encryptionMode === "e2ee" && account.pqRecoveryRotationProofV1 !== null;
}

/**
 * The one decision for content the Home itself seals to an Account. An enrolled
 * Account receives OTHER to its current signed PQ binding, also while one of its
 * computers still waits for the new key. An Account that hasn't enrolled receives
 * LEGACY to its classical binding.
 *
 * `untilComputersReady` is for content that the Account's computers use up: a
 * computer that can't open a webhook delivery drops it for good. That content stays
 * LEGACY until `accountScopedWriteV2At` says that every computer has the new key.
 */
export async function readAccountSealRecipientInTx(
    tx: Tx, accountId: string, options?: Readonly<{ untilComputersReady: true }>,
): Promise<AccountSealRecipient> {
    const account = await tx.account.findUnique({
        where: {
            id: accountId,
            OR: [
                { encryptionMode: "plain" },
                { accountScopedWriteV2At: { not: null } },
                classicalRecipientEnvelopeWriteFilter(),
            ],
        },
        select: {
            publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
            accountScopedWriteV2At: true,
        },
    });
    if (!account) return { kind: "unavailable", reason: "encryption_inconsistent" };
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
    if (readiness.status === "unavailable") {
        return readiness.reason === "plain_account" ? { kind: "plain" } : { kind: "unavailable", reason: readiness.reason };
    }
    const switched = account.accountScopedWriteV2At !== null;
    if (options?.untilComputersReady && !switched) return { kind: "legacy", binding: readiness.binding };
    const admission = (await readAccountResourceRecipientAdmissionsInTx(tx, [accountId])).get(accountId);
    if (admission?.status === "available") return { kind: "other", recipient: admission.value.recipient };
    // Without a Home identity nobody can have enrolled, and the reader answers nothing.
    return !switched && (!admission || admission.reason === "encryption_setup_required")
        ? { kind: "legacy", binding: readiness.binding }
        : { kind: "unavailable", reason: "encryption_inconsistent" };
}

/** Legacy envelopes may only be written to Accounts whose classical binding is current. */
function classicalRecipientEnvelopeWriteFilter() {
    return {
        pqRecoveryRotationProofV1: { equals: getActivePrismaRuntime().DbNull },
        pqRecoveryHistoryCapsule: null,
    };
}

/**
 * Account-mode conversion must keep its complete recipient set. A protected
 * writer refuses if any of the prepared classical envelopes is now stale.
 */
export async function canWriteClassicalRecipientEnvelopeSetInTx(
    tx: Tx,
    recipientIds: Iterable<string>,
): Promise<boolean> {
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
): Promise<ReadonlyMap<string, AccountRecipientEnvelopeReadiness & Readonly<{ signingPublicKey: string | null }>>> {
    const result = new Map<string, AccountRecipientEnvelopeReadiness & Readonly<{ signingPublicKey: string | null }>>();
    const uniqueIds = [...new Set(recipientAccountIds)];
    if (uniqueIds.length === 0) return result;
    const filter = classicalRecipientEnvelopeWriteFilter();
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const recipients = await tx.account.findMany({
            where: { id: { in: [...ids] }, ...filter },
            select: { id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
        });
        for (const recipient of recipients) {
            result.set(recipient.id, {
                ...deriveAccountRecipientEnvelopeReadinessFromRow(recipient), signingPublicKey: recipient.publicKey,
            });
        }
    }
    return result;
}
