import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { encodeBase64 } from './base64.js';
import { deriveEd25519KeyPair } from './ed25519.js';
import {
  AccountPqEnrollmentBindingV1Schema,
  computeAccountPqEnrollmentPredecessorInstallationId,
  createAccountPqEnrollmentSigningInput,
  createAccountPqPossessionSigningInput,
  enrollAccountFromRecoverySecretV1,
  enrollAccountSigningKeyFromRecoverySecretV1,
  verifyAccountSigningKeyEnrollmentV1,
  type AccountPqEnrollmentMutationRequestV1,
  type AccountPqEnrollmentMutationResponseV1,
} from './accountPqEnrollment.js';

describe('Account PQ enrollment transcript', () => {
  const locator = new Uint8Array(32).fill(1);
  const member = 'xr4PShk9X9k2G7xJJVwALLrt5SXvTQUCKqcsAR1L-1I';
  const binding = {
    v: 1 as const,
    homeId: 'srv_account',
    accountId: 'account-1',
    ed25519Pk: encodeBase64(locator, 'base64url'),
    mlDsa65Pk: encodeBase64(new Uint8Array(1952).fill(2), 'base64url'),
    xWingDraft11Pk: encodeBase64(new Uint8Array(1216).fill(3), 'base64url'),
    predecessorInstallations: [member],
  };

  it('pins the cohort digest and both exact enrollment proof transcripts', () => {
    expect(computeAccountPqEnrollmentPredecessorInstallationId('machine-α', locator)).toBe(member);
    expect(createHash('sha256').update(createAccountPqEnrollmentSigningInput(binding)).digest('hex'))
      .toBe('c0134d7ddf6b4d88a53570531ff578fa94e00601022594b012a3dd03a4fe8d58');
    expect(createHash('sha256').update(createAccountPqPossessionSigningInput(binding)).digest('hex'))
      .toBe('5c7c4eb9109d73d9be42499f8f26de28d34082c9407c93ff799da866235f02ed');
  });

  it('requires exact wire encodings and a distinct sorted roster', () => {
    const earlier = encodeBase64(new Uint8Array(32), 'base64url');
    expect(AccountPqEnrollmentBindingV1Schema.safeParse({ ...binding, predecessorInstallations: [] }).success).toBe(true);
    expect(AccountPqEnrollmentBindingV1Schema.safeParse({ ...binding, predecessorInstallations: [earlier, member] }).success).toBe(true);
    expect(AccountPqEnrollmentBindingV1Schema.safeParse({ ...binding, predecessorInstallations: [member, earlier] }).success).toBe(false);
    expect(AccountPqEnrollmentBindingV1Schema.safeParse({ ...binding, predecessorInstallations: [member, member] }).success).toBe(false);
    expect(AccountPqEnrollmentBindingV1Schema.safeParse({ ...binding, ed25519Pk: `${binding.ed25519Pk}=` }).success).toBe(false);
    expect(AccountPqEnrollmentBindingV1Schema.safeParse({ ...binding, unrelated: true }).success).toBe(false);
  });
});

