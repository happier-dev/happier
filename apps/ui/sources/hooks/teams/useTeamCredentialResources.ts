import * as React from 'react';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { useSavedSecretCatalogEntries } from '@/components/secrets/useSavedSecretCatalog';
import type {
    TeamCredentialResourceListFilterV1,
    TeamCredentialResourceActivityEventV1,
    TeamCredentialResourceCatalogEntryV1,
    TeamCredentialResourceSummaryV1,
    TeamCredentialViewerCapabilitiesV1,
    TeamCredentialUsageLimitV1,
    TeamCredentialUsageQueryInputV1,
    TeamCredentialUsageQueryResultV1,
    TeamCredentialSourceCandidateV1,
    TeamCredentialSourceCandidateListOutputV1,
    TeamCredentialRequestPolicySupportInputV1,
    TeamCredentialRequestPolicySupportOutputV1,
} from '@happier-dev/protocol/teams';
import { teamCredentialResourcesQueryKeyV1, mergeTeamCredentialUsagePages } from '@happier-dev/protocol/teams';
import type { HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { homeDomainFailureFromSnapshotError } from '@/sync/domains/teams/teamSnapshotFailure';
import { getUsagePeriodDefinition, type UsagePeriod } from '@/sync/api/account/usagePeriods';
import { resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { homeDomainActionFailureFromDomainFailure, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import {
    areServerAccountScopesEqual,
    readServerAccountScopeOwnerLifetime,
    serverAccountScopedResourceKey,
    type ServerAccountScope,
    type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { serverAccountScopedTeamResourceKey, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import type { TeamCredentialCatalogAddress } from '@/sync/domains/teams/teamCredentialCatalogAddress';
import type { TeamCredentialUnencryptedMember } from '@/sync/domains/teams/teamCredentialShareContract';
import {
    loadMoreTeamCredentialResources,
    observeTeamCredentialResource,
    observeTeamCredentialResourceCatalog,
    observeTeamCredentialResources,
    refreshTeamCredentialResources,
    refreshTeamCredentialResource,
    refreshTeamCredentialResourceCatalog,
} from '@/sync/engine/teams/teamsDirectoryEngine';
import { subscribeTeamCredentialUsageChanged } from '@/sync/engine/teams/teamCredentialUsageChanges';
import {
    listTeamCredentialActivity,
    listTeamCredentialSourceCandidates,
    listTeamCredentialUsageLimits,
    queryTeamCredentialUsage,
    getTeamCredentialRequestPolicySupport,
} from '@/sync/ops/teams/teamCredentialOperations';
import {
    getTeamCredentialResourceCatalogSnapshot,
    getTeamCredentialResourceSnapshot,
    getTeamCredentialResourcesSnapshot,
    readTeamCredentialResource,
    subscribeTeamsSnapshots,
    teamCredentialActivityPages,
    teamCredentialLimitObservations,
    teamCredentialLimitsObservationKey,
    teamCredentialSourceCandidateObservations,
    teamCredentialUsageObservations,
} from '@/sync/store/teams/teamsSnapshots';

import { useTeamObservedPagedList } from './useTeamObservedPagedList';
import { useTeamPagedList, type TeamPagedList } from './useTeamPagedList';
import {
    composeTeamCredentialProviderSourceOffer,
    type TeamCredentialSourceCandidatePresentationV1,
} from './composeTeamCredentialProviderSourceOffer';
import type { TeamCredentialProviderSourceOfferV1 } from './useTeamCredentialProviderSourceOffers';

/**
 * One Team's shared credential resources, and what this viewer may do with them.
 *
 * Administration rows and viewer capabilities remain one Home answer. Recipient
 * choices load independently through useTeamCredentialResourceCatalog. Neither
 * authority is reconstructed from a role, a custodian id or a Team capability.
 * `viewer` is `null` until the administration read answers,
 * so management entry points stay hidden while that question is open.
 */
export type TeamCredentialResourcesProjection = Readonly<{
    rows: readonly TeamCredentialResourceSummaryV1[];
    viewer: TeamCredentialViewerCapabilitiesV1 | null;
    status: 'loading' | 'refreshing' | 'ready' | 'error';
    /** Retained rows cannot prove absence while their snapshot is stale. */
    isCurrent: boolean;
    error: HomeDomainFailure | null;
    hasMore: boolean;
    loadMore: () => Promise<void>;
    retry: () => Promise<void>;
    reload: () => Promise<void>;
}>;

const NO_RESOURCES: readonly TeamCredentialResourceSummaryV1[] = Object.freeze([]);
const NO_CATALOG: readonly TeamCredentialResourceCatalogEntryV1[] = Object.freeze([]);

export type TeamCredentialResourceProjection = Readonly<{
    resource: TeamCredentialResourceSummaryV1 | null;
    status: 'loading' | 'refreshing' | 'ready' | 'error';
    isCurrent: boolean;
    resolved: boolean;
    error: HomeDomainFailure | null;
    reload: () => Promise<void>;
}>;

/** One exact administration resource, independent of list pagination. */
export function useTeamCredentialResource(params: Readonly<{
    scope: ServerAccountScope | null;
    address: TeamAddress | null;
    resourceId: string;
    enabled: boolean;
}>): TeamCredentialResourceProjection {
    const { scope, address, resourceId } = params;
    const serverId = scope?.serverId ?? '';
    const accountId = scope?.accountId ?? '';
    const addressServerId = address?.serverId ?? '';
    const teamId = address?.teamId ?? '';
    const active = params.enabled && scope !== null && address !== null && resourceId !== '';

    React.useEffect(() => {
        if (!active) return;
        return observeTeamCredentialResource({ serverId, accountId }, { serverId: addressServerId, teamId }, resourceId);
    }, [active, serverId, accountId, addressServerId, teamId, resourceId]);

    const subscribe = React.useCallback((listener: () => void) =>
        subscribeTeamsSnapshots(listener, { scopes: scope ? [scope] : [], slices: ['credentialResources'] }), [scope]);
    const snapshot = React.useSyncExternalStore(
        subscribe,
        () => (active ? getTeamCredentialResourceSnapshot(scope, address, resourceId) : null),
        () => null,
    );
    const resource = snapshot?.status === 'error' && snapshot.error?.retryable === false
        ? null
        : snapshot?.data ?? (active ? readTeamCredentialResource(scope, address, resourceId) : null);
    const reload = React.useCallback(async () => {
        if (!active) return;
        await refreshTeamCredentialResource({ serverId, accountId }, { serverId: addressServerId, teamId }, resourceId);
    }, [active, serverId, accountId, addressServerId, teamId, resourceId]);

    return React.useMemo(() => Object.freeze({
        resource,
        status: snapshot?.status ?? 'loading',
        isCurrent: snapshot?.status === 'ready' && snapshot.stale === false,
        resolved: snapshot?.status === 'ready'
            || (snapshot?.status === 'error' && snapshot.error?.retryable === false),
        error: snapshot?.error ? homeDomainFailureFromSnapshotError(snapshot.error) : null,
        reload,
    }), [resource, snapshot, reload]);
}

export type TeamCredentialResourceCatalogProjection = Readonly<{
    resources: readonly TeamCredentialResourceCatalogEntryV1[];
    isCurrent: boolean;
    resolved: boolean;
    error: HomeDomainFailure | null;
    reload: () => Promise<void>;
}>;

/** The independent least-privilege recipient catalog used by inventory and exact read-only detail. */
export function useTeamCredentialResourceCatalog(params: Readonly<{
    scope: ServerAccountScope | null;
    address: TeamCredentialCatalogAddress | null;
    enabled: boolean;
    /** Requires only this row and its recipient envelope. */
    resourceId?: string;
}>): TeamCredentialResourceCatalogProjection {
    const { scope, address, resourceId } = params;
    const serverId = scope?.serverId ?? '';
    const accountId = scope?.accountId ?? '';
    const addressServerId = address?.serverId ?? '';
    const teamId = address?.teamId ?? null;
    const active = params.enabled && scope !== null && address !== null && resourceId !== '';
    React.useEffect(() => {
        if (!active) return;
        return observeTeamCredentialResourceCatalog({ serverId, accountId }, { serverId: addressServerId, teamId }, undefined, undefined, resourceId);
    }, [active, serverId, accountId, addressServerId, teamId, resourceId]);
    const subscribeCatalog = React.useCallback((listener: () => void) => subscribeTeamsSnapshots(listener, {
        scope: active ? { serverId, accountId } : null,
        credentialCatalogs: [{ address: { serverId: addressServerId, teamId }, resourceId }],
    }), [active, serverId, accountId, addressServerId, teamId, resourceId]);
    const snapshot = React.useSyncExternalStore(
        subscribeCatalog,
        () => (active ? getTeamCredentialResourceCatalogSnapshot(scope, address, undefined, undefined, resourceId) : null),
        () => null,
    );
    const reload = React.useCallback(async () => {
        if (!active) return;
        await refreshTeamCredentialResourceCatalog({ serverId, accountId }, { serverId: addressServerId, teamId }, undefined, undefined, resourceId);
    }, [active, serverId, accountId, addressServerId, teamId, resourceId]);
    return React.useMemo(() => Object.freeze({
        resources: snapshot?.data ?? NO_CATALOG,
        isCurrent: snapshot?.status === 'ready' && snapshot.stale === false,
        resolved: snapshot?.status === 'ready'
            || (snapshot?.status === 'error' && snapshot.error?.retryable === false),
        error: snapshot?.error ? homeDomainFailureFromSnapshotError(snapshot.error) : null,
        reload,
    }), [snapshot, reload]);
}

export function useTeamCredentialResources(params: Readonly<{
    scope: ServerAccountScope | null;
    address: TeamAddress | null;
    enabled: boolean;
    filter?: TeamCredentialResourceListFilterV1;
}>): TeamCredentialResourcesProjection {
    const { scope, address, enabled, filter = 'all' } = params;
    const serverId = scope?.serverId ?? '';
    const accountId = scope?.accountId ?? '';
    const addressServerId = address?.serverId ?? '';
    const teamId = address?.teamId ?? '';
    const active = enabled && scope !== null && address !== null;
    const queryKey = address && filter !== 'all'
        ? teamCredentialResourcesQueryKeyV1({
            teamId: address.teamId,
            filter,
        })
        : '';

    React.useEffect(() => {
        if (!active) return;
        return observeTeamCredentialResources({ serverId, accountId }, { serverId: addressServerId, teamId }, filter);
    }, [active, serverId, accountId, addressServerId, teamId, filter]);

    const subscribe = React.useCallback((listener: () => void) =>
        active ? subscribeTeamsSnapshots(listener, { scopes: [scope], slices: ['credentialResources'] }) : () => {}, [active, scope]);
    const snapshot = React.useSyncExternalStore(
        subscribe,
        () => (active ? getTeamCredentialResourcesSnapshot(scope, address, queryKey) : null),
        () => null,
    );

    const reload = React.useCallback(async () => {
        if (!active) return;
        await refreshTeamCredentialResources({ serverId, accountId }, { serverId: addressServerId, teamId }, filter);
    }, [active, serverId, accountId, addressServerId, teamId, filter]);

    const [loadingMore, setLoadingMore] = React.useState(false);
    const loadMore = React.useCallback(async () => {
        if (!active) return;
        setLoadingMore(true);
        try {
            await loadMoreTeamCredentialResources({ serverId, accountId }, { serverId: addressServerId, teamId }, filter);
        } finally {
            setLoadingMore(false);
        }
    }, [active, serverId, accountId, addressServerId, teamId, filter]);
    const hasMore = (snapshot?.nextCursor ?? null) !== null;
    const retry = hasMore && snapshot?.data
        ? loadMore
        : reload;

    return React.useMemo(() => Object.freeze({
        rows: snapshot?.data ?? NO_RESOURCES,
        viewer: snapshot?.viewer ?? null,
        // A refresh over rows already on screen is not a loading state: the
        // previous resources stay rendered and are marked stale.
        status: loadingMore
            ? 'refreshing' as const
            : snapshot === null || snapshot.status === 'loading'
            ? 'loading' as const
            : snapshot.status,
        isCurrent: snapshot?.status === 'ready' && snapshot.stale === false,
        error: snapshot?.error ? homeDomainFailureFromSnapshotError(snapshot.error) : null,
        hasMore,
        loadMore,
        retry,
        reload,
    }), [snapshot, loadingMore, hasMore, loadMore, retry, reload]);
}

/**
 * One resource's administrative history.
 *
 * The Activity route reads the history on demand, showing its previously
 * observed range while the fresh read is pending.
 */
export function useTeamCredentialActivity(params: Readonly<{
    scope: ServerAccountScope | null;
    resourceId: string;
    enabled: boolean;
}>): TeamPagedList<TeamCredentialResourceActivityEventV1> {
    const serverId = params.scope?.serverId ?? '';
    const accountId = params.scope?.accountId ?? '';
    const { resourceId } = params;

    const loadPage = React.useCallback(
        async (cursor: string | null, signal: AbortSignal) => {
            const outcome = await listTeamCredentialActivity({
                scope: { serverId, accountId },
                resourceId,
                cursor,
                signal,
            });
            return outcome.kind === 'succeeded'
                ? Object.freeze({
                    kind: 'succeeded' as const,
                    value: outcome.value,
                })
                : Object.freeze({ kind: 'failed' as const, failure: outcome.failure });
        },
        [serverId, accountId, resourceId],
    );

    return useTeamObservedPagedList<TeamCredentialResourceActivityEventV1>({
        scope: params.scope,
        observations: teamCredentialActivityPages,
        key: params.scope
            ? serverAccountScopedResourceKey(params.scope, 'team-credential-activity', resourceId)
            : '',
        enabled: params.enabled && serverId !== '' && accountId !== '' && resourceId !== '',
        loadPage,
    });
}

export type TeamCredentialSourceCandidatesProjection = Readonly<{
    candidates: readonly TeamCredentialSourceCandidatePresentationV1[];
    /**
     * The source families this Home can pin at all. A family missing from this
     * list is unsupported here, which is a different answer from owning none of
     * them and is why the chooser is told both.
     */
    supportedKinds: readonly TeamCredentialSourceCandidateV1['source']['kind'][];
    brokerPresentation: TeamCredentialSourceCandidateListOutputV1['brokerPresentation'];
    /** The Team's people without encryption; empty when the sharer doesn't use it either. */
    unencryptedMembers: readonly TeamCredentialUnencryptedMember[];
    status: 'loading' | 'ready' | 'error';
    hasObservation: boolean;
    error: HomeDomainFailure | null;
    reload: () => Promise<void>;
}>;

const NO_UNENCRYPTED_MEMBERS: readonly TeamCredentialUnencryptedMember[] = Object.freeze([]);
const NO_CANDIDATES: readonly TeamCredentialSourceCandidateV1[] = Object.freeze([]);
const NO_KINDS: readonly TeamCredentialSourceCandidateV1['source']['kind'][] = Object.freeze([]);
const NO_BROKER_PRESENTATION: TeamCredentialSourceCandidateListOutputV1['brokerPresentation'] = Object.freeze({
    selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [],
});

/** Source choices retain the Home answer for display while the picker revalidates it. */
export function useTeamCredentialSourceCandidates(params: Readonly<{
    scope: ServerAccountScope | null;
    address: Readonly<{ serverId: string; teamId: string | null }> | null;
    enabled: boolean;
    providerSourceOffers?: readonly TeamCredentialProviderSourceOfferV1[];
}>): TeamCredentialSourceCandidatesProjection {
    const requestEpoch = React.useRef(0);
    const request = React.useRef<AbortController | null>(null);
    const [state, setState] = React.useState<Readonly<{
        key: string;
        lifetime: ServerAccountScopeLifetime;
        result: TeamCredentialSourceCandidateListOutputV1 | null;
        status: TeamCredentialSourceCandidatesProjection['status'];
        error: HomeDomainFailure | null;
    }> | null>(null);
    const { scope, address } = params;
    const active = params.enabled && scope !== null && address !== null && scope.serverId === address.serverId;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(active ? scope.serverId : null);
    const currentBinding = binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, scope) ? binding : null;
    const key = !active ? '' : address.teamId === null
        ? serverAccountScopedResourceKey(scope, 'credential-source-candidates')
        : serverAccountScopedTeamResourceKey(scope, { serverId: address.serverId, teamId: address.teamId }, 'credential-source-candidates');
    const mounted = active && state?.key === key && state.lifetime.isCurrent() ? state : null;
    const retained = active && (currentBinding || resolution.kind === 'resolving')
        ? teamCredentialSourceCandidateObservations.get(key) : undefined;
    const result = currentBinding && mounted ? mounted.result : retained;
    const status = currentBinding && mounted ? mounted.status : 'loading';
    const error = currentBinding && mounted ? mounted.error : null;

    const load = React.useCallback(async () => {
        if (!active || !currentBinding?.isCurrent() || !address) return;
        const epoch = ++requestEpoch.current;
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        const lifetime = readServerAccountScopeOwnerLifetime(currentBinding);
        const previous = teamCredentialSourceCandidateObservations.get(key) ?? null;
        setState({ key, lifetime, result: previous, status: 'loading', error: null });
        const outcome = await listTeamCredentialSourceCandidates({ scope: currentBinding.scope, address, signal: controller.signal }).catch(error => {
            if (controller.signal.aborted) return null;
            throw error;
        });
        if (!outcome || epoch !== requestEpoch.current || !currentBinding.isCurrent()) return;
        if (outcome.kind === 'succeeded') {
            teamCredentialSourceCandidateObservations.apply(key, currentBinding, outcome.value);
            setState({ key, lifetime, result: outcome.value, status: 'ready', error: null });
            return;
        }
        const withdrawn = isAuthoritativeScopedSnapshotRefusalKind(outcome.failure.kind)
            || outcome.failure.code === 'feature_disabled'
            || outcome.failure.code === 'team_authentication_policy_unavailable';
        if (withdrawn) teamCredentialSourceCandidateObservations.apply(key, currentBinding, null);
        setState({ key, lifetime, result: withdrawn ? null : previous, status: 'error', error: outcome.failure });
    }, [active, address, currentBinding, key]);

    React.useEffect(() => {
        void load();
        return () => { requestEpoch.current += 1; request.current?.abort(); };
    }, [load]);

    const savedRefs = React.useMemo(() => result?.candidates.flatMap(({ source }) => source.kind === 'saved_secret'
        ? [formatSharedSavedSecretRefV1(source.resourceId)] : []) ?? [], [result]);
    const savedEntries = useSavedSecretCatalogEntries({ scope: savedRefs.length ? scope : null, refs: savedRefs });
    return React.useMemo(() => {
        const byRef = new Map(savedEntries.filter(entry => entry.relationship === 'owner').map(entry => [entry.ref, entry]));
        const candidates = result?.candidates.flatMap(candidate => {
            const { source } = candidate;
            if (source.kind !== 'saved_secret') return [candidate];
            const entry = byRef.get(formatSharedSavedSecretRefV1(source.resourceId));
            return entry?.name && entry.revision === source.resourceRevision ? [{ ...candidate, label: entry.name }] : [];
        }) ?? NO_CANDIDATES;
        return Object.freeze({
            candidates: composeTeamCredentialProviderSourceOffer(
                candidates,
                result?.supportedKinds.includes('provider_connection')
                    ? params.providerSourceOffers ?? []
                    : [],
            ),
            supportedKinds: result?.supportedKinds ?? NO_KINDS,
            brokerPresentation: result?.brokerPresentation ?? NO_BROKER_PRESENTATION,
            unencryptedMembers: result?.unencryptedMembers ?? NO_UNENCRYPTED_MEMBERS,
            hasObservation: result != null,
            status,
            error,
            reload: load,
        });
    }, [error, load, params.providerSourceOffers, result, savedEntries, status]);
}

export type TeamCredentialRequestPolicySupportProjection = Readonly<{
    result: TeamCredentialRequestPolicySupportOutputV1 | null;
    status: 'loading' | 'ready' | 'error';
    error: HomeDomainFailure | null;
    reload: () => Promise<void>;
}>;

/** On-demand support projected by the exact source owner; never inferred by the client. */
export function useTeamCredentialRequestPolicySupport(params: Readonly<{
    scope: ServerAccountScope | null;
    input: TeamCredentialRequestPolicySupportInputV1 | null;
    enabled: boolean;
}>): TeamCredentialRequestPolicySupportProjection {
    const requestEpoch = React.useRef(0);
    const request = React.useRef<AbortController | null>(null);
    const [state, setState] = React.useState<Omit<TeamCredentialRequestPolicySupportProjection, 'reload'>>({
        result: null,
        status: 'loading',
        error: null,
    });
    const scope = params.scope;
    const inputKey = params.input === null ? '' : JSON.stringify(params.input);
    const inputRef = React.useRef(params.input);
    inputRef.current = params.input;
    const active = params.enabled && scope !== null && params.input !== null;
    const load = React.useCallback(async () => {
        const input = inputRef.current;
        if (!active || !scope || !input) return;
        const epoch = ++requestEpoch.current;
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        setState((previous) => ({ ...previous, status: 'loading', error: null }));
        const outcome = await getTeamCredentialRequestPolicySupport({ scope, input, signal: controller.signal }).catch(error => {
            if (controller.signal.aborted) return null;
            throw error;
        });
        if (!outcome || epoch !== requestEpoch.current) return;
        setState(outcome.kind === 'succeeded'
            ? { result: outcome.value, status: 'ready', error: null }
            : { result: null, status: 'error', error: outcome.failure });
    }, [active, inputKey, scope]);
    React.useEffect(() => {
        void load();
        return () => { requestEpoch.current += 1; request.current?.abort(); };
    }, [load]);
    return React.useMemo(() => ({ ...state, reload: load }), [load, state]);
}

const teamCredentialLimitId = (row: TeamCredentialUsageLimitV1) => row.id;

/** Limits are an on-demand read. Pending reviews can name a limit from the same observed revision. */
export function useTeamCredentialUsageLimits(params: Readonly<{
    scope: ServerAccountScope | null;
    resourceId: string;
    resourceRevision: number | null;
    enabled: boolean;
}>): TeamPagedList<TeamCredentialUsageLimitV1> {
    const { scope, resourceId, resourceRevision } = params;
    const active = params.enabled && scope !== null && resourceId !== '';
    const { binding } = useServerCredentialAccountScopeBinding(active ? scope.serverId : null);
    const currentBinding = binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, scope) ? binding : null;
    const key = scope ? teamCredentialLimitsObservationKey(scope, resourceId) : '';

    return useTeamPagedList<TeamCredentialUsageLimitV1>({
        key: JSON.stringify([key, currentBinding?.credentialKey, resourceRevision]),
        enabled: currentBinding !== null,
        getRowKey: teamCredentialLimitId,
        loadPage: async (cursor, signal) => {
            if (!currentBinding) return null;
            const outcome = await listTeamCredentialUsageLimits({ scope: currentBinding.scope, resourceId, cursor, signal });
            return outcome.kind === 'succeeded'
                ? { kind: 'succeeded', value: { items: outcome.value.limits, nextCursor: outcome.value.nextCursor } }
                : { kind: 'failed', failure: outcome.failure };
        },
        onStateChange: state => {
            if (!currentBinding) return;
            if (state.status === 'ready' && resourceRevision !== null) {
                teamCredentialLimitObservations.apply(key, currentBinding, { resourceRevision, limits: state.rows });
            } else if (state.error && isAuthoritativeScopedSnapshotRefusalKind(state.error.kind)) {
                teamCredentialLimitObservations.apply(key, currentBinding, null);
            }
        },
    });
}

type TeamCredentialUsageSelection = Readonly<{
    period: UsagePeriod;
    costMode: TeamCredentialUsageQueryInputV1['costMode'];
    breakdown: NonNullable<TeamCredentialUsageQueryInputV1['breakdown']> | null;
    endMs: number;
}>;
export type TeamCredentialUsageReadOrigin = Readonly<{
    signal?: AbortSignal;
    presentUser: boolean;
    executeRead: NonNullable<Parameters<typeof queryTeamCredentialUsage>[0]['executeRead']>;
}>;
type TeamCredentialUsageTarget = Pick<TeamCredentialUsageQueryInputV1, 'resourceId' | 'subject'>;

/** Team Usage requires explicit numeric bounds; its All range keeps the existing epoch contract. */
export function resolveTeamCredentialUsageStartTimeSeconds(period: UsagePeriod, nowMs: number): number {
    if (period === 'all') return 0;
    if (period === 'today') {
        const today = new Date(nowMs);
        today.setHours(0, 0, 0, 0);
        return Math.floor(today.getTime() / 1000);
    }
    return resolveUsageQueryPeriod({ period: { relative: period }, timeZoneOffsetMinutes: 0 }, nowMs).startMs! / 1000;
}

function teamCredentialUsageInput(target: TeamCredentialUsageTarget, selection: TeamCredentialUsageSelection): TeamCredentialUsageQueryInputV1 {
    return {
        ...target,
        startMs: resolveTeamCredentialUsageStartTimeSeconds(selection.period, selection.endMs) * 1000,
        endMs: selection.endMs,
        granularity: getUsagePeriodDefinition(selection.period).granularity,
        costMode: selection.costMode,
        ...(selection.breakdown === null ? {} : { breakdown: selection.breakdown }),
    };
}

export type TeamCredentialUsageProjection = Readonly<{
    input: TeamCredentialUsageQueryInputV1;
    selection: TeamCredentialUsageSelection;
    select: (selection: Partial<TeamCredentialUsageSelection>, origin?: TeamCredentialUsageReadOrigin) => Promise<ActionExecuteResult>;
    result: TeamCredentialUsageQueryResultV1 | null;
    status: 'loading' | 'ready' | 'error';
    /** A later page failed; the rows already shown are still authoritative. */
    partial: boolean;
    failedContinuation: boolean;
    /**
     * Whether `result` was produced by the query currently being asked.
     *
     * A retained result stays visible across a range or breakdown change so the
     * screen does not blank, but it is the previous query's answer. Anything
     * that stamps the current query's labels on these numbers — the CSV export
     * above all — must consume this instead of `status`, which a failed refresh
     * flips to `error` while the old numbers are still on screen.
     */
    resultIsCurrentQuery: boolean;
    resultPeriod: UsagePeriod;
    resultCostMode: TeamCredentialUsageSelection['costMode'];
    hasMore: boolean;
    loadingMore: boolean;
    error: HomeDomainFailure | null;
    recover: (mode: 'reload' | 'more', origin?: TeamCredentialUsageReadOrigin) => Promise<ActionExecuteResult>;
    loadMore: (origin?: TeamCredentialUsageReadOrigin) => Promise<ActionExecuteResult>;
}>;

/** Resource usage keeps the query shape local to the route and reuses the canonical UsageEvent query owner. */
export function useTeamCredentialUsage(params: Readonly<{
    scope: ServerAccountScope | null;
    target: TeamCredentialUsageTarget;
    resourceRevision: number | null;
    enabled: boolean;
}>): TeamCredentialUsageProjection {
    const [selection, setSelection] = React.useState<TeamCredentialUsageSelection>(() => ({
        period: '30days', costMode: 'auto', breakdown: null, endMs: Date.now(),
    }));
    const selectionRef = React.useRef(selection);
    const requestEpoch = React.useRef(0);
    const request = React.useRef<AbortController | null>(null);
    const [state, setState] = React.useState<Readonly<{
        key: string;
        continuityKey: string;
        lifetime: ServerAccountScopeLifetime | null;
        /** The query identity `result` actually came from. */
        resultRead: Readonly<{ key: string; period: UsagePeriod; costMode: TeamCredentialUsageSelection['costMode'] }> | null;
        result: TeamCredentialUsageQueryResultV1 | null;
        status: TeamCredentialUsageProjection['status'];
        partial: boolean;
        failedContinuation: boolean;
        nextCursor: string | null;
        loadingMore: boolean;
        error: HomeDomainFailure | null;
    }>>({ key: '', continuityKey: '', lifetime: null, resultRead: null, result: null, status: 'loading', partial: false, failedContinuation: false, nextCursor: null, loadingMore: false, error: null });
    const { scope, resourceRevision } = params;
    const targetKey = JSON.stringify(params.target);
    const target = React.useMemo(() => params.target, [targetKey]);
    const input = React.useMemo(() => teamCredentialUsageInput(target, selection), [selection, target]);
    const active = params.enabled && scope !== null;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(active ? scope.serverId : null);
    const currentBinding = binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, scope) ? binding : null;
    const keyOf = React.useCallback((query: TeamCredentialUsageQueryInputV1) => scope
        ? serverAccountScopedResourceKey(scope, 'team-credential-usage', `${resourceRevision ?? -1}:${JSON.stringify(query)}`)
        : '', [scope?.serverId, scope?.accountId, resourceRevision]);
    const continuityKey = scope ? serverAccountScopedResourceKey(scope, 'team-credential-usage-resource',
        `${resourceRevision ?? -1}:${targetKey}`) : '';
    // A returning view asks for a new end instant. Only the same selector and
    // scope may display its previous result, and the old range cannot be exported.
    const observationKeyOf = React.useCallback((filter: TeamCredentialUsageSelection, query: TeamCredentialUsageQueryInputV1) => scope
        ? serverAccountScopedResourceKey(scope, 'team-credential-usage-observation', JSON.stringify([
            resourceRevision, target.resourceId, target.subject, filter.period, query.granularity, query.costMode, query.breakdown,
        ])) : '', [scope?.serverId, scope?.accountId, resourceRevision, target]);
    const key = keyOf(input);
    const observationKey = observationKeyOf(selection, input);
    const stateRef = React.useRef(state);
    stateRef.current = state;

    const load = React.useCallback(async (mode: 'reload' | 'more', filter: TeamCredentialUsageSelection,
        origin?: TeamCredentialUsageReadOrigin, recovering = false): Promise<ActionExecuteResult> => {
        const cancelled = { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
        if (origin?.signal?.aborted) return cancelled;
        if (!currentBinding?.isCurrent()) return { ok: false, errorCode: 'action_account_scope_unavailable', error: 'action_account_scope_unavailable' };
        const query = teamCredentialUsageInput(target, filter);
        const key = keyOf(query);
        const observationKey = observationKeyOf(filter, query);
        const lifetime = readServerAccountScopeOwnerLifetime(currentBinding);
        const current = stateRef.current;
        const continuing = mode === 'more' && current.key === key && current.lifetime?.isCurrent() === true;
        const cursor = continuing ? current.nextCursor : null;
        if (mode === 'more' && (cursor === null || current.loadingMore)) return { ok: true, result: current.result };
        const showSelection = () => {
            selectionRef.current = filter;
            setSelection(filter);
        };
        // Ambient refreshes retain the current selection while an agent's
        // proposed selection is awaiting its own admitted result.
        if (!origin || origin.presentUser) showSelection();
        const epoch = ++requestEpoch.current;
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        setState((previous) => {
            // Keep the failed action's mounted command alive until its retry settles.
            const recovery = recovering && previous.key === key && previous.lifetime?.isCurrent() ? previous : null;
            if (continuing) return { ...previous, loadingMore: true,
                failedContinuation: recovery?.failedContinuation ?? false, error: recovery?.error ?? null };
            const keepPrevious = previous.continuityKey === continuityKey && previous.lifetime?.isCurrent();
            return {
                key,
                continuityKey,
                lifetime,
                resultRead: keepPrevious ? previous.resultRead : { key: '', period: filter.period, costMode: filter.costMode },
                result: keepPrevious ? previous.result : teamCredentialUsageObservations.get(observationKey) ?? null,
                status: 'loading',
                partial: false, failedContinuation: recovery?.failedContinuation ?? false,
                nextCursor: null,
                loadingMore: false,
                error: recovery?.error ?? null,
            };
        });
        const cancellation = mergeAbortSignals([controller.signal, origin?.signal]);
        const outcome = await queryTeamCredentialUsage({
            scope: currentBinding.scope,
            input: cursor === null ? query : { ...query, cursor },
            signal: cancellation.signal,
            executeRead: origin?.executeRead,
        }).catch(error => {
            if (cancellation.signal.aborted) return null;
            throw error;
        }).finally(cancellation.dispose);
        if (epoch !== requestEpoch.current || !currentBinding.isCurrent()) return cancelled;
        if (!outcome || cancellation.signal.aborted) {
            setState({ ...current, loadingMore: false, status: current.result === null ? 'error' : 'ready',
                error: current.result === null ? homeDomainFailureFromActionFailure(cancelled) : null });
            return cancelled;
        }
        if (outcome.kind === 'succeeded') {
            const result = continuing && current.result
                ? mergeTeamCredentialUsagePages(current.result, outcome.value)
                : outcome.value;
            teamCredentialUsageObservations.apply(observationKey, currentBinding, result);
            showSelection();
            setState({
                key,
                continuityKey,
                lifetime,
                resultRead: { key, period: filter.period, costMode: filter.costMode },
                result,
                status: 'ready',
                partial: false, failedContinuation: false,
                nextCursor: outcome.value.nextCursor,
                loadingMore: false,
                error: null,
            });
            return { ok: true, result };
        } else {
            if (!outcome.failure.retryable) teamCredentialUsageObservations.apply(observationKey, currentBinding, null);
            setState((previous) => previous.key !== key
                ? previous
                : {
                    ...previous,
                    ...(outcome.failure.retryable ? {} : { result: null, resultRead: null, nextCursor: null }),
                    status: 'error',
                    partial: outcome.failure.retryable && continuing && previous.result !== null,
                    failedContinuation: continuing,
                    loadingMore: false,
                    error: outcome.failure,
                });
            return homeDomainActionFailureFromDomainFailure(TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1, outcome.failure);
        }
    }, [continuityKey, currentBinding, keyOf, observationKeyOf, target]);
    React.useEffect(() => {
        void load('reload', selectionRef.current);
        return () => { requestEpoch.current += 1; request.current?.abort(); };
    }, [load]);
    const select = React.useCallback((next: Partial<TeamCredentialUsageSelection>, origin?: TeamCredentialUsageReadOrigin) =>
        load('reload', { ...selectionRef.current, ...next }, origin), [load]);
    const recover = React.useCallback((mode: 'reload' | 'more', origin?: TeamCredentialUsageReadOrigin) =>
        load(mode, selectionRef.current, origin, true), [load]);
    const loadMore = React.useCallback((origin?: TeamCredentialUsageReadOrigin) =>
        load('more', selectionRef.current, origin), [load]);
    const retained = active && (currentBinding !== null || resolution.kind === 'resolving')
        ? teamCredentialUsageObservations.get(observationKey) ?? null
        : null;
    const current = active && state.lifetime?.isCurrent() && (state.key === key || state.continuityKey === continuityKey)
        ? state
        : { resultRead: null, result: retained, status: 'loading' as const, partial: false, failedContinuation: false, nextCursor: null, loadingMore: false, error: null };
    return React.useMemo(() => Object.freeze({
        input,
        selection,
        select,
        result: current.result,
        status: current.status,
        partial: current.partial,
        failedContinuation: current.failedContinuation,
        resultIsCurrentQuery: current.result !== null && current.resultRead?.key === key,
        resultPeriod: current.resultRead?.period ?? selection.period,
        resultCostMode: current.resultRead?.costMode ?? selection.costMode,
        hasMore: current.nextCursor !== null,
        loadingMore: current.loadingMore,
        error: current.error,
        recover,
        loadMore,
    }), [current.error, current.failedContinuation, current.loadingMore, current.nextCursor, current.partial, current.result, current.resultRead, current.status, input, key, loadMore, recover, select, selection]);
}

/**
 * Rereads a mounted resource usage view when its Home records new usage for
 * that resource (L10/07 L10.07-C step 5, "Mounted truth").
 *
 * `refresh` is the view's own explicit refresh, so a wake reads the same current
 * range the Refresh control would. Wakes that arrive while a read is in flight
 * collapse into one trailing read: a busy resource cannot queue a read per
 * request, and the last read still covers every write before it.
 */
export function useTeamCredentialUsageWriteRefresh(params: Readonly<{
    scope: ServerAccountScope | null;
    resourceId?: string;
    subject?: TeamCredentialUsageQueryInputV1['subject'];
    enabled: boolean;
    reading: boolean;
    refresh: () => void;
}>): void {
    const latest = React.useRef(params);
    latest.current = params;
    const pending = React.useRef(false);
    const serverId = params.enabled ? params.scope?.serverId ?? null : null;
    React.useEffect(() => {
        if (serverId === null) return;
        pending.current = false;
        return subscribeTeamCredentialUsageChanged({ serverId, resourceId: params.resourceId, subject: params.subject }, () => {
            if (latest.current.reading) {
                pending.current = true;
                return;
            }
            latest.current.refresh();
        });
    }, [params.resourceId, params.subject?.kind, params.subject?.kind === 'team' ? params.subject.teamId : null, serverId]);
    React.useEffect(() => {
        if (params.reading || !pending.current) return;
        pending.current = false;
        latest.current.refresh();
    }, [params.reading]);
}
