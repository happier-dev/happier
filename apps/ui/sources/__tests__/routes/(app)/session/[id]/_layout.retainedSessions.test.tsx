// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { CommonActions, createNavigatorFactory, useNavigationBuilder, useRoute } from 'expo-router/build/react-navigation/core/index';
import { StackRouter } from 'expo-router/build/layouts/stack-router';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { withLayoutContext } from 'expo-router/build/layouts/withLayoutContext';
import { router as installedRouter } from 'expo-router/build/imperative-api';
import { useNavigationContainerRef } from 'expo-router/build/hooks/useNavigationContainerRef';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { sessionScreenSingular } from '@/components/navigation/root/sessionScreenSingular';
import { installSessionRouteCommonModuleMocks } from './sessionRouteTestHelpers';

vi.unmock('@react-navigation/native');
// Keep the cockpit's real router and descriptors while replacing the native tab view.
vi.mock('@react-navigation/bottom-tabs', () => ({
    BottomTabView: (props: Readonly<{
        state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => <>{props.descriptors[props.state.routes[props.state.index]!.key]!.render()}</>,
}));

// A phone's native stack: the one Session screen keeps its route key while another Session opens in it
// (Expo's singular navigation moves the route's params). The real layout and index route run under a real
// React Navigation stack; Expo's Slot renders the index route, as Expo does for the Session view leaf.
installSessionRouteCommonModuleMocks({
    // A phone: the cockpit experience is a phone decision (`isMobileWorkspaceCockpitEnabled`).
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }, {
        Platform: { isPad: false },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    }),
    text: async () => vi.importActual('@/text'),
    modal: async () => vi.importActual('@/modal'),
    nativeNavigation: async () => {
        const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
        const core = await vi.importActual<typeof import('expo-router/build/react-navigation/core/index')>('expo-router/build/react-navigation/core/index');
        const native = await vi.importActual<typeof import('expo-router/build/react-navigation/native/index')>('expo-router/build/react-navigation/native/index');
        return { ...native, ...createReactNavigationNativeMock(), NavigationContext: core.NavigationContext, useIsFocused: core.useIsFocused,
            useNavigation: core.useNavigation, useRoute: core.useRoute, useNavigationState: core.useNavigationState,
            useNavigationBuilder: core.useNavigationBuilder, StackRouter: core.StackRouter };
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        // The leaf reads its own route: on a device Expo can move it a render before the layout's route moves
        // (P03-MOBILE-SWITCHBACK, live Android probe). `leafRoute.set` before the navigation models that lead.
        const leafParams = () => React.useSyncExternalStore(leafRoute.subscribe, leafRoute.get, leafRoute.get);
        const routeParams = () => {
            const leaf = React.useContext(LeafRouteContext) ? leafParams() : null;
            const route = (useRoute().params ?? {}) as Record<string, string | undefined>;
            return leaf ?? route;
        };
        return { ...createExpoRouterMock().module,
            useLocalSearchParams: routeParams,
            usePathname: () => { const { id } = routeParams(); return id ? `/session/${id}` : '/'; },
            useRouter: () => expoRouter,
            Slot: () => {
                const nested = React.useContext(SessionSlotNavigationContext);
                return nested ? <Root /> : <SessionIndex />;
            },
        };
    },
});

// The Session view needs the whole sync runtime; this route contract is about which Session views the screen
// mounts and keeps, so the body is a probe that reads its own destination params and visibility.
const bodies = vi.hoisted(() => ({ mounts: [] as string[], visibleBy: new Map<string, boolean>(),
    paramsBy: new Map<string, Set<object>>(), pathnameBy: new Map<string, string>() }));
