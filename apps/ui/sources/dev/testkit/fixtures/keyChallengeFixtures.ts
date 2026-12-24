import type { HomeSignInKeyChallengeIssueResponse } from '@happier-dev/protocol/auth/keyChallenge';

/** What a Home answers when the App asks it for a sign-in challenge. */
export function createKeyChallengeIssueFixture(
    origin: string | null,
    serverIdentityId: string,
): HomeSignInKeyChallengeIssueResponse {
    return {
        challengeId: `challenge-${serverIdentityId}`,
        nonce: `nonce-${serverIdentityId}`,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        audience: { origin, serverIdentityId },
    };
}
