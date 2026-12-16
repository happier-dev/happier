import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import tweetnacl from 'tweetnacl';

import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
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
  if (!installed || readAccountE2eeCustody(installed) !== 'active') return requester;
  const material = resolveCliAccountScopedCryptoMaterial(installed, 'exclude');
  if (!material?.contentRoot || material.type === 'contentRoot') return requester;
  const installedKey = resolveAccountContentSecretKey(material);
  const samePredecessorKey = tweetnacl.verify(encryption.machineKey, installedKey);
  installedKey.fill(0);
  if (!samePredecessorKey) return requester;
  if (requester.token !== installed.token
    && await input.resolveInstalledAccountId(installed) !== input.requesterAccountId) return requester;
  return preserveStoredCredentialsHostContext(requester, {
    ...requester, encryption: { ...encryption, contentRoot: material.contentRoot },
  });
}
