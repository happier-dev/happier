import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { openZipEntriesV1, readIconifyJsonV1, readTarGzipEntriesV1, RegistryAssetPackPayloadV1Schema } from '@happier-dev/plugin-sdk/resources';

import { DESIGN_IMAGE_MIME_TYPES, designImageMimeFromFilename, type DesignImageMime } from './designMediaImport.js';

export type DesignAssetImportMetadataV1 = Readonly<{
    author?: Readonly<{ text: string; url?: string }>;
    licence?: Readonly<{ label: string; termsUrl?: string }>;
}>;

/** Raw data selected by a person or unpacked from their admitted archive, before SVG-mode normalization. */
export type DesignAssetImportFileV1 = Readonly<{
    path: string;
    mime: DesignImageMime;
    bytes: Uint8Array;
    source: 'selected' | 'archive' | 'generated';
    metadata?: DesignAssetImportMetadataV1;
}>;

export type DesignAssetImportDiagnosticV1 = Readonly<{
    path: string;
    code: 'invalid_iconify_json' | 'invalid_iconify_icon' | 'unsupported_selection';
}>;

export type DesignAssetImportFilesResultV1 = Readonly<{
    files: readonly DesignAssetImportFileV1[];
    diagnostics: readonly DesignAssetImportDiagnosticV1[];
}>;

type RawFile = Readonly<{ path: string; bytes: Uint8Array; source: 'selected' | 'archive'; mime?: string }>;
export type DesignAssetImportSelectionV1 = Readonly<{ filename: string; mime: string; bytes: Uint8Array }>;

const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();
const assetPackFields = RegistryAssetPackPayloadV1Schema.shape;

function invalidImport(message: string): never {
    throw new PluginError({ code: 'design_package_invalid', message });
}

function isDesignImageMime(mime: string): mime is DesignImageMime {
    return (DESIGN_IMAGE_MIME_TYPES as readonly string[]).includes(mime);
}

function directory(path: string): string {
    const separator = path.lastIndexOf('/');
    return separator === -1 ? '' : path.slice(0, separator);
}

