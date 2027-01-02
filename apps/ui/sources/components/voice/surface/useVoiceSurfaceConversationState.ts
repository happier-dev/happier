import * as React from 'react';

import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { registerSessionRealtimeTranscriptConsumer } from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { resolveVoiceBindingBySessionId } from '@/voice/binding/resolveVoiceBindingBySessionId';
import { selectVoiceTranscriptEntriesForConversationSession } from '@/voice/transcript/voiceTranscriptSelectors';
import {
    readCanonicalVoiceTranscriptSnapshot,
    readLocalVoiceCapturePartial,
    subscribeCanonicalVoiceTranscript,
} from '@/voice/transcript/voiceConversationTranscript';
import { resolveVoiceAdapterSurfaceCapabilities } from '@/voice/session/voiceAdapterRegistry';
import type { CanonicalVoiceTranscriptItem } from '@/voice/transcript/canonicalProjector';
import { getPreferredLanguage } from '@/text';

import {
    mergeVoiceSurfaceTranscriptEntries,
    prepareVoiceSurfaceLatestTranscriptText,
    type VoiceSurfaceTranscriptEntry,
} from './mergeVoiceSurfaceTranscriptEntries';

const EMPTY_ENTRIES: ReadonlyArray<Readonly<{ id: string; createdAt: number; kind: 'user' | 'assistant' | 'note'; text: string }>> = [];
const EMPTY_CANONICAL_ENTRIES: readonly CanonicalVoiceTranscriptItem[] = Object.freeze([]);
const EMPTY_SURFACE_ENTRIES: readonly VoiceSurfaceTranscriptEntry[] = Object.freeze([]);
/** Stable stand-in for "no slice to project", so the snapshot never churns. */
const NO_SESSION_MESSAGES_SLICE: unknown = Object.freeze({});

type VoiceSurfaceConversationParams = Readonly<{
    providerId: string;
    activeControlSessionId: string | null;
    surfaceSessionId: string | null;
    transcriptEnabled: boolean;
    voiceSettings: unknown;
    directTranscriptAddress?: SessionAddress | null;
    /** Direct Session capture has live transcript items without a Voice conversation binding. */
    unboundTranscriptSessionId?: string | null;
}>;

export function useVoiceSurfaceConversationBinding(
    params: Pick<VoiceSurfaceConversationParams, 'providerId' | 'voiceSettings' | 'activeControlSessionId' | 'surfaceSessionId'>,
) {
    const surfaceCapabilities = resolveVoiceAdapterSurfaceCapabilities(
        params.providerId,
        params.voiceSettings,
    );
    const controlSessionCandidates = React.useMemo(
        () =>
            [
                typeof params.activeControlSessionId === 'string' ? params.activeControlSessionId.trim() : '',
                surfaceCapabilities?.controlSessionScope === 'global' ? VOICE_AGENT_GLOBAL_SESSION_ID : '',
                typeof params.surfaceSessionId === 'string' ? params.surfaceSessionId.trim() : '',
            ].filter(Boolean),
        [
            params.activeControlSessionId,
            params.providerId,
            params.surfaceSessionId,
            surfaceCapabilities?.controlSessionScope,
            params.voiceSettings,
        ],
    );
    // The binding owner ingests Session changes and publishes binding changes.
    const resolvedBindingCache = React.useRef<
        { bindings: unknown; candidates: readonly string[]; providerId: string; value: SessionAddress | null } | null
    >(null);
    const readOpenConversationAddress = React.useCallback((): SessionAddress | null => {
        const bindings = voiceSessionBindingStore.getState();
        const cached = resolvedBindingCache.current;
        if (cached && cached.bindings === bindings
            && cached.candidates === controlSessionCandidates && cached.providerId === params.providerId) {
            return cached.value;
        }

        let value: SessionAddress | null = null;
        for (const sessionId of controlSessionCandidates) {
            const binding =
                resolveVoiceBindingBySessionId({
                    sessionId,
                    adapterId: params.providerId,
                })
                ?? resolveVoiceBindingBySessionId({ sessionId });
            if (binding) {
                const address = binding.conversationSessionAddress;
                value = cached?.value && areSessionAddressesEqual(cached.value, address) ? cached.value : address;
                break;
            }
        }

        resolvedBindingCache.current = { bindings, candidates: controlSessionCandidates, providerId: params.providerId, value };
        return value;
    }, [
        controlSessionCandidates,
        params.providerId,
    ]);
    const openConversationAddress = React.useSyncExternalStore(
        voiceSessionBindingStore.subscribe,
        readOpenConversationAddress,
        readOpenConversationAddress,
    );
    const fallbackOpenConversationControlSessionId = React.useMemo(
        () => controlSessionCandidates[0] ?? null,
        [controlSessionCandidates],
    );
    return {
        openConversationAddress,
        openConversationSessionId: openConversationAddress?.sessionId ?? null,
        fallbackOpenConversationControlSessionId,
    };
}

