import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { randomBytes } from 'node:crypto';

import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';

import { fetchJson } from './http';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema, type KeyChallengeProofSuite } from '@happier-dev/protocol/auth/keyChallenge';

export type TestSigningAuth = {
  token: string;
  publicKeyBase64: string;
  accountSigningSeed: Uint8Array;
};

export type TestAuth = TestSigningAuth & {
  accountMachineKey: Uint8Array;
};

export type TestAuthMtls = {
  token: string;
};

/** Obtain a real terminal credential for the same Account; never relabel an Account bearer. */
export async function createTestTerminalAuth<T extends TestSigningAuth>(
  baseUrl: string, auth: T, proofSuite: KeyChallengeProofSuite = 'ed25519',
): Promise<T> {
  return signInTestRecoveryKey(baseUrl, auth, 'terminal', proofSuite);
}

/** Obtain an unbound, present-user credential for an existing test Account. */
export async function createTestAccountRecoveryAuth<T extends TestSigningAuth>(
  baseUrl: string, auth: T, proofSuite: KeyChallengeProofSuite = 'ed25519',
  requestJson?: typeof fetchJson,
  options?: Readonly<{ requireExistingAccount: true; expectedServerId?: string }>,
): Promise<T> {
  return signInTestRecoveryKey(baseUrl, auth, 'account', proofSuite, requestJson, options);
}

/** Enroll an E2EE journey Account through the production recovery path. */
export async function createPqEnrolledTestAccount(baseUrl: string, homeId: string, existingAccount?: TestAuth) {
  const auth = await createTestAccountRecoveryAuth(baseUrl, existingAccount ?? await createTestAuth(baseUrl));
  // Issue the terminal credential before enrollment switches recovery proof suites.
  const terminal = await createTestTerminalAuth(baseUrl, auth);
  const accountId = readAccountIdFromToken(auth.token);
  if (!accountId) throw new Error('Test Account credential omitted its Account ID');
  await enrollAccountFromRecoverySecretV1({
    homeId,
    accountId,
    recoverySecret: auth.accountSigningSeed,
    randomBytes: length => new Uint8Array(randomBytes(length)),
    credentialIsCurrent: async () => true,
    mutate: async body => {
      const response = await fetchJson<{ error?: string }>(`${baseUrl}/v1/account/encryption`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.status === 409 && response.data?.error === 'account_pq_enrollment_conflict') return null;
      if (response.status !== 200) throw new Error(`Test Account PQ enrollment failed (${response.status})`);
      return AccountPqEnrollmentMutationResponseV1Schema.parse(response.data);
    },
  });
  return { auth, terminal };
}

