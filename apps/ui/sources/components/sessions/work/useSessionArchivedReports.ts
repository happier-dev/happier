import * as React from 'react';

import type { SessionListFailure } from '@/sync/domains/session/listing/sessionListFailure';
import { useSessionListQueryHomeStates } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Reads the archived Sessions this Session once led, so the Work pane can say they exist.
 *
 * Archived rows are not part of the ordinary list, so nothing else brings them to the client. This is the
 * Sessions list's own exact-Home subtree query, asked for the archived corpus under this lead (the Bots
 * roster asks the same query for the active one). It hydrates the shared rows without publishing a
 * membership of its own; the Work projection reads those rows from the store like every other report. A
 * Home that cannot answer a filtered listing simply shows none, as before.
 */
export function useSessionArchivedReports(params: Readonly<{
    sessionId: string;
    serverId: string | null;
    enabled: boolean;
}>): Readonly<{
    loading: boolean;
    readingMembership: boolean;
    coverageComplete: boolean;
    identityConflictServerId: string | null;
    failure: SessionListFailure | null;
    retry: () => Promise<SessionListFailure | undefined>;
}> {
    const serverId = params.serverId?.trim() ?? '';
    const active = params.enabled && serverId !== '';
    const homes = React.useMemo(() => [{
        serverId,
        queryMembership: 'rowOnly' as const,
        query: {
            v: 1 as const, storage: 'archived' as const, includeInactive: true,
            scope: 'all_accessible' as const, attention: 'any' as const, audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
            underSessionId: params.sessionId,
        },
    }], [params.sessionId, serverId]);
    const query = useSessionListQueryHomeStates({ enabled: active, homes });
    const state = query.statesByServerId[serverId];
    const cursor = active && state?.phase === 'ready' && (state.hasNext || state.attentionHasNext)
        ? `${state.nextCursor}:${state.attentionNextCursor}` : '';
    const { loadNext } = query;
    React.useEffect(() => {
        if (cursor) fireAndForget(loadNext(), { tag: 'SessionWork.archivedReports.loadNext' });
    }, [cursor, loadNext]);
    const settled = state !== undefined && state.phase !== 'idle' && state.phase !== 'loading';
    const supported = query.supportByServerId[serverId] !== false;
    const failure = active && supported && state?.phase === 'error'
        && state.failureReason !== 'identity_conflict' && state.failureReason !== 'unsupported'
        ? { reason: state.failureReason ?? 'network', code: state.failureCode }
        : null;
    const loading = active && supported && !settled;
    return {
        failure,
        retry: query.retry,
        loading,
        // Earlier pages already supply archive rows while the rest of the membership is still arriving.
        readingMembership: active && supported && (!settled || state?.phase === 'refreshing' || cursor !== ''),
        coverageComplete: query.coverageComplete,
        identityConflictServerId: active && state?.failureReason === 'identity_conflict' ? serverId : null,
    };
}
