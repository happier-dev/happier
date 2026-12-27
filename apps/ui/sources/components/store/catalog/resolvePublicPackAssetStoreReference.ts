import {
    HAPPIER_COMMUNITY_SOURCE_ID,
    readRegistryPublishedAssetReferenceV1,
} from '@happier-dev/protocol/registries';

import type { StoreListingReference } from '@/components/settings/plugins/model/storeListingSelection';

/** A listing reference's `kind` is one union, not a discriminant, so `Extract` on it would leave `never`. */
export type PublicPackListing = Extract<StoreListingReference, { type: 'registryItem' }> & Readonly<{ kind: 'asset' }>;

/** Private Artifact packs have no public Store listing. */
export function resolvePublicPackAssetStoreReference<Reference extends Parameters<typeof readRegistryPublishedAssetReferenceV1>[0]>(
    reference: Reference,
): PublicPackListing | null {
    const publication = readRegistryPublishedAssetReferenceV1(reference);
    if (!publication) return null;
    return {
        type: 'registryItem',
        kind: 'asset',
        sourceId: publication.sourceId ?? HAPPIER_COMMUNITY_SOURCE_ID,
        itemId: publication.itemId,
        version: publication.version,
    };
}
