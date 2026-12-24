import { describe, expect, it } from 'vitest';
import { z } from '../zodRuntimePolicy.js';

import {
  KeyChallengeV2AuthRequestSchema,
  KeyChallengeV2IssueResponseSchema,
  canonicalizeKeyChallengeV2AudienceOrigin,
  createKeyChallengeProofSigningInputV3,
} from './keyChallenge.js';

describe('auth/keyChallenge', () => {
  it('accepts the strict v2 redemption envelope without a client-chosen nonce', () => {
    const request = {
      challengeId: 'challenge-123',
      publicKey: 'signing-public-key',
      signature: 'signature',
      proofSuite: 'ed25519',
    };

    expect(KeyChallengeV2AuthRequestSchema.parse(request)).toEqual(request);
    expect(KeyChallengeV2AuthRequestSchema.parse({ ...request, credentialKind: 'terminal' })).toEqual({
      ...request, credentialKind: 'terminal',
    });
    expect(KeyChallengeV2AuthRequestSchema.safeParse({ ...request, credentialKind: 'account' }).success).toBe(false);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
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

    expect(KeyChallengeV2AuthRequestSchema.parse(request)).toEqual(request);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
      ...request,
      requireExistingAccount: false,
    }).success).toBe(false);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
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
    expect(KeyChallengeV2AuthRequestSchema.safeParse(request).success).toBe(false);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({ ...request, proofSuite: 'ed25519' }).success).toBe(true);
  });

  it('admits a full-size ML-DSA-65 proof only on the server-issued challenge envelope', () => {
    const request = {
      challengeId: 'challenge-123',
      publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      proofSuite: 'ml-dsa-65',
      signature: 'A'.repeat(4412),
    };

    expect(KeyChallengeV2AuthRequestSchema.safeParse(request).success).toBe(true);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
      ...request,
      signature: request.signature + 'A',
    }).success).toBe(false);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
      ...request,
      signature: request.signature.slice(1),
    }).success).toBe(false);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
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

    expect(KeyChallengeV2AuthRequestSchema.parse(request)).toEqual(request);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
      ...request,
      admission: { ...request.admission, destination: '/teams/team-1' },
    }).success).toBe(false);
    expect(KeyChallengeV2AuthRequestSchema.safeParse({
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

  it('lets a Home Account proof name no address, inside the signed bytes, and never a directory one', () => {
    const challenge = {
      challengeId: 'challenge-123',
      nonce: 'nonce-abc',
      issuedAt: '2026-08-22T12:00:00.000Z',
      expiresAt: '2026-08-22T12:05:00.000Z',
      audience: { origin: null, serverIdentityId: 'srv_challenge_1' },
    } as const;
    const proof = { proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator: new Uint8Array(32), challenge } as const;

    expect(new TextDecoder().decode(createKeyChallengeProofSigningInputV3(proof))).toBe(
      '{"challenge":{"audience":{"origin":null,"serverIdentityId":"srv_challenge_1"},"challengeId":"challenge-123","expiresAt":"2026-08-22T12:05:00.000Z","issuedAt":"2026-08-22T12:00:00.000Z","nonce":"nonce-abc"},"credentialKind":"account","domain":"happier:key-challenge-proof:v3","locator":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","proofSuite":"ed25519","purpose":"account"}',
    );
    expect(() => createKeyChallengeProofSigningInputV3({ ...proof, purpose: 'account_directory' })).toThrow();
    expect(() => createKeyChallengeProofSigningInputV3({ ...proof, purpose: 'external_oauth_finalize', credentialKind: 'account_directory', continuation: 'digest-one' })).toThrow();
    const continued = createKeyChallengeProofSigningInputV3({ ...proof, purpose: 'external_oauth_finalize', continuation: 'digest-one' });
    expect(continued).not.toEqual(createKeyChallengeProofSigningInputV3({ ...proof, purpose: 'external_oauth_finalize', continuation: 'digest-two' }));
    expect(continued).not.toEqual(createKeyChallengeProofSigningInputV3({ ...proof, purpose: 'account_recovery_rotation', continuation: 'digest-one' }));

    expect(KeyChallengeV2IssueResponseSchema.parse(challenge)).toEqual(challenge);
    expect(KeyChallengeV2IssueResponseSchema.safeParse({ ...challenge, audience: { origin: null } }).success).toBe(false);
  });
});
