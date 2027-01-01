import { clearLocalOutboundUserMessage, projectLocalOutboundUserMessage } from '@/sync/domains/messages/outgoingUserMessage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';

export type SentMessageAddress = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sessionId: string;
    localId: string;
    recipient?: PendingMessage['recipient'];
}>;

/** The message stands in the conversation from Send on, as its ordinary outgoing row. */
export function showSentMessage({ lifetime, sessionId, localId, recipient }: SentMessageAddress, message: Readonly<{
    text: string; displayText?: string; metaOverrides?: Record<string, unknown>;
}>): boolean {
    if (storage.getState().sessionPending[sessionId]?.messages.some((row) => row.localId === localId)) return false;
    const { text, displayText, metaOverrides } = message;
    projectLocalOutboundUserMessage({ sessionId, localId, text, displayText, recipient, authorScope: lifetime.scope, deliveryStatus: 'queued',
        rawRecord: { role: 'user', content: { type: 'text', text },
            meta: { ...metaOverrides, ...(displayText === undefined ? {} : { displayText }) } } });
    return true;
}

/** Keep the outgoing row until Home replaces it or the draft returns to the composer. */
export function settleSentMessageRow(message: SentMessageAddress, outcome: boolean | 'unconfirmed'): boolean {
    const { sessionId, localId } = message;
    const rows = (storage.getState().sessionPending[sessionId]?.messages ?? []).filter((row) => row.localId === localId);
    const shown = rows.find((row) => row.id === localId && row.source === 'local_outbound'
        && !row.pendingOutboxScope && !row.pendingOutboxOperation && !row.pendingLaunch);
    if (!shown) return false;
    if (outcome === false || rows.length > 1) {
        clearLocalOutboundUserMessage({ sessionId, localId });
        return false;
    }
    if (outcome === 'unconfirmed') {
        storage.getState().upsertPendingMessage(sessionId, { ...shown, sendState: 'unconfirmed' });
        return false;
    }
    storage.getState().upsertPendingMessage(sessionId, { ...shown, deliveryStatus: 'accepted', sendState: undefined });
    return true;
}
