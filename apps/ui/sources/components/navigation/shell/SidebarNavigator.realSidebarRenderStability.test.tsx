/** @vitest-environment jsdom */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { ScaledSize } from 'react-native';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import type { WindowFoldMetrics } from '@/utils/platform/windowFoldMetrics';
import { HorizontalSafeAreaProvider } from '../safeArea/HorizontalSafeArea';
import type { DesktopWindowState } from '@/utils/platform/desktopWindowBridge';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSharedProjectsColumnModel } from '@/components/projects/projectsColumnModelContext';
import { useRetainedActivityEffect } from '@/components/ui/presentation/RetainedActivity';

import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const hoistedState = vi.hoisted(() => ({
    mockPathname: '/' as string,
    mockSegments: ['(app)'] as string[],
    mockWindowDimensions: { width: 1200, height: 900, scale: 1, fontScale: 1 },
    windowDimensionListeners: new Set<(change: { window: ScaledSize; screen: ScaledSize }) => void>(),
    routeStackRenders: 0,
    mainViewMounts: 0,
    activeListMounts: new Set<number>(),
    retainedReaders: new Set<number>(),
    arrivalProjections: 0,
    foldMetrics: null as WindowFoldMetrics | null,
    isDesktopHost: false,
    startDesktopWindowDragging: vi.fn(),
    getDesktopWindowChromePolicy: vi.fn(async () => ({ strategy: 'none' })),
    getDesktopWindowState: vi.fn(async () => ({ isMaximized: false })),
    listenDesktopWindowState: vi.fn<(handler: (state: DesktopWindowState) => void) => Promise<() => Promise<void>>>(
        async () => async () => {},
    ),
}));

vi.mock('@/utils/platform/useWindowFoldMetrics', () => ({
    useWindowFoldMetrics: () => hoistedState.foldMetrics,
}));

function readWindowDimensions() {
    return hoistedState.mockWindowDimensions;
}

function addWindowDimensionListener(_event: 'change', listener: (change: { window: ScaledSize; screen: ScaledSize }) => void) {
    hoistedState.windowDimensionListeners.add(listener);
    return { remove: () => { hoistedState.windowDimensionListeners.delete(listener); } };
}

function subscribeWindowDimensions(listener: () => void) {
    return addWindowDimensionListener('change', listener).remove;
}

function publishWindowDimensions(next: Partial<ScaledSize>) {
    const window = hoistedState.mockWindowDimensions = { ...readWindowDimensions(), ...next };
    for (const listener of hoistedState.windowDimensionListeners) listener({ window, screen: window });
}

type RegisteredDocumentListener = Readonly<{
    type: string;
    listener: EventListenerOrEventListenerObject;
    options?: boolean | AddEventListenerOptions;
}>;

function installDocumentEventListenerSpy(): Readonly<{
    records: RegisteredDocumentListener[];
    restore: () => void;
}> {
    const records: RegisteredDocumentListener[] = [];
    const addEventListener = document.addEventListener.bind(document);
    const removeEventListener = document.removeEventListener.bind(document);
    const addSpy = vi.spyOn(document, 'addEventListener').mockImplementation((
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
    ) => {
        records.push({ type, listener, options });
        addEventListener(type, listener, options);
    });
    const removeSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
    ) => {
        const index = records.findIndex((record) =>
            record.type === type
            && record.listener === listener
            && record.options === options,
        );
        if (index !== -1) {
            records.splice(index, 1);
        }
        removeEventListener(type, listener, options);
    });

    return {
        records,
        restore: () => {
            addSpy.mockRestore();
            removeSpy.mockRestore();
        },
    };
}

function resolveMainContentMouseDownListener(records: RegisteredDocumentListener[]): (event: MouseEvent) => void {
    const record = records.find((item) =>
        item.type === 'mousedown'
        && (
            item.options === true
            || (typeof item.options === 'object' && item.options?.capture === true)
        ),
    );

    expect(record).toBeTruthy();
    expect(typeof record?.listener).toBe('function');
    return record?.listener as (event: MouseEvent) => void;
}

