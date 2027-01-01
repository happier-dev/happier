import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1, isProjectSourceRowOnlyWakeV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import {
    TeamsPageV1Schema,
    TeamSummaryV1Schema,
    TeamCredentialResourceEntitledPageV1Schema,
    teamDirectoryQueryKeyV1,
    teamCredentialResourcesQueryKeyV1,
    teamGroupsQueryKeyV1,
    type TeamCredentialResourceListFilterV1,
    type TeamCredentialResourcePageV1,
    type TeamMembersListFilterV1,
    type TeamsListInputV1,
    type TeamCredentialResourceCatalogEntryV1,
} from '@happier-dev/protocol/teams';
import { isTeamCredentialSourceUnobserved } from '@/sync/domains/teams/teamCredentialResourceStatus';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { readConnectedServicesAccountChangeV1, TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import type { PlannedSessionTeamCredentialContextV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { teamCredentialProviderApplicationKeyV1, type TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';

import { runTeamAction, type HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { getTeamGroup, listTeamGroups } from '@/sync/ops/teams/teamGroupOperations';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import {
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
    type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import {
    serverAccountScopedTeamKey,
    type TeamAddress,
} from '@/sync/domains/teams/teamAddress';
import type { TeamCredentialCatalogAddress } from '@/sync/domains/teams/teamCredentialCatalogAddress';
import {
    createScopedSnapshotLoader,
    type ScopedLoadTarget,
    type ScopedSnapshotLoad,
} from '@/sync/engine/scope/scopedSnapshotLoader';
import { loadTeamPageRange, type TeamPageOutcome } from '@/sync/engine/teams/loadTeamPageRange';
import { readTeamSharedResourcesSummary } from '@/sync/ops/teams/teamSharedResources';
import { listTeamMembers } from '@/sync/ops/teams/teamMemberReadOperations';
import { isHomeAdministrationAccountChange, isTeamHomeAccountChange, subscribeHomeCredentialChange, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    getTeamCredentialResource,
    discoverEntitledTeamCredentialResources,
    listTeamCredentialResources,
} from '@/sync/ops/teams/teamCredentialOperations';
import {
    applyTeamCredentialResource,
    applyTeamCredentialResourceFailure,
    applyTeamCredentialResourceCatalogWave,
    type TeamCredentialResourceCatalogUpdate,
    applyTeamCredentialResourcesFailure,
    applyTeamCredentialResourcesPage,
    beginTeamCredentialResourceLoad,
    beginTeamCredentialResourcesLoad,
    getTeamCredentialResourceCatalogSnapshot,
    teamCredentialResourceCatalogKey,
    getTeamCredentialResourceSnapshot,
    getTeamCredentialResourcesSnapshot,
    applyTeamFailure,
    applyTeamSharedResourcesSummary,
    applyTeamSharedResourcesSummaryFailure,
    getTeamSharedResourcesSummarySnapshot,
    invalidateTeamSharedResourcesSummary,
    clearTeamsSnapshotsForServer,
    applyTeamGroupFailure,
    applyTeamGroupProjection,
    applyTeamGroupsFailure,
    applyTeamGroupsPage,
    applyTeamProjection,
    applyTeamsDirectoryFailure,
    applyTeamsDirectoryPage,
    beginTeamGroupLoad,
    beginTeamGroupsLoad,
    beginTeamMembersLoad,
    applyTeamMembersPage,
    applyTeamMembersFailure,
    getTeamMembersSnapshot,
    invalidateTeamMembersSnapshot,
    teamMembersQueryKey,
    teamMembersSnapshotKey,
    retireTeamMembersSnapshot,
    beginTeamLoad,
    beginTeamsDirectoryLoad,
    getTeamGroupSnapshot,
    getTeamGroupsSnapshot,
    getTeamSnapshot,
    getTeamsDirectorySnapshot,
    invalidateTeamCredentialResourceCatalog,
    invalidateTeamCredentialResourceSnapshot,
    invalidateTeamCredentialResourcesSnapshot,
    invalidateTeamGroupSnapshot,
    invalidateTeamGroupsSnapshot,
    invalidateTeamSnapshot,
    invalidateTeamsDirectorySnapshot,
    retireTeamsDirectorySnapshot,
    subscribeTeamsSnapshots,
    invalidateTeamsSnapshotsForServer,
} from '@/sync/store/teams/teamsSnapshots';
import type { ScopedSnapshotError } from '@/sync/domains/scope/scopedSnapshotFacts';

/**
 * Team directory loading for one exact Home and Account.
 *
 * Freshness — first observation, Account-change wake, retry — is delegated to
 * the shared scoped-snapshot loader, so this directory cannot develop a second
 * refresh policy that disagrees with Home governance.
 *
 * Team detail uses the same loader lifecycle now that the Team owner publishes
 * the strict `teams.get` input and result contracts.
 */

/**
 * Team, Group and directory rows are readable only because one Home credential
 * authorized them, so they are retired with it rather than left for whichever
 * Account replaces it.
 *
 * This watch is deliberately not scoped to observation, unlike the wake the
 * shared loader owns. A surface that unmounted still leaves rows that a label
 * reader can read synchronously, and those must not outlive the credential
 * either. It resolves the event's identifier the same way the scopes were
 * keyed, so a Home addressed by a local profile alias still retires its rows.
 */
subscribeHomeCredentialChange((event) => {
    clearTeamsSnapshotsForServer(resolveServerProfileScopeIdForIdentifier(event.serverId));
});

type TeamsDirectoryTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    input: TeamsListInputV1;
    queryKey: string;
}>;

function targetFor(scope: ServerAccountScope, input: TeamsListInputV1): TeamsDirectoryTarget {
    const queryKey = teamDirectoryQueryKeyV1(input);
    return {
        key: `${serverAccountScopeKeySuffix(scope)}${queryKey.length}:${queryKey}`,
        serverId: scope.serverId,
        scope,
        input,
        queryKey,
    };
}

function toSnapshotError(failure: HomeDomainFailure): ScopedSnapshotError {
    const kind: ScopedSnapshotError['kind'] = failure.kind === 'conflict' || failure.kind === 'outcome_unknown'
        ? 'unknown'
        : failure.kind;
    return { kind, retryable: failure.retryable, code: failure.code,
        ...(failure.details === undefined ? {} : { details: failure.details }) };
}

function sourceWakeAffectsTeam(event: Pick<HomeAccountChangeEvent, 'source' | 'entityIds'>): boolean {
    return event.source !== 'catch-up-pending'
        && event.entityIds?.includes(PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1) === true;
}

function sourceCountsForTeamWake(event: HomeAccountChangeEvent, scope: ServerAccountScope) {
    if (!event.sourceChanges || isHomeAdministrationAccountChange(event)
        || event.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)
        || event.entityIds?.includes(TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1)) return null;
    const counts = new Map<string, number>();
    if (event.sourceChanges.accountId !== scope.accountId) return counts;
    for (const change of event.sourceChanges.rows) {
        if (change.kind === 'catalog') {
            for (const { teamId, count } of change.teams) counts.set(teamId, count);
        }
    }
    return counts;
}

const loader = createScopedSnapshotLoader<TeamsDirectoryTarget>({
    shouldRetainInvalidation: ({ input }) => !input.query,
    // A settled directory keeps its Teams wake and admission retirement across navigation, so a
    // consumer that remounts (every Session switch remounts the composer's credential catalog)
    // reads the retained rows; only an actual Teams change or retirement reads again.
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ scope, input, queryKey }, loadContext) => {
        const loadedRowCount = getTeamsDirectorySnapshot(scope, queryKey)?.data?.length ?? 0;
        beginTeamsDirectoryLoad(scope, queryKey);
        const result = await loadTeamPageRange({
            loadedRowCount,
            loadPage: cursor => runTeamAction({
                scope,
                actionId: 'teams.list',
                input: { ...input, cursor },
                parse: value => TeamsPageV1Schema.parse(value),
                signal: loadContext.signal,
            }),
            isCancelled: () => loadContext.signal.aborted,
        });
        if (result === null || loadContext.signal.aborted) return;
        if (result.kind === 'succeeded') {
            applyTeamsDirectoryPage({
                scope,
                queryKey,
                items: result.value.items,
                nextCursor: result.value.nextCursor,
                observedAt: Date.now(),
                current: loadContext.isCurrent(),
            });
            return;
        }
        applyTeamsDirectoryFailure({ scope, queryKey, error: toSnapshotError(result.failure) });
    },
    shouldLoadOnObserve: ({ scope, queryKey }) => {
        const current = getTeamsDirectorySnapshot(scope, queryKey);
        if (!current) return true;
        if (current.stale) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateTeamsSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope, queryKey, input }, reason) => {
        if (reason === 'observer-gap' && input.query) retireTeamsDirectorySnapshot(scope, queryKey);
        else invalidateTeamsDirectorySnapshot(scope, queryKey);
    },
    prepareWake: (event, { scope, queryKey }) => {
        const counts = sourceCountsForTeamWake(event, scope);
        if (!counts) return true;
        if (counts.size === 0) return false;
        const snapshot = getTeamsDirectorySnapshot(scope, queryKey);
        if (snapshot?.status !== 'ready' || snapshot.stale || !snapshot.data) return true;
        const items = snapshot.data.map(team => {
            const count = counts.get(team.id);
            return count === undefined || team.hasSetup === (count > 0) ? team : { ...team, hasSetup: count > 0 };
        });
        if (items.some((team, index) => team !== snapshot.data![index])) {
            applyTeamsDirectoryPage({ scope, queryKey, items, nextCursor: snapshot.nextCursor,
                observedAt: snapshot.lastObservedAt ?? Date.now() });
        }
        return false;
    },
    matchesWake: (event) => event.entityIds === undefined
        || event.entityIds.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)
        || sourceWakeAffectsTeam(event),
});

type TeamTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
}>;

function teamTargetFor(scope: ServerAccountScope, address: TeamAddress): TeamTarget | null {
    if (scope.serverId !== address.serverId) return null;
    return {
        key: serverAccountScopedTeamKey(scope, address),
        serverId: scope.serverId,
        scope,
        address,
    };
}

const teamLoader = createScopedSnapshotLoader<TeamTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    onCredentialMutation: () => false,
    load: async ({ scope, address }, loadContext) => {
        beginTeamLoad(scope, address);
        const result = await runTeamAction({
            scope,
            actionId: 'teams.get',
            input: { v: 1, teamId: address.teamId },
            parse: value => answerReader(TeamSummaryV1Schema).parse(value),
            signal: loadContext.signal,
        });
        if (loadContext.signal.aborted) return;
        if (result.kind === 'succeeded') {
            applyTeamProjection({
                scope,
                address,
                team: result.value,
                observedAt: Date.now(),
                current: loadContext.isCurrent(),
            });
            return;
        }
        applyTeamFailure({ scope, address, error: toSnapshotError(result.failure) });
    },
    shouldLoadOnObserve: ({ scope, address }) => {
        const current = getTeamSnapshot(scope, address);
        if (!current) return true;
        if (current.stale) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateTeamsSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope, address }) => {
        invalidateTeamSnapshot(scope, address);
    },
    prepareWake: (event, { scope, address }) => {
        const counts = sourceCountsForTeamWake(event, scope);
        if (!counts) return isHomeAdministrationAccountChange(event)
            || sourceWakeAffectsTeam(event) || isTeamHomeAccountChange(event, address.teamId);
        const count = counts.get(address.teamId);
        if (count === undefined) return false;
        const snapshot = getTeamSnapshot(scope, address);
        if (snapshot?.status !== 'ready' || snapshot.stale || !snapshot.data) return true;
        const hasSetup = count > 0;
        if (snapshot.data.hasSetup !== hasSetup) {
            applyTeamProjection({ scope, address, team: { ...snapshot.data, hasSetup },
                observedAt: snapshot.lastObservedAt ?? Date.now() });
        }
        return false;
    },
    // Home defaults are part of teams.get, so the same demanded projection must refresh.
    matchesWake: (event) => isHomeAdministrationAccountChange(event)
        || event.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1) === true
        || sourceWakeAffectsTeam(event),
});

type SharedSummaryTarget = TeamTarget & Readonly<{ lifetime: ServerAccountScopeLifetime }>;
const sharedSummaryLoader = createScopedSnapshotLoader<SharedSummaryTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    onCredentialMutation: () => false,
    async load({ scope, address, lifetime }, context) {
        invalidateTeamSharedResourcesSummary(scope, address);
        const outcome = await readTeamSharedResourcesSummary({ scope, address, signal: context.signal });
        if (context.signal.aborted || !lifetime.isCurrent()) return;
        if (outcome.kind === 'succeeded') {
            applyTeamSharedResourcesSummary(scope, address, outcome.value.kinds, lifetime, context.isCurrent());
        } else {
            applyTeamSharedResourcesSummaryFailure(scope, address, outcome.failure, lifetime);
        }
    },
    shouldLoadOnObserve: ({ scope, address }) => (getTeamSharedResourcesSummarySnapshot(scope, address)?.status ?? 'loading') === 'loading',
    invalidateServer: () => {},
    prepareWake: (event, { scope, address, lifetime }) => {
        const counts = event.teamSharedResourcesAffect === false ? sourceCountsForTeamWake(event, scope) : null;
        if (!counts) return (event.teamSharedResourcesAffect !== false
            && !(event.source === 'catch-up-pending' && isProjectSourceRowOnlyWakeV1(event.entityIds)))
            || event.entityIds?.includes(TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1) === true
            || isTeamHomeAccountChange(event, address.teamId);
        const count = counts.get(address.teamId);
        if (count === undefined) return false;
        const snapshot = getTeamSharedResourcesSummarySnapshot(scope, address);
        if (snapshot?.status !== 'ready' || !snapshot.data) return true;
        applyTeamSharedResourcesSummary(scope, address, snapshot.data.map(row => row.kind === 'projectSources'
            ? { kind: 'projectSources', status: 'available', count } : row), lifetime);
        return false;
    },
    invalidateTarget: ({ scope, address }) => invalidateTeamSharedResourcesSummary(scope, address),
    matchesWake: event => event.sourceChanges !== undefined
        || event.teamSharedResourcesAffect !== false
        || event.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1) === true
        || event.entityIds?.includes(TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1) === true,
});

