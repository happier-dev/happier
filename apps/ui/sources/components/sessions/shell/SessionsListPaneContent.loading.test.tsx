import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import type { VisibleSessionListPaneStateOptions } from '@/hooks/session/useVisibleSessionListPaneState';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sessionListState = vi.hoisted(() => ({
    calls: 0,
    /** Mounts of the pane-state owner (it holds the list's query and its answered rows). */
    mounts: 0,
    callOptions: [] as Array<Record<string, unknown> | undefined>,
    unfilteredCount: undefined as number | undefined,
    hideInactive: false,
    teamRows: [] as unknown[],
    guidanceKind: 'create_session' as 'create_session' | 'select_session',
    paneState: {
        summary: {
            sessionsReady: false,
            sessionCount: 0,
        },
        visibleSessionListViewData: [{ type: 'session', session: { id: 'session-1' } }] as any[],
        hasHiddenInactiveSessions: false,
        showLoading: true,
        showEmptyState: false,
    },
}));

const filterControllerState = vi.hoisted(() => ({
    controller: {
        corpusStorage: 'active',
        viewContext: { kind: 'global' },
        get displayFilters() { return this.filters; },
        filters: {
            show: ['sessions', 'runs'],
            scope: 'my_work',
            attention: 'any',
            homeServerIds: ['home-a'],
            audiences: { include: [], exclude: [] },
            tagIds: { include: [], exclude: [] },
            source: 'all',
            searchQuery: '',
        },
        queryEnabled: true,
        filterControlsRequired: false,
        get includeInactive() { return !sessionListState.hideInactive; },
        queryHomes: [{ serverId: 'home-a', queryKey: 'query-a', query: {} }],
        // The canonical controller exposes one paging-homes decision; the pane no
        // longer re-derives it from `queryEnabled`.
        pagingHomes: [{ serverId: 'home-a', queryKey: 'query-a', query: {} }],
        sourceAvailable: true,
        updateFilters: vi.fn(),
        retentionScopeKey: 'global:home-a',
    },
}));

installSessionShellCommonModuleMocks({
    // The testkit storage stub: the pane's data hooks are mocked here, and passing the real store through hits the
    // storage → hooks → scm → apiSocket → storage import cycle under vi.mock (sessionShellTestHelpers.ts:134).
    storage: async () => ({}),
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            ActivityIndicator: 'ActivityIndicator',
            View: 'View',
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                textSecondary: '#777',
                groupped: { background: '#fff' },
            },
        });
    },
});

vi.mock('@/hooks/session/useVisibleSessionListPaneState', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/hooks/session/useVisibleSessionListPaneState')>();
    return {
        useVisibleSessionListPaneState: (_storageKind: string, options?: VisibleSessionListPaneStateOptions) => {
            // These cases select one implementation before mounting and never switch it in place.
            /* eslint-disable react-hooks/rules-of-hooks */
            if (sessionListState.unfilteredCount !== undefined) return actual.useVisibleSessionListPaneState('all', options);
            React.useEffect(() => { sessionListState.mounts += 1; }, []);
            /* eslint-enable react-hooks/rules-of-hooks */
            sessionListState.calls += 1;
            sessionListState.callOptions.push(options);
            return sessionListState.paneState;
        },
    };
});

vi.mock('@/hooks/session/useVisibleSessionListSummaryState', () => ({
    useVisibleSessionListSummaryState: () => ({ summary: { sessionsReady: true, sessionCount: sessionListState.unfilteredCount ?? 0 } }),
}));

vi.mock('@/hooks/session/useVisibleSessionListViewState', () => ({
    useVisibleSessionListViewState: () => ({
        visibleSessionListIndex: [],
        hasHiddenInactiveSessions: sessionListState.hideInactive,
        filterResult: { matchedCount: 0, coverage: 'complete' },
    }),
}));

// The Teams the Home answered for this person; the directory's own read is covered by its owner.
vi.mock('@/hooks/teams/useTeamsDirectory', () => ({
    useTeamsDirectory: (options?: { enabled?: boolean }) => ({ rows: options?.enabled === false ? [] : sessionListState.teamRows }),
}));

vi.mock('./search/useSessionListViewFilterController', () => ({
    useSessionListViewFilterController: () => filterControllerState.controller,
}));

vi.mock('@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel', () => ({
    useSessionGettingStartedGuidanceBaseModel: () => ({
        kind: sessionListState.guidanceKind,
        targetLabel: 'server-1',
        serverUrl: 'http://example.test',
        serverName: 'server-1',
        showServerSetup: false,
    }),
}));

vi.mock('@/components/sessions/shell/SessionsList', () => ({
    SessionsListView: (props: any) => React.createElement('SessionsListView', props),
    // The list draws its own title row; an empty body it is given stands in for its rows.
    SessionsListViewWithFilterController: (props: any) => React.createElement('SessionsListViewWithFilterController', props, props.emptyBody ?? null),
}));

