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
  type AccountPqEnrollmentBindingV1,
  type AccountPqEnrollmentFactsV1,
  type AccountPqEnrollmentKeyFieldsV1Schema,
  type AccountPqEnrollmentMutationRequestV1,
  type AccountPqEnrollmentMutationResponseV1,
  type AccountPqEnrollmentV1,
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
    readAdmittedFacts(prepared);
    const submit = async (predecessorInstallations: AccountPqEnrollmentFactsV1['predecessorInstallations']) => {
      const { incumbentSignature, possessionSignature } = await sign(predecessorInstallations);
      if (!await credentialIsCurrent()) return 'retired' as const;
      return await mutate({ operation: 'enroll_pq', ...keys, incumbentSignature, possessionSignature });
    };
    let result = prepared.status === 'enrolled' ? prepared : await submit(prepared.predecessorInstallations);
    if (result === 'retired') return;
    if (!result && prepared.status === 'ready') {
      if (!await credentialIsCurrent()) return;
      const refreshed = await prepare();
      readAdmittedFacts(refreshed);
      if (refreshed.status === 'enrolled') result = refreshed;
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
