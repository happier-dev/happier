import {
  fetchServerFeaturesSnapshot,
  readAuthenticatedServerIdentityIdFromFeaturesSnapshot,
  type FetchServerFeaturesSnapshotParams,
} from './serverFeaturesClient';

/**
 * The Home's own id as it names itself to this credential. Records sealed to the Account's own key
 * take it as their Home input; the signed-recipient check, not this id, decides the key.
 */
export async function readAuthenticatedHomeServerIdentityId(
  params: Pick<FetchServerFeaturesSnapshotParams, 'serverUrl' | 'token' | 'resolveAuthorizationHeaders' | 'signal' | 'timeoutMs'>,
): Promise<string | null> {
  return readAuthenticatedServerIdentityIdFromFeaturesSnapshot(
    await fetchServerFeaturesSnapshot({ ...params, projection: 'authenticated' }));
}
