import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import {
    ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES,
    ACCOUNT_ML_DSA_65_SIGNATURE_BYTES,
    deriveAccountMlDsa65PublicKey,
    signAccountMlDsa65,
    verifyAccountMlDsa65,
} from '../../crypto/accountMlDsa65.js';
import { encodeCanonicalLengthDelimited } from '../../crypto/canonicalDigest.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES, signEd25519Message, verifyEd25519Signature } from '../../crypto/ed25519.js';
import { deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import {
    HostedRestrictedRunGrantOriginScopeV1Schema,
    HostedRestrictedRunGrantOriginV2Schema,
    signRestrictedArmingDelegateProofV2,
    verifyRestrictedArmingDelegateProofV2,
    type HostedRestrictedRunGrantOriginScopeV1,
    type RestrictedArmingDelegationContextV1,
    type RestrictedArmingDelegateSigningInputV2,
} from '../../deployments/machineSecretGrantV1.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';
import {
    canonicalMachineInstallationKeySchema,
    computeMachineInstallationKeyFingerprintV1,
    MachineInstallationBindingPayloadV1Schema,
    MachineInstallationBindingV1Schema,
    MachineInstallationBindingV3Schema,
    MachineInstallationStoredBindingSchema,
    readMachineInstallationBindingPayloadV1,
    MachineInstallationIdentifierSchema,
    MachineInstallationPublicFactsV1Schema,
    MachineInstallationXWingPublicKeySchema,
    type MachineInstallationBindingPayloadV1,
    type MachineInstallationBindingV1,
    type MachineInstallationBindingV3,
    type MachineInstallationStoredBinding,
} from './installationKeySchemas.js';

export {
    MachineInstallationBindingPayloadV1Schema, MachineInstallationBindingV1Schema, MachineInstallationPublicFactsV1Schema,
    MachineInstallationBindingV3Schema, MachineInstallationStoredBindingSchema, readMachineInstallationBindingPayloadV1,
    type MachineInstallationBindingPayloadV1, type MachineInstallationBindingV1, type MachineInstallationBindingV3,
    type MachineInstallationStoredBinding,
};
export type { MachineInstallationPublicFactsV1 } from './installationKeySchemas.js';

const selfBindingPurpose = 'machine-installation-key-binding';

export const MachineInstallationKeySelfBindingV1Schema = lazyZodSchema(() => z.string().check(z.refine(
    value => readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG,
)));

/** Use the requester's admitted Home and Account and the exact installation receiving the seal. */
export type MachineInstallationKeySelfBindingTargetV1 = Readonly<{
    homeId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    installationPublicKey: Uint8Array;
    installationXWingPublicKey?: Uint8Array;
}>;

function installationKeySelfBindingDigestV1(
    target: MachineInstallationKeySelfBindingTargetV1,
    recipient: Uint8Array | undefined,
    restricted?: true,
): Uint8Array {
    return sha256(encodeCanonicalLengthDelimited([
        restricted ? 'happier:restricted-machine-installation-key-binding' : 'happier:machine-installation-key-binding',
        recipient ? '2' : '1', target.homeId, target.accountId, target.machineId, target.installationId, target.installationPublicKey,
        ...(recipient ? [recipient] : []),
    ]));
}

export function sealMachineInstallationKeySelfBindingV1(input: Readonly<{
    target: MachineInstallationKeySelfBindingTargetV1;
    contentRoot: Uint8Array;
    randomBytes(length: number): Uint8Array;
    /** The computer never receives this person's sign-in. */
    restricted?: true;
}>): string {
    return encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: selfBindingPurpose,
        contentRoot: input.contentRoot,
        dataKey: installationKeySelfBindingDigestV1(input.target, input.target.installationXWingPublicKey, input.restricted),
        randomBytes: input.randomBytes }));
}

