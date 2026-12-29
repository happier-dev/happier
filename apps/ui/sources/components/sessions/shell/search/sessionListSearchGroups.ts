import type {
    SessionListContextualSearchReason,
    SessionListIndexItem,
} from '@/sync/domains/sessionList/sessionListIndex';
import {
    filterSessionListItemsForHeaderControls,
    type SessionListHeaderFilterInput,
} from '../sessionListFilters';
import { sessionTagKey } from '../sessionTagUtils';
import { nestSessionListReports } from '@/sync/domains/session/listing/nestSessionListReports';
import { pruneOrphanHeaders } from '@/sync/domains/session/listing/computeVisibleSessionListIndex';

export const SESSION_LIST_SEARCH_IN_THIS_VIEW_GROUP_KEY = 'search:in-this-view';
export const SESSION_LIST_SEARCH_OTHER_MATCHES_GROUP_KEY = 'search:other-matches';

export type SessionListSearchOutsideMatch = Readonly<{
    sessionKey: string;
    serverId: string;
    sessionId: string;
    reasons: readonly SessionListContextualSearchReason[];
    sourceMachineId?: string | null;
}>;

export function resolveSessionListMetadataSearchTargets(params: Readonly<{
    inventoryItems: ReadonlyArray<Extract<SessionListIndexItem, { type: 'session' }>>;
    filters: SessionListHeaderFilterInput;
}>): ReadonlyArray<SessionListSearchOutsideMatch> {
    return filterSessionListItemsForHeaderControls(params.inventoryItems, params.filters).flatMap((item) => {
        if (item.type !== 'session' || !item.serverId) return [];
        return [{
            sessionKey: sessionTagKey(item.serverId, item.sessionId),
            serverId: item.serverId,
            sessionId: item.sessionId,
            reasons: item.archivedAt !== null && item.archivedAt !== undefined
                ? ['archived'] as const
                : ['hidden-by-filters'] as const,
        }];
    });
}

/**
 * Resolves transcript matches that are valid but absent from the current filtered
 * view (archived, inactive, unloaded, external, or filter-hidden sessions).
 *
 * A hit is never dropped because its session was not already rendered. A hit that
 * belongs to the underlying list but is excluded by current filters receives that
 * host-known reason here; the caller materializes every returned identity through
 * the canonical session row pipeline.
 */
export function resolveSessionListSearchOutsideMatches(params: Readonly<{
    candidateSessionKeys: ReadonlySet<string>;
    currentViewSessionKeys?: ReadonlySet<string>;
    matchedSessionTargets: ReadonlyArray<SessionListSearchOutsideMatch>;
}>): ReadonlyArray<SessionListSearchOutsideMatch> {
    if (params.matchedSessionTargets.length === 0) return [];
    const currentViewSessionKeys = params.currentViewSessionKeys ?? params.candidateSessionKeys;
    const outside: SessionListSearchOutsideMatch[] = [];
    for (const target of params.matchedSessionTargets) {
        if (currentViewSessionKeys.has(target.sessionKey)) continue;
        if (
            params.candidateSessionKeys.has(target.sessionKey)
            && !target.reasons.includes('hidden-by-filters')
        ) {
            outside.push({
                ...target,
                reasons: [...target.reasons, 'hidden-by-filters'],
            });
            continue;
        }
        outside.push(target);
    }
    return outside;
}

/**
 * Appends an `Other matches` group of outside-view session identities after the
 * in-view results, labelling the in-view region only when both regions exist.
 *
 * This groups; it never mutates the user's list filters and never sorts transcript
 * relevance against canonical metadata results.
 */
export function appendSessionListSearchOtherMatches(params: Readonly<{
    filteredItems: ReadonlyArray<SessionListIndexItem>;
    outsideMatches: ReadonlyArray<SessionListSearchOutsideMatch>;
    inThisViewTitle: string;
    otherMatchesTitle: string;
    resolveSessionRow?: Parameters<typeof nestSessionListReports>[1];
    resolveRunOriginSession?: Parameters<typeof nestSessionListReports>[2];
}>): SessionListIndexItem[] {
    const filtered = params.filteredItems as SessionListIndexItem[];
    if (params.outsideMatches.length === 0) return filtered;

    const next = [...filtered];
    next.push({
        type: 'header',
        title: params.otherMatchesTitle,
        headerKind: 'sessions',
        groupKey: SESSION_LIST_SEARCH_OTHER_MATCHES_GROUP_KEY,
    });
    for (const match of params.outsideMatches) {
        next.push({
            type: 'session',
            sessionId: match.sessionId,
            serverId: match.serverId,
            groupKey: SESSION_LIST_SEARCH_OTHER_MATCHES_GROUP_KEY,
            groupKind: 'active',
            variant: 'no-path',
            contextualSearchReasons: match.reasons,
            contextualSearchSourceMachineId: match.sourceMachineId ?? null,
        });
    }
    const grouped = params.resolveSessionRow
        ? pruneOrphanHeaders(nestSessionListReports(next, params.resolveSessionRow, params.resolveRunOriginSession))
        : next;
    const outsideIndex = grouped.findIndex((item) => item.type === 'header'
        && item.groupKey === SESSION_LIST_SEARCH_OTHER_MATCHES_GROUP_KEY);
    // Label the surviving regions after nesting and pruning their inner section headers.
    if (outsideIndex > 0 && grouped.slice(0, outsideIndex).some((item) => item.type !== 'header')) {
        grouped.unshift({
            type: 'header',
            title: params.inThisViewTitle,
            headerKind: 'sessions',
            groupKey: SESSION_LIST_SEARCH_IN_THIS_VIEW_GROUP_KEY,
        });
    }
    return grouped;
}