const leafRoute = vi.hoisted(() => {
    let params: Record<string, string> | null = null;
    const listeners = new Set<() => void>();
    return {
        get: () => params,
        set: (next: Record<string, string> | null) => { params = next; for (const listener of listeners) listener(); },
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
});
/** Marks the Session leaf (what Expo's Slot renders) so the router boundary can serve it the leaf's own route. */
const LeafRouteContext = React.createContext(false);
const SessionSlotNavigationContext = React.createContext(false);
function SessionIndex() {
    const Index = sessionRoute.Index!;
    return <LeafRouteContext.Provider value={true}><Index /></LeafRouteContext.Provider>;
}
const CHAT_ONLY_SESSION = 'cmw4wlck2002omcb23bdalxs6';
function Chat() {
    const router = useNewSessionEntryRouter();
    const back = useSessionRouteBack(router);
    return <SessionPaneHeader title="FINAL QA R19A Neighbours Three" onBackPress={back} />;
}
vi.mock('@/components/sessions/shell/SessionDestinationBody', async () => {
    const { useDestinationParams, useDestinationPathname, useDestinationVisibility } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    return {
        SessionDestinationBody: function SessionBodyProbe() {
            const params = useDestinationParams<{ id?: string }>();
            const { id } = params;
            const pathname = useDestinationPathname();
            const visible = useDestinationVisibility();
            React.useState(() => {
                bodies.mounts.push(String(id));
                return true;
            });
            bodies.visibleBy.set(String(id), visible);
            bodies.paramsBy.set(String(id), (bodies.paramsBy.get(String(id)) ?? new Set()).add(params));
            bodies.pathnameBy.set(String(id), pathname);
            if (id !== CHAT_ONLY_SESSION) return React.createElement('SessionBody', { id, visible });
            return React.createElement('View', { testID: 'session-cockpit-swipe-content' },
                <SessionCockpitNavigationTree>
                    <Cockpit.Navigator tabBar={() => null}>
                        <Cockpit.Screen name="chat" component={ChatScene} />
                    </Cockpit.Navigator>
                </SessionCockpitNavigationTree>);
        },
    };
});

function ChatScene() {
    return React.createElement('View', { testID: 'session-cockpit-scene:chat' },
        React.createElement('View', { testID: `session-view-retained-surface:${CHAT_ONLY_SESSION}` }, <Chat />));
}

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
await upsertAndActivateServer({ serverUrl: 'https://home-b', name: 'home-b' });
afterAll(() => network.dispose());
const sessionRoute = vi.hoisted(() => ({ Index: null as React.ComponentType | null }));
sessionRoute.Index = (await import('@/app/(app)/session/[id]/index')).default;
const Layout = (await import('@/app/(app)/session/[id]/_layout')).default;
const { SessionPaneHeader } = await import('@/components/sessions/shell/view/SessionPaneHeader');
const { useNewSessionEntryRouter } = await import('@/components/sessions/new/navigation/newSessionEntry');
const { useSessionRouteBack } = await import('@/components/sessions/shell/PhoneRetainedSessionViews');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
afterEach(() => {
    standardCleanup(); leafRoute.set(null);
    bodies.mounts = []; bodies.visibleBy.clear(); bodies.paramsBy.clear(); bodies.pathnameBy.clear();
});

function Navigator(props: Readonly<{ children: React.ReactNode }>) {
    currentStack = useNavigationContainerRef();
    const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, { children: props.children });
    return <NavigationContent>{state.routes.map(route =>
        <React.Fragment key={route.key}>{descriptors[route.key].render()}</React.Fragment>)}</NavigationContent>;
}
const Root = withLayoutContext(createNavigatorFactory(Navigator)().Navigator);
const { SessionCockpitNavigationTree } = await import('@/components/workspaceCockpit/session/SessionCockpitNavigationTree');
const { createSessionCockpitTabNavigator } = await import('@/components/workspaceCockpit/session/sessionCockpitTabs');
const Cockpit = createSessionCockpitTabNavigator<{ chat: undefined }>();

const { WorkspaceRouteEntry } = await import('@/components/appShell/workspace/createWorkspaceRouteEntry');
const { useLayoutPresentationActive } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
function HomeBody() {
    return React.createElement('HomeList', { pathname: '/', presented: useLayoutPresentationActive() });
}
function Home() { return <WorkspaceRouteEntry Body={HomeBody} />; }

let currentStack: ReturnType<typeof useNavigationContainerRef>;
const expoRouter = {
    canGoBack: () => currentStack.canGoBack(),
    back: () => installedRouter.back(),
    replace: (...args: Parameters<typeof installedRouter.replace>) => installedRouter.replace(...args),
};

