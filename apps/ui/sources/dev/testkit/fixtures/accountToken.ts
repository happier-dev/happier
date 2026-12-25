import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';

/**
 * Every renewable Account sign-in the Home issues carries an expiry (key
 * challenge: 30 days, refresh credential: 24 hours; 289c7601c56). A keyed
 * device treats an expiry-less bearer as a legacy sign-in and re-signs the key
 * challenge before each dial, so test Account tokens carry this far-future,
 * deterministic expiry unless a case models that legacy bearer explicitly.
 */
export const ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS = 4_102_444_800; // 2100-01-01

function base64Url(value: string): string {
  return globalThis
    .btoa(value)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

/**
 * A structurally real token for one Account.
 *
 * Persisted through the real credential store: the production decoder runs on
 * this, so a token this device cannot read fails here the same way a malformed
 * one fails in the app. It carries the issued-sign-in expiry by default; pass
 * `expiresAtSeconds: null` only to model a legacy expiry-less bearer.
 */
export function createAccountTokenForTests(
  accountId: string,
  options?: Readonly<{
    currentAccount?: boolean;
    signInId?: string;
    expiresAtSeconds?: number | null;
  }>,
): string {
  const exp =
    options?.expiresAtSeconds === undefined
      ? ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS
      : options.expiresAtSeconds;
  return `e30.${base64Url(
    JSON.stringify({
      sub: accountId,
      ...(options?.currentAccount
        ? {
            provenance: AuthTokenProvenanceSchema.parse({
              v: 1,
              kind: 'account',
              authority: 'present_user',
            }),
            tokenEpoch: 0,
            ...(options.signInId ? { sid: options.signInId } : {}),
          }
        : {}),
      ...(exp === null ? {} : { exp }),
    }),
  )}.signature`;
}

/** A device sign-in with its separate refresh credential, so a refused bearer can be renewed. */
export function createRenewableSignIn(accountId: string, signInId = 'test-sign-in') {
  return {
    token: createAccountTokenForTests(accountId, { currentAccount: true, signInId }),
    refreshCredential: `hpr1.${signInId}.${'a'.repeat(43)}`,
  };
}
