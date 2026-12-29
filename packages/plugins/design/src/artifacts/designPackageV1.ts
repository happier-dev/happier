import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod/v4';
import type { DesignWorkV1 } from './designWorkV1.js';

export const DESIGN_PACKAGE_MIME_V1 = 'application/vnd.happier.design-package.v1';

export type DesignPackageAssetV1 = Readonly<{
    assetId: string;
    mime: string;
    bytes: Uint8Array;
}>;

type AssetEntry = Readonly<{
    assetId: string;
    path: string;
    mime: string;
    sizeBytes: number;
    sha256: string;
}>;

export const DesignPackageFontFacesV1Schema = z.array(z.strictObject({
    assetId: z.string(),
    family: z.string().min(1),
    style: z.string().optional(),
    weight: z.string().optional(),
    unicodeRange: z.string().optional(),
}));

export type DesignPackageFontFaceV1 = Readonly<z.infer<typeof DesignPackageFontFacesV1Schema>[number]>;

type Manifest = Readonly<{
    v: 1;
    snapshot: string;
    assets: readonly AssetEntry[];
    fontFaces: readonly DesignPackageFontFaceV1[];
}>;

export type DesignPackageReadOptionsV1 = Readonly<{
    includeAssets?: boolean;
    prepareSnapshotRewrite?: true;
}>;

const utf8 = new TextEncoder();
const readUtf8 = new TextDecoder('utf-8', { fatal: true });

function invalidPackage(message: string): never {
    throw new PluginError({ code: 'design_package_invalid', message });
}

function assetPath(assetId: string): string {
    // This is a package address, never a native file path or a caller-provided URL.
    if (!/^[a-z0-9][a-z0-9_-]*$/u.test(assetId)) invalidPackage('Invalid Design package asset identity.');
    return `assets/${assetId}`;
}

function checkMedia(mime: string, bytes: Uint8Array): void {
    if (mime === 'font/woff2' && bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32) return;
    if (/^image\/[a-z0-9][a-z0-9.+-]*$/u.test(mime) && bytes.length > 0) return;
    invalidPackage('Design package assets must be images or WOFF2 fonts.');
}

export function createDesignPackageAssetV1(mime: string, bytes: Uint8Array): DesignPackageAssetV1 {
    checkMedia(mime, bytes);
    return { assetId: designPackageAssetIdFromSha256(mime, computeSha256HexDigest(bytes)), mime, bytes };
}

export function designPackageAssetIdFromSha256(mime: string, sha256: string): string {
    return `asset-${computeSha256HexDigest(`${mime}:${sha256}`)}`;
}

export function fontFaceIdentityKey(face: DesignPackageFontFaceV1): string {
    return JSON.stringify([face.assetId, face.family, face.style ?? null, face.weight ?? null, face.unicodeRange ?? null]);
}

export function includeDesignWorkAssetIds(work: DesignWorkV1, assetIds: Iterable<string>): DesignWorkV1 {
    return { ...work, assets: [...new Set([...work.assets, ...assetIds])] };
}

export function mergeDesignPackageMedia(
    existing?: Pick<ReturnType<typeof decodeDesignPackageV1>, 'assets' | 'fontFaces'>,
    added?: Readonly<{ assets: readonly DesignPackageAssetV1[]; faces: readonly DesignPackageFontFaceV1[] }>,
) {
    const assets = new Map(existing?.assets);
    for (const asset of added?.assets ?? []) assets.set(asset.assetId, asset);
    const fontFaces = [...(existing?.fontFaces ?? [])];
    const seenFontFaces = new Set(fontFaces.map(fontFaceIdentityKey));
    for (const face of added?.faces ?? []) {
        const key = fontFaceIdentityKey(face);
        if (!seenFontFaces.has(key)) {
            seenFontFaces.add(key);
            fontFaces.push(face);
        }
    }
    return { assets, fontFaces };
}

/** Add content-addressed media while preserving the Work snapshot and existing package members. */
export function prepareDesignWorkMedia(
    work: DesignWorkV1,
    existing: Parameters<typeof mergeDesignPackageMedia>[0],
    added: NonNullable<Parameters<typeof mergeDesignPackageMedia>[1]>,
) {
    const { assets, fontFaces } = mergeDesignPackageMedia(existing, added);
    if (work.assets.some(id => !assets.has(id))) {
        throw new PluginError({ code: 'design_invalid_snapshot', message: 'Import the missing Design assets before saving the package.' });
    }
    const assetIds = [...new Set(added.assets.map(asset => asset.assetId))];
    const snapshot = includeDesignWorkAssetIds(work, assetIds);
    return { snapshot, assetIds, assets, fontFaces };
}

export function mergeDesignWorkMedia(...args: Parameters<typeof prepareDesignWorkMedia>) {
    const media = prepareDesignWorkMedia(...args);
    return {
        ...media,
        bytes: encodeDesignPackageV1({
            snapshot: JSON.stringify(media.snapshot), assets: [...media.assets.values()], fontFaces: media.fontFaces,
        }),
    };
}

function hasKeys<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parseFontFaces(value: unknown, mimeByAssetId: ReadonlyMap<string, string>): readonly DesignPackageFontFaceV1[] {
    const parsed = DesignPackageFontFacesV1Schema.safeParse(value);
    if (!parsed.success || parsed.data.some(face => mimeByAssetId.get(face.assetId) !== 'font/woff2')) {
        invalidPackage('Design package font faces must reference bundled WOFF2 assets.');
    }
    return parsed.data;
}

