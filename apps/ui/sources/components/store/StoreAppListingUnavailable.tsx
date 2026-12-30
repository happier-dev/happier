import * as React from 'react';

import type { SurfaceStateSize } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeRegistrySourceFailure } from '@/registries/describeRegistrySourceStatus';
import { t } from '@/text';

import { ListingState } from './StoreListing';
import type { StoreAppListingState } from './useStoreAppListing';

export function StoreAppListingUnavailable({ listing, size, testID, removed }: Readonly<{
    listing: Extract<StoreAppListingState, { kind: 'unavailable' }>;
    size: SurfaceStateSize;
    testID: string;
    removed: React.ReactElement;
}>) {
    if (listing.status?.state === 'not_found' || (!listing.status && !listing.error)) return removed;
    return <ListingState kind="error" size={size} testID={testID}
        title={t('capabilities.store.listing.failed')} body={describeRegistrySourceFailure(listing.status)}
        diagnosticCode={listing.status?.state}
        action={{ label: t('capabilities.store.retry'), onPress: () => { void listing.refresh(); } }} />;
}
