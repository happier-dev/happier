import * as React from 'react';
import { ALL_SESSION_LIST_STARTERS_V1, type SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { toStoredSessionListFilter } from './storedSessionListFilter';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverAccountScopeListKey } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

import {
    createSessionListViewFilterDefaults,
    normalizeSessionListViewFilters,
    removeUnavailableSessionListFilterSelections,
    type SessionListViewFilterDefaultsInput,
    type SessionListFilterDeletedSelections,
    type SessionListViewFilters,
    type SessionListViewContext,
} from './sessionListViewFilters';

export type SessionListNavigationRequest =
    | Readonly<{ kind: 'coordinators' }>
    | Readonly<{ kind: 'machine'; accountScope: ServerAccountScope; machineId: string }>;

type RetainedEntry = {
    filters: SessionListViewFilters;
    /** Only Kinds follows its Space across switches within this retained UI lifetime. */
    kindsBySpace: Map<string | null, SessionListViewFilters['show']>;
    /**
     * The mounted-Home default this view was last seeded or cleared from.
     *
     * While the current Home selection still equals this baseline, nobody has made
     * an explicit Home choice yet, so a Home that finishes mounting later may join
     * the view. The moment the two diverge the choice is the person's, and no later
     * mount or probe change may overwrite it.
     */
    defaultHomeServerIds: readonly string[];
    /** Exact authenticated Home/Account lifetimes currently contributing to this view. */
    accountIdByServerId: Map<string, string>;
    defaults: SessionListViewFilterDefaultsInput;
    /** Captured independently of catalog hydration so cold drafts cannot cross Accounts. */
    spaceSettingsAccountScopeKey?: string | null;
    savedSpace?: UseSessionListViewFiltersInput['savedSpace'];
    savedLens?: SessionListViewFilters;
    navigationRequest: SessionListNavigationRequest | null;
};

function sameHomeSelection(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    const known = new Set(a);
    return b.every((serverId) => known.has(serverId));
}

function listUnavailableHomes(homeServerIds: readonly string[], authoritativeHomes: ReadonlySet<string> | null): readonly string[] {
    return authoritativeHomes ? homeServerIds.filter((serverId) => !authoritativeHomes.has(serverId)) : [];
}

const retainedFiltersByKey = new Map<string, RetainedEntry>();
/** The one Sessions list: `global` is its retained view, whichever surface opens it. */
const GLOBAL_SESSION_LIST_CONTEXT_KEY = 'global';
const retainedFilterListeners = new Set<() => void>();
/** Asked for before the list ever mounted: its first mount opens already narrowed. */
let pendingGlobalNavigationRequest: SessionListNavigationRequest | null = null;
let unsubscribeCredentialChanges: (() => void) | null = null;

function ensureCredentialChangeSubscription(): void {
    if (unsubscribeCredentialChanges) return;
    unsubscribeCredentialChanges = subscribeHomeCredentialChange(({ serverId }) => {
        retireSessionListViewFilterCredentialContributions(serverId);
    });
}

function retentionKey(contextKey: string): string {
    return contextKey.trim();
}

function getOrCreateEntry(
    contextKey: string,
    defaults: SessionListViewFilterDefaultsInput,
): RetainedEntry {
    ensureCredentialChangeSubscription();
    const key = retentionKey(contextKey);
    const existing = retainedFiltersByKey.get(key);
    if (existing) return existing;
    const navigationRequest = key === GLOBAL_SESSION_LIST_CONTEXT_KEY ? pendingGlobalNavigationRequest : null;
    const filters = createSessionListViewFilterDefaults(defaults);
    if (key === GLOBAL_SESSION_LIST_CONTEXT_KEY) pendingGlobalNavigationRequest = null;
    const entry: RetainedEntry = {
        filters,
        kindsBySpace: new Map(),
        defaultHomeServerIds: filters.homeServerIds,
        accountIdByServerId: new Map(),
        defaults,
        navigationRequest,
    };
    retainedFiltersByKey.set(key, entry);
    return entry;
}

function resetRetainedEntry(entry: RetainedEntry, defaults: SessionListViewFilterDefaultsInput): void {
    const filters = createSessionListViewFilterDefaults(defaults);
    entry.filters = filters;
    entry.defaultHomeServerIds = filters.homeServerIds;
    entry.savedLens = undefined;
    entry.kindsBySpace.clear();
}

