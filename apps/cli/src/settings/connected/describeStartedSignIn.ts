import type { ConnectedServiceBindingsV2, ExecutionRunStartResponse, SessionModelRef } from '@happier-dev/protocol';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { abbreviateConnectedAccountId, humanizeConnectedServiceIdentity } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionModelRefProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { fetchAccountProfile } from '@/api/accountProfile';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';

import { loadConnectedAccountLabels, nameConnectedAccountPool, nameConnectedAccounts, readConversationConnectedAccountLabel } from './connectedAccountNames';

type SignIn = NonNullable<ExecutionRunStartResponse['signIn']>;

export async function describeStartedSignIn(input: Readonly<{
  connectedServices: ConnectedServiceBindingsV2 | null | undefined;
  modelSelection?: SessionModelRef | null;
  teamCredential?: boolean;
  namedDefaults?: readonly string[];
  isolatedRequester?: boolean;
  requester?: Readonly<{
    credentials: StoredCredentials;
    operationContext?: SavedSecretOperationContextV1;
    serverHttpBaseUrl: string;
    signal?: AbortSignal;
  }>;
}>): Promise<SignIn> {
  const bindings = Object.entries(input.connectedServices?.bindingsByServiceId ?? {});
  const namesContext = bindings.some(([, binding]) => binding.source === 'connected') ? input.requester : undefined;
  const [profile, labelsByKey] = namesContext ? await Promise.all([
    runWithServerHttpBaseUrl(namesContext.serverHttpBaseUrl, () => fetchAccountProfile({
      projection: 'connected-accounts', token: namesContext.credentials.token, signal: namesContext.signal,
    })).catch(() => undefined),
    loadConnectedAccountLabels(namesContext),
  ]) : [undefined, null] as const;
  const registry = readCurrentContributionRegistry();
  const resolveServiceTitle = (service: NonNullable<ReturnType<typeof parseQualifiedPluginContributionKey>>) => {
    const title = registry.connectedAccountDescriptorsById?.get(buildQualifiedPluginContributionKey(service))?.definition.title;
    return (typeof title === 'string' ? title : title?.fallback) || humanizeConnectedServiceIdentity(service.localId);
  };
  const names = nameConnectedAccounts({ accounts: profile?.connectedAccountsV4 ?? [], labelsByKey,
    audience: 'conversation', resolveServiceTitle });
  const result: SignIn = [];
  const modelSource = input.modelSelection && 'source' in input.modelSelection ? input.modelSelection.source : undefined;
  if (input.teamCredential || modelSource === 'team_resource') result.push({ label: 'Team credentials' });
  else if (input.modelSelection && readSessionModelRefProviderConnectionId(input.modelSelection)) {
    result.push({ label: 'Provider connection' });
  }
  for (const [serviceKey, binding] of bindings) {
    if (binding.source === 'native') continue;
    if (binding.source === 'team_resource') {
      result.push({ label: 'Team credentials' });
      continue;
    }
    const service = parseQualifiedPluginContributionKey(serviceKey);
    if (!service) continue;
    const serviceTitle = readConversationConnectedAccountLabel(resolveServiceTitle(service)) ?? 'Connected';
    if (binding.selection === 'group') {
      const group = profile?.connectedAccountGroupsV4.find(({ ref }) =>
        buildQualifiedPluginContributionKey(ref.service) === serviceKey && ref.groupId === binding.groupId);
      const name = group ? nameConnectedAccountPool(group, labelsByKey) : undefined;
      const shortId = readConversationConnectedAccountLabel(binding.groupId) && abbreviateConnectedAccountId(binding.groupId);
      result.push({ label: [`${serviceTitle} pool`, shortId].filter(Boolean).join(' '), ...(name ? { name } : {}) });
    } else {
      const key = connectedEntitySubjectKeyV1({ kind: 'account', account: { service, accountId: binding.profileId } });
      const name = readConversationConnectedAccountLabel(names.get(key)?.primaryLabel);
      const shortId = readConversationConnectedAccountLabel(binding.profileId) && abbreviateConnectedAccountId(binding.profileId);
      result.push({ label: [`${serviceTitle} account`, shortId].filter(Boolean).join(' '), ...(name ? { name } : {}) });
    }
  }
  for (const serviceKey of input.namedDefaults ?? []) {
    if (input.connectedServices?.bindingsByServiceId[serviceKey]) continue;
    const service = parseQualifiedPluginContributionKey(serviceKey);
    const title = service ? readConversationConnectedAccountLabel(resolveServiceTitle(service)) : null;
    result.push({ label: title ? `${title} saved sign-in` : 'Saved connected sign-in' });
  }
  if (result.length) return result;
  if (modelSource === 'connected_account') return [{ label: 'Connected account' }];
  return [{ label: input.isolatedRequester ? 'Your own sign-in on this computer' : 'This computer’s own sign-in' }];
}
