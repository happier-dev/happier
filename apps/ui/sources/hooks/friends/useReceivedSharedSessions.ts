import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT } from '@happier-dev/protocol/sessions/listing/query';

import { matchesPeopleQuery } from '@/components/friends/peopleQuery';
import { useHomeAccountProfiles } from '@/components/account/useHomeAccountProfiles';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { StorageState } from '@/sync/store/types';
import { projectSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

/** Only what a row shows: a Session that streams changes none of it, so the page doesn't draw again. */
type ReceivedShare = Readonly<{
    sessionId: string;
    accessLevel: Session['accessLevel'];
    ownerAccountId: string;
}>;

const EMPTY_SHARES: readonly ReceivedShare[] = Object.freeze([]);

function selectReceivedShares(
    state: StorageState,
    serverId: string,
    ownerFilter?: string,
): readonly ReceivedShare[] {
    const viewer = state.profile?.id;
    if (!viewer || !state.isDataReady) return EMPTY_SHARES;
    const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId);
    const shares: (ReceivedShare & { updatedAt: number })[] = [];
    const addReceivedShare = (session: Session | SessionListRenderableSession) => {
        const ownerAccountId = session.ownerAccountId ?? session.owner;
        if (!ownerAccountId || ownerAccountId === viewer || (ownerFilter !== undefined && ownerFilter !== ownerAccountId)) return;
        shares.push({ sessionId: session.id, accessLevel: session.accessLevel, ownerAccountId, updatedAt: session.updatedAt });
    };
    for (const row of Object.values(rows ?? {})) addReceivedShare(row);
    // Older hydrated records can predate the list-row projection. A held row
    // owns current access and presentation for its address.
    for (const session of Object.values(state.sessions)) {
        if (rows?.[session.id] || (session.serverId && session.serverId !== serverId)) continue;
        addReceivedShare(session);
    }
    return shares.sort((left, right) => right.updatedAt - left.updatedAt)
        .map(({ sessionId, accessLevel, ownerAccountId }) => ({ sessionId, accessLevel, ownerAccountId }));
}

/**
 * Shared by active-Home People and Person pages. A page shows one Session list page of shares and `loadMore` adds the
 * next; only shown rows demand their titles, and hidden ones never do.
 */
export function useReceivedSharedSessions({ ownerAccountId, enabled = true, query = '' }: Readonly<{
    ownerAccountId?: string;
    enabled?: boolean;
    query?: string;
}> = {}) {
    const { serverId } = useActiveServerSnapshot();
    const isVisible = useSessionRecordingVisibility(enabled);
    const select = React.useCallback((state: StorageState) => enabled && serverId
        ? selectReceivedShares(state, serverId, ownerAccountId) : EMPTY_SHARES,
    [enabled, serverId, ownerAccountId]);
    const shares = useStorage(select, undefined, (previous, next) => previous === next ||
        (previous.length === next.length && previous.every((share, index) => shallow(share, next[index]))));
    const visible = React.useMemo(() => shares.filter(({ sessionId }) => isVisible({ serverId, sessionId })),
        [shares, serverId, isVisible]);
    const addresses = React.useMemo(() => visible.map(({ sessionId }) => ({ serverId, sessionId })),
        [serverId, visible]);
    const titles = useSessionDisplayNameProjections(addresses, projectSessionDisplayTitle);
    const [limit, setLimit] = React.useState(SESSION_LIST_PAGE_DEFAULT_LIMIT);
    const searching = query.trim().length > 0;
    const ownerIds = React.useMemo(() => {
        // A Person page already names this owner. Search on People covers every eligible share.
        if (ownerAccountId && !searching) return [];
        const candidates = searching ? visible : visible.slice(0, limit);
        return candidates.map(share => share.ownerAccountId);
    }, [limit, ownerAccountId, searching, visible]);
    const owners = useHomeAccountProfiles(serverId, ownerIds);
    const matching = React.useMemo(() => visible.flatMap(({ accessLevel, ownerAccountId }, index) => {
        const profile = owners.get(ownerAccountId)?.profile;
        const ownerName = profile ? formatAccountDisplayName(profile) : null;
        return matchesPeopleQuery(query, titles[index], ownerName, profile?.username)
            ? [{ ...addresses[index]!, title: titles[index], ownerName, accessLevel }] : [];
    }), [addresses, owners, query, titles, visible]);
    const loadMore = React.useCallback(() => setLimit(current => current + SESSION_LIST_PAGE_DEFAULT_LIMIT), []);
    const shown = React.useMemo(() => matching.slice(0, limit), [limit, matching]);
    useSessionContentDemand(shown, { tag: 'friends.receivedShares', hydrate: 'unsettled', contentDemand: 'list-display' });
    return { sessions: shown, loadMore: matching.length > limit ? loadMore : null };
}
