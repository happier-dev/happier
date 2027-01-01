import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useShallow } from 'zustand/react/shallow';

import { useSessionListMountedHomeIds, useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import { listServerProfiles, resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { listServerProfileScopeIds } from '@/sync/domains/server/selection/serverSelectionProfileScopeIds';
import { useServerCredentialAccountScopeStates, type ServerCredentialAccountScopeBindingState } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSetting, useWorkspaceRefs } from '@/sync/domains/state/storage';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getDefaultCollectionSpaceIdV1, type CollectionSpaceV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { useCollectionSpaceBinding } from '@/components/ui/lists/collection/useCollectionSpaceBinding';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { t } from '@/text';

import {
    useSessionListQueryHomeSupportByServerId,
    useSessionListFeatureHomeSupportByServerId,
    type SessionListQueryHomeInput,
    type SessionListQueryHomeSupport,
} from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { resolveOrdinarySessionListHomeOwner } from '@/sync/domains/session/listing/sessionListQueryRuntime';

import {
    buildSessionListFilterQueryHomes,
    buildQualifiedAudienceSelectionKey,
    isSessionListEmptyQuerySelectionComplete,
    resolveSessionListFilterOrdinaryPageAdapter,
    resolveSessionListViewContextDefaults,
    normalizeSessionListViewFilters,
    shouldUseSessionListFilterQuerySource,
    type SessionListViewContext,
    type SessionListViewFilters,
} from './sessionListViewFilters';
import {
    buildSessionListViewCredentialScopeKey,
    readLibraryRetainedFilterDraft,
    useSessionListViewFilters,
} from './useSessionListViewFilters';
import { toStoredSessionListFilter } from './storedSessionListFilter';
import type { SessionListSpaceMembership } from '@/sync/domains/session/listing/sessionListWorkFilter';
import { useStorage } from '@/sync/domains/state/storageStore';
import { projectSessionSpaceMemberships, selectSessionSpaceMembershipTags } from '@/sync/domains/session/organization/spaceMembership';

const NO_MEMBERSHIP_TAGS = Object.freeze({});

export type SessionListCorpusStorage = 'active' | 'archived';
export type SessionListCorpusPresentation = 'semantic_query' | 'legacy_owner_or_direct';

export type SessionListViewFilterEditTarget = Pick<SessionListViewFilterController,
    'corpusStorage' | 'updateFilters' | 'queryEnabled' | 'followingAvailable' | 'sourceAvailable' | 'homeOptions' | 'fixedHomeServerIds'>;

function storageFilterContextKey(contextKey: string, storage: SessionListCorpusStorage): string {
    return storage === 'archived' ? `${contextKey}:archived` : contextKey;
}

const GLOBAL_SESSION_LIST_VIEW_CONTEXT: SessionListViewContext = { kind: 'global' };
const DEFAULT_SESSION_SPACE_ID = getDefaultCollectionSpaceIdV1('sessionWork');

export function resolveSelectedHomeFeatureAvailability(
    selectedServerIds: readonly string[],
    supportByServerId: Readonly<Record<string, SessionListQueryHomeSupport | undefined>>,
): boolean {
    return selectedServerIds.some((serverId) => supportByServerId[serverId] === true);
}

export function findSelectedHomeIdentityConflicts(
    selectedServerIds: readonly string[],
    supportByServerId: Readonly<Record<string, SessionListQueryHomeSupport | undefined>>,
): readonly string[] {
    return selectedServerIds.filter(serverId => supportByServerId[serverId] === 'identity_conflict');
}

/** The Home facet's options: each Home by its canonical label (`resolveHomeDisplayLabel`), for any surface that edits a Sessions filter. */
export function buildSessionListFilterHomeOptions(
    serverIds: readonly string[],
): readonly Readonly<{ serverId: string; label: string }>[] {
    const profilesById = new Map(listServerProfiles().flatMap((profile) => [
        [profile.id, profile] as const,
        [resolveServerProfileScopeId(profile), profile] as const,
    ]));
    return serverIds.map((serverId) => ({
        serverId,
        label: resolveHomeDisplayLabel(profilesById.get(serverId), serverId),
    }));
}

export type SessionListViewFilterController = Readonly<{
    filters: SessionListViewFilters;
    displayFilters: SessionListViewFilters;
    spaceMembership?: SessionListSpaceMembership;
    savedSpaceHasUnavailableHomes?: boolean;
    defaultFilters: SessionListViewFilters;
    contextDefaultFilters: SessionListViewFilters;
    updateFilters: React.Dispatch<React.SetStateAction<SessionListViewFilters>>;
    setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
    resetFilters(): void;
    navigationRequest: ReturnType<typeof useSessionListViewFilters>['navigationRequest'];
    acknowledgeNavigationRequest(): void;
    includeInactive: boolean;
    corpusStorage: SessionListCorpusStorage;
    setIncludeInactive(includeInactive: boolean): void;
    /** Edits this retained filter; Settings alone changes the device default. */
    setSource(source: SessionListViewFilters['source']): void;
    queryEnabled: boolean;
    identityConflictHomeIds: readonly string[];
    corpusPresentation: SessionListCorpusPresentation;
    queryHomes: readonly (SessionListQueryHomeInput & Readonly<{ queryKey: string }>)[];
    /**
     * Homes handed to the canonical per-Home pagination owner, or `undefined` when
     * this corpus has no owner mounted and the incumbent ordinary Sync list is the
     * source. Archived always has an owner because its released GET adapter serves
     * Homes without filtered listing.
     */
    pagingHomes: readonly (SessionListQueryHomeInput & Readonly<{ queryKey: string }>)[] | undefined;
    /** True only when mounted filter options are known and qualified facets exclude every Home. */
    emptyQuerySelectionComplete?: boolean;
    followingAvailable: boolean;
    sourceAvailable: boolean;
    homeOptions: readonly Readonly<{ serverId: string; label: string }>[];
    viewContext: SessionListViewContext;
    viewContextKey: string;
    /** Stable across focused-Home changes; changes only with this context's credential-bound corpus. */
    retentionScopeKey: string;
    /** The bound viewer Account for each Home in this view's scope. */
    viewerAccountIdByServerId?: ReadonlyMap<string, string>;
    homeCredentialStates?: ReadonlyMap<string, ServerCredentialAccountScopeBindingState>;
    fixedHomeServerIds?: ReadonlySet<string>;
    fixedAudienceKeys?: ReadonlySet<string>;
    fixedShow?: SessionListViewFilters['show'][number];
    spaces: readonly CollectionSpaceV1<'sessionWork'>[];
    selectedSpaceId: string;
    selectedSpace: CollectionSpaceV1<'sessionWork'> | null;
    activeSpace: CollectionSpaceV1<'sessionWork'> | null;
    spacesEnabled: boolean;
    spacesReady: boolean;
    spaceSettingsScope: AccountSettingsScope | null;
    includeNeedsYouEverywhere: boolean;
    isSpaceModified: boolean;
    /** When unavailable, the pane retains the mounted list and its recovery controls. */
    filterControlsRequired?: boolean;
}>;

/**
 * Canonical owner for one Sessions surface's retained filter state and query
 * projection. The Home selector remains the owner of the mounted Home set; this
 * hook seeds a temporary view selection from the credential-bound Home corpus
 * for each global or exact-Team context.
 */
export function useSessionListViewFilterController(
    corpusStorage: SessionListCorpusStorage = 'active',
    viewContext: SessionListViewContext = GLOBAL_SESSION_LIST_VIEW_CONTEXT,
    fixedShow?: SessionListViewFilters['show'][number],
    options: Readonly<{ holdSpaceQuery?: boolean }> = {},
): SessionListViewFilterController & Readonly<{
    filtersForCorpus(storage: SessionListCorpusStorage): SessionListViewFilterEditTarget;
}> {
    const selection = useSessionListSelectionState();
    const hideInactiveSessions = useSetting('hideInactiveSessions');
    const serverProfilesGeneration = useServerProfilesGeneration();
    const mountedHomeServerIds = useSessionListMountedHomeIds(selection);
    const authoritativeHomeServerIds = React.useMemo(() => {
        const profileScopeIds = listServerProfileScopeIds(listServerProfiles());
        // A same-origin bootstrap can be mounted before it has a stored profile.
        return [...new Set([
            ...profileScopeIds,
            ...(selection.activeServerId ? [selection.activeServerId] : []),
        ])];
    }, [selection.activeServerId, serverProfilesGeneration]);
    const library = viewContext.kind === 'sessionsLibrary';
    const fixedIncludeInactive = library || corpusStorage === 'archived' ? true : undefined;
    const teamServerId = viewContext.kind === 'team' ? viewContext.team.serverId : undefined;
    const teamId = viewContext.kind === 'team' ? viewContext.team.teamId : undefined;
    const context = React.useMemo(() => {
        const base = resolveSessionListViewContextDefaults(viewContext, mountedHomeServerIds, 'all');
        return fixedShow ? { contextKey: `${base.contextKey}:show:${fixedShow}`, defaults: { ...base.defaults, show: [fixedShow] } } : base;
    }, [fixedShow, mountedHomeServerIds, teamId, teamServerId, viewContext.kind]);
    const defaultSpaceName = t('sessionsList.filtersMyWork');
    const defaultSpaceFilter = React.useMemo(() => toStoredSessionListFilter(context.defaults), [context.defaults]);
    const { spaces: catalogSpaces, selectedSpaceId: boundSpaceId, selectedSpace: catalogSelectedSpace, activeSpace: catalogActiveSpace, spacesEnabled, spacesReady, spaceSettingsScope, spaceAccountScopeKey, admittedSpaces, savedSpace }
        = useCollectionSpaceBinding('sessionWork', { scope: library ? null : undefined, defaultName: defaultSpaceName, defaultFilter: defaultSpaceFilter });
    const selectedSpaceId = library ? DEFAULT_SESSION_SPACE_ID : boundSpaceId;
    const credentialServerIds = React.useMemo(() => viewContext.kind === 'team'
        ? [viewContext.team.serverId]
        : authoritativeHomeServerIds,
    [authoritativeHomeServerIds, viewContext]);
    const homeCredentialStates = useServerCredentialAccountScopeStates(credentialServerIds);
    const accountScopeResolutions = React.useMemo(() => new Map(
        [...homeCredentialStates].map(([serverId, state]) => [serverId, state.resolution] as const),
    ), [homeCredentialStates]);
    const viewerAccountIdByServerId = React.useMemo(() => new Map([...accountScopeResolutions].flatMap(([serverId, resolution]) =>
        resolution.kind === 'bound' ? [[serverId, resolution.scope.accountId] as const] : [])), [accountScopeResolutions]);
    const presented = useLayoutPresentationActive();
    const membershipTags = useStorage(useShallow(state => presented && spaceSettingsScope
        ? selectSessionSpaceMembershipTags(state.sessionOrganizationTagsByTagKey, spaceSettingsScope) : NO_MEMBERSHIP_TAGS));
    const spaces = React.useMemo(() => projectSessionSpaceMemberships(catalogSpaces, membershipTags, viewerAccountIdByServerId),
        [catalogSpaces, membershipTags, viewerAccountIdByServerId]);
    const selectedSpace = library ? null : spaces.find(space => space.id === catalogSelectedSpace?.id) ?? null;
    const activeSpace = library ? null : spaces.find(space => space.id === catalogActiveSpace?.id) ?? null;
    const contextDefaultFilters = React.useMemo(() => normalizeSessionListViewFilters(context.defaults, viewContext, fixedShow,
        fixedIncludeInactive), [context.defaults, fixedIncludeInactive, fixedShow, teamId, teamServerId, viewContext.kind]);
    const retainedContextKey = storageFilterContextKey(context.contextKey, corpusStorage);
    const participatingServerIds = viewContext.kind === 'team'
        ? [viewContext.team.serverId]
        : mountedHomeServerIds;
    const retentionScopeKey = buildSessionListViewCredentialScopeKey(
        retainedContextKey,
        accountScopeResolutions,
        participatingServerIds,
    );
    const retained = useSessionListViewFilters({
        contextKey: retainedContextKey,
        defaults: contextDefaultFilters,
        viewContext,
        fixedShow,
        fixedIncludeInactive,
        accountScopeResolutions,
        // Global Homes mount asynchronously; a Team context is fixed to its Home.
        followDefaultHomeSelection: viewContext.kind !== 'team'
            && (!activeSpace || activeSpace.id === DEFAULT_SESSION_SPACE_ID && !admittedSpaces.spaces.some(space => space.id === DEFAULT_SESSION_SPACE_ID)),
        authoritativeHomeServerIds,
        savedSpace: library ? null : spacesReady ? savedSpace ?? null : undefined,
        spaceSettingsAccountScopeKey: spaceSettingsScope ? spaceAccountScopeKey : null,
    });
    const defaultFilters = (activeSpace && retained.savedLens) || contextDefaultFilters;
    // Archived Sessions are inactive by definition, so the active list's
    // `Hide inactive sessions` preference cannot narrow this corpus: applying it
    // would make the archived destination authoritatively empty.
    const includeInactive = fixedIncludeInactive
        ? true
        : retained.filters.includeInactive ?? (hideInactiveSessions !== true);
    const membership = activeSpace?.membership;
    const { savedMembershipFilter } = retained;
    const spaceMembership = React.useMemo<SessionListSpaceMembership | undefined>(() => membership && savedMembershipFilter
        ? { filter: savedMembershipFilter, membership } : undefined, [membership, savedMembershipFilter]);
    const displayFilters = spaceMembership ? retained.refinements : retained.filters;
    // Admission is decided per exact Home. One capable Home mounts the filtered
    // corpus for the whole surface; the remaining Homes contribute their own
    // truthful loading, disabled, unsupported or offline state instead of
    // suppressing it. Only a selection where no Home can serve the query and no
    // corpus has a released GET adapter falls back to the incumbent ordinary list.
    //
    // Support is probed for every selected mounted Home, before any facet narrows
    // the set. Whether a Home can serve filtered listing is a property of that Home,
    // not of the current selection, and deriving it from the post-facet set would
    // make the tag facet's own meaning depend on itself.
    const selectedHomeServerIds = React.useMemo(
        () => mountedHomeServerIds.filter((serverId) => displayFilters.homeServerIds.includes(serverId)),
        [mountedHomeServerIds, displayFilters.homeServerIds],
    );
    const otherCorpus = corpusStorage === 'active' ? 'archived' : 'active';
    const otherDraft = React.useMemo(() => library ? readLibraryRetainedFilterDraft({
        contextKey: storageFilterContextKey(context.contextKey, otherCorpus),
        defaults: contextDefaultFilters,
        viewContext,
        accountScopeResolutions,
        authoritativeHomeServerIds,
    }) : undefined, [accountScopeResolutions, authoritativeHomeServerIds, context.contextKey, contextDefaultFilters,
        library, otherCorpus, viewContext]);
    const otherSelectedHomeIds = otherDraft?.filters.homeServerIds;
    const featureHomeIds = React.useMemo(() => otherSelectedHomeIds
        ? mountedHomeServerIds.filter(serverId => selectedHomeServerIds.includes(serverId) || otherSelectedHomeIds.includes(serverId))
        : selectedHomeServerIds, [mountedHomeServerIds, otherSelectedHomeIds, selectedHomeServerIds]);
    const homeSupportByServerId = useSessionListQueryHomeSupportByServerId(featureHomeIds, true);
    const followingSupportByServerId = useSessionListFeatureHomeSupportByServerId(
        'sessions.following',
        featureHomeIds,
        true,
    );
    const sourceSupportByServerId = useSessionListFeatureHomeSupportByServerId(
        'sessions.direct',
        featureHomeIds,
        true,
    );
    const queryEnabled = resolveSelectedHomeFeatureAvailability(selectedHomeServerIds, homeSupportByServerId);
    const identityConflictHomeIds = React.useMemo(
        () => findSelectedHomeIdentityConflicts(selectedHomeServerIds, homeSupportByServerId),
        [selectedHomeServerIds, homeSupportByServerId],
    );
    const followingAvailable = resolveSelectedHomeFeatureAvailability(selectedHomeServerIds, followingSupportByServerId);
    const sourceAvailable = resolveSelectedHomeFeatureAvailability(selectedHomeServerIds, sourceSupportByServerId);
    // A selected Project asks its Home for every key its Sessions may carry (owner 11-08); no census read otherwise.
    const hasProjectFilter = Boolean(displayFilters.projects?.include.length || displayFilters.projects?.exclude.length);
    const workspaceRefs = useWorkspaceRefs(hasProjectFilter);
    const projectRefs = hasProjectFilter ? workspaceRefs : undefined;
    const { queryHomes, unmountedQueryHomes } = React.useMemo(() => {
        const queryOptions = {
            workspaceRefs: projectRefs,
            storage: corpusStorage,
            // Completed step Sessions still belong beneath their Run. The query
            // keeps them available; the list's canonical activity projection
            // applies the person's ordinary Session preference after nesting.
            includeInactive: includeInactive || (corpusStorage === 'active' && retained.filters.show.includes('runs')),
            mountedHomeServerIds,
            // No selected Home can express tags structurally, so the released GET
            // adapter serves the corpus and the qualified tag selection narrows its
            // loaded rows locally instead of producing an unanswerable request.
            tagFacet: queryEnabled || spaceMembership ? 'query' : 'local',
            sectionFacet: library || queryEnabled || spaceMembership ? 'query' : 'local',
            folderPlacement: library ? 'withLead' : undefined,
            spaceMembership,
            viewerAccountIdByServerId,
        } satisfies Parameters<typeof buildSessionListFilterQueryHomes>[1];
        // Saved Home clauses live inside Space membership, outside the temporary refinements.
        // Project omitted Homes with the same qualified facets before marking them unsearched.
        const unmountedServerIds = retained.filters.homeServerIds.filter(serverId => !mountedHomeServerIds.includes(serverId));
        const unmountedQueryHomes = unmountedServerIds.length > 0
            ? buildSessionListFilterQueryHomes({ ...displayFilters, homeServerIds: unmountedServerIds }, {
                ...queryOptions, mountedHomeServerIds: unmountedServerIds, tagFacet: 'query',
            }).filter(({ query }) => !query.membership || query.membership.filter || query.membership.tagIds.length > 0)
                .map(home => ({ ...home, mounted: false as const }))
            : [];
        const queryHomes = buildSessionListFilterQueryHomes(displayFilters, queryOptions).map((home) => ({
            ...home,
            // The Library groups every admitted row before the viewport is known.
            // Settle missing display projections through the query's existing batched reader.
            hydration: library ? 'required' as const : undefined,
            ordinaryAdapter: resolveSessionListFilterOrdinaryPageAdapter(displayFilters, home.query,
                // On an already active mixed-Home query, keep the incumbent
                // legacy corpus available across every Source value.
                (queryEnabled || unmountedQueryHomes.length > 0) && homeSupportByServerId[home.serverId] === false
                    && resolveOrdinarySessionListHomeOwner(home.serverId) !== null),
        }));
        return { queryHomes, unmountedQueryHomes };
    }, [corpusStorage, includeInactive, mountedHomeServerIds, queryEnabled, homeSupportByServerId, retained.filters.homeServerIds, retained.filters.show,
        displayFilters, library, spaceMembership, viewerAccountIdByServerId, projectRefs]);
    const useQuerySource = unmountedQueryHomes.length > 0 || library || Boolean(spaceMembership) || shouldUseSessionListFilterQuerySource(displayFilters, {
        mountedHomeServerIds,
        queryEnabled,
        hasOrdinaryAdapter: queryHomes.some((home) => home.ordinaryAdapter !== null),
    });
    // While a saved desktop Home selection is unresolved, keep the query surface pending
    // so a slow Settings reply cannot briefly reveal the personal list in its place.
    const savedSpacePending = options.holdSpaceQuery !== undefined && !spacesReady && selectedSpaceId !== DEFAULT_SESSION_SPACE_ID;
    const holdSpaceQuery = options.holdSpaceQuery === true && spaceMembership !== undefined;
    const pagingHomes = React.useMemo(() => {
        if (savedSpacePending) return [];
        if (!useQuerySource) return undefined;
        const homes = unmountedQueryHomes.length > 0 ? [...queryHomes, ...unmountedQueryHomes] : queryHomes;
        return holdSpaceQuery ? homes.map((home) => ({ ...home, deferRead: true })) : homes;
    }, [holdSpaceQuery, queryHomes, savedSpacePending, unmountedQueryHomes, useQuerySource]);
    const corpusPresentation: SessionListCorpusPresentation = queryEnabled || spaceMembership
        ? 'semantic_query'
        : 'legacy_owner_or_direct';
    const emptyQuerySelectionComplete = !savedSpacePending && isSessionListEmptyQuerySelectionComplete({
        useQuerySource,
        mountedHomeCount: mountedHomeServerIds.length,
        queryHomeCount: queryHomes.length + unmountedQueryHomes.length,
    });
    const homeOptions = React.useMemo(() => buildSessionListFilterHomeOptions(
        viewContext.kind === 'team' ? [viewContext.team.serverId] : mountedHomeServerIds,
    ), [mountedHomeServerIds, viewContext]);
    const fixedHomeServerIds = React.useMemo(
        () => viewContext.kind === 'team'
            ? new Set([viewContext.team.serverId])
            : undefined,
        [viewContext],
    );
    const fixedAudienceKeys = React.useMemo(
        () => viewContext.kind === 'team'
            ? new Set([buildQualifiedAudienceSelectionKey({
                serverId: viewContext.team.serverId,
                kind: 'team',
                teamId: viewContext.team.teamId,
            })])
            : undefined,
        [viewContext],
    );
    const updateFilters = retained.updateFilters;
    const setIncludeInactive = React.useCallback((value: boolean) => {
        if (fixedIncludeInactive) return;
        updateFilters(current => current.includeInactive === value ? current : { ...current, includeInactive: value });
    }, [fixedIncludeInactive, updateFilters]);
    const setSource = React.useCallback((source: SessionListViewFilters['source']) => {
        updateFilters((current) => (current.source === source ? current : { ...current, source }));
    }, [updateFilters]);

    const filtersForCorpus = React.useCallback((storage: SessionListCorpusStorage): SessionListViewFilterEditTarget => {
        if (storage !== otherCorpus || !otherDraft || !otherSelectedHomeIds) {
            return { corpusStorage, updateFilters, queryEnabled, followingAvailable, sourceAvailable, homeOptions, fixedHomeServerIds };
        }
        const selected = mountedHomeServerIds.filter(serverId => otherSelectedHomeIds.includes(serverId));
        return {
            corpusStorage: storage,
            updateFilters: otherDraft.updateFilters,
            queryEnabled: resolveSelectedHomeFeatureAvailability(selected, homeSupportByServerId),
            followingAvailable: resolveSelectedHomeFeatureAvailability(selected, followingSupportByServerId),
            sourceAvailable: resolveSelectedHomeFeatureAvailability(selected, sourceSupportByServerId),
            homeOptions,
            fixedHomeServerIds,
        };
    }, [corpusStorage, fixedHomeServerIds, followingAvailable, followingSupportByServerId, homeOptions, homeSupportByServerId,
        mountedHomeServerIds, otherCorpus, otherDraft, otherSelectedHomeIds, queryEnabled, sourceAvailable, sourceSupportByServerId, updateFilters]);

    return React.useMemo(() => ({
        ...retained,
        filtersForCorpus,
        displayFilters,
        spaceMembership,
        defaultFilters,
        contextDefaultFilters,
        spaces,
        selectedSpaceId,
        selectedSpace,
        activeSpace,
        spacesEnabled: !library && spacesEnabled,
        spacesReady: library || spacesReady,
        spaceSettingsScope,
        includeNeedsYouEverywhere: activeSpace?.includeNeedsYouEverywhere ?? false,
        isSpaceModified: !sameStrictJsonValue(toStoredSessionListFilter(retained.filters), toStoredSessionListFilter(defaultFilters)),
        // All accessible broadens the default corpus; other edits still need
        // their controls when empty, including conditions stored in a Space.
        filterControlsRequired: corpusStorage === 'archived' || retained.savedSpaceHasUnavailableHomes || retained.filters.searchQuery.trim().length > 0
            || !sameStrictJsonValue({ ...retained.filters, searchQuery: '',
                scope: retained.filters.scope === 'all_accessible' ? contextDefaultFilters.scope : retained.filters.scope,
            }, contextDefaultFilters),
        includeInactive,
        corpusStorage,
        setIncludeInactive,
        setSource,
        queryEnabled,
        identityConflictHomeIds,
        corpusPresentation,
        queryHomes,
        pagingHomes,
        emptyQuerySelectionComplete,
        followingAvailable,
        sourceAvailable,
        homeOptions,
        viewContext,
        viewContextKey: context.contextKey,
        retentionScopeKey,
        homeCredentialStates,
        viewerAccountIdByServerId,
        fixedHomeServerIds,
        fixedAudienceKeys,
        fixedShow,
    }), [
        context.defaults,
        defaultFilters,
        contextDefaultFilters,
        spaces,
        selectedSpaceId,
        selectedSpace,
        activeSpace,
        spacesEnabled,
        spacesReady,
        spaceSettingsScope,
        context.contextKey,
        corpusStorage,
        fixedAudienceKeys,
        fixedHomeServerIds,
        fixedShow,
        filtersForCorpus,
        followingAvailable,
        homeOptions,
        includeInactive,
        pagingHomes,
        emptyQuerySelectionComplete,
        queryEnabled,
        identityConflictHomeIds,
        corpusPresentation,
        queryHomes,
        retained,
        displayFilters,
        spaceMembership,
        retentionScopeKey,
        homeCredentialStates,
        viewerAccountIdByServerId,
        setIncludeInactive,
        setSource,
        sourceAvailable,
        viewContext,
    ]);
}
