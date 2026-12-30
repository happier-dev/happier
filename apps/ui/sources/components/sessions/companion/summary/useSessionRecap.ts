import * as React from 'react';
import type { SessionSynopsisV1 } from '@happier-dev/protocol/messages/structured/sessionSynopsisV1';
import { readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { resolveSessionRecapState, type SessionRecapState } from '@happier-dev/protocol/sessions/awareness/action';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { observeSessionSynopses } from '@/sync/ops/sessionSynopsis';
import { useStorage } from '@/sync/domains/state/storageStore';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readWorkerResult } from '@/components/sessions/work/readWorkerResult';
import { describeWorkerUpdateHeadline } from '@/components/work/status/resolveWorkStatusTone';
import { getAppliedActiveServerId, subscribeAppliedActiveServer } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { resolveSessionRecap, type SessionRecap } from './sessionRecap';

const NO_SYNOPSES: readonly SessionSynopsisV1[] = Object.freeze([]);
const EMPTY_STORAGE_SCOPE = Object.freeze({});
export type { SessionRecapState } from '@happier-dev/protocol/sessions/awareness/action';

/** A Run whose result is only the Review it is the record of has no words of its own: a surface that can draws that Review. */
export type SessionRecapView = SessionRecapState & Readonly<{ review?: Readonly<{ runId: string; reviewId: string }> }>;

/** The Recap alone, for surfaces that show nothing until one exists (the Summary card). */
export function useSessionRecap(address: SessionAddress | null, readEnabled = true): SessionRecap | null {
    return useSessionRecapState(address, true, readEnabled).recap;
}

/**
 * The Recap for the Summary card: the memory worker's latest synopsis, observed through the shared
 * System Record repository while the card is mounted. The worker-update fallback reads the delivered
 * `WorkerUpdate` headline from this exact Session's readable retained transcript.
 */
