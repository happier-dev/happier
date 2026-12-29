import { encodeBase64 } from 'privacy-kit';
import { resolveCommunityIndexGalleryCoverV1, type CommunityIndexGalleryMediaV1 } from '@happier-dev/protocol/registries';

import type { Tx } from '@/storage/inTx';

export const listingGallerySelectionFields = {
    galleryKeys: true,
    cover: true,
    media: { select: { key: true } },
} as const;

/** Legacy listing metadata could name media without storing any owned image bytes. */
export function readListingGallerySelection(listing: Readonly<{
    galleryKeys: unknown;
    cover: string | null;
    media: readonly Readonly<{ key: string }>[];
}>) {
    const owned = new Set(listing.media.map(({ key }) => key));
    const galleryKeys = Array.isArray(listing.galleryKeys)
        ? listing.galleryKeys.filter((key): key is string => typeof key === 'string' && owned.has(key)) : [];
    const explicitCover = listing.cover !== null && galleryKeys.includes(listing.cover) ? listing.cover : null;
    const cover = resolveCommunityIndexGalleryCoverV1(explicitCover, galleryKeys[0]);
    return { galleryKeys, cover };
}

/** The selected pictures with their bytes, in the publisher's order, for a caller already admitted to this listing. */
export async function readListingGalleryMediaInTx(tx: Tx, listingId: string, galleryKeys: readonly string[]): Promise<CommunityIndexGalleryMediaV1[]> {
    if (galleryKeys.length === 0) return [];
    const media = await tx.communityIndexListingMedia.findMany({
        where: { listingId, key: { in: [...galleryKeys] } },
        select: { key: true, mediaType: true, contentBytes: true },
    });
    const byKey = new Map(media.map(picture => [picture.key, picture]));
    return galleryKeys.flatMap(key => {
        const picture = byKey.get(key);
        return picture ? [{ key, mediaType: picture.mediaType as CommunityIndexGalleryMediaV1['mediaType'],
            contentBase64: encodeBase64(picture.contentBytes) }] : [];
    });
}
