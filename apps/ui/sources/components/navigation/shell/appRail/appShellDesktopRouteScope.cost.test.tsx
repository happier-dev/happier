// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { CompactAppDestination, DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import type { WorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { installNavigationShellCommonModuleMocks } from '../navigationShellTestHelpers';
import type { AppShellLocation } from './appRailModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type SearchParamsRecord = Record<string, string | string[] | undefined>;

const expoRouteStore = vi.hoisted(() => {
    let pathname = '/session/s1';
    let params: SearchParamsRecord = { id: 's1' };
    const pathnameListeners = new Set<() => void>();
    const paramsListeners = new Set<() => void>();
    return {
        getPathname: () => pathname,
        setPathname: (next: string) => {
            if (pathname === next) return;
            pathname = next;
            for (const listener of pathnameListeners) listener();
        },
        subscribePathname: (listener: () => void) => {
            pathnameListeners.add(listener);
            return () => { pathnameListeners.delete(listener); };
        },
        getParams: () => params,
        setParams: (next: SearchParamsRecord) => {
            params = next;
            for (const listener of paramsListeners) listener();
        },
        subscribeParams: (listener: () => void) => {
            paramsListeners.add(listener);
            return () => { paramsListeners.delete(listener); };
        },
        reset: () => {
            pathname = '/session/s1';
            params = { id: 's1' };
        },
    };
});

type CapturedPaneContentProps = Readonly<{
    holdSpaceQuery?: boolean;
    waitForInitialSpaces?: boolean;
    surfaceOwnership?: Readonly<{ interactive?: boolean; visible?: boolean; dataActive?: boolean; ownerKey?: string }>;
}>;

const capturedPaneContent = vi.hoisted(() => ({
    renders: 0,
    commits: 0,
    lastProps: null as CapturedPaneContentProps | null,
    reset: () => {
        capturedPaneContent.renders = 0;
        capturedPaneContent.commits = 0;
        capturedPaneContent.lastProps = null;
    },
}));

type MockCatalogEntry = CompactAppDestination & Readonly<{ matchesPathname: (pathname: string) => boolean }>;

const mockCatalog: readonly MockCatalogEntry[] = Object.freeze([
    {
        kind: 'builtin',
        id: 'sessions',
        title: 'Sessions',
        icon: 'chat-circle',
        routePath: '/',
        column: 'sessions',
        placement: { kind: 'rail', region: 'app' },
        activation: 'navigate',
        matchesPathname: (pathname: string) => pathname === '/' || pathname.startsWith('/session/'),
    } as unknown as MockCatalogEntry,
    {
        kind: 'builtin',
        id: 'projects',
        title: 'Projects',
        icon: 'folder',
        routePath: '/projects',
        column: 'projects',
        placement: { kind: 'rail', region: 'app' },
        activation: 'navigate',
        matchesPathname: (pathname: string) => pathname.startsWith('/projects'),
    } as unknown as MockCatalogEntry,
    {
        kind: 'builtin',
        id: 'settings',
        title: 'Settings',
        icon: 'gear',
        routePath: '/settings',
        column: 'settings',
        placement: { kind: 'rail', region: 'account' },
        activation: 'navigate',
        matchesPathname: (pathname: string) => pathname.startsWith('/settings'),
    } as unknown as MockCatalogEntry,
]);

installNavigationShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const mock = createExpoRouterMock({
            pathname: () => expoRouteStore.getPathname(),
            params: () => expoRouteStore.getParams(),
        });
        return {
            ...mock.module,
            usePathname: () => React.useSyncExternalStore(
                expoRouteStore.subscribePathname,
                expoRouteStore.getPathname,
                expoRouteStore.getPathname,
            ),
            useGlobalSearchParams: () => React.useSyncExternalStore(
                expoRouteStore.subscribeParams,
                expoRouteStore.getParams,
                expoRouteStore.getParams,
            ),
        };
    },
    storage: importOriginal => importOriginal(),
});

vi.mock('@/components/appShell/destinations/compactAppDestinationCatalog', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/destinations/compactAppDestinationCatalog')>();
    return {
        ...actual,
        useCompactAppDestinations: () => mockCatalog,
        hrefForDestinationRef: (_catalog: unknown, ref: { kind: string; params?: Record<string, string> }) => {
            if (ref.kind === 'session' && ref.params?.id) return `/session/${ref.params.id}`;
            if (ref.kind === 'projects') return '/projects';
            if (ref.kind === 'settings') return ref.params?.pageId ? `/settings/${ref.params.pageId}` : '/settings';
            if (ref.kind === 'plugins') return '/plugins';
            if (ref.kind === 'newSession') return '/new';
            return '/';
        },
        resolveCurrentAppDestination: (catalog: readonly CompactAppDestination[], pathname: string) => (
            (catalog as readonly MockCatalogEntry[]).find((entry) => entry.matchesPathname(pathname)) ?? null
        ),
    };
});