installNavigationShellCommonModuleMocks({
    reactNative: installReactNativeWebMock({
        Dimensions: { get: readWindowDimensions, addEventListener: addWindowDimensionListener },
        useWindowDimensions: () => React.useSyncExternalStore(subscribeWindowDimensions, readWindowDimensions),
        Platform: {
            OS: 'web',
            select: (options: any) => options?.web ?? options?.default ?? options?.ios ?? options?.android,
        },
        PanResponder: {
            create: () => ({ panHandlers: {} }),
        },
        InteractionManager: {
            runAfterInteractions: (fn: () => void) => fn(),
        },
    }),
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const module = createExpoRouterMock({
            pathname: () => hoistedState.mockPathname,
            segments: () => hoistedState.mockSegments,
            router: {
                push: vi.fn(),
                replace: vi.fn(),
                back: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
        // The route navigator stands in for the whole route tree; its render count is that tree's.
        const RouteStack = Object.assign(function Stack() {
            hoistedState.routeStackRenders += 1;
            return <RoutePresentationProbe />;
        }, { Screen: module.Stack.Screen });
        return { ...module, Stack: RouteStack };
    },
    storage: async (importOriginal) => importOriginal<typeof import('@/sync/domains/state/storage')>(),
    appPaneProvider: async () => vi.importActual<typeof import('@/components/appShell/panes/AppPaneProvider')>('@/components/appShell/panes/AppPaneProvider'),
});

function RoutePresentationProbe() {
    const presented = useLayoutPresentationActive();
    // The Projects page reads this slot to leave its list model to the column beside it.
    const projectsColumnActive = useSharedProjectsColumnModel().columnActive;
    const identity = React.useMemo(() => ({}), []);
    return React.createElement('RoutePresentationProbe', { testID: 'route-presentation', presented, projectsColumnActive, identity });
}

vi.mock('@/auth/context/AuthContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/auth/context/AuthContext')>()),
    useAuth: () => ({ isAuthenticated: true }),
}));

vi.mock('@/activity/adapters/desktop/runtime/isDesktopActivityOverlayWindowContext', () => ({
    isDesktopActivityOverlayWindowContext: () => false,
}));

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => {
    const host = await importOriginal<typeof import('@/utils/platform/desktopHost')>();
    return {
        ...host,
        isDesktopHost: () => hoistedState.isDesktopHost,
        invokeDesktopHost: (command: string, args?: Parameters<typeof host.invokeDesktopHost>[1]) =>
            command === 'desktop_get_window_chrome_policy'
                ? hoistedState.getDesktopWindowChromePolicy()
                : host.invokeDesktopHost(command, args),
    };
});

