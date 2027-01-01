import {
  fetchServerFeaturesSnapshot,
  readAuthenticatedServerIdentityIdFromFeaturesSnapshot,
  type FetchServerFeaturesSnapshotParams,
  type CliServerFeaturesSnapshot,
} from './serverFeaturesClient';

/**
 * The Home's own id as it names itself to this credential. Records sealed to the Account's own key
 * take it as their Home input; the signed-recipient check, not this id, decides the key.
 */
export async function readAuthenticatedHomeServerIdentityId(
  params: Pick<FetchServerFeaturesSnapshotParams, 'serverUrl' | 'token' | 'resolveAuthorizationHeaders' | 'signal' | 'timeoutMs'>,
  observe?: (snapshot: CliServerFeaturesSnapshot) => void,
): Promise<string | null> {
  const snapshot = await fetchServerFeaturesSnapshot({ ...params, projection: 'authenticated' });
  observe?.(snapshot);
  return readAuthenticatedServerIdentityIdFromFeaturesSnapshot(snapshot);
}
