import { UnsplashPhotoCreditV1Schema, UnsplashPhotoImageUrlV1Schema, type UnsplashPhotoCreditV1 } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod/v4';

import type { DesignLayerV1 } from './designMarkup.js';

export const DESIGN_UNSPLASH_PHOTO_ATTRIBUTE = 'data-design-unsplash-photo';
/** Where an image's bytes came from. These travel with the bytes, so swapping the image swaps them too. */
export const DESIGN_MEDIA_CREDIT_ATTRIBUTES = [
    'data-design-credit', 'data-design-media-provider', DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, 'data-design-svg-mode',
] as const;

const storedPhotoSchema = z.strictObject({
    assetId: z.string().min(1), imageUrl: UnsplashPhotoImageUrlV1Schema, credit: UnsplashPhotoCreditV1Schema,
});

export type DesignUnsplashPhoto = Omit<z.infer<typeof storedPhotoSchema>, 'assetId'>;

export function writeDesignUnsplashPhoto(photo: DesignUnsplashPhoto, assetId: string): string {
    return JSON.stringify(storedPhotoSchema.parse({ ...photo, assetId }));
}

/** Old Work and repo readers preserve this attribute as inert metadata. Only this owner grants it a URL meaning. */
export function readDesignUnsplashPhoto(layer: Extract<DesignLayerV1, { kind: 'element' }>): DesignUnsplashPhoto | undefined {
    const stored = layer.attributes[DESIGN_UNSPLASH_PHOTO_ATTRIBUTE];
    if (stored === undefined || layer.namespace !== 'html' || layer.tag !== 'img' || layer.assetId === undefined) return;
    let value: unknown;
    try { value = JSON.parse(stored); } catch { return; }
    const parsed = storedPhotoSchema.safeParse(value);
    // Swapping bytes must stop using the previous photo's URL and credit, including from generic Asset edits.
    if (parsed.success && parsed.data.assetId === layer.assetId) return parsed.data;
}

export function designUnsplashCreditParts(credit: UnsplashPhotoCreditV1): readonly Readonly<{ text: string; href?: string }>[] {
    return [{ text: 'Photo by ' }, { text: credit.text, href: credit.url }, { text: ' on ' }, { text: 'Unsplash', href: credit.providerUrl }];
}