export function verifyMachineInstallationKeySelfBindingV1(input: Readonly<{
    binding: unknown;
    expected: MachineInstallationKeySelfBindingTargetV1;
    contentRoot: Uint8Array;
    /** For work made for this computer. What only a Full computer may receive must leave this out. */
    acceptRestricted?: true;
}>): boolean {
    const binding = MachineInstallationKeySelfBindingV1Schema.safeParse(input.binding);
    if (!binding.success) return false;
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(binding.data);
    if (!envelope) return false;
    const digest = openEncryptedDataKeyEnvelopeV1({ envelope, purpose: selfBindingPurpose, contentRoot: input.contentRoot });
    if (!digest) return false;
    const recipient = input.expected.installationXWingPublicKey;
    if (recipient && (equalBytes(digest, installationKeySelfBindingDigestV1(input.expected, recipient))
        || input.acceptRestricted && equalBytes(digest, installationKeySelfBindingDigestV1(input.expected, recipient, true)))) return true;
    // The older digest authenticates the signing identity only.
    return recipient === undefined && equalBytes(digest, installationKeySelfBindingDigestV1(input.expected, undefined));
}

/**
 * The executor pin of the Account's own Full Machine, which may receive the person's sign-in: the published key when
 * the binding sealed by the Account content root names it, null when no such binding exists or it names a Restricted one.
 * The Machine's own content cannot confirm the key, because the Home delivers that content's key as well.
 */
export function readOwnMachineExecutorKeyPinV1(input: Readonly<{
    homeId: string;
    accountId: string;
    contentRoot: Uint8Array;
    machine: Readonly<{ id: string; installationId?: string | null; installationPublicKey?: unknown;
        installationXWingPublicKey?: unknown; installationKeySelfBindingV1?: unknown }>;
}>): Readonly<{ machineId: string; installationKeyFingerprint: string; installationXWingPublicKey?: string }> | null {
    const { machine } = input;
    if (!machine.installationId || typeof machine.installationPublicKey !== 'string') return null;
    const installationPublicKey = decodeBase64(machine.installationPublicKey, 'base64');
    const xWing = MachineInstallationXWingPublicKeySchema.safeParse(machine.installationXWingPublicKey);
    const expected = { homeId: input.homeId, accountId: input.accountId, machineId: machine.id,
        installationId: machine.installationId, installationPublicKey };
    const names = (installationXWingPublicKey?: Uint8Array) => verifyMachineInstallationKeySelfBindingV1({
        binding: machine.installationKeySelfBindingV1, contentRoot: input.contentRoot,
        expected: { ...expected, ...(installationXWingPublicKey ? { installationXWingPublicKey } : {}) } });
    const pin = { machineId: machine.id, installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installationPublicKey) };
    return xWing.success && names(decodeBase64(xWing.data, 'base64url')) ? { ...pin, installationXWingPublicKey: xWing.data }
        : names() ? pin : null;
}

/** The key that receives work for the Account's own Machine, Full or Restricted, only when the Account content root sealed exactly it. */
export function readOwnMachineRecipientV1(input: Parameters<typeof readOwnMachineExecutorKeyPinV1>[0]):
    Readonly<{ machineId: string; installationId: string; installationPublicKey: string; installationXWingPublicKey: string }> | null {
    const { machine } = input;
    const xWing = MachineInstallationXWingPublicKeySchema.safeParse(machine.installationXWingPublicKey);
    if (!machine.installationId || typeof machine.installationPublicKey !== 'string' || !xWing.success) return null;
    return verifyMachineInstallationKeySelfBindingV1({ binding: machine.installationKeySelfBindingV1, contentRoot: input.contentRoot, acceptRestricted: true,
        expected: { homeId: input.homeId, accountId: input.accountId, machineId: machine.id, installationId: machine.installationId,
            installationPublicKey: decodeBase64(machine.installationPublicKey, 'base64'),
            installationXWingPublicKey: decodeBase64(xWing.data, 'base64url') } })
        ? { machineId: machine.id, installationId: machine.installationId,
            // Machine rows retain the incumbent padded-base64 spelling, while installation sealers use this canonical identity spelling.
            installationPublicKey: encodeBase64(decodeBase64(machine.installationPublicKey, 'base64'), 'base64url'),
            installationXWingPublicKey: xWing.data } : null;
}

/**
 * Account-signed binding of one Machine installation's keys.
 *
 * A recovery-key holder approving a terminal pairing signs the installation
 * facts it read from the pairing transcript. Every party that later seals to
 * the installation verifies the binding against the Account ML-DSA-65 key from
 * its own trusted scope, so a Home cannot substitute its own receiving key.
 * The binding is stored beside the installation keys on the Machine row; a
 * replaced installation no longer matches it and is refused.
 */
