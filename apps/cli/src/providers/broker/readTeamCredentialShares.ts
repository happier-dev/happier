import { createTeamCredentialShareStoreV1, TEAM_CREDENTIAL_SHARES_KV_KEY_V1, type TeamCredentialSharesV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { openShareRecordForRead } from '@/api/client/readShareRecord';
import type { StoredCredentials } from '@/persistence';

/** This Account's own record of what it shared. */
export async function readTeamCredentialShares(input: Readonly<{
  credentials: StoredCredentials;
  serverBaseUrl: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ mode: 'plain' } | { mode: 'e2ee'; shares: TeamCredentialSharesV1 }>> {
  const record = await openShareRecordForRead(input, TEAM_CREDENTIAL_SHARES_KV_KEY_V1);
  return record.mode === 'plain' ? record : { mode: 'e2ee', shares: await createTeamCredentialShareStoreV1(record.transport).read() };
}
