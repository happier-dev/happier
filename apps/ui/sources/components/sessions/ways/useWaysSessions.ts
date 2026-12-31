import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { readSessionWorkStateFromMetadata } from '@/sync/domains/session/workState/readSessionWorkState';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useSessionDisplayNameProjections } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { listOpenWork } from './wayToHelp';

export type WaysSession = Readonly<{ sessionId: string; name: string; work: readonly SessionWorkStateItem[]; 
    /** Whether its open work is known here. */
    read: 'loading' | 'failed' | 'ready' }>;

/** The names of several Sessions, as every other row names them. */
export function useWaysSessionNames(serverId: string, sessionIds: readonly string[]): readonly string[] {
    const names = useSessionDisplayNameProjections(React.useMemo(() => sessionIds.map(sessionId => ({ serverId, sessionId })), [serverId, sessionIds]),
        source => source ? getSessionName(source) : null);
    const isVisible = useSessionRecordingVisibility(sessionIds.length > 0);
    return React.useMemo(() => sessionIds.map((sessionId, at) => (isVisible({ serverId, sessionId }) ? names[at] : null) ?? t('message.provenanceSession')), [isVisible, names, serverId, sessionIds]);
}

/** Several Sessions with their open work, from what this device holds. One it doesn't hold is opened once, without its messages. */
export function useWaysSessions(serverId: string, sessionIds: readonly string[]): Readonly<{ sessions: readonly WaysSession[]; readAgain: (sessionId: string) => void }> {
    const names = useWaysSessionNames(serverId, sessionIds);
    const sessions = useStorage(useShallow(state => sessionIds.map(id => selectHomeQualifiedSession(state, id, serverId, serverId))), { sessions: sessionIds });
    const [opened, setOpened] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
    const open = React.useCallback((sessionId: string) => {
        void sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: false, includeTurnsProjection: false })
            .then(({ kind }) => kind === 'available', () => false).then(available => setOpened(current => new Map(current).set(sessionId, available)));
    }, [serverId]);
    React.useEffect(() => { sessionIds.forEach(open); }, [open, sessionIds]);
    const readAgain = React.useCallback((sessionId: string) => {
        setOpened(current => { const next = new Map(current); next.delete(sessionId); return next; });
        open(sessionId);
    }, [open]);
    const read = React.useMemo(() => sessionIds.map((sessionId, at) => {
        const session = sessions[at] ?? null;
        const work = listOpenWork(readSessionWorkStateFromMetadata(session && readSessionOwnerMetadataView(session))?.items ?? []);
        return { sessionId, name: names[at] ?? '', work, read: work.length > 0 || opened.get(sessionId) === true ? 'ready' as const : opened.has(sessionId) ? 'failed' as const : 'loading' as const };
    }), [names, opened, sessionIds, sessions]);
    return { sessions: read, readAgain };
}
