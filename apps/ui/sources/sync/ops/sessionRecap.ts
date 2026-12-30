import { readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { resolveSessionRecap, resolveSessionRecapState, type SessionRecapState } from '@happier-dev/protocol/sessions/awareness/action';
import type { SessionTranscriptGetResult } from '@happier-dev/protocol/actions';
import type { Message } from '@happier-dev/session-core/messages';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { describeWorkerUpdateHeadline } from '@/components/work/status/resolveWorkStatusTone';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage } from '@/sync/domains/state/storageStore';
import { findSessionListLookupSession } from '@/sync/domains/session/listing/sessionListLookupState';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getAppliedActiveServerId } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { buildLatestWorkerUpdates } from '@/sync/store/latestWorkerUpdates';
import { readSessionSynopses } from './sessionSynopsis';

/** Caller first acquires current Session access through the ordinary by-id Action reader. */
export async function readSessionRecapForAddress(
    address: SessionAddress,
    signal?: AbortSignal,
    readTranscript?: (address: SessionAddress) => Promise<SessionTranscriptGetResult>,
): Promise<SessionRecapState> {
    const unavailable = { status: 'unavailable', recap: null } as const;
    const lifetime = captureActiveServerAccountScopeLifetime();
    const activeServerId = getAppliedActiveServerId();
    const focused = areServerProfileIdentifiersEquivalent(activeServerId, address.serverId);
    if (focused && !lifetime?.isCurrent()) return unavailable;
    const state = storage.getState();
    const raw = state.sessions[address.sessionId];
    const session = raw && areServerProfileIdentifiersEquivalent(raw.serverId ?? activeServerId, address.serverId)
        ? raw : findSessionListLookupSession(state, address)?.session;
    if (!session || !isSessionContentReadable(readSessionContentAvailability(session))) return unavailable;
    const memoryEnabled = readSessionMemoryEnabledV1(readSessionOwnerMetadataView(session));
    signal?.throwIfAborted();
    const synopsis = memoryEnabled ? await readSessionSynopses(address) : { status: 'ready' as const, synopses: [] };
    signal?.throwIfAborted();
    if (focused && !lifetime?.isCurrent()) return unavailable;
    const synopsisRecap = resolveSessionRecap({ memoryEnabled, synopses: synopsis.synopses, latestWorkerUpdate: null });
    if (synopsisRecap) return { status: 'ready', recap: synopsisRecap };
    const transcript = readStoredSessionTranscriptForAddress(storage.getState(), address, { activeServerId });
    const pointer = transcript?.latestWorkerUpdates?.latestMessage;
    let message = pointer ? transcript?.messagesById[pointer.messageId] : undefined;
    let transcriptLoaded = transcript?.isLoaded ?? false;
    if (!message && !transcriptLoaded && readTranscript) {
        const page = await readTranscript(address);
        signal?.throwIfAborted();
        if ((focused && !lifetime?.isCurrent()) || !page.ok || 'projection' in page) return unavailable;
        const workerMessages: Message[] = [];
        for (const item of page.items) {
            const normalized = normalizeRawMessage(item.id, null, item.createdAt, item.raw, { seq: item.seq });
            if (normalized?.role === 'event' && normalized.content.type === 'worker-update') {
                workerMessages.push({ kind: 'agent-event', id: normalized.id, localId: normalized.localId,
                    seq: normalized.seq, createdAt: normalized.createdAt, event: normalized.content });
            }
        }
        const latest = buildLatestWorkerUpdates(workerMessages).latestMessage;
        message = latest ? workerMessages.find(item => item.id === latest.messageId) : undefined;
        transcriptLoaded = true;
    }
    const update = message?.kind === 'agent-event' && message.event.type === 'worker-update' ? message.event.update : null;
    return resolveSessionRecapState({ contentReadable: true, memoryEnabled, synopses: synopsis.synopses,
        synopsisStatus: synopsis.status, transcriptLoaded,
        latestWorkerUpdate: update && message ? { headline: describeWorkerUpdateHeadline(update), body: update.result,
            atMs: message.createdAt, workerSessionId: update.workerKind === 'session' ? update.workerId : null } : null });
}