export function observeTeamSharedResourcesSummary(target: Readonly<{
    scope: ServerAccountScope; address: TeamAddress; lifetime: ServerAccountScopeLifetime;
}>): () => void {
    const team = teamTargetFor(target.scope, target.address);
    return team ? sharedSummaryLoader.observe({ ...team, lifetime: target.lifetime }) : () => {};
}

export async function refreshTeamSharedResourcesSummary(target: Readonly<{
    scope: ServerAccountScope; address: TeamAddress; lifetime: ServerAccountScopeLifetime;
}>): Promise<void> {
    const team = teamTargetFor(target.scope, target.address);
    if (team) await sharedSummaryLoader.refresh({ ...team, lifetime: target.lifetime });
}

/**
 * Directory keys currently fetching a continuation page. This guards only
 * pagination concurrency — a repeated scroll trigger must not request the same
 * page twice — and is not a second freshness policy.
 */
const paginating = new Set<string>();
const directoryContinuations = new Map<string, Promise<void>>();

export function observeTeamsDirectory(
    scope: ServerAccountScope,
    input: TeamsListInputV1,
    options?: Readonly<{ requireComplete: boolean }>,
): () => void {
    const target = targetFor(scope, input);
    const release = loader.observe(target);
    if (!options?.requireComplete) return release;

    let released = false;
    let advancing = false;
    const advance = () => {
        if (advancing) return;
        advancing = true;
        void loadRemainingTeamsDirectory(target, () => released).finally(() => { advancing = false; });
    };
    const unsubscribe = subscribeTeamsSnapshots(advance, { scopes: [scope], slices: ['directory'] });
    advance();
    return () => {
        released = true;
        unsubscribe();
        release();
    };
}

/** A finite catalog read shares the same membership sequence as mounted consumers. */
export async function loadCompleteTeamsDirectory(
    scope: ServerAccountScope,
    input: TeamsListInputV1,
    signal?: AbortSignal,
) {
    signal?.throwIfAborted();
    const target = targetFor(scope, input);
    const release = loader.observe(target);
    try {
        await loader.readIfNeeded(target, signal);
        const snapshot = await loadRemainingTeamsDirectory(target, () => signal?.aborted === true);
        signal?.throwIfAborted();
        return snapshot;
    } finally {
        release();
    }
}

async function loadRemainingTeamsDirectory(target: TeamsDirectoryTarget, cancelled: () => boolean) {
    let snapshot = getTeamsDirectorySnapshot(target.scope, target.queryKey);
    while (!cancelled() && snapshot?.status === 'ready' && !snapshot.stale && snapshot.nextCursor !== null) {
        const cursor = snapshot.nextCursor;
        await readTeamsDirectoryContinuation(target, cursor);
        snapshot = getTeamsDirectorySnapshot(target.scope, target.queryKey);
        if (snapshot?.nextCursor === cursor) break;
    }
    return snapshot;
}

export async function refreshTeamsDirectory(
    scope: ServerAccountScope,
    input: TeamsListInputV1,
    signal?: AbortSignal,
): Promise<void> {
    await loader.refresh(targetFor(scope, input), signal);
}

/** Observes one immutable Team address under the exact Home Account scope. */
export function observeTeam(scope: ServerAccountScope, address: TeamAddress): () => void {
    const target = teamTargetFor(scope, address);
    return target ? teamLoader.observe(target) : () => {};
}

/** Explicitly retries one exact Team detail read. */
export async function refreshTeam(scope: ServerAccountScope, address: TeamAddress): Promise<void> {
    const target = teamTargetFor(scope, address);
    if (!target) return;
    await teamLoader.refresh(target);
}

/** An acknowledged membership change withdraws capabilities until the exact Team is revalidated. */
export async function invalidateTeam(scope: ServerAccountScope, address: TeamAddress): Promise<void> {
    const target = teamTargetFor(scope, address);
    if (!target) return;
    await teamLoader.invalidate(target);
}

/**
 * Continues the sequence once, joining an in-flight read of the same sequence.
 */
export async function loadMoreTeamsDirectory(
    scope: ServerAccountScope,
    input: TeamsListInputV1,
): Promise<void> {
    const target = targetFor(scope, input);
    const current = getTeamsDirectorySnapshot(scope, target.queryKey);
    const cursor = current?.nextCursor ?? null;
    if (cursor) await readTeamsDirectoryContinuation(target, cursor);
}

function readTeamsDirectoryContinuation(
    target: TeamsDirectoryTarget,
    cursor: string,
): Promise<void> {
    const pending = directoryContinuations.get(target.key);
    if (pending) return pending;

    const { scope, input, queryKey } = target;
    const forget = () => { if (directoryContinuations.get(target.key) === read) directoryContinuations.delete(target.key); };
    const read = loader.readContinuation(target, async signal => {
        signal.addEventListener('abort', forget, { once: true });
        const result = await runTeamAction({ scope, actionId: 'teams.list', input: { ...input, cursor },
            parse: value => TeamsPageV1Schema.parse(value), signal });
        if (signal.aborted) return;
        // A refresh may have replaced this sequence.
        if ((getTeamsDirectorySnapshot(scope, queryKey)?.nextCursor ?? null) !== cursor) return;

        if (result.kind === 'succeeded') {
            applyTeamsDirectoryPage({
                scope,
                queryKey,
                items: result.value.items,
                nextCursor: result.value.nextCursor,
                observedAt: Date.now(),
                append: true,
            });
            return;
        }
        applyTeamsDirectoryFailure({
            scope,
            queryKey,
            error: toSnapshotError(result.failure),
        });
    }).finally(forget);
    directoryContinuations.set(target.key, read);
    return read;
}

/**
 * One Team roster sequence for its index, retained member rail and other visible
 * consumers. The scoped owner shares acquisition and preserves Account wakes;
 * unobserved searches retire just as the former component-local pager did.
 */
type TeamMembersTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    filter: TeamMembersListFilterV1;
    query: string;
    queryKey: string;
}>;

function membersTargetFor(scope: ServerAccountScope, address: TeamAddress, filter: TeamMembersListFilterV1, query = ''): TeamMembersTarget | null {
    if (scope.serverId !== address.serverId) return null;
    const queryKey = teamMembersQueryKey(filter, query);
    return { key: teamMembersSnapshotKey(scope, address, queryKey),
        serverId: scope.serverId, scope, address, filter, query: query.trim(), queryKey };
}

