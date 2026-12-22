import * as React from 'react';
import { StyleSheet } from 'react-native';
import { formatHappierCapabilityCount, type HappierPublicProfileStorePublishedHost } from '@happier-dev/plugin-ui/presentation';
import type { PublicProfileStorePublishedItemV1 } from '@happier-dev/protocol/account/publicProfilePublication';

import { storeListingKindWord } from '@/components/store/catalog/storeKindCopy';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { t } from '@/text';

const shown = (count: number) => ({ count, shown: formatHappierCapabilityCount(count) });

const renderCover = (url: string) => <SafeExpoImage source={{ uri: url }} contentFit="cover" style={StyleSheet.absoluteFill} />;

/**
 * The owner's Published in Store cards in the App: the Home's own items from the owner read, in the Store's words.
 * Without items (an older Home) the widget keeps its empty state.
 */
export function usePublicProfileStorePublishedHost(
  items: readonly PublicProfileStorePublishedItemV1[] | undefined,
): HappierPublicProfileStorePublishedHost | undefined {
  return React.useMemo(() => items ? {
    items,
    kindLabel: storeListingKindWord,
    usesLabel: (count: number) => t('capabilities.store.community.listing.uses', shown(count)),
    likesLabel: (count: number) => t('capabilities.store.community.listing.likes', shown(count)),
    renderCover,
  } : undefined, [items]);
}
