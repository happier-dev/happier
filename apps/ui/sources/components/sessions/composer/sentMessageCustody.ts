import * as React from 'react';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { isRecoveredHistoryTranscriptObservation } from '@happier-dev/session-core/messages';

import { readAttachmentDraftSourceId } from '@/components/sessions/attachments/attachmentDraftModel';
import {
    flushAttachmentDraftsForKey,
    getAttachmentDraftsSnapshotForKey,
    loadAttachmentDraftsForKey,
    retainAttachmentDraftsForKey,
    settleAttachmentDraftsForKey,
} from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { hasSessionMessageAtHome } from '@/sync/api/session/sessionMessageInvocationApi';
import { clearLocalOutboundUserMessage, projectLocalOutboundUserMessage } from '@/sync/domains/messages/outgoingUserMessage';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ArmedAgentContinuationInputCustody } from '@/sync/domains/session/input/continueSessionWithArmedAgent';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import type { StorageState } from '@/sync/store/types';
import { clearSessionDraftCurrentnessLocal, clearSessionMessagingDraftMutationAttempt, clearUndeliveredFirstMessage, flushSessionDraft, flushSessionDraftLocally, readSessionMessagingDraftMutationAttempt, restoreSubmittedComposerDraft, subscribeSessionDraft, takeAbandonedSubmittedComposerDrafts } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type SentMessageAddress = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sessionId: string;
    localId: string;
    recipient?: PendingMessage['recipient'];
}>;

/**
 * Where one submitted localId has got to, canonically — the single reader for
 * both questions the transition asks about it: whether it was admitted at all,
 * and whether anything has carried it yet.
 *
 * They are answered together because they come from the same two store slices,
 * and because a queued-input signal that cannot see `delivered` outlives the
 * message it describes: the armed outcome stays on screen for the life of the
 * Session, so a Session that answers and later idles out would otherwise be
 * reported as one whose message never went.
 */
export function selectCanonicalOutboundHandoffForLocalId(
    state: StorageState,
    sessionId: string,
    localId: string | null,
): ArmedAgentContinuationInputCustody {
    if (!localId) return 'absent';

    const sessionMessages = state.sessionMessages[sessionId];
    const messagesById = sessionMessages?.messagesById ?? sessionMessages?.messagesMap;
    // The transcript is checked FIRST: a materialized row is the stronger fact,
    // and a pending row can briefly survive its own materialization.
    const isDelivered = messagesById !== undefined && Object.values(messagesById).some((message) => (
        message.kind === 'user-text'
        && message.localId === localId
        && !isRecoveredHistoryTranscriptObservation(message)
    ));
    if (isDelivered) return 'delivered';

    const pending = state.sessionPending[sessionId];
    // `discarded` still proves admission, but nothing is waiting on a runtime
    // for it, so it does not count as queued.
    const isQueued = (pending?.messages ?? []).some((message) => (
        message.source === 'server_pending' && message.localId === localId
    ));
    if (isQueued) return 'queued';
    return (pending?.discarded ?? []).some((message) => (
        message.source === 'server_pending' && message.localId === localId
    )) ? 'delivered' : 'absent';
}

/** An exact acceptance retires only the device-local sources sent under this identity. */
export async function clearAcceptedSessionMessageDraftAttempt({ lifetime, sessionId, localId, recipient }: SentMessageAddress): Promise<void> {
    if (recipient || !lifetime.isCurrent()) return;
    const { scope } = lifetime;
    clearUndeliveredFirstMessage({ scope, sessionId, acceptedLocalId: localId });
    const attempt = readSessionMessagingDraftMutationAttempt({ scope, sessionId });
    if (attempt?.localId !== localId) return;
    if (!attempt.homePictures) {
        clearSessionMessagingDraftMutationAttempt({ scope, sessionId, localId });
        return;
    }

    const sourceIds = new Set(attempt.homePictures.sourceIds);
    const key = sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope({ ...scope, sessionId }));
    const release = retainAttachmentDraftsForKey(key);
    try {
        await loadAttachmentDraftsForKey(key);
        if (!lifetime.isCurrent()) return;
        const submitted = getAttachmentDraftsSnapshotForKey(key)
            .filter(draft => sourceIds.has(readAttachmentDraftSourceId(draft)));
        settleAttachmentDraftsForKey(key, submitted);
        await flushAttachmentDraftsForKey(key);
        if (lifetime.isCurrent() && clearSessionMessagingDraftMutationAttempt({ scope, sessionId, localId })) {
            await flushSessionDraftLocally({ scope, address: attempt.currentness.address });
        }
    } finally {
        release();
    }
}

/** Home can publish custody while the sender is still waiting for its reply. */
export function observeSentMessageAtHome(
    { lifetime, sessionId, localId }: SentMessageAddress,
    onAccepted: (custody: Exclude<ArmedAgentContinuationInputCustody, 'absent'>) => void,
): () => void {
    const check = (state: StorageState) => {
        if (!lifetime.isCurrent()) return;
        const custody = selectCanonicalOutboundHandoffForLocalId(state, sessionId, localId);
        if (custody === 'absent') return;
        unsubscribe();
        onAccepted(custody);
    };
    const unsubscribe = storage.subscribe(check, { sessionMessages: [sessionId], sessionPending: [sessionId] });
    check(storage.getState());
    return unsubscribe;
}

/** Says that a Send's outcome is unknown until the person closes it or the Home shows exactly this message. */
export function alertUntilSentMessageAtHome(message: SentMessageAddress, ...[title, body, buttons]: Parameters<typeof Modal.alert>): void {
    const arrived = new AbortController();
    const stopObserving = observeSentMessageAtHome(message, () => arrived.abort());
    void Modal.alertAsync(title, body, buttons, { signal: arrived.signal }).finally(stopObserving);
}

