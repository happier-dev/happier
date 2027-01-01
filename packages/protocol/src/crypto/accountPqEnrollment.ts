import { sha256 } from '@noble/hashes/sha2.js';

import type { z } from '../zodRuntimePolicy.js';
import { ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1 } from './accountContentKeyBindingFormatV1.js';
import { verifyAccountMlDsa65 } from './accountMlDsa65.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { createCanonicalJsonSigningInput } from './canonicalJson.js';

import {
  ACCOUNT_PQ_ENROLLMENT_CONFLICT,
  AccountPqEnrollmentBindingV1Schema,
  AccountPqEnrollmentProofsV1Schema,
  AccountPqEnrollmentV1Schema,
  AccountSigningKeyEnrollmentBindingV1Schema,
  type AccountPqEnrollmentBindingV1,
  type AccountPqEnrollmentFactsV1,
  type AccountPqEnrollmentKeyFieldsV1Schema,
  type AccountPqEnrollmentMutationRequestV1,
  type AccountPqEnrollmentMutationResponseV1,
  type AccountPqEnrollmentV1,
  type AccountSigningKeyEnrollmentBindingV1,
} from './accountPqEnrollmentSchemasV1.js';

export {
  AccountPqEnrollmentBindingV1Schema,
  AccountPqEnrollmentConflictResponseSchema,
  AccountPqEnrollmentFactsV1Schema,
  AccountPqEnrollmentKeyFieldsV1Schema,
  AccountPqEnrollmentMutationRequestV1Schema,
  AccountPqEnrollmentMutationResponseV1Schema,
  AccountPqEnrollmentProofsV1Schema,
  AccountPqEnrollmentV1Schema,
  type AccountPqEnrollmentBindingV1,
  type AccountPqEnrollmentFactsV1,
  type AccountPqEnrollmentMutationRequestV1,
  type AccountPqEnrollmentMutationResponseV1,
  type AccountPqEnrollmentV1,
} from './accountPqEnrollmentSchemasV1.js';

const encoder = new TextEncoder();
export function computeAccountPqEnrollmentPredecessorInstallationId(
  machineId: string,
  publicKey: Uint8Array,
): string {
  if (publicKey.length !== ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1) {
    throw new RangeError('Invalid predecessor installation Ed25519 public key length');
  }
  return encodeBase64(sha256.create().update(encoder.encode(machineId)).update(publicKey).digest(), 'base64url');
}

type EnrollmentDomains = Readonly<{ incumbent: string; possession: string }>;
const PQ_ENROLLMENT_DOMAINS: EnrollmentDomains = {
  incumbent: 'happier:account-pq-enrollment:v1', possession: 'happier:account-pq-possession:v1',
};
const SIGNING_KEY_ENROLLMENT_DOMAINS: EnrollmentDomains = {
  incumbent: 'happier:account-signing-key-enrollment:v1', possession: 'happier:account-signing-key-possession:v1',
};

function createEnrollmentSigningInput(
  domain: string,
  binding: AccountPqEnrollmentBindingV1 | AccountSigningKeyEnrollmentBindingV1,
): Uint8Array {
  return encoder.encode(createCanonicalJsonSigningInput({ domain, binding }));
}

export function createAccountPqEnrollmentSigningInput(binding: AccountPqEnrollmentBindingV1): Uint8Array {
  return createEnrollmentSigningInput(PQ_ENROLLMENT_DOMAINS.incumbent, AccountPqEnrollmentBindingV1Schema.parse(binding));
}

export function createAccountPqPossessionSigningInput(binding: AccountPqEnrollmentBindingV1): Uint8Array {
  return createEnrollmentSigningInput(PQ_ENROLLMENT_DOMAINS.possession, AccountPqEnrollmentBindingV1Schema.parse(binding));
}

async function verifyIncumbentSignature(
  binding: AccountPqEnrollmentBindingV1 | AccountSigningKeyEnrollmentBindingV1,
  signature: string,
  domains: EnrollmentDomains = PQ_ENROLLMENT_DOMAINS,
): Promise<boolean> {
  const { default: nacl } = await import('tweetnacl');
  return nacl.sign.detached.verify(
    createEnrollmentSigningInput(domains.incumbent, binding),
    decodeBase64(signature, 'base64url'),
    decodeBase64(binding.ed25519Pk, 'base64url'),
  );
}

