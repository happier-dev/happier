import * as React from 'react';
import { View } from 'react-native';
import type { RegistryItemSummaryV1, RegistryKindV1 } from '@happier-dev/protocol/registries';

import { RegistrySourcesUnavailable, type RegistrySourceFailure } from '@/components/capabilities/add/RegistrySourcesUnavailable';
import { CapabilityRow } from '@/components/capabilities/row/CapabilityRow';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeRegistrySourceStatus, registrySourceFailureLine } from '@/registries/describeRegistrySourceStatus';
import { readCommunityFollowingListings, subscribeCommunityFollowingChanges } from '@/sync/api/communityIndex/apiCommunityIndexFollowing';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';

import { useStorePublishDestinations } from '../publish/useStorePublishDestinations';
import { StoreItemMark } from '../catalog/StoreItemMark';
import { storeKindWord } from '../catalog/storeKindCopy';
import { STORE_KIND_ORDER, type StoreKind } from '../catalog/storeKinds';
import { ROW_MARK_PX } from '../StoreKindPage';

type FollowingState =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; listings: readonly RegistryItemSummaryV1[]; incomplete?: true }>
  | Readonly<{ kind: 'error' }>;

function asStoreKind(kind: RegistryKindV1): StoreKind | null {
  return STORE_KIND_ORDER.find((candidate) => candidate === kind) ?? null;
}

function listingKindWord(kind: RegistryKindV1): string {
  const storeKind = asStoreKind(kind);
  return storeKind ? storeKindWord(storeKind) : kind;
}

function FollowingListingMark(props: Readonly<{ listing: RegistryItemSummaryV1 }>) {
  const { kind } = props.listing;
  const storeKind = asStoreKind(kind);
  if (storeKind) {
    return (
      <StoreItemMark
        facts={{ kind: storeKind, title: props.listing.title, listing: true }}
        size={ROW_MARK_PX}
      />
    );
  }
  return <Icon name="storefront" size={ICON_SIZE.lg} />;
}

export type StoreFollowingSectionProps = Readonly<{
  onOpenListing?: (listing: RegistryItemSummaryV1) => void;
  title?: string;
  emptyTitle?: string;
}>;

/**
 * Zero-poll `"Following"` section for Store surfaces, backed by the canonical
 * `community.following.list` Action at each eligible Store destination.
 */
export const StoreFollowingSection = React.memo(function StoreFollowingSection(
  props: StoreFollowingSectionProps,
) {
  const scope = useAccountSettingsScope();
  const { destinations, loading, communityRefusal, refreshCommunity } = useStorePublishDestinations(scope);
  const [reloadToken, setReloadToken] = React.useState(0);
  const reload = React.useCallback(() => setReloadToken(token => token + 1), []);
  const [read, setRead] = React.useState<Readonly<{
    destinations: typeof destinations;
    state: FollowingState | null;
  }> | null>(null);
  const state = read && read.destinations === destinations ? read.state : { kind: 'loading' } as const;

  React.useEffect(() => scope ? subscribeCommunityFollowingChanges(scope, reload) : undefined, [scope, reload]);

  React.useEffect(() => {
    if (!destinations.length) return;
    const lifetime = new AbortController();
    const setState = (state: FollowingState | null) => setRead({ destinations, state });
    void readCommunityFollowingListings(destinations, lifetime.signal).then((result) => {
      if (lifetime.signal.aborted) return;
      if (result.ok) {
        setState({ kind: 'ready', listings: result.listings, incomplete: result.incomplete });
      } else {
        setState(result.code === 'sign_in_required' ? null : { kind: 'error' });
      }
    }, () => {
      if (!lifetime.signal.aborted) setState({ kind: 'error' });
    });
    return () => lifetime.abort();
  }, [destinations, reloadToken]);

  const communityUnavailable = communityRefusal === 'unreachable';
  if (!communityUnavailable && (!destinations.length || !state)) return null;

  const failures: RegistrySourceFailure[] = [];
  if (communityUnavailable) {
    failures.push({
      key: 'account-service',
      ...registrySourceFailureLine({}, t('capabilities.store.community.publish.destinationAccountService')),
      onRetry: refreshCommunity,
    });
  }
  if (destinations.length && (state?.kind === 'error' || state?.kind === 'ready' && state.incomplete)) {
    failures.push({
      key: 'following',
      ...(state.kind === 'ready'
        ? { message: describeRegistrySourceStatus({ state: 'unreachable' }) }
        : { ...registrySourceFailureLine({}, null), allSources: !communityUnavailable }),
      onRetry: reload,
    });
  }

  const title = props.title ?? t('settingsFeatures.following');

  return (
    <CorePluginUiPresentationScope>
      <View testID="store.following.section">
        <ItemGroup title={title}>
          {destinations.length > 0 && state?.kind === 'loading' ? (
            <SkeletonRows rows={3} accessibilityLabel={t('common.loading')} />
          ) : null}
          {failures.length > 0 ? <RegistrySourcesUnavailable testID="store.following.error" failures={failures} /> : null}
          {state?.kind === 'ready' && !loading && failures.length === 0 && state.listings.length === 0 ? (
            <SurfaceStateCard
              testID="store.following.empty"
              kind="empty"
              title={props.emptyTitle ?? t('capabilities.store.community.mine.empty')}
            />
          ) : null}
          {state?.kind === 'ready' && state.listings.map((listing, index) => {
            const byline = listing.publisher?.name
              ? `${listingKindWord(listing.kind)} · ${listing.publisher.name}`
              : listingKindWord(listing.kind);
            return (
              <CapabilityRow
                key={`${listing.sourceId}:${listing.itemId}`}
                testID={`store.following.row.${listing.itemId}`}
                title={listing.title}
                description={listing.description ? `${byline} · ${listing.description}` : byline}
                mark={<FollowingListingMark listing={listing} />}
                divider={index < state.listings.length - 1 ? undefined : false}
                onPress={props.onOpenListing ? () => props.onOpenListing?.(listing) : undefined}
              />
            );
          })}
        </ItemGroup>
      </View>
    </CorePluginUiPresentationScope>
  );
});
