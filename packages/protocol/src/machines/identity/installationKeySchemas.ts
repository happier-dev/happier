import { exactAnswerPart } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../peer/mediation/strictBase64Url.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SECRET_KEY_BYTES, ED25519_SIGNATURE_BYTES, isValidEd25519PublicKey, verifyEd25519Signature } from '../../crypto/ed25519.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../crypto/accountMlDsa65WireSizes.js';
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
    installationEd25519Pk: canonicalMachineInstallationKeySchema(ED25519_PUBLIC_KEY_BYTES, isValidEd25519PublicKey),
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
    approverSignature: canonicalMachineInstallationKeySchema(ED25519_SIGNATURE_BYTES),
}));
export type MachineInstallationBindingV3 = z.infer<typeof MachineInstallationBindingV3Schema>;

/** What a registered computer keeps and hands to a sealer: signed by the Account, or by a computer the Account signed. */
export const MachineInstallationStoredBindingSchema = exactAnswerPart(lazyZodSchema(() => z.union([
    MachineInstallationBindingV1Schema, MachineInstallationBindingV3Schema,
])));
export type MachineInstallationStoredBinding = z.infer<typeof MachineInstallationStoredBindingSchema>;

/** The installation facts a kept binding signs. */
export function readMachineInstallationBindingPayloadV1(binding: MachineInstallationStoredBinding): MachineInstallationBindingPayloadV1 {
    const { homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk } = binding;
    return { v: 1, homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk };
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

export const MachineInstallationXWingPublicKeySchema = lazyZodSchema(() => z.string().check(z.refine(
    value => decodeCanonicalBase64UrlFixedLength(value, XWING_DRAFT11_PUBLIC_KEY_BYTES) !== null,
    { message: 'Expected the canonical installation X-Wing public key' },
)));

/** What a Home hands out beside a computer's Ed25519 key, for whoever seals to that computer. */
export const MachineInstallationRecipientPublicationV1Schema = lazyZodSchema(() => z.strictObject({
    installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
    installationBinding: z.optional(MachineInstallationStoredBindingSchema),
}));

export const MachineInstallationPublicIdentityV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: z.string().check(z.trim(), z.minLength(1)),
    installationId: z.string().check(z.trim(), z.minLength(1)),
    installationPublicKey: MachineInstallationPublicKeySchema,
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

export const MachineInstallationProofSignatureSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.superRefine((value, ctx) => {
        validateBase64UrlEncodedBytes(value, 'signature', ED25519_SIGNATURE_BYTES, ctx);
    })));

export const MachineInstallationProofV1Schema = lazyZodSchema(() => z.object({
    version: z.literal(1), algorithm: z.literal('ed25519'), signature: MachineInstallationProofSignatureSchema,
}));
export type MachineInstallationProofV1 = z.infer<typeof MachineInstallationProofV1Schema>;

/** Content-safe identity of one installation key, as bound in private content that pins it. */
export function computeMachineInstallationKeyFingerprintV1(installationPublicKey: Uint8Array): string {
    return computeCanonicalDomainSeparatedDigest('happier-machine-installation-key-fingerprint-v1', [installationPublicKey]);
}

/** Both keys of one installation, as every pin names them: the key it signs with and the one that opens what is sealed to it. */
export function computeMachineInstallationKeyFingerprintsV1(keys: Readonly<{
    installationPublicKey: Uint8Array; installationXWingPublicKey: Uint8Array;
}>): Readonly<{ installationKeyFingerprint: string; installationXWingKeyFingerprint: string }> {
    return { installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(keys.installationPublicKey),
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

/** Single canonical installation-proof Ed25519 verification boundary shared by base and extended proof payloads. */
export function verifyMachineInstallationProofBytes(params: Readonly<{
    buildPayloadBytes: () => Uint8Array;
    proof: MachineInstallationProofV1;
    publicKey: string | Uint8Array;
}>): boolean {
    const proof = MachineInstallationProofV1Schema.safeParse(params.proof);
    if (!proof.success) return false;

    let publicKeyBytes: Uint8Array;
    let signatureBytes: Uint8Array;
    try {
        publicKeyBytes = typeof params.publicKey === 'string'
            ? decodeBase64(MachineInstallationPublicKeySchema.parse(params.publicKey), 'base64url')
            : params.publicKey;
        signatureBytes = decodeBase64(proof.data.signature, 'base64url');
    } catch {
        return false;
    }

    if (publicKeyBytes.length !== ED25519_PUBLIC_KEY_BYTES) return false;
    if (signatureBytes.length !== ED25519_SIGNATURE_BYTES) return false;

    try {
        return verifyEd25519Signature(
            params.buildPayloadBytes(),
            signatureBytes,
            publicKeyBytes,
        );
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

export function verifyBasicMachineInstallationProof(params: Readonly<{
    payload: MachineInstallationBasicProofPayloadV1;
    proof: MachineInstallationProofV1;
    publicKey: string | Uint8Array;
}>): boolean {
    return verifyMachineInstallationProofBytes({
        buildPayloadBytes: () => buildBasicMachineInstallationProofPayloadBytes(params.payload),
        proof: params.proof,
        publicKey: params.publicKey,
    });
}
