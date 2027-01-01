import { exactAnswerPart } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../peer/mediation/strictBase64Url.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SECRET_KEY_BYTES, ED25519_SIGNATURE_BYTES, isValidEd25519PublicKey, verifyEd25519Signature } from '../../crypto/ed25519.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../crypto/accountMlDsa65WireSizes.js';
import { SERVER_IDENTITY_ID_PATTERN } from '../../features/payload/capabilities/serverIdentityCapabilities.js';

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;

export function canonicalMachineInstallationKeySchema(bytes: number, valid?: (decoded: Uint8Array) => boolean) {
    return z.string().check(z.refine(value => {
        const decoded = decodeCanonicalBase64UrlFixedLength(value, bytes);
        return decoded !== null && (valid?.(decoded) ?? true);
    }));
}

export const MachineInstallationIdentifierSchema = lazyZodSchema(() =>
    z.string().check(z.minLength(1), z.maxLength(256), z.refine(value => value.trim() === value)));

export const MachineInstallationPublicFactsV1Schema = lazyZodSchema(() => z.strictObject({
    installationId: MachineInstallationIdentifierSchema,
    installationMlDsa65Pk: canonicalMachineInstallationKeySchema(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
    installationXWingPk: canonicalMachineInstallationKeySchema(XWING_DRAFT11_PUBLIC_KEY_BYTES),
}));
export type MachineInstallationPublicFactsV1 = z.infer<typeof MachineInstallationPublicFactsV1Schema>;

export const MachineInstallationBindingPayloadV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    homeId: z.string().check(z.regex(SERVER_IDENTITY_ID_PATTERN)),
    accountId: MachineInstallationIdentifierSchema,
    machineId: MachineInstallationIdentifierSchema,
    ...MachineInstallationPublicFactsV1Schema.shape,
}));
export type MachineInstallationBindingPayloadV1 = z.infer<typeof MachineInstallationBindingPayloadV1Schema>;

export const MachineInstallationBindingV1Schema = lazyZodSchema(() => z.strictObject({
    ...MachineInstallationBindingPayloadV1Schema.shape,
    accountSignature: canonicalMachineInstallationKeySchema(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
}));
export type MachineInstallationBindingV1 = z.infer<typeof MachineInstallationBindingV1Schema>;

/**
 * One of the Account's paired Full computers signs for a Restricted computer it creates, with its own installation key.
 * `approver` is that computer's own Account-signed binding, so a computer enrolled this way can never sign for another.
 */
export const MachineInstallationBindingV3Schema = lazyZodSchema(() => z.strictObject({
    ...MachineInstallationBindingPayloadV1Schema.shape,
    v: z.literal(3),
    approver: MachineInstallationBindingV1Schema,
    approverSignature: MachineInstallationStatementSignatureSchema,
}));
export type MachineInstallationBindingV3 = z.infer<typeof MachineInstallationBindingV3Schema>;

/** What a registered computer keeps and hands to a sealer: signed by the Account, or by a computer the Account signed. */
export const MachineInstallationStoredBindingSchema = exactAnswerPart(lazyZodSchema(() => z.union([
    MachineInstallationBindingV1Schema, MachineInstallationBindingV3Schema,
])));
export type MachineInstallationStoredBinding = z.infer<typeof MachineInstallationStoredBindingSchema>;

/** The installation facts a kept binding signs. */
export function readMachineInstallationBindingPayloadV1(binding: MachineInstallationStoredBinding): MachineInstallationBindingPayloadV1 {
    const { homeId, accountId, machineId, installationId, installationMlDsa65Pk, installationXWingPk } = binding;
    return { v: 1, homeId, accountId, machineId, installationId, installationMlDsa65Pk, installationXWingPk };
}

export function validateBase64UrlEncodedBytes(
    value: string,
    fieldName: string,
    expectedLength: number,
    ctx: z.core.$RefinementCtx,
    path: ReadonlyArray<string | number> = [],
): void {
    if (!BASE64URL_PATTERN.test(value)) {
        ctx.addIssue({ code: "custom", path: [...path], message: `${fieldName} must use unpadded base64url encoding` });
        return;
    }
    try {
        const bytes = decodeBase64(value, 'base64url');
        if (bytes.length !== expectedLength) {
            ctx.addIssue({ code: "custom", path: [...path], message: `${fieldName} must decode to ${expectedLength} bytes` });
        }
    } catch {
        ctx.addIssue({ code: "custom", path: [...path], message: `${fieldName} must be base64url-encoded key material` });
    }
}

/** The computer's Ed25519 key. It names a computer from 0.2 and signs only that computer's one-time steps. */
export const MachineInstallationPublicKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.superRefine((value, ctx) => {
        validateBase64UrlEncodedBytes(value, 'installationPublicKey', ED25519_PUBLIC_KEY_BYTES, ctx);
        try {
            if (!isValidEd25519PublicKey(decodeBase64(value, 'base64url'))) {
                ctx.addIssue({ code: "custom", message: 'Invalid Ed25519 installation public key' });
            }
        } catch {
            ctx.addIssue({ code: "custom", message: 'Invalid Ed25519 installation public key' });
        }
    })));

