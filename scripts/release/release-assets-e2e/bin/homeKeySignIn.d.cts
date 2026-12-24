export function signHomeKeyChallenge(
  challenge: Readonly<{ challengeId: string }> & Readonly<Record<string, unknown>>,
  seed?: Uint8Array,
): { proofSuite: 'ed25519'; challengeId: string; publicKey: string; signature: string };
