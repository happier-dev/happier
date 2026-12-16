import * as React from 'react';
import { shallow } from 'zustand/shallow';

import { useSessionListMountedHomeIds, useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import type { ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeResolutions } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { SessionListQueryMembership } from '@/sync/domains/session/listing/sessionListQueryController';
import { useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';

import { buildSessionListFilterQueryHomes, resolveSessionListViewContextDefaults } from '../shell/search/sessionListViewFilters';
import type { SessionsLibraryCoverage } from './sessionsLibraryState';

export const SESSIONS_LIBRARY_VIEW = { kind: 'sessionsLibrary' } as const;
const NO_HOMES: readonly string[] = Object.freeze([]);
const EMPTY_LIBRARY_MEMBERSHIP_SCOPE: StorageSubscriptionScope = Object.freeze({});
const EMPTY_LIBRARY_MEMBERSHIPS: readonly (SessionListQueryMembership | undefined)[] = Object.freeze([]);

/** Counts only applied or retained membership of the base query. Reading this issues no list request. */
export function useSessionsLibraryCoverage(
    enabled: boolean,
): SessionsLibraryCoverage {
    const selected = useSessionListMountedHomeIds(useSessionListSelectionState());
    const homeIds = enabled ? selected : NO_HOMES;
    const scopes = useServerCredentialAccountScopeResolutions(homeIds);
    const homes = React.useMemo(() => buildSessionListFilterQueryHomes(
        resolveSessionListViewContextDefaults(SESSIONS_LIBRARY_VIEW, homeIds, 'all').defaults,
        { storage: 'active', includeInactive: true, mountedHomeServerIds: homeIds },
    ), [homeIds]);
    const membershipScope = React.useMemo<StorageSubscriptionScope>(
        () => (homes.length > 0
            ? { sessionListQueryMembershipByKey: homes.map(home => home.queryKey) }
            : EMPTY_LIBRARY_MEMBERSHIP_SCOPE),
        [homes],
    );
    const selectMembership = React.useCallback(
        (state: StorageState) => (homes.length > 0
            ? homes.map(home => state.sessionListQueryMembershipByKey[home.queryKey])
            : EMPTY_LIBRARY_MEMBERSHIPS),
        [homes],
    );
    const membership = useStorage(selectMembership, membershipScope, shallow);
    return React.useMemo(() => resolveSessionsLibraryCoverage(homes, scopes, membership), [homes, membership, scopes]);
}

export function resolveSessionsLibraryCoverage(
    homes: ReturnType<typeof buildSessionListFilterQueryHomes>,
    scopes: ReadonlyMap<string, ServerCredentialAccountScopeResolution>,
    membership: readonly (SessionListQueryMembership | undefined)[],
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
        if (matched) {
            hasRead = true;
            count += new Set(matched.sessionIds).size;
        }
        complete &&= matched?.coverage === 'complete';
        retained &&= matched?.coverage === 'complete' || matched?.coverage === 'retained';
    }
    return { count, coverage: complete ? 'complete' : hasRead ? retained ? 'retained' : 'partial' : 'unknown' };
}