function filename(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

function imageMime(path: string, mime?: string): DesignImageMime | undefined {
    return designImageMimeFromFilename(path) ?? (mime !== undefined && isDesignImageMime(mime) ? mime : undefined);
}

function json(bytes: Uint8Array): unknown | undefined {
    try {
        return JSON.parse(decoder.decode(bytes));
    } catch {
        return undefined;
    }
}

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function metadata(value: unknown): DesignAssetImportMetadataV1 | undefined {
    const info = record(value);
    if (!info) return undefined;
    const authorInfo = record(info.author);
    const author = assetPackFields.credit.safeParse({ text: authorInfo?.name });
    const authorWithUrl = author.success
        ? assetPackFields.credit.safeParse({ text: author.data?.text, url: authorInfo?.url })
        : undefined;
    const licenceInfo = record(info.license);
    const licence = assetPackFields.rights.safeParse({ label: licenceInfo?.title ?? licenceInfo?.spdx });
    const licenceWithUrl = licence.success
        ? assetPackFields.rights.safeParse({ label: licence.data?.label, termsUrl: licenceInfo?.url })
        : undefined;
    const result: DesignAssetImportMetadataV1 = {
        ...(author.success ? { author: { text: author.data!.text,
            ...(authorWithUrl?.success && authorWithUrl.data?.url ? { url: authorWithUrl.data.url } : {}) } } : {}),
        ...(licence.success ? { licence: { label: licence.data!.label,
            ...(licenceWithUrl?.success && licenceWithUrl.data?.termsUrl ? { termsUrl: licenceWithUrl.data.termsUrl } : {}) } } : {}),
    };
    return result.author || result.licence ? result : undefined;
}

function archiveKind(filename: string, mime: string): 'zip' | 'tar-gzip' | undefined {
    const lower = filename.toLowerCase();
    if (mime === 'application/zip' || lower.endsWith('.zip')) return 'zip';
    if (mime === 'application/gzip' || mime === 'application/x-gzip' || lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) return 'tar-gzip';
    return undefined;
}

async function archiveFiles(kind: 'zip' | 'tar-gzip', bytes: Uint8Array, signal?: AbortSignal): Promise<readonly RawFile[]> {
    if (kind === 'tar-gzip') return (await readTarGzipEntriesV1(bytes, signal, archiveEntryIsUseful))
        .map(file => ({ ...file, source: 'archive' as const }));
    const archive = await openZipEntriesV1(bytes, signal);
    try {
        return await Promise.all(archive.entries.filter(entry => !entry.directory && archiveEntryIsUseful(entry.path))
            .map(async entry => ({ path: entry.path, bytes: await entry.read(), source: 'archive' as const })));
    } finally {
        await archive.close();
    }
}

function archiveEntryIsUseful(path: string): boolean {
    const name = filename(path).toLowerCase();
    return imageMime(path) !== undefined || name === 'icons.json' || name === 'info.json';
}

function iconPath(path: string, prefix: string, name: string): string {
    const base = path.replace(/\.json$/iu, '');
    return `${base}/${prefix}-${name}.svg`;
}

function filesFromRaw(raw: readonly RawFile[]): DesignAssetImportFilesResultV1 {
    const infoByDirectory = new Map<string, DesignAssetImportMetadataV1>();
    for (const file of raw) {
        if (filename(file.path).toLowerCase() !== 'info.json') continue;
        const info = metadata(json(file.bytes));
        if (info) infoByDirectory.set(directory(file.path), info);
    }
    const files: DesignAssetImportFileV1[] = [];
    const diagnostics: DesignAssetImportDiagnosticV1[] = [];
    for (const file of raw) {
        const name = filename(file.path).toLowerCase();
        const mime = imageMime(file.path, file.mime);
        if (mime) {
            const itemMetadata = file.source === 'archive' ? infoByDirectory.get(directory(file.path)) : undefined;
            files.push({ path: file.path, mime, bytes: file.bytes, source: file.source, ...(itemMetadata ? { metadata: itemMetadata } : {}) });
            continue;
        }
        if (name === 'info.json') continue;
        const isSelectedJson = file.source === 'selected' && (file.mime === 'application/json' || file.path.toLowerCase().endsWith('.json'));
        if (!isSelectedJson && name !== 'icons.json') {
            if (file.source === 'selected') diagnostics.push({ path: file.path, code: 'unsupported_selection' });
            continue;
        }
        const collection = readIconifyJsonV1(json(file.bytes));
        if (!collection) {
            diagnostics.push({ path: file.path, code: 'invalid_iconify_json' });
            continue;
        }
        const itemMetadata = infoByDirectory.get(directory(file.path));
        for (const name of collection.names) {
            const svg = collection.readSvg(name);
            if (svg === null) {
                diagnostics.push({ path: `${file.path}#${name}`, code: 'invalid_iconify_icon' });
                continue;
            }
            files.push({ path: iconPath(file.path, collection.prefix, name), mime: 'image/svg+xml', bytes: encoder.encode(svg), source: 'generated',
                ...(itemMetadata ? { metadata: itemMetadata } : {}) });
        }
    }
    return { files, diagnostics };
}

/** Decode admitted source files into supported media without evaluating package code or choosing an SVG mode. */
export async function readDesignAssetImportSelectionV1(
    inputs: readonly DesignAssetImportSelectionV1[],
    signal?: AbortSignal,
): Promise<DesignAssetImportFilesResultV1> {
    signal?.throwIfAborted();
    const selected: RawFile[] = [];
    const archiveResults: DesignAssetImportFilesResultV1[] = [];
    for (const input of inputs) {
        const archive = archiveKind(input.filename, input.mime);
        if (archive) archiveResults.push(filesFromRaw(await archiveFiles(archive, input.bytes, signal)));
        else selected.push({ path: input.filename, bytes: input.bytes, source: 'selected', mime: input.mime });
    }
    const selectedResult = filesFromRaw(selected);
    const result = {
        files: [...selectedResult.files, ...archiveResults.flatMap(item => item.files)],
        diagnostics: [...selectedResult.diagnostics, ...archiveResults.flatMap(item => item.diagnostics)],
    };
    if (result.files.length !== 0) return result;
    invalidImport('Choose an image, Iconify JSON collection, ZIP, or npm package archive.');
}

/** Single-file Action adapter for the same picker/import decoding owner. */
export async function readDesignAssetImportFilesV1(input: DesignAssetImportSelectionV1, signal?: AbortSignal): Promise<DesignAssetImportFilesResultV1> {
    return readDesignAssetImportSelectionV1([input], signal);
}
