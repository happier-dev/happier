import * as React from 'react';
import { View } from 'react-native';
import type { RegistryItemSummaryV1, RegistryKindV1 } from '@happier-dev/protocol/registries';

import { CapabilityRow } from '@/components/capabilities/row/CapabilityRow';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { readCommunityFollowingListings } from '@/sync/api/communityIndex/apiCommunityIndexFollowing';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';

import { StoreItemMark } from '../catalog/StoreItemMark';
import { storeKindWord } from '../catalog/storeKindCopy';
import { STORE_KIND_ORDER, type StoreKind } from '../catalog/storeKinds';
import { ROW_MARK_PX } from '../StoreKindPage';

type FollowingState =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; listings: readonly RegistryItemSummaryV1[] }>
  | Readonly<{ kind: 'error' }>;

function asStoreKind(kind: RegistryKindV1): StoreKind | null {
  return STORE_KIND_ORDER.find((candidate) => candidate === kind) ?? null;
}

function listingKindWord(kind: RegistryKindV1): string {
  if (kind === 'designTemplate' || kind === 'workflow') return storeKindWord(kind);
  const storeKind = asStoreKind(kind);
  return storeKind ? storeKindWord(storeKind) : kind;
}

function FollowingListingMark(props: Readonly<{ listing: RegistryItemSummaryV1 }>) {
  const { kind } = props.listing;
  const storeKind = kind === 'designTemplate' || kind === 'workflow' ? kind : asStoreKind(kind);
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
 * `community.following.list` Action. Fails closed when `communityIndex` is disabled.
 */
export const StoreFollowingSection = React.memo(function StoreFollowingSection(
  props: StoreFollowingSectionProps,
) {
  const scope = useAccountSettingsScope();
  const enabled = useFeatureEnabled('communityIndex', {
    scopeKind: 'spawn',
    serverId: scope?.serverId,
  });
  const [reloadToken, setReloadToken] = React.useState(0);
  const [state, setState] = React.useState<FollowingState>({ kind: 'loading' });

  React.useEffect(() => {
    if (!enabled || !scope?.serverId || !scope?.accountId) return;
    let active = true;
    setState({ kind: 'loading' });
    void readCommunityFollowingListings({
      serverId: scope.serverId,
      accountId: scope.accountId,
    }).then((result) => {
      if (!active) return;
      if (result.ok) {
        setState({ kind: 'ready', listings: result.listings });
      } else {
        setState({ kind: 'error' });
      }
    });
    return () => {
      active = false;
    };
  }, [enabled, scope?.serverId, scope?.accountId, reloadToken]);

  if (!enabled) return null;

  const title = props.title ?? t('settingsFeatures.following');

  return (
    <CorePluginUiPresentationScope>
      <View testID="store.following.section">
        <ItemGroup title={title}>
          {state.kind === 'loading' ? (
            <SkeletonRows rows={3} accessibilityLabel={t('common.loading')} />
          ) : state.kind === 'error' ? (
            <SurfaceStateCard
              testID="store.following.error"
              kind="error"
              title={t('capabilities.store.community.mine.loadFailed')}
              action={{
                label: t('common.retry'),
                onPress: () => setReloadToken((token) => token + 1),
              }}
            />
          ) : state.listings.length === 0 ? (
            <SurfaceStateCard
              testID="store.following.empty"
              kind="empty"
              title={props.emptyTitle ?? t('capabilities.store.community.mine.empty')}
            />
          ) : (
            state.listings.map((listing, index) => {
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
            })
          )}
        </ItemGroup>
      </View>
    </CorePluginUiPresentationScope>
  );
});
