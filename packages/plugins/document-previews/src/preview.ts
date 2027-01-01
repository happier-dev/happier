import {
    HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    type ArtifactHtmlBundleV1, type OpenableContentRef, type PluginUiHostApi,
} from '@happier-dev/plugin-sdk/ui';
import { computeSha256HexDigest, decodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { DocumentArchive } from './archive.js';

export type DocumentFormat = 'docx' | 'xlsx' | 'pptx' | 'zip' | 'epub';
export type PreviewPartLabel = string | { kind: 'document' } | { kind: 'chapter' | 'sheet' | 'slide'; number: number };
export type PreviewPart = Readonly<{ id: string; label: PreviewPartLabel; kind?: 'folder' | 'symlink' | 'file' }>;
export type PreviewPage =
    /** `resultsMissing`: the sheet has formulas whose results the file doesn't hold; nothing here works them out. */
    | Readonly<{ kind: 'document'; bundle: ArtifactHtmlBundleV1; resultsMissing?: true }>
    | Readonly<{ kind: 'text'; text: string; truncated: boolean }>
    | Readonly<{ kind: 'image'; uri: string }>
    | Readonly<{ kind: 'unsupported'; truncated?: boolean }>;
export type Preview = Readonly<{
    parts: readonly PreviewPart[];
    select(id: string, signal?: AbortSignal): Promise<PreviewPage>;
}>;
export type PreparePreview = (archive: DocumentArchive, signal?: AbortSignal) => Preview | Promise<Preview>;
export type PreviewResult =
    | Readonly<{ status: 'ready'; preview: Preview; revision: string; changedSince?: true }>
    | Readonly<{ status: 'tooLarge'; sizeBytes: number }>
    | Readonly<{ status: 'cancelled' | 'changed' | 'unavailable' | 'unsupported' }>;

type ContentHost = Pick<PluginUiHostApi, 'statOpenableContent' | 'readOpenableContent'>;

export type DocumentBytesResult =
    | Readonly<{ status: 'ready'; bytes: Uint8Array; revision: string }>
    | Readonly<{ status: 'tooLarge'; sizeBytes: number }>
    | Readonly<{ status: 'cancelled' | 'changed' | 'unavailable' | 'unsupported'; code?: string }>;

export function documentFailureCode(error: unknown, fallback: string): string {
    return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : fallback;
}

export async function readDocumentBytes(
    host: ContentHost,
    ref: OpenableContentRef,
    signal?: AbortSignal,
    currentRevision?: string | ((observedRevision: string) => boolean),
): Promise<DocumentBytesResult | { status: 'unchanged' }> {
    const options = signal ? { signal } : undefined;
    try {
        signal?.throwIfAborted();
        const stat = await host.statOpenableContent(ref, options);
        if (stat.status !== 'ready') return stat.status === 'unavailable' ? { status: stat.status, code: stat.errorCode } : stat;
        const keepCurrent = typeof currentRevision === 'function' ? currentRevision(stat.revision) : stat.revision === currentRevision;
        if (keepCurrent) return { status: 'unchanged' };
        const read = await host.readOpenableContent({
            ref, expectedRevision: stat.revision, maxBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
        }, options);
        signal?.throwIfAborted();
        if (read.status !== 'ready') return read.status === 'unavailable' ? { status: read.status, code: read.errorCode } : read;
        if (read.content.kind !== 'base64') return { status: 'unsupported' };
        return { status: 'ready', bytes: decodeBase64(read.content.base64, 'base64'), revision: read.revision };
    } catch (error) {
        return signal?.aborted ? { status: 'cancelled' }
            : { status: 'unavailable', code: documentFailureCode(error, 'unavailable') };
    }
}

export function previewDocumentBytes(bytes: Uint8Array, prepare: PreparePreview, signal?: AbortSignal): Preview | Promise<Preview> {
    signal?.throwIfAborted();
    return prepare(new DocumentArchive(bytes), signal);
}

export async function readDocumentPreview(
    host: ContentHost,
    ref: OpenableContentRef,
    prepare: PreparePreview,
    signal?: AbortSignal,
    currentRevision?: Parameters<typeof readDocumentBytes>[3],
    /** The version the opener meant; the answer says when the file is another one by now. */
    meant?: string,
): Promise<PreviewResult | { status: 'unchanged' }> {
    const read = await readDocumentBytes(host, ref, signal, currentRevision);
    if (read.status !== 'ready') {
        if (read.status === 'tooLarge' || read.status === 'unchanged') return read;
        return { status: read.status };
    }
    try {
        const preview = await previewDocumentBytes(read.bytes, prepare, signal);
        return signal?.aborted ? { status: 'cancelled' } : { status: 'ready', preview, revision: read.revision,
            ...(meant !== undefined && computeSha256HexDigest(read.bytes) !== meant ? { changedSince: true as const } : {}) };
    } catch {
        return { status: signal?.aborted ? 'cancelled' : 'unsupported' };
    }
}
