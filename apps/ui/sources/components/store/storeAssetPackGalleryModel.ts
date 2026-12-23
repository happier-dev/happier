import { useState } from 'react';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

/** Two rows on a page and four on a phone. People can reveal the rest of the exact pack. */
const FIRST_ITEMS = 12;

export const STORE_PACK_PICTURE_SIZE = { width: 72, height: 72 };

export function useStoreAssetPackGallery(pack: RegistryAssetPackPayloadV1) {
    const [expanded, setExpanded] = useState(false);
    const items = expanded ? pack.items : pack.items.slice(0, FIRST_ITEMS);
    return { items, canExpand: items.length < pack.items.length, expand: () => setExpanded(true) };
}

export function storePackPictureUri(asset: RegistryAssetPackPayloadV1['items'][number]) {
    return `data:${asset.mediaType};base64,${asset.contentBase64}`;
}
