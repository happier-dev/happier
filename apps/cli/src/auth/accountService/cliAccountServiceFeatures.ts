import {
  projectAuthenticationMethodCatalog,
  type ProjectedAuthenticationCatalog,
} from '@happier-dev/cli-common/authentication/authMethodCatalog';

import { fetchServerFeaturesSnapshot, type FetchServerFeaturesSnapshotParams } from '@/features/serverFeaturesClient';
import { createAccountServiceTransportFetch } from '@/utils/proxy/resolveHomeTransportForUrl';

export function projectAccountServiceKeyMethods(catalog: ProjectedAuthenticationCatalog) {
  const keyMethods = catalog.methods
    .flatMap((method, methodIndex) => method.id === 'key_challenge'
      ? method.enabledActions.flatMap((action, actionIndex) => (
      (action.id === 'login' || action.id === 'provision')
        && (action.mode === 'keyed' || action.mode === 'either')
        ? [{ action: action.id, mode: 'keyed' as const, catalogOrder: [methodIndex, actionIndex] as const }]
        : []
      ))
      : []);
  return { keyMethods, keyLoginAvailable: keyMethods.some(method => method.action === 'login') };
}

export function readAdvertisedAccountServiceKeyLogin(
  features: Extract<Awaited<ReturnType<typeof fetchServerFeaturesSnapshot>>, { status: 'ready' }>['features'],
): boolean | undefined {
  const { auth } = features.capabilities;
  // A missing catalog is defaulted to an empty legacy list by the features schema.
  if (auth.methods === undefined && auth.login.methods.length === 0) return undefined;
  return projectAccountServiceKeyMethods(projectAuthenticationMethodCatalog(features)).keyLoginAvailable;
}

/** Observes the selected Account Service at the endpoint where sign-in will be used. */
export function fetchExactCliAccountServiceFeatures(input: Pick<
  FetchServerFeaturesSnapshotParams,
  'serverUrl' | 'signal' | 'timeoutMs' | 'fetchImpl'
>) {
  return fetchServerFeaturesSnapshot({
    ...input,
    fetchImpl: input.fetchImpl ?? createAccountServiceTransportFetch({ endpoint: input.serverUrl }),
    redirect: 'error',
  });
}
