import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Third-party rendering is outside this listing contract; its streaming renderer is unused here.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSectionSnapshotResponseFixture } from '@/dev/testkit/fixtures/sessionFolderTree';
import {
    buildSessionListIndexNodeId,
    type SessionListIndexItem,
} from '@/sync/domains/sessionList/sessionListIndex';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListQueryHomeState } from '@/sync/domains/session/listing/sessionListQueryController';
import type { VisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import { storage } from '@/sync/domains/state/storageStore';
import * as organizationViewState from '@/sync/domains/session/organization/viewState';

import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import type { SessionListViewFilterController } from './search/useSessionListViewFilterController';
import { createSessionListViewFilterDefaults } from './search/sessionListViewFilters';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const HOME = 'server_a';
const TEAM_HOME = 'server_b';
const APPLIED_QUERY_KEY = 'query-b';

/**
 * The contextual transcript provider is the genuine boundary here: this captures the
 * eligibility the main-list host hands it and replays a provider result. Everything
 * that decides whether a hit may become a row stays real.
 */
const memorySearchCalls = vi.hoisted(() => ({
    lastEligibleSessionIds: undefined as readonly string[] | undefined,
    searchedServerIds: [] as string[],
    targets: [] as Array<{ sessionKey: string; serverId: string; accountId: string; sessionId: string; reasons: readonly ['transcript']; sourceMachineId: string | null }>,
}));
const universalSearchOpenSpy = vi.hoisted(() => vi.fn());
const observeOrganization = vi.hoisted(() => vi.fn());

vi.mock('./search/useSessionListMemorySearchAugmentation', () => ({
    SESSION_LIST_MEMORY_SEARCH_MIN_QUERY_LENGTH: 2,
    useSessionListMemorySearchContext: (target?: { serverId?: string | null }) => ({
        providerDecision: { provider: 'home', queryAvailable: true, homeServerId: String(target?.serverId ?? '') },
        isHomeProvider: true,
        serverId: String(target?.serverId ?? ''),
        machineId: null,
        activeScopeKey: `scope:${String(target?.serverId ?? '')}`,
        accountBinding: target?.serverId
            ? {
                accountId: target.serverId === TEAM_HOME ? 'account-b' : 'account-a',
                isCurrent: () => true,
                onRetire: () => () => {},
                revision: 1,
            }
            : null,
    }),
    useSessionListMemorySearchAugmentationForContext: (
        input: { searchQuery: string; eligibleSessionIds?: readonly string[] },
        context: { activeScopeKey: string; serverId: string },
    ) => {
        memorySearchCalls.lastEligibleSessionIds = input.eligibleSessionIds;
        memorySearchCalls.searchedServerIds.push(context.serverId);
        return {
            memoryMatchedSessionKeys: new Set(memorySearchCalls.targets.map((target) => target.sessionKey)),
            memoryMatchedSessionTargets: memorySearchCalls.targets,
            isSearchingMemory: false,
            lastSuccessfulQuery: input.searchQuery.trim(),
            lastSuccessfulScopeKey: context.activeScopeKey,
            activeScopeKey: context.activeScopeKey,
        };
    },
}));

vi.mock('@/hooks/session/useSessionListSelectionState', () => ({
    useSessionListSelectionState: () => ({
        enabled: false,
        presentation: 'single',
        activeTarget: null,
        activeServerId: HOME,
        allowedServerIds: [HOME],
        selectedServerCount: 1,
    }),
}));

vi.mock('@/auth/context/AuthContext', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/auth/context/AuthContext')>(),
    getCurrentAuth: () => null,
    useAuth: () => ({ refreshFromActiveServer: async () => undefined }),
}));

installSessionShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ pathname: '/' }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    // The real store owns rows, membership and searchable text; this suite seeds it
    // through the canonical row writers rather than stubbing the projection.
    storage: async (importOriginal) => {
        const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
        return {
            ...actual,
            useSessionOrganizationProjections(serverIds: readonly string[]) {
                observeOrganization(serverIds);
                return actual.useSessionOrganizationProjections(serverIds);
            },
        };
    },
});

