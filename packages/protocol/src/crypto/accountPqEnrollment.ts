import { sha256 } from '@noble/hashes/sha2.js';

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

export const ROTATED_E2EE_REENABLE_UNAVAILABLE = 'rotated_e2ee_reenable_unavailable';

const ACCOUNT_PQ_ENROLLMENT_CONFLICT = 'account_pq_enrollment_conflict';

export const AccountPqEnrollmentConflictResponseSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal(ACCOUNT_PQ_ENROLLMENT_CONFLICT),
  reason: z.optional(z.literal(ROTATED_E2EE_REENABLE_UNAVAILABLE)),
}));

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

async function verifyIncumbentSignature(binding: AccountPqEnrollmentBindingV1, signature: string): Promise<boolean> {
  const { default: nacl } = await import('tweetnacl');
  return nacl.sign.detached.verify(
    createEnrollmentSigningInput('happier:account-pq-enrollment:v1', binding),
    decodeBase64(signature, 'base64url'),
    decodeBase64(binding.ed25519Pk, 'base64url'),
  );
}

function verifyPossessionSignature(binding: AccountPqEnrollmentBindingV1, signature: string): Promise<boolean> {
  return verifyAccountMlDsa65(
    createEnrollmentSigningInput('happier:account-pq-possession:v1', binding),
    decodeBase64(signature, 'base64url'),
    decodeBase64(binding.mlDsa65Pk, 'base64url'),
  );
}

/** Prove the exact retained binding for initial repair. Admission still requires both new signatures. */
export async function hasRetainedAccountPqEnrollmentAttestationV1({ binding, incumbentSignature, possessionSignature }: Readonly<{
  binding: AccountPqEnrollmentBindingV1;
  incumbentSignature: string | null;
  possessionSignature: string | null;
}>): Promise<boolean> {
  const incumbent = AccountPqEnrollmentProofsV1Schema.shape.incumbentSignature.safeParse(incumbentSignature);
  if (incumbent.success && await verifyIncumbentSignature(binding, incumbent.data)) return true;
  const possession = AccountPqEnrollmentProofsV1Schema.shape.possessionSignature.safeParse(possessionSignature);
  return possession.success && await verifyPossessionSignature(binding, possession.data);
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
  return await verifyIncumbentSignature(binding, incumbentSignature) && await verifyPossessionSignature(binding, possessionSignature)
    ? parsed.data : null;
}

type AccountPqEnrollmentCustodyV1 = Readonly<{
  homeId: string;
  accountId: string;
  recoverySecret: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>;

type AccountPqEnrollmentIdentityV1 = Pick<AccountPqEnrollmentFactsV1, 'homeId' | 'accountId' | 'ed25519Pk'>;

async function withAccountPqEnrollmentCustodyV1<T>(input: AccountPqEnrollmentCustodyV1, use: (
  expected: AccountPqEnrollmentIdentityV1,
  keys: z.infer<typeof AccountPqEnrollmentKeyFieldsV1Schema>,
  sign: (predecessorInstallations: AccountPqEnrollmentFactsV1['predecessorInstallations']) => Promise<AccountPqEnrollmentV1>,
) => Promise<T>): Promise<T> {
  const { homeId, accountId, recoverySecret, randomBytes } = input;
  const { deriveEd25519KeyPair, signEd25519Message } = await import('./ed25519.js');
  const incumbent = deriveEd25519KeyPair(recoverySecret);
  let signingSeed: Uint8Array | undefined;
  let contentRoot: Uint8Array | undefined;
  let recipientSeed: Uint8Array | undefined;
  try {
    const expected = { homeId, accountId, ed25519Pk: encodeBase64(incumbent.publicKey, 'base64url') };
    const { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } = await import('./keyDerivation.js');
    const { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } = await import('./accountMlDsa65.js');
    const { createXWingDraft11Recipient } = await import('./xWingDraft11.js');
    contentRoot = deriveAccountContentRootV2(recoverySecret);
    signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    recipientSeed = deriveAccountXWingSeedV1(contentRoot);
    const mlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
    const recipient = await createXWingDraft11Recipient(recipientSeed);
    const xWingDraft11Pk = encodeBase64(recipient.publicKey, 'base64url');
    recipient.secretKey.fill(0);

    const possessionSigningSeed = signingSeed;
    const keys = { mlDsa65Pk, xWingDraft11Pk };
    return await use(expected, keys, async predecessorInstallations => {
      const binding = { v: 1 as const, ...expected, predecessorInstallations, ...keys };
      const incumbentSignature = signEd25519Message(createAccountPqEnrollmentSigningInput(binding), incumbent.secretKey);
      const possessionSignature = await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), possessionSigningSeed, randomBytes);
      return { binding, incumbentSignature: encodeBase64(incumbentSignature, 'base64url'),
        possessionSignature: encodeBase64(possessionSignature, 'base64url') };
    });
  } finally {
    incumbent.secretKey.fill(0);
    signingSeed?.fill(0);
    contentRoot?.fill(0);
    recipientSeed?.fill(0);
  }
}