vi.mock('@/components/sessions/shell/SessionsListEmptyState', () => ({
    SessionsListEmptyState: (props: any) => React.createElement('SessionsListEmptyState', props),
}));

vi.mock('@/components/sessions/shell/ExternalSessionsEmptyState', () => ({
    ExternalSessionsEmptyState: (props: any) => React.createElement('ExternalSessionsEmptyState', props),
}));

// Collect the real module graph before timing the rendered loading-state contracts.
const { SessionsListPaneContent } = await import('./SessionsListPaneContent');
const { PhoneTabNavRowProvider } = await import('@/components/navigation/shell/phoneTabNavRow');

describe('SessionsListPaneContent (loading)', () => {
    beforeEach(() => {
        sessionListState.calls = 0;
        sessionListState.mounts = 0;
        sessionListState.callOptions = [];
        sessionListState.unfilteredCount = undefined;
        sessionListState.hideInactive = false;
        sessionListState.teamRows = [];
        filterControllerState.controller.filters.scope = 'my_work';
        sessionListState.guidanceKind = 'create_session';
        filterControllerState.controller.filters.source = 'all';
        filterControllerState.controller.filters.show = ['sessions', 'runs'];
        filterControllerState.controller.queryEnabled = true;
    });

    it('passes the already resolved pane state into the rendered session list', async () => {
        sessionListState.paneState = {
            summary: {
                sessionsReady: true,
                sessionCount: 1,
            },
            visibleSessionListViewData: [{ type: 'session', session: { id: 'session-1' } }] as any[],
            hasHiddenInactiveSessions: false,
            showLoading: false,
            showEmptyState: false,
        };

        const screen = await renderScreen(
            <SessionsListPaneContent fallbackGuidanceVariant="sidebar" />,
            {
                flushOptions: { cycles: 0 },
            },
        );

        const list = screen.findByType('SessionsListViewWithFilterController' as any);
        expect(list.props.paneState).toBe(sessionListState.paneState);
        expect(sessionListState.calls).toBe(1);
    });

    it('keeps the pane-state owner (and its query) mounted with its demand withdrawn while a page covers the list', async () => {
        const pane = (covered: boolean) => (
            <SessionsListPaneContent fallbackGuidanceVariant="phone" sessionListSurfaceDataActive={!covered}
                surfaceOwnership={{ visible: !covered, interactive: !covered, dataActive: !covered }} />
        );
        const screen = await renderScreen(pane(false));
        for (let visit = 0; visit < 3; visit += 1) {
            await screen.update(pane(true));
            expect(sessionListState.callOptions.at(-1)).toMatchObject({ sessionListSurfaceDataActive: false });
            await screen.update(pane(false));
            expect(sessionListState.callOptions.at(-1)).toMatchObject({ sessionListSurfaceDataActive: true });
        }
        expect(sessionListState.mounts).toBe(1);
    });

    it('uses the retained filter controller query when resolving the global pane', async () => {
        const screen = await renderScreen(
            <SessionsListPaneContent fallbackGuidanceVariant="sidebar" />,
            { flushOptions: { cycles: 0 } },
        );

        expect(sessionListState.callOptions).toEqual([
            expect.objectContaining({
                queryHomes: filterControllerState.controller.pagingHomes,
            }),
        ]);
        expect(screen.findByType('SessionsListViewWithFilterController' as any).props.filterController)
            .toBe(filterControllerState.controller);
    });

    it('holds the list shape with skeleton rows while the canonical session summary is not ready', async () => {
        sessionListState.calls = 0;
        sessionListState.paneState = {
            summary: {
                sessionsReady: false,
                sessionCount: 0,
            },
            visibleSessionListViewData: [{ type: 'session', session: { id: 'session-1' } }] as any[],
            hasHiddenInactiveSessions: false,
            showLoading: true,
            showEmptyState: false,
        };

        const screen = await renderScreen(
            <SessionsListPaneContent fallbackGuidanceVariant="sidebar" />,
            {
                flushOptions: { cycles: 0 },
            },
        );

        expect(screen.findByTestId('session-list-skeleton')).toBeTruthy();
        expect(screen.findAllByType('ActivitySpinner' as any)).toHaveLength(0);
        expect(screen.findAllByType('SessionsListViewWithFilterController' as any)).toHaveLength(0);
    });

    it('uses the canonical session summary to decide empty state even when raw visible rows are still present', async () => {
        filterControllerState.controller.filters.source = 'direct';
        filterControllerState.controller.queryEnabled = false;
        sessionListState.paneState = {
            summary: {
                sessionsReady: true,
                sessionCount: 0,
            },
            visibleSessionListViewData: [{ type: 'session', session: { id: 'session-1' } }] as any[],
            hasHiddenInactiveSessions: false,
            showLoading: false,
            showEmptyState: true,
        };

        const screen = await renderScreen(
            <SessionsListPaneContent fallbackGuidanceVariant="sidebar" />,
        );

        expect(screen.findByType('ExternalSessionsEmptyState' as any)).toBeTruthy();
    });

    it('keeps the filtered empty state inside the list for persisted Sessions', async () => {
        filterControllerState.controller.filters.source = 'persisted';
        filterControllerState.controller.queryEnabled = false;
        const filteredPaneState = {
            summary: {
                sessionsReady: true,
                sessionCount: 0,
            },
            visibleSessionListViewData: [],
            showLoading: false,
            showEmptyState: false,
            hasHiddenInactiveSessions: true,
            queryPresentation: { kind: 'ready', complete: true },
        };
        sessionListState.paneState = filteredPaneState;

        const screen = await renderScreen(
            <SessionsListPaneContent fallbackGuidanceVariant="sidebar" />,
        );

        const list = screen.findByType('SessionsListViewWithFilterController' as any);
        expect(list?.props.emptyBody).toBeUndefined();
        expect(list?.props.paneState.queryPresentation).toEqual({ kind: 'ready', complete: true });
    });

    it.each([
        { variant: 'sidebar', kind: 'create_session', count: 0 },
        { variant: 'phone', kind: 'select_session', count: 1 },
    ] as const)('keeps the $variant list in place when Hide inactive would show $kind', async ({ variant, kind, count }) => {
        sessionListState.unfilteredCount = count;
        sessionListState.hideInactive = true;
        sessionListState.guidanceKind = kind;

        const pane = <SessionsListPaneContent fallbackGuidanceVariant={variant} />;
        const screen = await renderScreen(variant === 'phone'
            ? <PhoneTabNavRowProvider leading={null} trailing={null}>{pane}</PhoneTabNavRowProvider>
            : pane);

        expect(screen.findAllByType('SessionsListEmptyState' as any).map(node => node.props.kind)).toEqual([]);
        expect(screen.findByType('SessionsListViewWithFilterController' as any).props.paneState.queryPresentation)
            .toMatchObject({ kind: 'ready', complete: true });
    });

    it('keeps an empty sidebar column under its own title row: the list stays, its rows under the title, the empty state inside it (owner 1208 #08)', async () => {
        filterControllerState.controller.filters.source = 'persisted';
        sessionListState.paneState = {
            summary: { sessionsReady: true, sessionCount: 0 },
            visibleSessionListViewData: [],
            hasHiddenInactiveSessions: false,
            showLoading: false,
            showEmptyState: true,
        };
        const leading = React.createElement('ColumnRows');

        const screen = await renderScreen(
            <SessionsListPaneContent fallbackGuidanceVariant="sidebar" leading={leading} />,
        );

        const list = screen.findByType('SessionsListViewWithFilterController' as any);
        expect(list.props.paneState).toBe(sessionListState.paneState);
        expect(list.props.leading).toBe(leading);
        // The first-run state is the list's body, under its title and the column's rows, never a page without them.
        expect(list.findByType('SessionsListEmptyState' as any)).toBeTruthy();
        expect(screen.findAllByType('ColumnRows' as any)).toHaveLength(0);
    });

    it.each([
        { team: true, scope: 'my_work', offered: true },
        { team: false, scope: 'my_work', offered: false },
        { team: true, scope: 'all_accessible', offered: false },
    ])('leads a Team member with no work of their own to everything they can open (Team $team, scope $scope)', async ({ team, scope, offered }) => {
        filterControllerState.controller.filters.source = 'persisted';
        filterControllerState.controller.filters.scope = scope;
        sessionListState.teamRows = team ? [{ address: { serverId: 'home-a', teamId: 'team-1' } }] : [];
        sessionListState.paneState = {
            summary: { sessionsReady: true, sessionCount: 0 },
            visibleSessionListViewData: [],
            hasHiddenInactiveSessions: false,
            showLoading: false,
            showEmptyState: true,
        };
        const screen = await renderScreen(<SessionsListPaneContent fallbackGuidanceVariant="sidebar" />);

        const { onShowAll } = screen.findByType('SessionsListEmptyState' as any).props;
        expect(typeof onShowAll).toBe(offered ? 'function' : 'undefined');
        if (!offered) return;
        onShowAll();
        const update = filterControllerState.controller.updateFilters.mock.lastCall?.[0] as (current: object) => object;
        expect(update({ scope: 'my_work', searchQuery: '' })).toEqual({ scope: 'all_accessible', searchQuery: '' });
    });

    it('can show requested Reviews on a phone before that Account has any Sessions', async () => {
        filterControllerState.controller.filters.source = 'persisted';
        filterControllerState.controller.filters.show = ['reviews'];
        sessionListState.paneState = {
            summary: { sessionsReady: true, sessionCount: 0 },
            visibleSessionListViewData: [],
            hasHiddenInactiveSessions: false,
            showLoading: false,
            showEmptyState: true,
        };

        const screen = await renderScreen(<SessionsListPaneContent fallbackGuidanceVariant="phone" />);

        const list = screen.findByType('SessionsListViewWithFilterController' as any);
        expect(list.findByType('SessionsListEmptyState' as any)).toBeTruthy();
    });
});