function renderableSession(id: string, name: string): SessionListRenderableSession {
    return {
        id,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: false,
        activeAt: 0,
        archivedAt: null,
        metadata: { name },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'offline',
    } as unknown as SessionListRenderableSession;
}

function sessionNodeId(serverId: string, sessionId: string): string {
    return buildSessionListIndexNodeId({ type: 'session', serverId, sessionId });
}

function homeState(
    appliedQueryKey: string,
    sessionIds: readonly string[],
    serverId = HOME,
): SessionListQueryHomeState {
    return {
        requestedQueryKey: APPLIED_QUERY_KEY,
        appliedQueryKey,
        addresses: sessionIds.map((sessionId) => ({ serverId, sessionId })),
        nextCursor: 'cursor-1',
        hasNext: true,
        attentionNextCursor: null,
        attentionHasNext: false,
        phase: 'ready',
        freshnessAt: 10,
        homeObservation: { phase: 'ready', lastSuccessAt: 10 },
        failureReason: null,
        failureCode: null,
        appliedSourceKind: 'query',
    };
}

const VISIBLE_INDEX: readonly SessionListIndexItem[] = [
    { type: 'header', title: 'Today', headerKind: 'date', groupKey: 'group-a', serverId: HOME },
    { type: 'session', sessionId: 'in-view', serverId: HOME, groupKey: 'group-a', groupKind: 'date' },
];

function buildPaneState(
    state: SessionListQueryHomeState,
    serverId = HOME,
    index?: readonly SessionListIndexItem[],
): VisibleSessionListPaneState {
    const visibleIndex = index ?? (serverId === HOME
        ? VISIBLE_INDEX
        : [
            { type: 'header', title: 'Today', headerKind: 'date', groupKey: 'group-a', serverId },
            { type: 'session', sessionId: 'in-view', serverId, groupKey: 'group-a', groupKind: 'date' },
        ]);
    return {
        summary: { sessionsReady: true, sessionCount: 1 },
        visibleSessionListIndex: visibleIndex,
        hasHiddenInactiveSessions: false,
        
        showLoading: false,
        showEmptyState: false,
        query: {
            active: true,
            statesByServerId: { [serverId]: state },
            byServerId: { [serverId]: visibleIndex },
            source: visibleIndex,
            coverageComplete: false,
            loadNext: async () => {},
            refresh: async () => {},
            retry: async () => {},
        },
    } as unknown as VisibleSessionListPaneState;
}

function buildFilterController(
    overrides: Partial<SessionListViewFilterController> = {},
): SessionListViewFilterController {
    const filters = {
        ...createSessionListViewFilterDefaults(),
        scope: 'my_work' as const,
        attention: 'any' as const,
        homeServerIds: [HOME],
        audiences: { include: [], exclude: [] },
        tagIds: { include: [], exclude: [] },
        source: 'all' as const,
        searchQuery: 'needle',
    };
    return {
        filters,
        defaultFilters: { ...filters, searchQuery: '' },
        contextDefaultFilters: { ...filters, searchQuery: '' },
        spaces: [],
        selectedSpaceId: '',
        selectedSpace: null,
        activeSpace: null,
        spacesEnabled: true,
        spacesReady: true,
        spaceSettingsScope: null,
        includeNeedsYouEverywhere: false,
        isSpaceModified: false,
        navigationRequest: null,
        acknowledgeNavigationRequest: () => {},
        removeAuthoritativelyDeletedSelections: () => {},
        corpusStorage: 'active',
        corpusPresentation: 'semantic_query',
        pagingHomes: undefined,
        updateFilters: () => {},
        setSearchQuery: () => {},
        resetFilters: () => {},
        includeInactive: true,
        setIncludeInactive: () => {},
        setSource: () => {},
        queryEnabled: true,
        identityConflictHomeIds: [],
        queryHomes: [{
            serverId: HOME,
            queryKey: APPLIED_QUERY_KEY,
            query: {
                v: 1,
                storage: 'active',
                includeInactive: true,
                scope: 'my_work',
                attention: 'any',
                audiences: { include: [], exclude: [] },
                tagIds: { include: [], exclude: [] },
            },
        }],
        followingAvailable: true,
        sourceAvailable: false,
        homeOptions: [{ serverId: HOME, label: HOME }],
        viewContext: { kind: 'global' },
        viewContextKey: 'global',
        retentionScopeKey: 'global:home-a',
        ...overrides,
        displayFilters: overrides.displayFilters ?? overrides.filters ?? filters,
    } satisfies SessionListViewFilterController;
}

