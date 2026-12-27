import { parseSessionMediaMessageMeta, type ParsedSessionMediaMessageMeta, type SessionMediaInlineMediaSummary } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { isSessionMediaInlineRenderableImageMimeType } from '@/components/sessions/media/presentation';
import { readStoredHappierMetaEnvelope, type HappierMetaEnvelope } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { AttachmentsMessageMetaV1Schema, type AttachmentsMessageMetaV1 } from '@/sync/domains/attachments/attachmentsMessageMeta';
import type { Message } from '@happier-dev/session-core/messages';
import { EXECUTION_RUN_KIND_BY_INTENT } from '@happier-dev/protocol/execution/runs/startRequest';

export type { HappierMetaEnvelope };

/** New SCM result rows keep their captured payload in the tool body; history may carry it in metadata. */
export function readMessageHappierMetaEnvelope(message: Message): HappierMetaEnvelope | null {
    const envelope = parseHappierMetaEnvelope(message.meta);
    if (envelope?.kind === EXECUTION_RUN_KIND_BY_INTENT.scm_diff_summary
        && envelope.payload === undefined
        && message.kind === 'tool-call') {
        return { ...envelope, payload: message.tool.result };
    }
    return envelope;
}

export function readTranscriptAttachmentsMeta(meta: unknown): AttachmentsMessageMetaV1 | null {
    const primary = parseHappierMetaEnvelope(meta);
    const envelope = primary?.kind === 'attachments.v1' ? primary : parseHappierMetaEnvelope(meta, 'happierAttachments');
    if (envelope?.kind !== 'attachments.v1') return null;
    const parsed = AttachmentsMessageMetaV1Schema.safeParse(envelope.payload);
    return parsed.success && parsed.data.attachments.length > 0 ? parsed.data : null;
}

export function readTranscriptSessionMediaMeta(meta: unknown): ParsedSessionMediaMessageMeta | null {
    const primary = parseHappierMetaEnvelope(meta);
    const envelope = primary?.kind === 'session_media.v1' ? primary : parseHappierMetaEnvelope(meta, 'happierMedia');
    return parseSessionMediaMessageMeta(envelope);
}

/** Display native picture bytes through the Session viewer without presenting them as workspace files. */
export function readTranscriptDisplaySessionMediaMeta(meta: unknown, role: 'user' | 'agent'): ParsedSessionMediaMessageMeta | null {
    const stored = readTranscriptSessionMediaMeta(meta);
    if (!meta || typeof meta !== 'object' || !('externalSessionMedia' in meta) || !Array.isArray(meta.externalSessionMedia)) {
        return stored;
    }
    const inlineMedia: SessionMediaInlineMediaSummary[] = [];
    const blocks: readonly unknown[] = meta.externalSessionMedia;
    for (const [index, raw] of blocks.entries()) {
        if (!raw || typeof raw !== 'object' || !('type' in raw) || raw.type !== 'image') continue;
        const id = `external-image-${index + 1}`;
        const declaredMimeType = 'mimeType' in raw && typeof raw.mimeType === 'string' ? raw.mimeType.trim().toLowerCase() : null;
        const mimeType = isSessionMediaInlineRenderableImageMimeType(declaredMimeType) ? declaredMimeType : null;
        const data = 'data' in raw && typeof raw.data === 'string' ? raw.data : '';
        const sizeBytes = mimeType ? readCanonicalPaddedBase64DecodedLength(data) : null;
        const picture = { id, mediaKind: 'image', role: role === 'user' ? 'input' : 'output',
            category: role === 'user' ? 'attachment' : 'generated' } as const;
        if (!mimeType || !sizeBytes) {
            inlineMedia.push({ ...picture, status: 'unavailable', name: `image-${index + 1}`, failureCode: 'invalid_source_file' });
            continue;
        }
        const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice('image/'.length);
        inlineMedia.push({ ...picture, path: id, name: `image-${index + 1}.${extension}`, mimeType, sizeBytes,
            inlinePreviewUri: `data:${mimeType};base64,${data}` });
    }
    if (inlineMedia.length === 0) return stored;
    return { inlineImages: stored?.inlineImages ?? [], inlineMedia: [...(stored?.inlineMedia ?? []), ...inlineMedia] };
}

export function parseHappierMetaEnvelope(meta: unknown, key = 'happier'): HappierMetaEnvelope | null {
    if (!meta || typeof meta !== 'object') return null;
    const record = meta as Record<string, unknown>;
    const envelope = record[key];
    if (envelope !== undefined && envelope !== null) {
        const parsed = readStoredHappierMetaEnvelope(envelope);
        if (parsed) return parsed;
    }
    if (Object.prototype.hasOwnProperty.call(record, key)) return null;

    // Generated Session user input keeps its typed machine contract in the canonical structured
    // input envelope. Adapt recognized built-in events into the one transcript renderer registry
    // instead of storing or selecting from a second `meta.happier` representation.
    if (key !== 'happier') return null;
    const structuredInput = record.happierStructuredInputV1;
    if (!structuredInput || typeof structuredInput !== 'object' || Array.isArray(structuredInput)) return null;
    const completion = (structuredInput as Record<string, unknown>).executionRunCompletion;
    if (completion === undefined) return null;
    return { kind: 'execution_run_completion.v1', payload: completion };
}
