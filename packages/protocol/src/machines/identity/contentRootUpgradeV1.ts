import { AccountPqCurrentBindingProofSchema } from '../../crypto/accountPqCurrentBinding.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { createAccountKeyProofV1 } from '../../crypto/accountKeyProofV1.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES, signEd25519Message, verifyEd25519Signature } from '../../crypto/ed25519.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../crypto/accountMlDsa65.js';
import { AccountPqEnrollmentV1Schema } from '../../crypto/accountPqEnrollment.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_DRAFT11_CIPHERTEXT_BYTES, XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { SERVER_IDENTITY_ID_PATTERN } from '../../features/payload/capabilities/serverIdentityCapabilities.js';
import { answerReader, exactAnswerPart } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';
import {
    MachineInstallationBindingV1Schema, MachineInstallationPublicFactsV1Schema,
    MachineInstallationKeySelfBindingV1Schema,
    type MachineInstallationBindingV1, type MachineInstallationPublicFactsV1,
} from './machineInstallationBindingV1.js';

const utf8 = new TextEncoder();
const digestBytes = 32;
const capsuleBytes = 1 + XWING_DRAFT11_CIPHERTEXT_BYTES + 16 + 32;

export function decodeMachineContentRootCapsuleV1(encoded: string): Uint8Array | null {
    const bytes = decodeCanonicalBase64UrlFixedLength(encoded, capsuleBytes);
    return bytes?.[0] === ENCRYPTED_DATA_KEY_OTHER_TAG ? bytes : null;
}

function canonicalBytes(byteLength: number) {
    return z.string().check(z.refine(
        (value) => decodeCanonicalBase64UrlFixedLength(value, byteLength) !== null,
        `Expected canonical Base64url for ${byteLength} bytes`,
    ));
}

export const MACHINE_CONTENT_ROOT_UPGRADE_HTTP_PATH_V1 = '/v1/machines/:id/content-root-upgrade';

export function buildMachineContentRootUpgradePathV1(machineId: string): string {
    return MACHINE_CONTENT_ROOT_UPGRADE_HTTP_PATH_V1.replace(':id', encodeURIComponent(machineId));
}

export const MachineContentRootUpgradeRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    homeId: z.string().check(z.regex(SERVER_IDENTITY_ID_PATTERN)),
    accountId: z.string().check(z.minLength(1)),
    machineId: z.string().check(z.minLength(1)),
    installationId: z.string().check(z.minLength(1)),
    installationEd25519Pk: canonicalBytes(ED25519_PUBLIC_KEY_BYTES),
    signInId: z.nullable(z.string().check(z.minLength(1))),
    xwingPk: canonicalBytes(XWING_DRAFT11_PUBLIC_KEY_BYTES),
}));
export type MachineContentRootUpgradeRequestV1 = z.infer<typeof MachineContentRootUpgradeRequestV1Schema>;

export const MachineContentRootUpgradeRequestOperationV1Schema = lazyZodSchema(() => z.strictObject({
    op: z.literal('request'),
    request: MachineContentRootUpgradeRequestV1Schema,
    installationSignature: canonicalBytes(ED25519_SIGNATURE_BYTES),
    /** Shows a waiting computer holds the Account's 0.2 content key. The Home stores it but can't check or make one. */
    accountKeyProof: z.optional(canonicalBytes(digestBytes)),
}));
export type MachineContentRootUpgradeRequestOperationV1 = z.infer<typeof MachineContentRootUpgradeRequestOperationV1Schema>;

export const MachineContentRootUpgradeDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    requestId: canonicalBytes(digestBytes),
    accountXWingPk: canonicalBytes(XWING_DRAFT11_PUBLIC_KEY_BYTES),
    capsuleSha256: canonicalBytes(digestBytes),
}));
export type MachineContentRootUpgradeDeliveryV1 = z.infer<typeof MachineContentRootUpgradeDeliveryV1Schema>;

