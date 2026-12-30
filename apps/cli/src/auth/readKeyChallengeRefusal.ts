import {
  canonicalizeKeyChallengeV2AudienceOrigin,
  type KeyChallengeV2IssueResponse,
} from '@happier-dev/protocol/auth/keyChallenge';

import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';

/**
 * Says why this computer must not sign a Home's key challenge, or `null` when it may.
 *
 * A challenge may leave out the address only while its Home reports none. Only the address the Home itself
 * reports as configured counts there, never an inferred, saved or connected one.
 */
export async function readKeyChallengeRefusal(input: Readonly<{
  challenge: Pick<KeyChallengeV2IssueResponse, 'audience'>;
  /** The Home identity and address this computer selected. */
  serverIdentityId: string;
  serverUrl: string;
  /** Where that Home is reached now. */
  endpointUrl: string;
  redirect?: 'error';
  signal?: AbortSignal;
}>): Promise<'home-identity-mismatch' | 'home-address-mismatch' | 'challenge_unavailable' | null> {
  const { origin, serverIdentityId } = input.challenge.audience;
  if (serverIdentityId !== input.serverIdentityId) return 'home-identity-mismatch';
  if (origin !== null) {
    return origin === canonicalizeKeyChallengeV2AudienceOrigin(input.serverUrl) ? null : 'home-address-mismatch';
  }
  const reported = await observeServerFeaturesSnapshot({
    serverUrl: input.endpointUrl, redirect: input.redirect, ...(input.signal ? { signal: input.signal } : {}),
  });
  return reported.status === 'ready' && !reported.features.capabilities.server.canonicalServerUrl
    ? null : 'challenge_unavailable';
}
