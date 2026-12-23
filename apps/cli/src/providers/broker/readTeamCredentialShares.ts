import { createTeamCredentialShareStoreV1, TEAM_CREDENTIAL_SHARES_KV_KEY_V1, type TeamCredentialSharesV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { createCliAccountKvJsonTransport, resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import type { StoredCredentials } from '@/persistence';

/**
 * This Account's own record of what it shared. The admitted Account mode decides whether one is
 * needed; its owner admits Plain only while this computer holds no active Account keys.
 */
export async function readTeamCredentialShares(input: Readonly<{
  credentials: StoredCredentials;
  serverBaseUrl: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ mode: 'plain' } | { mode: 'e2ee'; shares: TeamCredentialSharesV1 }>> {
  const { credentials } = input;
  const authorization = { Authorization: `Bearer ${credentials.token}` };
  const storage = await resolveCliAccountContentStorageContext({ credentials,
    serverBaseUrl: input.serverBaseUrl, authorizationHeaders: authorization, usage: 'identity', signal: input.signal });
  if (storage.mode === 'plain') return { mode: 'plain' };
  const shares = await createTeamCredentialShareStoreV1(createCliAccountKvJsonTransport({
    credentials, key: TEAM_CREDENTIAL_SHARES_KV_KEY_V1, serverBaseUrl: input.serverBaseUrl,
    signal: input.signal, readStorage: storage, resolveAuthorizationHeaders: () => authorization,
  })).read();
  return { mode: 'e2ee', shares };
}