vi.mock('@/utils/platform/desktopWindowBridge', async (importOriginal) => ({
    // Policy interpretation stays real; only the native window bridge is replaced.
    ...(await importOriginal<typeof import('@/utils/platform/desktopWindowBridge')>()),
    getDesktopWindowState: () => hoistedState.getDesktopWindowState(),
    listenDesktopWindowState: (handler: (state: DesktopWindowState) => void) =>
        hoistedState.listenDesktopWindowState(handler),
    startDesktopWindowDragging: () => hoistedState.startDesktopWindowDragging(),
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaInsetsContext: React.createContext({ top: 0, bottom: 0, left: 0, right: 0 }),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

vi.mock('expo-image', () => ({
    Image: 'Image',
}));

vi.mock('./MainView', () => ({
    MainView: () => {
        // Observe the shell's list lifecycle with a pushed roster and local scroll state at its child boundary.
        const [mount] = React.useState(() => ++hoistedState.mainViewMounts);
        const [scrollTop, setScrollTop] = React.useState(0);
        const [rows, setRows] = React.useState(() => Object.keys(storage.getState().sessions));
        React.useEffect(() => {
            hoistedState.activeListMounts.add(mount);
            setRows(Object.keys(storage.getState().sessions));
            const stop = storage.subscribe((next, previous) => {
                if (next.sessions === previous.sessions) return;
                hoistedState.arrivalProjections += 1;
                setRows(Object.keys(next.sessions));
            });
            return () => {
                stop();
                hoistedState.activeListMounts.delete(mount);
            };
        }, [mount]);
        // A reader whose lifetime is the retained column's, not its visibility (a credential binding).
        useRetainedActivityEffect(() => {
            hoistedState.retainedReaders.add(mount);
            return () => { hoistedState.retainedReaders.delete(mount); };
        }, [mount]);
        return React.createElement('MainView', { testID: 'main-view', mount, rows, scrollTop, onScroll: setScrollTop });
    },
}));

vi.mock('@/components/navigation/ConnectionStatusControl', () => ({
    ConnectionStatusControl: () => React.createElement('ConnectionStatusControl'),
}));

vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
    useHeaderHeight: () => 56,
    useIsTablet: () => true,
}));

vi.mock('@/hooks/inbox/useInboxAvailable', () => ({
    useInboxAvailable: () => true,
}));

vi.mock('@/hooks/server/useFriendsEnabled', () => ({
    useFriendsEnabled: () => true,
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureId === 'inbox.global' ? true : false,
}));

vi.mock('@/config', () => ({
    config: { variant: 'prod' },
}));

vi.mock('@/sync/domains/server/serverContext', () => ({
    isStackContext: () => false,
}));

vi.mock('@/sync/domains/server/serverConfig', () => ({
    isUsingCustomServer: () => false,
}));

vi.mock('@/components/ui/lists/ItemRowActions', () => ({
    ItemRowActions: () => React.createElement('ItemRowActions'),
}));

vi.mock('@/components/appShell/search/UniversalSearchRuntimeContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/appShell/search/UniversalSearchRuntimeContext')>()),
    useUniversalSearchRuntime: () => ({ open: vi.fn(), buildCommands: vi.fn() }),
}));

// Configure the platform boundaries before loading the real shell, outside behavior-test timeouts.
const { storage } = await import('@/sync/domains/state/storage');
const { writeShellColumnVisibility } = await import('@/sync/domains/state/shellColumnUiState');
const { clearPersistenceStorage, getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
const { loadLocalSettings } = await import('@/sync/domains/state/settingsPersistence');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { SidebarNavigator } = await import('./SidebarNavigator');
const { AppShellMaterialFrame } = await import('./AppShellMaterialFrame');
const { APP_RAIL_WIDTH_PX } = await import('./appRail/appRailMetrics');
const { ResizableDockedPane } = await import('@/components/ui/panels/ResizableDockedPane');
const { act } = await import('react-test-renderer');
const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const initialStorageState = storage.getState();

beforeEach(() => {
    writeShellColumnVisibility('navigation', true);
    storage.setState({ ...initialStorageState, localSettings: { ...initialStorageState.localSettings,
        navigationPresentation: 'rail' } }, true);
});
afterEach(async () => {
    hoistedState.foldMetrics = null;
    hoistedState.isDesktopHost = false;
    hoistedState.startDesktopWindowDragging.mockReset();
    hoistedState.getDesktopWindowChromePolicy.mockReset();
    hoistedState.getDesktopWindowChromePolicy.mockResolvedValue({ strategy: 'none' });
    hoistedState.getDesktopWindowState.mockReset();
    hoistedState.getDesktopWindowState.mockResolvedValue({ isMaximized: false });
    hoistedState.listenDesktopWindowState.mockReset();
    hoistedState.listenDesktopWindowState.mockResolvedValue(async () => {});
    await standardCleanup();
    hoistedState.mockWindowDimensions = { width: 1200, height: 900, scale: 1, fontScale: 1 };
    storage.setState(initialStorageState, true);
});

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.filter(Boolean));
    }
    return style && typeof style === 'object' ? style as Record<string, unknown> : {};
}

