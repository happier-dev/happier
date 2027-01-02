import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { z } from 'zod';

import { createDesignPackageAssetV1, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from './designPackageV1.js';
import { importDesignSvg, validateDesignSvgDocument, type DesignLayerTreeV1 } from './designMarkup.js';
import { serializeDesignMarkup } from './designCode.js';
import {
    DESIGN_MEDIA_CREDIT_ATTRIBUTES, DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, writeDesignCopiedMediaAttribution, writeDesignUnsplashPhoto,
    type DesignCopiedMediaAttribution, type DesignUnsplashPhoto,
} from './designUnsplashPhoto.js';

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_ENCODER = new TextEncoder();

export const DESIGN_RASTER_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const DESIGN_IMAGE_MIME_TYPES = [...DESIGN_RASTER_MIME_TYPES, 'image/svg+xml'] as const;
export const DESIGN_SVG_IMPORT_MODES = ['editable', 'keep-original'] as const;
export type DesignSvgImportMode = (typeof DESIGN_SVG_IMPORT_MODES)[number];
const pickedImageFields = { mime: z.enum(DESIGN_IMAGE_MIME_TYPES), svgMode: z.enum(DESIGN_SVG_IMPORT_MODES).optional() };
export const DesignUploadedImageV1Schema = z.strictObject({
    ...pickedImageFields, data: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/u),
});
export const DesignPickedImageV1Schema = z.strictObject(pickedImageFields);
export type DesignPickedImageV1 = z.infer<typeof DesignPickedImageV1Schema>;

export function sanitizeDesignSvgBytes(bytes: Uint8Array, report?: Parameters<typeof importDesignSvg>[1]): Uint8Array {
    try {
        const tree = importDesignSvg(UTF8_FATAL_DECODER.decode(bytes), report);
        return UTF8_ENCODER.encode(serializeDesignMarkup(tree, { syntax: 'xml' }));
    } catch {
        throw new PluginError({ code: 'design_package_invalid', message: 'Choose a valid SVG image.' });
    }
}

/** Validates UTF-8 SVG structure while preserving original bytes unchanged for keep-original image mode. */
export function validateKeepOriginalSvgBytes(bytes: Uint8Array): Uint8Array {
    try {
        validateDesignSvgDocument(UTF8_FATAL_DECODER.decode(bytes));
        return bytes;
    } catch {
        throw new PluginError({ code: 'design_package_invalid', message: 'Choose a valid SVG image.' });
    }
}

export function isRasterImage(mime: string, bytes: Uint8Array): boolean {
    const matches = (signature: readonly number[], offset = 0) => signature.every((byte, index) => bytes[index + offset] === byte);
    switch (mime) {
        case 'image/png': return matches([137, 80, 78, 71, 13, 10, 26, 10]);
        case 'image/jpeg': return matches([255, 216, 255]);
        case 'image/webp': return matches([82, 73, 70, 70]) && matches([87, 69, 66, 80], 8);
        case 'image/gif': return matches([71, 73, 70, 56, 55, 97]) || matches([71, 73, 70, 56, 57, 97]);
        default: return false;
    }
}

export type DesignImageMime = (typeof DESIGN_IMAGE_MIME_TYPES)[number];

export function createDesignImageAsset(
    mime: DesignImageMime,
    bytes: Uint8Array,
    svgMode: DesignSvgImportMode = 'editable',
    report?: Parameters<typeof importDesignSvg>[1],
): DesignPackageAssetV1 {
    if (mime === 'image/svg+xml') {
        const svgBytes = svgMode === 'keep-original'
            ? validateKeepOriginalSvgBytes(bytes)
            : sanitizeDesignSvgBytes(bytes, report);
        return createDesignPackageAssetV1(mime, svgBytes);
    }
    if (!isRasterImage(mime, bytes)) {
        throw new PluginError({ code: 'design_package_invalid', message: 'The image does not match its file type.' });
    }
    return createDesignPackageAssetV1(mime, bytes);
}

export function decodeDesignImageAsset(input: z.infer<typeof DesignUploadedImageV1Schema>): DesignPackageAssetV1 {
    return createDesignImageAsset(input.mime, decodeBase64(input.data), input.svgMode ?? 'editable');
}

export type DesignMediaSourceIntakeItem = Readonly<{
    mime: DesignImageMime;
    bytes: Uint8Array;
    label: string;
    unsplashPhoto?: DesignUnsplashPhoto;
    /** Existing image metadata follows its unchanged bytes when reused within a Work. */
    sourceAttributes?: Readonly<Record<string, string>>;
    svgMode?: DesignSvgImportMode;
    /** How large a browsed item arrives; a person's own file keeps its size. */
    size?: keyof typeof placedStyles;
}> & DesignCopiedMediaAttribution;

