import * as React from 'react';

import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/store/hooks';

import { readSessionBotFaceFacts } from './sessionBotFaceFacts';

export function useSessionBotWorkFace(session: Session, serverId: string | null) {
    // The composer retains its Session while intake can change from another surface.
    const livePausedAt = useSessionSelector(session.id, serverId, current =>
        current === null ? undefined : current.botPausedAt ?? null);
    return React.useMemo(() => readSessionBotFaceFacts(
        livePausedAt === undefined ? session : { ...session, botPausedAt: livePausedAt },
        serverId,
    ), [session, serverId, livePausedAt]);
}
