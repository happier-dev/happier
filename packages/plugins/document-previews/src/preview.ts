import {
    HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    type ArtifactHtmlBundleV1, type OpenableContentRef, type PluginUiHostApi,
} from '@happier-dev/plugin-sdk/ui';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { DocumentArchive } from './archive.js';

export type DocumentFormat = 'docx' | 'xlsx' | 'pptx' | 'zip' | 'epub';
export type PreviewPartLabel = string | { kind: 'document' } | { kind: 'chapter' | 'sheet' | 'slide'; number: number };
export type PreviewPart = Readonly<{ id: string; label: PreviewPartLabel; kind?: 'folder' | 'symlink' | 'file' }>;
export type PreviewPage =
    | Readonly<{ kind: 'document'; bundle: ArtifactHtmlBundleV1 }>
    | Readonly<{ kind: 'text'; text: string; truncated: boolean }>
    | Readonly<{ kind: 'image'; uri: string }>
    | Readonly<{ kind: 'unsupported'; truncated?: boolean }>;
export type Preview = Readonly<{
    parts: readonly PreviewPart[];
    select(id: string, signal?: AbortSignal): Promise<PreviewPage>;
}>;
export type PreparePreview = (archive: DocumentArchive, signal?: AbortSignal) => Preview | Promise<Preview>;
export type PreviewResult =
    | Readonly<{ status: 'ready'; preview: Preview }>
    | Readonly<{ status: 'tooLarge'; sizeBytes: number }>
    | Readonly<{ status: 'cancelled' | 'changed' | 'unavailable' | 'unsupported' }>;

export async function readDocumentPreview(
    host: Pick<PluginUiHostApi, 'statOpenableContent' | 'readOpenableContent'>,
    ref: OpenableContentRef,
    prepare: PreparePreview,
    signal?: AbortSignal,
): Promise<PreviewResult> {
    const options = signal ? { signal } : undefined;
    const maxBytes = HARD_OPENABLE_CONTENT_MAX_BYTES_V1;
    let read: Awaited<ReturnType<PluginUiHostApi['readOpenableContent']>>;
    try {
        signal?.throwIfAborted();
        const stat = await host.statOpenableContent(ref, options);
        if (stat.status !== 'ready') return stat;
        read = await host.readOpenableContent({ ref, expectedRevision: stat.revision, maxBytes }, options);
    } catch {
        return { status: signal?.aborted ? 'cancelled' : 'unavailable' };
    }
    if (read.status !== 'ready') return read;
    if (read.content.kind !== 'base64') return { status: 'unsupported' };
    try {
        signal?.throwIfAborted();
        const archive = new DocumentArchive(decodeBase64(read.content.base64, 'base64'));
        const preview = await prepare(archive, signal);
        return signal?.aborted ? { status: 'cancelled' } : { status: 'ready', preview };
    } catch {
        return { status: signal?.aborted ? 'cancelled' : 'unsupported' };
    }
}