function removeAuthoritativelyDeletedHomes(
    entry: RetainedEntry,
    filters: SessionListViewFilters,
    deletedHomeServerIds: readonly string[],
): SessionListViewFilters {
    const wasFollowingDefault = sameHomeSelection(filters.homeServerIds, entry.defaultHomeServerIds);
    const nextFilters = removeUnavailableSessionListFilterSelections(filters, {
        deletedHomeServerIds,
    });
    entry.filters = nextFilters;
    if (wasFollowingDefault) {
        const deleted = new Set(deletedHomeServerIds);
        entry.defaultHomeServerIds = entry.defaultHomeServerIds.filter((serverId) => !deleted.has(serverId));
    }
    return nextFilters;
}

function retireHomeAccountContribution(
    entry: RetainedEntry,
    serverId: string,
    defaults: SessionListViewFilterDefaultsInput,
): void {
    if (!entry.accountIdByServerId.delete(serverId)) return;
    if (entry.accountIdByServerId.size === 0) {
        resetRetainedEntry(entry, defaults);
        entry.savedSpace = undefined;
        entry.navigationRequest = null;
        return;
    }
    removeAuthoritativelyDeletedHomes(entry, entry.filters, [serverId]);
}

function reconcileAccountScopeResolutions(
    entry: RetainedEntry,
    resolutions: ReadonlyMap<string, ServerCredentialAccountScopeResolution>,
    authoritativeHomeServerIds: readonly string[] | undefined,
    defaults: SessionListViewFilterDefaultsInput,
): void {
    const authoritativeHomes = authoritativeHomeServerIds
        ? new Set(authoritativeHomeServerIds)
        : null;
    const isRetired = (serverId: string, accountId: string): boolean => {
        const resolution = resolutions.get(serverId);
        return authoritativeHomes?.has(serverId) === false
            || resolution?.kind === 'signed_out'
            || resolution?.kind === 'unknown_home'
            || (resolution?.kind === 'bound' && resolution.scope.accountId !== accountId);
    };
    const request = entry.navigationRequest;
    if (request?.kind === 'machine' && isRetired(request.accountScope.serverId, request.accountScope.accountId)) {
        entry.navigationRequest = null;
    }
    for (const [serverId, accountId] of [...entry.accountIdByServerId]) {
        if (isRetired(serverId, accountId)) retireHomeAccountContribution(entry, serverId, defaults);
    }
    for (const [serverId, resolution] of resolutions) {
        if (resolution.kind === 'bound') {
            entry.accountIdByServerId.set(serverId, resolution.scope.accountId);
        }
    }
}

export function removeAuthoritativelyDeletedSessionListTagsForAccount(
    accountScope: ServerAccountScope,
    tagIds: readonly string[],
): void {
    const deletedTagIds = tagIds.map((tagId) => ({ serverId: accountScope.serverId, tagId }));
    for (const entry of retainedFiltersByKey.values()) {
        if (entry.accountIdByServerId.get(accountScope.serverId) !== accountScope.accountId) continue;
        entry.filters = removeUnavailableSessionListFilterSelections(entry.filters, { deletedTagIds });
    }
}

/** Credential mutation retires only that Home's contribution in every retained context. */
export function retireSessionListViewFilterCredentialContributions(serverIdRaw: string): void {
    const serverId = serverIdRaw.trim();
    if (!serverId) return;
    if (pendingGlobalNavigationRequest?.kind === 'machine' && pendingGlobalNavigationRequest.accountScope.serverId === serverId) {
        pendingGlobalNavigationRequest = null;
    }
    for (const entry of retainedFiltersByKey.values()) {
        if (entry.navigationRequest?.kind === 'machine' && entry.navigationRequest.accountScope.serverId === serverId) {
            entry.navigationRequest = null;
        }
        // The next render supplies the current context defaults if this was the
        // final contribution. Until then, pruning the exact Home prevents the old
        // Account's qualified selections from remaining authoritative while its
        // replacement credential resolves.
        if (!entry.accountIdByServerId.delete(serverId)) continue;
        if (entry.accountIdByServerId.size === 0) {
            resetRetainedEntry(entry, entry.defaults);
            entry.savedSpace = undefined;
            entry.navigationRequest = null;
        } else {
            removeAuthoritativelyDeletedHomes(entry, entry.filters, [serverId]);
        }
    }
}