const membersLoader = createScopedSnapshotLoader<TeamMembersTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    shouldRetainInvalidation: ({ query }) => query === '',
    onCredentialMutation: () => false,
    load: async ({ scope, address, filter, query, queryKey }, context) => {
        const loadedRowCount = getTeamMembersSnapshot(scope, address, queryKey)?.data?.length ?? 0;
        beginTeamMembersLoad(scope, address, queryKey);
        const begun = getTeamMembersSnapshot(scope, address, queryKey);
        const outcome = await loadTeamPageRange({ loadedRowCount,
            loadPage: cursor => listTeamMembers({ scope, address, filter, ...(query ? { query } : {}), cursor, signal: context.signal }),
            isCancelled: () => context.signal.aborted || getTeamMembersSnapshot(scope, address, queryKey) !== begun,
        });
        // Sign-out and the last observer retire this sequence while its request
        // may still be pending. Its old answer cannot recreate those private rows.
        if (context.signal.aborted || !outcome || getTeamMembersSnapshot(scope, address, queryKey) !== begun) return;
        if (outcome.kind === 'succeeded') {
            applyTeamMembersPage({ scope, address, queryKey, ...outcome.value, current: context.isCurrent() });
        } else applyTeamMembersFailure({ scope, address, queryKey, error: outcome.failure });
    },
    shouldLoadOnObserve: ({ scope, address, queryKey }) => {
        const snapshot = getTeamMembersSnapshot(scope, address, queryKey);
        return !snapshot || snapshot.stale || (snapshot.data === null && snapshot.status !== 'loading');
    },
    invalidateServer: invalidateTeamsSnapshotsForServer,
    invalidateTarget: ({ scope, address, query, queryKey }, reason) => {
        // Free-form searches retire with demand. The roster keeps its rows and receives wakes offscreen.
        if (reason === 'observer-gap' && query !== '') retireTeamMembersSnapshot(scope, address, queryKey);
        else invalidateTeamMembersSnapshot(scope, address, queryKey);
    },
    prepareWake: (event, target) => isTeamHomeAccountChange(event, target.address.teamId),
    matchesWake: event => event.entityIds === undefined || event.entityIds.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1),
});

export function observeTeamMembers(scope: ServerAccountScope, address: TeamAddress, filter: TeamMembersListFilterV1, query?: string): () => void {
    const target = membersTargetFor(scope, address, filter, query);
    return target ? membersLoader.observe(target) : () => {};
}

export async function refreshTeamMembers(scope: ServerAccountScope, address: TeamAddress, filter: TeamMembersListFilterV1, query?: string,
    signal?: AbortSignal): Promise<void> {
    const target = membersTargetFor(scope, address, filter, query);
    if (!target) return;
    const status = getTeamMembersSnapshot(scope, address, target.queryKey)?.status;
    // A read already at the Home predates this explicit refresh. Owe one
    // deciding pass, while same-turn refreshes before loading begins still join.
    if (status === 'loading' || status === 'loading_more') await membersLoader.invalidate(target, signal);
    else await membersLoader.refresh(target, signal);
}

export async function loadMoreTeamMembers(scope: ServerAccountScope, address: TeamAddress, filter: TeamMembersListFilterV1, query?: string): Promise<void> {
    const target = membersTargetFor(scope, address, filter, query);
    if (!target) return;
    const snapshot = getTeamMembersSnapshot(scope, address, target.queryKey);
    if (!snapshot?.nextCursor || snapshot.status === 'loading' || snapshot.status === 'loading_more') return;
    const cursor = snapshot.nextCursor;
    beginTeamMembersLoad(scope, address, target.queryKey, true);
    const pending = getTeamMembersSnapshot(scope, address, target.queryKey);
    await membersLoader.readContinuation(target, async signal => {
        const outcome = await listTeamMembers({ scope, address, filter, query: target.query, cursor, signal });
        // A refresh or wake replaces this snapshot even when its cursor repeats.
        // That older continuation can no longer append to the deciding sequence.
        if (signal.aborted || getTeamMembersSnapshot(scope, address, target.queryKey) !== pending) return;
        if (outcome.kind === 'succeeded') {
            applyTeamMembersPage({ scope, address, queryKey: target.queryKey, ...outcome.value, append: true, current: pending?.stale === false });
        } else applyTeamMembersFailure({ scope, address, queryKey: target.queryKey, error: outcome.failure });
    });
}

/** Shared Group labels retain their scoped snapshot beyond their visible list. */
type TeamGroupsTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    archived: 'active' | 'archived';
    queryKey: string;
}>;

function groupsTargetFor(
    scope: ServerAccountScope,
    address: TeamAddress,
    archived: 'active' | 'archived',
): TeamGroupsTarget | null {
    if (scope.serverId !== address.serverId) return null;
    const queryKey = teamGroupsQueryKeyV1({ v: 1, teamId: address.teamId, archived });
    return {
        key: `${serverAccountScopedTeamKey(scope, address)}${queryKey.length}:${queryKey}`,
        serverId: scope.serverId,
        scope,
        address,
        archived,
        queryKey,
    };
}

const groupsLoader = createScopedSnapshotLoader<TeamGroupsTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    onCredentialMutation: () => false,
    load: async ({ scope, address, archived, queryKey }, loadContext) => {
        const loadedRowCount = getTeamGroupsSnapshot(scope, address, queryKey)?.data?.length ?? 0;
        beginTeamGroupsLoad(scope, address, queryKey);
        const result = await loadTeamPageRange({
            loadedRowCount,
            loadPage: cursor => listTeamGroups({ scope, address, archived, cursor, signal: loadContext.signal }),
            isCancelled: () => loadContext.signal.aborted,
        });
        if (result === null) return;
        if (result.kind === 'succeeded') {
            applyTeamGroupsPage({
                scope,
                address,
                queryKey,
                items: result.value.items,
                nextCursor: result.value.nextCursor,
                observedAt: Date.now(),
                current: loadContext.isCurrent(),
            });
            return;
        }
        applyTeamGroupsFailure({ scope, address, queryKey, error: toSnapshotError(result.failure) });
    },
    shouldLoadOnObserve: ({ scope, address, queryKey }) => {
        const current = getTeamGroupsSnapshot(scope, address, queryKey);
        if (!current) return true;
        if (current.stale) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateTeamsSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope, address, queryKey }) => {
        invalidateTeamGroupsSnapshot(scope, address, queryKey);
    },
    prepareWake: (event, target) => isTeamHomeAccountChange(event, target.address.teamId),
    matchesWake: (event) => event.entityIds === undefined
        || event.entityIds.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1),
});

type TeamGroupTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    groupId: string;
}>;