describe('Plain Account signing key enrollment', () => {
  const recoverySecret = new Uint8Array(32).fill(5);
  const expected = {
    homeId: 'srv_account', accountId: 'account-1',
    ed25519Pk: encodeBase64(deriveEd25519KeyPair(recoverySecret).publicKey, 'base64url'),
  };
  const custody = {
    homeId: expected.homeId, accountId: expected.accountId, recoverySecret,
    randomBytes: (length: number) => new Uint8Array(length).fill(6), credentialIsCurrent: async () => true,
  };

  it('proves the signing key in one request that names no content key', async () => {
    const requests: AccountPqEnrollmentMutationRequestV1[] = [];
    await enrollAccountSigningKeyFromRecoverySecretV1({ ...custody, mutate: async request => {
      requests.push(request);
      if (request.operation !== 'enroll_signing_key') throw new Error('Expected the signing key alone');
      return { status: 'signing_key_enrolled', mlDsa65Pk: request.mlDsa65Pk };
    } });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    if (request?.operation !== 'enroll_signing_key') throw new Error('Expected the signing key alone');
    expect(Object.keys(request).sort()).toEqual(['incumbentSignature', 'mlDsa65Pk', 'operation', 'possessionSignature']);
    expect(await verifyAccountSigningKeyEnrollmentV1(request, expected)).toBe(true);
    for (const other of [{ homeId: 'srv_other' }, { accountId: 'account-2' }]) {
      expect(await verifyAccountSigningKeyEnrollmentV1(request, { ...expected, ...other })).toBe(false);
    }
    // Both signatures count: neither the old key nor the new key enrolls alone.
    const swap = (signature: string) => `${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`;
    expect(await verifyAccountSigningKeyEnrollmentV1({ ...request, incumbentSignature: swap(request.incumbentSignature) }, expected)).toBe(false);
    expect(await verifyAccountSigningKeyEnrollmentV1({ ...request, possessionSignature: swap(request.possessionSignature) }, expected)).toBe(false);
  });

  it('reports a refused or different key as the typed enrollment conflict', async () => {
    for (const mlDsa65Pk of [null, encodeBase64(new Uint8Array(1952).fill(2), 'base64url')]) {
      await expect(enrollAccountSigningKeyFromRecoverySecretV1({ ...custody,
        mutate: async () => mlDsa65Pk ? { status: 'signing_key_enrolled', mlDsa65Pk } : null,
      })).rejects.toMatchObject({ code: 'account_pq_enrollment_conflict' });
    }
  });
});

describe('Recovery-secret Account PQ enrollment', () => {
  const custody = {
    homeId: 'srv_account',
    accountId: 'account-1',
    recoverySecret: new Uint8Array(32).fill(5),
    randomBytes: (length: number) => new Uint8Array(length).fill(6),
    credentialIsCurrent: async () => true,
  };
  const ready = {
    status: 'ready' as const,
    homeId: custody.homeId,
    accountId: custody.accountId,
    ed25519Pk: encodeBase64(deriveEd25519KeyPair(custody.recoverySecret).publicKey, 'base64url'),
    predecessorInstallations: [],
  };

  it('preserves the typed Home conflict when prepare returns null', async () => {
    await expect(enrollAccountFromRecoverySecretV1({
      ...custody,
      mutate: async request => {
        expect(request.operation).toBe('prepare_pq_enrollment');
        return null;
      },
    })).rejects.toMatchObject({ code: 'account_pq_enrollment_conflict' });
  });

  it.each([
    { cohort: 'unchanged', expected: ['prepare_pq_enrollment', 'enroll_pq', 'prepare_pq_enrollment'] },
    { cohort: 'changed', expected: ['prepare_pq_enrollment', 'enroll_pq', 'prepare_pq_enrollment', 'enroll_pq'] },
  ])('preserves the typed conflict after reconciling an $cohort cohort', async ({ cohort, expected }) => {
    const operations: AccountPqEnrollmentMutationRequestV1['operation'][] = [];
    await expect(enrollAccountFromRecoverySecretV1({
      ...custody,
      mutate: async request => {
        operations.push(request.operation);
        if (request.operation === 'enroll_pq') return null;
        return cohort === 'changed' && operations.length > 1
          ? { ...ready, predecessorInstallations: [encodeBase64(new Uint8Array(32).fill(7), 'base64url')] }
          : ready;
      },
    })).rejects.toMatchObject({ code: 'account_pq_enrollment_conflict' });
    expect(operations).toEqual(expected);
  });

  it('keeps a non-null ready result from submit a generic enrollment failure', async () => {
    const result = await enrollAccountFromRecoverySecretV1({
      ...custody,
      mutate: async (): Promise<AccountPqEnrollmentMutationResponseV1> => ready,
    }).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(Error);
    expect(result).not.toHaveProperty('code');
  });
});
