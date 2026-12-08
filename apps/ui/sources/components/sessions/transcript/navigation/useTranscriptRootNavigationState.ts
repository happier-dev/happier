import { useCallback, useState } from 'react';
import {
    useSessionTranscriptNavigationEntriesFromMessages,
    type SessionTranscriptNavigationEntriesState,
    type TranscriptNavigationServerAccountScope,
} from '@/components/sessions/transcript/navigation/useSessionTranscriptNavigationEntries';
import { Platform } from 'react-native';

import { isTranscriptNavigationRailSupportedPlatform } from '@/components/sessions/transcript/navigation/deriveTranscriptNavigationRailLayout';
import type { Message } from "@happier-dev/session-core/messages";
import type { ForkAwareMessageDescriptors } from '../forkContext/buildForkAwareMessageDescriptors';
import type { TranscriptTurnEndFact } from '../markers/transcriptMarkers';

/**
 * Transcript-host entry point into the single navigation derivation owner
 * (`useSessionTranscriptNavigationEntriesFromMessages`). The host already holds the
 * transcript rows, so it passes them in rather than re-subscribing to the session store.
 */
export function useTranscriptRootNavigationState(params: Readonly<{
    activeServerAccountScope: TranscriptNavigationServerAccountScope;
    forkedTranscriptEnabled: boolean;
    forkMetadataByMessageId?: ForkAwareMessageDescriptors['metadataByMessageId'];
    messageIdsOldestFirst: readonly string[];
    messagesById: Record<string, Message>;
    sessionId: string;
    turnEnds: readonly TranscriptTurnEndFact[];
}>): SessionTranscriptNavigationEntriesState & Readonly<{ setRailHistoryDemand: (active: boolean) => void }> {
    const { sessionId } = params;
    const [railDemandSessionId, setRailDemandSessionId] = useState<string | null>(null);
    const setRailHistoryDemand = useCallback((active: boolean) => {
        setRailDemandSessionId((current) => active ? sessionId : current === sessionId ? null : current);
    }, [sessionId]);
    const navigation = useSessionTranscriptNavigationEntriesFromMessages({
        ...params,
        remoteBackfillEnabled: railDemandSessionId === sessionId
            && isTranscriptNavigationRailSupportedPlatform(
                Platform.OS === 'web' ? 'web' : Platform.OS === 'ios' ? 'ios' : 'android',
            ),
    });
    return { ...navigation, setRailHistoryDemand };
}