function groupTargetFor(
    scope: ServerAccountScope,
    address: TeamAddress,
    groupId: string,
): TeamGroupTarget | null {
    if (scope.serverId !== address.serverId || groupId === '') return null;
    return {
        key: `${serverAccountScopedTeamKey(scope, address)}${groupId.length}:${groupId}`,
        serverId: scope.serverId,
        scope,
        address,
        groupId,
    };
}

const groupLoader = createScopedSnapshotLoader<TeamGroupTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    onCredentialMutation: () => false,
    load: async ({ scope, address, groupId }, loadContext) => {
        beginTeamGroupLoad(scope, address, groupId);
        const result = await getTeamGroup({ scope, address, groupId, signal: loadContext.signal });
        if (loadContext.signal.aborted) return;
        if (result.kind === 'succeeded') {
            applyTeamGroupProjection({
                scope,
                address,
                group: result.value,
                observedAt: Date.now(),
                current: loadContext.isCurrent(),
            });
            return;
        }
        applyTeamGroupFailure({ scope, address, groupId, error: toSnapshotError(result.failure) });
    },
    shouldLoadOnObserve: ({ scope, address, groupId }) => {
        const current = getTeamGroupSnapshot(scope, address, groupId);
        if (!current) return true;
        if (current.stale) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateTeamsSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope, address, groupId }) => {
        invalidateTeamGroupSnapshot(scope, address, groupId);
    },
    prepareWake: (event, target) => isTeamHomeAccountChange(event, target.address.teamId),
    matchesWake: (event) => event.entityIds === undefined
        || event.entityIds.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1),
});

type TeamCredentialResourcesTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    filter: TeamCredentialResourceListFilterV1;
    queryKey: string;
}>;

function credentialResourcesTargetFor(
    scope: ServerAccountScope,
    address: TeamAddress,
    filter: TeamCredentialResourceListFilterV1 = 'all',
): TeamCredentialResourcesTarget | null {
    if (scope.serverId !== address.serverId) return null;
    const queryKey = filter !== 'all'
        ? teamCredentialResourcesQueryKeyV1({
            teamId: address.teamId,
            filter,
        })
        : '';
    return {
        key: `credentials:${serverAccountScopedTeamKey(scope, address)}:${queryKey}`,
        serverId: scope.serverId,
        scope,
        address,
        filter,
        queryKey,
    };
}

/**
 * One Team's shared credential resources.
 *
 * Like the directory and Group reads, acquisition uses the Team Action front
 * door so per-Action settings apply. The shared loader owns demand and freshness.
 */
function teamCredentialResourcesMatchWake({ entityIds }: { entityIds?: readonly string[] }): boolean {
    return entityIds === undefined || entityIds.some(entityId =>
        entityId === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1
        || entityId === TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1
        || readConnectedServicesAccountChangeV1({ kind: 'account', entityId })?.sharedSource === true);
}

function teamCredentialResourcesPrepareWake(
    event: HomeAccountChangeEvent,
    target: Readonly<{ address: TeamCredentialCatalogAddress }>,
): boolean {
    return event.entityIds === undefined
        || event.entityIds.some(entityId =>
            entityId === TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1
            || readConnectedServicesAccountChangeV1({ kind: 'account', entityId })?.sharedSource === true)
        || (target.address.teamId !== null && isTeamHomeAccountChange(event, target.address.teamId));
}

const credentialResourcesLoader = createScopedSnapshotLoader<TeamCredentialResourcesTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    onCredentialMutation: () => false,
    load: async ({ scope, address, filter, queryKey }, loadContext) => {
        const loadedRowCount = getTeamCredentialResourcesSnapshot(scope, address, queryKey)?.data?.length ?? 0;
        beginTeamCredentialResourcesLoad(scope, address, queryKey);
        let viewer: TeamCredentialResourcePageV1['viewer'] | undefined;
        let outcome: TeamPageOutcome<TeamCredentialResourcePageV1['resources'][number]> | null;
        try {
            outcome = await loadTeamPageRange({
                loadedRowCount,
                loadPage: async cursor => {
                    const page = await listTeamCredentialResources({ scope, address, filter, cursor, signal: loadContext.signal });
                    if (page.kind !== 'succeeded') return page;
                    viewer = page.value.viewer;
                    return { kind: 'succeeded', value: { items: page.value.resources, nextCursor: page.value.nextCursor } };
                },
                isCancelled: () => !loadContext.isCurrent(),
            });
        } catch {
            // Ask-first reads settle through the Action owner. A thrown fault
            // is not a Home answer and must not revive an abandoned observer.
            if (!loadContext.isCurrent()) return;
            applyTeamCredentialResourcesFailure({
                scope,
                address,
                queryKey,
                error: { kind: 'unknown', retryable: true },
            });
            return;
        }
        if (!outcome || !loadContext.isCurrent()) return;
        if (outcome.kind === 'succeeded') {
            if (!viewer) return;
            applyTeamCredentialResourcesPage({
                scope,
                address,
                queryKey,
                resources: outcome.value.items,
                nextCursor: outcome.value.nextCursor,
                viewer,
                observedAt: Date.now(),
                current: loadContext.isCurrent(),
            });
            return;
        }
        const failure = outcome.failure;
        if (!failure) return;
        applyTeamCredentialResourcesFailure({
            scope,
            address,
            queryKey,
            error: toSnapshotError(failure),
        });
    },
    shouldLoadOnObserve: ({ scope, address, queryKey }) => {
        const current = getTeamCredentialResourcesSnapshot(scope, address, queryKey);
        if (!current) return true;
        if (current.stale) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateTeamsSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope, address, queryKey }) => {
        invalidateTeamCredentialResourcesSnapshot(scope, address, queryKey);
    },
    prepareWake: teamCredentialResourcesPrepareWake,
    matchesWake: teamCredentialResourcesMatchWake,
});

type TeamCredentialResourceTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    resourceId: string;
}>;

function credentialResourceTargetFor(
    scope: ServerAccountScope,
    address: TeamAddress,
    resourceId: string,
): TeamCredentialResourceTarget | null {
    if (scope.serverId !== address.serverId || resourceId === '') return null;
    return {
        key: `credential:${serverAccountScopedTeamKey(scope, address)}:${resourceId.length}:${resourceId}`,
        serverId: scope.serverId,
        scope,
        address,
        resourceId,
    };
}