vi.mock('@/components/sessions/shell/SessionsListPaneContent', () => ({
    SessionsListPaneContent: function MockSessionsListPaneContent(props: CapturedPaneContentProps) {
        capturedPaneContent.renders += 1;
        capturedPaneContent.lastProps = props;
        return React.createElement(React.Profiler, {
            id: 'main-view-sidebar-pane-content',
            onRender: () => {
                capturedPaneContent.commits += 1;
            },
        });
    },
}));

vi.mock('@/components/sessions/shell/SessionsListStorageChrome', () => ({
    SessionsListStorageChrome: () => null,
}));

vi.mock('@/components/navigation/shell/InboxView', () => ({
    InboxView: () => null,
}));

vi.mock('@/components/sessions/shell/SessionsListWrapper', () => ({
    SessionsListWrapper: () => null,
}));

const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
const { useAppShellLocation } = await import('./useAppShellLocation');
const { finishLaunchCurtain } = await import('@/boot/launchCurtain');
const { useAppRailModel } = await import('./AppRail');
const {
    useDestinationGlobalParams,
    useDestinationGlobalParamsSelector,
} = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { MainView } = await import('../MainView');

const STABLE_TAB_NAVIGATION = Object.freeze({
    push: () => {},
    replace: () => {},
    back: () => {},
});
const stableOpenHref = () => false;
const stableActivateTab = () => {};
const stableCloseTab = () => {};
const stableCloseTabs = () => {};
const stableDispatch = () => {};
const stableNavigationForTab = () => STABLE_TAB_NAVIGATION;
const stableRegisterBackStep = () => () => {};
const stableBack = () => {};
const stableForward = () => {};

function createWorkspaceValue(params: Readonly<{
    state: WorkspaceState;
    sectionPathname?: string | null;
    active?: boolean;
}>): WorkspaceNavigationContextValue {
    return {
        active: params.active ?? true,
        sectionPathname: params.sectionPathname ?? '/',
        catalog: mockCatalog,
        state: params.state,
        canGoBack: false,
        canGoForward: false,
        openHref: stableOpenHref,
        activateTab: stableActivateTab,
        closeTab: stableCloseTab,
        closeTabs: stableCloseTabs,
        dispatch: stableDispatch,
        navigationForTab: stableNavigationForTab,
        registerBackStep: stableRegisterBackStep,
        back: stableBack,
        forward: stableForward,
    };
}

function sessionState(sessionId: string): WorkspaceState {
    return createWorkspaceState({
        id: `tab:${sessionId}`,
        target: { kind: 'session', params: { id: sessionId } },
        pinned: false,
        preview: false,
    });
}