/** The key that every proof of a computer is checked with. It never travels in an HTTP header. */
export const MachineInstallationMlDsa65PublicKeySchema = lazyZodSchema(() =>
    canonicalMachineInstallationKeySchema(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES));

export const MachineInstallationXWingPublicKeySchema = lazyZodSchema(() => z.string().check(z.refine(
    value => decodeCanonicalBase64UrlFixedLength(value, XWING_DRAFT11_PUBLIC_KEY_BYTES) !== null,
    { message: 'Expected the canonical installation X-Wing public key' },
)));

/** What a Home hands out beside a computer's signing key, for whoever seals to that computer. */
export const MachineInstallationRecipientPublicationV1Schema = lazyZodSchema(() => z.strictObject({
    installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
    installationBinding: z.optional(MachineInstallationStoredBindingSchema),
}));

export const MachineInstallationPublicIdentityV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: z.string().check(z.trim(), z.minLength(1)),
    installationId: z.string().check(z.trim(), z.minLength(1)),
    installationMlDsa65PublicKey: MachineInstallationMlDsa65PublicKeySchema,
}));
export type MachineInstallationPublicIdentityV1 = Readonly<z.infer<typeof MachineInstallationPublicIdentityV1Schema>>;

export const MachineInstallationIdentityV1Schema = lazyZodSchema(() => z.object({
    version: z.literal(1),
    installationId: z.string().check(z.trim(), z.minLength(1)),
    createdAt: z.number().check(z.int(), z.nonnegative()),
    publicKey: MachineInstallationPublicKeySchema,
    privateKey: z.string().check(z.trim(), z.minLength(1)),
}).check(z.superRefine((identity, ctx) => {
    validateBase64UrlEncodedBytes(identity.privateKey, 'privateKey', ED25519_SECRET_KEY_BYTES, ctx, ['privateKey']);
})));

export type MachineInstallationIdentityV1 = z.infer<typeof MachineInstallationIdentityV1Schema>;

export const MachineInstallationPrivateKeySchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.superRefine((value, ctx) => {
        validateBase64UrlEncodedBytes(value, 'privateKey', ED25519_SECRET_KEY_BYTES, ctx);
    })));

/** An Ed25519 signature, as in the proof below that registers a computer from 0.2. */
export const MachineInstallationProofSignatureSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.superRefine((value, ctx) => {
        validateBase64UrlEncodedBytes(value, 'signature', ED25519_SIGNATURE_BYTES, ctx);
    })));

/** The signature on any statement of a computer. */
export const MachineInstallationStatementSignatureSchema = lazyZodSchema(() =>
    canonicalMachineInstallationKeySchema(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES));

