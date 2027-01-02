import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';

import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixtureHomeOrigin = 'http://127.0.0.1:3000';

const httpBoundary = vi.hoisted(() => ({
  requestBody: null as Record<string, unknown> | null,
}));

vi.mock('./http', () => ({
  fetchJson: vi.fn(async (url: string, init: RequestInit) => {
    if (url === `${fixtureHomeOrigin}/v1/auth/challenge`) {
      expect(init.method).toBe('POST');
      return { status: 200, data: {
        challengeId: 'fixture-challenge',
        nonce: 'fixture-nonce',
        issuedAt: '2026-08-22T12:00:00.000Z',
        expiresAt: '2026-08-22T12:05:00.000Z',
        audience: { origin: fixtureHomeOrigin, serverIdentityId: 'srv_home' },
      } };
    }
    expect(url).toBe(`${fixtureHomeOrigin}/v1/auth`);
    expect(init.method).toBe('POST');
    httpBoundary.requestBody = JSON.parse(String(init.body)) as Record<string, unknown>;
    return { status: 200, data: { token: 'test-token' } };
  }),
}));

import { createTestAuth } from './auth';

describe('createTestAuth', () => {
  beforeEach(() => {
    httpBoundary.requestBody = null;
  });

  it('registers the canonical public key and fingerprint for its Account machine secret', async () => {
    const auth = await createTestAuth(fixtureHomeOrigin);
    const canonicalPublicKey = Uint8Array.from(
      tweetnacl.box.keyPair.fromSecretKey(auth.accountMachineKey).publicKey,
    );

    expect(httpBoundary.requestBody).toMatchObject({ challengeId: 'fixture-challenge', proofSuite: 'ed25519' });
    const encodedPublicKey = httpBoundary.requestBody?.contentPublicKey;
    expect(encodedPublicKey).toBe(privacyKit.encodeBase64(canonicalPublicKey));
    expect(
      computeContentPublicKeyFingerprint(
        privacyKit.decodeBase64(String(encodedPublicKey)),
      ),
    ).toBe(computeContentPublicKeyFingerprint(canonicalPublicKey));
  });
});