const utf8 = new TextEncoder();
const SHA256_BYTES = 32;

export const MachineInstallationBindingV2Schema = lazyZodSchema(() => z.strictObject({
    ...MachineInstallationBindingPayloadV1Schema.shape,
    ...HostedRestrictedRunGrantOriginV2Schema.shape,
}));
export type MachineInstallationBindingV2 = z.infer<typeof MachineInstallationBindingV2Schema>;

export function createMachineInstallationBindingSigningInputV1(binding: MachineInstallationBindingPayloadV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:machine-installation-binding:v1', binding }));
}

/**
 * Sign from the recovery key. Returns null when that key's signing key is not
 * the enrolled Account key the caller verified, so a stale recovery key never
 * produces a binding no verifier accepts.
 */
export async function signMachineInstallationBindingV1(input: Readonly<{
    payload: MachineInstallationBindingPayloadV1;
    recoverySecret: Uint8Array;
    /** The Account's verified current ML-DSA-65 key (canonical base64url). */
    accountMlDsa65Pk: string;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<MachineInstallationBindingV1 | null> {
    const payload = MachineInstallationBindingPayloadV1Schema.parse(input.payload);
    if (input.recoverySecret.length !== SHA256_BYTES) return null;
    const seed = deriveAccountSigningSeedV2(input.recoverySecret);
    try {
        if (encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(seed)) !== input.accountMlDsa65Pk) return null;
        const signature = await signAccountMlDsa65(createMachineInstallationBindingSigningInputV1(payload), seed, input.randomBytes);
        return { ...payload, accountSignature: encodeCanonicalBase64Url(signature) };
    } finally {
        seed.fill(0);
    }
}

function restrictedInstallationPayload(scope: HostedRestrictedRunGrantOriginScopeV1): MachineInstallationBindingPayloadV1 {
    const { homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk } = scope;
    return { v: 1, homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk };
}

export async function signMachineInstallationBindingV2(input: RestrictedArmingDelegateSigningInputV2 & Readonly<{
    scope: HostedRestrictedRunGrantOriginScopeV1;
}>): Promise<MachineInstallationBindingV2 | null> {
    const scope = HostedRestrictedRunGrantOriginScopeV1Schema.parse(input.scope);
    const payload = restrictedInstallationPayload(scope);
    const proof = await signRestrictedArmingDelegateProofV2(input, scope, createMachineInstallationBindingSigningInputV1(payload));
    return proof && { ...payload, ...proof };
}

function createApprovedInstallationSigningInputV3(binding: MachineInstallationBindingPayloadV1, approver: MachineInstallationBindingV1): Uint8Array {
    return utf8.encode(createCanonicalJsonSigningInput({ domain: 'happier:machine-installation-binding:v3', binding, approver }));
}

/** Sign for a Restricted computer this Full computer creates, with this computer's own installation key. */
export function signMachineInstallationBindingV3(input: Readonly<{
    payload: MachineInstallationBindingPayloadV1;
    approver: MachineInstallationBindingV1;
    approverEd25519SecretKey: Uint8Array;
}>): MachineInstallationBindingV3 {
    const { v: _version, ...facts } = MachineInstallationBindingPayloadV1Schema.parse(input.payload);
    const signature = signEd25519Message(createApprovedInstallationSigningInputV3({ v: 1, ...facts }, input.approver), input.approverEd25519SecretKey);
    return { v: 3, ...facts, approver: input.approver, approverSignature: encodeCanonicalBase64Url(signature) };
}

/**
 * The arm and placement one delegated binding was signed for, read from the binding itself. The delegation in it
 * carries the Account's signature and the delegate signed this exact scope, so another Run or allocation fails.
 */
export function readMachineInstallationDelegationContextV1(binding: unknown,
    run: Readonly<{ runId: string; managedId: string }>): RestrictedArmingDelegationContextV1 | undefined {
    const parsed = MachineInstallationBindingV2Schema.safeParse(binding);
    if (!parsed.success) return undefined;
    const { delegation, homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk } = parsed.data;
    const { mlDsa65Pk: _delegateKey, ...delegate } = delegation.delegate;
    return { currentArm: { ...delegation, armingDelegation: delegation }, presetId: delegation.presetId, delegate,
        scope: { homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk,
            automationId: delegation.automationId, templateVersion: delegation.templateVersion, armingGrantId: delegation.armingGrantId,
            runId: run.runId, automationRunId: run.runId, managedId: run.managedId } };
}

type InstallationVerification = Readonly<{
    binding: unknown;
    expected: MachineInstallationBindingPayloadV1;
    accountMlDsa65Pk: string;
}>;

/**
 * Verify a binding against the current installation facts and the Account
 * signing key. `accountMlDsa65Pk` must come from the verifier's trusted scope
 * (its verified Account post-quantum binding), never from the Machine row.
 */
export function verifyMachineInstallationBindingV1(
    input: InstallationVerification & Readonly<{ delegated?: undefined }>,
): Promise<MachineInstallationStoredBinding | null>;
export function verifyMachineInstallationBindingV1(
    input: InstallationVerification & Readonly<{ delegated?: RestrictedArmingDelegationContextV1 }>,
): Promise<MachineInstallationStoredBinding | MachineInstallationBindingV2 | null>;
export async function verifyMachineInstallationBindingV1(
    input: InstallationVerification & Readonly<{ delegated?: RestrictedArmingDelegationContextV1 }>,
): Promise<MachineInstallationStoredBinding | MachineInstallationBindingV2 | null> {
    const expected = MachineInstallationBindingPayloadV1Schema.safeParse(input.expected);
    if (!expected.success) return null;
    const expectedPayload = createCanonicalJsonSigningInput(expected.data);
    if (input.delegated) {
        const delegated = MachineInstallationBindingV2Schema.safeParse(input.binding);
        if (delegated.success) {
            const { v, delegation, delegateSignature, ...facts } = delegated.data;
            if (createCanonicalJsonSigningInput({ v: 1, ...facts }) !== expectedPayload
                || createCanonicalJsonSigningInput(restrictedInstallationPayload(input.delegated.scope)) !== expectedPayload) return null;
            return await verifyRestrictedArmingDelegateProofV2({
                proof: { v, delegation, delegateSignature }, context: input.delegated,
                accountMlDsa65Pk: input.accountMlDsa65Pk, message: createMachineInstallationBindingSigningInputV1(expected.data),
            }) ? delegated.data : null;
        }
    }
    const parsed = MachineInstallationStoredBindingSchema.safeParse(input.binding);
    if (!parsed.success) return null;
    const binding = parsed.data;
    const payload = readMachineInstallationBindingPayloadV1(binding);
    if (createCanonicalJsonSigningInput(payload) !== expectedPayload) return null;
    const accountSigned = binding.v === 3 ? binding.approver : binding;
    if (accountSigned.homeId !== payload.homeId || accountSigned.accountId !== payload.accountId) return null;
    const publicKey = decodeCanonicalBase64UrlFixedLength(input.accountMlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    const signature = decodeCanonicalBase64UrlFixedLength(accountSigned.accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    if (!publicKey || !signature || !await verifyAccountMlDsa65(
        createMachineInstallationBindingSigningInputV1(readMachineInstallationBindingPayloadV1(accountSigned)), signature, publicKey)) return null;
    if (binding.v === 1) return binding;
    const approverKey = decodeCanonicalBase64UrlFixedLength(binding.approver.installationEd25519Pk, ED25519_PUBLIC_KEY_BYTES);
    const approverSignature = decodeCanonicalBase64UrlFixedLength(binding.approverSignature, ED25519_SIGNATURE_BYTES);
    return approverKey && approverSignature
        && verifyEd25519Signature(createApprovedInstallationSigningInputV3(payload, binding.approver), approverSignature, approverKey) ? binding : null;
}

/**
 * Pairing transcript: the terminal's installation facts, relayed by the Home and
 * authenticated with the out-of-band pairing secret. The terminal picks its
 * Machine id per Account after sign-in, so it offers the id it keeps for the
 * Account it last used on this Home and the id it will use for any other one.
 */
export const MachineInstallationPairingCandidateV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    ...MachineInstallationPublicFactsV1Schema.shape,
    machineId: MachineInstallationIdentifierSchema,
    supportsAccountSigningKeyPin: z.optional(z.literal(true)),
    supportsRestrictedMachine: z.optional(z.literal(true)),
    previousAccount: z.optional(z.strictObject({
        accountDigest: canonicalMachineInstallationKeySchema(SHA256_BYTES),
        machineId: MachineInstallationIdentifierSchema,
    })),
    tag: canonicalMachineInstallationKeySchema(SHA256_BYTES),
}));
export type MachineInstallationPairingCandidateV1 = z.infer<typeof MachineInstallationPairingCandidateV1Schema>;
type UntaggedCandidate = Omit<MachineInstallationPairingCandidateV1, 'tag'>;

