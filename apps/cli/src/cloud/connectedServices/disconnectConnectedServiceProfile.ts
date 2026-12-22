import type { ConnectedServiceId } from '@happier-dev/protocol';

import type { ApiClient } from '@/api/api';

export type DisconnectConnectedServiceProfileApi = Pick<
  ApiClient,
  | 'getAccountEncryptionMode'
  | 'getConnectedServiceCredentialPlain'
  | 'getConnectedServiceCredentialSealed'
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

  const current = mode === 'plain'
    ? await api.getConnectedServiceCredentialPlain({ serviceId, profileId })
    : await api.getConnectedServiceCredentialSealed({ serviceId, profileId });
  if (!current) return 'not_found';
  if (!current.credentialRevision) throw new Error('Server update required to remove this credential safely.');

  await api.deleteConnectedServiceCredential({
    serviceId,
    profileId,
    mode,
    expectedCredentialRevision: current.credentialRevision,
    ...(params.cleanupGroupReferences ? { cleanupGroupReferences: true } : {}),
  });
  return 'removed';
}
