import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { VisibleSessionListPaneStateOptions } from '@/hooks/session/useVisibleSessionListPaneState';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sessionListState = vi.hoisted(() => ({
    data: [] as any[] | null,
    query: undefined as any,
    paneCalls: [] as Array<{
        storageKind: string;
        pathname: string | null;
        retainedPathname: string | null;
        retainedVisibleSessionListIndex: VisibleSessionListPaneStateOptions['retainedVisibleSessionListIndex'] | null;
        sessionListSurfaceDataActive: boolean | null;
    }>,
}));
const focusState = vi.hoisted(() => ({
    focused: true,
}));
const routeState = vi.hoisted(() => ({
    pathname: '/',
}));
const featureDecisionState = vi.hoisted(() => ({
    enabled: false,
}));
const storageKindState = vi.hoisted(() => ({
    storageKind: 'persisted' as 'persisted' | 'direct',
    setStorageKind: vi.fn(),
}));
const serverSelectionState = vi.hoisted(() => ({
    selection: {
        activeTarget: { kind: 'server' as const, id: 'server-a', serverId: 'server-a' },
        activeServerId: 'server-a',
        allowedServerIds: ['server-a'],
        enabled: false,
        explicit: false,
        presentation: 'grouped' as const,
    },
}));
const accountScopeState = vi.hoisted(() => ({
    scope: { serverId: 'server-a', accountId: 'account-a' } as { serverId: string; accountId: string } | null,
    accountIdByServerId: new Map([
        ['server-a', 'account-a'],
        ['server-b', 'account-b'],
    ]),
}));
// The Drafts section and its collection observer are the Sessions list's own owners; this shell test records
// that the phone's empty branch mounts them rather than deciding anything about drafts itself.
const draftObservationState = vi.hoisted(() => ({ enabled: [] as boolean[] }));
const gettingStartedState = vi.hoisted(() => ({
    kind: 'create_session' as 'create_session' | 'connect_machine' | 'start_daemon' | 'select_session' | 'loading',
}));

function ScreenNavigationProvider({ children }: React.PropsWithChildren) {
    const navigation = useNavigation<NonNullable<React.ContextType<typeof NavigationContext>>>();
    return <NavigationContext.Provider value={navigation}>
        {children}
    </NavigationContext.Provider>;
}

function renderScreen(element: React.ReactElement) {
    return renderScreenWithProviders(element, { wrapper: ScreenNavigationProvider });
}

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            ActivityIndicator: 'ActivityIndicator',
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
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: () => routeState.pathname,
            navigation: {
                isFocused: () => focusState.focused,
                addListener: () => () => undefined,
            },
        }).module;
    },
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock({
        navigation: { isFocused: () => focusState.focused },
    });
});
vi.mock('@/hooks/server/useEffectiveServerSelection', () => ({
    useResolvedActiveServerSelection: () => serverSelectionState.selection,
    // The canonical list's filter controller resolves feature decisions, which read
    // the effective selection through this same owner.
    useEffectiveServerSelection: () => ({
        ...serverSelectionState.selection,
        serverIds: serverSelectionState.selection.allowedServerIds,
    }),
}));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useActiveServerAccountScope: () => accountScopeState.scope,
    });
});