export function useSessionRecapState(address: SessionAddress | null, enabled = true, readEnabled = enabled): SessionRecapView {
    const [synopsisInput, setSynopsisInput] = React.useState<Readonly<{
        serverId: string; sessionId: string; lifetime: ActiveServerAccountScopeLifetime | null; synopses: readonly SessionSynopsisV1[];
        status: 'ready' | 'loading' | 'unavailable';
    }> | null>(null);
    const serverId = address?.serverId ?? null;
    const sessionId = address?.sessionId ?? null;
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const appliedServerId = React.useSyncExternalStore(subscribeAppliedActiveServer, getAppliedActiveServerId, getAppliedActiveServerId);
    const focusedHome = areServerProfileIdentifiersEquivalent(appliedServerId, serverId);
    const lifetime = activeLifetime && areServerProfileIdentifiersEquivalent(activeLifetime.scope.serverId, serverId)
        ? activeLifetime : null;
    const current = lifetime?.isCurrent() ?? !focusedHome;
    const sessionScope = React.useMemo(
        () => (sessionId ? { sessions: [sessionId] as const } : EMPTY_STORAGE_SCOPE),
        [sessionId],
    );
    const transcriptScope = React.useMemo(
        () => (sessionId ? { sessions: [sessionId] as const, sessionMessages: [sessionId] as const } : EMPTY_STORAGE_SCOPE),
        [sessionId],
    );
    const readable = useStorage((state) => {
        const session = sessionId ? state.sessions[sessionId] : undefined;
        return session ? areServerProfileIdentifiersEquivalent(session.serverId ?? appliedServerId, serverId)
            && isSessionContentReadable(readSessionContentAvailability(session)) : null;
    }, sessionScope);
    const ownerMetadata = useStorage((state) => {
        const session = sessionId ? state.sessions[sessionId] : undefined;
        return readable && session ? readSessionOwnerMetadataView(session) : null;
    }, sessionScope);
    const memoryEnabled = readSessionMemoryEnabledV1(ownerMetadata);
    const currentSynopsisInput = synopsisInput?.serverId === serverId && synopsisInput.sessionId === sessionId
        && (!focusedHome || synopsisInput.lifetime === lifetime) && (synopsisInput.lifetime?.isCurrent() ?? true)
        ? synopsisInput : null;
    const synopses = currentSynopsisInput?.synopses ?? NO_SYNOPSES;
    const synopsisStatus = currentSynopsisInput?.status ?? 'loading';
    const synopsisRecap = React.useMemo(() => resolveSessionRecap({ memoryEnabled, synopses, latestWorkerUpdate: null }), [memoryEnabled, synopses]);
    // Capture custody from the compact admitted pointer even when a synopsis supplies the text.
    // Losing that synopsis must never relabel an older Account's retained body with a new lifetime.
    const latestMessage = useStorage((state) => readStoredSessionTranscriptForAddress(state, address,
        { activeServerId: appliedServerId })?.latestWorkerUpdates?.latestMessage ?? null, transcriptScope);
    const workerCustody = React.useMemo(() => ({
        lifetime: focusedHome ? captureActiveServerAccountScopeLifetime() : null,
        backgroundHome: !focusedHome,
    }), [serverId, sessionId, latestMessage, ownerMetadata, focusedHome]);
    const needsFallback = enabled && current && readable === true && !synopsisRecap
        && (workerCustody.lifetime?.isCurrent() ?? workerCustody.backgroundHome);
    const workerMessage = useStorage((state) => needsFallback && latestMessage
        ? readStoredSessionTranscriptForAddress(state, address, { activeServerId: appliedServerId })?.messagesById[latestMessage.messageId] ?? null : null,
        needsFallback && latestMessage ? transcriptScope : EMPTY_STORAGE_SCOPE);
    const transcriptLoaded = useStorage((state) => needsFallback
        ? readStoredSessionTranscriptForAddress(state, address, { activeServerId: appliedServerId })?.isLoaded ?? false : false,
        needsFallback ? transcriptScope : EMPTY_STORAGE_SCOPE);
    // Retained rows keep their captured Account lifetime until transcript or owner metadata admission;
    // a scope change alone cannot relabel them as content from the next Account.
    const workerInput = React.useMemo(() => {
        if (!serverId || !sessionId || workerMessage?.kind !== 'agent-event' || workerMessage.event.type !== 'worker-update') return null;
        const { update } = workerMessage.event;
        const result = readWorkerResult(update);
        return { ...workerCustody,
            review: result.reviewId === null ? undefined : { runId: update.workerId, reviewId: result.reviewId },
            latestWorkerUpdate: { headline: describeWorkerUpdateHeadline(update),
                body: result.text ?? null, atMs: workerMessage.createdAt,
                workerSessionId: update.workerKind === 'session' ? update.workerId : null } };
    }, [serverId, sessionId, workerMessage, workerCustody]);
    React.useEffect(() => {
        if (!enabled) return;
        if (!serverId || !sessionId || !readable || !memoryEnabled) return;
        return observeSessionSynopses({
            session: { serverId, sessionId },
            enabled: readEnabled,
            onChange: (next, status) => setSynopsisInput({ serverId, sessionId, lifetime, status, synopses: next.length === 0 ? NO_SYNOPSES : next }),
        });
    }, [serverId, sessionId, lifetime, focusedHome, enabled, readEnabled, readable, memoryEnabled]);
    return React.useMemo((): SessionRecapView => {
        const latestWorkerUpdate = workerInput && (workerInput.lifetime?.isCurrent() ?? workerInput.backgroundHome)
            ? workerInput.latestWorkerUpdate : null;
        const state = resolveSessionRecapState({ contentReadable: current && readable !== false,
            memoryEnabled, synopses, synopsisStatus, latestWorkerUpdate, transcriptLoaded });
        return state.recap?.source === 'worker_update' && workerInput?.review ? { ...state, review: workerInput.review } : state;
    }, [current, readable, transcriptLoaded, memoryEnabled, synopses, synopsisStatus, workerInput]);
}
