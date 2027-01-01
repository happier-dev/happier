import { timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ContentPublicKeyFingerprintSchema, computeContentPublicKeyFingerprint as computeProtocolContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { verifyMachineInstallationPredecessorProof, type MachineInstallationProofPayloadV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationPublicKeySchema, MachineInstallationXWingPublicKeySchema, MachineRegistrationProofV1Schema } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { MachineReplacementReasonSchema } from '@happier-dev/protocol/machines/identity/machineReplacement';
import { MachineInstallationBindingV2Schema, MachineInstallationStoredBindingSchema, verifyMachineInstallationBindingV1, type MachineInstallationBindingPayloadV1, type MachineInstallationBindingV2, type MachineInstallationStoredBinding } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineAutomationRunSecretGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { HostedRestrictedRunGrantOriginV2Schema, verifyHostedRestrictedRunGrantOriginV1, type HostedRestrictedRunGrantOriginScopeV1, type RestrictedArmingDelegationContextV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';

type RestrictedMachineProofInput = Readonly<{
    binding: unknown;
    expected: MachineInstallationBindingPayloadV1;
    accountMlDsa65Pk: string;
    run?: Readonly<{
        scope: Pick<HostedRestrictedRunGrantOriginScopeV1, 'automationId' | 'templateVersion' | 'armingGrantId' | 'runId' | 'managedId'>;
        grant: MachineAutomationRunSecretGrantV1 & { originProof: unknown };
    }>;
}>;

/** Verify the exact Restricted installation and, when supplied, its first Run delivery. */
export function verifyRestrictedMachineProof(
    input: RestrictedMachineProofInput & Readonly<{ delegated: RestrictedArmingDelegationContextV1 }>,
): Promise<MachineInstallationBindingV2 | null>;
export function verifyRestrictedMachineProof(
    input: RestrictedMachineProofInput & Readonly<{ delegated?: undefined }>,
): Promise<MachineInstallationStoredBinding | null>;
export async function verifyRestrictedMachineProof(
    input: RestrictedMachineProofInput & Readonly<{ delegated?: RestrictedArmingDelegationContextV1 }>,
): Promise<MachineInstallationStoredBinding | MachineInstallationBindingV2 | null> {
    const { binding, expected, accountMlDsa65Pk, run, delegated } = input;
    const verified = delegated
        ? await verifyMachineInstallationBindingV1({ binding, expected, accountMlDsa65Pk, delegated })
        : await verifyMachineInstallationBindingV1({ binding, expected, accountMlDsa65Pk });
    if (!verified || (delegated && verified.v !== 2)) return null;
    if (!run) return verified;

    const { homeId, accountId, machineId, installationId, installationMlDsa65Pk, installationXWingPk } = expected;
    const { automationId, templateVersion, armingGrantId, runId, managedId } = run.scope;
    const scope = {
        homeId, accountId, machineId, installationId, automationId, templateVersion,
        armingGrantId, runId, automationRunId: runId, managedId,
    };
    const { v, sealedContent, originProof, ...observedScope } = run.grant;
    if (v !== 1 || !isDeepStrictEqual(observedScope, scope)
        || (delegated && !HostedRestrictedRunGrantOriginV2Schema.safeParse(originProof).success)) return null;

    if (!await verifyHostedRestrictedRunGrantOriginV1({
        scope: { ...scope, installationMlDsa65Pk, installationXWingPk },
        sealedContent, proof: originProof, accountMlDsa65Pk, ...(delegated ? { delegated } : {}),
    })) return null;
    return verified;
}

export type VerifiedMachineInstallationIdentity = Readonly<{
    installationId: string;
    /** The Ed25519 key that names a computer from 0.2. Null for one that only Home or a Session's owner creates. */
    installationPublicKey: Uint8Array<ArrayBuffer> | null;
    /** The key every proof of this computer is checked with. */
    installationMlDsa65PublicKey: Uint8Array<ArrayBuffer>;
    installationXWingPublicKey?: Uint8Array<ArrayBuffer>;
    contentPublicKeyFingerprint: string | null;
    replacesMachineId: string | null;
    /** Signed binding of exactly these keys, verified by the registration route. */
    installationBinding?: MachineInstallationStoredBinding | MachineInstallationBindingV2 | null;
    installationKeySelfBindingV1?: Uint8Array<ArrayBuffer>;
}>;

export function computeContentPublicKeyFingerprint(contentPublicKey: Uint8Array): string {
    return computeProtocolContentPublicKeyFingerprint(contentPublicKey);
}

export function normalizeContentPublicKeyFingerprint(value: string | null): string | null {
    if (!value) return null;
    const parsed = ContentPublicKeyFingerprintSchema.safeParse(value.trim());
    return parsed.success ? parsed.data : null;
}

/** For keys whose schema has already checked encoding and length. */
function decodeParsedKey(value: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(decodeBase64(value, "base64url"));
}

/** Project the stored binding only in its admitted shape; readers verify the signature themselves. */
export function readStoredMachineInstallationBinding(value: unknown): Readonly<{ installationBinding?: MachineInstallationStoredBinding }> {
    const parsed = value === null || value === undefined ? null : MachineInstallationStoredBindingSchema.safeParse(value);
    return parsed?.success ? { installationBinding: parsed.data } : {};
}

/** A cold computer's binding may come from the arm that enrolled it instead of a paired device. */
export function readStoredEnrolledInstallationBinding(value: unknown): Readonly<{ installationBinding?: MachineInstallationStoredBinding | MachineInstallationBindingV2 }> {
    const delegated = MachineInstallationBindingV2Schema.safeParse(value);
    return delegated.success ? { installationBinding: delegated.data } : readStoredMachineInstallationBinding(value);
}

/** Project only the public recipient of the installation the caller already admitted. */
export function projectMachineInstallationRecipient(row: Readonly<{
    installationXWingPublicKey?: Uint8Array | null;
    installationBinding?: unknown;
}>) {
    if (!row.installationXWingPublicKey) return undefined;
    return {
        installationXWingPublicKey: encodeBase64(row.installationXWingPublicKey, 'base64url'),
        ...readStoredMachineInstallationBinding(row.installationBinding),
    };
}

/** Project the stored opaque proof after the caller has authorized the own Account read. */
export function projectOwnMachineInstallationKeySelfBinding(
    bytes: Uint8Array | null | undefined,
): Readonly<{ installationKeySelfBindingV1?: string }> {
    return bytes ? { installationKeySelfBindingV1: encodeBase64(bytes) } : {};
}

/**
 * A pairing-signed binding is admitted only for exactly the installation keys
 * this registration proved, under the Account's current ML-DSA-65 key.
 * Returns null when it does not verify; the caller must never install that binding.
 */
export async function verifyMachineInstallationBindingForRegistration(input: Readonly<{
    binding: unknown;
    identity: VerifiedMachineInstallationIdentity | null;
    homeId: string;
    accountId: string;
    machineId: string;
    accountSigningPublicKey: Uint8Array | null;
    delegated?: RestrictedArmingDelegationContextV1;
}>): Promise<MachineInstallationStoredBinding | MachineInstallationBindingV2 | null> {
    const { identity } = input;
    if (!identity?.installationXWingPublicKey || !input.accountSigningPublicKey) return null;
    return await verifyMachineInstallationBindingV1({
        binding: input.binding,
        delegated: input.delegated,
        expected: {
            v: 1,
            homeId: input.homeId,
            accountId: input.accountId,
            machineId: input.machineId,
            installationId: identity.installationId,
            installationMlDsa65Pk: Buffer.from(identity.installationMlDsa65PublicKey).toString('base64url'),
            installationXWingPk: Buffer.from(identity.installationXWingPublicKey).toString('base64url'),
        },
        accountMlDsa65Pk: Buffer.from(input.accountSigningPublicKey).toString('base64url'),
    });
}

/** Recover only an ordinary same-installation registration. A different stored
 * binding can have come from fresh pairing and must survive an older request. */
export function canDiscardStaleMachineRegistrationBinding(input: Readonly<{
    binding: unknown;
    current: Readonly<{
        accountId: string;
        id: string;
        installationId: string | null;
        installationPublicKey: Uint8Array | null;
        installationMlDsa65PublicKey: Uint8Array | null;
        installationXWingPublicKey: Uint8Array | null;
        installationBinding: unknown;
    }>;
    identity: VerifiedMachineInstallationIdentity;
    homeId: string;
}>): boolean {
    const { current, identity } = input;
    const binding = readStoredMachineInstallationBinding(input.binding).installationBinding;
    return !!binding && binding.homeId === input.homeId && binding.accountId === current.accountId && binding.machineId === current.id
        && binding.installationId === identity.installationId
        && binding.installationMlDsa65Pk === Buffer.from(identity.installationMlDsa65PublicKey).toString('base64url')
        && !!identity.installationXWingPublicKey && binding.installationXWingPk === Buffer.from(identity.installationXWingPublicKey).toString('base64url')
        && matchesMachineInstallationIdentity(current, identity)
        && machineInstallationPublicKeysEqual(current.installationXWingPublicKey, identity.installationXWingPublicKey)
        && (current.installationBinding === null || createCanonicalJsonSigningInput(current.installationBinding) === createCanonicalJsonSigningInput(binding));
}

/**
 * The Home's row decides which proof counts, never the request. This installation's row without an ML-DSA-65 key takes
 * the Ed25519 proof that registers one; with that key, only its proof. An installation the row doesn't hold yet
 * proves the key it names.
 */
export function validateMachineInstallationProof(params: Readonly<{
    accountId: string;
    machineId: string;
    /** The stored row of this Machine, or null when there is none. */
    machine: MachineInstallationKeys | null;
    installationId: string | null | undefined;
    /** Left out where no computer from 0.2 can come; an empty or missing registration field is refused. */
    installationPublicKey?: string | null;
    installationMlDsa65PublicKey: string | null | undefined;
    installationXWingPublicKey?: string;
    installationProof: unknown;
    installationKeySelfBindingV1?: Uint8Array<ArrayBuffer>;
    replacesMachineId: string | null | undefined;
    replacementReason: string | null | undefined;
    rePairSignInId?: string;
    contentPublicKeyFingerprint: string | null;
}>): { ok: true; identity: VerifiedMachineInstallationIdentity | null } | { ok: false; reason: string } {
    const hasInstallationInput = Boolean(params.installationId || params.installationPublicKey || params.installationMlDsa65PublicKey || params.installationProof || params.installationXWingPublicKey !== undefined);
    if (!hasInstallationInput) {
        return { ok: true, identity: null };
    }

    const installationId = typeof params.installationId === "string" ? params.installationId.trim() : "";
    if (!installationId || !params.installationMlDsa65PublicKey) {
        return { ok: false, reason: "installation_identity_required" };
    }

    const parsedName = params.installationPublicKey === undefined ? null
        : MachineInstallationPublicKeySchema.safeParse(params.installationPublicKey);
    const parsedSigningKey = MachineInstallationMlDsa65PublicKeySchema.safeParse(params.installationMlDsa65PublicKey);
    if (parsedName?.success === false || !parsedSigningKey.success) {
        return { ok: false, reason: "installation_public_key_invalid" };
    }
    const installationPublicKey = parsedName ? decodeParsedKey(parsedName.data) : null;
    const installationMlDsa65PublicKey = decodeParsedKey(parsedSigningKey.data);

    const parsedRecipient = MachineInstallationXWingPublicKeySchema.safeParse(params.installationXWingPublicKey);
    const recipient = parsedRecipient.success ? decodeParsedKey(parsedRecipient.data) : null;
    if (params.installationXWingPublicKey !== undefined && !recipient) {
        return { ok: false, reason: "installation_xwing_public_key_invalid" };
    }

    const parsedProof = MachineRegistrationProofV1Schema.safeParse(params.installationProof);
    if (!parsedProof.success) {
        return { ok: false, reason: "installation_proof_invalid" };
    }

    const replacesMachineId = typeof params.replacesMachineId === "string" && params.replacesMachineId.trim()
        ? params.replacesMachineId.trim()
        : null;
    const replacementReason = typeof params.replacementReason === "string" && params.replacementReason.trim()
        ? params.replacementReason.trim()
        : null;
    if (replacesMachineId) {
        const parsedReason = MachineReplacementReasonSchema.safeParse(replacementReason);
        if (!parsedReason.success) {
            return { ok: false, reason: "replacement_reason_invalid" };
        }
    }
    const contentPublicKeyFingerprint = normalizeContentPublicKeyFingerprint(params.contentPublicKeyFingerprint);
    if (params.contentPublicKeyFingerprint && !contentPublicKeyFingerprint) {
        return { ok: false, reason: "content_public_key_fingerprint_invalid" };
    }

    const payload: MachineInstallationProofPayloadV1 = {
        version: 1,
        installationId,
        machineId: params.machineId,
        ...(replacesMachineId ? { replacesMachineId } : null),
        ...(replacesMachineId && replacementReason ? { replacementReason } : null),
        ...(contentPublicKeyFingerprint ? { contentPublicKeyFingerprint } : null),
        ...(parsedName ? { installationPublicKey: parsedName.data, installationMlDsa65PublicKey: parsedSigningKey.data } : {}),
        ...(parsedRecipient.success ? { installationXWingPublicKey: parsedRecipient.data } : {}),
        accountId: params.accountId,
        ...(params.rePairSignInId ? { rePairSignInId: params.rePairSignInId } : {}),
    };

    const { machine } = params;
    const proof = parsedProof.data;
    const incumbent = machine && matchesMachineInstallationIdentity(machine, { installationId, installationPublicKey, installationMlDsa65PublicKey })
        ? machine : null;
    const verified = incumbent?.installationPublicKey && !incumbent.installationMlDsa65PublicKey
        ? proof.algorithm === 'ed25519'
            && verifyMachineInstallationPredecessorProof({ payload, proof, publicKey: incumbent.installationPublicKey })
        : proof.algorithm === 'ml-dsa-65'
            && verifyMachineInstallationProof({ payload, proof, publicKey: incumbent?.installationMlDsa65PublicKey ?? installationMlDsa65PublicKey });
    if (!verified) {
        return { ok: false, reason: "installation_proof_invalid" };
    }

    return {
        ok: true,
        identity: {
            installationId,
            installationPublicKey,
            installationMlDsa65PublicKey,
            ...(recipient ? { installationXWingPublicKey: recipient } : {}),
            ...(params.installationKeySelfBindingV1 ? { installationKeySelfBindingV1: params.installationKeySelfBindingV1 } : {}),
            contentPublicKeyFingerprint,
            replacesMachineId,
        },
    };
}

type MachineInstallationKeys = Readonly<{
    installationId?: string | null;
    installationPublicKey?: Uint8Array | null;
    installationMlDsa65PublicKey?: Uint8Array | null;
}>;

/** Whether the row holds this installation. A computer that Home created is named by its ML-DSA-65 key alone. */
export function matchesMachineInstallationIdentity(machine: MachineInstallationKeys, identity: MachineInstallationKeys): boolean {
    if (!identity.installationId || machine.installationId !== identity.installationId) return false;
    return machine.installationPublicKey && identity.installationPublicKey
        ? machineInstallationPublicKeysEqual(machine.installationPublicKey, identity.installationPublicKey)
        : machineInstallationPublicKeysEqual(machine.installationMlDsa65PublicKey, identity.installationMlDsa65PublicKey);
}

export function machineInstallationPublicKeysEqual(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean {
    if (!a || !b) return false;
    if (a.byteLength !== b.byteLength) return false;
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