/** One exact administration read for detail/editor/usage routes. */
const credentialResourceLoader = createScopedSnapshotLoader<TeamCredentialResourceTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    onCredentialMutation: () => false,
    load: async ({ scope, address, resourceId }, loadContext) => {
        beginTeamCredentialResourceLoad(scope, address, resourceId);
        let outcome: Awaited<ReturnType<typeof getTeamCredentialResource>>;
        try {
            outcome = await getTeamCredentialResource({ scope, resourceId, includeAutomationScopes: true, signal: loadContext.signal });
        } catch {
            if (!loadContext.isCurrent()) return;
            applyTeamCredentialResourceFailure({
                scope,
                address,
                resourceId,
                error: { kind: 'unknown', retryable: true, code: null },
            });
            return;
        }
        if (!loadContext.isCurrent()) return;
        if (outcome.kind === 'succeeded') {
            // The Action is resource-addressed because the server owns its Team.
            // A route for another Team must still never adopt that valid row.
            if (outcome.value.teamId !== address.teamId || outcome.value.id !== resourceId) {
                applyTeamCredentialResourceFailure({
                    scope,
                    address,
                    resourceId,
                    error: { kind: 'forbidden', retryable: false, code: 'not_found_or_not_visible' },
                });
                return;
            }
            applyTeamCredentialResource({
                scope,
                address,
                resource: outcome.value,
                observedAt: Date.now(),
                current: loadContext.isCurrent(),
            });
            return;
        }
        applyTeamCredentialResourceFailure({
            scope,
            address,
            resourceId,
            error: toSnapshotError(outcome.failure),
        });
    },
    shouldLoadOnObserve: ({ scope, address, resourceId }) => {
        const current = getTeamCredentialResourceSnapshot(scope, address, resourceId);
        if (!current) return true;
        if (current.stale) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateTeamsSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope, address, resourceId }) => {
        invalidateTeamCredentialResourceSnapshot(scope, address, resourceId);
    },
    prepareWake: teamCredentialResourcesPrepareWake,
    matchesWake: teamCredentialResourcesMatchWake,
});

type TeamCredentialResourceCatalogTarget = ScopedLoadTarget & Readonly<{
    scope: ServerAccountScope;
    address: TeamCredentialCatalogAddress;
    application?: TeamCredentialProviderApplicationQueryV1;
    executionMachineId?: string;
    resourceId?: string;
    plannedSession?: PlannedSessionTeamCredentialContextV1;
    includeOwnBrokeredTeamShares?: true;
}>;

function credentialResourceCatalogTargetFor(
    scope: ServerAccountScope,
    address: TeamCredentialCatalogAddress,
    application?: TeamCredentialProviderApplicationQueryV1,
    executionMachineId?: string,
    resourceId?: string,
    plannedSession?: PlannedSessionTeamCredentialContextV1,
    includeOwnBrokeredTeamShares?: true,
): TeamCredentialResourceCatalogTarget | null {
    if (scope.serverId !== address.serverId) return null;
    return {
        key: `credential-catalog:${teamCredentialResourceCatalogKey(scope, address, application, executionMachineId, resourceId, plannedSession, includeOwnBrokeredTeamShares)}`,
        serverId: scope.serverId,
        scope,
        address,
        ...(application ? { application } : {}),
        ...(executionMachineId ? { executionMachineId } : {}),
        ...(resourceId ? { resourceId } : {}),
        ...(plannedSession ? { plannedSession } : {}),
        ...(includeOwnBrokeredTeamShares ? { includeOwnBrokeredTeamShares } : {}),
    };
}

type CredentialCatalogLoad = ScopedSnapshotLoad<TeamCredentialResourceCatalogTarget>;

async function loadCredentialCatalogWave(
    group: readonly CredentialCatalogLoad[],
    executionMachineId: string | undefined,
    signal: AbortSignal,
): Promise<void> {
    const projections = new Map<string | null, {
        application: TeamCredentialProviderApplicationQueryV1 | undefined;
        loads: CredentialCatalogLoad[];
        resourcesByTeam: Map<string | null, TeamCredentialResourceCatalogEntryV1[]>;
    }>();
    for (const load of group) {
        const application = load.target.application;
        const key = application ? teamCredentialProviderApplicationKeyV1(application) : null;
        const projection = projections.get(key);
        if (projection) projection.loads.push(load);
        else projections.set(key, { application, loads: [load], resourcesByTeam: new Map() });
    }
    const applicationProjections = [...projections.values()].flatMap(projection =>
        projection.application ? [{ ...projection, application: projection.application }] : []);
    const generic = projections.get(null);
    const batch = projections.size > 1;
    const audience = new Set(group.map(load => load.target.address.teamId));
    const teamIds = [...audience].filter(teamId => teamId !== null);
    let includeAccountShares: true | undefined = audience.has(null) ? true : undefined;
    const { scope, plannedSession, includeOwnBrokeredTeamShares } = group[0]!.target;
    const failures = new Map<string, HomeDomainFailure>();
    const shouldContinue = () => group.some(load => load.context.isCurrent());
    let failure: HomeDomainFailure | undefined;
    let cursor: string | null = null;
    try {
        do {
            if (!shouldContinue()) return;
            const application = applicationProjections[0]?.application;
            const outcome = await discoverEntitledTeamCredentialResources({
                scope, teamIds, includeAccountShares, signal, shouldContinue,
                ...(includeOwnBrokeredTeamShares ? { includeOwnBrokeredTeamShares: true as const } : {}),
                ...(executionMachineId ? { executionMachineId } : {}),
                ...(plannedSession ? { plannedSession } : {}),
                ...(batch ? { applications: applicationProjections.map(projection => projection.application) }
                    : application ? { application } : {}),
                ...(cursor ? { cursor } : {}),
            });
            if (outcome.kind === 'failed') {
                if (batch && !cursor && (outcome.failure.code === 'invalid_resource_input' || outcome.failure.kind === 'unsupported')) {
                    await Promise.all([...projections.values()].map(projection =>
                        loadCredentialCatalogWave(projection.loads, projection.application ? executionMachineId : undefined, signal)));
                    return;
                }
                failure = outcome.failure;
                break;
            }
            includeAccountShares = outcome.includeAccountShares;
            const { applicationPages, resources, failures: refusals, nextCursor } = outcome.value;
            if (batch && (applicationPages?.length !== applicationProjections.length
                || applicationPages.some(page => page.nextCursor !== nextCursor))) {
                failure = { kind: 'unknown', retryable: true, code: null };
                break;
            }
            for (const refusal of refusals) {
                // An Account-share refusal is scoped to one resource, so it cannot fail this catalog.
                if (refusal.teamId === null) continue;
                failures.set(refusal.teamId, homeDomainFailureFromActionFailure({ errorCode: refusal.error },
                    'teams.credentials.entitled.list'));
            }
            for (const [index, projection] of applicationProjections.entries()) {
                appendCredentialCatalogRows(projection.resourcesByTeam, applicationPages ? applicationPages[index]!.resources : resources);
            }
            if (generic) appendCredentialCatalogRows(generic.resourcesByTeam, resources);
            cursor = nextCursor;
        } while (cursor !== null);
    } catch {
        failure = { kind: 'unknown', retryable: true, code: null };
    }
    const observedAt = Date.now();
    applyTeamCredentialResourceCatalogWave([...projections.values()].flatMap(({ loads, resourcesByTeam }) =>
        loads.filter(load => load.context.isCurrent()).map(({ target }) => {
            const teamId = target.address.teamId;
            const refused = teamId === null ? failure : failures.get(teamId) ?? failure;
            return refused
                ? { ...target, kind: 'failure' as const, error: toSnapshotError(refused) }
                : { ...target, kind: 'success' as const, resources: resourcesByTeam.get(teamId) ?? [], observedAt };
        })));
}

