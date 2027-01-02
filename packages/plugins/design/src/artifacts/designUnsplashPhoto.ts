import type { PluginMediaSourceAcquireResultV1 } from '@happier-dev/plugin-sdk';
import { UnsplashPhotoCreditV1Schema, UnsplashPhotoImageUrlV1Schema, type UnsplashPhotoCreditV1 } from '@happier-dev/plugin-sdk/ui/media';
import { z } from 'zod';

import type { DesignLayerV1 } from './designMarkup.js';

export const DESIGN_UNSPLASH_PHOTO_ATTRIBUTE = 'data-design-unsplash-photo';
const DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE = 'data-design-credit-asset';
const UNSPLASH_PROVIDER = 'happier.unsplash';
const copiedCreditAttributes = {
    text: 'data-design-credit',
    creditUrl: 'data-design-credit-url',
    providerUrl: 'data-design-credit-provider-url',
    rights: 'data-design-rights',
    termsUrl: 'data-design-rights-url',
} as const;
/** Where an image's bytes came from. These travel with the bytes, so swapping the image swaps them too. */
export const DESIGN_MEDIA_CREDIT_ATTRIBUTES = [
    ...Object.values(copiedCreditAttributes), DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE,
    'data-design-media-provider', DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, 'data-design-svg-mode',
] as const;

type CopiedMedia = Extract<PluginMediaSourceAcquireResultV1, { kind: 'bytes' }>;
export type DesignCopiedMediaAttribution = Readonly<{
    providerId?: string;
    credit?: CopiedMedia['credit'];
    rights?: CopiedMedia['rights'];
}>;

export function writeDesignCopiedMediaAttribution({ providerId, credit, rights }: DesignCopiedMediaAttribution, assetId?: string): Record<string, string> {
    const names = copiedCreditAttributes;
    return {
        ...(providerId ? { 'data-design-media-provider': providerId } : {}),
        ...(credit ? { [names.text]: credit.text } : {}),
        ...(credit?.url ? { [names.creditUrl]: credit.url } : {}),
        ...(rights ? { [names.rights]: rights.label } : {}),
        ...(rights?.termsUrl ? { [names.termsUrl]: rights.termsUrl } : {}),
        ...(assetId && (credit || rights) ? { [DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE]: assetId } : {}),
    };
}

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

/** Derivatives use their own bytes and retain the original photographer's attribution. */
export function designCutoutAttribution(layer: Extract<DesignLayerV1, { kind: 'element' }>, assetId: string):
    Record<string, string | null> | undefined {
    const photo = readDesignUnsplashPhoto(layer);
    if (photo) return {
        ...writeDesignCopiedMediaAttribution({ providerId: UNSPLASH_PROVIDER, credit: photo.credit }, assetId),
        [copiedCreditAttributes.providerUrl]: photo.credit.providerUrl,
        [DESIGN_UNSPLASH_PHOTO_ATTRIBUTE]: null,
    };
    if (layer.assetId !== undefined && layer.attributes[DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE] === layer.assetId) {
        return { [DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE]: assetId };
    }
}

export function matchesDesignCutoutAttribution(original: ElementLayer, current: ElementLayer): boolean {
    const changes = current.assetId === undefined ? undefined : designCutoutAttribution(original, current.assetId);
    if (!changes) return false;
    const expected = { ...readDesignMediaAttribution(original), ...changes };
    return DESIGN_MEDIA_CREDIT_ATTRIBUTES.every(name => (expected[name] ?? undefined) === current.attributes[name]);
}

type CreditPart = Readonly<{ text: string; href?: string }>;

function designUnsplashCreditParts(credit: UnsplashPhotoCreditV1): readonly CreditPart[] {
    return [{ text: 'Photo by ' }, { text: credit.text, href: credit.url }, { text: ' on ' }, { text: 'Unsplash', href: credit.providerUrl }];
}

/** Work and imported layer attributes are inert until a renderer gives them link behavior. */
function attributionLink(value: string | undefined): string | undefined {
    if (!value) return;
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* Keep the credit as text when its address is invalid. */ }
}

type ElementLayer = Extract<DesignLayerV1, { kind: 'element' }>;

