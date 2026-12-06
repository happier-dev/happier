import { sha256 } from '@noble/hashes/sha2';

import { SERVER_IDENTITY_ID_PATTERN } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ACCOUNT_CONTENT_KEY_BINDING_SIGNATURE_BYTES_V1, ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1 } from './accountContentKeyBindingFormatV1.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from './accountMlDsa65.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { createCanonicalJsonSigningInput } from './canonicalJson.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';

const encoder = new TextEncoder();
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

export const AccountPqEnrollmentMutationRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('prepare_pq_enrollment') }),
  z.strictObject({
    operation: z.literal('enroll_pq'),
    ...AccountPqEnrollmentKeyFieldsV1Schema.shape,
    ...AccountPqEnrollmentProofsV1Schema.shape,
  }),
]));
export type AccountPqEnrollmentMutationRequestV1 = z.infer<typeof AccountPqEnrollmentMutationRequestV1Schema>;

export const AccountPqEnrollmentMutationResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), ...AccountPqEnrollmentFactsV1Schema.shape }),
  z.strictObject({ status: z.literal('enrolled'), enrollment: AccountPqEnrollmentV1Schema }),
]));
export type AccountPqEnrollmentMutationResponseV1 = z.infer<typeof AccountPqEnrollmentMutationResponseV1Schema>;

export function computeAccountPqEnrollmentPredecessorInstallationId(
  machineId: string,
  publicKey: Uint8Array,
): string {
  if (publicKey.length !== ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1) {
    throw new RangeError('Invalid predecessor installation Ed25519 public key length');
  }
  return encodeBase64(sha256.create().update(encoder.encode(machineId)).update(publicKey).digest(), 'base64url');
}

function createEnrollmentSigningInput(
  domain: 'happier:account-pq-enrollment:v1' | 'happier:account-pq-possession:v1',
  binding: AccountPqEnrollmentBindingV1,
): Uint8Array {
  return encoder.encode(createCanonicalJsonSigningInput({ domain, binding }));
}

export function createAccountPqEnrollmentSigningInput(binding: AccountPqEnrollmentBindingV1): Uint8Array {
  return createEnrollmentSigningInput('happier:account-pq-enrollment:v1', AccountPqEnrollmentBindingV1Schema.parse(binding));
}

export function createAccountPqPossessionSigningInput(binding: AccountPqEnrollmentBindingV1): Uint8Array {
  return createEnrollmentSigningInput('happier:account-pq-possession:v1', AccountPqEnrollmentBindingV1Schema.parse(binding));
}

/** Verifies both signatures against the independently admitted Home, Account and locator. */
export async function verifyAccountPqEnrollmentV1(
  enrollment: unknown,
  expected: Readonly<Pick<AccountPqEnrollmentBindingV1, 'homeId' | 'accountId' | 'ed25519Pk'>>,
): Promise<AccountPqEnrollmentV1 | null> {
  const parsed = AccountPqEnrollmentV1Schema.safeParse(enrollment);
  if (!parsed.success) return null;
  const { binding, incumbentSignature, possessionSignature } = parsed.data;
  if (binding.homeId !== expected.homeId || binding.accountId !== expected.accountId || binding.ed25519Pk !== expected.ed25519Pk) {
    return null;
  }
  const { default: nacl } = await import('tweetnacl');
  if (!nacl.sign.detached.verify(
    createEnrollmentSigningInput('happier:account-pq-enrollment:v1', binding),
    decodeBase64(incumbentSignature, 'base64url'),
    decodeBase64(binding.ed25519Pk, 'base64url'),
  )) return null;
  return await verifyAccountMlDsa65(
    createEnrollmentSigningInput('happier:account-pq-possession:v1', binding),
    decodeBase64(possessionSignature, 'base64url'),
    decodeBase64(binding.mlDsa65Pk, 'base64url'),
  ) ? parsed.data : null;
}
