import * as React from 'react';

import { sync } from '@/sync/sync';
import { useOptionalSessionSurfacePresenceSignal } from '../sessionSurfacePresence';

/** Route explicit transcript reads through Sync for as long as this Session surface is visible. */
export function useVisibleSessionTranscriptRefresh(sessionId: string, serverId: string | null | undefined) {
    const presence = useOptionalSessionSurfacePresenceSignal();
    const current = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => current.current?.abort(), [sessionId, serverId, presence]);
    return React.useCallback(async () => {
        if (!presence?.get().visible || current.current) return;
        const demand = new AbortController();
        current.current = demand;
        const unsubscribe = presence.subscribe(() => {
            if (!presence.get().visible) demand.abort();
        });
        try {
            await sync.refreshSessionMessages(sessionId, { serverId, awaitQueue: false, cloudObservationDemand: demand.signal });
        } finally {
            unsubscribe();
            if (current.current === demand) current.current = null;
        }
    }, [sessionId, serverId, presence]);
}
