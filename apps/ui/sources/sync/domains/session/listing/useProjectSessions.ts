import * as React from 'react';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { ALL_SESSION_LIST_STARTERS_V1, normalizeSessionListFilterV1, resolveSessionProjectScopeV1, type SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { buildSessionListFilterQueryHomes, createSessionListViewFilterDefaults } from '@/components/sessions/shell/search/sessionListViewFilters';
import { useActiveServerAccountScope, useSessionListRowsByServerId } from '@/sync/domains/state/storage';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { readSessionListRowsForServerId, type SessionListRowStateByServerId } from './sessionListRowStateLookup';
import { useSessionListQueryHomeSupportByServerId, useSessionListQuerySourceState } from './useSessionListQuerySourceState';
import { resolveSessionListQueryPresentation } from './sessionListIndexPresentation';
import { createProjectSessionListMatcher, projectSessionList } from './projectSessionList';
import { canSessionListOrdinaryPageAnswerQuery } from './sessionListQueryController';
import { computeVisibleSessionListIndex } from './computeVisibleSessionListIndex';
import { useServerCredentialAccountScopes } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { SessionListRenderableSession } from './sessionListRenderable';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getAppliedActiveServerId, subscribeAppliedActiveServer } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';

const DEFAULT_FILTER = normalizeSessionListFilterV1({ show: ['sessions'], startedBy: ALL_SESSION_LIST_STARTERS_V1 });
const NO_ROWS: Readonly<Record<string, SessionListRenderableSession>> = Object.freeze({});