export function computeMachineInstallationPairingAccountDigestV1(homeId: string, accountId: string): string {
    return encodeCanonicalBase64Url(sha256(encodeCanonicalLengthDelimited([
        'happier/pairing/machine-installation-account/v1', homeId, accountId,
    ])));
}

function computeCandidateTag(candidate: UntaggedCandidate, pairingSecret: Uint8Array, terminalPublicKey: Uint8Array): Uint8Array {
    if (pairingSecret.length !== SHA256_BYTES) throw new RangeError('Invalid pairing secret length');
    return hmac(sha256, pairingSecret, encodeCanonicalLengthDelimited([
        'happier/pairing/machine-installation-candidate/v1',
        terminalPublicKey,
        createCanonicalJsonSigningInput(candidate),
    ]));
}

export function tagMachineInstallationPairingCandidateV1(input: Readonly<{
    candidate: UntaggedCandidate;
    pairingSecret: Uint8Array;
    terminalPublicKey: Uint8Array;
}>): MachineInstallationPairingCandidateV1 {
    const { tag: _ignored, ...candidate } = MachineInstallationPairingCandidateV1Schema.parse({
        ...input.candidate, tag: encodeCanonicalBase64Url(new Uint8Array(SHA256_BYTES)),
    });
    return { ...candidate, tag: encodeCanonicalBase64Url(computeCandidateTag(candidate, input.pairingSecret, input.terminalPublicKey)) };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let difference = 0;
    for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
    return difference === 0;
}

