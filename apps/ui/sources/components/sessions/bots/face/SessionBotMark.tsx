import * as React from 'react';

import { useStorage } from '@/sync/domains/state/storageStore';

import { SessionBotFace } from './SessionBotFace';
import { areSessionBotFaceFactsEqual, readSessionBotFaceFacts } from './sessionBotFaceFacts';

/** The face of the Bot a Session is, where only the Session is known; any other Session draws `fallback`. */
export function SessionBotMark(props: Readonly<{ serverId: string; sessionId: string; size: number; visible?: boolean; fallback?: React.ReactNode }>) {
    const { serverId, sessionId } = props;
    const scope = React.useMemo(() => ({ sessionListBotRowsByServerId: [serverId] }), [serverId]);
    const facts = useStorage(state => {
        const row = state.sessionListBotRowsByServerId[serverId]?.[sessionId];
        return row ? readSessionBotFaceFacts(row, serverId) : null;
    }, scope, areSessionBotFaceFactsEqual);
    return facts ? <SessionBotFace facts={facts} size={props.size} visible={props.visible} motion={false} /> : <>{props.fallback}</>;
}