describe('SidebarNavigator real sidebar render stability', () => {
    it.each(['rail', 'sidebarTop', 'sidebarBottom'] as const)('ends the navigation column at the crease in %s and restores the preferred width', async (navigationPresentation) => {
        hoistedState.mockWindowDimensions = { width: 1001, height: 800, scale: 1, fontScale: 1 };
        storage.getState().applyLocalSettings({ navigationPresentation });
        const screen = await renderScreen(<HorizontalSafeAreaProvider value={{ left: 84, right: 0, padded: true }}>
            <AppPaneProvider><SidebarNavigator /></AppPaneProvider>
        </HorizontalSafeAreaProvider>);
        const width = () => screen.findByType(AppShellMaterialFrame).props.sidebarWidth;
        const preferred = width();
        await act(async () => {
            hoistedState.foldMetrics = {
                width: 1000, height: 800, hasFoldDivision: true, verticalBarEdge: 'leading',
                divisions: [{ x: 500, y: 0, width: 0, height: 800 }],
            };
            publishWindowDimensions({ width: 1000 });
        });
        expect(Boolean(screen.findHostByTestId('app-rail'))).toBe(navigationPresentation === 'rail');
        const columnStart = navigationPresentation === 'rail' ? 84 + APP_RAIL_WIDTH_PX : 0;
        expect(columnStart + width()).toBe(500);
        await act(async () => {
            hoistedState.foldMetrics = null;
            publishWindowDimensions({ width: 1001 });
        });
        expect(width()).toBe(preferred);
    });

    it('keeps an expand control visible for persisted 0.2 collapsed settings in the new default', async () => {
        // The real 0.2 registry at e5f186288996 persists this boolean without a navigation placement.
        clearPersistenceStorage();
        getPersistenceStorage().set('local-settings', JSON.stringify({ sidebarCollapsed: true }));
        storage.setState({ localSettings: loadLocalSettings() });
        const screen = await renderScreen(<AppPaneProvider><SidebarNavigator /></AppPaneProvider>);
        expect(screen.findByType(AppShellMaterialFrame)?.props.columnShown).toBe(false);
        expect(screen.findByTestId('app-rail')).toBeNull();
        expect(screen.findByTestId('app-shell-column-toggle')).toBeTruthy();
        expect(screen.findByTestId('app-shell-column-toggle')?.props.disabled).not.toBe(true);
    });
    it('renders the authenticated app shell with the real rail and Sessions column on web', async () => {
        const screen = await renderScreen(<AppPaneProvider><SidebarNavigator /></AppPaneProvider>);

        expect(screen.findByTestId('main-view')).toBeTruthy();
        expect(screen.findByTestId('app-rail')).toBeTruthy();
        const dragSurface = screen.findByTestId('desktop-main-content-drag-surface');
        expect(dragSurface).toBeTruthy();
        expect(dragSurface?.props.onPointerDownCapture).toBeUndefined();
    });

    it('keeps the route tree and withdraws its presentation while the workspace hosts the route', async () => {
        const noop = () => {};
        const inactive: import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue = {
            active: false, state: createWorkspaceState({ id: 'tab', target: { kind: 'newTab', params: {} }, pinned: false, preview: true }),
            canGoBack: false, canGoForward: false, openHref: () => false, activateTab: noop, closeTab: noop, closeTabs: noop,
            dispatch: noop, navigationForTab: () => ({ push: noop, replace: noop, back: noop }), registerBackStep: () => noop,
            back: noop, forward: noop,
        };
        const render = (value: typeof inactive) => <AppPaneProvider><MainAppTabStateProvider><WorkspaceNavigationProvider value={value}>
            <SidebarNavigator />
        </WorkspaceNavigationProvider></MainAppTabStateProvider></AppPaneProvider>;
        const screen = await renderScreen(render(inactive));
        const rail = () => screen.findByType(AppShellMaterialFrame)?.props.rail;
        const presentation = () => screen.findByTestId('route-presentation')?.props;
        const routeTree = rail();
        const identity = presentation()?.identity;
        expect(routeTree).toBeTruthy();
        expect(presentation()?.presented).toBe(true);

        // A title publication or history step replaces the navigation value, not the route tree.
        await screen.update(render({ ...inactive, canGoBack: true }));

        expect(rail()).toBe(routeTree);

        await screen.update(render({ ...inactive, active: true }));
        expect(presentation()).toMatchObject({ presented: false });
        expect(presentation()?.identity).toBe(identity);

        await screen.update(render(inactive));
        expect(presentation()?.presented).toBe(true);
        expect(presentation()?.identity).toBe(identity);
    });

    it('keeps the chrome frame stable when the viewport changes height at the same width', async () => {
        const counts = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderScreen(
            <React.Profiler id="shell" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
                <AppPaneProvider><SidebarNavigator /></AppPaneProvider>
            </React.Profiler>,
        );
        readRoot = readTestRendererRoot(screen.tree.root);
        const frame = () => screen.findByType(AppShellMaterialFrame);
        const before = frame()?.props;
        expect(before?.columnShown).toBe(true);
        expect(before?.column).toBeTruthy();
        const resizer = () => screen.findAllByType(ResizableDockedPane)
            .find(pane => pane.props.resizeEdge === 'right' && pane.props.collapse === true);
        expect(resizer()?.props.maxWidthPx).toBe(600);

        counts.start();
        await act(async () => { publishWindowDimensions({ height: 840 }); });
        counts.stop();
        expect(counts.read().renders.get('DesktopSidebarChromeBridge') ?? 0).toBe(0);
        expect(counts.read().renders.get('SidebarNavigatorShellFrame') ?? 0).toBe(0);
        expect(frame()?.props.column).toBe(before?.column);

        await act(async () => { publishWindowDimensions({ width: 1000 }); });
        expect(resizer()?.props.maxWidthPx).toBe(500);
    });

    it('follows a sidebar resize drag without re-rendering the route tree beside it', async () => {
        const screen = await renderScreen(<AppPaneProvider><SidebarNavigator /></AppPaneProvider>);
        const sidebarResizer = () => screen.findAllByType(ResizableDockedPane)
            .find((pane) => pane.props.resizeEdge === 'right' && pane.props.collapse === true);
        expect(sidebarResizer()).toBeTruthy();
        const rendersBeforeDrag = hoistedState.routeStackRenders;
        expect(rendersBeforeDrag).toBeGreaterThan(0);

        for (const widthPx of [330, 340, 350, 360, 370]) {
            await act(async () => { sidebarResizer()?.props.onDragWidthPx?.(widthPx, { overshootPx: 0 }); });
        }

        // The column follows the pointer; the pages beside it only reflow, React does not re-render them.
        expect(screen.findByType(AppShellMaterialFrame)?.props.sidebarWidth).toBe(370);
        expect(hoistedState.routeStackRenders - rendersBeforeDrag).toBe(0);
    });

    // R9 UN P1-3: while the Projects column stands beside the Projects page, the page must not build its own
    // Projects list model as well (`ProjectsIndexView` defers to the column only when the slot says it is active).
    it('tells the Projects page that the Projects column beside it owns the list model', async () => {
        const noop = () => {};
        const inactive: import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue = {
            active: false, state: createWorkspaceState({ id: 'tab', target: { kind: 'newTab', params: {} }, pinned: false, preview: true }),
            canGoBack: false, canGoForward: false, openHref: () => false, activateTab: noop, closeTab: noop, closeTabs: noop,
            dispatch: noop, navigationForTab: () => ({ push: noop, replace: noop, back: noop }), registerBackStep: () => noop,
            back: noop, forward: noop,
        };
        const render = (pathname: string) => <AppPaneProvider><MainAppTabStateProvider>
            <WorkspaceNavigationProvider value={inactive} routePathname={pathname}><SidebarNavigator /></WorkspaceNavigationProvider>
        </MainAppTabStateProvider></AppPaneProvider>;
        const screen = await renderScreen(render('/projects'));
        expect(screen.findHostByTestId('route-presentation')?.props.projectsColumnActive).toBe(true);
        await screen.update(render('/'));
        expect(screen.findHostByTestId('route-presentation')?.props.projectsColumnActive).toBe(false);
    });

    it('keeps the Sessions column mounted, hidden, across rail switches and returns to the same instance', async () => {
        const noop = () => {};
        const inactive: import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue = {
            active: false, state: createWorkspaceState({ id: 'tab', target: { kind: 'newTab', params: {} }, pinned: false, preview: true }),
            canGoBack: false, canGoForward: false, openHref: () => false, activateTab: noop, closeTab: noop, closeTabs: noop,
            dispatch: noop, navigationForTab: () => ({ push: noop, replace: noop, back: noop }), registerBackStep: () => noop,
            back: noop, forward: noop,
        };
        const render = (pathname: string) => <AppPaneProvider><MainAppTabStateProvider>
            <WorkspaceNavigationProvider value={inactive} routePathname={pathname}><SidebarNavigator /></WorkspaceNavigationProvider>
        </MainAppTabStateProvider></AppPaneProvider>;
        const screen = await renderScreen(render('/'));
        const sessions = () => screen.tree.root.findAll(node => String(node.type) === 'MainView').map(node => node.props.mount);
        const columnHidden = () => [screen.findHostByTestId('navigation-sidebar')?.props.style].flat(Infinity as 1)
            .some((style: { display?: string } | null | undefined) => style?.display === 'none');
        const mounted = sessions();
        expect(mounted).toHaveLength(1);
        expect(columnHidden()).toBe(false);

        // A destination without a column (Inbox, Search) hides the column plane and keeps Sessions inside it.
        await screen.update(render('/search'));
        expect(sessions()).toEqual(mounted);
        expect(columnHidden()).toBe(true);
        expect(screen.findByType(AppShellMaterialFrame)?.props.leftOffsetPx).toBe(APP_RAIL_WIDTH_PX);

        // Another destination's column stands beside the retained Sessions column.
        await screen.update(render('/settings/appearance'));
        expect(screen.findHostByTestId('app-shell-column:settings')).toBeTruthy();
        expect(columnHidden()).toBe(false);

        await screen.update(render('/'));
        expect(sessions()).toEqual(mounted);
        expect(screen.findHostByTestId('app-shell-column:settings')).toBeNull();

        await act(async () => { storage.getState().applySessions([createSessionFixture({ id: 'existing' })]); });
        const list = () => screen.findByTestId('main-view')!;
        expect(list().props.rows).toContain('existing');
        await act(async () => { list().props.onScroll(240); });

        const setCollapsed = async (collapsed: boolean) => {
            await act(async () => writeShellColumnVisibility('navigation', !collapsed));
        };
        await setCollapsed(true);
        expect(columnHidden()).toBe(true);
        const beforeArrival = hoistedState.arrivalProjections;
        await act(async () => { storage.getState().applySessions([createSessionFixture({ id: 'arrived' })]); });
        expect({
            mounts: sessions(),
            activeLists: hoistedState.activeListMounts.size,
            retainedReaders: [...hoistedState.retainedReaders],
            arrivalProjections: hoistedState.arrivalProjections - beforeArrival,
        }).toEqual({ mounts: mounted, activeLists: 0, retainedReaders: mounted, arrivalProjections: 0 });

        await setCollapsed(false);
        expect(list().props).toMatchObject({ mount: mounted[0], scrollTop: 240, rows: expect.arrayContaining(['existing', 'arrived']) });

        await setCollapsed(true);
        await screen.update(render('/settings/appearance'));
        expect(columnHidden()).toBe(true);
        expect(screen.findHostByTestId('app-shell-column:settings')).toBeNull();
        expect(sessions()).toEqual(mounted);
        expect(hoistedState.activeListMounts.size).toBe(0);

        const trigger = screen.findHostByTestId('app-rail-peek:sessions')!;
        await act(async () => { trigger.props.onKeyDown({ key: 'ArrowRight' }); });
        const peek = screen.findHostByTestId('app-shell-peek:sessions');
        expect(peek).toBeTruthy();
        expect(peek?.findByType('MainView').props.rows).toEqual(expect.arrayContaining(['existing', 'arrived']));
        expect(columnHidden()).toBe(true);
        expect(sessions()).toHaveLength(2);
        expect(hoistedState.activeListMounts.size).toBe(1);

        await screen.update(render('/'));
        await setCollapsed(false);
        expect(sessions()).toEqual(mounted);
        expect(list().props).toMatchObject({ mount: mounted[0], scrollTop: 240 });
    });

    // Navigation placement (owner 2026-12-10): the rail, rows atop the column and icons at its foot draw one model.
    it('draws one set of destinations, open entry and Inbox signal in every navigation placement, keeping the Sessions column', async () => {
        const noop = () => {};
        const inactive: import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue = {
            active: false, state: createWorkspaceState({ id: 'tab', target: { kind: 'newTab', params: {} }, pinned: false, preview: true }),
            canGoBack: false, canGoForward: false, openHref: () => false, activateTab: noop, closeTab: noop, closeTabs: noop,
            dispatch: noop, navigationForTab: () => ({ push: noop, replace: noop, back: noop }), registerBackStep: () => noop,
            back: noop, forward: noop,
        };
        const render = (pathname: string) => <AppPaneProvider><MainAppTabStateProvider>
            <WorkspaceNavigationProvider value={inactive} routePathname={pathname}><SidebarNavigator /></WorkspaceNavigationProvider>
        </MainAppTabStateProvider></AppPaneProvider>;
        const screen = await renderScreen(render('/'));
        const sessions = () => screen.tree.root.findAll(node => String(node.type) === 'MainView').map(node => node.props.mount);
        const list = () => screen.findByTestId('main-view')!;
        const mounted = sessions();
        expect(mounted).toHaveLength(1);
        await act(async () => { list().props.onScroll(240); });

        const place = async (navigationPresentation: 'rail' | 'sidebarTop' | 'sidebarBottom') => {
            await act(async () => storage.setState(state => ({
                localSettings: { ...state.localSettings, navigationPresentation },
            })));
        };
        // Each placement's destinations, read from the drawn controls: id, open, and whether the Inbox shows its signal.
        const read = (rootTestId: string, prefix: string) => {
            const root = screen.findHostByTestId(rootTestId);
            if (!root) return null;
            const hosts = root.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
                && node.props.testID.startsWith(prefix));
            const ids = new Set(hosts.map(node => node.props.testID.slice(prefix.length) as string));
            const destinations = [...ids].filter(id => !/-(surface|icon|badge|face)$|\.order-menu$|^bot:/.test(id));
            // The open destination's control (the rail's button, the column's row) is the one drawn selected.
            const open = destinations.filter(id => root.findAll(node => node.props?.testID === prefix + id
                && node.props?.selected === true).length > 0);
            return { destinations, open, inboxSignal: ids.has('inbox-badge') };
        };

        await screen.update(render('/inbox'));
        const rail = read('app-rail-destinations', 'app-rail:');
        expect(rail?.destinations).toEqual(expect.arrayContaining(['sessions', 'inbox']));
        expect(rail?.open).toEqual(['inbox']);
        expect(rail?.inboxSignal).toBe(true);

        await place('sidebarTop');
        expect(screen.findHostByTestId('app-rail')).toBeNull();
        expect(read('app-sidebar-nav', 'app-sidebar-nav:')).toEqual(rail);
        // A theme's CSS reaches the default column's navigation by the same names as the rail's.
        const addressed = (rootTestId: string) => new Set(screen.findHostByTestId(rootTestId)!.findAll(node =>
            typeof node.type === 'string' && node.props.dataSet?.surface)
            .map(node => `${node.props.dataSet.surface}/${node.props.dataSet.part}`));
        expect([...addressed('app-sidebar-nav')]).toEqual(expect.arrayContaining(['navigation/root', 'navigation/destinations', 'sidebar/row']));
        expect([...addressed('app-sidebar-nav-foot')]).toContain('sidebar/footer');
        // The open destination has no column of its own, so the column keeps Sessions under the rows.
        expect(sessions()).toEqual(mounted);
        expect(list().props).toMatchObject({ mount: mounted[0], scrollTop: 240 });

        await place('sidebarBottom');
        expect(screen.findHostByTestId('app-sidebar-nav')).toBeNull();
        const foot = read('app-sidebar-nav-foot', 'app-rail:');
        expect(foot && { ...foot, destinations: foot.destinations.filter(id => rail!.destinations.includes(id)) }).toEqual(rail);
        expect(sessions()).toEqual(mounted);

        await place('rail');
        expect(read('app-rail-destinations', 'app-rail:')).toEqual(rail);
        await screen.update(render('/'));
        expect(sessions()).toEqual(mounted);
        expect(list().props).toMatchObject({ mount: mounted[0], scrollTop: 240 });
    });

    it('starts Tauri dragging from the main content titlebar strip without blocking interactive targets', async () => {
        hoistedState.isDesktopHost = true;
        hoistedState.getDesktopWindowChromePolicy.mockResolvedValue({ strategy: 'custom-controls' });
        const documentListenerSpy = installDocumentEventListenerSpy();
        try {
            const screen = await renderScreen(<AppPaneProvider><SidebarNavigator /></AppPaneProvider>);
            const dragSurface = screen.findByTestId('desktop-main-content-drag-surface');

            expect(dragSurface).toBeTruthy();
            expect(dragSurface?.props.onPointerDownCapture).toBeUndefined();
            expect(dragSurface?.props.onMouseDownCapture).toBeUndefined();
            const flattenedStyle = flattenStyle(dragSurface?.props.style);
            expect(flattenedStyle.flex).toBe(1);

            const leftOffsetPx = screen.findByType(AppShellMaterialFrame)?.props.leftOffsetPx;
            expect(leftOffsetPx).toBeGreaterThan(0);
            const mouseDownListener = resolveMainContentMouseDownListener(documentListenerSpy.records);
            const preventDefault = vi.fn();
            mouseDownListener({
                buttons: 1,
                clientX: leftOffsetPx + 1,
                clientY: 40,
                preventDefault,
                target: { closest: vi.fn(() => null) },
            } as unknown as MouseEvent);

            expect(preventDefault).toHaveBeenCalledTimes(1);
            expect(hoistedState.startDesktopWindowDragging).toHaveBeenCalledTimes(1);

            mouseDownListener({
                buttons: 1,
                clientX: leftOffsetPx - 1,
                clientY: 40,
                preventDefault: vi.fn(),
                target: { closest: vi.fn(() => null) },
            } as unknown as MouseEvent);
            mouseDownListener({
                buttons: 1,
                clientX: leftOffsetPx + 1,
                clientY: 40,
                preventDefault: vi.fn(),
                target: { closest: vi.fn(() => ({})) },
            } as unknown as MouseEvent);

            expect(hoistedState.startDesktopWindowDragging).toHaveBeenCalledTimes(1);
        } finally {
            documentListenerSpy.restore();
        }
    });
});
