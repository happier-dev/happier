import * as React from 'react';

import { useStoredAccountServiceSignIn } from '@/components/account/auth/useAccountServiceSignedInName';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { resolveStorePublishDestinations } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSelectedAccountServiceEndpoint, subscribeAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

/** Share and My listings use the same Home and connected Account Service destinations. */
export function useStorePublishDestinations(scope: ServerAccountScope | null, enabled = true) {
  const serverId = enabled ? scope?.serverId : undefined;
  const homeCommunityIndexEnabled = useFeatureEnabled(serverId ? 'communityIndex' : null, { scopeKind: 'spawn', serverId });
  const cloudCommunityPublishEnabled = useFeatureEnabled(serverId ? 'happierCloud.publishToCommunity' : null, { scopeKind: 'spawn', serverId });
  const service = React.useSyncExternalStore(subscribeAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint);
  const signIn = useStoredAccountServiceSignIn(cloudCommunityPublishEnabled ? service : { url: '' });
  const destinations = React.useMemo(() => scope && enabled ? resolveStorePublishDestinations({
    scope,
    homeCommunityIndexEnabled,
    cloudCommunityPublishEnabled,
    homeLabel: t('capabilities.store.community.publish.listedOnValue'),
    accountServiceLabel: t('capabilities.store.community.publish.destinationAccountService'),
    accountServiceTarget: signIn.signedIn && service.serverIdentityId
      ? { endpoint: service.url, serverIdentityId: service.serverIdentityId }
      : null,
  }) : [], [scope, enabled, homeCommunityIndexEnabled, cloudCommunityPublishEnabled, service, signIn.signedIn]);
  return {
    destinations,
    loading: cloudCommunityPublishEnabled && !!service.serverIdentityId && signIn.credentialReadKind === null,
  };
}