function appendCredentialCatalogRows(
    byTeam: Map<string | null, TeamCredentialResourceCatalogEntryV1[]>,
    rows: readonly TeamCredentialResourceCatalogEntryV1[],
): void {
    for (const row of rows) {
        const resources = byTeam.get(row.teamId);
        if (resources) resources.push(row);
        else byTeam.set(row.teamId, [row]);
    }
}

const credentialResourceCatalogLoader = createScopedSnapshotLoader<TeamCredentialResourceCatalogTarget>({
    // Same retention as the directory: a catalog changes only through its Teams/credential wake.
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    loadGroupKey: (target) => target.resourceId !== undefined ? target.key
        : `${serverAccountScopeKeySuffix(target.scope)}${target.plannedSession ? JSON.stringify(target.plannedSession) : ''}:${target.includeOwnBrokeredTeamShares === true}`,
    loadMany: async (loads, signal) => {
        const group = loads.filter(load => !load.context.signal.aborted);
        if (group.length === 0) return;
        applyTeamCredentialResourceCatalogWave(group.map(({ target }) => ({ ...target, kind: 'start' })));
        const { target, context } = group[0]!;
        const { scope, address, resourceId } = target;
        if (resourceId !== undefined) {
            // An exact recipient request is admitted by the same Action as discovery.
            // The Home selects a single persisted resource and returns its reader envelope.
            const read = async (observeSource: boolean): Promise<TeamCredentialResourceCatalogUpdate> => {
                const outcome = await runTeamAction({
                    scope,
                    actionId: 'teams.credentials.entitled.list',
                    input: { teamId: address.teamId, resourceId, ...(observeSource ? { observeSource: true as const } : {}) },
                    parse: value => TeamCredentialResourceEntitledPageV1Schema.parse(value),
                    executorOptions: { homeDomainReadCurrentness: context.isCurrent },
                    signal,
                }).catch(() => null);
                return outcome?.kind === 'succeeded'
                    ? { ...target, kind: 'success', observedAt: Date.now(), resources: outcome.value.resources.filter(
                        row => row.id === resourceId && row.teamId === address.teamId,
                    ) }
                    : { ...target, kind: 'failure', error: outcome ? toSnapshotError(outcome.failure)
                        : { kind: 'unknown', retryable: true, code: null } };
            };
            // A reload keeps what it shows until the sharer's computer has answered again.
            const known = Boolean(getTeamCredentialResourceCatalogSnapshot(scope, address, undefined, undefined, resourceId)?.data?.length);
            const first = await read(known);
            if (!context.isCurrent()) return;
            if (known || first.kind !== 'success' || !first.resources.some(isTeamCredentialSourceUnobserved)) {
                applyTeamCredentialResourceCatalogWave([first]);
                return;
            }
            // The share shows at once; whether its connection works comes when its owner's computer answers.
            applyTeamCredentialResourceCatalogWave([first, { ...target, kind: 'start' }]);
            const observed = await read(true);
            if (!context.isCurrent()) return;
            applyTeamCredentialResourceCatalogWave([observed]);
            return;
        }
        const demands = new Map<string, CredentialCatalogLoad[]>();
        for (const load of group) {
            const key = JSON.stringify([load.target.executionMachineId ?? null, load.target.application ?? null, load.target.includeOwnBrokeredTeamShares === true]);
            const demand = demands.get(key);
            if (demand) demand.push(load);
            else demands.set(key, [load]);
        }
        const waves = new Map<string, { teamSet: string; machine?: string; loads: CredentialCatalogLoad[] }>();
        let generic: { teamSet: string; loads: CredentialCatalogLoad[] } | undefined;
        for (const loads of demands.values()) {
            const { executionMachineId, application } = loads[0]!.target;
            const teamSet = JSON.stringify([[...new Set(loads.map(load => load.target.address.teamId))].sort(), loads[0]!.target.includeOwnBrokeredTeamShares === true]);
            if (!application && executionMachineId === undefined) {
                generic = { teamSet, loads };
                continue;
            }
            const key = JSON.stringify([teamSet, executionMachineId ?? null]);
            const wave = waves.get(key);
            if (wave) wave.loads.push(...loads);
            else waves.set(key, { teamSet, machine: executionMachineId, loads: [...loads] });
        }
        // Only equal audience sets share an application projection. Generic rows
        // have no placement demand and may share any one matching wave.
        if (generic) {
            const { teamSet, loads } = generic;
            const matching = [...waves.values()].find(wave => wave.teamSet === teamSet
                && wave.loads.some(load => load.target.application !== undefined));
            if (matching) matching.loads.unshift(...loads);
            else waves.set(teamSet, { teamSet, loads });
        }
        await Promise.all([...waves.values()].map(({ machine, loads }) =>
            loadCredentialCatalogWave(loads, machine, signal)));
    },
    shouldLoadOnObserve: ({ scope, address, application, executionMachineId, resourceId, plannedSession, includeOwnBrokeredTeamShares }) => {
        const current = getTeamCredentialResourceCatalogSnapshot(scope, address, application, executionMachineId, resourceId, plannedSession, includeOwnBrokeredTeamShares);
        if (!current) return true;
        if (current.stale) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateTeamsSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope, address, application, executionMachineId, resourceId, plannedSession, includeOwnBrokeredTeamShares }, reason) => {
        invalidateTeamCredentialResourceCatalog(scope, address, application, { retainSelection: reason === 'reload' }, executionMachineId, resourceId, plannedSession, includeOwnBrokeredTeamShares);
    },
    prepareWake: teamCredentialResourcesPrepareWake,
    matchesWake: teamCredentialResourcesMatchWake,
});

/** Observes one Team's shared credential resources under its exact Home Account scope. */
export function observeTeamCredentialResources(
    scope: ServerAccountScope,
    address: TeamAddress,
    filter: TeamCredentialResourceListFilterV1 = 'all',
): () => void {
    const target = credentialResourcesTargetFor(scope, address, filter);
    return target ? credentialResourcesLoader.observe(target) : () => {};
}

/** Observes one exact resource without making detail routes own list pagination. */
export function observeTeamCredentialResource(
    scope: ServerAccountScope,
    address: TeamAddress,
    resourceId: string,
): () => void {
    const target = credentialResourceTargetFor(scope, address, resourceId);
    return target ? credentialResourceLoader.observe(target) : () => {};
}

/** Explicitly retries one exact resource administration read. */
export async function refreshTeamCredentialResource(
    scope: ServerAccountScope,
    address: TeamAddress,
    resourceId: string,
): Promise<void> {
    const target = credentialResourceTargetFor(scope, address, resourceId);
    if (!target) return;
    await credentialResourceLoader.refresh(target);
}

