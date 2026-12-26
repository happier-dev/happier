import { configuration } from '@/configuration';
import { decodeStoredCredentials, type StoredCredentials } from '@/persistence';
import { readRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { logger } from '@/ui/logger';

import { createRequesterSessionCredentialCustody } from '../sessionEncryption/requesterSessionCredentials';
import type { StoppedScopedSession } from '../sessionRegistry';
import { readScopedSessionGrants } from '../spawn/readScopedSessionGrants';
import type { ScopedSessionRequester } from '../spawn/scopedSessionLaunch';

/** Keeps the sign-in another person sent for their scoped Session, under this Machine's own name for their Home. */
export async function keepScopedSessionSignIn(input: Readonly<{
  sessionId: string;
  requester: Pick<ScopedSessionRequester, 'attribution' | 'homeServerIdentityId'>;
  custodianAccountId: string;
  credentials: StoredCredentials;
  materializationKey: string | undefined;
}>): ReturnType<typeof createRequesterSessionCredentialCustody> {
  const attribution = { ...input.requester.attribution, serverId: configuration.activeServerId };
  const actionChoices = readRequesterActionChoices(attribution.accountId);
  return await createRequesterSessionCredentialCustody({ happyHomeDir: configuration.happyHomeDir, sessionId: input.sessionId, attribution,
    credentials: input.credentials, homeServerIdentityId: input.requester.homeServerIdentityId,
    machineAdmission: { custodianAccountId: input.custodianAccountId },
    ...(actionChoices ? { actionChoices } : {}),
    ...(input.materializationKey ? { materializationKey: input.materializationKey } : {}) });
}

/**
 * Before a stopped Session runs again: its person's sign-in ended while their access was Restricted, and their own device
 * brought a new one with the message. Only a Session whose start brought one gets it, and it opens with that Session's key.
 */
export async function renewScopedSessionSignIn(home: Parameters<typeof readScopedSessionGrants>[0],
  { sessionId, scopedSessionRequester: requester, respawn }: StoppedScopedSession): Promise<void> {
  const { start, sessionKeyDigest } = requester;
  if (!start?.binding.sealsRequesterSignIn || !sessionKeyDigest) return;
  try {
    const brought = await readScopedSessionGrants(home, sessionId, requester, { bringsSignIn: true });
    if (!brought || !('grants' in brought)) return;
    const credentials = brought.grants.signIn && decodeStoredCredentials(brought.grants.signIn);
    if (credentials) await keepScopedSessionSignIn({ sessionId, requester, custodianAccountId: brought.authorization.binding.custodianAccountId,
      credentials, materializationKey: respawn.connectedServiceMaterializationIdentityV1?.id });
  } catch (error) {
    // The Session runs all the same, and the next start tries again.
    logger.warn('[DAEMON RUN] A Session\'s sign-in could not be renewed', { sessionId, error: error instanceof Error ? error.message : String(error) });
  }
}
