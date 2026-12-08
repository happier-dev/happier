import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import type { decodeDesignPackageV1 } from '../artifacts/designPackageV1.js';

/** Prepare inline images on first use and share one font collection across frame changes. */
export function designBrowserMedia(media: Pick<ReturnType<typeof decodeDesignPackageV1>, 'assets' | 'fontFaces'>) {
    const imageUrls = new Map<string, string>();
    return {
        resolveAsset: (assetId: string): string | null => {
            const cached = imageUrls.get(assetId);
            if (cached) return cached;
            const asset = media.assets.get(assetId);
            if (!asset?.mime.startsWith('image/')) return null;
            const url = `data:${asset.mime};base64,${encodeBase64(asset.bytes)}`;
            imageUrls.set(assetId, url);
            return url;
        },
        fonts: media.fontFaces.flatMap(face => {
            const asset = media.assets.get(face.assetId);
            return asset ? [{ ...face, bytes: asset.bytes }] : [];
        }),
    };
}
