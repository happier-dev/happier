import { createSessionProjectKeyResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';

import { useAddressedWorkflowRunWindows } from '@/components/workflows/library/workflowLibraryReads';
import { formatWorkflowRunRowTitle } from '@/components/workflows/presentation/workflowRunDisplayName';
import { useSessionListFeatureHomeAvailabilityByServerId } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { useSessionListMountedHomeIds, useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getSessionListQueryHomeAvailability, loadNextOrdinarySessionListPage, readOrdinarySessionListHomeState, useAppliedSessionListQueryAvailability } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { subscribeConcurrentSessionListQueryAvailability } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { useStoragePathsSelector } from '@/sync/store/hooks';
import { readCurrentProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import type { DecisionHistoryPage, DecisionHistorySource, DecisionHistoryUnavailable, DecisionHistoryWorkflowReview } from './decisionHistoryTypes';

const PAGE_SIZE = 50;
const NO_HOMES: readonly string[] = [];
const sameValues = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/** The one Project or Session whose decisions are asked for; without it, every Session of the shown Homes. */
export type DecisionHistorySubject = Readonly<{ serverId: string } & ({
    projectKey: string;
    addressedCheckouts?: Readonly<{ lifetime: ServerAccountScopeLifetime; refs: readonly WorkspaceRefV1[] }>;
} | { sessionId: string })>;

export function usePersonalDecisionHistoryPage(enabled = true, subject?: DecisionHistorySubject): DecisionHistoryPage {
    const selection = useSessionListSelectionState();
    const shownHomes = useSessionListMountedHomeIds(selection);
    const subjectHome = subject?.serverId;
    const homes = useMemo(() => !enabled ? NO_HOMES
        : subjectHome === undefined ? shownHomes : shownHomes.filter(home => areServerProfileIdentifiersEquivalent(home, subjectHome)),
    [enabled, shownHomes, subjectHome]);
    const onlySession = subject && 'sessionId' in subject ? subject.sessionId : undefined;
    const onlyProject = subject && 'projectKey' in subject ? subject.projectKey : undefined;
    const addressedCheckouts = subject && 'projectKey' in subject ? subject.addressedCheckouts : undefined;
    const bindings = useServerCredentialAccountScopeStates(homes);
    // A Session's own History holds what its Session asked; Workflow reviews stand in the Project's and the whole list.
    const runHomes = useMemo(() => onlySession === undefined ? homes : [], [homes, onlySession]);
    const runAvailability = useSessionListFeatureHomeAvailabilityByServerId('workflows', runHomes, enabled);
    const runLifetimes = useMemo(() => runHomes.flatMap(serverId => {
        const binding = bindings.get(normalizeCredentialScopeServerId(serverId))?.binding;
        return runAvailability[serverId] === true && binding?.isCurrent()
            ? [readServerAccountScopeOwnerLifetime(binding)] : [];
    }), [runHomes, bindings, runAvailability]);
    const { addressedWindows, loadMore: loadMoreRuns, retryFailed } = useAddressedWorkflowRunWindows('answered-reviews', runLifetimes);
    const [availabilityRevision, availabilityChanged] = useReducer(value => value + 1, 0);
    useEffect(() => homes.length ? subscribeConcurrentSessionListQueryAvailability(serverId => {
        if (homes.includes(serverId)) availabilityChanged();
    }) : undefined, [homes]);

    const appliedAvailability = useAppliedSessionListQueryAvailability();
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

    const projectLookup = useMemo(() => projects && {
        scope: projects.scope,
        labels: new Map(projects.organizations.map(project => [project.key.projectKey, project.value.label])),
        resolve: projects.sessionProjectKeyResolver
            ?? createSessionProjectKeyResolverV1(projects.workspaceRefs, workspaceRefResolutionContextV1()),
    }, [projects]);
    const addressedProjectLookup = useMemo(() => addressedCheckouts && {
        lifetime: addressedCheckouts.lifetime,
        resolve: createSessionProjectKeyResolverV1(addressedCheckouts.refs, workspaceRefResolutionContextV1()),
    }, [addressedCheckouts]);
    const findProjectLookup = useCallback((scope: ServerAccountScope) => {
        if (projectLookup && areServerAccountScopesEqual(projectLookup.scope, scope)) return projectLookup;
        return addressedProjectLookup?.lifetime.isCurrent()
            && areServerAccountScopesEqual(addressedProjectLookup.lifetime.scope, scope)
            ? { resolve: addressedProjectLookup.resolve, labels: undefined } : null;
    }, [addressedProjectLookup, projectLookup]);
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
            const projectRows = findProjectLookup(binding.scope);
            const labels = projectRows?.labels;
            const resolveProject = projectRows?.resolve;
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
    }, [appliedAvailability, availabilityRevision, bindings, findProjectLookup, homes, markers, onlyProject, onlySession, rowsByHome]);
    const workflow = useMemo(() => {
        const reviews: DecisionHistoryWorkflowReview[] = [];
        const unavailable: DecisionHistoryUnavailable[] = [];
        let pending = false;
        for (const serverId of runHomes) {
            const status = runAvailability[serverId];
            if (status === 'offline' || status === 'error') unavailable.push({ source: { serverId }, reason: status });
            pending ||= status === null;
        }
        for (const window of addressedWindows) {
            const { scope } = window.lifetime;
            pending ||= window.status === 'loading';
            if (window.failure || window.loadMoreFailed) unavailable.push({
                source: { serverId: scope.serverId }, reason: window.failure?.reason ?? 'details_unavailable',
            });
            if (window.answeredReviewsIncomplete) unavailable.push({ source: { serverId: scope.serverId }, reason: 'details_unavailable' });
            const projectRows = findProjectLookup(scope);
            const resolveProject = projectRows?.resolve;
            const runs = new Map(window.rows.map(run => [run.id, run]));
            for (const run of window.rows) {
                if (run.metadata?.kind === 'unavailable') unavailable.push({ source: { serverId: scope.serverId }, reason: run.metadata.reason });
            }
            for (const review of window.answeredReviews ?? []) {
                const run = runs.get(review.runId);
                const summary = run?.summary;
                if (!summary) continue;
                const where = summary.where;
                const project = where && resolveProject?.({
                    machineId: where.machineId, path: where.directory, workspaceId: where.workspaceRefId,
                }, scope.serverId);
                const projectId = project && project.kind === 'resolved' ? project.projectKey.projectKey : undefined;
                if (onlyProject !== undefined && projectId !== onlyProject) continue;
                const projectName = projectId ? projectRows?.labels?.get(projectId) : undefined;
                reviews.push({ review, lifetime: window.lifetime, workflowName: formatWorkflowRunRowTitle(run), projectId, projectName });
            }
        }
        return { reviews, unavailable, pending };
    }, [addressedWindows, findProjectLookup, onlyProject, runAvailability, runHomes]);
    const [limit, setLimit] = useState(PAGE_SIZE);
    const loadMoreSessions = useCallback(async () => {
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
    const loadMore = useCallback(async () => {
        await Promise.all([loadMoreSessions(), loadMoreRuns?.()]);
    }, [loadMoreSessions, loadMoreRuns]);
    const unavailable = useMemo(() => [...page.unavailable, ...workflow.unavailable], [page.unavailable, workflow.unavailable]);
    return { visibleSources, hasMore: page.sources.length > limit || page.continuations.length > 0 || loadMoreRuns !== undefined,
        workflowReviews: workflow.reviews, retryWorkflowReviews: retryFailed, loadMore, unavailable,
        onlineHomes: page.onlineHomes, pending: page.pending || workflow.pending };
}
