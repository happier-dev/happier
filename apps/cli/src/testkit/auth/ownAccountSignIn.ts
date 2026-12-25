import { join } from 'node:path';

import { configuration } from '@/configuration';
import { writeStoredCredentialsForServerId, type AccountEncryptionCredentials } from '@/persistence';

/**
 * Signs this computer in as `accountId` with these Account keys, in the file the daemon reads them from. Own work takes
 * its keys from there, never from the request. Returns the undo.
 */
export async function installOwnAccountSignIn(input: Readonly<{
  directory: string; serverId: string; accountId: string; encryption: AccountEncryptionCredentials | null;
}>): Promise<() => void> {
  const { serversDir } = configuration;
  Object.assign(configuration, { serversDir: join(input.directory, 'servers') });
  const token = `e30.${Buffer.from(JSON.stringify({ sub: input.accountId, session: `${input.accountId}-terminal`, tokenEpoch: 1,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.fixture`;
  await writeStoredCredentialsForServerId(input.serverId, { token, encryption: input.encryption, credentialProvenance: 'stored_session' });
  return () => { Object.assign(configuration, { serversDir }); };
}
