import * as React from 'react';
import type { StorePublishedAsV1 } from '@happier-dev/protocol/registries';

import { useStoredAccountServiceSignIn } from '@/components/account/auth/useAccountServiceSignedInName';
import { resolveFeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveStorePublishDestinations, storePublishDestinationForListing } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { formatAccountServiceHost, normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  areServerProfileIdentifiersEquivalent, getServerProfileById, resolveSelectedAccountServiceEndpoint, subscribeAccountServiceEndpoint,
} from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import { useAccountServiceCommunity } from './useAccountServiceCommunity';

/** Share and My listings use the same Home and connected Account Service destinations. */
export function useStorePublishDestinations(scope: ServerAccountScope | null, enabled = true) {
  const serverId = enabled ? scope?.serverId : undefined;
  const homeCommunityIndexEnabled = useFeatureEnabled(serverId ? 'communityIndex' : null, { scopeKind: 'spawn', serverId });
  const cloudCommunityPublishEnabled = useFeatureEnabled(serverId ? 'happierCloud.publishToCommunity' : null, { scopeKind: 'spawn', serverId });
  const service = React.useSyncExternalStore(subscribeAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint);
  const signIn = useStoredAccountServiceSignIn(cloudCommunityPublishEnabled ? service : { url: '' });
  const community = useAccountServiceCommunity(service, cloudCommunityPublishEnabled && signIn.signedIn === true && !!service.serverIdentityId);
  const destinations = React.useMemo(() => scope && enabled ? resolveStorePublishDestinations({
    scope,
    homeCommunityIndexEnabled,
    cloudCommunityPublishEnabled,
    homeLabel: t('capabilities.store.community.publish.listedOnValue'),
    accountServiceLabel: t('capabilities.store.community.publish.destinationAccountService'),
    accountServiceTarget: signIn.signedIn && community.open && service.serverIdentityId
      ? { endpoint: service.url, serverIdentityId: service.serverIdentityId }
      : null,
  }) : [], [scope, enabled, homeCommunityIndexEnabled, cloudCommunityPublishEnabled, service, signIn.signedIn, community.open]);
  return {
    destinations,
    refreshCommunity: community.refresh,
    loading: cloudCommunityPublishEnabled && !!service.serverIdentityId && signIn.credentialReadKind === null || community.reading,
    /** Why a person signed in to the community's server cannot publish there: it does not offer it (yet), or it gave no answer. */
    communityRefusal: !cloudCommunityPublishEnabled || signIn.signedIn !== true || community.reading || community.open ? null
      : community.answered ? 'notOpen' as const : 'unreachable' as const,
  };
}

/**
 * The Store a private item was already published to, when it is not among the destinations offered for it: its name, why
 * it can't be used now, and the destination itself once it can. Null when nothing is asked.
 */
export function useSavedStoreDestination(scope: ServerAccountScope, publishedAs: StorePublishedAsV1 | undefined) {
  const { serverId } = scope;
  const live = useStorePublishDestinations(scope, publishedAs !== undefined);
  const onHome = publishedAs !== undefined && areServerProfileIdentifiersEquivalent(serverId, publishedAs.indexUrl);
  const arm = resolveFeatureAvailabilityArm(useFeatureDecision(
    publishedAs ? onHome ? 'communityIndex' : 'happierCloud.publishToCommunity' : null, { scopeKind: 'spawn', serverId },
  ));
  const service = React.useSyncExternalStore(subscribeAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint);
  const [asking, setAsking] = React.useState(false);
  const { refreshCommunity } = live;
  const homeUnknown = arm === 'unknown';
  const retry = React.useCallback(() => {
    if (!homeUnknown) return refreshCommunity();
    setAsking(true);
    void getServerFeaturesSnapshot({ serverId, force: true }).finally(() => setAsking(false));
  }, [homeUnknown, refreshCommunity, serverId]);
  if (!publishedAs) return null;
  // Another service's refusal says nothing about the one this listing is on.
  const selected = !onHome && service.url && normalizeAccountDirectoryEndpoint(service.url) === normalizeAccountDirectoryEndpoint(publishedAs.indexUrl);
  const label = onHome ? t('capabilities.store.community.publish.listedOnValue')
    : selected ? t('capabilities.store.community.publish.destinationAccountService') : formatAccountServiceHost(publishedAs.indexUrl);
  const problem = asking || arm === 'checking' ? 'checking' as const
    : homeUnknown ? 'unreachable' as const
    : arm !== 'available' ? 'off' as const
    : live.loading ? 'checking' as const
    : selected && live.communityRefusal || 'signedOut' as const;
  return {
    destination: storePublishDestinationForListing(live.destinations, publishedAs),
    label,
    problem,
    /** What gave no answer: the Home itself when even its features are unknown. */
    unreachable: homeUnknown ? getServerProfileById(serverId)?.name ?? label : label,
    onHome,
    retry,
  };
}

export type SavedStoreDestination = NonNullable<ReturnType<typeof useSavedStoreDestination>>;
