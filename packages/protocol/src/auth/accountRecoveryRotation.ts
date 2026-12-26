import { sha256 } from '@noble/hashes/sha2.js';

import { ArtifactKeyHandoffRequiredResponseV1Schema } from '../artifacts/artifactOwnerV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from '../crypto/accountMlDsa65.js';
import { AccountPqEnrollmentFactsV1Schema, AccountPqEnrollmentKeyFieldsV1Schema, type AccountPqEnrollmentV1 } from '../crypto/accountPqEnrollmentSchemasV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { PasswordWrappedRecoverySecretV2Schema, type PasswordWrappedRecoverySecretV2 } from './accountPasswordCredential.js';
import { isAccountRecoveryHistoryCapsuleV1Length } from './recoveryHistoryFormatV1.js';
import { KeyChallengeV2IssueResponseSchema, type KeyChallengeContinuationV1 } from './keyChallenge.js';
import { NativeEmailPasswordUnlockRequestV1Schema } from './nativeAuthEmailRoutes.js';

export const ACCOUNT_RECOVERY_HISTORY_PATH_V1 = '/v1/account/encryption/recovery/history';
export const ACCOUNT_RECOVERY_ROTATION_PATH_V1 = '/v1/account/encryption/recovery/rotation';
export const ACCOUNT_RECOVERY_ROTATION_CONTINUATION_KIND_V1 = 'account_recovery_rotation';

const encoder = new TextEncoder();
const canonicalSha256 = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u)));
const canonicalSignature = lazyZodSchema(() => z.string().check(
    z.length(Math.ceil(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES * 4 / 3)),
    z.refine(value => {
        const bytes = decodeBase64(value, 'base64url');
        return bytes.byteLength === ACCOUNT_ML_DSA_65_SIGNATURE_BYTES && encodeBase64(bytes, 'base64url') === value;
    }),
));
const passwordRevision = lazyZodSchema(() => z.nullable(z.number().check(z.int(), z.minimum(1))));
const scope = lazyZodSchema(() => z.strictObject({
    homeId: AccountPqEnrollmentFactsV1Schema.shape.homeId,
    accountId: AccountPqEnrollmentFactsV1Schema.shape.accountId,
}));
const historyCapsule = lazyZodSchema(() => z.string().check(z.refine(value => {
    const decoded = decodeBase64(value, 'base64url');
    return encodeBase64(decoded, 'base64url') === value && isAccountRecoveryHistoryCapsuleV1Length(decoded.byteLength);
})));

export const AccountRecoveryRotationFactsV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(2),
    ...scope.shape,
    ed25519Pk: AccountPqEnrollmentFactsV1Schema.shape.ed25519Pk,
    ...AccountPqEnrollmentKeyFieldsV1Schema.shape,
    previousBindingDigest: canonicalSha256,
    historyDigest: canonicalSha256,
    expectedPasswordRevision: passwordRevision,
    passwordEnvelopeDigest: z.nullable(canonicalSha256),
}).check(z.refine(value => (value.expectedPasswordRevision === null) === (value.passwordEnvelopeDigest === null))));
export type AccountRecoveryRotationFactsV1 = z.infer<typeof AccountRecoveryRotationFactsV1Schema>;

export const AccountRecoveryRotationBindingV1Schema = lazyZodSchema(() => z.strictObject({
    binding: AccountRecoveryRotationFactsV1Schema,
    possessionSignature: canonicalSignature,
}));
export type AccountRecoveryRotationBindingV1 = z.infer<typeof AccountRecoveryRotationBindingV1Schema>;

export const AccountRecoveryRotationStoredV1Schema = lazyZodSchema(() => z.strictObject({
    ...AccountRecoveryRotationBindingV1Schema.shape,
    historyCapsule,
}));

export const AccountRecoveryRotationRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('read') }),
    z.strictObject({
        operation: z.literal('challenge'),
        facts: AccountRecoveryRotationFactsV1Schema,
        passwordAuthKey: z.optional(NativeEmailPasswordUnlockRequestV1Schema.shape.authKey),
    }),
    z.strictObject({
        operation: z.literal('commit'),
        challengeId: KeyChallengeV2IssueResponseSchema.shape.challengeId,
        signature: canonicalSignature,
        ...AccountRecoveryRotationStoredV1Schema.shape,
        passwordEnvelope: z.nullable(PasswordWrappedRecoverySecretV2Schema),
    }),
]));
export type AccountRecoveryRotationRequestV1 = z.infer<typeof AccountRecoveryRotationRequestV1Schema>;

export const AccountRecoveryHistoryReadRequestV1Schema = lazyZodSchema(() => z.strictObject({
    ...scope.shape,
    locator: z.optional(AccountPqEnrollmentFactsV1Schema.shape.ed25519Pk),
}));
export type AccountRecoveryHistoryReadRequestV1 = z.infer<typeof AccountRecoveryHistoryReadRequestV1Schema>;

export const AccountRecoveryHistoryReadResponseV1Schema = lazyZodSchema(() => z.strictObject({
    ...AccountRecoveryRotationStoredV1Schema.shape,
}));
export type AccountRecoveryHistoryReadResponseV1 = z.infer<typeof AccountRecoveryHistoryReadResponseV1Schema>;