export const MachineContentRootUpgradeDirectAckV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    requestId: canonicalBytes(digestBytes),
    accountXWingPk: canonicalBytes(XWING_DRAFT11_PUBLIC_KEY_BYTES),
    source: z.enum(['paired', 'local-recovery']),
}));
export type MachineContentRootUpgradeDirectAckV1 = z.infer<typeof MachineContentRootUpgradeDirectAckV1Schema>;

const capsuleSchema = z.string().check(z.refine(
    (value) => decodeMachineContentRootCapsuleV1(value) !== null,
    'Expected a canonical daemon-root BOX capsule',
));

export const MachineContentRootUpgradeSealedDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
    delivery: MachineContentRootUpgradeDeliveryV1Schema,
    deliverySignature: canonicalBytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
    capsule: capsuleSchema,
    /** Shows the sender holds the Account's 0.2 content key, so the root isn't one the Home made up. The Home can't check it. */
    accountKeyProof: canonicalBytes(digestBytes),
}));

export type MachineContentRootUpgradeOperationV1 =
    | MachineContentRootUpgradeRequestOperationV1
    | Readonly<{ op: 'bindInstallation'; binding: MachineInstallationBindingV1 }>
    | Readonly<{ op: 'deliver'; sealed: z.infer<typeof MachineContentRootUpgradeSealedDeliveryV1Schema> }>
    | Readonly<{ op: 'acknowledge'; delivery: MachineContentRootUpgradeDeliveryV1; installationSignature: string }>
    | Readonly<{
        op: 'acknowledge'; request: MachineContentRootUpgradeRequestOperationV1; ack: MachineContentRootUpgradeDirectAckV1;
        installationSignature: string; accountSignature?: string;
    }>;

export const MachineContentRootUpgradeOperationV1Schema: z.ZodMiniType<MachineContentRootUpgradeOperationV1> = lazyZodSchema(() => z.union([
    MachineContentRootUpgradeRequestOperationV1Schema,
    z.strictObject({
        op: z.literal('bindInstallation'),
        binding: MachineInstallationBindingV1Schema,
    }),
    z.strictObject({
        op: z.literal('deliver'),
        sealed: MachineContentRootUpgradeSealedDeliveryV1Schema,
    }),
    z.strictObject({
        op: z.literal('acknowledge'),
        delivery: MachineContentRootUpgradeDeliveryV1Schema,
        installationSignature: canonicalBytes(ED25519_SIGNATURE_BYTES),
    }),
    z.strictObject({
        op: z.literal('acknowledge'),
        request: MachineContentRootUpgradeRequestOperationV1Schema,
        ack: MachineContentRootUpgradeDirectAckV1Schema,
        installationSignature: canonicalBytes(ED25519_SIGNATURE_BYTES),
        accountSignature: z.optional(canonicalBytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES)),
    }),
]));

export const MachineContentRootUpgradeSlotV1Schema = lazyZodSchema(() => z.discriminatedUnion('phase', [
    z.strictObject({ phase: z.literal('pending'), request: exactAnswerPart(MachineContentRootUpgradeRequestOperationV1Schema) }),
    z.strictObject({
        phase: z.literal('delivered'),
        request: exactAnswerPart(MachineContentRootUpgradeRequestOperationV1Schema),
        sealed: exactAnswerPart(MachineContentRootUpgradeSealedDeliveryV1Schema),
    }),
    z.strictObject({
        phase: z.literal('ready'),
        request: exactAnswerPart(MachineContentRootUpgradeRequestOperationV1Schema),
        acknowledgement: exactAnswerPart(z.union([MachineContentRootUpgradeDeliveryV1Schema, MachineContentRootUpgradeDirectAckV1Schema])),
        installationSignature: canonicalBytes(ED25519_SIGNATURE_BYTES),
    }),
]));
export type MachineContentRootUpgradeSlotV1 = z.infer<typeof MachineContentRootUpgradeSlotV1Schema>;

type MachineInstallationBindingCandidateV1 = MachineInstallationPublicFactsV1 & Readonly<{
    installationKeySelfBindingV1: string;
}>;

