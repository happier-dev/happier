import * as React from 'react';
import type { SessionAccessPrincipalSummaryV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1, normalizeTeamNameV1, teamDirectoryQueryKeyV1, teamGroupsQueryKeyV1, type TeamExternalSharingPolicyV1, type TeamMembershipV1, type TeamPolicyV1, type TeamSessionCreationPolicyV1, type TeamSummaryV1, type TeamsListInputV1 } from '@happier-dev/protocol/teams';

import type { SessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import { useTeamGroups } from '@/hooks/teams/useTeamGroups';
import { useLockedTeamGroup } from '@/components/settings/teams/groups/useLockedTeamGroup';
import { teamStandingSummary } from '@/components/settings/teams/teamLabels';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { searchSessionAccessAccountPage } from '@/sync/api/session/sessionAccessApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import {
    loadMoreTeamGroups,
    loadMoreTeamsDirectory,
    observeTeamGroups,
    observeTeamsDirectory,
    refreshTeamGroups,
    refreshTeamsDirectory,
} from '@/sync/engine/teams/teamsDirectoryEngine';
import { getTeamGroupsSnapshot, getTeamsDirectorySnapshot, subscribeTeamsSnapshots, type TeamGroupsSnapshot } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { teamReadFailureLabel } from '@/components/settings/teams/teamMutationPresentation';
import { homeDomainFailureFromSnapshotError } from '@/sync/domains/teams/teamSnapshotFailure';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { useTeamGroupNameProjectionDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { presentTeamSignInOutdated, presentTeamSignInRequired } from '@/components/teams/entry/teamSignInRequirement';
import type { TeamSignInOriginAddress } from '@/components/teams/entry/teamSignInHome';
import { isTeamLegacyCredentialRefusalV1 } from '@happier-dev/protocol/teams';
import { isActionTurnedOffErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
// The workspace's router: a hosted pane (the Session's Share) navigates through its destination owner.
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { presentSessionAccessFailure } from './presentSessionAccessFailure';
import { projectSessionAccessPrincipal } from './projectSessionAccessEditorSnapshot';
import type {
    SessionAccessCandidateRowModel,
    SessionAccessDirectoryKind,
    SessionAccessDirectorySectionModel,
    SessionAccessGrantOperationModel,
    SessionAccessUiError,
} from './sessionAccessEditorTypes';

export type SessionAccessDirectoryTeamContext = Readonly<{
    teamId: string;
    name: string;
    logoUrl?: string;
    sessionCreationPolicy?: TeamSessionCreationPolicyV1;
    externalSharingPolicy?: TeamExternalSharingPolicyV1;
    /** The Team's sign-in rule as its members read it, to name what a refused sign-in needs. */
    authenticationPolicy?: TeamPolicyV1['authenticationPolicy'];
    authenticationQualification?: TeamSummaryV1['authenticationQualification'];
}>;

type DirectoryCandidateRow = SessionAccessCandidateRowModel;

type Page = Readonly<{
    rows: readonly DirectoryCandidateRow[];
    teamContexts?: readonly SessionAccessDirectoryTeamContext[];
    nextCursor: string | null;
    failed: boolean;
    /** The Home's typed answer when the read failed with one. */
    failure?: HomeDomainFailure<string>;
    /** What the Account search says about its failure. */
    issue?: SessionAccessUiError;
    loadingMore?: boolean;
    query?: string;
    scopeKey?: string | null;
}>;

type GroupTeamPage = Readonly<{
    team: SessionAccessDirectoryTeamContext;
    snapshot: TeamGroupsSnapshot | null;
    rows: readonly DirectoryCandidateRow[];
}>;

type GroupDirectoryPage = Readonly<{
    byTeam: Readonly<Record<string, GroupTeamPage>>;
    teamDiscoveryFailed: boolean;
    teamDiscoveryFailure?: HomeDomainFailure<string>;
    loadingMore: boolean;
    revision: number;
}>;

/**
 * One shared idle operation so an untouched candidate keeps its row identity
 * across every re-resolve. Rows are fetched with this value and the current
 * operation is applied on the way out, never frozen into the cached page.
 */
const IDLE_OPERATION: SessionAccessGrantOperationModel = Object.freeze({ kind: 'idle' });
const EMPTY_PAGE: Page = Object.freeze({ rows: [], nextCursor: null, failed: false });
const ACTIVE_TEAMS = { v: 1, scope: 'member', archived: 'active', limit: TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1 } satisfies TeamsListInputV1;
const EMPTY_TEAM_CONTEXTS: readonly SessionAccessDirectoryTeamContext[] = Object.freeze([]);
const ALL_DIRECTORY_KINDS: readonly SessionAccessDirectoryKind[] = Object.freeze(['account', 'team', 'group']);
const EMPTY_GROUP_PAGE: GroupDirectoryPage = Object.freeze({
    byTeam: {},
    teamDiscoveryFailed: false,
    loadingMore: false,
    revision: 0,
});

function hasUnreadGroupSources(
    page: GroupDirectoryPage,
    teams: readonly SessionAccessDirectoryTeamContext[],
): boolean {
    return teams.some((team) => !Object.hasOwn(page.byTeam, team.teamId));
}

function projectActiveTeams(teams: readonly TeamSummaryV1[]): Pick<Page, 'rows' | 'teamContexts'> {
    return {
        rows: teams.map((team) => {
            const principalSummary = { kind: 'team' as const, teamId: team.id, name: team.name };
            const named = projectSessionAccessPrincipal(principalSummary);
            // The Team's logo joins its mark, as the Teams directory draws it.
            const projected = team.logo?.url ? { ...named, avatar: { id: team.id, imageUrl: team.logo.url } } : named;
            const summary = teamStandingSummary(team);
            const principal = summary ? { ...projected, secondaryLabel: summary,
                accessibilityLabel: `${projected.displayName}, ${summary}` } : projected;
            return { principal, principalSummary, addition: { kind: 'allowed' as const }, operation: IDLE_OPERATION };
        }),
        teamContexts: teams.map((team) => ({
            teamId: team.id,
            name: team.name,
            ...(team.logo?.url ? { logoUrl: team.logo.url } : {}),
            sessionCreationPolicy: team.policy.sessionCreationPolicy,
            externalSharingPolicy: team.policy.externalSharingPolicy,
            authenticationPolicy: team.policy.authenticationPolicy,
            authenticationQualification: team.authenticationQualification,
        })),
    };
}

function activeTeamPage(snapshot: ReturnType<typeof getTeamsDirectorySnapshot>, projected?: ReturnType<typeof projectActiveTeams>): Page | undefined {
    if (!snapshot || snapshot.status === 'loading') return undefined;
    return {
        ...(projected ?? (snapshot.data ? projectActiveTeams(snapshot.data) : EMPTY_PAGE)),
        nextCursor: snapshot.nextCursor,
        failed: snapshot.status === 'error',
        ...(snapshot.error ? { failure: homeDomainFailureFromSnapshotError(snapshot.error) } : {}),
    };
}

async function readActiveTeamPage(scope: ServerAccountScope, input: TeamsListInputV1, signal?: AbortSignal): Promise<Page | undefined> {
    const key = teamDirectoryQueryKeyV1(input);
    const snapshot = getTeamsDirectorySnapshot(scope, key);
    if (!snapshot || snapshot.status === 'loading' || snapshot.status === 'refreshing') {
        // Demand may arrive before the view's effect starts observing this exact
        // query. Hold observation while it settles so both readers join one load.
        const release = input.query ? observeTeamsDirectory(scope, input) : undefined;
        try {
            await refreshTeamsDirectory(scope, input, signal);
            return activeTeamPage(getTeamsDirectorySnapshot(scope, key));
        } finally {
            release?.();
        }
    }
    return activeTeamPage(snapshot);
}

function isUnsupportedTeamSearch(page: Page | undefined): boolean {
    return page?.failure?.code === 'invalid_team_input';
}

function matchingTeamNames(rows: readonly DirectoryCandidateRow[], query: string): readonly DirectoryCandidateRow[] {
    const needle = query.toLowerCase();
    return rows.filter(row => row.principal.displayName.toLowerCase().includes(needle));
}

/** Binds one query to the directory engine's snapshots, continuation and retry. */
function usePagedActiveTeams(scope: ServerAccountScope | null, input: TeamsListInputV1) {
    const queryKey = teamDirectoryQueryKeyV1(input);
    const getSnapshot = React.useCallback(() => scope
        ? getTeamsDirectorySnapshot(scope, queryKey)
        : null, [queryKey, scope]);
    const subscribe = React.useCallback((listener: () => void) => scope
        ? subscribeTeamsSnapshots(listener, { scopes: [scope], slices: ['directory'] })
        : () => {}, [scope]);
    const teamSnapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const teamStatus = teamSnapshot?.status;
    const teamObservedAt = teamSnapshot?.lastObservedAt;
    const teamData = teamSnapshot?.data;
    const projectedTeams = React.useMemo(() => teamData ? projectActiveTeams(teamData) : undefined, [teamData]);
    const [continuation, setContinuation] = React.useState<Readonly<{
        scope: ServerAccountScope;
        queryKey: string;
        loading: boolean;
        failedPage?: NonNullable<typeof teamSnapshot>;
    }> | null>(null);
    const localContinuation = continuation?.scope === scope && continuation.queryKey === queryKey ? continuation : null;
    const loadingMoreTeams = localContinuation?.loading ?? false;
    const continuationFailed = teamSnapshot !== null && localContinuation?.failedPage === teamSnapshot;
    const page = React.useMemo(() => {
        const page = activeTeamPage(teamSnapshot, projectedTeams);
        return continuationFailed && page ? { ...page, failed: true } : page;
    }, [continuationFailed, projectedTeams, teamSnapshot]);

    React.useEffect(() => {
        if (scope) return observeTeamsDirectory(scope, input);
    }, [input, scope]);

    const read = React.useCallback(async (retry = false): Promise<Page | undefined> => {
        if (!scope) return undefined;
        const previous = getSnapshot();
        if (retry && previous?.status === 'error' && !previous.nextCursor) {
            await refreshTeamsDirectory(scope, input);
            return activeTeamPage(getSnapshot());
        }
        return await readActiveTeamPage(scope, input);
    }, [getSnapshot, input, scope]);

    const loadMore = React.useCallback(async (): Promise<Page | undefined> => {
        if (!scope) return undefined;
        const loading = { scope, queryKey, loading: true };
        setContinuation(loading);
        let failedPage: NonNullable<ReturnType<typeof getSnapshot>> | undefined;
        try {
            await loadMoreTeamsDirectory(scope, input);
            return activeTeamPage(getSnapshot());
        } catch (error) {
            failedPage = getSnapshot() ?? undefined;
            throw error;
        } finally {
            setContinuation((current) => current === loading ? (failedPage ? {
                scope, queryKey, loading: false, failedPage,
            } : null) : current);
        }
    }, [getSnapshot, input, queryKey, scope]);
    const retry = React.useCallback(() => {
        if (page?.nextCursor) void loadMore().catch(() => {});
        else if (scope) void refreshTeamsDirectory(scope, input).catch(() => {});
    }, [input, loadMore, page?.nextCursor, scope]);
    return React.useMemo(() => ({
        page, read, loadMore, retry, loadingMore: loadingMoreTeams, status: teamStatus, observedAt: teamObservedAt,
    }), [page, read, loadMore, retry, loadingMoreTeams, teamStatus, teamObservedAt]);
}

/**
 * A Team or Group directory read the Home refused or could not answer, in the Team read
 * presenter's words. Retry is offered only when asking again can succeed. A read that simply failed names
 * what could not be loaded (the Teams, or their Groups); a released 0.2 sign-in carries its one way forward.
 */
function teamDirectoryError(
    failure: HomeDomainFailure<string> | null | undefined,
    subject: 'team' | 'group',
    navigate: (href: string) => void,
): SessionAccessUiError {
    const unloaded = { code: failure?.code ?? 'session_access_directory_failed', retryable: failure?.retryable ?? true,
        message: t(subject === 'team' ? 'teams.errors.teamsLoadFailed' : 'teams.errors.groupsLoadFailed') };
    if (!failure) return unloaded;
    if (isTeamLegacyCredentialRefusalV1(failure.code, failure.details)) {
        return presentTeamSignInOutdated({ code: failure.code ?? 'team_forbidden', navigate });
    }
    if ((failure.kind === 'unknown' || failure.kind === 'invalid') && !isActionTurnedOffErrorCode(failure.code)) return unloaded;
    return { code: failure.code ?? 'session_access_directory_failed', message: teamReadFailureLabel(failure), retryable: failure.retryable };
}

/** A Team that refused its Groups because this sign-in does not meet its rule: that Team's row says it. */
function isTeamSignInRefusal(source: GroupTeamPage): boolean {
    return source.snapshot?.error?.code === 'team_authentication_required';
}

function hasPendingGroupPage(source: GroupTeamPage): boolean {
    return !isTeamSignInRefusal(source) && (source.snapshot?.data == null || source.snapshot.nextCursor !== null);
}

function readGroupSource(scope: ServerAccountScope, source: GroupTeamPage): GroupTeamPage {
    const { team } = source;
    const address = { serverId: scope.serverId, teamId: team.teamId };
    const snapshot = getTeamGroupsSnapshot(scope, address, teamGroupsQueryKeyV1({ v: 1, teamId: team.teamId, archived: 'active' }));
    if (snapshot === source.snapshot) return source;
    const rows = snapshot?.data === source.snapshot?.data ? source.rows : (snapshot?.data ?? []).map((group) => {
        const principalSummary = {
            kind: 'group' as const, teamId: group.teamId, groupId: group.id, name: group.name, teamName: team.name,
        };
        return {
            principal: projectSessionAccessPrincipal(principalSummary),
            principalSummary,
            teamGroup: { teamId: group.teamId, teamGroupId: group.id },
            addition: { kind: 'allowed' as const },
            operation: IDLE_OPERATION,
        };
    });
    return { team, snapshot, rows };
}

function groupRows(page: GroupDirectoryPage): readonly DirectoryCandidateRow[] {
    return Object.values(page.byTeam).flatMap((source) => source.rows);
}

/**
 * One Team membership as a candidate row.
 *
 * Suspended memberships remain visible in administration history, but they are
 * not current collaboration principals and cannot be assigned new credential
 * access or External API keys — so the same status rule applies to the roster
 * page and to a lookup the Home answered.
 */
function teamMemberRows(
    memberships: readonly TeamMembershipV1[],
    viewer: Parameters<typeof projectSessionAccessPrincipal>[1],
): readonly DirectoryCandidateRow[] {
    return memberships
        .filter((membership) => membership.status === 'active')
        .map((membership) => {
            const principalSummary: SessionAccessPrincipalSummaryV1 = {
                kind: 'account', accountId: membership.accountId,
                name: membership.account.name,
                username: membership.account.username,
                firstName: membership.account.firstName,
                lastName: membership.account.lastName,
                avatarUrl: membership.account.avatarUrl,
            };
            return {
                principalSummary,
                principal: projectSessionAccessPrincipal(principalSummary, viewer),
                teamMembership: { teamId: membership.teamId, teamMembershipId: membership.id, accountId: membership.accountId },
                addition: { kind: 'allowed' as const }, operation: IDLE_OPERATION,
            };
        });
}

/** A refused Team's row carries its reason and sign-in step in place of Add; every other row keeps its identity. */
function withTeamSignInRefusals(
    rows: readonly DirectoryCandidateRow[],
    refusals: ReadonlyMap<string, SessionAccessUiError>,
): readonly DirectoryCandidateRow[] {
    if (refusals.size === 0) return rows;
    return rows.map((row) => {
        const ref = row.principal.ref;
        const reason = ref.kind === 'team' ? refusals.get(ref.teamId) : undefined;
        return reason ? { ...row, addition: { kind: 'blocked' as const, reason } } : row;
    });
}

function narrow(rows: readonly SessionAccessCandidateRowModel[], query: string): readonly SessionAccessCandidateRowModel[] {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return rows;
    return rows.filter((row) => [row.principal.displayName, row.principal.secondaryLabel]
        .some((value) => value?.toLocaleLowerCase().includes(needle)));
}

export type SessionAccessDirectory = Readonly<{
    sections: readonly SessionAccessDirectorySectionModel[];
    teamContexts: readonly SessionAccessDirectoryTeamContext[];
    activeTeamContexts: readonly SessionAccessDirectoryTeamContext[];
    teamDirectoryStatus: 'loading' | 'ready' | 'error';
    teamDirectoryComplete: boolean;
    accountSearchPage?: Pick<Page, 'query' | 'rows' | 'nextCursor' | 'failed' | 'loadingMore'>;
    loadMore: (kind: SessionAccessDirectoryKind) => void;
    retry: (kind: SessionAccessDirectoryKind) => void;
}>;

/**
 * The heterogeneous candidate presentation the access editor renders, composed
 * from the independently owned directory sources.
 *
 * Each kind keeps its own owner, ranking, cursor and failure. Every lookup for a
 * person is the Home's: Accounts through the collaboration-eligible projection of
 * the Account name/username directory, and Team members through the roster's own
 * bounded `teams.members.list` query, so one matcher decides who matches and a
 * member on an unread page is found exactly like one on the first. Team names
 * use the same Home-owned paging pattern. Groups narrow the loaded pages from
 * their separate Team-scoped directories. No cursor is
 * merged, nothing is re-ranked across kinds, and identity is always the
 * kind-qualified subject reference — never a display name.
 *
 * Groups have no Home-wide directory operation, so Group discovery composes the
 * complete member-Team directory with each Team's independently paged Group
 * directory. Existing grant/context Teams seed display names but never bound the
 * candidate set: a Group can be selected before its Team has a Session grant.
 */
export function useSessionAccessDirectory(input: Readonly<{
    scope: ServerAccountScope | null;
    sessionId?: string;
    availability: SessionCollaborationAvailability;
    contextTeams: readonly SessionAccessDirectoryTeamContext[];
    operations: Readonly<Record<string, SessionAccessGrantOperationModel>>;
    /** Bumped by the owner to force a re-resolve after a mutation or retry. */
    revision: number;
    enabled: boolean;
    teamAddress?: TeamAddress;
    principalKinds?: readonly SessionAccessDirectoryKind[];
    teamSignInOrigin?: TeamSignInOriginAddress;
}>): SessionAccessDirectory {
    const { availability, operations, revision, scope, sessionId, teamSignInOrigin } = input;
    const enabled = input.enabled && scope !== null;
    const viewerProfile = useShareViewerProfile(scope);
    const viewer = React.useMemo(() => ({ accountId: scope?.accountId, profile: viewerProfile }), [scope?.accountId, viewerProfile]);
    const viewerPresentationKey = JSON.stringify(viewerProfile);
    const scopeKey = scope ? `${scope.serverId} ${scope.accountId} ${availability} ${sessionId ?? 'draft'}` : null;
    const contextTeams = input.contextTeams;
    const teamAddress = input.teamAddress ?? null;
    const principalKinds = input.principalKinds ?? ALL_DIRECTORY_KINDS;
    const allowsAccounts = principalKinds.includes('account');
    const allowsTeams = principalKinds.includes('team');
    const allowsGroups = principalKinds.includes('group');
    // The lookup the person is typing IS the roster's sequence identity: the Home answers it,
    // and its cursor continues that answer. Holding the query anywhere else would give the
    // section two pagers — one describing the matches, one paging the unqueried roster.
    const [teamMemberQuery, setTeamMemberQuery] = React.useState('');
    const [teamLookup, setTeamLookup] = React.useState({ scopeKey, query: '' });
    const teamQuery = teamLookup.scopeKey === scopeKey ? teamLookup.query : '';
    const teamMembers = useTeamMembersRoster({ scope, address: teamAddress, filter: 'all', query: teamMemberQuery, enabled: enabled && teamAddress !== null && allowsAccounts });
    const teamGroups = useTeamGroups({ scope, address: teamAddress, archived: 'active', enabled: enabled && teamAddress !== null && allowsGroups });
    const contextTeamKey = contextTeams.map((team) => team.teamId).sort().join(',');
    const [pages, setPages] = React.useState<Readonly<Record<string, Page>>>({});
    const [groupPage, setGroupPage] = React.useState<GroupDirectoryPage | null>(null);
    const groupLabelInputs = React.useMemo(() => [
        ...teamGroups.rows.map((group) => ({ id: group.id, name: group.name })),
        ...groupRows(groupPage ?? EMPTY_GROUP_PAGE).flatMap((row) =>
            row.principalSummary?.kind === 'group'
                ? [{ id: row.principalSummary.groupId, name: row.principalSummary.name }]
                : []),
    ], [groupPage, teamGroups.rows]);
    const openedGroupNames = useTeamGroupNameProjectionDisplayNames({ scope, groups: groupLabelInputs });
    const lockedGroup = useLockedTeamGroup(scope, groupLabelInputs);
    // A name this Account can't read says so before it is chosen, as the chosen row does.
    const openedGroupDisplayNames = React.useMemo(() => new Map(groupLabelInputs.map((group) =>
        [group.id, openedGroupNames.get(group.id) ?? lockedGroup(group)?.title ?? null])), [groupLabelInputs, lockedGroup, openedGroupNames]);
    const groupDisplayNamesKey = React.useMemo(() => groupLabelInputs
        .map((group) => `${group.id}:${openedGroupDisplayNames.get(group.id) ?? ''}`)
        .join('\u0001'), [groupLabelInputs, openedGroupDisplayNames]);
    const currentScope = React.useRef(scopeKey);
    currentScope.current = scopeKey;
    const pagesRef = React.useRef(pages);
    pagesRef.current = pages;
    const groupPageRef = React.useRef(groupPage);
    const groupRequest = React.useRef<Readonly<{ promise: Promise<GroupDirectoryPage>; legacyOnly: boolean }> | null>(null);
    const contextTeamsRef = React.useRef(contextTeams);
    contextTeamsRef.current = contextTeams;
    const directoryLifetime = React.useMemo(() => ({
        controller: new AbortController(),
        groups: new Map<string, () => void>(),
    }), [scopeKey, enabled]);

    React.useEffect(() => {
        if (directoryLifetime.controller.signal.aborted) directoryLifetime.controller = new AbortController();
        const controller = directoryLifetime.controller;
        return () => {
            controller.abort();
            for (const release of directoryLifetime.groups.values()) release();
            directoryLifetime.groups.clear();
        };
    }, [directoryLifetime]);

    React.useEffect(() => {
        groupRequest.current = null;
        groupPageRef.current = null;
        setPages({});
        setGroupPage(null);
        setTeamMemberQuery('');
    }, [scopeKey]);

    const operation = React.useCallback(
        (key: string): SessionAccessGrantOperationModel => operations[key] ?? IDLE_OPERATION,
        [operations],
    );

    // Read at press time: navigation is not an input of the projected rows.
    const router = useRouter();
    const routerRef = React.useRef(router);
    routerRef.current = router;
    const serverId = scope?.serverId ?? null;
    const navigateTo = React.useCallback((href: string) => routerRef.current.push(href as Href), []);
    /**
     * Each Team row presents its own sign-in decision. An older Home reports
     * the sign-in refusal through that Team's Groups read.
     */
    const teamSignInRefusals = React.useCallback((
        teams: readonly SessionAccessDirectoryTeamContext[],
        groups: GroupDirectoryPage | null,
    ): ReadonlyMap<string, SessionAccessUiError> => {
        const refusals = new Map<string, SessionAccessUiError>();
        if (!serverId) return refusals;
        for (const team of teams) {
            const qualification = team.authenticationQualification;
            const source = groups?.byTeam[team.teamId];
            const code = qualification
                ? qualification.ok ? null : qualification.error
                : source && isTeamSignInRefusal(source) ? 'team_authentication_required' : null;
            if (!code) continue;
            refusals.set(team.teamId, code === 'team_authentication_required' ? presentTeamSignInRequired({
                code, teamId: team.teamId, serverId,
                accepted: team.authenticationPolicy?.accepted ?? [],
                origin: teamSignInOrigin,
                navigate: navigateTo,
            }) : {
                code,
                retryable: false,
                message: teamReadFailureLabel({ kind: 'unknown', code, retryable: false }),
            });
        }
        return refusals;
    }, [navigateTo, serverId, teamSignInOrigin]);

    /**
     * A live add is dispatched by subject before any grant row exists, so the
     * candidate row is the only place its pending, failed, or settled state can
     * appear. Rows are republished from the retained page with the current
     * operation instead of refetching, and an unaffected row is returned by
     * identity so the list does not rebuild it.
     */
    const applyOperations = React.useCallback((
        rows: readonly DirectoryCandidateRow[],
    ): readonly SessionAccessCandidateRowModel[] => {
        let changed = false;
        const next = rows.map((row) => {
            const current = operation(row.principal.key);
            // A loaded directory page remains its Home's answer. The viewer's own display fields
            // can refresh locally without querying or borrowing the focused Home's Profile.
            const summary = row.principalSummary;
            const principal = summary?.kind === 'group'
                ? projectSessionAccessPrincipal(summary, viewer, openedGroupDisplayNames.get(summary.groupId))
                : summary?.kind === 'account' && summary.accountId === scope?.accountId
                    ? projectSessionAccessPrincipal(summary, viewer)
                    : row.principal;
            const samePrincipal = principal.displayName === row.principal.displayName
                && principal.secondaryLabel === row.principal.secondaryLabel
                && principal.accessibilityLabel === row.principal.accessibilityLabel
                && principal.avatar?.imageUrl === row.principal.avatar?.imageUrl;
            if (row.operation === current && samePrincipal) return row;
            changed = true;
            return { ...row, principal: samePrincipal ? row.principal : principal, operation: current };
        });
        return changed ? next : rows;
    }, [openedGroupDisplayNames, operation, scope?.accountId, viewer, viewerProfile]);

    /**
     * Only non-idle operations enter the section resolver keys, so an editor with
     * nothing in flight keeps one stable key and the list's dynamic-section cache
     * is never invalidated by an unrelated render.
     */
    const operationsKey = React.useMemo(() => Object.entries(operations)
        .filter(([, value]) => value.kind !== 'idle')
        .map(([key, value]) => `${key}=${value.kind}${value.kind === 'error' ? `:${value.error.code}` : ''}`)
        .sort()
        .join(','), [operations]);

    const activeTeamScope = React.useMemo(() => {
        if (!enabled || (!allowsTeams && !allowsGroups) || teamAddress || availability !== 'available' || !scope) return null;
        return { serverId: scope.serverId, accountId: scope.accountId };
    }, [allowsGroups, allowsTeams, availability, enabled, scope?.accountId, scope?.serverId, teamAddress]);
    const teamInventory = usePagedActiveTeams(activeTeamScope, ACTIVE_TEAMS);
    const { page: sharedTeamPage, read: readTeamPage, loadMore: continueTeams } = teamInventory;
    const searchInput = React.useMemo(() => ({ ...ACTIVE_TEAMS, query: teamQuery }), [teamQuery]);
    const search = usePagedActiveTeams(teamQuery && allowsTeams ? activeTeamScope : null, searchInput);
    // Earlier strict 0.3 readers reject the optional field. Browse the already
    // observed member directory, using its cursor until its full answer is known.
    const usesInventory = !teamQuery || isUnsupportedTeamSearch(search.page);
    const teamSource = usesInventory ? teamInventory : search;

    const publishGroupPage = React.useCallback((page: GroupDirectoryPage) => {
        groupPageRef.current = page;
        setGroupPage(page);
    }, []);

    const observeGroupSource = React.useCallback((teamId: string) => {
        if (!activeTeamScope || directoryLifetime.controller.signal.aborted || directoryLifetime.groups.has(teamId)) return;
        directoryLifetime.groups.set(teamId, observeTeamGroups(activeTeamScope, {
            serverId: activeTeamScope.serverId, teamId,
        }, 'active'));
    }, [activeTeamScope, directoryLifetime]);

    React.useEffect(() => {
        if (!activeTeamScope || !allowsGroups) return;
        const reconcile = () => {
            const page = groupPageRef.current;
            if (!page || directoryLifetime.controller.signal.aborted) return;
            let byTeam: Record<string, GroupTeamPage> | undefined;
            for (const [teamId, source] of Object.entries(page.byTeam)) {
                const current = readGroupSource(activeTeamScope, source);
                if (current.rows === source.rows && current.snapshot?.nextCursor === source.snapshot?.nextCursor
                    && current.snapshot?.error === source.snapshot?.error) continue;
                byTeam ??= { ...page.byTeam };
                byTeam[teamId] = current;
            }
            if (byTeam) publishGroupPage({ ...page, byTeam, revision: page.revision + 1 });
        };
        const release = subscribeTeamsSnapshots(reconcile, { scopes: [activeTeamScope], slices: ['groups'] });
        for (const teamId of Object.keys(groupPageRef.current?.byTeam ?? {})) observeGroupSource(teamId);
        reconcile();
        return release;
    }, [activeTeamScope, allowsGroups, directoryLifetime, observeGroupSource, publishGroupPage]);

    const advanceGroups = React.useCallback(function advanceGroups(
        mode: 'initial' | 'more' | 'retry',
        legacyPage?: Pick<Page, 'teamContexts' | 'nextCursor'>,
    ): Promise<GroupDirectoryPage> {
        const active = groupRequest.current;
        const signal = directoryLifetime.controller.signal;
        if (active) {
            if (!legacyPage && active.legacyOnly) {
                return active.promise.then(page => signal.aborted ? page : advanceGroups(mode));
            }
            return active.promise;
        }
        const request = (async () => {
            let teamPage: Page | undefined;
            let teamDiscoveryFailed = false;
            let teamDiscoveryFailure: HomeDomainFailure<string> | undefined;
            try {
                teamPage = legacyPage ? { ...legacyPage, failed: false, rows: [] } : await readTeamPage(mode === 'retry');
                teamDiscoveryFailed = teamPage?.failed ?? false;
                teamDiscoveryFailure = teamPage?.failure;
            } catch {
                teamDiscoveryFailed = true;
            }
            const base = groupPageRef.current ?? EMPTY_GROUP_PAGE;
            const teams = new Map(legacyPage ? [] : contextTeamsRef.current.map((team) => [team.teamId, team]));
            for (const team of teamPage?.teamContexts ?? []) {
                if (!legacyPage || team.authenticationQualification === undefined) teams.set(team.teamId, team);
            }
            const byTeam = { ...base.byTeam };
            for (const team of teams.values()) {
                if (!byTeam[team.teamId]) {
                    byTeam[team.teamId] = { team, snapshot: null, rows: [] };
                }
            }

            let sources = Object.values(byTeam).filter((source) => {
                if (mode === 'initial') return !Object.hasOwn(base.byTeam, source.team.teamId);
                if (mode === 'retry') return source.snapshot?.error != null || source.snapshot?.data == null;
                return hasPendingGroupPage(source);
            });

            // A Group continuation advances one bounded Team-directory page
            // only after all currently known Group sources have had a chance
            // to advance. It never drains either directory eagerly.
            if (sources.length === 0 && teamPage?.nextCursor && (mode === 'more' || (mode === 'retry' && teamDiscoveryFailed))) {
                try {
                    const nextTeams = await continueTeams();
                    for (const team of nextTeams?.teamContexts ?? []) {
                        if (!byTeam[team.teamId]) byTeam[team.teamId] = {
                            team, snapshot: null, rows: [],
                        };
                    }
                    teamDiscoveryFailed = nextTeams?.failed ?? false;
                    teamDiscoveryFailure = nextTeams?.failure;
                    sources = Object.values(byTeam).filter((source) => source.snapshot?.data == null && hasPendingGroupPage(source));
                } catch {
                    teamDiscoveryFailed = true;
                }
            }

            if (activeTeamScope && !signal.aborted) {
                await Promise.all(sources.map(async (source) => {
                    const { teamId } = source.team;
                    const address = { serverId: activeTeamScope.serverId, teamId };
                    observeGroupSource(teamId);
                    const { snapshot } = readGroupSource(activeTeamScope, source);
                    if (mode !== 'initial' && snapshot?.nextCursor && source.snapshot?.data != null) {
                        await loadMoreTeamGroups(activeTeamScope, address, 'active');
                    } else if (mode === 'retry' || !snapshot || snapshot.status === 'loading' || snapshot.status === 'refreshing') {
                        await refreshTeamGroups(activeTeamScope, address, 'active', signal);
                    }
                }));
                // A wake can replace any Team's answer while another Team is still loading.
                for (const [teamId, source] of Object.entries(byTeam)) {
                    byTeam[teamId] = readGroupSource(activeTeamScope, source);
                }
            }
            return {
                byTeam,
                teamDiscoveryFailed,
                ...(teamDiscoveryFailure ? { teamDiscoveryFailure } : {}),
                loadingMore: false,
                revision: (groupPageRef.current ?? base).revision + 1,
            };
        })().then(page => {
            if (!signal.aborted && currentScope.current === scopeKey) {
                publishGroupPage(page);
            }
            return page;
        });
        groupRequest.current = { promise: request, legacyOnly: legacyPage !== undefined };
        void request.then(() => {
            if (groupRequest.current?.promise === request) groupRequest.current = null;
        }, () => {
            if (groupRequest.current?.promise === request) groupRequest.current = null;
        });
        return request;
    }, [activeTeamScope, continueTeams, directoryLifetime, observeGroupSource, publishGroupPage, readTeamPage, scopeKey]);

    const resolveAccount = React.useCallback(async (
        query: string,
        signal: AbortSignal,
        reportIncomplete?: () => void,
    ): Promise<readonly SessionAccessCandidateRowModel[]> => {
        if (!scope) return [];
        const existing = pagesRef.current.account;
        // Keep the accumulated results when Retry can continue from their cursor.
        if (existing?.scopeKey === scopeKey && existing.query === query && (!existing.failed || existing.nextCursor)) {
            if (existing.failed || existing.nextCursor !== null) reportIncomplete?.();
            return applyOperations(existing.rows);
        }
        try {
            const page = await searchSessionAccessAccountPage({
                scope,
                availability,
                query,
                signal,
                isCurrent: () => currentScope.current === scopeKey,
            });
            if (currentScope.current !== scopeKey || signal.aborted) return [];
            const next: Page = {
                rows: page.rows.map((principal) => ({
                    principal: projectSessionAccessPrincipal(principal, viewer),
                    principalSummary: principal,
                    addition: { kind: 'allowed' as const },
                    operation: IDLE_OPERATION,
                })),
                nextCursor: page.nextCursor,
                failed: false,
                query,
                scopeKey,
            };
            setPages((current) => ({ ...current, account: next }));
            if (next.nextCursor !== null) reportIncomplete?.();
            return applyOperations(next.rows);
        } catch (error) {
            if (currentScope.current === scopeKey && !signal.aborted) {
                setPages((current) => ({ ...current, account: { ...EMPTY_PAGE, query, scopeKey, failed: true, issue: presentSessionAccessFailure(error) } }));
                // The section carries the failure and its Retry; the results only say they are incomplete.
                if (reportIncomplete) {
                    reportIncomplete();
                    return [];
                }
            }
            throw error;
        }
    }, [applyOperations, availability, scope, scopeKey, sessionId, viewer]);

    /**
     * Looking a Team member up asks the Home, exactly as the roster screen does,
     * so a member on an unread page is found and this editor never becomes a
     * second matcher for the same question.
     *
     * The lookup is published to the roster rather than fetched here: that owner
     * already fences superseded answers and binds its cursor to the query, so
     * "Load more" continues the matches the person is looking at instead of the
     * unqueried roster, and the section's `hasMore` describes that same sequence.
     */
    const resolveTeamMember = React.useCallback(async (
        rosterRows: readonly SessionAccessCandidateRowModel[],
        query: string,
    ): Promise<readonly SessionAccessCandidateRowModel[]> => {
        const search = query.trim();
        setTeamMemberQuery((current) => (current === search ? current : search));
        return applyOperations(rosterRows);
    }, [applyOperations]);

    /**
     * The Group directory's answer, which the Team rows wait for where Groups are offered: a Team that refuses its
     * Groups for this sign-in says so on its row from the row's first paint, instead of offering an Add that fails.
     */
    const resolveGroupAnswer = React.useCallback(async (): Promise<GroupDirectoryPage | null> => {
        if (!allowsGroups || teamAddress) return null;
        const existing = groupPageRef.current;
        if (existing && !hasUnreadGroupSources(existing, [
            ...contextTeamsRef.current, ...(sharedTeamPage?.teamContexts ?? []),
        ])) return existing;
        const page = await advanceGroups('initial');
        if (currentScope.current !== scopeKey) return null;
        return page;
    }, [advanceGroups, allowsGroups, scopeKey, sharedTeamPage?.teamContexts, teamAddress]);

    /**
     * Only rows from older Homes need a Groups read for sign-in evidence.
     * Retain those answers for the Groups section's own paging and retry.
     */
    const resolveTeamRefusals = React.useCallback(async (
        page: Pick<Page, 'teamContexts' | 'nextCursor'>,
    ): Promise<ReadonlyMap<string, SessionAccessUiError>> => {
        const teams = page.teamContexts ?? EMPTY_TEAM_CONTEXTS;
        let groups = groupPageRef.current;
        if (allowsGroups && !teamAddress && teams.some(team =>
            team.authenticationQualification === undefined && !Object.hasOwn((groups ?? EMPTY_GROUP_PAGE).byTeam, team.teamId))) {
            groups = await advanceGroups('initial', page).catch(() => groups);
        }
        return teamSignInRefusals(teams, groups);
    }, [advanceGroups, allowsGroups, teamAddress, teamSignInRefusals]);

    const resolveGroups = React.useCallback(async (
        query: string,
    ): Promise<readonly SessionAccessCandidateRowModel[]> => {
        const page = await resolveGroupAnswer();
        if (!page || currentScope.current !== scopeKey) return [];
        // The loaded page holds the names as the Home sent them; a sealed one is matched by the name opened since.
        return narrow(applyOperations(groupRows(page)), query);
    }, [applyOperations, resolveGroupAnswer, scopeKey]);

    const resolveTeams = React.useCallback(async (
        query: string,
        signal: AbortSignal,
        reportIncomplete?: () => void,
    ): Promise<readonly SessionAccessCandidateRowModel[]> => {
        const name = normalizeTeamNameV1(query);
        if (!activeTeamScope || signal.aborted || currentScope.current !== scopeKey) {
            reportIncomplete?.();
            return [];
        }
        setTeamLookup(current => current.scopeKey === scopeKey && current.query === name ? current : { scopeKey, query: name });
        const read = async (input: TeamsListInputV1) => {
            try { return await readActiveTeamPage(activeTeamScope, input, signal); }
            catch { return undefined; }
        };
        let page = await read(name ? { ...ACTIVE_TEAMS, query: name } : ACTIVE_TEAMS);
        const useInventory = !!name && isUnsupportedTeamSearch(page);
        if (useInventory) page = await read(ACTIVE_TEAMS);

        if (!page || page.failed || page.nextCursor !== null) reportIncomplete?.();
        if (!page || signal.aborted || currentScope.current !== scopeKey) {
            reportIncomplete?.();
            return [];
        }
        const refusals = await resolveTeamRefusals(page);
        if (signal.aborted || currentScope.current !== scopeKey) {
            reportIncomplete?.();
            return [];
        }
        const rows = useInventory ? matchingTeamNames(page.rows, name) : page.rows;
        return applyOperations(withTeamSignInRefusals(rows, refusals));
    }, [activeTeamScope, applyOperations, resolveTeamRefusals, scopeKey]);

    const loadMore = React.useCallback((kind: SessionAccessDirectoryKind) => {
        if (!scope) return;
        if (teamAddress) {
            if (kind === 'account') void teamMembers.loadMore();
            if (kind === 'group') void teamGroups.loadMore();
            return;
        }
        if (kind === 'account') {
            const existing = pagesRef.current.account;
            if (!existing?.nextCursor || existing.loadingMore || existing.query === undefined) return;
            setPages((current) => ({ ...current, account: { ...(current.account ?? existing), loadingMore: true, failed: false } }));
            void (async () => {
                try {
                    const page = await searchSessionAccessAccountPage({
                        scope,
                        availability,
                        query: existing.query!,
                        cursor: existing.nextCursor,
                        isCurrent: () => currentScope.current === scopeKey,
                    });
                    if (currentScope.current !== scopeKey) return;
                    setPages((current) => {
                        const previous = current.account ?? existing;
                        if (previous.query !== existing.query) return current;
                        const seen = new Set(previous.rows.map((row) => row.principal.key));
                        const rows = page.rows.map((principal) => ({
                            principal: projectSessionAccessPrincipal(principal, viewer),
                            principalSummary: principal,
                            addition: { kind: 'allowed' as const },
                            operation: IDLE_OPERATION,
                        }));
                        return { ...current, account: {
                            ...previous,
                            rows: [...previous.rows, ...rows.filter((row) => !seen.has(row.principal.key))],
                            nextCursor: page.nextCursor,
                            loadingMore: false,
                            failed: false,
                        } };
                    });
                } catch (error) {
                    if (currentScope.current !== scopeKey) return;
                    setPages((current) => current.account?.query !== existing.query ? current : ({ ...current, account: {
                        ...current.account, loadingMore: false, failed: true, issue: presentSessionAccessFailure(error),
                    } }));
                }
            })();
            return;
        }
        if (kind === 'group') {
            const existing = groupPageRef.current;
            if (existing?.loadingMore) return;
            if (existing) publishGroupPage({ ...existing, loadingMore: true });
            void advanceGroups('more').catch(() => {});
            return;
        }
        if (!teamSource.page?.nextCursor || teamSource.loadingMore) return;
        void teamSource.loadMore().catch(() => {});
    }, [advanceGroups, availability, publishGroupPage, scope, scopeKey, teamAddress, teamGroups, teamMembers, teamSource, viewer]);

    const retry = React.useCallback((kind: SessionAccessDirectoryKind) => {
        if (teamAddress) {
            if (kind === 'account') void teamMembers.reload();
            if (kind === 'group') void teamGroups.reload();
            return;
        }
        if (kind === 'account') {
            const existing = pagesRef.current.account;
            if (!existing) return;
            if (existing.nextCursor) {
                loadMore('account');
                return;
            }
            setPages((current) => {
                const next = { ...current };
                delete next.account;
                return next;
            });
            return;
        }
        if (kind === 'group') {
            const existing = groupPageRef.current;
            if (existing?.loadingMore) return;
            if (existing) publishGroupPage({ ...existing, loadingMore: true });
            void advanceGroups('retry').catch(() => {});
            return;
        }
        teamSource.retry();
    }, [advanceGroups, loadMore, publishGroupPage, teamAddress, teamGroups, teamMembers, teamSource]);

    const listedTeams = sharedTeamPage?.teamContexts ?? EMPTY_TEAM_CONTEXTS;
    const searchTeams = search.page?.teamContexts ?? EMPTY_TEAM_CONTEXTS;
    const displayedTeams = usesInventory ? listedTeams : searchTeams;
    const teamRefusals = React.useMemo(() => teamSignInRefusals(displayedTeams, groupPage), [displayedTeams, groupPage, teamSignInRefusals]);
    const sections = React.useMemo(() => {
        if (!enabled) return [];
        const accountPage = pages.account ?? EMPTY_PAGE;
        if (teamAddress) {
            const accountRows = teamMemberRows(teamMembers.rows, viewer);
            const groupCandidateRows: readonly SessionAccessCandidateRowModel[] = teamGroups.rows.map((group) => {
                const principalSummary = {
                    kind: 'group' as const, teamId: group.teamId, groupId: group.id, name: group.name,
                    teamName: contextTeams.find((team) => team.teamId === group.teamId)?.name ?? '',
                };
                return {
                    principalSummary,
                    principal: projectSessionAccessPrincipal(principalSummary, viewer, openedGroupDisplayNames.get(group.id)),
                    teamGroup: { teamId: group.teamId, teamGroupId: group.id },
                    addition: { kind: 'allowed' as const }, operation: IDLE_OPERATION,
                };
            });
            const scoped: SessionAccessDirectorySectionModel[] = [{
                kind: 'account' as const, title: t('session.access.people'), candidates: accountRows,
                status: teamMembers.status === 'error' ? 'error' as const : teamMembers.status === 'loading' ? 'loading' as const : teamMembers.status === 'loading_more' ? 'refreshing' as const : 'idle' as const,
                ...(teamMembers.status === 'error' ? { error: teamDirectoryError(teamMembers.error, 'team', navigateTo) } : {}),
                cursor: teamMembers.hasMore ? `team-members:${teamMemberQuery}:${teamMembers.rows.length}` : null,
                hasMore: teamMembers.hasMore, loadingMore: teamMembers.status === 'loading_more',
                resolverKey: `${scopeKey}:team-members:${revision}:${teamMemberQuery}:${teamMembers.rows.length}:${teamMembers.status}:${operationsKey}:${viewerPresentationKey}`,
                resolveCandidates: (query: string) => resolveTeamMember(accountRows, query),
            }, {
                kind: 'group' as const, title: t('session.access.groups'), candidates: groupCandidateRows,
                resolved: teamGroups.status === 'ready',
                status: teamGroups.status === 'error' ? 'error' as const : teamGroups.status === 'loading' ? 'loading' as const : teamGroups.status === 'loading_more' ? 'refreshing' as const : 'idle' as const,
                ...(teamGroups.status === 'error' ? { error: teamDirectoryError(teamGroups.error, 'group', navigateTo) } : {}),
                cursor: teamGroups.hasMore ? `team-groups:${teamGroups.rows.length}` : null,
                hasMore: teamGroups.hasMore, loadingMore: teamGroups.status === 'loading_more',
                resolverKey: `${scopeKey}:team-groups:${revision}:${teamGroups.rows.length}:${teamGroups.status}:${operationsKey}:${groupDisplayNamesKey}`,
                resolveCandidates: async (query: string) => applyOperations(narrow(groupCandidateRows, query)),
            }];
            return scoped.filter((section) => principalKinds.includes(section.kind));
        }
        const built: SessionAccessDirectorySectionModel[] = [{
            kind: 'account',
            title: t('session.access.people'),
            // The Account directory is search-demanded; unrelated section changes
            // must not publish a new empty candidate inventory.
            candidates: EMPTY_PAGE.rows,
            status: accountPage.failed ? 'error' : accountPage.loadingMore ? 'refreshing' : 'idle',
            ...(accountPage.failed && accountPage.issue ? { error: accountPage.issue } : {}),
            cursor: accountPage.nextCursor,
            hasMore: accountPage.nextCursor !== null,
            loadingMore: accountPage.loadingMore ?? false,
            resolverKey: `${scopeKey}:account:${accountPage.query ?? ''}:${accountPage.failed && accountPage.nextCursor === null}:${viewerPresentationKey}`,
            // An add changes a row, not which people were found: the loaded pages stay.
            refreshKey: JSON.stringify([accountPage.rows.length, accountPage.nextCursor, revision, operationsKey]),
            resolveCandidates: resolveAccount,
        }];
        // Team and Group grants exist only where the Home shares Sessions.
        if (availability !== 'available') return built.filter((section) => principalKinds.includes(section.kind));
        const teamPage = teamSource.page ?? EMPTY_PAGE;
        const refusedTeamsKey = [...teamRefusals.keys()].join(',');
        built.push({
            kind: 'team',
            title: t('session.access.teams'),
            candidates: applyOperations(withTeamSignInRefusals(usesInventory && teamQuery ? matchingTeamNames(teamPage.rows, teamQuery) : teamPage.rows, teamRefusals)),
            resolved: !teamQuery && teamSource.page !== undefined,
            status: teamPage.failed ? 'error' : teamSource.loadingMore || teamSource.status === 'refreshing'
                ? 'refreshing' : teamSource.page ? 'idle' : 'loading',
            ...(teamPage.failed ? { error: teamDirectoryError(teamPage.failure, 'team', navigateTo) } : {}),
            cursor: teamPage.nextCursor,
            hasMore: teamPage.nextCursor !== null,
            loadingMore: teamSource.loadingMore,
            resolverKey: `${scopeKey}:team:${revision}:${teamQuery}:${teamSource.observedAt ?? ''}:${teamPage.rows.length}:${teamPage.failed}:${operationsKey}:${refusedTeamsKey}`,
            resolveCandidates: resolveTeams,
        });
        const currentGroupPage = groupPage ?? EMPTY_GROUP_PAGE;
        const groupSources = Object.values(currentGroupPage.byTeam);
        const hasUninitializedKnownTeam = hasUnreadGroupSources(currentGroupPage, [...contextTeams, ...listedTeams]);
        // Groups are discovered through the member-Team directory, so a settled refusal of that read
        // is already the Group directory's answer before anyone browses it.
        const teamRefusal = groupPage === null && sharedTeamPage?.failed && sharedTeamPage.failure?.retryable === false
            ? sharedTeamPage.failure : undefined;
        // A Team refusing its Groups for its sign-in rule leaves the other Teams' Groups usable: that Team's
        // Groups are left out and its own row says why, so the section says nothing about it. Another refusal
        // is the directory's answer only when no Team could answer; a retryable failure still offers Retry.
        const answering = groupSources.filter((source) => !isTeamSignInRefusal(source));
        const sourceError = answering.find((source) => source.snapshot?.error?.retryable === true)?.snapshot?.error
            ?? (answering.every((source) => source.snapshot?.error) ? answering[0]?.snapshot?.error : undefined);
        const groupFailed = teamRefusal !== undefined || currentGroupPage.teamDiscoveryFailed || sourceError != null;
        const groupHasMore = groupFailed
            || hasUninitializedKnownTeam
            || Boolean(sharedTeamPage?.nextCursor)
            || groupSources.some(hasPendingGroupPage);
        built.push({
            kind: 'group',
            title: t('session.access.groups'),
            candidates: applyOperations(groupRows(currentGroupPage)),
            resolved: groupPage !== null,
            status: groupFailed ? 'error' : currentGroupPage.loadingMore ? 'refreshing' : 'idle',
            // Groups are found through the Teams, so a failed Team read is named as the Teams' failure.
            ...(groupFailed ? { error: teamRefusal || currentGroupPage.teamDiscoveryFailed
                ? teamDirectoryError(teamRefusal ?? currentGroupPage.teamDiscoveryFailure, 'team', navigateTo)
                : teamDirectoryError(sourceError ? homeDomainFailureFromSnapshotError(sourceError) : undefined, 'group', navigateTo) } : {}),
            cursor: groupHasMore ? `${scopeKey}:groups:${currentGroupPage.revision}` : null,
            hasMore: groupHasMore,
            loadingMore: currentGroupPage.loadingMore,
            resolverKey: `${scopeKey}:group:${revision}:${contextTeamKey}:${currentGroupPage.revision}:${groupRows(currentGroupPage).length}:${groupFailed}:${operationsKey}:${groupDisplayNamesKey}`,
            resolveCandidates: resolveGroups,
        });
        return built.filter((section) => principalKinds.includes(section.kind));
    }, [applyOperations, availability, contextTeamKey, teamRefusals, contextTeams, enabled, groupDisplayNamesKey, groupPage, listedTeams, openedGroupDisplayNames, operationsKey, pages, principalKinds, resolveAccount, resolveGroups, resolveTeams, resolveTeamMember, revision, scopeKey, sharedTeamPage, teamSource, teamQuery, usesInventory, teamAddress, teamGroups.hasMore, teamGroups.rows, teamGroups.status, teamMemberQuery, teamMembers.hasMore, teamMembers.rows, teamMembers.status, viewer, viewerPresentationKey]);

    // A read lost to an outage is asked again when the Home reconnects; a settled refusal is not.
    const recoverable = sections.filter((section) => section.status === 'error' && section.error?.retryable !== false
        && (section.kind !== 'group' || groupPage?.teamDiscoveryFailed))
        .map((section) => section.kind).join(',');
    const latestRetry = React.useRef(retry);
    latestRetry.current = retry;
    React.useEffect(() => {
        if (!recoverable || !serverId) return undefined;
        const kinds = recoverable.split(',') as SessionAccessDirectoryKind[];
        return subscribeHomeAccountChange((event) => {
            if (event.source === 'connected' && areServerProfileIdentifiersEquivalent(event.serverId, serverId)) {
                for (const kind of kinds) latestRetry.current(kind);
            }
        }, { serverIds: [serverId], reconnect: { readNotCurrent: () => true } });
    }, [recoverable, serverId]);

    const teamContexts = React.useMemo(() => {
        const byId = new Map(contextTeams.map((team) => [team.teamId, team]));
        for (const team of listedTeams) byId.set(team.teamId, team);
        for (const team of searchTeams) byId.set(team.teamId, team);
        return [...byId.values()];
    }, [contextTeams, listedTeams, searchTeams]);

    const activeTeamContexts = listedTeams;
    const teamDirectoryStatus = !sharedTeamPage ? 'loading' as const
        : sharedTeamPage.failed ? 'error' as const
            : 'ready' as const;
    const teamDirectoryComplete = teamDirectoryStatus === 'ready'
        && sharedTeamPage?.nextCursor === null;

    const accountSearchPage = enabled && !teamAddress && pages.account?.scopeKey === scopeKey ? pages.account : undefined;
    return React.useMemo(() => ({
        sections,
        teamContexts,
        activeTeamContexts,
        teamDirectoryStatus,
        teamDirectoryComplete,
        accountSearchPage,
        loadMore,
        retry,
    }), [accountSearchPage, activeTeamContexts, loadMore, retry, sections, teamContexts, teamDirectoryComplete, teamDirectoryStatus]);
}