/** Observes the recipient catalog for one Account or Team audience and application. */
export function observeTeamCredentialResourceCatalog(
    scope: ServerAccountScope,
    address: TeamCredentialCatalogAddress,
    application?: TeamCredentialProviderApplicationQueryV1,
    executionMachineId?: string,
    resourceId?: string,
    plannedSession?: PlannedSessionTeamCredentialContextV1,
    includeOwnBrokeredTeamShares?: true,
): () => void {
    const target = credentialResourceCatalogTargetFor(scope, address, application, executionMachineId, resourceId, plannedSession, includeOwnBrokeredTeamShares);
    return target ? credentialResourceCatalogLoader.observe(target) : () => {};
}

/** Explicitly retries only the recipient catalog, without taking list ownership. */
export async function refreshTeamCredentialResourceCatalog(
    scope: ServerAccountScope,
    address: TeamCredentialCatalogAddress,
    application?: TeamCredentialProviderApplicationQueryV1,
    executionMachineId?: string,
    resourceId?: string,
    plannedSession?: PlannedSessionTeamCredentialContextV1,
    includeOwnBrokeredTeamShares?: true,
): Promise<void> {
    const target = credentialResourceCatalogTargetFor(scope, address, application, executionMachineId, resourceId, plannedSession, includeOwnBrokeredTeamShares);
    if (!target) return;
    await credentialResourceCatalogLoader.refresh(target);
}

/** Explicitly re-reads one Team's shared credential resources. */
export async function refreshTeamCredentialResources(
    scope: ServerAccountScope,
    address: TeamAddress,
    filter: TeamCredentialResourceListFilterV1 = 'all',
): Promise<void> {
    const target = credentialResourcesTargetFor(scope, address, filter);
    if (target) await credentialResourcesLoader.refresh(target);
}

/** Continues the resource sequence without discarding pages already shown. */
export async function loadMoreTeamCredentialResources(
    scope: ServerAccountScope,
    address: TeamAddress,
    filter: TeamCredentialResourceListFilterV1 = 'all',
): Promise<void> {
    const target = credentialResourcesTargetFor(scope, address, filter);
    if (!target) return;
    const cursor = getTeamCredentialResourcesSnapshot(scope, address, target.queryKey)?.nextCursor ?? null;
    if (!cursor || paginating.has(target.key)) return;

    paginating.add(target.key);
    try {
        await credentialResourcesLoader.readContinuation(target, async signal => {
            const outcome = await listTeamCredentialResources({ scope, address, cursor, filter, signal });
            if (signal.aborted) return;
            if ((getTeamCredentialResourcesSnapshot(scope, address, target.queryKey)?.nextCursor ?? null) !== cursor) return;
            if (outcome.kind === 'succeeded') {
                const current = getTeamCredentialResourcesSnapshot(scope, address, target.queryKey);
                applyTeamCredentialResourcesPage({
                    scope,
                    address,
                    queryKey: target.queryKey,
                    resources: outcome.value.resources,
                    nextCursor: outcome.value.nextCursor,
                    viewer: outcome.value.viewer,
                    observedAt: Date.now(),
                    append: true,
                    current: current?.stale === false,
                });
                return;
            }
            applyTeamCredentialResourcesFailure({
                scope,
                address,
                queryKey: target.queryKey,
                error: toSnapshotError(outcome.failure),
                append: true,
            });
        });
    } finally {
        paginating.delete(target.key);
    }
}

/** Observes one Team's Groups for one archive filter under the exact Home Account scope. */
export function observeTeamGroups(
    scope: ServerAccountScope,
    address: TeamAddress,
    archived: 'active' | 'archived',
): () => void {
    const target = groupsTargetFor(scope, address, archived);
    return target ? groupsLoader.observe(target) : () => {};
}

/** Explicitly revalidates one Team's loaded Groups range from its first page. */
export async function refreshTeamGroups(
    scope: ServerAccountScope,
    address: TeamAddress,
    archived: 'active' | 'archived',
    signal?: AbortSignal,
): Promise<void> {
    const target = groupsTargetFor(scope, address, archived);
    if (!target) return;
    await groupsLoader.refresh(target, signal);
}

/** Observes one exact Group under the Home, Account and Team that own it. */
export function observeTeamGroup(
    scope: ServerAccountScope,
    address: TeamAddress,
    groupId: string,
): () => void {
    const target = groupTargetFor(scope, address, groupId);
    return target ? groupLoader.observe(target) : () => {};
}

/** Explicitly retries one exact Group detail read. */
export async function refreshTeamGroup(
    scope: ServerAccountScope,
    address: TeamAddress,
    groupId: string,
): Promise<void> {
    const target = groupTargetFor(scope, address, groupId);
    if (!target) return;
    await groupLoader.refresh(target);
}

/**
 * Continues the Groups sequence, with the same position check the Team directory
 * uses: a refresh may have replaced the sequence while this page was in flight,
 * and appending a page that continues a position the list has left would
 * duplicate rows and hand the reader a cursor into a sequence that is gone.
 */
export async function loadMoreTeamGroups(
    scope: ServerAccountScope,
    address: TeamAddress,
    archived: 'active' | 'archived',
): Promise<void> {
    const target = groupsTargetFor(scope, address, archived);
    if (!target) return;
    const cursor = getTeamGroupsSnapshot(scope, address, target.queryKey)?.nextCursor ?? null;
    if (!cursor || paginating.has(target.key)) return;

    paginating.add(target.key);
    try {
        await groupsLoader.readContinuation(target, async signal => {
            const result = await listTeamGroups({ scope, address, archived, cursor, signal });
            if (signal.aborted) return;
            if ((getTeamGroupsSnapshot(scope, address, target.queryKey)?.nextCursor ?? null) !== cursor) return;

            if (result.kind === 'succeeded') {
                applyTeamGroupsPage({
                    scope,
                    address,
                    queryKey: target.queryKey,
                    items: result.value.items,
                    nextCursor: result.value.nextCursor,
                    observedAt: Date.now(),
                    append: true,
                });
                return;
            }
            applyTeamGroupsFailure({
                scope,
                address,
                queryKey: target.queryKey,
                error: toSnapshotError(result.failure),
            });
        });
    } finally {
        paginating.delete(target.key);
    }
}

/** Test-only reset of the engine's observation, single-flight and paging state. */
export function resetTeamsDirectoryEngineForTests(): void {
    loader.resetForTests();
    teamLoader.resetForTests();
    sharedSummaryLoader.resetForTests();
    groupsLoader.resetForTests();
    membersLoader.resetForTests();
    groupLoader.resetForTests();
    credentialResourcesLoader.resetForTests();
    credentialResourceLoader.resetForTests();
    credentialResourceCatalogLoader.resetForTests();
    paginating.clear();
    directoryContinuations.clear();
}
