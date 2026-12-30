import { createSessionProjectKeyResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';

import { useSessionListMountedHomeIds, useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getSessionListQueryHomeAvailability, loadNextOrdinarySessionListPage, readOrdinarySessionListHomeState } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { subscribeConcurrentSessionListQueryAvailability } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { useStoragePathsSelector } from '@/sync/store/hooks';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import type { DecisionHistoryPage, DecisionHistorySource, DecisionHistoryUnavailable } from './decisionHistoryTypes';

const PAGE_SIZE = 50;
const NO_HOMES: readonly string[] = [];
const sameValues = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/** The one Project or Session whose decisions are asked for; without it, every Session of the shown Homes. */
export type DecisionHistorySubject = Readonly<{ serverId: string } & ({ projectKey: string } | { sessionId: string })>;

export function usePersonalDecisionHistoryPage(enabled = true, subject?: DecisionHistorySubject): DecisionHistoryPage {
    const selection = useSessionListSelectionState();
    const shownHomes = useSessionListMountedHomeIds(selection);
    const subjectHome = subject?.serverId;
    const homes = useMemo(() => !enabled ? NO_HOMES
        : subjectHome === undefined ? shownHomes : shownHomes.filter(home => areServerProfileIdentifiersEquivalent(home, subjectHome)),
    [enabled, shownHomes, subjectHome]);
    const onlySession = subject && 'sessionId' in subject ? subject.sessionId : undefined;
    const onlyProject = subject && 'projectKey' in subject ? subject.projectKey : undefined;
    const bindings = useServerCredentialAccountScopeStates(homes);
    const [availabilityRevision, availabilityChanged] = useReducer(value => value + 1, 0);
    useEffect(() => homes.length ? subscribeConcurrentSessionListQueryAvailability(serverId => {
        if (homes.includes(serverId)) availabilityChanged();
    }) : undefined, [homes]);

    const { markers, rowsByHome, projects } = useStoragePathsSelector(homes.length ? [
        ['state', 'socketStatus'], ['state', 'profileScope'], ['state', 'projectAccountRows'],
        ...homes.flatMap(home => [
            ['state', 'ordinarySessionListMembershipByServerId', home],
            ['state', 'sessionListRowsByServerId', home],
            ['state', 'concurrentSessionListCacheByServerId', home],
        ]),
    ] : [], state => ({
        markers: [
            state.socketStatus,
            ...homes.map(home => state.ordinarySessionListMembershipByServerId?.[home]),
            ...homes.map(home => state.concurrentSessionListCacheByServerId?.[home]),
        ],
        projects: homes.length ? readCurrentProjectAccountRows(state) : null,
        rowsByHome: homes.map(home => state.sessionListRowsByServerId[home]),
    }), (a, b) => a.projects === b.projects && sameValues(a.markers, b.markers) && sameValues(a.rowsByHome, b.rowsByHome));

    const page = useMemo(() => {
        const sources: Array<{ source: DecisionHistorySource; activityAt: number }> = [];
        const unavailable: DecisionHistoryUnavailable[] = [];
        const continuations: string[] = [];
        const onlineHomes: string[] = [];
        let pending = false;
        homes.forEach((serverId, index) => {
            const credential = bindings.get(normalizeCredentialScopeServerId(serverId));
            const binding = credential?.binding;
            const availability = getSessionListQueryHomeAvailability(serverId);
            const state = readOrdinarySessionListHomeState({
                serverId, requestedQueryKey: 'ordinary', online: availability === 'pending' ? null : availability === 'online',
            });
            if (state.phase === 'error' || state.phase === 'offline') {
                unavailable.push({ source: { serverId }, reason: state.failureCode ?? state.failureReason ?? 'offline' });
            }
            if (!binding?.isCurrent()) {
                const resolution = credential?.resolution;
                if (!resolution || resolution.kind === 'resolving' || resolution.kind === 'bound') pending = true;
                else if (state.phase !== 'error' && state.phase !== 'offline') unavailable.push({
                    source: { serverId }, reason: resolution.kind === 'unavailable' ? resolution.reason ?? resolution.kind : resolution.kind,
                });
                return;
            }
            if (availability === 'online') onlineHomes.push(binding.scope.serverId);
            pending ||= state.phase === 'loading' || state.phase === 'refreshing';
            if (state.hasNext && state.nextCursor) continuations.push(serverId);
            const projectRows = projects && areServerAccountScopesEqual(projects.scope, binding.scope) ? projects : null;
            const labels = projectRows && new Map(projectRows.organizations.map(project => [project.key.projectKey, project.value.label]));
            const resolveProject = projectRows && (projectRows.sessionProjectKeyResolver
                ?? createSessionProjectKeyResolverV1(projectRows.workspaceRefs, workspaceRefResolutionContextV1()));
            for (const { sessionId } of state.addresses) {
                if (onlySession !== undefined && sessionId !== onlySession) continue;
                const row = rowsByHome[index]?.[sessionId];
                if (!row || !isSessionAccessOwner(row.access, row.accessLevel)) continue;
                const project = resolveProject && resolveProject(row.metadata, serverId, row.projectKey);
                const projectId = project ? (project.kind === 'resolved' ? project.projectKey.projectKey : undefined) : row.projectKey;
                if (onlyProject !== undefined && projectId !== onlyProject) continue;
                const projectName = projectId && labels ? labels.get(projectId) : undefined;
                sources.push({
                    source: { scope: binding.scope, sessionId, ...(projectId ? { projectId } : {}), ...(projectName ? { projectName } : {}) },
                    activityAt: resolveSessionListRenderableMeaningfulActivityAt(row),
                });
            }
        });
        sources.sort((a, b) => b.activityAt - a.activityAt
            || a.source.scope.serverId.localeCompare(b.source.scope.serverId)
            || a.source.sessionId.localeCompare(b.source.sessionId));
        return { sources, unavailable, continuations, onlineHomes, pending };
    }, [availabilityRevision, bindings, homes, markers, onlyProject, onlySession, projects, rowsByHome]);
    const [limit, setLimit] = useState(PAGE_SIZE);
    const loadMore = useCallback(async () => {
        if (limit < page.sources.length) {
            setLimit(limit + PAGE_SIZE);
            return;
        }
        if (page.continuations.length === 0) return;
        setLimit(page.sources.length + PAGE_SIZE);
        try {
            await Promise.all(page.continuations.map(loadNextOrdinarySessionListPage));
        } finally {
            availabilityChanged();
        }
    }, [limit, page]);
    const visibleSources = useMemo(() => page.sources.slice(0, limit).map(entry => entry.source), [limit, page.sources]);
    return { visibleSources, hasMore: page.sources.length > limit || page.continuations.length > 0,
        loadMore, unavailable: page.unavailable, onlineHomes: page.onlineHomes, pending: page.pending };
}
