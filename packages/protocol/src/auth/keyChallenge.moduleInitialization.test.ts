import { describe, expect, it } from 'vitest';

describe('auth/keyChallenge module initialization', () => {
  it('initializes the Team invitation admission schema from the direct auth entry point', async () => {
    const { KeyChallengeV2AuthRequestSchema } = await import('./keyChallenge.js');
    const request = {
      challengeId: 'challenge-123',
      proofSuite: 'ed25519',
      publicKey: 'signing-public-key',
      signature: 'signature',
      admission: {
        kind: 'team_invitation',
        token: 'A'.repeat(43),
      },
    } as const;

    expect(KeyChallengeV2AuthRequestSchema.parse(request)).toEqual(request);
  });
});
