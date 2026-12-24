import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { createKeyChallengeProofSigningInputV3 } from '@happier-dev/protocol/auth/keyChallenge';

import { signHomeKeyChallenge } from '../../../../scripts/release/release-assets-e2e/bin/homeKeySignIn.cjs';

describe('the sign-in of scripts without workspace packages', () => {
  it.each(['https://home.example.test', null])('signs the bytes a Home verifies (address %s)', (origin) => {
    const seed = new Uint8Array(32).fill(7);
    const challenge = {
      challengeId: 'challenge-1', nonce: 'nonce-"1"', issuedAt: '2026-08-22T12:00:00.000Z', expiresAt: '2026-08-22T12:05:00.000Z',
      audience: { serverIdentityId: 'srv_script_home', origin },
    };
    const body = signHomeKeyChallenge(challenge, seed);
    const locator = tweetnacl.sign.keyPair.fromSeed(seed).publicKey;
    expect(body).toMatchObject({ proofSuite: 'ed25519', challengeId: 'challenge-1', publicKey: Buffer.from(locator).toString('base64') });
    expect(tweetnacl.sign.detached.verify(createKeyChallengeProofSigningInputV3({
      proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator, challenge,
    }), new Uint8Array(Buffer.from(body.signature, 'base64')), locator)).toBe(true);
  });
});