const { useSessionListViewStateFromPaneState } = await import('./useSessionListViewState');

async function renderMainListViewState(
    state: SessionListQueryHomeState,
    filterController = buildFilterController(),
    serverId = HOME,
    index?: readonly SessionListIndexItem[],
) {
    const observed: {
        renders: number;
        nodeIds: readonly string[];
        searchScopeLabel?: string;
        filterControl?: React.ReactNode;
        onSearchEverything?: (query: string) => void;
    } = {
        renders: 0,
        nodeIds: [],
    };

    function Probe() {
        observed.renders += 1;
        const viewState = useSessionListViewStateFromPaneState(
            'all',
            buildPaneState(state, serverId, index),
            filterController,
            {
                pathname: '/',
                surfaceOwnership: {
                    ownerKey: 'phone-root',
                    visible: true,
                    dataActive: true,
                    interactive: true,
                },
            },
        );
        observed.nodeIds = viewState.nodeIds;
        observed.searchScopeLabel = viewState.searchChrome.searchScopeLabel;
        observed.filterControl = viewState.searchChrome.filterControl;
        observed.onSearchEverything = viewState.searchChrome.onSearchEverything;
        return null;
    }

    const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
    const screen = await renderScreen(
        <UniversalSearchRuntimeProvider value={{ open: universalSearchOpenSpy, buildCommands: () => [] } as never}>
            <Probe />
        </UniversalSearchRuntimeProvider>,
    );
    await act(async () => {});
    return { observed, screen };
}