export const AccountRecoveryRotationResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
    z.strictObject({
        status: z.literal('ready'), ...scope.shape,
        locator: AccountPqEnrollmentFactsV1Schema.shape.ed25519Pk,
        ...AccountPqEnrollmentKeyFieldsV1Schema.shape,
        bindingDigest: canonicalSha256,
        passwordRevision,
        historyCapsule: z.nullable(historyCapsule),
    }),
    z.strictObject({ status: z.literal('challenge'), challenge: KeyChallengeV2IssueResponseSchema }),
    z.strictObject({ status: z.literal('rotated') }),
]));
export type AccountRecoveryRotationResponseV1 = z.infer<typeof AccountRecoveryRotationResponseV1Schema>;

export const accountRecoveryRotationErrorResponsesV1 = {
    403: lazyZodSchema(() => z.strictObject({
        error: z.enum(['present_user_required', 'invalid_proof', 'rotation_password_required']),
    })),
    404: lazyZodSchema(() => z.strictObject({ error: z.literal('not_found') })),
    409: lazyZodSchema(() => z.union([
        z.strictObject({ error: z.enum(['stale_binding', 'credential_revision_conflict']) }),
        ArtifactKeyHandoffRequiredResponseV1Schema,
    ])),
    503: lazyZodSchema(() => z.strictObject({ error: z.literal('challenge_unavailable') })),
};
export const AccountRecoveryRotationErrorResponseV1Schema = lazyZodSchema(() =>
    z.union(Object.values(accountRecoveryRotationErrorResponsesV1)));
export type AccountRecoveryRotationErrorCodeV1 = z.infer<typeof AccountRecoveryRotationErrorResponseV1Schema>['error'];

export function computeAccountRecoveryHistoryDigestV1(capsule: Uint8Array): string {
    return encodeBase64(sha256(capsule), 'base64url');
}

export function computeAccountPqBindingDigestV1(binding: AccountPqEnrollmentV1 | AccountRecoveryRotationBindingV1): string {
    return hashCanonicalJson('happier:account-current-binding:v1', binding);
}

export function computeAccountRecoveryPasswordEnvelopeDigestV1(envelope: PasswordWrappedRecoverySecretV2): string {
    return hashCanonicalJson('happier:account-recovery-rotation:password-envelope:v1', envelope);
}

function hashCanonicalJson(domain: string, value: unknown): string {
    const message = encoder.encode(createCanonicalJsonSigningInput({ domain, value }));
    return encodeBase64(sha256(message), 'base64url');
}

export function createAccountRecoveryRotationContinuationV1(facts: AccountRecoveryRotationFactsV1): KeyChallengeContinuationV1 {
    return { kind: ACCOUNT_RECOVERY_ROTATION_CONTINUATION_KIND_V1,
        digest: hashCanonicalJson('happier:account-recovery-rotation:authorization:v1', facts) };
}

export function createAccountRecoveryRotationPossessionSigningInputV1(facts: AccountRecoveryRotationFactsV1): Uint8Array {
    return encoder.encode(createCanonicalJsonSigningInput({ domain: 'happier:account-recovery-rotation:possession:v1', facts }));
}

export async function verifyAccountRecoveryRotationBindingV1(value: unknown, expected: Readonly<{
    homeId: string; accountId: string; ed25519Pk: string;
}>): Promise<AccountRecoveryRotationBindingV1 | null> {
    const parsed = AccountRecoveryRotationBindingV1Schema.safeParse(value);
    if (!parsed.success) return null;
    const { binding: facts, possessionSignature } = parsed.data;
    if (facts.homeId !== expected.homeId || facts.accountId !== expected.accountId || facts.ed25519Pk !== expected.ed25519Pk) return null;
    return await verifyAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(facts),
        decodeBase64(possessionSignature, 'base64url'),
        decodeBase64(facts.mlDsa65Pk, 'base64url'),
    ) ? parsed.data : null;
}

/** Admit the exact signed history before its key material can leave the capsule. */
export async function readVerifiedAccountRecoveryHistoryCapsuleV1(
  value: unknown,
  scope: Readonly<{ homeId: string; accountId: string; locator: Uint8Array }>,
  expectedProof?: AccountRecoveryRotationBindingV1,
) {
  const parsed = AccountRecoveryHistoryReadResponseV1Schema.safeParse(value);
  if (!parsed.success) return null;
  const { historyCapsule, ...receivedProof } = parsed.data;
  const proof = expectedProof ?? receivedProof;
  const ed25519Pk = encodeBase64(scope.locator, 'base64url');
  if (!await verifyAccountRecoveryRotationBindingV1(proof, { homeId: scope.homeId, accountId: scope.accountId, ed25519Pk })) return null;
  const capsule = decodeBase64(historyCapsule, 'base64url');
  return computeAccountRecoveryHistoryDigestV1(capsule) === proof.binding.historyDigest
    ? { scope, capsule, binding: proof.binding }
    : null;
}