export function buildSessionListViewCredentialScopeKey(
    contextKey: string,
    resolutions: ReadonlyMap<string, ServerCredentialAccountScopeResolution>,
    participatingServerIds: readonly string[],
): string {
    const serverIds = [...new Set(participatingServerIds.map((serverId) => serverId.trim()).filter(Boolean))].sort();
    const scopes = serverIds
        .flatMap((serverId) => {
            const resolution = resolutions.get(serverId);
            return resolution?.kind === 'bound' ? [resolution.scope] : [];
        })
        .sort((left, right) => left.serverId.localeCompare(right.serverId));
    return JSON.stringify([contextKey.trim(), serverIds, serverAccountScopeListKey(scopes)]);
}

/**
 * The intent behind "Show coordinators": the Sessions list shows its default view narrowed to
 * coordinators, whether it is mounted now or mounts later. The caller navigates to the list.
 * Resetting also clears any other facet, so the list is never left narrowed two ways.
 */
export function showOnlyCoordinatorsInSessionList(contextKey = GLOBAL_SESSION_LIST_CONTEXT_KEY): void {
    requestSessionListNavigation({ kind: 'coordinators' }, contextKey);
}

/** Opens the one global list through its retained Space/filter owner. */
export function showMachineSessionsInSessionList(accountScope: ServerAccountScope, machineId: string): void {
    requestSessionListNavigation({ kind: 'machine', accountScope, machineId }, GLOBAL_SESSION_LIST_CONTEXT_KEY);
}

function requestSessionListNavigation(request: SessionListNavigationRequest, contextKey: string): void {
    ensureCredentialChangeSubscription();
    const entry = retainedFiltersByKey.get(retentionKey(contextKey));
    if (!entry) {
        if (contextKey === GLOBAL_SESSION_LIST_CONTEXT_KEY) pendingGlobalNavigationRequest = request;
        return;
    }
    // Keep the draft until its destination Space can accept this navigation.
    entry.navigationRequest = request;
    for (const listener of retainedFilterListeners) listener();
}

export function clearSessionListViewFilterRetentionForTests(): void {
    pendingGlobalNavigationRequest = null;
    retainedFiltersByKey.clear();
    unsubscribeCredentialChanges?.();
    unsubscribeCredentialChanges = null;
}

export type UseSessionListViewFiltersInput = Readonly<{
    /** `global` or a qualified Team-context key. */
    contextKey: string;
    defaults: SessionListViewFilterDefaultsInput;
    /** Fixed destination semantics, independent of its retention key or catalog. */
    viewContext?: SessionListViewContext;
    fixedShow?: SessionListViewFilters['show'][number];
    /** Archived destinations cannot be narrowed by the active inactive-visibility preference. */
    fixedIncludeInactive?: true;
    /** Existing exact-Home credential owner projection for every contributing Home. */
    accountScopeResolutions: ReadonlyMap<string, ServerCredentialAccountScopeResolution>;
    /**
     * Global Sessions mounts its Homes asynchronously, so an untouched default
     * follows the canonical mounted set. A Team context is fixed to its exact Home
     * and never reconciles.
     */
    followDefaultHomeSelection?: boolean;
    /** Complete current Home-profile scope from the authoritative local registry. */
    authoritativeHomeServerIds?: readonly string[];
    /** Admitted definition from the captured settings authority, never local Find text. */
    /** null explicitly suspends Spaces; undefined retains an unavailable catalog's current draft. */
    savedSpace?: Readonly<{ accountScopeKey: string; id: string; filter: SessionListFilterV1 }> | null;
    /** Captured settings authority even while its definitions are loading or locked. */
    spaceSettingsAccountScopeKey?: string | null;
}>;

function reconcileRetainedHomeSelection(
    retained: RetainedEntry,
    authoritativeHomes: ReadonlySet<string> | null,
    followDefaultHomeSelection: boolean,
): SessionListViewFilters {
    const deletedHomes = listUnavailableHomes(retained.filters.homeServerIds, authoritativeHomes);
    if (deletedHomes.length > 0) removeAuthoritativelyDeletedHomes(retained, retained.filters, deletedHomes);
    if (followDefaultHomeSelection && sameHomeSelection(retained.filters.homeServerIds, retained.defaultHomeServerIds)) {
        const defaultHomes = createSessionListViewFilterDefaults(retained.defaults).homeServerIds;
        if (!sameHomeSelection(retained.filters.homeServerIds, defaultHomes)) {
            retained.filters = normalizeSessionListViewFilters({ ...retained.filters, homeServerIds: defaultHomes });
            retained.defaultHomeServerIds = retained.filters.homeServerIds;
        }
    }
    return retained.filters;
}