function verifyPossessionSignature(
  binding: AccountPqEnrollmentBindingV1 | AccountSigningKeyEnrollmentBindingV1,
  signature: string,
  domains: EnrollmentDomains = PQ_ENROLLMENT_DOMAINS,
): Promise<boolean> {
  return verifyAccountMlDsa65(
    createEnrollmentSigningInput(domains.possession, binding),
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

/** Verifies a Plain Account's signing key alone against its independently admitted Home, Account and locator. */
export async function verifyAccountSigningKeyEnrollmentV1(
  proof: Readonly<{ mlDsa65Pk: string; incumbentSignature: string; possessionSignature: string }>,
  expected: Readonly<Pick<AccountSigningKeyEnrollmentBindingV1, 'homeId' | 'accountId' | 'ed25519Pk'>>,
): Promise<boolean> {
  const { homeId, accountId, ed25519Pk } = expected;
  const binding = AccountSigningKeyEnrollmentBindingV1Schema.safeParse({ v: 1, homeId, accountId, ed25519Pk, mlDsa65Pk: proof.mlDsa65Pk });
  return binding.success
    && await verifyIncumbentSignature(binding.data, proof.incumbentSignature, SIGNING_KEY_ENROLLMENT_DOMAINS)
    && await verifyPossessionSignature(binding.data, proof.possessionSignature, SIGNING_KEY_ENROLLMENT_DOMAINS);
}

type AccountPqEnrollmentCustodyV1 = Readonly<{
  homeId: string;
  accountId: string;
  recoverySecret: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>;

type AccountPqEnrollmentIdentityV1 = Pick<AccountPqEnrollmentFactsV1, 'homeId' | 'accountId' | 'ed25519Pk'>;

type AccountPqEnrollmentProofsV1 = z.infer<typeof AccountPqEnrollmentProofsV1Schema>;

/** Both signing keys of one recovery secret, for as long as `use` runs. */
async function withAccountSigningCustodyV1<T>(input: AccountPqEnrollmentCustodyV1, use: (
  expected: AccountPqEnrollmentIdentityV1,
  mlDsa65Pk: string,
  sign: (incumbentInput: Uint8Array, possessionInput: Uint8Array) => Promise<AccountPqEnrollmentProofsV1>,
) => Promise<T>): Promise<T> {
  const { homeId, accountId, recoverySecret, randomBytes } = input;
  const { deriveEd25519KeyPair, signEd25519Message } = await import('./ed25519.js');
  const incumbent = deriveEd25519KeyPair(recoverySecret);
  let signingSeed: Uint8Array | undefined;
  try {
    const { deriveAccountSigningSeedV2 } = await import('./keyDerivation.js');
    const { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } = await import('./accountMlDsa65.js');
    const possessionSigningSeed = signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    return await use(
      { homeId, accountId, ed25519Pk: encodeBase64(incumbent.publicKey, 'base64url') },
      encodeBase64(await deriveAccountMlDsa65PublicKey(possessionSigningSeed), 'base64url'),
      async (incumbentInput, possessionInput) => ({
        incumbentSignature: encodeBase64(signEd25519Message(incumbentInput, incumbent.secretKey), 'base64url'),
        possessionSignature: encodeBase64(await signAccountMlDsa65(possessionInput, possessionSigningSeed, randomBytes), 'base64url'),
      }),
    );
  } finally {
    incumbent.secretKey.fill(0);
    signingSeed?.fill(0);
  }
}

async function withAccountPqEnrollmentCustodyV1<T>(input: AccountPqEnrollmentCustodyV1, use: (
  expected: AccountPqEnrollmentIdentityV1,
  keys: z.infer<typeof AccountPqEnrollmentKeyFieldsV1Schema>,
  sign: (predecessorInstallations: AccountPqEnrollmentFactsV1['predecessorInstallations']) => Promise<AccountPqEnrollmentV1>,
) => Promise<T>): Promise<T> {
  return await withAccountSigningCustodyV1(input, async (expected, mlDsa65Pk, sign) => {
    const { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } = await import('./keyDerivation.js');
    const { createXWingDraft11Recipient } = await import('./xWingDraft11.js');
    let recipientSeed: Uint8Array | undefined;
    const contentRoot = deriveAccountContentRootV2(input.recoverySecret);
    try {
      recipientSeed = deriveAccountXWingSeedV1(contentRoot);
      const recipient = await createXWingDraft11Recipient(recipientSeed);
      const xWingDraft11Pk = encodeBase64(recipient.publicKey, 'base64url');
      recipient.secretKey.fill(0);
      const keys = { mlDsa65Pk, xWingDraft11Pk };
      return await use(expected, keys, async predecessorInstallations => {
        const binding = { v: 1 as const, ...expected, predecessorInstallations, ...keys };
        return { binding, ...await sign(createAccountPqEnrollmentSigningInput(binding), createAccountPqPossessionSigningInput(binding)) };
      });
    } finally {
      contentRoot.fill(0);
      recipientSeed?.fill(0);
    }
  });
}

/** Prepare the signed recipient for a keyless Account's exact first-key conversion request. */
export async function createFirstAccountPqEnrollmentFromRecoverySecretV1(input: AccountPqEnrollmentCustodyV1): Promise<AccountPqEnrollmentV1> {
  return withAccountPqEnrollmentCustodyV1(input, async (_expected, _keys, sign) => sign([]));
}

/** Prove both keys for an exact Home and ordinary Account using locally held original recovery custody. */
export async function enrollAccountFromRecoverySecretV1(input: AccountPqEnrollmentCustodyV1 & Readonly<{
  credentialIsCurrent: () => Promise<boolean>;
  mutate: (body: Exclude<AccountPqEnrollmentMutationRequestV1, { operation: 'enroll_signing_key' }>) => Promise<AccountPqEnrollmentMutationResponseV1 | null>;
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
      if (response.status === 'signing_key_enrolled') throw new Error('Account proof enrollment returned a signing key alone');
      const facts = response.status === 'ready' ? response : response.enrollment.binding;
      if (facts.homeId !== homeId || facts.accountId !== accountId || facts.ed25519Pk !== expected.ed25519Pk) {
        throw new Error('Account proof enrollment returned different Home, Account or locator pins');
      }
      return facts;
    };
    readAdmittedFacts(prepared);
    const submit = async (predecessorInstallations: AccountPqEnrollmentFactsV1['predecessorInstallations']) => {
      const { incumbentSignature, possessionSignature } = await sign(predecessorInstallations);
      if (!await credentialIsCurrent()) return 'retired' as const;
      return await mutate({ operation: 'enroll_pq', ...keys, incumbentSignature, possessionSignature });
    };
    let result = prepared.status === 'ready' ? await submit(prepared.predecessorInstallations) : prepared;
    if (result === 'retired') return;
    if (!result && prepared.status === 'ready') {
      if (!await credentialIsCurrent()) return;
      const refreshed = await prepare();
      readAdmittedFacts(refreshed);
      if (refreshed.status !== 'ready') result = refreshed;
      else {
        const { predecessorInstallations } = refreshed;
        const changed = predecessorInstallations.length !== prepared.predecessorInstallations.length
          || predecessorInstallations.some((id, index) => id !== prepared.predecessorInstallations[index]);
        if (changed) result = await submit(predecessorInstallations);
      }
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

/**
 * Give a Plain Account its ML-DSA-65 signing key from the held recovery secret. It derives no content key, and the
 * Home answers a repeat with the key it already stores.
 */
export async function enrollAccountSigningKeyFromRecoverySecretV1(input: AccountPqEnrollmentCustodyV1 & Readonly<{
  credentialIsCurrent: () => Promise<boolean>;
  mutate: (body: AccountPqEnrollmentMutationRequestV1) => Promise<AccountPqEnrollmentMutationResponseV1 | null>;
}>): Promise<void> {
  await withAccountSigningCustodyV1(input, async (expected, mlDsa65Pk, sign) => {
    const binding = AccountSigningKeyEnrollmentBindingV1Schema.parse({ v: 1, ...expected, mlDsa65Pk });
    const proofs = await sign(
      createEnrollmentSigningInput(SIGNING_KEY_ENROLLMENT_DOMAINS.incumbent, binding),
      createEnrollmentSigningInput(SIGNING_KEY_ENROLLMENT_DOMAINS.possession, binding),
    );
    if (!await input.credentialIsCurrent()) return;
    const result = await input.mutate({ operation: 'enroll_signing_key', mlDsa65Pk, ...proofs });
    if (result?.status !== 'signing_key_enrolled' || result.mlDsa65Pk !== mlDsa65Pk) {
      throw Object.assign(new Error('Account signing key enrollment did not admit the derived key'), {
        code: ACCOUNT_PQ_ENROLLMENT_CONFLICT,
      });
    }
  });
}