/** The message stands in the conversation from Send on, as its ordinary outgoing row. */
export function showSentMessage({ lifetime, sessionId, localId, recipient }: SentMessageAddress, message: Readonly<{
    text: string; displayText?: string; metaOverrides?: Record<string, unknown>;
}>): void {
    if (storage.getState().sessionPending[sessionId]?.messages.some((row) => row.localId === localId)) return;
    const { text, displayText, metaOverrides } = message;
    projectLocalOutboundUserMessage({ sessionId, localId, text, displayText, recipient, authorScope: lifetime.scope, deliveryStatus: 'queued',
        rawRecord: { role: 'user', content: { type: 'text', text },
            meta: { ...metaOverrides, ...(displayText === undefined ? {} : { displayText }) } } });
}

/** Keep the outgoing row until Home replaces it or the draft returns to the composer. */
export function settleSentMessageRow(message: SentMessageAddress, outcome: boolean | 'unconfirmed'): void {
    const { lifetime, sessionId, localId, recipient } = message;
    const rows = (storage.getState().sessionPending[sessionId]?.messages ?? []).filter((row) => row.localId === localId);
    const shown = rows.find((row) => row.id === localId && row.source === 'local_outbound'
        && !row.pendingOutboxScope && !row.pendingOutboxOperation && !row.pendingLaunch);
    if (!shown) return;
    if (outcome === false || rows.length > 1) {
        clearLocalOutboundUserMessage({ sessionId, localId });
        return;
    }
    if (outcome === 'unconfirmed') {
        storage.getState().upsertPendingMessage(sessionId, { ...shown, sendState: 'unconfirmed' });
        return;
    }
    storage.getState().upsertPendingMessage(sessionId, { ...shown, deliveryStatus: 'accepted', sendState: undefined });
    // The read of the Run's queue puts the Home's own row in its place, or takes it away once the Run has it,
    // also when the person has left the page by then.
    if (recipient) fireAndForget(sync.fetchPendingMessages(sessionId, lifetime.scope, recipient, { accountLifetime: readServerAccountScopeOwnerLifetime(lifetime) }),
        { tag: 'composer.settleRunMessageRow' });
}

/** Still waiting there, or already in the conversation. The queue is read first: a message moves from it to the conversation. */
async function isSentMessageAtHome({ lifetime, sessionId, localId, recipient }: SentMessageAddress): Promise<boolean> {
    const isKnown = () => selectCanonicalOutboundHandoffForLocalId(storage.getState(), sessionId, localId) !== 'absent';
    if (isKnown()) return true;
    // Queue access can fail independently of reading the committed message.
    await sync.fetchPendingMessages(sessionId, lifetime.scope, recipient, { accountLifetime: lifetime }).catch(() => undefined);
    if (isKnown()) return true;
    const committed = await hasSessionMessageAtHome({ scope: lifetime.scope, sessionId, localId, isCurrent: lifetime.isCurrent }).catch(() => false);
    return committed || isKnown();
}

/**
 * A Send ended without a handover. A definite refusal returns the message to the box at once; without an answer
 * (no definite `errorCode`) the Home is asked first, by the message's id. A Home that can't be asked leaves it unsent.
 */
export function returnUnarrivedSend({ message, started, errorCode, clear, restore }: Readonly<{
    message: SentMessageAddress;
    /** False: the Send stopped on this device before it went out. */
    started: boolean;
    errorCode?: string; clear: () => void; restore: () => void;
}>): void {
    const settle = (arrived: boolean) => {
        settleSentMessageRow(message, arrived);
        if (arrived) {
            fireAndForget(clearAcceptedSessionMessageDraftAttempt(message), { tag: 'composer.clearAcceptedHomePictures' });
            clear();
        } else restore();
    };
    const outcomeUnknown = isActionOutcomeUnknownErrorCodeV1(errorCode);
    if (!started || errorCode && errorCode !== 'session_input_idempotency_conflict' && errorCode !== SERVER_UNREACHABLE_ERROR_CODE
        && !outcomeUnknown) {
        settle(false);
        return;
    }
    if (outcomeUnknown) settleSentMessageRow(message, 'unconfirmed');
    fireAndForget(isSentMessageAtHome(message).then((arrived) => {
        if (message.lifetime.isCurrent()) settle(arrived);
    }), { tag: 'composer.returnUnarrivedSend' });
}

/** Messages this device still keeps from a page that closed between Send and handover. */
export function useAbandonedSends(lifetime: ServerAccountScopeLifetime | null, address: SessionDraftAddressV2 | null): void {
    React.useEffect(() => {
        if (!lifetime || (address?.kind !== 'session' && address?.kind !== 'run')) return undefined;
        const { scope } = lifetime;
        const settleAll = () => {
            for (const { currentness, localId } of takeAbandonedSubmittedComposerDrafts({ scope, address })) {
                const message: SentMessageAddress = { lifetime, sessionId: address.sessionId, localId,
                    ...(address.kind === 'run' ? { recipient: { kind: 'execution_run', runId: address.runId } } : {}) };
                const settled = () => {
                    fireAndForget(flushSessionDraft({ scope, address }), { tag: 'composer.settleAbandonedSend' });
                };
                returnUnarrivedSend({ message, started: true,
                    clear: () => { clearSessionDraftCurrentnessLocal({ scope, address, currentness }); settled(); },
                    restore: () => { restoreSubmittedComposerDraft({ scope, address, currentness }); settled(); } });
            }
        };
        settleAll();
        return subscribeSessionDraft(scope, address, settleAll);
    }, [address, lifetime]);
}
