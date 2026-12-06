import type { PluginUiSelectActionInputRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';

import { fetchSessionListQueryPageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRowsForServerId, resolveSessionListHomeKey } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionListAcceptedWorkspaceRef } from '@/sync/domains/session/sessionAcceptedWorkspace';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { projectSessionSelectionRows, type SessionSelectionRow } from './projectSessionSelectionRows';
import { isReadableSessionSelectionCandidate, isWritableSessionSelectionCandidate } from './sessionSelectionCandidates';

export type SessionSelectionPageReader = (cursor: string | null, signal: AbortSignal) => Promise<Readonly<{
    rows: readonly SessionSelectionRow[];
    nextCursor: string | null;
}>>;

type CandidateQuery = NonNullable<Extract<PluginUiSelectActionInputRequestV1,
    { sessionCandidateQuery?: unknown }>['sessionCandidateQuery']>;

export function createSessionSelectionPageReader(scope: ServerAccountScope, query: CandidateQuery): SessionSelectionPageReader {
    return createPageReader(scope.serverId, (candidate, state) => {
        if (candidate.archivedAt != null || !isWritableSessionSelectionCandidate(candidate)) return false;
        if (query.workspace !== 'accepted') return true;
        const checkout = readSessionListAcceptedWorkspaceRef(candidate, scope, state);
        return Boolean(checkout && (query.repository === undefined
            || sameScmHostingRepositoryIdentity(query.repository, checkout.repositoryIdentity)));
    });
}

/** Choosing a Session to read also admits view-only access. Both pickers use the same list-page owner. */
export function createOpenSessionPageReader(
    serverId: string,
    botQuery?: Readonly<{ query: SessionListQueryV1 | null }>,
): SessionSelectionPageReader {
    return createPageReader(serverId, (row, state) => {
        if (!isReadableSessionSelectionCandidate(row)) return false;
        if (!botQuery) return true;
        const homeKey = resolveSessionListHomeKey(state.sessionListBotRowsByServerId, serverId);
        return homeKey !== null && state.sessionListBotRowsByServerId[homeKey]?.[row.id] !== undefined;
    }, botQuery?.query);
}

function createPageReader(
    serverId: string,
    select: (candidate: SessionListRenderableSession & { serverId: string }, state: ReturnType<typeof storage.getState>) => boolean,
    query?: SessionListQueryV1 | null,
): SessionSelectionPageReader {
    return async (cursor, signal) => {
        const page = await fetchSessionListQueryPageForHome(serverId, {
            membership: 'rowOnly',
            hydration: 'inline',
            source: query ? { kind: 'query', body: query, allowV1Fallback: false }
                : { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: true },
            cursor,
            signal,
        });
        if (!page.current) throw new Error('Session selection page retired');
        const state = storage.getState();
        const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId);
        const candidates = page.sessionIds.flatMap(id => {
            const row = rows?.[id];
            if (!row || page.isSessionCurrent?.(id) === false) return [];
            const candidate = { ...row, serverId };
            return select(candidate, state) ? [candidate] : [];
        });
        return { rows: projectSessionSelectionRows(candidates), nextCursor: page.hasNext ? page.nextCursor : null };
    };
}
