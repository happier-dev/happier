import { isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { readSessionContentAvailability, isSessionContentReadable } from '@/sync/domains/session/encryptedContentAvailability';
import { isHydratedSessionCurrentForListState } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    normalizeCredentialScopeServerId, useServerCredentialAccountScopeStates, type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionPresentationSnapshotsBySessionId, type SessionPresentationSnapshotResult } from '@/sync/ops/sessionPendingNavigationDetails';
import { useStoragePathsSelector } from '@/sync/store/hooks';
import type { DecisionHistoryInput, DecisionHistoryResult, DecisionHistorySession, DecisionHistorySource, DecisionHistoryUnavailable } from './decisionHistoryTypes';
import { projectDecisionHistory } from './projectDecisionHistory';

type SnapshotEntry = {
    binding: ServerCredentialAccountScopeBinding;
    group: AbortController;
    result?: SessionPresentationSnapshotResult;
    pending: boolean;
    refresh: number;
    /** How often the Home had come online when this read began. */
    arrival: number;
};

const EMPTY: readonly DecisionHistorySource[] = [];
const NO_HOMES: readonly string[] = [];
const sourceKey = ({ scope, sessionId }: DecisionHistorySource) => JSON.stringify([scope.serverId, scope.accountId, sessionId]);
const sameValues = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index]);

function entryFor(
    entries: ReadonlyMap<string, SnapshotEntry>,
    key: string,
    binding: ServerCredentialAccountScopeBinding | null | undefined,
): SnapshotEntry | undefined {
    const entry = entries.get(key);
    return entry?.binding === binding ? entry : undefined;
}

