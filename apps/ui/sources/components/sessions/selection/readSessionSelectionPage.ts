import type { PluginUiSelectActionInputRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { readStepSessionRunId } from '@/sync/domains/session/readStepSessionRunId';
import { fetchSessionListQueryPageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionListAcceptedWorkspaceRef } from '@/sync/domains/session/sessionAcceptedWorkspace';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { projectSessionSelectionRows, type SessionSelectionCandidate, type SessionSelectionRow } from './projectSessionSelectionRows';
import { isReadableSessionSelectionCandidate, isWritableSessionSelectionCandidate } from './sessionSelectionCandidates';

export type SessionSelectionPageReader = Readonly<{
    serverId: string;
    read: (cursor: string | null, signal: AbortSignal) => Promise<Readonly<{
        rows: readonly SessionSelectionRow[];
        nextCursor: string | null;
        isSessionCurrent?: (sessionId: string) => boolean;
    }>>;
}>;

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

/** Choosing a Session or Bot to read also admits view-only access: the ordinary pages carry both. */
export function createOpenSessionPageReader(
    serverId: string,
    options?: Readonly<{ allowV1Fallback: boolean }>,
): SessionSelectionPageReader {
    return createPageReader(serverId, row => isReadableSessionSelectionCandidate(row), options?.allowV1Fallback);
}

/** Choosing a chat of one's own that isn't archived: only such a chat can lead one's helpers. A Workflow step answers to its Run. */
export function createOwnSessionPageReader(serverId: string, isOffered: (candidate: SessionSelectionCandidate) => boolean): SessionSelectionPageReader {
    return createPageReader(serverId, candidate => candidate.owner === undefined && candidate.archivedAt == null
        && readStepSessionRunId(candidate.origin) === null && isWritableSessionSelectionCandidate(candidate) && isOffered(candidate));
}

function createPageReader(
    serverId: string,
    select: (candidate: SessionListRenderableSession & { serverId: string }, state: ReturnType<typeof storage.getState>) => boolean,
    allowV1Fallback = true,
): SessionSelectionPageReader {
    const read: SessionSelectionPageReader['read'] = async (cursor, signal) => {
        const page = await fetchSessionListQueryPageForHome(serverId, {
            membership: 'rowOnly',
            hydration: 'inline',
            source: { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback },
            cursor,
            signal,
        });
        if (!page.current) throw new Error('Session selection page retired');
        const state = storage.getState();
        const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId);
        const candidates = page.sessionIds.flatMap(id => {
            const row = rows?.[id];
            if (!row) return [];
            const candidate = { ...row, serverId };
            return select(candidate, state) ? [candidate] : [];
        });
        return {
            rows: projectSessionSelectionRows(candidates),
            nextCursor: page.hasNext ? page.nextCursor : null,
            isSessionCurrent: page.isSessionCurrent,
        };
    };
    return { serverId, read };
}