/** Only credit that belongs to the selected picture can travel with it. */
export function readDesignMediaAttribution(layer: ElementLayer | undefined,
    hasLinkedPhoto = layer !== undefined && readDesignUnsplashPhoto(layer) !== undefined): Record<string, string> {
    if (!layer) return {};
    const creditedAsset = layer.attributes[DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE];
    const hasCopiedCredit = creditedAsset === undefined || creditedAsset === layer.assetId;
    const attributes: Record<string, string> = {};
    for (const name of DESIGN_MEDIA_CREDIT_ATTRIBUTES) {
        const value = layer.attributes[name];
        if (value !== undefined && (name === DESIGN_UNSPLASH_PHOTO_ATTRIBUTE ? hasLinkedPhoto : hasCopiedCredit)) {
            attributes[name] = value;
        }
    }
    return attributes;
}

export function designMediaAttributionPatch(layer: ElementLayer, selected: Readonly<Record<string, string>>) {
    const patch: Record<string, string | null> = {};
    for (const name of DESIGN_MEDIA_CREDIT_ATTRIBUTES) {
        if (layer.attributes[name] !== selected[name]) patch[name] = selected[name] ?? null;
    }
    return patch;
}

export function setDesignMediaAttribution(layer: ElementLayer, selected: Readonly<Record<string, string>>) {
    for (const name of DESIGN_MEDIA_CREDIT_ATTRIBUTES) {
        const value = selected[name];
        if (value === undefined) delete layer.attributes[name];
        else layer.attributes[name] = value;
    }
}

/** A copy may install the same bytes under a different Work-local ID. */
export function remapDesignMediaAsset(layer: ElementLayer, assetId: string): void {
    if (layer.assetId === assetId) return;
    const photo = readDesignUnsplashPhoto(layer);
    const attribution = readDesignMediaAttribution(layer, photo !== undefined);
    if (attribution[DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE] !== undefined) {
        attribution[DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE] = assetId;
    }
    if (photo) attribution[DESIGN_UNSPLASH_PHOTO_ATTRIBUTE] = writeDesignUnsplashPhoto(photo, assetId);
    setDesignMediaAttribution(layer, attribution);
    layer.assetId = assetId;
}

export function designMediaAttributionChanged(before: ElementLayer, after: ElementLayer): boolean {
    return (before.assetId !== after.assetId && (after.attributes[DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE] !== undefined
        || after.attributes[DESIGN_UNSPLASH_PHOTO_ATTRIBUTE] !== undefined))
        || (before.attributes !== after.attributes && DESIGN_MEDIA_CREDIT_ATTRIBUTES.some(name => before.attributes[name] !== after.attributes[name]));
}

export function designMediaCreditParts({ attributes, assetId }: ElementLayer, photo?: DesignUnsplashPhoto): readonly CreditPart[] {
    if (photo) return designUnsplashCreditParts(photo.credit);
    const creditedAsset = attributes[DESIGN_COPIED_MEDIA_ASSET_ATTRIBUTE];
    if (creditedAsset !== undefined && creditedAsset !== assetId) return [];
    const names = copiedCreditAttributes;
    if (creditedAsset !== undefined && attributes['data-design-media-provider'] === UNSPLASH_PROVIDER) {
        const credit = UnsplashPhotoCreditV1Schema.safeParse({
            text: attributes[names.text], url: attributes[names.creditUrl], providerUrl: attributes[names.providerUrl],
        });
        if (credit.success) return designUnsplashCreditParts(credit.data);
    }
    const required = /^CC[ -]BY(?:[ -]|$)/iu.test(attributes[names.rights] ?? '')
        || /^https:\/\/creativecommons\.org\/licenses\/by(?:-sa)?\//iu.test(attributes[names.termsUrl] ?? '')
        || attributes['data-design-media-provider'] === 'happier.pexels'
        || attributes['data-design-media-provider'] === 'happier.pixabay';
    if (!required) return [];
    const parts: CreditPart[] = [];
    for (const [label, url] of [[names.text, names.creditUrl], [names.rights, names.termsUrl]] as const) {
        const text = attributes[label];
        if (!text || text === 'Not stated') continue;
        if (parts.length > 0) parts.push({ text: ' · ' });
        const href = attributionLink(attributes[url]);
        parts.push(href ? { text, href } : { text });
    }
    return parts;
}