export type MachineContentRootUpgradeStateV1 = Readonly<{
    enrollment: z.infer<typeof AccountPqCurrentBindingProofSchema>;
    slot: MachineContentRootUpgradeSlotV1 | null;
    installationBindingCandidate?: MachineInstallationBindingCandidateV1;
    signedInstallationBinding?: MachineInstallationBindingV1;
}>;

export const MachineContentRootUpgradeStateV1Schema: z.ZodMiniType<MachineContentRootUpgradeStateV1> = lazyZodSchema(() => z.strictObject({
    enrollment: exactAnswerPart(AccountPqCurrentBindingProofSchema),
    slot: z.nullable(MachineContentRootUpgradeSlotV1Schema),
    installationBindingCandidate: z.optional(exactAnswerPart(z.strictObject({
        ...MachineInstallationPublicFactsV1Schema.shape,
        installationKeySelfBindingV1: MachineInstallationKeySelfBindingV1Schema,
    }))),
    signedInstallationBinding: z.optional(exactAnswerPart(MachineInstallationBindingV1Schema)),
}));

const machineContentRootUpgradeStateAnswer = answerReader(MachineContentRootUpgradeStateV1Schema);

export function readMachineContentRootUpgradeStateV1(value: unknown): MachineContentRootUpgradeStateV1 {
    return machineContentRootUpgradeStateAnswer.parse(value);
}

/** The wire request is also the authenticated context of the daemon-root BOX. */
export function createMachineContentRootContextV1(request: MachineContentRootUpgradeRequestV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput(request));
}

export function computeMachineContentRootRequestIdV1(request: MachineContentRootUpgradeRequestV1): string {
    return encodeCanonicalBase64Url(sha256(createMachineContentRootContextV1(request)));
}

export function computeMachineContentRootCapsuleDigestV1(capsule: Uint8Array): string {
    return encodeCanonicalBase64Url(sha256(capsule));
}

export function createMachineContentRootRequestInputV1(request: MachineContentRootUpgradeRequestV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:machine-content-root-request:v1', request }));
}

export function createMachineContentRootDeliveryInputV1(delivery: MachineContentRootUpgradeDeliveryV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:machine-content-root-delivery:v1', delivery }));
}

export function createMachineContentRootAcknowledgementInputV1(delivery: MachineContentRootUpgradeDeliveryV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:machine-content-root-ack:v1', delivery }));
}

export function createMachineContentRootDirectAcknowledgementInputV1(ack: MachineContentRootUpgradeDirectAckV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:machine-content-root-direct-ack:v1', ack }));
}

export function signMachineContentRootRequestV1(request: MachineContentRootUpgradeRequestV1, installationSecretKey: Uint8Array): string {
    return encodeCanonicalBase64Url(signEd25519Message(createMachineContentRootRequestInputV1(request), installationSecretKey));
}

/** The waiting computer's proof over its exact request. */
export function createMachineContentRootAccountKeyProofV1(request: MachineContentRootUpgradeRequestV1, accountContentKey: Uint8Array): string {
    return createAccountKeyProofV1('happier:machine-content-root-account-key-proof:v1',
        createMachineContentRootRequestInputV1(request), accountContentKey);
}

/** The trusted device's proof over its exact delivery: the request, the Account's X-Wing key and the capsule. */
export function createMachineContentRootDeliveryAccountKeyProofV1(delivery: MachineContentRootUpgradeDeliveryV1, accountContentKey: Uint8Array): string {
    return createAccountKeyProofV1('happier:machine-content-root-delivery-account-key-proof:v1',
        createMachineContentRootDeliveryInputV1(delivery), accountContentKey);
}

export function verifyMachineContentRootRequestV1(
    operation: MachineContentRootUpgradeRequestOperationV1,
    installedPublicKey: Uint8Array,
): boolean {
    const { request } = operation;
    if (installedPublicKey.length !== ED25519_PUBLIC_KEY_BYTES
        || request.installationEd25519Pk !== encodeCanonicalBase64Url(installedPublicKey)) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(operation.installationSignature, ED25519_SIGNATURE_BYTES);
    return signature !== null && verifyEd25519Signature(createMachineContentRootRequestInputV1(request), signature, installedPublicKey);
}
