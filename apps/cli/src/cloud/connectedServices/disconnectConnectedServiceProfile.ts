import type { ConnectedServiceId } from '@happier-dev/protocol';

import type { ApiClient } from '@/api/api';

export type DisconnectConnectedServiceProfileApi = Pick<
  ApiClient,
  | 'getAccountEncryptionMode'
  | 'getConnectedServiceCredentialPlain'
  | 'getConnectedServiceCredentialSealed'
  | 'listConnectedServiceProfiles'
  | 'deleteConnectedServiceCredential'
>;

/**
 * Removes a stored connected-service profile behind the credential revision guard.
 * Returns `not_found` when the profile has no stored credential.
 */
export async function disconnectConnectedServiceProfile(params: Readonly<{
  api: DisconnectConnectedServiceProfileApi;
  serviceId: ConnectedServiceId;
  profileId: string;
  cleanupGroupReferences?: boolean;
}>): Promise<'removed' | 'not_found'> {
  const { api, serviceId, profileId } = params;
  const mode = await api.getAccountEncryptionMode({ refresh: true });
  if (mode !== 'e2ee' && mode !== 'plain') {
    throw new Error('Cannot remove a connected service credential while account encryption mode is unknown');
  }

  const readCredential = () => mode === 'plain'
    ? api.getConnectedServiceCredentialPlain({ serviceId, profileId })
    : api.getConnectedServiceCredentialSealed({ serviceId, profileId });
  const current = await readCredential();
  if (!current) {
    // The plain reader also returns null for a credential stored in an unsupported format.
    const { profiles } = await api.listConnectedServiceProfiles({ serviceId, forceRefresh: true });
    if (profiles.some((profile) => profile.profileId === profileId)) {
      throw new Error('This credential is stored in a format this CLI cannot remove safely. Remove it from the Happier app.');
    }
    return 'not_found';
  }
  if (!current.credentialRevision) throw new Error('Server update required to remove this credential safely.');

  await api.deleteConnectedServiceCredential({
    serviceId,
    profileId,
    mode,
    expectedCredentialRevision: current.credentialRevision,
    ...(params.cleanupGroupReferences ? { cleanupGroupReferences: true } : {}),
  });
  // A server whose connected-services gate changed between requests answers DELETE with 404 without deleting.
  if (await readCredential()) {
    throw new Error('The server reported the credential as removed, but it is still stored. Check the profile in the Happier app.');
  }
  return 'removed';
}
