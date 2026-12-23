import { Icon } from '@/components/ui/icons/Icon';
import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { t } from '@/text';
import type { AttachmentDraft } from './attachmentDraftModel';

/**
 * While a sent file has no byte moving, the composer says whom it is waiting for: before the Machine has taken
 * the first one, and after the last until it has stored the file. The file's own x stops the Send.
 */
export function buildAttachmentUploadWaitingBadge(drafts: readonly AttachmentDraft[], machine: string): AgentInputStatusBadge | null {
    const waiting = drafts.some(({ status, uploadProgress }) => status === 'uploading'
        && (!uploadProgress || uploadProgress.uploadedBytes <= 0 || uploadProgress.uploadedBytes >= uploadProgress.totalBytes));
    if (!waiting) return null;
    const label = t('attachments.upload.waiting', { machine });
    return {
        key: 'attachment-upload-waiting', label, accessibilityLabel: label, testID: 'agent-input-attachment-upload-waiting',
        tone: 'active', emphasis: 'quiet',
        icon: (tint: string) => <Icon name="arrow-up" size={14} color={tint} />,
    };
}
