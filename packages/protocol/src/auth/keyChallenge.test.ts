import { describe, expect, it } from 'vitest';
import { z } from '../zodRuntimePolicy.js';

import {
  KeyChallengeAuthRequestSchema,
  KeyChallengeV2IssueResponseSchema,
  createExpectedAccountKeyChallengeSigningInputV1,
  canonicalizeKeyChallengeV2AudienceOrigin,
  createKeyChallengeProofSigningInputV3,
} from './keyChallenge.js';

describe('auth/keyChallenge', () => {
  it('strictly parses the additive expected Account login binding', () => {
    const request = {
      publicKey: 'signing-public-key',
      challenge: 'challenge',
      signature: 'signature',
      contentPublicKey: 'content-public-key',
      contentPublicKeySig: 'content-public-key-signature',
      expectedAccountId: 'account-123',
    };

    expect(KeyChallengeAuthRequestSchema.parse(request)).toEqual(request);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      extra: true,
    }).success).toBe(false);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      expectedAccountId: '',
    }).success).toBe(false);
  });

  it('accepts the strict v2 redemption envelope without a client-chosen nonce', () => {
    const request = {
      challengeId: 'challenge-123',
      publicKey: 'signing-public-key',
      signature: 'signature',
      proofSuite: 'ed25519',
    };

    expect(KeyChallengeAuthRequestSchema.parse(request)).toEqual(request);
    expect(KeyChallengeAuthRequestSchema.parse({ ...request, credentialKind: 'terminal' })).toEqual({
      ...request, credentialKind: 'terminal',
    });
    expect(KeyChallengeAuthRequestSchema.safeParse({ ...request, credentialKind: 'account' }).success).toBe(false);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      nonce: 'client-controlled-nonce',
    }).success).toBe(false);
  });

  it('accepts only an affirmative existing-Account constraint on v2 redemption', () => {
    const request = {
      challengeId: 'challenge-123',
      publicKey: 'signing-public-key',
      signature: 'signature',
      proofSuite: 'ed25519',
      requireExistingAccount: true,
    } as const;

    expect(KeyChallengeAuthRequestSchema.parse(request)).toEqual(request);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      requireExistingAccount: false,
    }).success).toBe(false);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      publicKey: 'signing-public-key',
      challenge: 'challenge',
      signature: 'signature',
      requireExistingAccount: true,
    }).success).toBe(false);
  });

  it('requires the current issued challenge wire to name its proof suite', () => {
    const request = {
      challengeId: 'challenge-123',
      publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      signature: 'A'.repeat(86) + '==',
    };
    expect(KeyChallengeAuthRequestSchema.safeParse(request).success).toBe(false);
    expect(KeyChallengeAuthRequestSchema.safeParse({ ...request, proofSuite: 'ed25519' }).success).toBe(true);
  });

  it('admits a full-size ML-DSA-65 proof only on the server-issued challenge envelope', () => {
    const request = {
      challengeId: 'challenge-123',
      publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      proofSuite: 'ml-dsa-65',
      signature: 'A'.repeat(4412),
    };

    expect(KeyChallengeAuthRequestSchema.safeParse(request).success).toBe(true);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      signature: request.signature + 'A',
    }).success).toBe(false);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      signature: request.signature.slice(1),
    }).success).toBe(false);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      publicKey: request.publicKey,
      proofSuite: request.proofSuite,
      signature: request.signature,
      challenge: 'client-controlled-nonce',
    }).success).toBe(false);
  });

  it('accepts only the strict Team invitation admission carrier on key redemption', () => {
    const request = {
      challengeId: 'challenge-123',
      publicKey: 'signing-public-key',
      signature: 'signature',
      proofSuite: 'ed25519',
      admission: { kind: 'team_invitation', token: 'A'.repeat(43) },
    };

    expect(KeyChallengeAuthRequestSchema.parse(request)).toEqual(request);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      admission: { ...request.admission, destination: '/teams/team-1' },
    }).success).toBe(false);
    expect(KeyChallengeAuthRequestSchema.safeParse({
      ...request,
      admission: { kind: 'team_invitation', token: 'too-short' },
    }).success).toBe(false);
  });

  it('encodes an issued challenge with its canonical Home audience', () => {
    const audience = { origin: 'https://server.example.test', serverIdentityId: 'srv_home' };
    const wire = {
      challengeId: 'challenge-123',
      nonce: 'nonce-abc',
      issuedAt: '2026-08-22T12:00:00.000Z',
      expiresAt: '2026-08-22T12:05:00.000Z',
      audience,
    };
    const issued = KeyChallengeV2IssueResponseSchema.parse({
      ...wire,
      audience: { ...audience, serverIdentityId: ' srv_home ' },
    });
    expect(z.encode(KeyChallengeV2IssueResponseSchema, issued)).toEqual(wire);
    expect(KeyChallengeV2IssueResponseSchema.safeParse({
      ...wire, audience: { ...audience, serverIdentityId: 'not-a-home-id' },
    }).success).toBe(false);
  });

  it('uses canonical issue facts in the explicit Ed25519 signing input', () => {
    const issue = KeyChallengeV2IssueResponseSchema.parse({
      challengeId: 'challenge-123',
      nonce: 'nonce-abc',
      issuedAt: '2026-08-22T12:00:00.000Z',
      expiresAt: '2026-08-22T12:05:00.000Z',
      audience: {
        origin: 'https://server.example.test',
        serverIdentityId: 'srv_challenge_1',
      },
    });
    const sign = (challenge: Parameters<typeof createKeyChallengeProofSigningInputV3>[0]['challenge']) =>
      createKeyChallengeProofSigningInputV3({
        proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator: new Uint8Array(32), challenge,
      });
    const baseline = sign(issue);

    expect(
      canonicalizeKeyChallengeV2AudienceOrigin(
        'https://server.example.test/api?ignored=1',
      ),
    ).toBe('https://server.example.test');
    expect(
      sign({
        ...issue,
        audience: {
          ...issue.audience,
          origin: 'https://other.example.test',
        },
      }),
    ).not.toEqual(baseline);
    expect(
      sign({
        ...issue,
        challengeId: 'challenge-456',
      }),
    ).not.toEqual(baseline);
    expect(
      sign({
        ...issue,
        expectedAccountId: 'account-123',
      }),
    ).not.toEqual(baseline);
    expect(
      sign({
        ...issue,
        requireExistingAccount: true,
      }),
    ).not.toEqual(baseline);
    expect(
      new TextDecoder().decode(baseline),
    ).toContain('happier:key-challenge-proof:v3');
  });

  it('pins the ML-DSA transcript to the Home, locator, purpose, output role and continuation', () => {
    const locator = new Uint8Array(32);
    const challenge = {
      challengeId: 'challenge-123',
      nonce: 'nonce-abc',
      issuedAt: '2026-08-22T12:00:00.000Z',
      expiresAt: '2026-08-22T12:05:00.000Z',
      audience: {
        origin: 'https://server.example.test',
        serverIdentityId: 'srv_challenge_1',
      },
      expectedAccountId: 'account-123',
      requireExistingAccount: true,
    } as const;
    const proof = { proofSuite: 'ml-dsa-65', purpose: 'account', credentialKind: 'terminal', locator, challenge } as const;

    expect(new TextDecoder().decode(createKeyChallengeProofSigningInputV3(proof))).toBe(
      '{"challenge":{"audience":{"origin":"https://server.example.test","serverIdentityId":"srv_challenge_1"},"challengeId":"challenge-123","expectedAccountId":"account-123","expiresAt":"2026-08-22T12:05:00.000Z","issuedAt":"2026-08-22T12:00:00.000Z","nonce":"nonce-abc","requireExistingAccount":true},"credentialKind":"terminal","domain":"happier:key-challenge-proof:v3","locator":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","proofSuite":"ml-dsa-65","purpose":"account"}',
    );
    const first = createKeyChallengeProofSigningInputV3({ ...proof, continuation: 'digest-one' });
    expect(first).not.toEqual(createKeyChallengeProofSigningInputV3({ ...proof, continuation: 'digest-two' }));
    expect(first).not.toEqual(createKeyChallengeProofSigningInputV3({ ...proof, continuation: 'digest-one', credentialKind: 'account' }));
    expect(first).not.toEqual(createKeyChallengeProofSigningInputV3({ ...proof, continuation: 'digest-one', proofSuite: 'ed25519' }));
    expect(() => createKeyChallengeProofSigningInputV3({ ...proof, locator: locator.slice(1) })).toThrow();
  });

  it('binds both the existing challenge and expected Account id in a domain-separated input', () => {
    const challenge = new Uint8Array([0, 1, 2, 255]);
    const baseline = createExpectedAccountKeyChallengeSigningInputV1({
      challenge,
      expectedAccountId: 'account-123',
    });

    expect(baseline).not.toEqual(challenge);
    expect(
      createExpectedAccountKeyChallengeSigningInputV1({
        challenge: new Uint8Array([0, 1, 3, 255]),
        expectedAccountId: 'account-123',
      }),
    ).not.toEqual(baseline);
    expect(
      createExpectedAccountKeyChallengeSigningInputV1({
        challenge,
        expectedAccountId: 'account-456',
      }),
    ).not.toEqual(baseline);
    expect(
      new TextDecoder().decode(baseline),
    ).toContain('happier.key-challenge.expected-account.v1');
  });
});
