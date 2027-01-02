import * as React from 'react';
import { readStoredSessionMessagesFromStateLike } from '@happier-dev/session-core/messages';
import { shallow } from 'zustand/shallow';

import { readSessionListRowForServerId, readSessionListRowsForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { useActiveServerAccountScope, useStorage } from '@/sync/domains/state/storage';
import { isVoiceConversationHistorySessionMetadata } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import { getVoiceSessionSnapshot, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';

import { hasRetainedVoiceInputAndReply } from './voiceSetupFacts';

/** A connected call writes this device's own note first; what was said and its answer come after it. */
const ROWS_OF_A_CALL_THAT_ANSWERED = 3;

function readNoCall(): boolean {
    const { status } = getVoiceSessionSnapshot();
    return status === 'disconnected' || status === 'error';
}

/**
 * Whether a Voice call has finished: with none running, a kept Voice conversation in which something was said and answered.
 * A service that ends its own conversation leaves no current one to read the first turn from. Loaded words decide; a
 * conversation whose words aren't loaded here goes by its row count, so a reload doesn't offer setup again.
 */
export function useFinishedVoiceCall(enabled: boolean): boolean {
    const scope = useActiveServerAccountScope();
    const serverId = enabled ? scope?.serverId ?? '' : '';
    const noCall = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readNoCall, readNoCall);
    const homeKeys = React.useMemo(() => serverId ? resolveSessionListHomeSubscriptionKeys(serverId) : [], [serverId]);
    const rowsScope = React.useMemo(() => ({ sessionListRowsByServerId: homeKeys }), [homeKeys]);
    const hiddenIds = useStorage(React.useCallback(state => serverId ? Object.values(readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId) ?? {})
        .filter(row => row.metadata?.hiddenSystemSession === true)
        .sort((left, right) => right.createdAt - left.createdAt)
        .map(row => row.id) : [], [serverId]), rowsScope, shallow);
    const keptScope = React.useMemo(() => ({
        sessionListRowsByServerId: homeKeys, sessions: hiddenIds, sessionMessages: hiddenIds,
    }), [hiddenIds, homeKeys]);
    const kept = useStorage(React.useCallback(state => hiddenIds.some(sessionId => {
        const address = { serverId, sessionId };
        const row = readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
        if (!isVoiceConversationHistorySessionMetadata(row?.metadata)
            && !isVoiceConversationHistorySessionMetadata(readVoiceSessionOwnerMetadataFromState(state, address))) return false;
        const transcript = readStoredSessionTranscriptForAddress(state, address);
        return transcript?.isLoaded
            ? hasRetainedVoiceInputAndReply(readStoredSessionMessagesFromStateLike(transcript))
            : (row?.seq ?? 0) >= ROWS_OF_A_CALL_THAT_ANSWERED;
    }), [hiddenIds, serverId]), keptScope);
    return noCall && kept;
}
