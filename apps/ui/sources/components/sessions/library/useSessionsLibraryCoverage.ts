import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useSessionListMountedHomeIds, useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import type { ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeResolutions } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isSessionListQueryHomeCoverageComplete } from '@/sync/domains/session/listing/sessionListHomeObservation';
import type { SessionListQueryHomeState, SessionListQueryMembership } from '@/sync/domains/session/listing/sessionListQueryController';
import { useStorage } from '@/sync/domains/state/storage';

import { buildSessionListFilterQueryHomes, resolveSessionListViewContextDefaults } from '../shell/search/sessionListViewFilters';
import type { SessionsLibraryCoverage } from './sessionsLibraryState';

export const SESSIONS_LIBRARY_VIEW = { kind: 'sessionsLibrary' } as const;
const NO_HOMES: readonly string[] = Object.freeze([]);

/** Counts only applied or retained membership of the base query. Reading this issues no list request. */
export function useSessionsLibraryCoverage(
    enabled: boolean,
    presentedBaseStates?: Readonly<Record<string, SessionListQueryHomeState | undefined>>,
): SessionsLibraryCoverage {
    const selected = useSessionListMountedHomeIds(useSessionListSelectionState());
    const homeIds = enabled ? selected : NO_HOMES;
    const scopes = useServerCredentialAccountScopeResolutions(homeIds);
    const homes = React.useMemo(() => buildSessionListFilterQueryHomes(
        resolveSessionListViewContextDefaults(SESSIONS_LIBRARY_VIEW, homeIds, 'all').defaults,
        { storage: 'active', includeInactive: true, mountedHomeServerIds: homeIds },
    ), [homeIds]);
    const membership = useStorage(useShallow(state => homes.map(home => state.sessionListQueryMembershipByKey[home.queryKey])));
    return React.useMemo(() => resolveSessionsLibraryCoverage(homes, scopes, membership, presentedBaseStates),
        [homes, membership, presentedBaseStates, scopes]);
}

export function resolveSessionsLibraryCoverage(
    homes: ReturnType<typeof buildSessionListFilterQueryHomes>,
    scopes: ReadonlyMap<string, ServerCredentialAccountScopeResolution>,
    membership: readonly (SessionListQueryMembership | undefined)[],
    presentedBaseStates?: Readonly<Record<string, SessionListQueryHomeState | undefined>>,
): SessionsLibraryCoverage {
    let count = 0;
    let complete = homes.length > 0;
    let hasRead = false;
    let retained = homes.length > 0;
    for (const [index, home] of homes.entries()) {
        const scope = scopes.get(home.serverId);
        if (scope?.kind !== 'bound') {
            complete = false;
            retained = false;
            continue;
        }
        const cached = membership[index];
        const matched = cached?.accountId === scope.scope.accountId && cached.serverId === home.serverId ? cached : undefined;
        const live = presentedBaseStates?.[home.serverId];
        const applied = live?.appliedQueryKey === home.queryKey && live.appliedSourceKind === 'query' ? live : undefined;
        const ids = applied?.addresses.map(address => address.sessionId) ?? matched?.sessionIds;
        if (ids !== undefined) {
            hasRead = true;
            count += new Set(ids).size;
        }
        // A stored member list has no frontier: it can be just the first page.
        const exhausted = isSessionListQueryHomeCoverageComplete({
            state: applied, requestedQueryKey: home.queryKey, query: home.query, acceptRetained: true,
        });
        complete &&= exhausted && applied?.phase === 'ready';
        retained &&= exhausted;
    }
    return { count, coverage: complete ? 'complete' : hasRead ? retained ? 'retained' : 'partial' : 'unknown' };
}
