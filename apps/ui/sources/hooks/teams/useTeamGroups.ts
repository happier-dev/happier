import * as React from 'react';
import { isTeamHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    teamGroupsQueryKeyV1,
    type TeamGroupMemberV1,
    type TeamGroupV1,
} from '@happier-dev/protocol/teams';

import type { HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { homeDomainFailureFromSnapshotError } from '@/sync/domains/teams/teamSnapshotFailure';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverAccountScopedTeamResourceKey, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import {
    loadMoreTeamGroups,
    observeTeamGroup,
    observeTeamGroups,
    refreshTeamGroup,
    refreshTeamGroups,
} from '@/sync/engine/teams/teamsDirectoryEngine';
import { listTeamGroupMembers } from '@/sync/ops/teams/teamGroupOperations';
import {
    getTeamGroupSnapshot,
    getTeamGroupsSnapshot,
    subscribeTeamsSnapshots,
    teamGroupMemberPages,
} from '@/sync/store/teams/teamsSnapshots';

import { useTeamObservedPagedList } from './useTeamObservedPagedList';
import type { TeamPagedList } from './useTeamPagedList';

export type TeamGroupsRoster = TeamPagedList<TeamGroupV1> & Readonly<{
    /** Retained rows cannot prove absence while their snapshot is stale or refreshing. */
    isCurrent: boolean;
}>;
export type TeamGroupMembersRoster = TeamPagedList<TeamGroupMemberV1>;

const NO_GROUPS: readonly TeamGroupV1[] = Object.freeze([]);

export type TeamGroupDetail = Readonly<{
    group: TeamGroupV1 | null;
    status: 'loading' | 'ready' | 'error';
    isCurrent: boolean;
    error: HomeDomainFailure | null;
    reload: () => Promise<void>;
}>;

/** One exact Group from the canonical AccountChange-aware point projection. */
export function useTeamGroup(params: Readonly<{
    scope: ServerAccountScope | null;
    address: TeamAddress | null;
    groupId: string;
    enabled: boolean;
}>): TeamGroupDetail {
    const serverId = params.scope?.serverId ?? '';
    const accountId = params.scope?.accountId ?? '';
    const addressServerId = params.address?.serverId ?? '';
    const teamId = params.address?.teamId ?? '';
    const { groupId, enabled } = params;
    const active = enabled && serverId !== '' && accountId !== '' && teamId !== '' && serverId === addressServerId && groupId !== '';

    React.useEffect(() => {
        if (!active) return;
        return observeTeamGroup({ serverId, accountId }, { serverId: addressServerId, teamId }, groupId);
    }, [active, serverId, accountId, addressServerId, teamId, groupId]);

    const subscribe = React.useCallback((listener: () => void) =>
        subscribeTeamsSnapshots(listener, {
            scopes: serverId !== '' && accountId !== '' ? [{ serverId, accountId }] : [],
            slices: ['groups'],
        }), [serverId, accountId]);
    const snapshot = React.useSyncExternalStore(
        subscribe,
        () => (active ? getTeamGroupSnapshot({ serverId, accountId }, { serverId: addressServerId, teamId }, groupId) : null),
        () => null,
    );

    const reload = React.useCallback(async () => {
        if (!active) return;
        await refreshTeamGroup({ serverId, accountId }, { serverId: addressServerId, teamId }, groupId);
    }, [active, serverId, accountId, addressServerId, teamId, groupId]);

    return React.useMemo(() => Object.freeze({
        group: snapshot?.data ?? null,
        status: snapshot === null || snapshot.status === 'loading'
            ? 'loading' as const
            : snapshot.status === 'error'
                ? 'error' as const
                : 'ready' as const,
        isCurrent: snapshot?.status === 'ready' && snapshot.stale === false,
        error: snapshot?.error ? homeDomainFailureFromSnapshotError(snapshot.error) : null,
        reload,
    }), [snapshot, reload]);
}

/**
 * One Team's Groups, read from the shared Teams snapshot owner.
 *
 * Groups used to be paged into component-local state, which meant every mounted
 * surface held its own copy, none of them saw the Account-change wake, and none
 * were retired with their credential. They now come from the same scoped
 * snapshot owner as the Team directory and Team detail, so a Group label is
 * available synchronously to any surface that already subscribes once — session
 * rows, Activity, Inbox and notification context — instead of each card opening
 * its own read.
 *
 * `loading_more` is deliberately local: it describes this caller's own
 * in-flight continuation, not a fact about the shared projection.
 */
export function useTeamGroups(params: Readonly<{
    scope: ServerAccountScope | null;
    address: TeamAddress | null;
    archived: 'active' | 'archived';
    enabled: boolean;
}>): TeamGroupsRoster {
    const serverId = params.scope?.serverId ?? '';
    const accountId = params.scope?.accountId ?? '';
    const addressServerId = params.address?.serverId ?? '';
    const teamId = params.address?.teamId ?? '';
    const { archived, enabled } = params;
    const active = enabled && serverId !== '' && accountId !== '' && teamId !== '' && serverId === addressServerId;
    const queryKey = teamId !== '' ? teamGroupsQueryKeyV1({ v: 1, teamId, archived }) : '';

    React.useEffect(() => {
        if (!active) return;
        return observeTeamGroups({ serverId, accountId }, { serverId: addressServerId, teamId }, archived);
    }, [active, serverId, accountId, addressServerId, teamId, archived]);

    const subscribe = React.useCallback((listener: () => void) =>
        subscribeTeamsSnapshots(listener, {
            scopes: serverId !== '' && accountId !== '' ? [{ serverId, accountId }] : [],
            slices: ['groups'],
        }), [serverId, accountId]);
    const snapshot = React.useSyncExternalStore(
        subscribe,
        () => (active ? getTeamGroupsSnapshot({ serverId, accountId }, { serverId: addressServerId, teamId }, queryKey) : null),
        () => null,
    );

    const [loadingMore, setLoadingMore] = React.useState(false);

    const loadMore = React.useCallback(async () => {
        if (!active) return;
        setLoadingMore(true);
        try {
            await loadMoreTeamGroups({ serverId, accountId }, { serverId: addressServerId, teamId }, archived);
        } finally {
            setLoadingMore(false);
        }
    }, [active, serverId, accountId, addressServerId, teamId, archived]);

    const reload = React.useCallback(async () => {
        if (!active) return;
        await refreshTeamGroups({ serverId, accountId }, { serverId: addressServerId, teamId }, archived);
    }, [active, serverId, accountId, addressServerId, teamId, archived]);

    return React.useMemo(() => {
        const rows = snapshot?.data ?? NO_GROUPS;
        const status: TeamGroupsRoster['status'] = loadingMore
            ? 'loading_more'
            : snapshot === null || snapshot.status === 'loading'
                ? 'loading'
                : snapshot.status === 'error'
                    ? 'error'
                    // A refresh over rows already on screen is not a loading
                    // state: the previous Groups stay rendered and are stale.
                    : 'ready';
        return Object.freeze({
            rows,
            status,
            isCurrent: snapshot?.status === 'ready' && snapshot.stale === false,
            error: snapshot?.error ? homeDomainFailureFromSnapshotError(snapshot.error) : null,
            hasMore: (snapshot?.nextCursor ?? null) !== null,
            loadMore,
            reload,
        });
    }, [snapshot, loadingMore, loadMore, reload]);
}

/**
 * One Group's effective roster. The page is over effective rows, so a person
 * contributed by native plus two directories appears exactly once — which is
 * why the Group's own `memberCount` and this list agree.
 *
 * The open Group reads its own sequence. Returning to it presents the last
 * observed range while the pager revalidates it.
 */
export function useTeamGroupMembers(params: Readonly<{
    scope: ServerAccountScope | null;
    address: TeamAddress | null;
    groupId: string;
    enabled: boolean;
}>): TeamGroupMembersRoster {
    const serverId = params.scope?.serverId ?? '';
    const accountId = params.scope?.accountId ?? '';
    const teamId = params.address?.teamId ?? '';
    const { groupId } = params;

    const loadPage = React.useCallback(
        (cursor: string | null, signal: AbortSignal) => listTeamGroupMembers({
            scope: { serverId, accountId },
            address: { serverId, teamId },
            groupId,
            cursor,
            signal,
        }),
        [serverId, accountId, teamId, groupId],
    );

    return useTeamObservedPagedList<TeamGroupMemberV1>({
        scope: params.scope,
        observations: teamGroupMemberPages,
        key: params.scope && params.address
            ? serverAccountScopedTeamResourceKey(params.scope, params.address, 'group-members', groupId)
            : '',
        enabled: params.enabled && serverId !== '' && accountId !== '' && teamId !== '' && groupId !== '',
        loadPage,
        accountChange: { serverId, affects: (event) => isTeamHomeAccountChange(event, teamId) },
    });
}