/** Demanded by the compact line only; unchanged text is a stable external-store snapshot. */
export function useVoiceSurfaceLatestTranscriptText(params: VoiceSurfaceConversationParams): string | null {
    const { openConversationSessionId } = useVoiceSurfaceConversationBinding(params);
    const language = getPreferredLanguage();
    const subscribe = React.useCallback((notify: () => void) => {
        if (!params.transcriptEnabled || !openConversationSessionId) return () => {};
        const unsubscribeMessages = storage.subscribe(notify, { sessionMessages: [openConversationSessionId], sessions: [openConversationSessionId] });
        const unsubscribeCanonical = subscribeCanonicalVoiceTranscript(openConversationSessionId, notify);
        return () => {
            unsubscribeMessages();
            unsubscribeCanonical();
        };
    }, [openConversationSessionId, params.transcriptEnabled]);
    const read = React.useMemo(() => {
        let cached: Readonly<{
            slice: unknown;
            canonical: readonly CanonicalVoiceTranscriptItem[];
            project: ReturnType<typeof prepareVoiceSurfaceLatestTranscriptText> | null;
            text: string | null;
        }> | null = null;
        return (): string | null => {
            if (!params.transcriptEnabled || !openConversationSessionId) return null;
            const state = storage.getState();
            const slice = state.sessionMessages[openConversationSessionId];
            const canonical = readCanonicalVoiceTranscriptSnapshot(openConversationSessionId);
            if (cached && cached.slice === slice && cached.canonical === canonical) return cached.text;
            let project = cached?.slice === slice ? cached?.project ?? null : null;
            if (!project && canonical.length > 0) {
                project = prepareVoiceSurfaceLatestTranscriptText(
                    selectVoiceTranscriptEntriesForConversationSession(state, openConversationSessionId),
                );
            }
            const text = project ? project(canonical)
                : selectVoiceTranscriptEntriesForConversationSession(state, openConversationSessionId, { limit: 1 })[0]?.text ?? null;
            cached = { slice, canonical, project, text };
            return text;
        };
    }, [openConversationSessionId, params.transcriptEnabled, language]);
    return React.useSyncExternalStore(subscribe, read, read);
}

export function useVoiceSurfaceCanonicalTranscript(sessionId: string | null): readonly CanonicalVoiceTranscriptItem[] {
    const subscribeCanonical = React.useCallback(
        (listener: () => void) => sessionId
            ? subscribeCanonicalVoiceTranscript(sessionId, listener)
            : () => {},
        [sessionId],
    );
    const readCanonical = React.useCallback(
        () => sessionId
            ? readCanonicalVoiceTranscriptSnapshot(sessionId)
            : EMPTY_CANONICAL_ENTRIES,
        [sessionId],
    );
    return React.useSyncExternalStore(subscribeCanonical, readCanonical, readCanonical);
}