function applyRetainedFilterUpdate(
    retained: RetainedEntry,
    current: SessionListViewFilters,
    value: React.SetStateAction<SessionListViewFilters>,
    input: Pick<UseSessionListViewFiltersInput, 'fixedIncludeInactive' | 'fixedShow' | 'viewContext'>,
    kindsSpaceId: string | null,
): SessionListViewFilters {
    const requested = typeof value === 'function' ? value(current) : value;
    const filters = normalizeSessionListViewFilters(requested, input.viewContext, input.fixedShow, input.fixedIncludeInactive);
    if (!input.fixedShow && !sameStrictJsonValue(filters.show, current.show)) {
        retained.kindsBySpace.set(kindsSpaceId, filters.show);
    }
    retained.filters = filters;
    return filters;
}

/** Library's other storage tab can receive one admitted edit before it mounts its controller. */
export function readLibraryRetainedFilterDraft(input: Readonly<{
    contextKey: string;
    defaults: SessionListViewFilterDefaultsInput;
    viewContext: SessionListViewContext;
    accountScopeResolutions: UseSessionListViewFiltersInput['accountScopeResolutions'];
    authoritativeHomeServerIds: readonly string[];
}>) {
    const retained = getOrCreateEntry(input.contextKey, input.defaults);
    retained.defaults = input.defaults;
    reconcileAccountScopeResolutions(retained, input.accountScopeResolutions, input.authoritativeHomeServerIds, input.defaults);
    reconcileRetainedHomeSelection(retained, new Set(input.authoritativeHomeServerIds), true);
    return {
        get filters() { return retained.filters; },
        updateFilters: (value: React.SetStateAction<SessionListViewFilters>) => {
            applyRetainedFilterUpdate(retained, retained.filters, value, { viewContext: input.viewContext, fixedIncludeInactive: true }, null);
        },
    };
}

