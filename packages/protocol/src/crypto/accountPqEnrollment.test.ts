import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { encodeBase64 } from './base64.js';
import {
  AccountPqEnrollmentBindingV1Schema,
  computeAccountPqEnrollmentPredecessorInstallationId,
  createAccountPqEnrollmentSigningInput,
  createAccountPqPossessionSigningInput,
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