export const MachineInstallationProofV1Schema = lazyZodSchema(() => z.object({
    version: z.literal(1), algorithm: z.literal('ml-dsa-65'), signature: MachineInstallationStatementSignatureSchema,
}));
export type MachineInstallationProofV1 = z.infer<typeof MachineInstallationProofV1Schema>;

/** Registers the ML-DSA-65 key of a computer whose row has none yet, with the Ed25519 key that row names. */
export const MachineInstallationPredecessorProofV1Schema = lazyZodSchema(() => z.object({
    version: z.literal(1), algorithm: z.literal('ed25519'), signature: MachineInstallationProofSignatureSchema,
}));
export type MachineInstallationPredecessorProofV1 = z.infer<typeof MachineInstallationPredecessorProofV1Schema>;

/** What a registration may carry. The Home's row for the computer decides which of the two it checks. */
export const MachineRegistrationProofV1Schema = lazyZodSchema(() => z.discriminatedUnion('algorithm', [
    MachineInstallationProofV1Schema, MachineInstallationPredecessorProofV1Schema,
]));
export type MachineRegistrationProofV1 = z.infer<typeof MachineRegistrationProofV1Schema>;

/** Signs one message with the key derived from a computer's stored 64-byte secret. */
export type SignMachineInstallationMessage = (message: Uint8Array, installationSecretKey: Uint8Array) => Uint8Array;

/** Content-safe identity of one installation key, as bound in private content that pins it. */
export function computeMachineInstallationKeyFingerprintV1(publicKey: Uint8Array): string {
    return computeCanonicalDomainSeparatedDigest('happier-machine-installation-key-fingerprint-v1', [publicKey]);
}

/** Both keys of one installation, as every pin names them: the key it signs with and the one that opens what is sealed to it. */
export function computeMachineInstallationKeyFingerprintsV1(keys: Readonly<{
    installationMlDsa65PublicKey: Uint8Array; installationXWingPublicKey: Uint8Array;
}>): Readonly<{ installationKeyFingerprint: string; installationXWingKeyFingerprint: string }> {
    return { installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(keys.installationMlDsa65PublicKey),
        installationXWingKeyFingerprint: computeMachineInstallationKeyFingerprintV1(keys.installationXWingPublicKey) };
}

export const MachineInstallationKeyFingerprintV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)));

export const MachineInstallationBasicProofPayloadV1Schema = lazyZodSchema(() => z.strictObject({
    version: z.literal(1),
    installationId: z.string().check(z.trim(), z.minLength(1)),
    machineId: z.string().check(z.trim(), z.minLength(1)),
    installationXWingPublicKey: z.optional(MachineInstallationXWingPublicKeySchema),
    accountId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type MachineInstallationBasicProofPayloadV1 = z.infer<typeof MachineInstallationBasicProofPayloadV1Schema>;

/** Checks an Ed25519 signature of a computer: only for its registration from 0.2. */
export function verifyEd25519InstallationSignature(message: Uint8Array, signature: string, publicKey: string | Uint8Array): boolean {
    try {
        const key = typeof publicKey === 'string'
            ? decodeBase64(MachineInstallationPublicKeySchema.parse(publicKey), 'base64url') : publicKey;
        const signatureBytes = decodeCanonicalBase64UrlFixedLength(signature, ED25519_SIGNATURE_BYTES);
        return key.length === ED25519_PUBLIC_KEY_BYTES && signatureBytes !== null && verifyEd25519Signature(message, signatureBytes, key);
    } catch {
        return false;
    }
}

export function buildBasicMachineInstallationProofPayloadBytes(
    payload: MachineInstallationBasicProofPayloadV1,
): Uint8Array {
    const normalized = MachineInstallationBasicProofPayloadV1Schema.parse(payload);
    return new TextEncoder().encode(JSON.stringify({
        version: normalized.version,
        installationId: normalized.installationId,
        machineId: normalized.machineId,
        ...(normalized.installationXWingPublicKey ? { installationXWingPublicKey: normalized.installationXWingPublicKey } : {}),
        ...(normalized.accountId ? { accountId: normalized.accountId } : null),
    }));
}