/** Authenticate the relayed candidate and return the binding the approving Account signs. */
export function readVerifiedMachineInstallationPairingCandidateV1(input: Readonly<{
    candidate: unknown;
    pairingSecret: Uint8Array;
    terminalPublicKey: Uint8Array;
    homeId: string;
    accountId: string;
}>): MachineInstallationBindingPayloadV1 | null {
    const parsed = MachineInstallationPairingCandidateV1Schema.safeParse(input.candidate);
    if (!parsed.success || input.pairingSecret.length !== SHA256_BYTES) return null;
    const { tag, ...candidate } = parsed.data;
    const expectedTag = computeCandidateTag(candidate, input.pairingSecret, input.terminalPublicKey);
    const presented = decodeCanonicalBase64UrlFixedLength(tag, SHA256_BYTES);
    if (!presented || !equalBytes(presented, expectedTag)) return null;
    return selectMachineInstallationBindingPayloadV1({ candidate: parsed.data, homeId: input.homeId, accountId: input.accountId });
}

/**
 * The binding a stored candidate yields for one Account. The Home, which cannot
 * check the tag, uses it to require that a submitted signature covers exactly
 * the relayed installation facts and the Machine id the terminal offered.
 */
export function selectMachineInstallationBindingPayloadV1(input: Readonly<{
    candidate: unknown;
    homeId: string;
    accountId: string;
}>): MachineInstallationBindingPayloadV1 | null {
    const parsed = MachineInstallationPairingCandidateV1Schema.safeParse(input.candidate);
    if (!parsed.success) return null;
    const candidate = parsed.data;
    const previous = candidate.previousAccount;
    const machineId = previous && previous.accountDigest === computeMachineInstallationPairingAccountDigestV1(input.homeId, input.accountId)
        ? previous.machineId : candidate.machineId;
    const payload = MachineInstallationBindingPayloadV1Schema.safeParse({
        v: 1,
        homeId: input.homeId,
        accountId: input.accountId,
        machineId,
        installationId: candidate.installationId,
        installationEd25519Pk: candidate.installationEd25519Pk,
        installationXWingPk: candidate.installationXWingPk,
    });
    return payload.success ? payload.data : null;
}
