import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { isHiddenSystemSession } from '@happier-dev/protocol/sessions/metadata/systemSessionV1';

import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';

import { useVoiceSurfaceConversationState } from './useVoiceSurfaceConversationState';

type VoiceSurfacePrivacySettings = Readonly<{
    shareFilePaths: boolean;
    shareSessionSummary: boolean;
}>;

type VoiceSurfaceStoreStateParams = Readonly<{
    activeControlSessionId: string | null;
    providerId: string;
    surfaceSessionId: string | null;
    transcriptEnabled: boolean;
    directTranscriptAddress?: SessionAddress | null;
    voiceSettings: unknown;
    voicePrivacy: VoiceSurfacePrivacySettings;
}>;

const EMPTY_SESSIONS_SCOPE = Object.freeze({ sessions: Object.freeze([] as readonly string[]) });

/**
 * Narrow primitive projection of the control and surface Session facts consumed by `useVoiceSurfaceModel`.
 * Unrelated Session writes (heartbeats, `seq`, `updatedAt`, `thinkingAt`, `agentState`) keep the same
 * shallow tuple and avoid re-rendering mounted Voice chrome.
 */
export function useVoiceSurfaceSessionFacts(params: VoiceSurfaceStoreStateParams) {
    const activeControlSessionId =
        typeof params.activeControlSessionId === 'string' ? params.activeControlSessionId.trim() : '';
    const surfaceSessionId = typeof params.surfaceSessionId === 'string' ? params.surfaceSessionId.trim() : '';
    const sessionScope = React.useMemo(() => {
        if (activeControlSessionId && surfaceSessionId && activeControlSessionId !== surfaceSessionId) {
            return { sessions: [activeControlSessionId, surfaceSessionId] as const };
        }
        const singleId = activeControlSessionId || surfaceSessionId;
        return singleId ? { sessions: [singleId] as const } : EMPTY_SESSIONS_SCOPE;
    }, [activeControlSessionId, surfaceSessionId]);
    const sessionFacts = useStorage(useShallow((state: ReturnType<typeof storage.getState>) => {
        const activeControlSession = activeControlSessionId ? state.sessions[activeControlSessionId] ?? null : null;
        const currentSession = surfaceSessionId ? state.sessions[surfaceSessionId] ?? null : null;
        const controlledSession = activeControlSession ?? currentSession;
        const currentSessionOwnerMetadata = currentSession
            ? readSessionOwnerMetadataView(currentSession)
            : null;
        return {
            currentSessionHidden: isHiddenSystemSession({ metadata: currentSessionOwnerMetadata }),
            controlledSessionId: normalizeNonEmptyString(controlledSession?.id),
            controlledSessionServerId: normalizeNonEmptyString(controlledSession?.serverId),
            controlledSessionThinking: controlledSession?.thinking === true,
        };
    }), sessionScope);
    const {
        openConversationSessionId,
        fallbackOpenConversationControlSessionId,
        transcriptEntries,
        visibleTranscriptEntries,
    } = useVoiceSurfaceConversationState({
        providerId: params.providerId,
        activeControlSessionId: params.activeControlSessionId,
        surfaceSessionId: params.surfaceSessionId,
        transcriptEnabled: params.transcriptEnabled,
        directTranscriptAddress: params.directTranscriptAddress,
        voiceSettings: params.voiceSettings,
    });

    return {
        ...sessionFacts,
        fallbackOpenConversationControlSessionId,
        openConversationSessionId,
        transcriptEntries,
        visibleTranscriptEntries,
    };
}

export function useVoiceSurfaceStoreState(params: VoiceSurfaceStoreStateParams) {
    const activeControlSessionId =
        typeof params.activeControlSessionId === 'string' ? params.activeControlSessionId.trim() : '';
    const surfaceSessionId = typeof params.surfaceSessionId === 'string' ? params.surfaceSessionId.trim() : '';
    const selectActiveControlSession = React.useCallback(
        (state: ReturnType<typeof storage.getState>) => (activeControlSessionId ? state.sessions[activeControlSessionId] ?? null : null),
        [activeControlSessionId],
    );
    const selectCurrentSession = React.useCallback(
        (state: ReturnType<typeof storage.getState>) => (surfaceSessionId ? state.sessions[surfaceSessionId] ?? null : null),
        [surfaceSessionId],
    );
    const activeControlScope = React.useMemo(
        () => (activeControlSessionId ? { sessions: [activeControlSessionId] } : EMPTY_SESSIONS_SCOPE),
        [activeControlSessionId],
    );
    const currentSessionScope = React.useMemo(
        () => (surfaceSessionId ? { sessions: [surfaceSessionId] } : EMPTY_SESSIONS_SCOPE),
        [surfaceSessionId],
    );
    const activeControlSession = useStorage(selectActiveControlSession, activeControlScope);
    const currentSession = useStorage(selectCurrentSession, currentSessionScope);
    const {
        openConversationSessionId,
        fallbackOpenConversationControlSessionId,
        transcriptEntries,
        visibleTranscriptEntries,
    } = useVoiceSurfaceConversationState({
        providerId: params.providerId,
        activeControlSessionId: params.activeControlSessionId,
        surfaceSessionId: params.surfaceSessionId,
        transcriptEnabled: params.transcriptEnabled,
        voiceSettings: params.voiceSettings,
    });

    return {
        activeControlSession,
        currentSession,
        fallbackOpenConversationControlSessionId,
        openConversationSessionId,
        transcriptEntries,
        visibleTranscriptEntries,
    };
}
