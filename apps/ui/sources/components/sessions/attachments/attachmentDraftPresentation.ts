import type { AttachmentUploadSource } from '@/sync/domains/attachments/attachmentsUploadFileSource';
import { projectAgentInputAttachmentRowItem, type AgentInputAttachment, type AgentInputAttachmentsRowItem, type AgentInputPastedTextAttachment } from '@/components/sessions/agentInput/agentInputContracts';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { t } from '@/text';
import type { AttachmentDraft } from './attachmentDraftModel';

export function resolveAttachmentSourceName(source: AttachmentUploadSource): string {
    return source.kind === 'web' ? source.file.name : source.name;
}

export function resolveAttachmentMediaPresentation(source: AttachmentUploadSource) {
    if (source.kind === 'folder') return null;
    const viewer = resolveFileViewerKind(source.kind === 'web'
        ? { path: source.file.name, mimeType: source.file.type }
        : { path: source.name, mimeType: source.mimeType, ...(source.kind === 'memory' ? { head: source.bytes } : {}) });
    return viewer.kind === 'image' || viewer.kind === 'svg' || viewer.kind === 'video' ? viewer : null;
}

/** Tray and offscreen numbering consume the same source-to-row presentation. */
export function projectAttachmentDraftToAgentInputAttachment(draft: AttachmentDraft, options: Readonly<{
    webPreviewUri?: string;
    onRemove?: () => void;
    removeAccessibilityLabel?: string;
    stageEdit?: AgentInputAttachment['stageEdit'];
    preparePastedTextEdit?: AgentInputPastedTextAttachment['prepareEdit'];
}> = {}): AgentInputAttachment {
    const source = draft.source;
    const media = resolveAttachmentMediaPresentation(source);
    const image = media && media.kind !== 'video' ? media : null;
    const uri = source.kind === 'native' ? source.uri
        : source.kind === 'memory' ? source.previewUri : options.webPreviewUri;
    const name = resolveAttachmentSourceName(source);
    const videoSource = media?.kind === 'video' && draft.errorCode !== 'attachment_source_missing'
        ? source.kind === 'memory' ? { kind: 'bytes' as const, bytes: source.bytes, name }
            : uri ? { kind: 'uri' as const, uri } : undefined
        : undefined;
    const pastedTextNumber = (source.kind === 'web' || source.kind === 'memory') ? source.pastedTextNumber : undefined;
    const pastedText = pastedTextNumber === undefined || (source.kind !== 'web' && source.kind !== 'memory') ? null : {
            name, number: pastedTextNumber, bytes: source.kind === 'web' ? source.file.size : source.bytes.byteLength,
            prepareEdit: options.preparePastedTextEdit,
            readText: async () => {
                if (draft.errorCode === 'attachment_source_missing') throw new Error(t('attachments.alerts.sourceMissingBody'));
                const bytes = source.kind === 'memory' ? source.bytes : new Uint8Array(await source.file.arrayBuffer());
                return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
            },
        };
    return {
        key: draft.id, label: pastedText ? t('composerReferences.pastedText', { number: pastedText.number }) : name,
        ...(pastedText ? { pastedText } : {}),
        attachmentType: source.kind === 'folder' ? 'folder' : 'file', status: draft.status,
        preview: videoSource ? { kind: 'video', source: { enabled: true, source: videoSource, mimeType: media?.mimeType } }
            : uri && image ? { kind: 'image', uri, mimeType: image.mimeType } : undefined,
        uploadProgress: draft.uploadProgress, error: draft.error, errorCode: draft.errorCode,
        ...(options.onRemove ? { onRemove: options.onRemove } : {}),
        ...(options.removeAccessibilityLabel ? { removeAccessibilityLabel: options.removeAccessibilityLabel } : {}),
        ...(image && options.stageEdit ? { stageEdit: options.stageEdit, hasImageMarks: draft.edit !== undefined } : {}),
    };
}

/** Picture identity survives an unmount; only its hook-owned web preview URL expires. */
export function projectAttachmentDraftToAgentInputRowItem(draft: AttachmentDraft): AgentInputAttachmentsRowItem {
    const row = projectAgentInputAttachmentRowItem(projectAttachmentDraftToAgentInputAttachment(draft));
    const media = resolveAttachmentMediaPresentation(draft.source);
    return media && media.kind !== 'video'
        ? { ...row, kind: 'media', media: 'image' } : row;
}
