import { readRegistryPublishedAssetReferenceV1 } from '@happier-dev/protocol/registries';

import { APP_HAPPIER_COMMUNITY_SOURCE } from '@/registries/appRegistrySources';
import { describeHomeCommunitySource } from '@/registries/homeCommunitySource';

import type { StoreListingReference } from '@/components/settings/plugins/model/storeListingSelection';

/** A listing reference's `kind` is one union, not a discriminant, so `Extract` on it would leave `never`. */
export type PublicPackListing = Extract<StoreListingReference, { type: 'registryItem' }> & Readonly<{ kind: 'asset' }>;

/** Private Artifact packs have no public Store listing. */
export function resolvePublicPackAssetStoreReference<Reference extends Parameters<typeof readRegistryPublishedAssetReferenceV1>[0]>(
    reference: Reference,
    serverId: string | undefined,
): PublicPackListing | null {
    const publication = readRegistryPublishedAssetReferenceV1(reference);
    if (!publication) return null;
    let { sourceId } = publication;
    if (sourceId === null) {
        // Short slugs read exact members from the message's Home.
        const home = serverId ? describeHomeCommunitySource(serverId) : null;
        if (!home) return null;
        sourceId = home.url === APP_HAPPIER_COMMUNITY_SOURCE.url ? APP_HAPPIER_COMMUNITY_SOURCE.id : home.id;
    }
    return {
        type: 'registryItem',
        kind: 'asset',
        sourceId,
        itemId: publication.itemId,
        version: publication.version,
    };
}