export function useSessionListViewFilters(input: UseSessionListViewFiltersInput): Readonly<{
    filters: SessionListViewFilters;
    savedLens: SessionListViewFilters | null;
    savedMembershipFilter: SessionListFilterV1 | null;
    savedSpaceHasUnavailableHomes: boolean;
    refinements: SessionListViewFilters;
    updateFilters: React.Dispatch<React.SetStateAction<SessionListViewFilters>>;
    setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
    /** Applies only identities an owning producer has explicitly proved deleted. */
    removeAuthoritativelyDeletedSelections: (deleted: SessionListFilterDeletedSelections) => void;
    resetFilters: () => void;
    navigationRequest: SessionListNavigationRequest | null;
    acknowledgeNavigationRequest: () => void;
}> {
    const defaults = { ...input.defaults,
        ...(input.fixedShow ? { show: [input.fixedShow] } : {}),
        ...(input.fixedIncludeInactive ? { includeInactive: true } : {}),
    };
    const contextKey = input.contextKey.trim();
    const key = retentionKey(contextKey);
    const retained = React.useMemo(
        () => getOrCreateEntry(contextKey, defaults),
        [contextKey, key],
    );
    retained.defaults = defaults;
    reconcileAccountScopeResolutions(
        retained,
        input.accountScopeResolutions,
        input.authoritativeHomeServerIds,
        defaults,
    );
    const savedSpace = input.savedSpace;
    const authorityKey = input.spaceSettingsAccountScopeKey !== undefined
        ? input.spaceSettingsAccountScopeKey : savedSpace?.accountScopeKey;
    if (retained.spaceSettingsAccountScopeKey !== undefined && authorityKey !== undefined
        && retained.spaceSettingsAccountScopeKey !== authorityKey) {
        resetRetainedEntry(retained, defaults);
        retained.savedSpace = undefined;
        retained.navigationRequest = null;
    }
    if (authorityKey !== undefined) retained.spaceSettingsAccountScopeKey = authorityKey;
    if (savedSpace === null && retained.savedSpace) {
        const filters = createSessionListViewFilterDefaults(defaults);
        retained.filters = filters;
        retained.defaultHomeServerIds = filters.homeServerIds;
        retained.savedLens = undefined;
        retained.savedSpace = undefined;
    }
    const authoritativeHomes = React.useMemo(() => input.authoritativeHomeServerIds
        ? new Set(input.authoritativeHomeServerIds) : null, [input.authoritativeHomeServerIds]);
    const storedSavedFilter = (savedSpace ?? retained.savedSpace)?.filter;
    const unavailableSavedHomes = React.useMemo(() => storedSavedFilter
        ? listUnavailableHomes(storedSavedFilter.homeServerIds, authoritativeHomes) : [],
    [authoritativeHomes, storedSavedFilter]);
    const savedMembershipFilter = React.useMemo(() => {
        if (!storedSavedFilter) return null;
        if (unavailableSavedHomes.length === 0) return storedSavedFilter;
        const unavailable = new Set(unavailableSavedHomes);
        return {
            ...storedSavedFilter,
            homeServerIds: storedSavedFilter.homeServerIds.filter((serverId) => !unavailable.has(serverId)),
        };
    }, [storedSavedFilter, unavailableSavedHomes]);
    const nextSavedLens = React.useMemo(() => savedMembershipFilter
        ? normalizeSessionListViewFilters({ ...savedMembershipFilter, searchQuery: '' }, input.viewContext, input.fixedShow, input.fixedIncludeInactive)
        : undefined, [input.fixedIncludeInactive, input.fixedShow, input.viewContext, savedMembershipFilter]);
    if (nextSavedLens) {
        const previousSavedLens = retained.savedLens;
        const changedSpace = savedSpace && (retained.savedSpace?.accountScopeKey !== savedSpace.accountScopeKey
            || retained.savedSpace.id !== savedSpace.id);
        if (changedSpace) {
            retained.filters = nextSavedLens;
            retained.defaultHomeServerIds = nextSavedLens.homeServerIds;
        } else if (previousSavedLens && !sameStrictJsonValue(nextSavedLens, previousSavedLens)
            && sameStrictJsonValue(toStoredSessionListFilter(retained.filters), toStoredSessionListFilter(previousSavedLens))) {
            retained.filters = { ...nextSavedLens, searchQuery: retained.filters.searchQuery };
        }
        if (!sameStrictJsonValue(retained.savedLens, nextSavedLens)) retained.savedLens = nextSavedLens;
    }
    // A settings echo may update the saved baseline; it must not overwrite this context's draft.
    if (savedSpace) retained.savedSpace = savedSpace;
    const kindsSpaceId = savedSpace === null ? null : retained.savedSpace?.id ?? null;
    const rememberedKinds = input.fixedShow ? undefined : retained.kindsBySpace.get(kindsSpaceId);
    if (rememberedKinds !== undefined && !sameStrictJsonValue(rememberedKinds, retained.filters.show)) {
        retained.filters = { ...retained.filters, show: rememberedKinds };
    }
    const [state, setState] = React.useState<Readonly<{
        key: string;
        filters: SessionListViewFilters;
    }>>(() => ({ key, filters: retained.filters }));

    // Follow navigation intents sent from outside this retained list.
    const [, followRetained] = React.useReducer((version: number) => version + 1, 0);
    React.useEffect(() => {
        retainedFilterListeners.add(followRetained);
        return () => { retainedFilterListeners.delete(followRetained); };
    }, []);

    let currentState = state;
    if (state.key === key && state.filters !== retained.filters) {
        currentState = { key, filters: retained.filters };
        setState(currentState);
    }
    if (state.key !== key) {
        currentState = { key, filters: retained.filters };
        setState(currentState);
    }

    const reconciledFilters = reconcileRetainedHomeSelection(retained, authoritativeHomes, input.followDefaultHomeSelection === true);
    if (reconciledFilters !== currentState.filters) {
        currentState = { key, filters: reconciledFilters };
        setState(currentState);
    }

    const updateFilters = React.useCallback<React.Dispatch<React.SetStateAction<SessionListViewFilters>>>((value) => {
        setState((current) => {
            const currentFilters = current.key === key ? current.filters : retained.filters;
            const filters = applyRetainedFilterUpdate(retained, currentFilters, value, input, kindsSpaceId);
            return { key, filters };
        });
    }, [input.fixedIncludeInactive, input.fixedShow, input.viewContext, key, kindsSpaceId, retained]);

    const setSearchQuery = React.useCallback<React.Dispatch<React.SetStateAction<string>>>((value) => {
        updateFilters((current) => ({
            ...current,
            searchQuery: typeof value === 'function'
                ? (value as (previous: string) => string)(current.searchQuery)
                : value,
        }));
    }, [updateFilters]);

    const removeAuthoritativelyDeletedSelections = React.useCallback((deleted: SessionListFilterDeletedSelections) => {
        setState((current) => {
            const currentFilters = current.key === key ? current.filters : retained.filters;
            const filters = removeUnavailableSessionListFilterSelections(currentFilters, deleted, input.viewContext);
            if (filters === currentFilters && current.key === key) return current;
            retained.filters = filters;
            return { key, filters };
        });
    }, [input.viewContext, key, retained]);

    const latestInput = React.useRef(input);
    latestInput.current = input;
    const resetFilters = React.useCallback(() => {
        const latest = latestInput.current;
        const defaults = retained.savedLens
            ?? normalizeSessionListViewFilters(createSessionListViewFilterDefaults(retained.defaults), latest.viewContext, latest.fixedShow, latest.fixedIncludeInactive);
        // Clearing re-enters default-following: the restored selection becomes the
        // new baseline, so Homes mounting after this point join again.
        retained.defaultHomeServerIds = defaults.homeServerIds;
        updateFilters(defaults);
    }, [retained, updateFilters]);

    const acknowledgeNavigationRequest = React.useCallback(() => {
        retained.navigationRequest = null;
        for (const listener of retainedFilterListeners) listener();
    }, [retained]);
    let navigationRequest = retained.navigationRequest;
    if (navigationRequest?.kind === 'machine'
        && input.accountScopeResolutions.get(navigationRequest.accountScope.serverId)?.kind !== 'bound') {
        navigationRequest = null;
    }
    const savedLens = retained.savedLens ?? null;
    // Kinds edits replace this field in the current space; the saved definition stays the Reset baseline.
    const draftMembershipFilter = React.useMemo(() => savedMembershipFilter
        ? sameStrictJsonValue(savedMembershipFilter.show, currentState.filters.show)
            ? savedMembershipFilter : { ...savedMembershipFilter, show: currentState.filters.show }
        : null,
    [currentState.filters.show, savedMembershipFilter]);
    const refinements = React.useMemo(() => {
        if (!savedLens) return currentState.filters;
        // Unchanged saved clauses belong inside membership's OR. Only deliberate
        // temporary edits narrow that union; fixed surface context is reapplied.
        const changed = Object.fromEntries(Object.entries(currentState.filters)
            .filter(([field, value]) => !sameStrictJsonValue(value, savedLens[field as keyof SessionListViewFilters])));
        return normalizeSessionListViewFilters({ ...createSessionListViewFilterDefaults({
            scope: 'all_accessible', startedBy: ALL_SESSION_LIST_STARTERS_V1,
            homeServerIds: createSessionListViewFilterDefaults(defaults).homeServerIds,
            includeInactive: currentState.filters.includeInactive,
        }), ...changed, show: currentState.filters.show }, input.viewContext, input.fixedShow, input.fixedIncludeInactive);
    }, [currentState.filters, input.fixedIncludeInactive, input.fixedShow, input.viewContext, savedLens,
        // The retained defaults are normalized by the existing owner on each render.
        JSON.stringify(defaults.homeServerIds)]);

    return React.useMemo(() => ({
        filters: currentState.filters,
        savedLens,
        savedMembershipFilter: draftMembershipFilter,
        savedSpaceHasUnavailableHomes: unavailableSavedHomes.length > 0,
        refinements,
        updateFilters,
        setSearchQuery,
        removeAuthoritativelyDeletedSelections,
        resetFilters,
        navigationRequest,
        acknowledgeNavigationRequest,
    }), [acknowledgeNavigationRequest, currentState.filters, draftMembershipFilter, refinements, savedLens, unavailableSavedHomes.length, removeAuthoritativelyDeletedSelections, resetFilters, setSearchQuery, navigationRequest, updateFilters]);
}