vi.mock('@/hooks/session/useVisibleSessionListPaneState', () => ({
    useVisibleSessionListPaneState: (
        storageKind?: string,
        options?: VisibleSessionListPaneStateOptions,
    ) => {
        sessionListState.paneCalls.push({
            storageKind: storageKind ?? 'all',
            pathname: options?.pathname ?? null,
            retainedPathname: options?.retainedPathname ?? null,
            retainedVisibleSessionListIndex: options?.retainedVisibleSessionListIndex ?? null,
            sessionListSurfaceDataActive: options?.sessionListSurfaceDataActive ?? null,
        });
        const data = sessionListState.data;
        const sessionCount = (data ?? []).filter((item) => item?.type === 'session').length;
        return {
            summary: {
                sessionsReady: true,
                sessionCount,
            },
            visibleSessionListIndex: data,
            folderFeatureEnabledServerIds: [],
            hasHiddenInactiveSessions: false,
            showLoading: false,
            showEmptyState: sessionCount === 0,
            query: sessionListState.query,
        };
    },
}));
vi.mock('./search/useSessionListViewFilterController', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./search/useSessionListViewFilterController')>();
    return {
        ...actual,
        useSessionListViewFilterController: (...args: Parameters<typeof actual.useSessionListViewFilterController>) => {
            const controller = actual.useSessionListViewFilterController(...args);
            const serverIds = [...serverSelectionState.selection.allowedServerIds].sort();
            return {
                ...controller,
                sourceAvailable: featureDecisionState.enabled,
                // These shell cases open the Sessions-only filter, including its empty and Drafts branches.
                filters: { ...controller.filters, source: storageKindState.storageKind, show: ['sessions'] },
                displayFilters: { ...controller.displayFilters, source: storageKindState.storageKind, show: ['sessions'] },
                queryHomes: [],
                pagingHomes: [],
                retentionScopeKey: JSON.stringify(serverIds.map((serverId) => [
                    serverId,
                    accountScopeState.accountIdByServerId.get(serverId) ?? null,
                ])),
            };
        },
    };
});
vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({ serverId: 'server-1' }),
}));
// No draft is saved here, so the section shows the first-run guidance it was handed.
vi.mock('./NewSessionDraftsSection', () => ({
    NewSessionDraftsSection: (props: any) => React.createElement('NewSessionDraftsSection', props, props.emptyBody),
}));
vi.mock('@/components/sessions/drafts/useSessionDraftCollectionObservation', () => ({
    useSessionDraftCollectionObservation: (enabled: boolean) => { draftObservationState.enabled.push(enabled); },
}));
vi.mock('./SessionsListEmptyState', () => ({
    SessionsListEmptyState: 'SessionsListEmptyState',
}));
vi.mock('@/components/hub/HomeHub', () => ({
    HomeHub: () => React.createElement('HomeHub'),
}));
vi.mock('./ExternalSessionsEmptyState', () => ({
    ExternalSessionsEmptyState: 'ExternalSessionsEmptyState',
}));
vi.mock('@/components/sessions/guidance/SessionGettingStartedGuidance', () => ({
    SessionGettingStartedGuidance: 'SessionGettingStartedGuidance',
}));
vi.mock('@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel', () => ({
    useSessionGettingStartedGuidanceBaseModel: () => ({
        kind: gettingStartedState.kind,
        targetLabel: 'leeroy-mbp',
        serverUrl: 'http://example.test',
        serverName: 'server-1',
        showServerSetup: false,
    }),
}));
vi.mock('@/components/sessions/shell/SessionsList', () => ({
    SessionsList: (props: any) => React.createElement('SessionsList', props),
    SessionsListView: (props: any) => React.createElement('SessionsListView', props),
    SessionsListViewWithFilterController: (props: React.ComponentProps<typeof import('./SessionsList').SessionsListViewWithFilterController>) =>
        props.firstRunBody ?? React.createElement('SessionsListView', props),
}));
vi.mock('@/components/ui/feedback/ActivitySpinner', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/feedback/ActivitySpinner')>(),
    ActivitySpinner: (props: any) => React.createElement('ActivitySpinner', props),
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

// Configure shell boundaries before loading consumers that cache the native ports.
const { renderScreen: renderScreenWithProviders, standardCleanup } = await import('@/dev/testkit');
const { NavigationContext, useNavigation } = await import('expo-router/build/react-navigation/native/index');
const { SessionsListWrapper } = await import('./SessionsListWrapper');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { PhoneTabNavRowProvider } = await import('@/components/navigation/shell/phoneTabNavRow');
const { readActiveRetainedSessionListQueryStates, resetSessionListPaneRetentionForTests } = await import('./sessionListPaneRetention');
const { clearSessionListViewFilterRetentionForTests } = await import('./search/useSessionListViewFilters');
const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');

function readActivePaneProjections() {
    return sessionListState.paneCalls.filter(call => call.sessionListSurfaceDataActive === true);
}

function expectInactivePaneProjection() {
    expect(sessionListState.paneCalls.at(-1)?.sessionListSurfaceDataActive).toBe(false);
    expect(readActivePaneProjections()).toEqual([]);
}

describe('SessionsListWrapper (empty state)', () => {
    beforeEach(() => {
        sessionListState.data = [];
        sessionListState.query = undefined;
        sessionListState.paneCalls = [];
        draftObservationState.enabled = [];
        featureDecisionState.enabled = false;
        storageKindState.storageKind = 'persisted';
        storageKindState.setStorageKind.mockReset();
        gettingStartedState.kind = 'create_session';
        serverSelectionState.selection = {
            activeTarget: { kind: 'server', id: 'server-a', serverId: 'server-a' },
            activeServerId: 'server-a',
            allowedServerIds: ['server-a'],
            enabled: false,
            explicit: false,
            presentation: 'grouped',
        };
        accountScopeState.scope = { serverId: 'server-a', accountId: 'account-a' };
        accountScopeState.accountIdByServerId = new Map([
            ['server-a', 'account-a'],
            ['server-b', 'account-b'],
        ]);
        focusState.focused = true;
        routeState.pathname = '/';
        resetSessionListPaneRetentionForTests();
        clearSessionListViewFilterRetentionForTests();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('renders the projects-style empty state when there are no sessions and session creation is available', async () => {
        const screen = await renderScreen(<SessionsListWrapper />);

        expect(() => screen.findByType('SessionsListEmptyState' as any)).not.toThrow();
        expect(() => screen.findByType('SessionGettingStartedGuidance' as any)).toThrow();

        await screen.unmount();
    });

    it('exposes query membership only while its pane owns active Session-list data', async () => {
        sessionListState.query = {
            active: true,
            statesByServerId: {
                'team-home': {
                    requestedQueryKey: 'team-query', appliedQueryKey: 'team-query',
                    addresses: [{ serverId: 'team-home', sessionId: 'team-only' }],
                    nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
                    phase: 'ready', freshnessAt: 1, failureReason: null, failureCode: null, appliedSourceKind: 'query',
                    homeObservation: { phase: 'ready', lastSuccessAt: 1 },
                },
            },
        };
        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);
        expect(readActiveRetainedSessionListQueryStates()).toHaveLength(1);
        await screen.unmount();
        expect(readActiveRetainedSessionListQueryStates()).toEqual([]);
    });

    it('keeps using the shared sessions empty state when this computer needs to reconnect', async () => {
        gettingStartedState.kind = 'connect_machine';

        const screen = await renderScreen(<SessionsListWrapper />);

        expect(() => screen.findByType('SessionsListEmptyState' as any)).not.toThrow();
        expect(() => screen.findByType('SessionGettingStartedGuidance' as any)).toThrow();

        await screen.unmount();
    });

    it.each(['connect_machine', 'start_daemon'] as const)('lands a phone whose Home has no machine running (%s) on Home, under the tab shell line (owner 2026-11-04)', async (kind) => {
        gettingStartedState.kind = kind;

        const screen = await renderScreen(
            <PhoneTabNavRowProvider leading="home-line" trailing="glyphs">
                <SessionsListWrapper pathname="/" />
            </PhoneTabNavRowProvider>,
        );

        expect(() => screen.findByType('HomeHub' as any)).not.toThrow();
        expect(() => screen.findByType('SessionsListEmptyState' as any)).toThrow();
        // Home draws the tab shell's line itself, so the list's own line is not drawn twice.
        expect(() => screen.findByProps({ testID: 'session-list-phone-nav-row' })).toThrow();

        await screen.unmount();
    });

    it('keeps the phone Sessions list once a machine exists', async () => {
        gettingStartedState.kind = 'create_session';

        const screen = await renderScreen(
            <PhoneTabNavRowProvider leading="home-line" trailing="glyphs">
                <SessionsListWrapper pathname="/" />
            </PhoneTabNavRowProvider>,
        );

        expect(() => screen.findByType('SessionsListEmptyState' as any)).not.toThrow();
        expect(() => screen.findByType('HomeHub' as any)).toThrow();
        expect(() => screen.findByProps({ testID: 'session-list-phone-nav-row' })).not.toThrow();

        await screen.unmount();
    });

    it('reuses the shared sessions empty state for select-session guidance', async () => {
        gettingStartedState.kind = 'select_session';

        const screen = await renderScreen(<SessionsListWrapper />);

        expect(() => screen.findByType('SessionsListEmptyState' as any)).not.toThrow();
        expect(() => screen.findByType('SessionGettingStartedGuidance' as any)).toThrow();

        await screen.unmount();
    });

    it('uses the persisted storage filter when direct sessions are disabled', async () => {
        const screen = await renderScreen(<SessionsListWrapper />);

        expect(new Set(readActivePaneProjections().map(call => call.storageKind))).toEqual(new Set(['persisted']));

        await screen.unmount();
    });

    it('threads a retained pathname override into the pane state owner', async () => {
        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expect(readActivePaneProjections()).toContainEqual({
            storageKind: 'persisted',
            pathname: '/',
            retainedPathname: null,
            retainedVisibleSessionListIndex: null,
            sessionListSurfaceDataActive: true,
        });

        await screen.unmount();
    });

    it('seeds retained index and foreground pathname when returning from a foreground session route', async () => {
        const retainedIndex = [{ type: 'session', sessionId: 'done', serverId: 'server-1', groupKind: 'attention' }];
        sessionListState.data = retainedIndex;
        routeState.pathname = '/';

        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expect(readActivePaneProjections()).toContainEqual({
            storageKind: 'persisted',
            pathname: '/',
            retainedPathname: null,
            retainedVisibleSessionListIndex: null,
            sessionListSurfaceDataActive: true,
        });

        sessionListState.paneCalls = [];
        routeState.pathname = '/session/done';
        await screen.update(<SessionsListWrapper pathname="/" />);
        expectInactivePaneProjection();

        sessionListState.paneCalls = [];
        routeState.pathname = '/';
        await screen.update(<SessionsListWrapper pathname="/" />);

        expect(readActivePaneProjections()).toContainEqual({
            storageKind: 'persisted',
            pathname: '/',
            retainedPathname: '/session/done',
            retainedVisibleSessionListIndex: retainedIndex,
            sessionListSurfaceDataActive: true,
        });

        await screen.unmount();
    });

    it('suspends Home projection when the layout covers a retained focused route', async () => {
        const retainedIndex = [{ type: 'session', sessionId: 'done', serverId: 'server-1' }];
        sessionListState.data = retainedIndex;
        const surface = (presented: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
                <SessionsListWrapper pathname="/" />
            </PluginSurfaceFocusEligibilityProvider>
        );
        const screen = await renderScreen(surface(true));
        expect(readActivePaneProjections()).not.toHaveLength(0);
        sessionListState.paneCalls = [];
        await screen.update(surface(false));
        expectInactivePaneProjection();
        expect(screen.findByType('SessionsListView' as any).props.surfaceOwnership.dataActive).toBe(false);
        await screen.update(surface(true));
        expect(screen.findByType('SessionsListView' as any).props.paneState.visibleSessionListIndex).toBe(retainedIndex);
        await screen.unmount();
    });

    it('keeps an initially unfocused phone root list unsubscribed', async () => {
        focusState.focused = false;
        sessionListState.data = [{ type: 'session', session: { id: 'session-1' } }];

        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expectInactivePaneProjection();
        expect(screen.findByTestId('session-list-skeleton')).toBeTruthy();
        expect(() => screen.findByType('SessionsListView' as any)).toThrow();

        await screen.unmount();
    });

    it('keeps an initially inactive foreground-route phone root list unsubscribed', async () => {
        routeState.pathname = '/new';
        sessionListState.data = [{ type: 'session', session: { id: 'session-1' } }];

        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expectInactivePaneProjection();
        expect(screen.findByTestId('session-list-skeleton')).toBeTruthy();
        expect(() => screen.findByType('SessionsListView' as any)).toThrow();

        await screen.unmount();
    });

    it('keeps the phone root list painted and frozen while an overlay route is open over it', async () => {
        sessionListState.data = [{ type: 'session', session: { id: 'session-1' } }];

        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expect(screen.findByType('SessionsListView' as any).props.surfaceOwnership).toEqual({
            ownerKey: 'phone-root',
            visible: true,
            interactive: true,
            dataActive: true,
        });

        // The new-session modal is presented over the root list, not in place of it: the list must
        // stay painted with its last active snapshot, non-interactive and unsubscribed.
        focusState.focused = false;
        routeState.pathname = '/new';
        await screen.update(<SessionsListWrapper pathname="/" />);

        const list = screen.findByType('SessionsListView' as any);
        expect(list.props.paneState.summary.sessionCount).toBe(1);
        expect(list.props.surfaceOwnership).toEqual({
            ownerKey: 'phone-root',
            visible: true,
            interactive: false,
            dataActive: false,
        });

        await screen.unmount();
    });

    it('keeps My work painted under the transparent Search route (owner 2026-11-10)', async () => {
        // Native Search is a transparent overlay: blurred under it, the root list blanked and came back as
        // skeletons, while Projects behind the same Search stayed on screen.
        const { UNIVERSAL_SEARCH_ROUTE } = await import('@/components/appShell/search/universalSearchRoutePresentation');
        sessionListState.data = [{ type: 'session', session: { id: 'session-1' } }];
        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);
        focusState.focused = false;
        routeState.pathname = UNIVERSAL_SEARCH_ROUTE;
        await screen.update(<SessionsListWrapper pathname="/" />);
        const list = screen.findByType('SessionsListView' as any);
        expect(list.props.paneState.summary.sessionCount).toBe(1);
        expect(list.props.surfaceOwnership).toMatchObject({ visible: true, interactive: false, dataActive: false });
        await screen.unmount();
    });

    it('retains the last active phone root list while unsubscribing after focus loss', async () => {
        sessionListState.data = [{ type: 'session', session: { id: 'session-1' } }];

        const screen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expect(readActivePaneProjections()).toContainEqual({
            storageKind: 'persisted',
            pathname: '/',
            retainedPathname: null,
            retainedVisibleSessionListIndex: null,
            sessionListSurfaceDataActive: true,
        });
        expect(screen.findByType('SessionsListView' as any).props.surfaceOwnership).toEqual({
            ownerKey: 'phone-root',
            visible: true,
            interactive: true,
            dataActive: true,
        });

        sessionListState.paneCalls = [];
        focusState.focused = false;
        await screen.update(<SessionsListWrapper pathname="/" />);
        expectInactivePaneProjection();
        const list = screen.findByType('SessionsListView' as any);
        expect(list.props.pathname).toBe('/');
        expect(list.props.paneState.summary.sessionCount).toBe(1);
        expect(list.props.surfaceOwnership).toEqual({
            ownerKey: 'phone-root',
            visible: false,
            interactive: false,
            dataActive: false,
        });

        await screen.unmount();
    });

    it('renders the last active pane snapshot after the retained phone list remounts inactive', async () => {
        const retainedIndex = [{ type: 'session', session: { id: 'session-1' } }];
        sessionListState.data = retainedIndex;

        const activeScreen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expect(activeScreen.findByType('SessionsListView' as any).props.paneState.visibleSessionListIndex).toBe(retainedIndex);

        await activeScreen.unmount();

        sessionListState.data = null;
        sessionListState.paneCalls = [];
        routeState.pathname = '/session/session-1';

        const inactiveScreen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expectInactivePaneProjection();
        const list = inactiveScreen.findByType('SessionsListView' as any);
        expect(list.props.paneState.visibleSessionListIndex).toBe(retainedIndex);
        expect(list.props.surfaceOwnership).toEqual({
            ownerKey: 'phone-root',
            visible: true,
            interactive: false,
            dataActive: false,
        });

        await inactiveScreen.unmount();
    });

    it('does not render a retained pane snapshot after the selected server scope changes', async () => {
        const serverAIndex = [{ type: 'session', sessionId: 'session-a', serverId: 'server-a' }];
        sessionListState.data = serverAIndex;

        const activeScreen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expect(activeScreen.findByType('SessionsListView' as any).props.paneState.visibleSessionListIndex).toBe(serverAIndex);

        await activeScreen.unmount();

        sessionListState.data = null;
        sessionListState.paneCalls = [];
        routeState.pathname = '/session/session-a';
        serverSelectionState.selection = {
            activeTarget: { kind: 'server', id: 'server-b', serverId: 'server-b' },
            activeServerId: 'server-b',
            allowedServerIds: ['server-b'],
            enabled: false,
            explicit: false,
            presentation: 'grouped',
        };
        accountScopeState.scope = { serverId: 'server-b', accountId: 'account-a' };

        const inactiveScreen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expectInactivePaneProjection();
        expect(() => inactiveScreen.findByType('SessionsListView' as any)).toThrow();
        expect(inactiveScreen.findByTestId('session-list-skeleton')).toBeTruthy();

        await inactiveScreen.unmount();
    });

    it('retains the global A+B pane when focus moves from A to B inside the same credential corpus', async () => {
        // The real filter removes selections for Homes that are absent from the device registry.
        await upsertServerProfile({ serverUrl: 'https://server-a', name: 'Home A' });
        await upsertServerProfile({ serverUrl: 'https://server-b', name: 'Home B' });
        serverSelectionState.selection = {
            activeTarget: { kind: 'server', id: 'server-a', serverId: 'server-a' },
            activeServerId: 'server-a',
            allowedServerIds: ['server-a', 'server-b'],
            enabled: true,
            explicit: true,
            presentation: 'grouped',
        };
        const retainedIndex = [
            { type: 'session', sessionId: 'session-a', serverId: 'server-a' },
            { type: 'session', sessionId: 'session-b', serverId: 'server-b' },
        ];
        sessionListState.data = retainedIndex;
        const activeScreen = await renderScreen(<SessionsListWrapper pathname="/" />);
        await activeScreen.unmount();

        sessionListState.data = null;
        sessionListState.paneCalls = [];
        routeState.pathname = '/session/session-b';
        serverSelectionState.selection = {
            ...serverSelectionState.selection,
            activeTarget: { kind: 'server', id: 'server-b', serverId: 'server-b' },
            activeServerId: 'server-b',
        };
        accountScopeState.scope = { serverId: 'server-b', accountId: 'account-b' };

        const inactiveScreen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expectInactivePaneProjection();
        expect(inactiveScreen.findByType('SessionsListView' as any).props.paneState.visibleSessionListIndex)
            .toBe(retainedIndex);
        await inactiveScreen.unmount();
    });

    it('does not render a retained pane snapshot after the active account scope changes', async () => {
        const accountAIndex = [{ type: 'session', sessionId: 'session-a', serverId: 'server-a' }];
        sessionListState.data = accountAIndex;

        const activeScreen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expect(activeScreen.findByType('SessionsListView' as any).props.paneState.visibleSessionListIndex).toBe(accountAIndex);

        await activeScreen.unmount();

        sessionListState.data = null;
        sessionListState.paneCalls = [];
        routeState.pathname = '/session/session-a';
        accountScopeState.scope = { serverId: 'server-a', accountId: 'account-b' };
        accountScopeState.accountIdByServerId.set('server-a', 'account-b');

        const inactiveScreen = await renderScreen(<SessionsListWrapper pathname="/" />);

        expectInactivePaneProjection();
        expect(() => inactiveScreen.findByType('SessionsListView' as any)).toThrow();
        expect(inactiveScreen.findByTestId('session-list-skeleton')).toBeTruthy();

        await inactiveScreen.unmount();
    });

    it('uses the selected direct storage filter when direct sessions are enabled', async () => {
        featureDecisionState.enabled = true;
        storageKindState.storageKind = 'direct';
        sessionListState.data = [{ type: 'session', session: { id: 'session-1' } }];

        const screen = await renderScreen(<SessionsListWrapper />);

        expect(new Set(readActivePaneProjections().map(call => call.storageKind))).toEqual(new Set(['direct']));
        expect(screen.findByType('SessionsListView' as any).props.storageKind).toBe('direct');
        expect(screen.findByType('SessionsListView' as any).props.data).toBeUndefined();
        expect(() => screen.findByType('SessionsList' as any)).toThrow();

        await screen.unmount();
    });

    it('shows the external-sessions empty state for an empty direct list', async () => {
        featureDecisionState.enabled = true;
        storageKindState.storageKind = 'direct';
        sessionListState.data = [];

        const screen = await renderScreen(<SessionsListWrapper />);

        expect(() => screen.findByType('ExternalSessionsEmptyState' as any)).not.toThrow();
        expect(() => screen.findByType('SessionGettingStartedGuidance' as any)).toThrow();
        expect(() => screen.findByType('SessionsList' as any)).toThrow();

        await screen.unmount();
    });

    it('passes precomputed visible data to SessionsListView for persisted non-empty sessions', async () => {
        sessionListState.data = [{ type: 'session', session: { id: 'session-2' } }];

        const screen = await renderScreen(<SessionsListWrapper />);

        expect(new Set(readActivePaneProjections().map(call => call.storageKind))).toEqual(new Set(['persisted']));
        expect(screen.findByType('SessionsListView' as any).props.storageKind).toBe('persisted');
        expect(screen.findByType('SessionsListView' as any).props.data).toBeUndefined();
        expect(() => screen.findByType('SessionsList' as any)).toThrow();

        await screen.unmount();
    });

    it('keeps Drafts above the first-run guidance for a phone Account with no Sessions yet', async () => {
        const screen = await renderScreen(
            <PhoneTabNavRowProvider leading="home-line" trailing="glyphs">
                <SessionsListWrapper pathname="/" />
            </PhoneTabNavRowProvider>,
        );

        // The section holds the guidance, so a saved draft can take its place.
        expect(() => screen.findByType('NewSessionDraftsSection' as any).findByType('SessionsListEmptyState' as any)).not.toThrow();
        expect(draftObservationState.enabled).toContain(true);

        await screen.unmount();
    });

    it('leaves Drafts to the Sessions list once a Session exists', async () => {
        sessionListState.data = [{ type: 'session', session: { id: 'session-2' } }];

        const screen = await renderScreen(<SessionsListWrapper />);

        expect(() => screen.findByType('NewSessionDraftsSection' as any)).toThrow();
        expect(draftObservationState.enabled).toEqual([]);

        await screen.unmount();
    });
});
