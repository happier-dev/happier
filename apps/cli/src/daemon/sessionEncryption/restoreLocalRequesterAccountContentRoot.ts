import tweetnacl from 'tweetnacl';

import { preserveStoredCredentialsHostContext, readAccountE2eeCustody, type StoredCredentials } from '@/persistence';

/** The predecessor requester projection omits the local Account root.
 * Account-side callers can recover it from the same authenticated Account. */
export async function restoreLocalRequesterAccountContentRoot(input: Readonly<{
  requester: StoredCredentials;
  requesterAccountId: string;
  readInstalledCredentials?: () => Promise<StoredCredentials | null | undefined>;
  resolveInstalledAccountId: (credentials: StoredCredentials) => Promise<string | null>;
}>): Promise<StoredCredentials> {
  const { requester } = input;
  const encryption = requester.encryption;
  if (encryption?.type !== 'dataKey' || encryption.contentRoot || !input.readInstalledCredentials) return requester;
  const installed = await input.readInstalledCredentials();
  const installedEncryption = installed?.encryption;
  if (!installed || installedEncryption?.type !== 'dataKey' || !installedEncryption.contentRoot
    || readAccountE2eeCustody(installed) !== 'active'
    || !tweetnacl.verify(encryption.machineKey, installedEncryption.machineKey)) return requester;
  if (requester.token !== installed.token
    && await input.resolveInstalledAccountId(installed) !== input.requesterAccountId) return requester;
  return preserveStoredCredentialsHostContext(requester, {
    ...requester, encryption: { ...encryption, contentRoot: installedEncryption.contentRoot },
  });
}
