import { sha256 } from '@noble/hashes/sha2.js';
import { resolveCommunityIndexGalleryCoverV1, type CommunityIndexGalleryMediaV1 } from '@happier-dev/protocol/registries';

import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';

export type StoreGalleryItem = Readonly<{
  key: string;
  upload?: CommunityIndexGalleryMediaV1;
}>;

export type StoreListingGallery = Readonly<{
  items: readonly StoreGalleryItem[];
  cover: string | null;
}>;

export const EMPTY_STORE_LISTING_GALLERY: StoreListingGallery = { items: [], cover: null };

export function storeGalleryImageUri(item: StoreGalleryItem, storedImageUrl?: (key: string) => string | undefined): string | undefined {
  return item.upload ? `data:${item.upload.mediaType};base64,${item.upload.contentBase64}` : storedImageUrl?.(item.key);
}

export function storeGalleryUpload(bytes: Uint8Array, mediaType: CommunityIndexGalleryMediaV1['mediaType']): CommunityIndexGalleryMediaV1 {
  return { key: encodeHex(sha256(bytes)).toLowerCase(), mediaType, contentBase64: encodeBase64(bytes) };
}

export function appendStoreGalleryUploads(gallery: StoreListingGallery, uploads: readonly CommunityIndexGalleryMediaV1[]): StoreListingGallery {
  const items = new Map(gallery.items.map(item => [item.key, item]));
  for (const upload of uploads) {
    if (!items.has(upload.key)) items.set(upload.key, { key: upload.key, upload });
  }
  return items.size === gallery.items.length ? gallery : { ...gallery, items: [...items.values()] };
}

export function storeGalleryMetadata(gallery = EMPTY_STORE_LISTING_GALLERY) {
  const galleryKeys = gallery.items.map(item => item.key);
  const galleryMedia = gallery.items.flatMap(item => item.upload ? [item.upload] : []);
  return {
    galleryKeys,
    cover: resolveCommunityIndexGalleryCoverV1(gallery.cover, galleryKeys[0]),
    ...(galleryMedia.length ? { galleryMedia } : {}),
  };
}
