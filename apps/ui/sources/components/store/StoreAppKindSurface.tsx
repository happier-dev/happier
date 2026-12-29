import * as React from 'react';
import { t } from '@/text';
import { StoreAppListing, StoreAppListingController } from './StoreAppListing';
import { StoreAppListingUnavailable } from './StoreAppListingUnavailable';
import { StoreKindPage } from './StoreKindPage';
import { ListingState } from './StoreListing';
import type { StoreKindSurfaceInput } from './StoreKindSurface';

/** Native App adapter: Registry parsing, preparation, Actions and inventory retain their owners. */
export default function StoreAppKindSurface(props: Readonly<{ input: StoreKindSurfaceInput }>) {
    const input = props.input;
    if (input.mode !== 'listing') return <StoreKindPage kind="app" presented={input.presented} />;
    return <StoreAppListingController key={JSON.stringify(input.selection)} selection={input.selection}>
        {state => {
            const listing = state.listing;
            if (listing && state.lifetime && (listing.kind === 'ready' || listing.kind === 'needs_review')) {
                return <StoreAppListing state={listing} lifetime={state.lifetime} pushed={input.pushed} onClose={input.onClose} />;
            }
            if (!listing || listing.kind === 'loading') return <ListingState kind="loading" size={input.size}
                testID="store.listing.loading" title={t('common.loading')} />;
            if (listing.kind === 'unavailable') return <StoreAppListingUnavailable listing={listing} size={input.size}
                testID="store.listing.failed" removed={<ListingState kind="unavailable" size={input.size} testID="store.listing.removed"
                    title={t('capabilities.store.listing.removed')} body={t('capabilities.store.listing.removedBody')} />} />;
            return null;
        }}
    </StoreAppListingController>;
}
