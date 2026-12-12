import {
    HAPPIER_COMMUNITY_SOURCE_ID,
    readRegistryPublishedAssetReferenceV1,
    type RegistryAssetMessageReferenceV1,
} from '@happier-dev/protocol/registries';

import type { StoreListingReference } from '@/components/settings/plugins/model/storeListingSelection';

/** Private Artifact packs have no public Store listing. */
export function resolvePublicPackAssetStoreReference(
    reference: RegistryAssetMessageReferenceV1,
): Extract<StoreListingReference, { type: 'registryItem'; kind: 'asset' }> | null {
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