/** Prepare the signed recipient for a keyless Account's exact first-key conversion request. */
export async function createFirstAccountPqEnrollmentFromRecoverySecretV1(input: AccountPqEnrollmentCustodyV1): Promise<AccountPqEnrollmentV1> {
  return withAccountPqEnrollmentCustodyV1(input, async (_expected, _keys, sign) => sign([]));
}

/** Prove both keys for an exact Home and ordinary Account using locally held original recovery custody. */
export async function enrollAccountFromRecoverySecretV1(input: AccountPqEnrollmentCustodyV1 & Readonly<{
  credentialIsCurrent: () => Promise<boolean>;
  mutate: (body: AccountPqEnrollmentMutationRequestV1) => Promise<AccountPqEnrollmentMutationResponseV1 | null>;
}>): Promise<void> {
  const { homeId, accountId, mutate, credentialIsCurrent } = input;
  if (!await credentialIsCurrent()) return;
  const prepare = async () => {
    const response = await mutate({ operation: 'prepare_pq_enrollment' });
    if (response === null) {
      throw Object.assign(new Error('Account proof enrollment could not prepare'), {
        code: ACCOUNT_PQ_ENROLLMENT_CONFLICT,
      });
    }
    return response;
  };
  const prepared = await prepare();
  await withAccountPqEnrollmentCustodyV1(input, async (expected, keys, sign) => {
    const readAdmittedFacts = (response: AccountPqEnrollmentMutationResponseV1) => {
      const facts = response.status === 'ready' ? response : response.enrollment.binding;
      if (facts.homeId !== homeId || facts.accountId !== accountId || facts.ed25519Pk !== expected.ed25519Pk) {
        throw new Error('Account proof enrollment returned different Home, Account or locator pins');
      }
      return facts;
    };
    const firstFacts = readAdmittedFacts(prepared);
    const submit = async (predecessorInstallations: AccountPqEnrollmentFactsV1['predecessorInstallations']) => {
      const { incumbentSignature, possessionSignature } = await sign(predecessorInstallations);
      if (!await credentialIsCurrent()) return 'retired' as const;
      return await mutate({ operation: 'enroll_pq', ...keys, incumbentSignature, possessionSignature });
    };
    let result = prepared.status === 'enrolled' ? prepared : await submit(firstFacts.predecessorInstallations);
    if (result === 'retired') return;
    if (!result) {
      if (!await credentialIsCurrent()) return;
      const refreshed = await prepare();
      const { predecessorInstallations } = readAdmittedFacts(refreshed);
      const changed = predecessorInstallations.length !== firstFacts.predecessorInstallations.length
        || predecessorInstallations.some((id, index) => id !== firstFacts.predecessorInstallations[index]);
      if (refreshed.status === 'enrolled') result = refreshed;
      else if (changed) result = await submit(predecessorInstallations);
    }
    if (result === 'retired') return;
    if (result === null) {
      throw Object.assign(new Error('Account proof enrollment did not admit the derived verification and recipient keys'), {
        code: ACCOUNT_PQ_ENROLLMENT_CONFLICT,
      });
    }
    const admitted = result.status === 'enrolled' && await verifyAccountPqEnrollmentV1(result.enrollment, expected);
    if (!admitted || admitted.binding.mlDsa65Pk !== keys.mlDsa65Pk || admitted.binding.xWingDraft11Pk !== keys.xWingDraft11Pk) {
      throw new Error('Account proof enrollment did not admit the derived verification and recipient keys');
    }
  });
}