/** Sign a fresh challenge of this Home and redeem it. The answer is returned as it is, so a caller can expect a refusal. */
export async function redeemTestHomeKey(baseUrl: string, seed: Uint8Array, input: Readonly<{
  /** Names the sign-in in a failure. */
  label?: string;
  credentialKind?: 'account' | 'terminal';
  proofSuite?: KeyChallengeProofSuite;
  requireExistingAccount?: true;
  expectedOrigin?: string;
  /** Names the Home by its identity, for one that answers on another address than its own. */
  expectedServerId?: string;
  redirect?: 'error';
  body?: Readonly<Record<string, unknown>>;
  requestJson?: typeof fetchJson;
}> = {}) {
  const { label = 'Account', credentialKind = 'account', proofSuite = 'ed25519', requestJson = fetchJson } = input;
  const post = <T>(path: string, body: unknown) => requestJson<T>(`${baseUrl}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), timeoutMs: 15_000,
    ...(input.redirect ? { redirect: input.redirect } : {}),
  });
  const issue = await post<unknown>('/v1/auth/challenge', {});
  if (issue.status !== 200) throw new Error(`${label} challenge failed (${issue.status})`);
  const challenge = KeyChallengeV2IssueResponseSchema.parse(issue.data);
  if (input.expectedOrigin && challenge.audience.origin !== input.expectedOrigin) throw new Error('Test Account challenge audience mismatch');
  if (input.expectedServerId && challenge.audience.serverIdentityId !== input.expectedServerId) throw new Error('Test Account challenge Home mismatch');
  const binding = input.requireExistingAccount ? { requireExistingAccount: true as const } : {};
  const signing = tweetnacl.sign.keyPair.fromSeed(seed);
  let signature: Uint8Array<ArrayBuffer>;
  try {
    const signingInput = createKeyChallengeProofSigningInputV3({
      proofSuite, purpose: 'account', credentialKind, locator: signing.publicKey, challenge: { ...challenge, ...binding },
    });
    signature = Uint8Array.from(proofSuite === 'ml-dsa-65'
      ? await signInitialAccountMlDsa65Proof(signingInput, seed, randomBytes)
      : tweetnacl.sign.detached(signingInput, signing.secretKey));
  } finally {
    signing.secretKey.fill(0);
  }
  return post<{ token?: string; error?: string }>('/v1/auth', {
    proofSuite, challengeId: challenge.challengeId, publicKey: privacyKit.encodeBase64(Uint8Array.from(signing.publicKey)),
    signature: privacyKit.encodeBase64(signature), ...binding,
    ...(credentialKind === 'terminal' ? { credentialKind } : {}), ...input.body,
  });
}

async function signInTestRecoveryKey<T extends TestSigningAuth>(
  baseUrl: string, auth: T, credentialKind: 'account' | 'terminal',
  proofSuite: KeyChallengeProofSuite = 'ed25519',
  requestJson = fetchJson,
  options?: Readonly<{ requireExistingAccount: true; expectedServerId?: string }>,
): Promise<T> {
  const label = credentialKind === 'terminal' ? 'Terminal' : 'Account';
  const response = await redeemTestHomeKey(baseUrl, auth.accountSigningSeed, {
    label, credentialKind, proofSuite, requestJson,
    ...(options ? { ...options, redirect: 'error', expectedOrigin: options.expectedServerId ? undefined : new URL(baseUrl).origin } : {}),
  });
  if (response.status !== 200 || !response.data?.token) throw new Error(`${label} login failed (${response.status})`);
  return { ...auth, token: response.data.token };
}

type BeforeTestAuthProvisioning = (accountSigningSeed: Uint8Array) => Promise<void>;
type TestAuthProvisioningOptions = Readonly<{
  allowPlain?: true;
  beforeProvision?: BeforeTestAuthProvisioning;
}>;

/** Provision an E2EE test Account only after the caller has saved its recovery material. */
export function createTestAuthWithRecoveryCustody(
  baseUrl: string, beforeProvision: BeforeTestAuthProvisioning,
): Promise<TestAuth> {
  return createTestAuth(baseUrl, { beforeProvision });
}

export function createTestAuth(baseUrl: string, options: { allowPlain?: never; beforeProvision?: BeforeTestAuthProvisioning }): Promise<TestAuth>;
export function createTestAuth(baseUrl: string, options: TestAuthProvisioningOptions): Promise<TestSigningAuth | TestAuth>;
export function createTestAuth(baseUrl: string): Promise<TestAuth>;
export async function createTestAuth(baseUrl: string, options?: TestAuthProvisioningOptions): Promise<TestSigningAuth | TestAuth> {
  const accountSigningSeed = Uint8Array.from(randomBytes(tweetnacl.sign.seedLength));
  if (options?.beforeProvision) await options.beforeProvision(accountSigningSeed);
  const kp = tweetnacl.sign.keyPair.fromSeed(accountSigningSeed);
  const secretKey = Uint8Array.from(kp.secretKey);
  const create = (binding?: { contentPublicKey: string; contentPublicKeySig: string }) =>
    redeemTestHomeKey(baseUrl, accountSigningSeed, { ...(binding ? { body: binding } : {}) });
  const requireToken = (res: Awaited<ReturnType<typeof create>>) => {
    if (res.status !== 200 || typeof res.data?.token !== 'string' || res.data.token.length === 0) {
      throw new Error(`Failed to create test auth token (status=${res.status})`);
    }
    return { token: res.data.token, publicKeyBase64: privacyKit.encodeBase64(Uint8Array.from(kp.publicKey)), accountSigningSeed };
  };

  if (options?.allowPlain) {
    const provisioned = await create();
    // The server's admission decision says whether fresh provisioning needs a content binding.
    if (provisioned.status !== 400 || provisioned.data?.error !== 'content_public_key_required') {
      return requireToken(provisioned);
    }
  }

  const accountMachineKey = deriveAccountMachineKeyFromRecoverySecret(accountSigningSeed);
  const contentPublicKey = Uint8Array.from(
    tweetnacl.box.keyPair.fromSecretKey(accountMachineKey).publicKey,
  );
  const contentPublicKeySig = signAccountContentKeyBindingV1({
    accountSigningSecretKey: secretKey,
    contentPublicKey,
  });

  const provisioned = await create({
    contentPublicKey: privacyKit.encodeBase64(contentPublicKey),
    contentPublicKeySig: privacyKit.encodeBase64(contentPublicKeySig),
  });
  return { ...requireToken(provisioned), accountMachineKey };
}

export async function createTestAuthMtls(
  baseUrl: string,
  identity: {
    email?: string;
    upn?: string;
    subject?: string;
    fingerprint?: string;
    issuer?: string;
    provisionPlain?: true;
  },
): Promise<TestAuthMtls> {
  const headers: Record<string, string> = {};
  if (typeof identity.email === 'string' && identity.email.trim()) {
    headers['x-happier-client-cert-email'] = identity.email.trim();
  }
  if (typeof identity.upn === 'string' && identity.upn.trim()) {
    headers['x-happier-client-cert-upn'] = identity.upn.trim();
  }
  if (typeof identity.subject === 'string' && identity.subject.trim()) {
    headers['x-happier-client-cert-subject'] = identity.subject.trim();
  }
  if (typeof identity.fingerprint === 'string' && identity.fingerprint.trim()) {
    headers['x-happier-client-cert-sha256'] = identity.fingerprint.trim();
  }
  if (typeof identity.issuer === 'string' && identity.issuer.trim()) {
    headers['x-happier-client-cert-issuer'] = identity.issuer.trim();
  }

  const res = await fetchJson<{ token?: string; success?: boolean; error?: unknown }>(`${baseUrl}/v1/auth/mtls`, {
    method: 'POST',
    headers: identity.provisionPlain ? { ...headers, 'Content-Type': 'application/json' } : headers,
    ...(identity.provisionPlain ? { body: JSON.stringify({ provisionPlain: true }) } : {}),
    timeoutMs: 15_000,
  });

  if (res.status !== 200 || res.data?.success !== true || typeof res.data?.token !== 'string' || res.data.token.length === 0) {
    throw new Error(`Failed to create test mTLS auth token (status=${res.status})`);
  }

  return { token: res.data.token };
}