describe('main-list contextual search structural membership', () => {
    it('uses the pane’s organization projection when the sidebar mounts', async () => {
        const { useSessionListPaneProjection } = await import('./useSessionListPaneProjection');
        const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
        const { buildSessionListFilterHomeOptions } = await import('./search/useSessionListViewFilterController');
        const base = buildFilterController();
        const filterController = buildFilterController({
            pagingHomes: base.queryHomes,
            homeOptions: buildSessionListFilterHomeOptions([HOME, TEAM_HOME]),
        });
        storage.getState().applySessionOrganizationSnapshot(TEAM_HOME,
            createSectionSnapshotResponseFixture({ folderId: 'studio-section', name: 'Studio' }).snapshot);
        let paneState: VisibleSessionListPaneState | undefined;
        const renderCounts: Array<{ projections: number; observations: number }> = [];
        const build = vi.spyOn(organizationViewState, 'buildSessionOrganizationListViewStateForServers');

        function Sidebar() {
            const priorBuilds = build.mock.calls.length;
            const priorObservers = observeOrganization.mock.calls.length;
            const pane = useSessionListPaneProjection('persisted', filterController);
            paneState = pane;
            useSessionListViewStateFromPaneState('persisted', pane, filterController, { pathname: '/' });
            renderCounts.push({ projections: build.mock.calls.length - priorBuilds, observations: observeOrganization.mock.calls.length - priorObservers });
            return null;
        }

        const screen = await renderScreen(
            <UniversalSearchRuntimeProvider value={{ open: universalSearchOpenSpy, buildCommands: () => [] } as never}>
                <Sidebar />
            </UniversalSearchRuntimeProvider>,
        );
        try {
            expect.soft(renderCounts[0]).toEqual({ projections: 1, observations: 1 });
            expect(paneState?.organizationProjectionsByServerId?.[TEAM_HOME]?.foldersById['studio-section']).toBeDefined();
        } finally {
            await screen.unmount();
            build.mockRestore();
            storage.getState().clearSessionOrganizationForServer(TEAM_HOME);
        }
    });

    beforeEach(() => {
        memorySearchCalls.lastEligibleSessionIds = undefined;
        memorySearchCalls.searchedServerIds = [];
        memorySearchCalls.targets = [];
        universalSearchOpenSpy.mockClear();
        // The canonical row cache is a union of everything this Account has loaded,
        // including rows that only ever satisfied an earlier query.
        storage.getState().mergeSessionListRowsForServerScope(HOME, [
            renderableSession('in-view', 'needle alpha'),
            renderableSession('hidden-by-filters', 'needle beta'),
            renderableSession('stale-a', 'needle gamma'),
        ]);
        storage.getState().mergeSessionListRowsForServerScope(TEAM_HOME, [
            renderableSession('in-view', 'needle team alpha'),
            renderableSession('team-other-match', 'needle team beta'),
        ]);
    });

    afterEach(() => {
        storage.getState().clearSessionListRowsForServerScope(HOME);
        storage.getState().clearSessionListRowsForServerScope(TEAM_HOME);
        standardCleanup();
    });

    it('does not render for unrelated Profile changes and still follows Account identity', async () => {
        const initialProfile = storage.getState().profile;
        const { observed } = await renderMainListViewState(homeState(APPLIED_QUERY_KEY, ['in-view']));
        try {
            const before = observed.renders;
            await act(async () => storage.setState({ profile: { ...initialProfile, firstName: 'Updated' } }));
            expect(observed.renders - before).toBe(0);
            await act(async () => storage.setState({ profile: { ...initialProfile, id: 'other-account' } }));
            expect(observed.renders).toBeGreaterThan(before);
        } finally {
            await act(async () => storage.setState({ profile: initialProfile }));
        }
    });

    it.each([
        { branch: 'no parent', hasParent: false, otherHome: TEAM_HOME, otherSession: 'team-other-match' },
        { branch: 'one parent', hasParent: true, otherHome: HOME, otherSession: 'stale-a' },
    ])('does not render the list for unrelated Session ticks with $branch', async ({ hasParent, otherHome, otherSession }) => {
        const index: readonly SessionListIndexItem[] = hasParent ? [
            ...VISIBLE_INDEX,
            {
                type: 'session',
                sessionId: 'hidden-by-filters',
                serverId: HOME,
                reportsParentNodeId: sessionNodeId(HOME, 'in-view'),
            },
        ] : VISIBLE_INDEX;
        const filters = { ...buildFilterController().filters, searchQuery: '' };
        const { observed } = await renderMainListViewState(
            homeState(APPLIED_QUERY_KEY, hasParent ? ['in-view', 'hidden-by-filters'] : ['in-view']),
            buildFilterController({
                filters,
                viewerAccountIdByServerId: new Map([[HOME, 'account-a'], [TEAM_HOME, 'account-b']]),
            }),
            HOME,
            index,
        );
        const before = observed.renders;
        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => storage.getState().mergeSessionListRowsForServerScope(otherHome, [{
                ...renderableSession(otherSession, 'needle unrelated'),
                activeAt: tick + 10,
                updatedAt: tick + 10,
                thinking: tick % 2 === 1,
            }]));
        }
        expect(observed.renders - before).toBe(0);
    });

    it('keeps the filter control mounted when no selected Home serves filtered listing or Source', async () => {
        const { observed } = await renderMainListViewState(
            homeState(APPLIED_QUERY_KEY, ['in-view']),
            buildFilterController({
                queryEnabled: false,
                sourceAvailable: false,
                corpusPresentation: 'legacy_owner_or_direct',
                corpusStorage: 'active',
            } as never),
        );

        // Hide inactive lives only in this editor now; the sections inside are
        // individually availability-gated, so the host itself must not disappear.
        expect(observed.filterControl).toBeDefined();
    });

    it('admits only rows in the current structural corpus as metadata Other matches', async () => {
        const { observed } = await renderMainListViewState(
            homeState(APPLIED_QUERY_KEY, ['in-view', 'hidden-by-filters']),
        );

        expect(observed.nodeIds).toContain(sessionNodeId(HOME, 'in-view'));
        // In the corpus but outside the current rendered view: still a valid match.
        expect(observed.nodeIds).toContain(sessionNodeId(HOME, 'hidden-by-filters'));
        // Only ever satisfied an earlier query: cache presence is not membership.
        expect(observed.nodeIds).not.toContain(sessionNodeId(HOME, 'stale-a'));
    });

    it('never promotes a provider transcript hit outside the current structural corpus', async () => {
        memorySearchCalls.targets = [{
            sessionKey: sessionAddressKey({ serverId: HOME, sessionId: 'stale-a' }),
            serverId: HOME,
            accountId: 'account-a',
            sessionId: 'stale-a',
            reasons: ['transcript'],
            sourceMachineId: null,
        }];

        const { observed } = await renderMainListViewState(
            homeState(APPLIED_QUERY_KEY, ['in-view', 'hidden-by-filters']),
        );

        expect(observed.nodeIds).not.toContain(sessionNodeId(HOME, 'stale-a'));
        expect(observed.nodeIds).toContain(sessionNodeId(HOME, 'hidden-by-filters'));
        // Nothing listed matched in its transcript, so the list doesn't announce transcript matches.
        expect(observed.searchScopeLabel).toBeUndefined();
    });

    it('scopes the provider eligibility to the exact Home structural corpus', async () => {
        memorySearchCalls.targets = [{
            sessionKey: sessionAddressKey({ serverId: HOME, sessionId: 'hidden-by-filters' }),
            serverId: HOME,
            accountId: 'account-a',
            sessionId: 'hidden-by-filters',
            reasons: ['transcript'],
            sourceMachineId: null,
        }];
        const { observed } = await renderMainListViewState(homeState(APPLIED_QUERY_KEY, ['in-view', 'hidden-by-filters']));

        expect(memorySearchCalls.lastEligibleSessionIds).toEqual(['in-view', 'hidden-by-filters']);
        expect(observed.searchScopeLabel).toBe(`sessionsList.searchMatchTranscript · ${HOME}`);
    });

    it('binds Team transcript search to the Team Home while another Home is focused', async () => {
        memorySearchCalls.targets = [{
            sessionKey: sessionAddressKey({ serverId: TEAM_HOME, sessionId: 'team-other-match' }),
            serverId: TEAM_HOME,
            accountId: 'account-b',
            sessionId: 'team-other-match',
            reasons: ['transcript'],
            sourceMachineId: null,
        }];
        const filters = {
            ...createSessionListViewFilterDefaults(),
            scope: 'all_accessible' as const,
            attention: 'any' as const,
            homeServerIds: [TEAM_HOME],
            audiences: { include: [{ serverId: TEAM_HOME, kind: 'team' as const, teamId: 'team-acme' }], exclude: [] },
            tagIds: { include: [], exclude: [] },
            source: 'all' as const,
            searchQuery: 'needle',
        };
        const filterController = buildFilterController({
            filters,
            defaultFilters: filters,
            queryHomes: [{
                serverId: TEAM_HOME,
                queryKey: APPLIED_QUERY_KEY,
                query: {
                    v: 1,
                    storage: 'active',
                    includeInactive: true,
                    scope: 'all_accessible',
                    attention: 'any',
                    audiences: { include: [{ kind: 'team', teamId: 'team-acme' }], exclude: [] },
                    tagIds: { include: [], exclude: [] },
                },
            }],
            homeOptions: [{ serverId: TEAM_HOME, label: 'Studio Home B' }],
            viewContext: {
                kind: 'team',
                team: { serverId: TEAM_HOME, teamId: 'team-acme' },
                teamDisplayName: 'Acme',
            },
            viewContextKey: `team:${TEAM_HOME}:team-acme`,
        });

        const { observed } = await renderMainListViewState(
            homeState(APPLIED_QUERY_KEY, ['in-view', 'team-other-match'], TEAM_HOME),
            filterController,
            TEAM_HOME,
        );

        expect(new Set(memorySearchCalls.searchedServerIds)).toEqual(new Set([TEAM_HOME]));
        expect(memorySearchCalls.lastEligibleSessionIds).toEqual(['in-view', 'team-other-match']);
        expect(observed.searchScopeLabel).toBe('sessionsList.searchMatchTranscript · Studio Home B');
        expect(observed.nodeIds).toContain(sessionNodeId(TEAM_HOME, 'team-other-match'));
    });

    it('opens Search everything with the explicit Team Home credential scope while Home A stays focused', async () => {
        const filters = {
            ...createSessionListViewFilterDefaults(),
            scope: 'all_accessible' as const,
            attention: 'any' as const,
            homeServerIds: [TEAM_HOME],
            audiences: { include: [{ serverId: TEAM_HOME, kind: 'team' as const, teamId: 'team-acme' }], exclude: [] },
            tagIds: { include: [], exclude: [] },
            source: 'all' as const,
            searchQuery: 'needle',
        };
        const filterController = buildFilterController({
            filters,
            defaultFilters: filters,
            queryHomes: [{
                serverId: TEAM_HOME,
                queryKey: APPLIED_QUERY_KEY,
                query: {
                    v: 1,
                    storage: 'active',
                    includeInactive: true,
                    scope: 'all_accessible',
                    attention: 'any',
                    audiences: { include: [{ kind: 'team', teamId: 'team-acme' }], exclude: [] },
                    tagIds: { include: [], exclude: [] },
                },
            }],
            homeOptions: [{ serverId: TEAM_HOME, label: 'Studio Home B' }],
            viewContext: {
                kind: 'team',
                team: { serverId: TEAM_HOME, teamId: 'team-acme' },
                teamDisplayName: 'Acme',
            },
            viewContextKey: `team:${TEAM_HOME}:team-acme`,
        });

        const { observed } = await renderMainListViewState(
            homeState(APPLIED_QUERY_KEY, ['in-view'], TEAM_HOME),
            filterController,
            TEAM_HOME,
        );

        act(() => observed.onSearchEverything?.('needle'));

        expect(universalSearchOpenSpy).toHaveBeenCalledWith('needle', {
            accountId: 'account-b',
            serverId: TEAM_HOME,
            sessionId: null,
            machineId: null,
            rootPath: null,
        });
        expect(universalSearchOpenSpy).not.toHaveBeenCalledWith(
            'needle',
            expect.objectContaining({ accountId: 'account-a', serverId: HOME }),
        );
    });

    it('treats a Home whose applied corpus is stale as contributing no membership', async () => {
        memorySearchCalls.targets = [{
            sessionKey: sessionAddressKey({ serverId: HOME, sessionId: 'hidden-by-filters' }),
            serverId: HOME,
            accountId: 'account-a',
            sessionId: 'hidden-by-filters',
            reasons: ['transcript'],
            sourceMachineId: null,
        }];

        const { observed } = await renderMainListViewState(homeState('query-a', ['in-view', 'hidden-by-filters']));

        expect(memorySearchCalls.lastEligibleSessionIds).toEqual([]);
        expect(observed.nodeIds).not.toContain(sessionNodeId(HOME, 'hidden-by-filters'));
        expect(observed.nodeIds).not.toContain(sessionNodeId(HOME, 'stale-a'));
    });

    it('keeps the incumbent filter control reachable for local Source filtering without server queries', async () => {
        const { observed } = await renderMainListViewState(
            homeState(APPLIED_QUERY_KEY, ['in-view']),
            buildFilterController({ queryEnabled: false, sourceAvailable: true }),
        );

        expect(observed.filterControl).toBeTruthy();
    });
});
