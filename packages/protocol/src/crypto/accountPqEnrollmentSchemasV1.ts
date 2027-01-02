import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { SERVER_IDENTITY_ID_PATTERN } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { AccountPqCurrentBindingProofSchema } from './accountPqCurrentBindingSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1, ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1 } from './accountContentKeyBindingFormatV1.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from './accountMlDsa65WireSizes.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';

const SHA256_BYTES = 32;

function canonicalBase64urlBytes(bytes: number) {
  return z.string().check(z.length(Math.ceil(bytes * 4 / 3)), z.refine(value => {
    const decoded = decodeBase64(value, 'base64url');
    return decoded.length === bytes && encodeBase64(decoded, 'base64url') === value;
  }));
}

export const AccountPqEnrollmentKeyFieldsV1Schema = lazyZodSchema(() => z.strictObject({
  mlDsa65Pk: canonicalBase64urlBytes(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
  xWingDraft11Pk: canonicalBase64urlBytes(XWING_DRAFT11_PUBLIC_KEY_BYTES),
}));

export const AccountPqEnrollmentFactsV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: z.string().check(z.regex(SERVER_IDENTITY_ID_PATTERN)),
  accountId: z.string().check(z.minLength(1), z.maxLength(256)),
  ed25519Pk: canonicalBase64urlBytes(ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1),
  predecessorInstallations: z.array(canonicalBase64urlBytes(SHA256_BYTES)).check(z.refine(
    members => members.every((member, index) => index === 0 || members[index - 1] < member),
  )),
}));
export type AccountPqEnrollmentFactsV1 = z.infer<typeof AccountPqEnrollmentFactsV1Schema>;

export const AccountPqEnrollmentBindingV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  ...AccountPqEnrollmentFactsV1Schema.shape,
  ...AccountPqEnrollmentKeyFieldsV1Schema.shape,
}));
export type AccountPqEnrollmentBindingV1 = z.infer<typeof AccountPqEnrollmentBindingV1Schema>;

export const AccountPqEnrollmentProofsV1Schema = lazyZodSchema(() => z.strictObject({
  incumbentSignature: canonicalBase64urlBytes(ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1),
  possessionSignature: canonicalBase64urlBytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
}));

export const AccountPqEnrollmentV1Schema = lazyZodSchema(() => z.strictObject({
  binding: AccountPqEnrollmentBindingV1Schema,
  ...AccountPqEnrollmentProofsV1Schema.shape,
}));
export type AccountPqEnrollmentV1 = z.infer<typeof AccountPqEnrollmentV1Schema>;

/** What a Plain Account signs to enroll its signing key alone: it has no recipient and no predecessor cohort to name. */
export const AccountSigningKeyEnrollmentBindingV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeId: AccountPqEnrollmentFactsV1Schema.shape.homeId,
  accountId: AccountPqEnrollmentFactsV1Schema.shape.accountId,
  ed25519Pk: AccountPqEnrollmentFactsV1Schema.shape.ed25519Pk,
  mlDsa65Pk: AccountPqEnrollmentKeyFieldsV1Schema.shape.mlDsa65Pk,
}));
export type AccountSigningKeyEnrollmentBindingV1 = z.infer<typeof AccountSigningKeyEnrollmentBindingV1Schema>;

export const AccountPqEnrollmentMutationRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('prepare_pq_enrollment') }),
  z.strictObject({
    operation: z.literal('enroll_pq'),
    ...AccountPqEnrollmentKeyFieldsV1Schema.shape,
    ...AccountPqEnrollmentProofsV1Schema.shape,
  }),
  z.strictObject({
    operation: z.literal('enroll_signing_key'),
    mlDsa65Pk: AccountPqEnrollmentKeyFieldsV1Schema.shape.mlDsa65Pk,
    ...AccountPqEnrollmentProofsV1Schema.shape,
  }),
]));
export type AccountPqEnrollmentMutationRequestV1 = z.infer<typeof AccountPqEnrollmentMutationRequestV1Schema>;

export const ACCOUNT_PQ_ENROLLMENT_CONFLICT = 'account_pq_enrollment_conflict';

export const AccountPqEnrollmentConflictResponseSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal(ACCOUNT_PQ_ENROLLMENT_CONFLICT),
}));

export const AccountPqEnrollmentMutationResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    ...AccountPqEnrollmentFactsV1Schema.shape,
    // A Plain Account that already proves itself with this signing key; its conversion to E2EE keeps the key.
    mlDsa65Pk: z.optional(AccountPqEnrollmentKeyFieldsV1Schema.shape.mlDsa65Pk),
  }),
  z.strictObject({ status: z.literal('enrolled'), enrollment: exactAnswerPart(AccountPqCurrentBindingProofSchema) }),
  z.strictObject({
    status: z.literal('signing_key_enrolled'),
    mlDsa65Pk: AccountPqEnrollmentKeyFieldsV1Schema.shape.mlDsa65Pk,
  }),
])));
export type AccountPqEnrollmentMutationResponseV1 = z.infer<typeof AccountPqEnrollmentMutationResponseV1Schema>;