export function useDecisionHistory({ enabled, page }: DecisionHistoryInput): DecisionHistoryResult {
    const displayed = enabled ? page.visibleSources : EMPTY;
    const onlineHomes = page.onlineHomes ?? NO_HOMES;
    const keys = useMemo(() => displayed.map(sourceKey), [displayed]);
    const bindings = useServerCredentialAccountScopeStates(displayed.map(source => source.scope.serverId));
    const [activeScope] = useStoragePathsSelector(
        enabled ? [['state', 'profileScope']] : [],
        state => [state.profileScope] as const,
        sameValues,
    );
    const held = useStoragePathsSelector(displayed.flatMap(({ sessionId, scope }) => [
        ['state', 'sessions', sessionId], ['state', 'sessionListRowsByServerId', scope.serverId, sessionId],
    ]), state => displayed.map(({ scope, sessionId }) => {
        if (!areServerAccountScopesEqual(activeScope, scope)) return null;
        const session = state.sessions[sessionId];
        if (!session || (session.serverId && session.serverId !== scope.serverId)) return null;
        const row = state.sessionListRowsByServerId[scope.serverId]?.[sessionId];
        return !row || isHydratedSessionCurrentForListState(session, () => row) ? session : null;
    }), sameValues);
    const entries = useRef(new Map<string, SnapshotEntry>());
    const homes = useRef({ online: NO_HOMES, arrivals: new Map<string, number>() });
    const [revision, publish] = useReducer(value => value + 1, 0);
    const [refreshVersion, refreshSessions] = useReducer(value => value + 1, 0);
    const retryWorkflowReviews = page.retryWorkflowReviews;
    const refresh = useCallback(() => {
        refreshSessions();
        void retryWorkflowReviews?.();
    }, [retryWorkflowReviews]);

    useEffect(() => () => {
        for (const entry of entries.current.values()) entry.group.abort();
        entries.current.clear();
    }, []);

    useEffect(() => {
        const { online, arrivals } = homes.current;
        for (const id of onlineHomes) if (!online.includes(id)) arrivals.set(id, (arrivals.get(id) ?? 0) + 1);
        homes.current.online = onlineHomes;
        const demand = new Map<string, { scope: ServerAccountScope; sessionId: string; binding: ServerCredentialAccountScopeBinding }>();
        displayed.forEach(({ scope, sessionId }, index) => {
            const binding = bindings.get(normalizeCredentialScopeServerId(scope.serverId))?.binding;
            const existing = held[index];
            if (existing && (isSessionAccessRecipient(existing.access, existing.accessLevel)
                || !Object.values(existing.agentState?.completedRequests ?? {}).some(request =>
                    isStructuredAgentQuestion({ toolName: request.tool, requestKind: request.kind, questionV1: request.questionV1 })))) return;
            if (!binding?.isCurrent() || !areServerAccountScopesEqual(scope, binding.scope)) return;
            if (activeScope?.serverId === scope.serverId && activeScope.accountId !== scope.accountId) return;
            demand.set(keys[index]!, { scope, sessionId, binding });
        });
        const retained = entries.current;
        const removedGroups = new Set<AbortController>();
        for (const [key, entry] of retained) {
            if (demand.get(key)?.binding === entry.binding) continue;
            retained.delete(key);
            removedGroups.add(entry.group);
        }
        for (const entry of retained.values()) removedGroups.delete(entry.group);
        for (const group of removedGroups) group.abort();
        const groups = new Map<ServerCredentialAccountScopeBinding, Array<{ key: string; sessionId: string }>>();
        for (const [key, { binding, sessionId }] of demand) {
            const entry = retained.get(key);
            const homeReturned = entry?.result?.kind === 'unavailable' && entry.arrival !== (arrivals.get(binding.scope.serverId) ?? 0);
            if (entry?.pending || (entry?.refresh === refreshVersion && !homeReturned)) continue;
            const group = groups.get(binding) ?? [];
            group.push({ key, sessionId });
            groups.set(binding, group);
        }
        for (const [binding, group] of groups) {
            const controller = new AbortController();
            const cancellation = binding.onRetire(() => controller.abort());
            for (const { key } of group) {
                retained.set(key, { binding, group: controller, result: retained.get(key)?.result, pending: true, refresh: refreshVersion,
                    arrival: arrivals.get(binding.scope.serverId) ?? 0 });
            }
            void readSessionPresentationSnapshotsBySessionId(binding.scope, group.map(item => item.sessionId), { signal: controller.signal, decisionHistory: true })
                .then(results => {
                    if (controller.signal.aborted || !binding.isCurrent()) return;
                    for (const { key, sessionId } of group) {
                        const entry = retained.get(key);
                        if (entry?.group !== controller) continue;
                        retained.set(key, { ...entry, pending: false, result: results.get(sessionId) ?? { kind: 'unavailable', reason: 'details_unavailable' } });
                    }
                    publish();
                }).finally(() => cancellation.dispose());
        }
        if (groups.size > 0) publish();
    }, [activeScope, bindings, displayed, held, keys, onlineHomes, refreshVersion, revision]);

    const projection = useMemo(() => {
        if (!enabled) return { rows: [], unavailable: [], status: 'idle' as const, refreshing: false };
        const sessions: DecisionHistorySession[] = [];
        const unavailable: DecisionHistoryUnavailable[] = [...(page.unavailable ?? [])];
        let pending = page.pending === true;
        let refreshing = false;
        displayed.forEach((source, index) => {
            const state = bindings.get(normalizeCredentialScopeServerId(source.scope.serverId));
            const binding = state?.binding;
            const activeMatches = activeScope?.serverId !== source.scope.serverId || activeScope.accountId === source.scope.accountId;
            const entry = activeMatches && binding?.isCurrent() ? entryFor(entries.current, keys[index]!, binding) : undefined;
            const heldSession = activeMatches ? held[index] : null;
            const corrections = entry?.result?.kind === 'available' ? entry.result.corrections : undefined;
            if (heldSession) {
                const availability = readSessionContentAvailability(heldSession);
                if (isSessionContentReadable(availability)) sessions.push({ ...source, session: heldSession, corrections });
                else unavailable.push({ source, reason: availability ?? 'content_unavailable' });
            } else if (entry?.result?.kind === 'available') {
                sessions.push({ ...source, session: entry.result.session, corrections });
            } else if (entry?.result?.kind === 'unavailable') {
                unavailable.push({ source, reason: entry.result.reason });
            } else if (!activeMatches || (state?.resolution.kind === 'bound' && !areServerAccountScopesEqual(state.resolution.scope, source.scope))) {
                unavailable.push({ source, reason: 'scope_changed' });
            } else if (state && state.resolution.kind !== 'resolving' && state.resolution.kind !== 'bound') {
                unavailable.push({ source, reason: state.resolution.kind === 'unavailable' ? state.resolution.reason ?? 'unavailable' : state.resolution.kind });
            } else {
                pending = true;
            }
            if (entry?.result && (entry.pending || entry.refresh !== refreshVersion)) refreshing = true;
        });
        const rows = projectDecisionHistory(sessions, page.workflowReviews);
        const status = pending && !sessions.length && !rows.length ? 'loading' : pending || unavailable.length ? 'partial' : 'ready';
        return { rows, unavailable, status, refreshing } as const;
    }, [activeScope, bindings, displayed, enabled, held, keys, page.pending, page.unavailable, page.workflowReviews, refreshVersion, revision]);
    return { ...projection, hasMore: enabled && page.hasMore, loadMore: page.loadMore, refresh };
}
