import type { KeyChallengeProofSuite } from '@happier-dev/protocol/auth/keyChallenge';

/**
 * Proves an existing Account key without knowing which proof its Home accepts: ML-DSA-65 once the Account is
 * enrolled, ed25519 before that. Any device holding the key can enroll the Account between these two proofs, and the
 * Home then refuses both. A key already known to belong to an Account tries the stronger proof once more; a typed key
 * stops after two.
 */
export async function discoverAccountProofSuite<T>(input: Readonly<{
    redeem: (suite: KeyChallengeProofSuite) => Promise<T>;
    /** Only a refused proof leads to another one; every other answer is final. */
    isProofRefusal: (result: T) => Promise<boolean>;
    knownAccountKey: boolean;
}>): Promise<Readonly<{ result: T; suite: KeyChallengeProofSuite }>> {
    const stronger = await input.redeem('ml-dsa-65');
    if (!await input.isProofRefusal(stronger)) return { result: stronger, suite: 'ml-dsa-65' };
    const released = await input.redeem('ed25519');
    if (!input.knownAccountKey || !await input.isProofRefusal(released)) return { result: released, suite: 'ed25519' };
    return { result: await input.redeem('ml-dsa-65'), suite: 'ml-dsa-65' };
}
