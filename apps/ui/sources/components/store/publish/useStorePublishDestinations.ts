import * as React from 'react';
import type { StorePublishedAsV1 } from '@happier-dev/protocol/registries';

import { useStoredAccountServiceSignIn } from '@/components/account/auth/useAccountServiceSignedInName';
import { resolveFeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import {
  resolveStorePublishDestinations, storePublishAccountServiceDestinationId, storePublishDestinationForListing, storePublishHomeDestinationId,
} from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { formatAccountServiceHost, normalizeAccountDirectoryEndpoint } from '@/sync/domains/accountDirectory/accountDirectoryEndpoint';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  areServerProfileIdentifiersEquivalent, getServerProfileById, resolveSelectedAccountServiceEndpoint, subscribeAccountServiceEndpoint,
} from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import { useAccountServiceCommunity } from './useAccountServiceCommunity';

const publishFeatures = ['communityIndex', 'happierCloud.publishToCommunity'] as const;
const noPublishFeatures = [] as const;

/** Share and My listings use the same Home and connected Account Service destinations. */
export function useStorePublishDestinations(
  scope: ServerAccountScope | null,
  enabled = true,
  savedTarget?: string | StorePublishedAsV1,
) {
  const serverId = enabled ? scope?.serverId : undefined;
  const decisions = useFeatureDecisions(serverId ? publishFeatures : noPublishFeatures, { scopeKind: 'spawn', serverId });
  const homeCommunityIndexEnabled = decisions.communityIndex?.state === 'enabled';
  const cloudCommunityPublishEnabled = decisions['happierCloud.publishToCommunity']?.state === 'enabled';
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
      ? { endpoint: service.url, serverIdentityId: service.serverIdentityId, publisherSubject: signIn.subjectId }
      : null,
  }) : [], [scope, enabled, homeCommunityIndexEnabled, cloudCommunityPublishEnabled, service, signIn.signedIn, signIn.subjectId, community.open]);
  const loading = cloudCommunityPublishEnabled && !!service.serverIdentityId && signIn.credentialReadKind === null || community.reading;
  const communityRefusal = !cloudCommunityPublishEnabled || signIn.signedIn !== true || community.reading || community.open ? null
    : community.answered ? 'notOpen' as const : 'unreachable' as const;
  const { refresh } = community;
  const [asking, setAsking] = React.useState(false);
  const exactId = typeof savedTarget === 'string' ? savedTarget
    : savedTarget === undefined && serverId !== undefined ? storePublishHomeDestinationId(serverId) : undefined;
  const publication = typeof savedTarget === 'object' ? savedTarget : undefined;
  const onHome = serverId !== undefined && (publication
    ? areServerProfileIdentifiersEquivalent(serverId, publication.indexUrl)
    : exactId === storePublishHomeDestinationId(serverId));
  // Another service's refusal says nothing about the one this listing is on.
  const selected = !onHome && !!service.url && (publication
    ? normalizeAccountDirectoryEndpoint(service.url) === normalizeAccountDirectoryEndpoint(publication.indexUrl)
    : !!service.serverIdentityId && exactId === storePublishAccountServiceDestinationId(service.serverIdentityId));
  const arm = resolveFeatureAvailabilityArm((onHome ? decisions.communityIndex : decisions['happierCloud.publishToCommunity']) ?? null);
  const retry = React.useCallback(() => {
    if (arm !== 'unknown') return refresh();
    if (!serverId) return;
    setAsking(true);
    void getServerFeaturesSnapshot({ serverId, force: true }).finally(() => setAsking(false));
  }, [arm, refresh, serverId]);

  const label = onHome ? t('capabilities.store.community.publish.listedOnValue')
    : selected ? t('capabilities.store.community.publish.destinationAccountService')
    : publication ? formatAccountServiceHost(publication.indexUrl) : '';
  const problem = asking || arm === 'checking' ? 'checking' as const
    : arm === 'unknown' ? 'unreachable' as const
    : arm !== 'available' ? 'off' as const
    : selected && loading ? 'checking' as const
    : selected && communityRefusal || 'signedOut' as const;
  const saved = serverId && (onHome || selected || publication) ? {
    destination: publication ? storePublishDestinationForListing(destinations, publication)
      : destinations.find(destination => destination.id === exactId),
    label,
    problem,
    unreachable: arm === 'unknown' ? getServerProfileById(serverId)?.name ?? label : label,
    onHome,
    retry,
  } : null;

  return { destinations, refreshCommunity: refresh, loading, communityRefusal, saved };
}

/** The destination of an existing publication and the reason it cannot currently be used. */
export function useSavedStoreDestination(scope: ServerAccountScope, publishedAs: StorePublishedAsV1 | undefined) {
  return useStorePublishDestinations(scope, publishedAs !== undefined, publishedAs).saved;
}

export type SavedStoreDestination = NonNullable<ReturnType<typeof useSavedStoreDestination>>;
