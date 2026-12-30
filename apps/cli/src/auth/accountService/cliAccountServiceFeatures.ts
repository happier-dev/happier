import { fetchServerFeaturesSnapshot, type FetchServerFeaturesSnapshotParams } from '@/features/serverFeaturesClient';
import { createAccountServiceTransportFetch } from '@/utils/proxy/resolveHomeTransportForUrl';

/** Observes the selected Account Service at the endpoint where sign-in will be used. */
export function fetchExactCliAccountServiceFeatures(input: Pick<
  FetchServerFeaturesSnapshotParams,
  'serverUrl' | 'signal' | 'timeoutMs' | 'fetchImpl'
>) {
  return fetchServerFeaturesSnapshot({
    ...input,
    fetchImpl: input.fetchImpl ?? createAccountServiceTransportFetch(),
    redirect: 'error',
  });
}