const tab = (id: string, sessionId: string) => ({ id, target: { kind: 'session', params: { id: sessionId, serverId: 'home-b' } }, pinned: false, preview: false });
/** The phone's workspace: it lists the open tabs, while the native stack presents them. */
const phoneWorkspace = {
    active: false,
    phone: { catalog: [], onTab: true, openHref: () => false, activateTab: () => {}, closeTab: () => {} },
    state: {
        v: 1 as const,
        tabs: { 'tab-1': tab('tab-1', 'session-1'), 'tab-2': tab('tab-2', 'session-2') },
        groups: { 'group:1': { id: 'group:1', tabIds: ['tab-1', 'tab-2'], activeTabId: 'tab-1', mru: ['tab-1', 'tab-2'] } },
        root: { id: 'group:1', kind: 'leaf' as const, leafKind: 'workspace-group' as const, payload: { groupId: 'group:1' } },
        focusedGroupId: 'group:1', maximizedGroupId: null, fallbackTitlesByTabId: {}, tabPairs: [], recentlyClosed: [],
    },
    canGoBack: false, canGoForward: false, openHref: () => false,
    activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
    navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
    registerBackStep: () => () => {}, back: () => {}, forward: () => {},
};

async function renderPhoneSessionScreen(options: Readonly<{ fromHome?: boolean; sessionSlotHistory?: boolean }> = {}) {
    const sessionId = options.sessionSlotHistory ? CHAT_ONLY_SESSION : 'session-1';
    const context = getMockContext({
        _layout: { default: () => <Root />, unstable_settings: options.fromHome ? { initialRouteName: 'index' } : {} },
        index: Home,
        'session/[id]/_layout': Layout,
        'session/[id]/index': SessionIndex,
        'session/[id]/files': () => React.createElement('LegacySessionFiles'),
        'session/[id]/terminal': () => React.createElement('LegacySessionTerminal'),
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><WorkspaceNavigationProvider value={phoneWorkspace}>
        <SessionSlotNavigationContext.Provider value={options.sessionSlotHistory === true}>
            <ExpoRoot context={context} location={new URL(`https://happier.test/session/${sessionId}?serverId=home-b`)} />
        </SessionSlotNavigationContext.Provider>
    </WorkspaceNavigationProvider></InjectedAuthProvider>);
    if (options.sessionSlotHistory) {
        await act(async () => { installedRouter.push(`/session/${sessionId}/files?serverId=home-b`); });
        await act(async () => { installedRouter.push(`/session/${sessionId}?serverId=home-b`); });
    }
    const navigation = {
        getRootState: () => currentStack.getRootState()?.routes[0]?.state,
        getCurrentRoute: (): { name: string } | undefined => currentStack.getCurrentRoute(),
        dispatch: (action: Parameters<typeof currentStack.dispatch>[0]) => currentStack.dispatch(action),
    };
    const open = async (sessionId: string, options?: Readonly<{ leafFirst?: boolean }>) => {
        const params = { id: sessionId, serverId: 'home-b' };
        if (options?.leafFirst) await act(async () => { leafRoute.set(params); });
        await act(async () => {
            installedRouter.navigate(`/session/${sessionId}?serverId=home-b`, { dangerouslySingular: sessionScreenSingular });
        });
    };
    /** Moves the one Session screen to another leaf of the route (what Expo's `screen` param names before its Slot). */
    const showLeaf = async (screen: string) => {
        const state = navigation.getRootState()!;
        const route = state.routes[state.index ?? 0];
        await act(async () => { navigation.dispatch({ ...CommonActions.setParams({ screen }), source: route.key }); });
    };
    return Object.assign(open, { showLeaf, screen, navigation });
}

it.each([true, false])('the Back button in a retained Session’s Chat presents Home (preceding Home: %s)', async (fromHome) => {
    // The cockpit only has Chat. Expo's Session Slot is a different stack and can still
    // hold a previous Session leaf when this retained native screen shows the Session view again.
    const open = await renderPhoneSessionScreen({ fromHome, sessionSlotHistory: true });
    expect(open.screen.findHostByTestId(`session-view-retained-surface:${CHAT_ONLY_SESSION}`)).not.toBeNull();
    expect(open.screen.findHostByTestId('session-cockpit-scene:chat')).not.toBeNull();
    expect(open.navigation.getRootState()?.routes.map(route => route.name)).toEqual(fromHome ? ['index', 'session/[id]'] : ['session/[id]']);
    expect(open.navigation.getCurrentRoute()?.name).toBe('index');
    if (fromHome) expect(open.screen.findByType('HomeList').props).toMatchObject({ pathname: '/', presented: false });

    await open.screen.pressByTestIdAsync('session-header-back');

    expect(open.navigation.getRootState()?.routes.map(route => route.name)).toEqual(['index']);
    expect(open.screen.findByType('HomeList').props).toMatchObject({ pathname: '/', presented: true });
    expect(open.screen.findHostByTestId('session-cockpit-swipe-content')).toBeNull();
});

it('switching back to a recently opened Session on the phone stack mounts no Session view again', async () => {
    const open = await renderPhoneSessionScreen();

    await open('session-2');
    await open('session-1');

    // Each Session view is built once; going back to session-1 shows its retained view, and session-2 stays
    // mounted but hidden, as a listed tab.
    expect({ mounts: bodies.mounts, visible: Object.fromEntries(bodies.visibleBy) })
        .toEqual({ mounts: ['session-1', 'session-2'], visible: { 'session-1': true, 'session-2': false } });
});

// R7 N02: the phone stack keeps hidden Session views by the same recent-view bound as web tabs
// (`retainedSessionLayers.ts`, the transcript retention keep count). The count is read from the tuning
// owner's app-config input (`extra.syncTuningJson`), set here to 0 so two listed Sessions show the bound.
it('keeps hidden Session views only within the transcript retention keep count on the phone stack', async () => {
    const { default: Constants } = await import('expo-constants');
    const config = Object.getOwnPropertyDescriptor(Constants, 'expoConfig');
    Object.defineProperty(Constants, 'expoConfig', { configurable: true, value: { ...Constants.expoConfig,
        extra: { ...Constants.expoConfig?.extra, syncTuningJson: JSON.stringify({ sessionTranscriptRetentionRecentKeepCount: 0 }) } } });
    try {
        const open = await renderPhoneSessionScreen();
        const mounted = () => open.screen.tree.root.findAll(({ type }: { type: unknown }) => type === 'SessionBody').map(node => String(node.props.id)).sort();
        await open('session-2');
        expect(mounted()).toEqual(['session-2']);
        await open('session-1');
        expect(mounted()).toEqual(['session-1']);
    } finally {
        if (config) Object.defineProperty(Constants, 'expoConfig', config);
    }
});

it('a leaf route that moves before its layout does not re-target the retained Session views', async () => {
    const open = await renderPhoneSessionScreen();

    await open('session-2', { leafFirst: true });
    await open('session-1', { leafFirst: true });

    // Each retained view keeps its own path and the same params object: a new params object renders every
    // params reader of the view (the whole composer controller on a device) although nothing of it changed.
    expect({
        mounts: bodies.mounts,
        pathnames: Object.fromEntries(bodies.pathnameBy),
        paramsObjects: Object.fromEntries([...bodies.paramsBy].map(([id, seen]) => [id, seen.size])),
    }).toEqual({
        mounts: ['session-1', 'session-2'],
        pathnames: { 'session-1': '/session/session-1', 'session-2': '/session/session-2' },
        paramsObjects: { 'session-1': 1, 'session-2': 1 },
    });
});

it('an old cockpit tab link in the phone Session screen keeps the screen and its Session views (no remount)', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'cockpit' });
    try {
        const open = await renderPhoneSessionScreen();

        // The cockpit's old `/files` and `/terminal` links only redirect to the Session route; the route's Slot stays.
        await open.showLeaf('files');
        await open.showLeaf('index');
        await open.showLeaf('terminal');
        await open.showLeaf('index');

        expect(bodies.mounts).toEqual(['session-1']);
    } finally {
        storage.getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'classic' });
    }
});