/**
 * One UTF-8 JSON manifest line followed by the asset bytes in manifest order.
 * The snapshot is the existing Design body text, so its owning reducer parses
 * the same format for inline and packaged snapshots.
 */
export function encodeDesignPackageV1(input: Readonly<{
    snapshot: string;
    assets: readonly DesignPackageAssetV1[];
    fontFaces?: readonly DesignPackageFontFaceV1[];
}>): Uint8Array {
    const mimeByAssetId = new Map<string, string>();
    let payloadSize = 0;
    const assets: AssetEntry[] = input.assets.map(asset => {
        const { assetId, mime, bytes } = asset;
        const path = assetPath(assetId);
        if (mimeByAssetId.has(assetId)) invalidPackage('Duplicate Design package asset identity.');
        mimeByAssetId.set(assetId, mime);
        checkMedia(mime, bytes);
        payloadSize += bytes.byteLength;
        return { assetId, path, mime, sizeBytes: bytes.byteLength, sha256: computeSha256HexDigest(bytes) };
    });

    const manifest: Manifest = { v: 1, snapshot: input.snapshot, assets, fontFaces: parseFontFaces(input.fontFaces ?? [], mimeByAssetId) };
    return writePackage(manifest, payloadSize, input.assets.map(asset => asset.bytes));
}

function writePackage(manifest: Manifest, payloadSize: number, members: readonly Uint8Array[]): Uint8Array {
    const header = utf8.encode(JSON.stringify(manifest) + '\n');
    const result = new Uint8Array(header.byteLength + payloadSize);
    result.set(header);
    let offset = header.byteLength;
    for (const bytes of members) {
        result.set(bytes, offset);
        offset += bytes.byteLength;
    }
    return result;
}

export function decodeDesignPackageV1(bytes: Uint8Array, options?: DesignPackageReadOptionsV1): Readonly<{
    snapshot: string;
    assets: ReadonlyMap<string, DesignPackageAssetV1>;
    mimeByAssetId: ReadonlyMap<string, string>;
    sha256ByImageId?: ReadonlyMap<string, string>;
    fontFaces: readonly DesignPackageFontFaceV1[];
    rewriteSnapshot?: (snapshot: string) => Uint8Array;
}> {
    const newline = bytes.indexOf(10);
    if (newline < 0) invalidPackage('Missing Design package manifest.');
    let manifest: unknown;
    try {
        manifest = JSON.parse(readUtf8.decode(bytes.subarray(0, newline)));
    } catch {
        invalidPackage('Invalid Design package manifest.');
    }
    if (!hasKeys(manifest, ['v', 'snapshot', 'assets', 'fontFaces']) || manifest.v !== 1
        || typeof manifest.snapshot !== 'string' || !Array.isArray(manifest.assets)) {
        invalidPackage('Unsupported or invalid Design package manifest.');
    }

    const assets = new Map<string, DesignPackageAssetV1>();
    const mimeByAssetId = new Map<string, string>();
    const sha256ByImageId = new Map<string, string>();
    const entries: AssetEntry[] = [];
    let offset = newline + 1;
    for (const entry of manifest.assets as readonly unknown[]) {
        if (!hasKeys(entry, ['assetId', 'path', 'mime', 'sizeBytes', 'sha256'])
            || typeof entry.assetId !== 'string' || typeof entry.mime !== 'string'
            || typeof entry.sha256 !== 'string' || typeof entry.sizeBytes !== 'number'
            || !Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes <= 0) {
            invalidPackage('Invalid Design package asset entry.');
        }
        const { assetId, path, mime, sizeBytes, sha256 } = entry;
        if (path !== assetPath(assetId)) invalidPackage('Invalid Design package asset path.');
        if (mimeByAssetId.has(assetId)) invalidPackage('Duplicate Design package asset identity.');
        mimeByAssetId.set(assetId, mime);
        if (sizeBytes > bytes.byteLength - offset) invalidPackage('Invalid Design package asset length.');
        const content = bytes.subarray(offset, offset + sizeBytes);
        if (computeSha256HexDigest(content) !== sha256) invalidPackage('Design package asset digest mismatch.');
        checkMedia(mime, content);
        if (mime.startsWith('image/')) sha256ByImageId.set(assetId, sha256);
        if (options?.prepareSnapshotRewrite) entries.push({ assetId, path, mime, sizeBytes, sha256 });
        else if (options?.includeAssets !== false) assets.set(assetId, { assetId, mime, bytes: new Uint8Array(content) });
        offset += sizeBytes;
    }
    if (offset !== bytes.byteLength) invalidPackage('Invalid Design package length.');
    const fontFaces = parseFontFaces(manifest.fontFaces, mimeByAssetId);
    const opened = { snapshot: manifest.snapshot, assets, mimeByAssetId, sha256ByImageId, fontFaces };
    if (!options?.prepareSnapshotRewrite) return opened;
    // Keep an owned copy of the validated payload. The caller can still mutate its input bytes.
    const payload = new Uint8Array(bytes.subarray(newline + 1));
    const verifiedFontFaces = fontFaces.map(face => ({ ...face }));
    return { ...opened, rewriteSnapshot: snapshot => writePackage(
        { v: 1, snapshot, assets: entries, fontFaces: verifiedFontFaces }, payload.byteLength, [payload],
    ) };
}