/** The ordinary Session list's paging, visibility and row contracts, narrowed to an accepted Project. */
export function useProjectSessions(project: QualifiedProjectKeyV1 | null, filter: SessionListFilterV1 = DEFAULT_FILTER) {
    const isSessionVisible = useSessionRecordingVisibility(project !== null);
    const serverProfilesGeneration = useServerProfilesGeneration();
    const activeViewer = useActiveServerAccountScope(project?.serverId ?? null);
    const appliedServerId = React.useSyncExternalStore(subscribeAppliedActiveServer, getAppliedActiveServerId, getAppliedActiveServerId);
    const projectHomeId = project ? activeViewer?.serverId ?? resolveServerProfileScopeIdForIdentifier(project.serverId) : '';
    const isActiveHome = projectHomeId !== '' && areServerProfileIdentifiersEquivalent(projectHomeId, appliedServerId);
    const refs = useProjectAccountWorkspaceRefs(isActiveHome && activeViewer !== null);
    const candidateHomes = React.useMemo(() => projectHomeId && (!isActiveHome || activeViewer) ? [projectHomeId] : [],
        [projectHomeId, isActiveHome, activeViewer]);
    const bindings = useServerCredentialAccountScopes(candidateHomes);
    const binding = bindings.get(projectHomeId);
    const viewer = binding?.isCurrent() && (!isActiveHome || areServerAccountScopesEqual(binding.scope, activeViewer))
        ? binding.scope : null;
    const homeIds = React.useMemo(() => project && viewer ? candidateHomes : [], [candidateHomes, viewer]);
    const filters = React.useMemo(() => createSessionListViewFilterDefaults({ ...filter, show: ['sessions'], homeServerIds: homeIds }), [filter, homeIds]);
    // Published Project identities let the Home narrow candidates before paging: every key the
    // Project's Sessions may carry. Unpublished identities still need the roster's local membership matcher.
    const scopeKeys = React.useMemo(() => project
        ? [...resolveSessionProjectScopeV1(project, refs, workspaceRefResolutionContextV1().normalizeServerId).projectKeys].sort() : null,
    [project?.serverId, project?.projectKey, refs]);
    const queryFilters = React.useMemo(() => project && viewer && scopeKeys ? { ...filters,
        projects: { include: scopeKeys.map(projectKey => ({ serverId: viewer.serverId, projectKey })), exclude: [] } } : filters,
    [filters, project?.serverId, scopeKeys, viewer?.serverId]);
    const projectHomes = React.useMemo(() => buildSessionListFilterQueryHomes(queryFilters, {
        storage: 'active', includeInactive: true, mountedHomeServerIds: homeIds, projectFacet: 'query',
    }), [queryFilters, homeIds]);
    const projectQueriesByServerId = React.useMemo(() => new Map(projectHomes.map(home => [home.serverId, home.query])), [projectHomes]);
    const selectedProjectHomes = React.useMemo(() => projectHomeId ? [projectHomeId] : [], [projectHomeId]);
    // Features can refuse before the active Account is available to read the roster.
    const projectSelectionSupport = useSessionListQueryHomeSupportByServerId(
        selectedProjectHomes, selectedProjectHomes.length > 0, projectQueriesByServerId,
    );
    const homes = React.useMemo(() => projectHomes.map(home => {
        const query = { ...home.query };
        // Older strict readers cannot accept the selector. Preserve their existing
        // candidate path and complete local matching instead of hiding members.
        if (projectSelectionSupport[home.serverId] === false) delete query.projectKeys;
        // The roster matches and names every row of the Project's corpus, not only the rows on screen.
        return { ...home, query, queryMembership: 'rowOnly' as const, hydration: 'required' as const,
            ordinaryAdapter: canSessionListOrdinaryPageAnswerQuery(query)
                ? { path: '/v2/sessions', allowV1Fallback: true, membership: 'ordinary' as const } : null };
    }), [projectHomes, projectSelectionSupport]);
    const matchRow = React.useMemo(() => project ? createProjectSessionListMatcher({ project, viewer, workspaceRefs: refs }) : null,
        [project?.serverId, project?.projectKey, viewer, refs, serverProfilesGeneration]);
    // Unknown relationships remain candidates; only a proven miss can be omitted before list projection.
    const rowPredicate = React.useCallback((row: SessionListRenderableSession, serverId: string) =>
        isSessionVisible({ sessionId: row.id, serverId }) && matchRow !== null && matchRow(row, serverId) !== 'miss', [matchRow, isSessionVisible]);
    const query = useSessionListQuerySourceState({ enabled: homeIds.length > 0, homes, rowPredicate,
        agentTargetDemand: Boolean(filters.agents && filters.agents.include.length + filters.agents.exclude.length > 0) });
    const selectProjectRows = React.useCallback((rowsByHome: SessionListRowStateByServerId) => {
        if (!project) return NO_ROWS;
        const homeRows = readSessionListRowsForServerId(rowsByHome, project.serverId);
        return Object.fromEntries(Object.entries(homeRows ?? NO_ROWS).filter(([, row]) => rowPredicate(row, project.serverId)));
    }, [project?.serverId, rowPredicate]);
    const rows = useSessionListRowsByServerId(homeIds, selectProjectRows);
    const source = React.useMemo(() => {
        const resolveSessionRow = (_serverId: string | null | undefined, sessionId: string) => rows[sessionId] ?? null;
        return computeVisibleSessionListIndex({ source: query.source,
            resolveSessionRow, hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {}, workFilter: filters, workspaceRefs: refs,
            viewerAccountIdByServerId: viewer ? new Map([[viewer.serverId, viewer.accountId]]) : undefined,
            presentation: { enabled: true, presentation: 'flat-with-badge', selectedServerIds: homeIds } });
    }, [query.source, filters, rows, homeIds, refs, viewer]);
    const roster = React.useMemo(() => project ? projectSessionList({ project, viewer, source, rows, workspaceRefs: refs })
        : { items: [], unavailableCount: 0 }, [project?.serverId, project?.projectKey, viewer, source, rows, refs]);
    // Account cursors describe candidates, not Project matches. Advance at the
    // roster owner so an empty candidate page never asks the viewer to page it.
    const homeState = query.statesByServerId[projectHomeId];
    const hasMore = Boolean(homeState?.hasNext || homeState?.attentionHasNext);
    const seekingMatches = viewer !== null && roster.items.length === 0 && homeState?.phase === 'ready' && hasMore;
    React.useEffect(() => {
        if (seekingMatches) void query.loadNext();
    }, [seekingMatches, query.loadNext, query.statesByServerId]);
    const presentation = React.useMemo(() => seekingMatches ? { kind: 'initial_loading' as const }
        : resolveSessionListQueryPresentation({ selectedServerIds: homeIds,
        statesByServerId: query.statesByServerId, coverageComplete: query.coverageComplete && roster.unavailableCount === 0,
        retainedRowCount: roster.items.length }), [seekingMatches, homeIds, query.statesByServerId, query.coverageComplete, roster]);
    const identityConflictServerId = projectSelectionSupport[projectHomeId] === 'identity_conflict'
        || query.statesByServerId[projectHomeId]?.failureReason === 'identity_conflict' ? projectHomeId : null;
    const loadMore = hasMore && !identityConflictServerId && presentation.kind !== 'error' && presentation.kind !== 'partial'
        ? query.loadNext : undefined;
    return React.useMemo(() => ({ ...roster, filters, presentation, query, hasMore, loadMore, identityConflictServerId,
        access: viewer && project ? 'available' as const : 'unavailable' as const }),
    [roster, filters, presentation, query, hasMore, loadMore, identityConflictServerId, viewer, project?.serverId, project?.projectKey]);
}

export type ProjectSessionsState = ReturnType<typeof useProjectSessions>;