/** Local capture can still hold its first partial at the control until the next partial reaches the carrier. */
export function useVoiceSurfaceLocalCapturePartial(sessionId: string | null): CanonicalVoiceTranscriptItem | null {
    const subscribe = React.useCallback((listener: () => void) =>
        sessionId ? subscribeCanonicalVoiceTranscript(sessionId, listener) : () => {}, [sessionId]);
    const read = React.useCallback(() =>
        sessionId ? readLocalVoiceCapturePartial(sessionId) : null, [sessionId]);
    return React.useSyncExternalStore(subscribe, read, read);
}

export function useVoiceSurfaceConversationState(params: VoiceSurfaceConversationParams) {
    const { openConversationSessionId, fallbackOpenConversationControlSessionId } = useVoiceSurfaceConversationBinding(params);
    const transcriptEnabled = params.transcriptEnabled;
    const directAddress = transcriptEnabled ? params.directTranscriptAddress : null;
    const directSessionId = directAddress?.sessionId;
    const directServerId = directAddress?.serverId;
    const storedSessionId = transcriptEnabled ? directSessionId ?? openConversationSessionId : null;
    const canonicalSessionId = directAddress ? null : openConversationSessionId ?? params.unboundTranscriptSessionId ?? null;
    const language = getPreferredLanguage();
    React.useEffect(() => {
        if (directSessionId && directServerId) return registerSessionRealtimeTranscriptConsumer(directSessionId, directServerId);
    }, [directServerId, directSessionId]);
    // Exact message demand avoids delivery and projection for other Sessions;
    // a closed feed or missing conversation has no storage demand.
    const selectConversationMessagesSlice = React.useCallback(
        (state: ReturnType<typeof storage.getState>): unknown => {
            if (directAddress) return readStoredSessionTranscriptForAddress(state, directAddress) ?? NO_SESSION_MESSAGES_SLICE;
            return (storedSessionId ? state?.sessionMessages?.[storedSessionId] : undefined) ?? NO_SESSION_MESSAGES_SLICE;
        },
        [directAddress, storedSessionId],
    );
    const conversationMessagesSlice = useStorage(
        selectConversationMessagesSlice,
        { sessionMessages: storedSessionId ? [storedSessionId] : [], ...(directSessionId ? { sessions: [directSessionId] } : {}) },
    );
    const transcriptEntries = React.useMemo(() => {
        if (!storedSessionId) return EMPTY_ENTRIES;
        return selectVoiceTranscriptEntriesForConversationSession(
            { sessionMessages: { [storedSessionId]: conversationMessagesSlice } },
            storedSessionId,
        );
    }, [storedSessionId, conversationMessagesSlice, language]);
    const canonicalEntries = useVoiceSurfaceCanonicalTranscript(transcriptEnabled ? canonicalSessionId : null);
    const mergedTranscriptEntries: readonly VoiceSurfaceTranscriptEntry[] = React.useMemo(
        () => transcriptEnabled
            ? mergeVoiceSurfaceTranscriptEntries(transcriptEntries, canonicalEntries)
            : EMPTY_SURFACE_ENTRIES,
        [canonicalEntries, transcriptEnabled, transcriptEntries],
    );
    const visibleTranscriptEntries: readonly VoiceSurfaceTranscriptEntry[] = React.useMemo(() => {
        if (mergedTranscriptEntries.length === 0) return EMPTY_SURFACE_ENTRIES;
        // Keep the owner's chronological order when bounding the surface window.
        return mergedTranscriptEntries.length > 50
            ? mergedTranscriptEntries.slice(mergedTranscriptEntries.length - 50)
            : mergedTranscriptEntries;
    }, [mergedTranscriptEntries]);



    return {
        openConversationSessionId,
        fallbackOpenConversationControlSessionId,
        transcriptEntries: mergedTranscriptEntries,
        visibleTranscriptEntries,
    };
}
