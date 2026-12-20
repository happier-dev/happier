import { resolveCommunityIndexGalleryCoverV1 } from '@happier-dev/protocol/registries';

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
