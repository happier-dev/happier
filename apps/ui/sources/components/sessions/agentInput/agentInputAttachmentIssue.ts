import { t } from '@/text';
import type { AgentInputAttachmentsRowItem } from './agentInputContracts';

/** Why an attached item can't be sent as it is. The tray row and the item's chip in the text say the same. */
export function resolveAttachmentError(item: AgentInputAttachmentsRowItem): string | null {
    if (item.status === 'error') return item.error?.trim() || t('common.error');
    if (item.availability === 'invalid') return t('errors.invalidFormat');
    return null;
}

/**
 * An item that cannot be read right now (its source is offline, signed out) keeps its last-known name: the
 * reason is in its accessible name and tooltip, not a red alarm on the chip.
 */
export function resolveAttachmentNote(item: AgentInputAttachmentsRowItem): string | null {
    // Only a known reason is said: the chip shows no unavailable state of its own (D4).
    return item.availability === 'unavailable' ? item.availabilityReason?.trim() || null : null;
}
