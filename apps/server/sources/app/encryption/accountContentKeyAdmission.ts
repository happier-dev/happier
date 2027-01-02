import { completeAccountContentRootUpgradeInTx } from "./completeAccountContentRootUpgrade";
import { accountPqUnenrolledFields, isAccountPqUnenrolledRow } from "./accountPqUnenrolled";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { publishRetainedWorkflowRunReadinessWakesInTx } from "@/app/workflows/workflowRunMachineRouting";
import { createHash, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime } from "@/storage/prisma";

import {
    ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1,
    ACCOUNT_CONTENT_PUBLIC_KEY_BYTES_V1,
    ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1,
} from '@happier-dev/protocol/crypto/accountContentKeyBindingFormatV1';
import { verifyAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { computeContentPublicKeyFingerprint, type ContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import {
    AccountPqEnrollmentBindingV1Schema,
    AccountPqEnrollmentV1Schema,
    computeAccountPqEnrollmentPredecessorInstallationId,
    hasRetainedAccountPqEnrollmentAttestationV1,
    verifyAccountPqEnrollmentV1,
    verifyAccountSigningKeyEnrollmentV1,
    type AccountPqEnrollmentFactsV1,
    type AccountPqEnrollmentV1,
    type AccountPqEnrollmentMutationRequestV1,
    type AccountPqEnrollmentMutationResponseV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { verifyAccountPqCurrentBinding, type AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { AccountRecoveryRotationBindingV1Schema, computeAccountRecoveryHistoryDigestV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
    decodePlainBrokerSigningPublicKeyV1,
    verifyPlainBrokerSigningNominationV1,
    type SignedPlainBrokerSigningNominationV1,
} from '@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1';
import type { ResourceCurrentAccountRecipientV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { AccountRecipientEnvelopeReadiness } from '@happier-dev/protocol/account/encryptionMode';
import { projectVerifiedOtherResourceRecipientV1, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { MachineInstallationBindingV2Schema, MachineInstallationStoredBindingSchema, readMachineInstallationBindingPayloadV1, verifyMachineInstallationBindingV1, type MachineInstallationStoredBinding } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineInstallationRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';

import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import type { Tx } from "@/storage/inTx";
import { LRUTtlMap } from "@/utils/collections/lru";
import { publishAccountEncryptionCurrentnessAfterTx, publishSessionRecipientReadinessAfterTx } from './accountEncryptionCurrentness';
import {
    acquireAccountSessionOwnerMetadataFenceInTx,
    AccountSessionOwnerMetadataFenceAccountNotFoundError,
} from "./accountSessionOwnerMetadataFence";

type AccountContentKeyClient = Tx;

export type VerifiedAccountContentKeyBinding = Readonly<{
    contentPublicKey: Uint8Array<ArrayBuffer>;
    contentPublicKeySignature: Uint8Array<ArrayBuffer>;
    contentPublicKeyFingerprint: ContentPublicKeyFingerprint;
}>;

export type AccountContentKeyAdmissionResult =
    | Readonly<{
        status: "initialized" | "unchanged" | "signature_filled";
        binding: VerifiedAccountContentKeyBinding;
    }>
    | Readonly<{
        status: "account_not_found" | "invalid_binding" | "key_mismatch";
    }>;

export type AccountEncryptionCurrentness = Readonly<{
    encryptionMode: "plain" | "e2ee";
    contentPublicKey: Uint8Array<ArrayBuffer> | null;
    contentPublicKeySignature: Uint8Array<ArrayBuffer> | null;
    contentPublicKeyFingerprint: ContentPublicKeyFingerprint | null;
}>;

export type AccountEncryptionInconsistencyReason =
    | "invalid_encryption_mode"
    | "missing_or_invalid_signing_key"
    | "missing_content_key_binding"
    | "invalid_content_key_binding";

export type AccountEncryptionCurrentnessResult =
    | Readonly<{
        status: "ready";
        currentness: Readonly<AccountEncryptionCurrentness>;
    }>
    | Readonly<{
        status: "inconsistent";
        reason: AccountEncryptionInconsistencyReason;
    }>;

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy;
}

function bytesEqual(
    left: Uint8Array | null,
    right: Uint8Array | null,
): boolean {
    if (left === null || right === null) return left === right;
    if (left.byteLength !== right.byteLength) return false;
    return timingSafeEqual(
        Buffer.from(left.buffer, left.byteOffset, left.byteLength),
        Buffer.from(right.buffer, right.byteOffset, right.byteLength),
    );
}

const HEX_NIBBLE_TABLE = (() => {
    const table = new Int8Array(128);
    table.fill(-1);
    for (let c = 48; c <= 57; c += 1) table[c] = c - 48;       // 0-9
    for (let c = 65; c <= 70; c += 1) table[c] = c - 55;       // A-F
    for (let c = 97; c <= 102; c += 1) table[c] = c - 87;      // a-f
    return table;
})();

function decodeHexInto(
    hex: string,
    target: Uint8Array,
    offset: number,
    byteLength: number,
): boolean {
    if (hex.length !== byteLength * 2) return false;
    for (let i = 0; i < byteLength; i += 1) {
        const c0 = hex.charCodeAt(i * 2);
        const c1 = hex.charCodeAt(i * 2 + 1);
        if ((c0 | c1) > 127) return false;
        const hi = HEX_NIBBLE_TABLE[c0]!;
        const lo = HEX_NIBBLE_TABLE[c1]!;
        if ((hi | lo) < 0) return false;
        target[offset + i] = (hi << 4) | lo;
    }
    return true;
}

function decodeAccountSigningPublicKey(
    publicKeyHex: string | null,
): Uint8Array<ArrayBuffer> | null {
    if (typeof publicKeyHex !== "string") {
        return null;
    }
    const out = new Uint8Array(ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1);
    return decodeHexInto(publicKeyHex, out, 0, ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1) ? out : null;
}

// This cache belongs to the V1 verifier and its fixed signing domain. It holds
// deterministic positive Ed25519 binding verification results for up to 4,096
// concurrent active accounts per replica (matching auth's active-account cache),
// never caches invalid bindings, and keys on the exact fixed-size public bytes.
const VERIFIED_CONTENT_KEY_BINDINGS_V1_MAX_ENTRIES = 4_096;
const verifiedBindingsV1 = new LRUTtlMap<string, ContentPublicKeyFingerprint>({
    maxSize: VERIFIED_CONTENT_KEY_BINDINGS_V1_MAX_ENTRIES,
});

const CONTENT_PUBLIC_KEY_OFFSET = ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1;
const CONTENT_SIGNATURE_OFFSET = CONTENT_PUBLIC_KEY_OFFSET + ACCOUNT_CONTENT_PUBLIC_KEY_BYTES_V1;
const BINDING_KEY_TOTAL_BYTES = CONTENT_SIGNATURE_OFFSET + ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1;
// Synchronous scratch buffer for snapshotting the fixed-size 128-byte tuple into an
// injective 1-byte latin1 cache key without 3x base64 encoding + string concatenation.
const bindingKeyScratch = Buffer.allocUnsafe(BINDING_KEY_TOTAL_BYTES);

function verifySnapshottedBindingInScratch(): VerifiedAccountContentKeyBinding | null {
    const key = bindingKeyScratch.toString('latin1');
    const cachedFingerprint = verifiedBindingsV1.get(key);
    if (cachedFingerprint) {
        return {
            contentPublicKey: copyBytes(bindingKeyScratch.subarray(CONTENT_PUBLIC_KEY_OFFSET, CONTENT_SIGNATURE_OFFSET)),
            contentPublicKeySignature: copyBytes(bindingKeyScratch.subarray(CONTENT_SIGNATURE_OFFSET, BINDING_KEY_TOTAL_BYTES)),
            contentPublicKeyFingerprint: cachedFingerprint,
        };
    }

    const accountSigningPublicKey = copyBytes(bindingKeyScratch.subarray(0, CONTENT_PUBLIC_KEY_OFFSET));
    const contentPublicKey = copyBytes(bindingKeyScratch.subarray(CONTENT_PUBLIC_KEY_OFFSET, CONTENT_SIGNATURE_OFFSET));
    const signature = copyBytes(bindingKeyScratch.subarray(CONTENT_SIGNATURE_OFFSET, BINDING_KEY_TOTAL_BYTES));
    const verified = verifyAccountContentKeyBindingV1({ accountSigningPublicKey, contentPublicKey, signature });
    if (!verified) return null;
    const binding = {
        contentPublicKey: verified.contentPublicKey,
        contentPublicKeySignature: verified.signature,
        contentPublicKeyFingerprint: verified.contentPublicKeyFingerprint,
    };
    verifiedBindingsV1.set(key, binding.contentPublicKeyFingerprint);
    return binding;
}

/**
 * Server-side adapter over the canonical Protocol binding verifier. Protocol
 * owns the binding bytes, key validation, and fingerprint; this module keeps
 * decoding, persistence, initialization, currentness, and `key_mismatch`
 * policy.
 */
export function verifyAccountContentKeyBinding(params: Readonly<{
    accountSigningPublicKey: Uint8Array;
    contentPublicKey: Uint8Array;
    contentPublicKeySignature: Uint8Array;
}>): VerifiedAccountContentKeyBinding | null {
    if (
        params.accountSigningPublicKey.byteLength !== ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1
        || params.contentPublicKey.byteLength !== ACCOUNT_CONTENT_PUBLIC_KEY_BYTES_V1
        || params.contentPublicKeySignature.byteLength !== ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1
    ) return null;

    // Snapshot once into the fixed scratch buffer so the bytes used as the key are the bytes verified.
    bindingKeyScratch.set(params.accountSigningPublicKey, 0);
    bindingKeyScratch.set(params.contentPublicKey, CONTENT_PUBLIC_KEY_OFFSET);
    bindingKeyScratch.set(params.contentPublicKeySignature, CONTENT_SIGNATURE_OFFSET);
    return verifySnapshottedBindingInScratch();
}

export function verifyAccountContentKeyBindingForAccountPublicKey(
    params: Readonly<{
        accountPublicKeyHex: string | null;
        contentPublicKey: Uint8Array;
        contentPublicKeySignature: Uint8Array;
    }>,
): VerifiedAccountContentKeyBinding | null {
    if (
        typeof params.accountPublicKeyHex !== "string"
        || params.contentPublicKey.byteLength !== ACCOUNT_CONTENT_PUBLIC_KEY_BYTES_V1
        || params.contentPublicKeySignature.byteLength !== ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1
    ) {
        return null;
    }
    if (!decodeHexInto(params.accountPublicKeyHex, bindingKeyScratch, 0, ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1)) {
        return null;
    }
    bindingKeyScratch.set(params.contentPublicKey, CONTENT_PUBLIC_KEY_OFFSET);
    bindingKeyScratch.set(params.contentPublicKeySignature, CONTENT_SIGNATURE_OFFSET);
    return verifySnapshottedBindingInScratch();
}

function verifyStoredAccountContentKeyBinding(account: Readonly<{
    publicKey: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
}>): VerifiedAccountContentKeyBinding | null {
    if (
        account.contentPublicKey === null
        || account.contentPublicKeySig === null
    ) {
        return null;
    }
    return verifyAccountContentKeyBindingForAccountPublicKey({
        accountPublicKeyHex: account.publicKey,
        contentPublicKey: account.contentPublicKey,
        contentPublicKeySignature: account.contentPublicKeySig,
    });
}

const accountPqEnrollmentSelect = {
    publicKey: true, status: true, encryptionMode: true, ...accountPqUnenrolledFields,
} as const;

type AccountPqEnrollmentRow = Prisma.AccountGetPayload<{ select: typeof accountPqEnrollmentSelect }>;

// Rotation history retires the initial proof even if the current proof has been lost.
// Test for its presence in SQL so ordinary recipient reads never load the capsule.
function accountPqEnrollmentHistoryFilter(): Prisma.AccountWhereInput[] {
    return [
        { pqRecoveryHistoryCapsule: null },
        { pqRecoveryRotationProofV1: { not: getActivePrismaRuntime().AnyNull } },
    ];
}

// Same budget and rule as `verifiedBindingsV1`: verification is a pure function of
// the exact proof and the admitted Home/Account/locator, so only positive results
// are kept, keyed by a digest of both. A cold E2EE recipient costs about 10 ms of
// synchronous Ed25519 + ML-DSA-65 work; uncached, a Team write repeated it for every
// recipient while holding the Team lock. Each entry keeps the proof (~9 KB).
const verifiedPqCurrentBindings = new LRUTtlMap<string, AccountPqCurrentBindingProof>({
    maxSize: VERIFIED_CONTENT_KEY_BINDINGS_V1_MAX_ENTRIES,
});

async function verifyAccountPqCurrentBindingOnce(
    input: AccountPqCurrentBindingProof,
    expected: Parameters<typeof verifyAccountPqCurrentBinding>[1],
): Promise<AccountPqCurrentBindingProof | null> {
    const key = createHash('sha256')
        .update(JSON.stringify([expected.homeId, expected.accountId, expected.ed25519Pk, input]))
        .digest().toString('latin1');
    const cached = verifiedPqCurrentBindings.get(key);
    if (cached) return cached;
    const proof = await verifyAccountPqCurrentBinding(input, expected);
    if (proof) verifiedPqCurrentBindings.set(key, proof);
    return proof;
}

async function readAccountPqEnrollmentStateInTx(tx: Tx, accountId: string) {
    const account = await tx.account.findUnique({
        where: { id: accountId, OR: accountPqEnrollmentHistoryFilter() },
        select: accountPqEnrollmentSelect,
    });
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    return readAccountPqEnrollmentState({ account, homeId, accountId });
}

async function readAccountPqEnrollmentState({ account, homeId, accountId }: Readonly<{
    account: AccountPqEnrollmentRow | null;
    homeId: string | null;
    accountId: string;
}>) {
    const locator = decodeAccountSigningPublicKey(account?.publicKey ?? null);
    if (!account || !isActiveHomeAccountStatus(account.status) || !homeId || !locator) return null;
    const expected = { homeId, accountId, ed25519Pk: encodeBase64(locator, 'base64url') };
    const { pqSigningPublicKey, xWingContentPublicKey, pqEnrollmentIncumbentSignature,
        pqEnrollmentPossessionSignature, pqEnrollmentPredecessorInstallations } = account;
    if (account.pqRecoveryRotationProofV1 !== null) {
        const stored = AccountRecoveryRotationBindingV1Schema.safeParse(account.pqRecoveryRotationProofV1);
        if (!stored.success || !pqSigningPublicKey || !xWingContentPublicKey) return null;
        const { binding, possessionSignature } = stored.data;
        if (binding.mlDsa65Pk !== encodeBase64(pqSigningPublicKey, 'base64url')
            || binding.xWingDraft11Pk !== encodeBase64(xWingContentPublicKey, 'base64url')) return null;
        const proof = await verifyAccountPqCurrentBindingOnce({ binding, possessionSignature }, expected);
        return proof ? { status: "rotated" as const, expected, proof, mode: account.encryptionMode } : null;
    }
    if (isAccountPqUnenrolledRow(account)) {
        return { status: "unenrolled" as const, expected, mode: account.encryptionMode };
    }
    // A Plain Account holds its signing key without any content key until it turns encryption on.
    if (account.encryptionMode === "plain" && pqSigningPublicKey
        && isAccountPqUnenrolledRow({ ...account, pqSigningPublicKey: null })) {
        return { status: "signing_key_only" as const, expected, mode: account.encryptionMode,
            mlDsa65Pk: encodeBase64(pqSigningPublicKey, 'base64url') };
    }
    if (!pqSigningPublicKey || !xWingContentPublicKey) return null;
    const binding = {
        v: 1 as const, ...expected, predecessorInstallations: pqEnrollmentPredecessorInstallations,
        mlDsa65Pk: encodeBase64(pqSigningPublicKey, 'base64url'),
        xWingDraft11Pk: encodeBase64(xWingContentPublicKey, 'base64url'),
    };
    const signatures = {
        incumbentSignature: pqEnrollmentIncumbentSignature && encodeBase64(pqEnrollmentIncumbentSignature, 'base64url'),
        possessionSignature: pqEnrollmentPossessionSignature && encodeBase64(pqEnrollmentPossessionSignature, 'base64url'),
    };
    const stored = AccountPqEnrollmentV1Schema.safeParse({ binding, ...signatures });
    if (stored.success) return { status: "enrolled" as const, expected, enrollment: stored.data, mode: account.encryptionMode };
    const retained = AccountPqEnrollmentBindingV1Schema.safeParse(binding);
    return retained.success
        ? { status: "incomplete_initial" as const, expected, enrollment: { binding: retained.data, ...signatures }, mode: account.encryptionMode }
        : null;
}

/** Raw pin continuity from a verified classical binding to the same Account's initial hybrid recipient. */
export async function readInitialMachineRecipientPinContinuityInTx(tx: Tx, accountId: string): Promise<Readonly<{
    classical: string;
    hybrid: string;
}> | null> {
    const account = await tx.account.findUnique({
        where: { id: accountId, OR: accountPqEnrollmentHistoryFilter() },
        select: { ...accountPqEnrollmentSelect, contentPublicKey: true, contentPublicKeySig: true },
    });
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const state = await readAccountPqEnrollmentState({ account, homeId, accountId });
    if (!account || state?.status !== "enrolled" || state.mode !== "e2ee") return null;
    const classicalBinding = verifyStoredAccountContentKeyBinding(account);
    if (!classicalBinding) return null;
    const proof = await readAccountPqBindingProof(state);
    if (!proof || proof.binding.v !== 1) return null;
    return {
        classical: classicalBinding.contentPublicKeyFingerprint,
        hybrid: computeContentPublicKeyFingerprint(decodeBase64(proof.binding.xWingDraft11Pk, 'base64url')),
    };
}

/** Return only the exact persisted, signed binding for current recipient and rotation admission. */
export async function readCurrentAccountPqBindingInTx(tx: Tx, accountId: string): Promise<Readonly<{
    binding: AccountPqCurrentBindingProof['binding'];
    proof: AccountPqCurrentBindingProof;
}> | null> {
    const state = await readAccountPqEnrollmentStateInTx(tx, accountId);
    const proof = state?.mode === "e2ee" ? await readAccountPqBindingProof(state) : null;
    return proof ? { binding: proof.binding, proof } : null;
}

/** The signed replacement binding and its sealed history outlive a conversion to Plain, so its person can still read them. */
export async function readRotatedAccountPqBindingProofInTx(tx: Tx, accountId: string): Promise<AccountPqCurrentBindingProof | null> {
    const state = await readAccountPqEnrollmentStateInTx(tx, accountId);
    return state?.status === "rotated" ? state.proof : null;
}

async function readAccountPqBindingProof(state: Awaited<ReturnType<typeof readAccountPqEnrollmentState>>) {
    if (state?.status !== "rotated" && state?.status !== "enrolled") return null;
    return state.status === "rotated" ? state.proof : verifyAccountPqCurrentBindingOnce(state.enrollment, state.expected);
}

export type CurrentAccountResourceRecipient = Readonly<ResourceCurrentAccountRecipientV1 & {
    recipient: VerifiedOtherResourceRecipientV1;
}>;

export type AccountResourceRecipientRefusal = Extract<AccountRecipientEnvelopeReadiness, { status: "unavailable" }>;

export type AccountResourceRecipientAdmission =
    | Readonly<{ status: "available"; value: CurrentAccountResourceRecipient }>
    | AccountResourceRecipientRefusal;

/** Project only the owner proof the admitted installation's recipient needs. */
export async function readInstallationCustodianProofInTx(tx: Tx, custodianAccountId: string) {
    const current = await readCurrentAccountPqBindingInTx(tx, custodianAccountId);
    return current ? { custodianRecipient: { signedXWingRecipient: current.proof, recipientEd25519Pk: current.binding.ed25519Pk } } : {};
}

export function projectResourceBirthRecipientState(admission: AccountResourceRecipientAdmission | undefined) {
    if (admission?.status === "available") return "current" as const;
    return admission?.reason === "encryption_setup_required" ? "predecessor" as const : "unavailable" as const;
}

export async function readCurrentAccountResourceRecipientsInTx(
    tx: Tx, accountIds: readonly string[],
    installationScope?: Pick<MachineInstallationRecipientV1, "accountId" | "machineId" | "installationId">,
): Promise<ReadonlyMap<string, CurrentAccountResourceRecipient>> {
    const admissions = await readAccountResourceRecipientAdmissionsInTx(tx, accountIds, installationScope);
    const recipients = new Map<string, CurrentAccountResourceRecipient>();
    for (const [id, admission] of admissions) {
        if (admission.status === "available") recipients.set(id, admission.value);
    }
    return recipients;
}

/**
 * Account IDs come from a qualified resource audience or the authenticated self/custodian.
 * The installation scope, when needed, comes from the caller's exact Machine admission.
 */
export async function readAccountResourceRecipientAdmissionsInTx(
    tx: Tx, accountIds: readonly string[],
    installationScope?: Pick<MachineInstallationRecipientV1, "accountId" | "machineId" | "installationId">,
): Promise<ReadonlyMap<string, AccountResourceRecipientAdmission>> {
    const recipients = new Map<string, AccountResourceRecipientAdmission>();
    if (!accountIds.length) return recipients;
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    if (!homeId) return recipients;
    for (const ids of portableQueryChunks({ values: [...new Set(accountIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        const accounts = await tx.account.findMany({
            where: { id: { in: [...ids] }, OR: [{ encryptionMode: { not: "e2ee" } }, ...accountPqEnrollmentHistoryFilter()] },
            select: { id: true, ...accountPqEnrollmentSelect },
        });
        for (const id of ids) recipients.set(id, { status: "unavailable", reason: "encryption_inconsistent" });
        for (const account of accounts) {
            if (account.encryptionMode !== "e2ee") {
                recipients.delete(account.id);
                continue;
            }
            const state = await readAccountPqEnrollmentState({ account, homeId, accountId: account.id });
            const proof = await readAccountPqBindingProof(state);
            if (!state || !proof) {
                recipients.set(account.id, { status: "unavailable",
                    reason: state?.status === "unenrolled" ? "encryption_setup_required" : "encryption_inconsistent" });
                continue;
            }
            let installation: ResourceCurrentAccountRecipientV1["installation"] | null = null;
            if (installationScope?.accountId === account.id) {
                const current = await readBoundMachineInstallationRecipientInTx(tx, installationScope.machineId);
                if (current.status === "available" && current.binding
                    && current.recipient.homeId === homeId && current.recipient.accountId === account.id
                    && current.recipient.installationId === installationScope.installationId) {
                    installation = await verifyMachineInstallationBindingV1({ binding: current.binding,
                        expected: readMachineInstallationBindingPayloadV1(current.binding),
                        accountMlDsa65Pk: proof.binding.mlDsa65Pk });
                }
            }
            recipients.set(account.id, { status: "available", value: { signedXWingRecipient: proof,
                recipientEd25519Pk: state.expected.ed25519Pk, recipient: projectVerifiedOtherResourceRecipientV1(proof.binding),
                ...(installation ? { installation } : {}) } });
        }
    }
    return recipients;
}

export type MachineInstallationRecipientReadiness =
    | Readonly<{ status: "available"; recipient: MachineInstallationRecipientV1;
        /** Absent when the custodian has not signed the Machine's keys. */
        binding?: MachineInstallationStoredBinding; installationXWingPublicKey: Uint8Array }>
    | Readonly<{ status: "unavailable"; reason: "machine_unavailable" | "installation_unbound" }>;

/**
 * Machine arm of the recipient owner. Registration verifies the signed binding and replacement clears it.
 * A Full Machine may receive with the key it registered. A Restricted one needs its custodian's signature,
 * except while that Account is plain and has no key to sign with.
 * With `enrolledForRun` the signature may come from the arm that enrolled the Machine for the Run it holds.
 */
export async function readMachineInstallationRecipientInTx(
    tx: Tx,
    input: Readonly<{ machineId: string; enrolledForRun?: true }>,
): Promise<MachineInstallationRecipientReadiness> {
    return readBoundMachineInstallationRecipientInTx(tx, input.machineId, input.enrolledForRun);
}

async function readBoundMachineInstallationRecipientInTx(tx: Tx, machineId: string, enrolledForRun?: true): Promise<MachineInstallationRecipientReadiness> {
    const machine = await tx.machine.findUnique({
        where: { id: machineId },
        select: { id: true, accountId: true, revokedAt: true, replacedByMachineId: true,
            accessClass: true, installationId: true, installationMlDsa65PublicKey: true, installationXWingPublicKey: true, installationBinding: true,
            account: { select: { encryptionMode: true } } },
    });
    if (!machine || classifyMachineAvailabilityState(machine) !== "available") {
        return { status: "unavailable", reason: "machine_unavailable" };
    }
    if (machine.installationBinding === null && (machine.accessClass === "full" || machine.account.encryptionMode === "plain")) {
        const homeId = await readCurrentServerIdentityId(process.env, tx);
        if (!homeId || !machine.installationId || !machine.installationMlDsa65PublicKey || !machine.installationXWingPublicKey) {
            return { status: "unavailable", reason: "installation_unbound" };
        }
        return { status: "available", installationXWingPublicKey: new Uint8Array(machine.installationXWingPublicKey),
            recipient: { homeId, accountId: machine.accountId, machineId, installationId: machine.installationId } };
    }
    const signed = MachineInstallationStoredBindingSchema.safeParse(machine.installationBinding);
    const binding = signed.success || !enrolledForRun ? signed : MachineInstallationBindingV2Schema.safeParse(machine.installationBinding);
    const { installationMlDsa65PublicKey, installationXWingPublicKey } = machine;
    if (!binding.success || !installationMlDsa65PublicKey || !installationXWingPublicKey
        || binding.data.machineId !== machine.id || binding.data.accountId !== machine.accountId
        || binding.data.installationId !== machine.installationId
        || binding.data.installationMlDsa65Pk !== encodeCanonicalBase64Url(installationMlDsa65PublicKey)
        || binding.data.installationXWingPk !== encodeCanonicalBase64Url(installationXWingPublicKey)) {
        return { status: "unavailable", reason: "installation_unbound" };
    }
    const { homeId, accountId, installationId } = binding.data;
    return { status: "available", recipient: { homeId, accountId, machineId, installationId },
        ...(signed.success ? { binding: signed.data } : {}), installationXWingPublicKey: new Uint8Array(installationXWingPublicKey) };
}

/** Verify the target under the conversion's Account fence while source mode is still Plain. */
export async function readAccountPqModeConversionBindingInTx(
    tx: Tx, accountId: string, requested: AccountPqCurrentBindingProof | undefined,
): Promise<AccountPqCurrentBindingProof | null> {
    if (!requested) return null;
    const proof = await readAccountPqBindingProof(await readAccountPqEnrollmentStateInTx(tx, accountId));
    return proof && isDeepStrictEqual(proof, requested) ? proof : null;
}

/** Rotation and exact historical demand share this authenticated capsule read. */
export async function readAccountRecoveryHistoryInTx(
    tx: Tx,
    proof: AccountPqCurrentBindingProof,
): Promise<Uint8Array | null> {
    if (proof.binding.v !== 2) return null;
    const row = await tx.account.findUnique({
        where: { id: proof.binding.accountId },
        select: { pqRecoveryHistoryCapsule: true },
    });
    const capsule = row?.pqRecoveryHistoryCapsule;
    return capsule && proof.binding.historyDigest === computeAccountRecoveryHistoryDigestV1(capsule) ? capsule : null;
}

export async function readAccountPqRecipientEnrollmentInTx(tx: Tx, accountId: string): Promise<AccountPqCurrentBindingProof | null> {
    return (await readCurrentAccountPqBindingInTx(tx, accountId))?.proof ?? null;
}

async function writeAccountPqEnrollmentInTx(tx: Tx, accountId: string, enrollment: AccountPqEnrollmentV1): Promise<void> {
    const { binding, incumbentSignature, possessionSignature } = enrollment;
    await tx.account.update({ where: { id: accountId }, data: {
        pqSigningPublicKey: copyBytes(decodeBase64(binding.mlDsa65Pk, 'base64url')),
        xWingContentPublicKey: copyBytes(decodeBase64(binding.xWingDraft11Pk, 'base64url')),
        pqEnrollmentIncumbentSignature: copyBytes(decodeBase64(incumbentSignature, 'base64url')),
        pqEnrollmentPossessionSignature: copyBytes(decodeBase64(possessionSignature, 'base64url')),
        pqEnrollmentPredecessorInstallations: binding.predecessorInstallations,
    }, select: { id: true } });
}

/** The mode coordinator holds the exclusive Account fence and has consumed the exact fresh-auth proof. */
export async function admitFirstAccountPqEnrollmentForModeConversionInTx(tx: Tx, params: Readonly<{
    accountId: string;
    verifiedAccountPublicKeyHex: string;
    candidate: AccountPqCurrentBindingProof | undefined;
}>): Promise<AccountPqEnrollmentV1 | null> {
    const { accountId, verifiedAccountPublicKeyHex, candidate } = params;
    if (!candidate || candidate.binding.v !== 1) return null;
    const account = await tx.account.findUnique({ where: { id: accountId }, select: {
        ...accountPqEnrollmentSelect, contentPublicKey: true, contentPublicKeySig: true,
        pqRecoveryHistoryCapsule: true, accountScopedWriteV2At: true,
    } });
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const mode = account ? resolveEffectiveAccountEncryptionModeFromAccountRow(account) : null;
    if (!account || !homeId || mode?.status !== "ready" || mode.mode !== "plain"
        || account.pqRecoveryHistoryCapsule !== null || account.accountScopedWriteV2At !== null) return null;
    const state = await readAccountPqEnrollmentState({
        account: { ...account, publicKey: verifiedAccountPublicKeyHex }, homeId, accountId,
    });
    if (state?.status !== "unenrolled" && state?.status !== "signing_key_only") return null;
    // Turning encryption on keeps the signing key this Account already proves itself with.
    if (state.status === "signing_key_only" && candidate.binding.mlDsa65Pk !== state.mlDsa65Pk) return null;
    // The first enrollment of a Plain Account admits no predecessor reader: that needs the full enrollment path.
    const { readMachinePredecessorInstallationsInTx } = await import('@/app/machines/machinePredecessorInstallations');
    if (candidate.binding.predecessorInstallations.length !== 0
        || (await readMachinePredecessorInstallationsInTx(tx, accountId)).length !== 0) return null;
    const enrollment = await verifyAccountPqEnrollmentV1(candidate, state.expected);
    if (!enrollment) return null;
    await writeAccountPqEnrollmentInTx(tx, accountId, enrollment);
    return enrollment;
}

/** Admit the signing key alone for a Plain Account. The caller holds the exclusive Account fence. */
async function admitPlainAccountSigningKeyInTx(
    tx: Tx,
    accountId: string,
    state: NonNullable<Awaited<ReturnType<typeof readAccountPqEnrollmentState>>>,
    request: Extract<AccountPqEnrollmentMutationRequestV1, { operation: "enroll_signing_key" }>,
): Promise<Extract<AccountPqEnrollmentMutationResponseV1, { status: "signing_key_enrolled" }> | Readonly<{ status: "conflict" }>> {
    const { mlDsa65Pk } = request;
    if (state.mode !== "plain" || !await verifyAccountSigningKeyEnrollmentV1(request, state.expected)) return { status: "conflict" };
    if (state.status === "unenrolled") {
        await tx.account.update({ where: { id: accountId },
            data: { pqSigningPublicKey: copyBytes(decodeBase64(mlDsa65Pk, 'base64url')) }, select: { id: true } });
    } else if (state.status !== "signing_key_only" || state.mlDsa65Pk !== mlDsa65Pk) return { status: "conflict" };
    return { status: "signing_key_enrolled", mlDsa65Pk };
}

/** The nomination affects directory discovery. The Broker entry and permission own their signed pins. */
export async function admitPlainBrokerSigningNominationInTx(
    tx: Tx,
    accountId: string,
    nomination: SignedPlainBrokerSigningNominationV1,
): Promise<'published' | 'invalid_proof' | 'account_not_plain' | 'plain_broker_signer_changed'> {
    const { statement } = nomination;
    const proposed = decodePlainBrokerSigningPublicKeyV1(statement.signingPublicKey);
    const previous = statement.expectedPriorSigningPublicKey;
    const expected = previous === null ? null : decodePlainBrokerSigningPublicKeyV1(previous);
    if (accountId !== statement.accountId || !proposed || (previous !== null && !expected)
        || statement.signingPublicKey === previous
        || statement.homeId !== await readCurrentServerIdentityId(process.env, tx)
        || !await verifyPlainBrokerSigningNominationV1(nomination)) return 'invalid_proof';

    const activePlainAccount = { id: accountId, status: 'active', encryptionMode: 'plain' } as const;
    const committed = await tx.account.updateMany({
        where: { ...activePlainAccount, plainBrokerSigningPublicKey: expected && copyBytes(expected) },
        data: { plainBrokerSigningPublicKey: copyBytes(proposed) },
    });
    if (committed.count === 1) return 'published';
    const current = await tx.account.findUnique({
        where: activePlainAccount, select: { plainBrokerSigningPublicKey: true },
    });
    if (!current) return 'account_not_plain';
    return bytesEqual(current.plainBrokerSigningPublicKey, proposed) ? 'published' : 'plain_broker_signer_changed';
}

export async function admitAccountPqEnrollmentInTx(
    tx: Tx,
    accountId: string,
    request: AccountPqEnrollmentMutationRequestV1,
): Promise<AccountPqEnrollmentMutationResponseV1 | Readonly<{ status: "conflict" }> | Readonly<{ status: "encryption_inconsistent" }>> {
    try {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
    } catch (error) {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return { status: "conflict" };
        throw error;
    }
    const state = await readAccountPqEnrollmentStateInTx(tx, accountId);
    if (!state) return { status: "encryption_inconsistent" };
    if (request.operation === "enroll_signing_key") return await admitPlainAccountSigningKeyInTx(tx, accountId, state, request);
    if (state.status === "rotated") {
        return state.mode === "plain" && request.operation === "prepare_pq_enrollment"
            ? { status: "enrolled", enrollment: state.proof } : { status: "conflict" };
    }
    const { expected } = state;
    const admitted = state.status === "enrolled" ? await verifyAccountPqEnrollmentV1(state.enrollment, expected) : null;
    if (state.mode === "plain") {
        // A Plain Account enrolls no content key on its own: that is part of the E2EE conversion that
        // admits it. Prepare still reports the facts that conversion will pin.
        if (request.operation !== "prepare_pq_enrollment") return { status: "conflict" };
        if (admitted) return { status: "enrolled", enrollment: admitted };
        if (state.status !== "unenrolled" && state.status !== "signing_key_only") return { status: "conflict" };
    }
    if (admitted) {
        if (request.operation === "enroll_pq") {
            const { binding } = admitted;
            if (request.mlDsa65Pk !== binding.mlDsa65Pk || request.xWingDraft11Pk !== binding.xWingDraft11Pk) {
                return { status: "encryption_inconsistent" };
            }
            if (!await verifyAccountPqEnrollmentV1({ binding, incumbentSignature: request.incumbentSignature,
                    possessionSignature: request.possessionSignature }, expected)) return { status: "conflict" };
        }
        return { status: "enrolled", enrollment: admitted };
    }
    const retained = state.status === "unenrolled" || state.status === "signing_key_only" ? null : state.enrollment;
    let predecessorInstallations: AccountPqEnrollmentFactsV1["predecessorInstallations"];
    if (retained) {
        if (!await hasRetainedAccountPqEnrollmentAttestationV1(retained)) return { status: "encryption_inconsistent" };
        predecessorInstallations = retained.binding.predecessorInstallations;
    } else {
        const { readMachinePredecessorInstallationsInTx } = await import('@/app/machines/machinePredecessorInstallations');
        const cohort = await readMachinePredecessorInstallationsInTx(tx, accountId);
        predecessorInstallations = [...new Set(cohort.map(({ machineId, installationPublicKey }) =>
            computeAccountPqEnrollmentPredecessorInstallationId(machineId, installationPublicKey)))].sort();
    }
    const facts: AccountPqEnrollmentFactsV1 = { ...expected, predecessorInstallations };
    if (request.operation === "prepare_pq_enrollment") {
        return { status: "ready", ...facts, ...(state.status === "signing_key_only" ? { mlDsa65Pk: state.mlDsa65Pk } : {}) };
    }
    const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
    if (retained && (retained.binding.mlDsa65Pk !== mlDsa65Pk || retained.binding.xWingDraft11Pk !== xWingDraft11Pk)) {
        return { status: "encryption_inconsistent" };
    }
    const enrollment = await verifyAccountPqEnrollmentV1({
        binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature,
    }, expected);
    if (!enrollment) return { status: "conflict" };
    await writeAccountPqEnrollmentInTx(tx, accountId, enrollment);
    publishSessionRecipientReadinessAfterTx(tx, accountId);
    const cursor = await markAccountChanged(tx, { accountId, kind: "account", entityId: "self", hint: { pqEnrollmentAvailable: true } });
    const completed = await completeAccountContentRootUpgradeInTx(tx, accountId, enrollment);
    if (!completed) await publishAccountEncryptionCurrentnessAfterTx(tx, accountId);
    await publishRetainedWorkflowRunReadinessWakesInTx(tx, { accountId, cursor });
    return { status: "enrolled", enrollment };
}

export async function admitAccountContentKey(
    client: AccountContentKeyClient,
    params: Readonly<{
        accountId: string;
        contentPublicKey: Uint8Array;
        contentPublicKeySignature: Uint8Array;
    }>,
): Promise<AccountContentKeyAdmissionResult> {
    const readAccount = async () => await client.account.findUnique({
        where: { id: params.accountId },
        select: {
            publicKey: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
            // The signing key alone says nothing about content keys: a Plain Account can hold just that.
            xWingContentPublicKey: true,
        },
    });
    const readStoredBinding = (
        current: NonNullable<Awaited<ReturnType<typeof readAccount>>>,
    ): AccountContentKeyAdmissionResult => {
        if (current.contentPublicKey === null || current.contentPublicKeySig === null) return { status: "invalid_binding" };
        if (!bytesEqual(current.contentPublicKey, params.contentPublicKey)) return { status: "key_mismatch" };
        const storedBinding = verifyStoredAccountContentKeyBinding(current);
        return storedBinding ? { status: "unchanged", binding: storedBinding } : { status: "invalid_binding" };
    };
    let account = await readAccount();
    if (!account) return { status: "account_not_found" };
    // An enrolled rejoin projects the stored predecessor binding without
    // giving the request's Ed25519 attestation authority to repair it.
    if (account.xWingContentPublicKey !== null) return readStoredBinding(account);

    let binding = verifyAccountContentKeyBindingForAccountPublicKey({
        accountPublicKeyHex: account.publicKey,
        contentPublicKey: params.contentPublicKey,
        contentPublicKeySignature: params.contentPublicKeySignature,
    });
    if (!binding) return { status: "invalid_binding" };

    // A complete stored binding is a read-only rejoin, linearized at the
    // Account read. It neither initializes keys nor publishes currentness.
    if (account.contentPublicKey !== null && account.contentPublicKeySig !== null) {
        return readStoredBinding(account);
    }

    try {
        await acquireAccountSessionOwnerMetadataFenceInTx(client, params.accountId, "exclusive");
    } catch (error) {
        if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) {
            return { status: "account_not_found" };
        }
        throw error;
    }
    // A key/mode writer may have committed while admission waited. Mutation
    // always decides from the newly fenced Account, never the optimistic read.
    account = await readAccount();
    if (!account) return { status: "account_not_found" };
    if (account.xWingContentPublicKey !== null) return readStoredBinding(account);
    binding = verifyAccountContentKeyBindingForAccountPublicKey({
        accountPublicKeyHex: account.publicKey,
        contentPublicKey: params.contentPublicKey,
        contentPublicKeySignature: params.contentPublicKeySignature,
    });
    if (!binding) return { status: "invalid_binding" };

    for (let attempt = 0; attempt < 2; attempt += 1) {
        if (account.xWingContentPublicKey !== null) return readStoredBinding(account);
        if (account.contentPublicKey === null) {
            const initialized = await client.account.updateMany({
                where: {
                    id: params.accountId,
                    contentPublicKey: null,
                },
                data: {
                    contentPublicKey: binding.contentPublicKey,
                    contentPublicKeySig:
                        binding.contentPublicKeySignature,
                },
            });
            if (initialized.count === 1) {
                await publishAccountEncryptionCurrentnessAfterTx(client, params.accountId);
                return { status: "initialized", binding };
            }
        } else if (!bytesEqual(
            account.contentPublicKey,
            binding.contentPublicKey,
        )) {
            return { status: "key_mismatch" };
        } else if (account.contentPublicKeySig === null) {
            const filled = await client.account.updateMany({
                where: {
                    id: params.accountId,
                    contentPublicKey: binding.contentPublicKey,
                    contentPublicKeySig: null,
                },
                data: {
                    contentPublicKeySig:
                        binding.contentPublicKeySignature,
                },
            });
            if (filled.count === 1) {
                await publishAccountEncryptionCurrentnessAfterTx(client, params.accountId);
                return { status: "signature_filled", binding };
            }
        } else {
            const storedBinding =
                verifyStoredAccountContentKeyBinding(account);
            return storedBinding
                ? { status: "unchanged", binding: storedBinding }
                : { status: "invalid_binding" };
        }

        account = await readAccount();
        if (!account) return { status: "account_not_found" };
    }
    if (!bytesEqual(
        account.contentPublicKey,
        binding.contentPublicKey,
    )) {
        return { status: "key_mismatch" };
    }
    const storedBinding = verifyStoredAccountContentKeyBinding(account);
    return storedBinding
        ? { status: "unchanged", binding: storedBinding }
        : { status: "invalid_binding" };
}

export function deriveAccountEncryptionCurrentnessFromRow(
    account: Readonly<{
        publicKey: string | null;
        encryptionMode: string | null;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
    }>,
): AccountEncryptionCurrentnessResult {
    const mode =
        resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (mode.status === "inconsistent") {
        return mode;
    }
    const contentPublicKey = account.contentPublicKey
        ? copyBytes(account.contentPublicKey)
        : null;
    const contentPublicKeySignature = account.contentPublicKeySig
        ? copyBytes(account.contentPublicKeySig)
        : null;
    const verifiedBinding =
        contentPublicKey && contentPublicKeySignature
            ? verifyAccountContentKeyBindingForAccountPublicKey({
                accountPublicKeyHex: account.publicKey,
                contentPublicKey,
                contentPublicKeySignature,
            })
            : null;

    if (mode.mode === "e2ee") {
        if (!verifiedBinding && !decodeAccountSigningPublicKey(account.publicKey)) {
            return {
                status: "inconsistent",
                reason: "missing_or_invalid_signing_key",
            };
        }
        if (
            contentPublicKey === null
            || contentPublicKeySignature === null
        ) {
            return {
                status: "inconsistent",
                reason: "missing_content_key_binding",
            };
        }
        if (!verifiedBinding) {
            return {
                status: "inconsistent",
                reason: "invalid_content_key_binding",
            };
        }
    }

    return {
        status: "ready",
        currentness: {
            encryptionMode: mode.mode,
            contentPublicKey,
            contentPublicKeySignature,
            contentPublicKeyFingerprint:
                verifiedBinding?.contentPublicKeyFingerprint ?? null,
        },
    };
}

/**
 * The only E2EE inconsistency that an ordinary verified Secret Key login can
 * repair is a valid signing anchor with both content-key binding fields absent.
 * Every other inconsistency remains fail-closed and must not be advertised as
 * a recovery path.
 */
export function isAccountContentKeyBindingRecoveryRequired(
    account: Readonly<{
        publicKey: string | null;
        encryptionMode: string | null;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
    }>,
    currentness: AccountEncryptionCurrentnessResult =
        deriveAccountEncryptionCurrentnessFromRow(account),
): boolean {
    return account.encryptionMode === "e2ee"
        && account.contentPublicKey === null
        && account.contentPublicKeySig === null
        && currentness.status === "inconsistent"
        && currentness.reason === "missing_content_key_binding";
}