const placedStyles = {
    icon: { width: '48px', height: '48px' },
    illustration: { width: '320px', 'max-width': '100%', height: 'auto' },
    cover: { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%', 'object-fit': 'cover' },
} as const;

/**
 * Single Design intake owner for Plan B mediaSource / Store asset-pack items:
 * validates and stores exact bytes as a DesignPackageAssetV1 and builds an <img> layer carrying attribution metadata.
 */
export function createDesignMediaSourceAsset(
    item: DesignMediaSourceIntakeItem,
    createLayerId: () => string = () => globalThis.crypto.randomUUID(),
): Readonly<{ asset: DesignPackageAssetV1; layerTree: DesignLayerTreeV1 }> {
    const svgMode = item.svgMode ?? (item.mime === 'image/svg+xml' ? 'keep-original' : 'editable');
    const asset = createDesignImageAsset(item.mime, item.bytes, svgMode);
    const id = createLayerId();
    const attributes: Record<string, string> = {
        alt: item.label,
        ...writeDesignCopiedMediaAttribution(item, asset.assetId),
        ...(item.unsplashPhoto ? { [DESIGN_UNSPLASH_PHOTO_ATTRIBUTE]: writeDesignUnsplashPhoto(item.unsplashPhoto, asset.assetId) } : {}),
        ...(item.mime === 'image/svg+xml' && svgMode === 'keep-original' ? { 'data-design-svg-mode': 'keep-original' } : {}),
        ...Object.fromEntries(DESIGN_MEDIA_CREDIT_ATTRIBUTES.flatMap(name => item.sourceAttributes?.[name] === undefined ? [] : [[name, item.sourceAttributes[name]]])),
    };
    const layerTree: DesignLayerTreeV1 = {
        roots: [id],
        nodes: {
            [id]: {
                kind: 'element',
                namespace: 'html',
                tag: 'img',
                children: [],
                attributes,
                styles: item.size ? placedStyles[item.size] : item.unsplashPhoto ? { 'max-width': '100%' } : {},
                assetId: asset.assetId,
            },
        },
    };
    return { asset, layerTree };
}

/** The layers one item inserts: SVG art as layers a person can recolour, anything else as one picture with its bytes. */
export function createDesignMediaLayers(
    item: DesignMediaSourceIntakeItem,
    report?: (offset: number, message: string) => void,
): Readonly<{ asset?: DesignPackageAssetV1; layerTree: DesignLayerTreeV1 }> {
    if (item.mime !== 'image/svg+xml' || item.svgMode !== 'editable') return createDesignMediaSourceAsset(item);
    let layerTree: DesignLayerTreeV1;
    try {
        layerTree = importDesignSvg(UTF8_FATAL_DECODER.decode(item.bytes), report);
    } catch (error) {
        // A person's own file says why it cannot be edited; browsed art still arrives, as a picture.
        if (!item.size) throw new PluginError({ code: 'design_package_invalid', message: 'Choose a valid SVG image.' }, { cause: error });
        return createDesignMediaSourceAsset({ ...item, svgMode: 'keep-original' });
    }
    const [rootId] = layerTree.roots;
    const root = rootId === undefined ? undefined : layerTree.nodes[rootId];
    if (rootId === undefined || root?.kind !== 'element') return { layerTree };
    return { layerTree: { ...layerTree, nodes: { ...layerTree.nodes, [rootId]: { ...root,
        attributes: { ...root.attributes, 'data-name': item.label, ...writeDesignCopiedMediaAttribution(item) },
        styles: item.size ? { ...root.styles, ...placedStyles[item.size] } : root.styles,
    } } } };
}

export function prepareDesignMediaImport(media: DesignMediaSourceIntakeItem) {
    const issues: string[] = [];
    const prepared = createDesignMediaLayers(media, (_offset, message) => issues.push(message));
    return { media, prepared, issues };
}

const imageMimeByExtension = new Map<string, DesignImageMime>([
    ['png', 'image/png'], ['jpeg', 'image/jpeg'], ['jpg', 'image/jpeg'],
    ['webp', 'image/webp'], ['gif', 'image/gif'], ['svg', 'image/svg+xml'],
]);

export function designImageMimeFromFilename(filename: string): DesignImageMime | undefined {
    const extension = /\.([^.]+)$/u.exec(filename)?.[1]?.toLowerCase();
    return extension ? imageMimeByExtension.get(extension) : undefined;
}

type WorktreeEnvironment = NonNullable<PluginInvocationContext['services']['worktreeEnvironment']>;
type Checkout = NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironment['admitCheckout']>>>>;

export type DesignSvgImportDiagnostic = Readonly<{ path: string; code: 'svg_feature_dropped'; message: string }>;

export function importDesignImageAsset(
    { path, mime, bytes }: Readonly<{ path: string; mime: DesignImageMime; bytes: Uint8Array }>,
    svgMode: DesignSvgImportMode | undefined,
    report: (diagnostic: DesignSvgImportDiagnostic) => void,
): DesignPackageAssetV1 {
    return createDesignImageAsset(mime, bytes, svgMode, (_offset, message) => {
        report({ path, code: 'svg_feature_dropped', message });
    });
}

export async function readDesignWorkspaceImageFolder(
    checkout: Pick<Checkout, 'listDirectory' | 'readFiles'>,
    path: string,
    svgMode?: DesignSvgImportMode,
) {
    const entries = await checkout.listDirectory(path);
    if (!entries) throw new PluginError({ code: 'design_source_unavailable', message: 'The selected image folder is unavailable.' });
    const files = entries.flatMap(entry => {
        const mime = designImageMimeFromFilename(entry.name);
        return entry.kind === 'file' && mime ? [{ mime, path: path === '.' ? entry.name : `${path}/${entry.name}` }] : [];
    });
    if (files.length === 0) {
        throw new PluginError({ code: 'design_package_invalid', message: 'The selected folder has no supported images.' });
    }
    const contents = await checkout.readFiles(files.map(file => file.path));
    const diagnostics: DesignSvgImportDiagnostic[] = [];
    const assets = files.map((file, index) => {
        const bytes = contents[index];
        if (!bytes) throw new PluginError({ code: 'design_source_unavailable', message: 'An image in the selected folder is unavailable.',
            details: { path: file.path } });
        return importDesignImageAsset({ ...file, bytes }, svgMode, diagnostic => diagnostics.push(diagnostic));
    });
    return { assets, diagnostics };
}

type FontFaceSource = Omit<DesignPackageFontFaceV1, 'assetId' | 'family'> & Readonly<{ url: string }>;

function fontUnavailable(): never {
    throw new PluginError({ code: 'design_google_font_unavailable', message: 'Google Fonts did not provide the requested WOFF2 faces.' });
}

function parseFontFaces(css: Uint8Array): FontFaceSource[] {
    const faces: FontFaceSource[] = [];
    try {
        const sheet = postcss.parse(UTF8_FATAL_DECODER.decode(css));
        sheet.walkAtRules('font-face', rule => {
            const descriptors = new Map<string, string>();
            rule.each(node => {
                if (node.type === 'decl') descriptors.set(node.prop, node.value);
            });
            const source = descriptors.get('src');
            if (source === undefined) fontUnavailable();
            const [location, format, ...rest] = valueParser(source).nodes.filter(node => node.type !== 'space');
            if (location?.type !== 'function' || location.value !== 'url' || location.nodes.length !== 1
                || format?.type !== 'function' || format.value !== 'format' || format.nodes.length !== 1
                || format.nodes[0]?.value !== 'woff2' || rest.length !== 0) fontUnavailable();
            const url = new URL(location.nodes[0]!.value);
            if (url.origin !== 'https://fonts.gstatic.com' || url.username || url.password) fontUnavailable();
            const style = descriptors.get('font-style');
            const weight = descriptors.get('font-weight');
            const unicodeRange = descriptors.get('unicode-range');
            faces.push({
                url: url.href,
                ...(style === undefined ? {} : { style }),
                ...(weight === undefined ? {} : { weight }),
                ...(unicodeRange === undefined ? {} : { unicodeRange }),
            });
        });
    } catch {
        fontUnavailable();
    }
    if (faces.length === 0) fontUnavailable();
    return faces;
}

export async function readGoogleFontAssets(
    http: Pick<HttpService, 'request'>,
    input: Readonly<{ family: string }>,
    signal?: AbortSignal,
): Promise<Readonly<{ faces: readonly DesignPackageFontFaceV1[]; assets: readonly DesignPackageAssetV1[] }>> {
    const family = input.family.trim();
    // This operand is the family name. CSS2 reserves the colon for its axis syntax.
    if (!family || family.includes(':')) fontUnavailable();
    const stylesheet = new URL('https://fonts.googleapis.com/css2');
    stylesheet.searchParams.set('family', family);
    const options = signal === undefined ? undefined : { signal };
    const response = await http.request({
        url: stylesheet.href,
        redirect: 'error',
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/128.0' },
    }, options);
    if (response.status !== 200) fontUnavailable();
    const sources = parseFontFaces(response.body);
    const urls = [...new Set(sources.map(source => source.url))];
    const byUrl = new Map(await Promise.all(urls.map(async url => {
        const font = await http.request({ url, redirect: 'error' }, options);
        if (font.status !== 200) fontUnavailable();
        return [url, createDesignPackageAssetV1('font/woff2', font.body)] as const;
    })));
    const assets = new Map([...byUrl.values()].map(asset => [asset.assetId, asset] as const));
    const faces = sources.map(({ url, ...descriptors }) => ({ assetId: byUrl.get(url)!.assetId, family, ...descriptors }));
    return { faces, assets: [...assets.values()] };
}
