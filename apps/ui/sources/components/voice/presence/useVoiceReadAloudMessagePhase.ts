import * as React from 'react';

import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import {
    readSharedVoiceSaySource,
    readSharedVoiceSayState,
    subscribeSharedVoiceSay,
} from '@/voice/backends/tts/localVoiceSayStore';

/** Only the originating row changes when speech starts, stops, or moves to another message. */
export function useVoiceReadAloudMessagePhase(sessionAddress: SessionAddress | null, routeMessageId: string | null) {
    const serverId = sessionAddress?.serverId;
    const sessionId = sessionAddress?.sessionId;
    const read = React.useCallback(() => {
        const source = readSharedVoiceSaySource();
        return source && serverId && sessionId && source.routeMessageId === routeMessageId
            && areSessionAddressesEqual(source.sessionAddress, { serverId, sessionId })
            ? readSharedVoiceSayState()
            : 'idle';
    }, [serverId, sessionId, routeMessageId]);
    return React.useSyncExternalStore(subscribeSharedVoiceSay, read, read);
}