describe('W7-2 desktop shell chrome route-scope cost contracts', () => {
    beforeEach(() => {
        expoRouteStore.reset();
        capturedPaneContent.reset();
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('keeps useAppShellLocation at 0 Profiler commits across session switches when Expo mirrors usePathname', async () => {
        let commits = 0;
        const observed: { location: AppShellLocation | null } = { location: null };
        const ShellLocationProbe = React.memo(function ShellLocationProbe() {
            observed.location = useAppShellLocation().location;
            return null;
        });
        const profiled = (
            <React.Profiler id="app-shell-location" onRender={() => { commits += 1; }}>
                <ShellLocationProbe />
            </React.Profiler>
        );
        const renderTree = (state: WorkspaceState, sectionPathname: string, routePathname: string) => (
            <WorkspaceNavigationProvider
                value={createWorkspaceValue({ state, sectionPathname })}
                routePathname={routePathname}
            >
                {profiled}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree(sessionState('s1'), '/', '/session/s1'));
        expect(observed.location?.railEntryId).toBe('sessions');
        expect(observed.location?.selectedRailEntryId).toBeNull();
        commits = 0;

        for (const id of ['s2', 's3', 's4']) {
            await act(async () => {
                expoRouteStore.setPathname(`/session/${id}`);
            });
            expect(commits, 'Expo mirror').toBe(0);
            await screen.update(renderTree(sessionState(id), '/', `/session/${id}`));
            expect(commits, 'Workspace publication').toBe(0);
        }
        expect(commits).toBe(0);

        const projectsState = createWorkspaceState({
            id: 'tab:projects',
            target: { kind: 'projects', params: {} },
            pinned: false,
            preview: false,
        });
        await act(async () => {
            expoRouteStore.setPathname('/projects');
        });
        await screen.update(renderTree(projectsState, '/projects', '/projects'));
        expect(commits).toBeGreaterThanOrEqual(1);
        expect(observed.location?.railEntryId).toBe('projects');
        expect(observed.location?.selectedRailEntryId).toBe('projects');
        await screen.unmount();
    });

    it('keeps useAppRailModel at 0 Profiler commits across post-launch session switches and Expo pathname mirrors', async () => {
        finishLaunchCurtain();
        let commits = 0;
        let lastActiveId: string | null = null;
        let lastWaiting = false;
        const RailModelProbe = React.memo(function RailModelProbe() {
            const model = useAppRailModel();
            lastActiveId = model.activeId;
            lastWaiting = model.waitingForPlacement;
            return null;
        });
        const profiled = (
            <React.Profiler id="app-rail-model" onRender={() => { commits += 1; }}>
                <RailModelProbe />
            </React.Profiler>
        );
        const renderTree = (state: WorkspaceState, sectionPathname: string, routePathname: string) => (
            <WorkspaceNavigationProvider
                value={createWorkspaceValue({ state, sectionPathname })}
                routePathname={routePathname}
            >
                {profiled}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree(sessionState('s1'), '/', '/session/s1'));
        expect(lastWaiting).toBe(false);
        expect(lastActiveId).toBeNull();
        commits = 0;

        for (const id of ['s2', 's3', 's4']) {
            await act(async () => {
                expoRouteStore.setPathname(`/session/${id}`);
            });
            expect(commits, 'Expo mirror').toBe(0);
            await screen.update(renderTree(sessionState(id), '/', `/session/${id}`));
            expect(commits, 'Workspace publication').toBe(0);
        }
        expect(commits).toBe(0);

        const projectsState = createWorkspaceState({
            id: 'tab:projects',
            target: { kind: 'projects', params: {} },
            pinned: false,
            preview: false,
        });
        await act(async () => {
            expoRouteStore.setPathname('/projects');
        });
        await screen.update(renderTree(projectsState, '/projects', '/projects'));
        expect(commits).toBeGreaterThanOrEqual(1);
        expect(lastActiveId).toBe('projects');
        await screen.unmount();
    });

    it('keeps DestinationInstanceHost global-param hooks at 0 Profiler commits on unrelated Expo global-param mirrors', async () => {
        let selectorCommits = 0;
        let globalCommits = 0;
        let selectedView: unknown = undefined;
        let observedGlobalParams: SearchParamsRecord = {};
        const selectView = (params: Readonly<SearchParamsRecord>) => params.view;

        const SelectorProbe = React.memo(function SelectorProbe() {
            selectedView = useDestinationGlobalParamsSelector(selectView);
            return null;
        });
        const GlobalProbe = React.memo(function GlobalProbe() {
            observedGlobalParams = useDestinationGlobalParams<SearchParamsRecord>();
            return null;
        });
        const profiled = (
            <>
                <React.Profiler id="dest-global-selector" onRender={() => { selectorCommits += 1; }}>
                    <SelectorProbe />
                </React.Profiler>
                <React.Profiler id="dest-global-all" onRender={() => { globalCommits += 1; }}>
                    <GlobalProbe />
                </React.Profiler>
            </>
        );
        const pluginsState = (params: Record<string, string>) => createWorkspaceState({
            id: 'store',
            target: { kind: 'plugins', params },
            pinned: false,
            preview: false,
        });
        const renderTree = (state: WorkspaceState) => (
            <WorkspaceNavigationProvider
                value={createWorkspaceValue({ state, sectionPathname: '/plugins' })}
                routePathname="/plugins"
            >
                {profiled}
            </WorkspaceNavigationProvider>
        );

        const initial = pluginsState({ view: 'kind', kind: 'mcpServer' });
        const screen = await renderScreen(renderTree(initial));
        expect(selectedView).toBe('kind');
        expect(observedGlobalParams).toEqual({ view: 'kind', kind: 'mcpServer' });
        selectorCommits = 0;
        globalCommits = 0;

        // Expo mirrors global search params while workspace already owns the focused route.
        for (const q of ['g', 'gi', 'git']) {
            await act(async () => {
                expoRouteStore.setParams({ view: 'kind', kind: 'mcpServer', q });
            });
        }
        expect(globalCommits).toBe(0);
        expect(selectorCommits).toBe(0);

        // Workspace target updates an unselected param (`q`): selector must stay at 0 commits.
        let nextState = initial;
        for (const q of ['g', 'gi', 'git']) {
            const target: DestinationRef = { kind: 'plugins', params: { view: 'kind', kind: 'mcpServer', q } };
            nextState = reduceWorkspaceState(nextState, { type: 'setTarget', tabId: 'store', target });
            await screen.update(renderTree(nextState));
        }
        expect(selectorCommits).toBe(0);

        // Positive control: changing the selected param (`view`) updates immediately.
        const installedTarget: DestinationRef = { kind: 'plugins', params: { view: 'installed', q: 'git' } };
        const installedState = reduceWorkspaceState(nextState, { type: 'setTarget', tabId: 'store', target: installedTarget });
        await screen.update(renderTree(installedState));
        expect(selectorCommits).toBe(1);
        expect(selectedView).toBe('installed');
        expect(observedGlobalParams).toEqual({ view: 'installed', q: 'git' });
        await screen.unmount();

        // Unhosted fallback control: outside WorkspaceNavigationProvider, reads Expo params directly.
        expoRouteStore.setParams({ view: 'fallback-view' });
        const unhosted = await renderScreen(
            <React.Profiler id="dest-unhosted" onRender={() => {}}>
                <SelectorProbe />
            </React.Profiler>,
        );
        expect(selectedView).toBe('fallback-view');
        await unhosted.unmount();
    });

    it('keeps MainView sidebar at 0 Profiler commits and 0 SessionsListPaneContent prop churn across session switches', async () => {
        let commits = 0;
        const profiled = (
            <React.Profiler id="main-view-sidebar" onRender={() => { commits += 1; }}>
                <MainView variant="sidebar" />
            </React.Profiler>
        );
        const renderTree = (state: WorkspaceState, routePathname: string) => (
            <WorkspaceNavigationProvider
                value={createWorkspaceValue({ state, sectionPathname: '/' })}
                routePathname={routePathname}
            >
                {profiled}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree(sessionState('s1'), '/session/s1'));
        expect(capturedPaneContent.lastProps?.surfaceOwnership?.interactive).toBe(true);
        expect(capturedPaneContent.lastProps?.holdSpaceQuery).toBeUndefined();
        expect(capturedPaneContent.lastProps?.waitForInitialSpaces).toBe(false);
        commits = 0;
        capturedPaneContent.renders = 0;
        capturedPaneContent.commits = 0;

        for (const id of ['s2', 's3', 's4']) {
            await act(async () => {
                expoRouteStore.setPathname(`/session/${id}`);
            });
            await screen.update(renderTree(sessionState(id), `/session/${id}`));
        }
        const settingsState = createWorkspaceState({
            id: 'tab:settings',
            target: { kind: 'settings', params: { pageId: 'appearance' } },
            pinned: false,
            preview: false,
        });
        await act(async () => {
            expoRouteStore.setPathname('/settings/appearance');
        });
        await screen.update(renderTree(settingsState, '/settings/appearance'));

        expect(capturedPaneContent.commits).toBe(0);
        expect(commits).toBe(0);
        expect(capturedPaneContent.renders).toBe(0);

        // Positive control 1: entering `/` on web updates `holdSpaceQuery` from `undefined` to `false`.
        const rootState = createWorkspaceState({
            id: 'tab:root',
            target: { kind: 'newTab', params: {} },
            pinned: false,
            preview: false,
        });
        await act(async () => {
            expoRouteStore.setPathname('/');
        });
        await screen.update(renderTree(rootState, '/'));
        expect(capturedPaneContent.commits).toBeGreaterThanOrEqual(1);
        expect(commits).toBeGreaterThanOrEqual(1);
        expect(capturedPaneContent.lastProps?.holdSpaceQuery).toBe(false);
        expect(capturedPaneContent.lastProps?.surfaceOwnership?.interactive).toBe(true);

        // Positive control 2: entering an overlay route (`/new`) flips `surfaceOwnership.interactive` to `false`.
        const overlayState = createWorkspaceState({
            id: 'tab:new',
            target: { kind: 'newSession', params: {} },
            pinned: false,
            preview: false,
        });
        await act(async () => {
            expoRouteStore.setPathname('/new');
        });
        await screen.update(renderTree(overlayState, '/new'));
        expect(capturedPaneContent.lastProps?.surfaceOwnership?.interactive).toBe(false);
        await screen.unmount();
    });
});
