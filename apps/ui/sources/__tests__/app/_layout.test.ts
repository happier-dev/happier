import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { getStateFromPath } from 'expo-router/build/react-navigation/core/index';
import { getRoutes } from 'expo-router/build/getRoutes';
import { getNavigationConfig } from 'expo-router/build/getLinkingConfig';
import { createSeededRootState } from 'expo-router/build/global-state/createSeededNavigationState';
import { withLoadedLayouts } from 'expo-router/build/layoutAnchor';
import type { RequireContext } from 'expo-router/build/types';


type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

type NativeChildrenProps = React.PropsWithChildren<Record<string, unknown>>;
type PlatformSelectOptions<T> = {
    web?: T;
    ios?: T;
    default?: T;
};

const platformState = vi.hoisted(() => ({
    os: 'web' as 'web' | 'ios',
}));
const notificationNativeState = vi.hoisted(() => ({
    unavailable: false,
}));
const tauriDesktopState = vi.hoisted(() => ({
    value: false,
}));
const invokeDesktopHostSpy = vi.hoisted(() => vi.fn());

let isAuthenticated = true;
let segments: string[] = ['(app)'];
let pathname = '/';
let endpointConnectivityStatus: 'idle' | 'offline' | 'connecting' | 'online' | 'auth_failed' | 'shutting_down' = 'online';
let syncErrorState: null | {
    message: string;
    retryable: boolean;
    kind: 'auth' | 'config' | 'network' | 'server' | 'unknown';
    at: number;
    serverId?: string;
} = null;
let activeServerId = 'server-active';
let globalSearchParamsState: Record<string, string | string[] | undefined> = {};
let stackNavigatorScreenOptionsHistory: unknown[] = [];

const router = { replace: vi.fn(), push: vi.fn() };
type NotificationResponsePayload = {
    actionIdentifier: string;
    notification: {
        request: {
            content: {
                data: {
                    url?: string;
                };
            };
        };
    };
};
let lastNotificationResponse: NotificationResponsePayload | null = null;

const stableFeaturesResponse = {
    features: {
        bugReports: {
            enabled: true,
            providerUrl: 'https://reports.happier.dev',
            defaultIncludeDiagnostics: true,
            maxArtifactBytes: 10485760,
            acceptedArtifactKinds: ['ui-mobile', 'ui-desktop', 'cli', 'daemon', 'server', 'stack-service', 'user-note'],
            uploadTimeoutMs: 120000,
        },
        sharing: {
            session: { enabled: true },
            public: { enabled: true },
            contentKeys: { enabled: true },
            pendingQueueV2: { enabled: true },
        },
        voice: { enabled: true, configured: false, provider: null },
        social: { friends: { enabled: false, allowUsername: false, requiredIdentityProviderId: null } },
        oauth: { providers: { github: { enabled: false, configured: false } } },
        auth: {
            signup: { methods: [{ id: 'anonymous', enabled: true }] },
            login: { requiredProviders: [] },
            providers: {},
            misconfig: [],
        },
    },
};

function stubFeatureFetch() {
    const fetchMock: typeof fetch = (async () => ({
        ok: true,
        json: async () => stableFeaturesResponse,
    })) as unknown as typeof fetch;
    vi.stubGlobal(
        'fetch',
        vi.fn(fetchMock),
    );
}

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

// Native navigation is an SDK boundary; loading its ESM entry in Node bypasses
// Vitest's React Native substitute and attempts to parse the native Flow source.
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

// Expo's CJS fork requires the native entry outside Vitest. These root tests
// use ordinary navigation, so its pure SDK serializer is the relevant boundary.
vi.mock('expo-router/build/fork/getPathFromState', async () => ({
    getPathFromState: (await import('expo-router/build/react-navigation/core/index')).getPathFromState,
}));

vi.mock('socket.io-client', () => {
    const socket = {
        connected: false,
        connect: vi.fn(function connect(this: { connected: boolean }) {
            this.connected = true;
        }),
        on: vi.fn(),
        onAny: vi.fn(),
        off: vi.fn(),
        emit: vi.fn(),
        disconnect: vi.fn(),
        removeAllListeners: vi.fn(),
    };

    return {
        io: vi.fn(() => socket),
        Socket: class Socket {},
    };
});

vi.mock('expo-notifications', () => {
    if (notificationNativeState.unavailable) {
        throw new Error('expo-notifications native module unavailable');
    }
    return {
        DEFAULT_ACTION_IDENTIFIER: 'default',
        getLastNotificationResponseAsync: vi.fn(async () => lastNotificationResponse),
        addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
    };
});

vi.mock('@expo/vector-icons', () => {
    const React = require('react');
    return {
        Ionicons: (props: NativeChildrenProps) => React.createElement('Ionicons', props, props.children),
    };
});

vi.mock('@/onboarding/showcase', () => ({
    OnboardingShowcaseAutoShowMount: () => null,
    useOnboardingShowcaseState: () => ({
        manifest: { showcaseVersion: 1, cards: [] },
        hasUnread: false,
        markSeen: vi.fn(),
    }),
}));

vi.mock('@/constants/Typography', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/constants/Typography')>();
    return {
        ...actual,
        FontWeights: {
            regular: '400',
            semiBold: '500',
            bold: '600',
        },
        Typography: {
            ...actual.Typography,
            default: () => ({}),
            header: () => ({}),
            mono: () => ({}),
            tabular: () => ({}),
            logo: () => ({}),
        },
    };
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});

vi.mock('@/hooks/server/useHappierVoiceSupport', () => ({
    useHappierVoiceSupport: () => true,
}));

vi.mock('@/components/navigation/mobile/chrome/MobileBottomChromeHost', () => ({
    MobileBottomChromeHost: () => React.createElement('MobileBottomChromeHost'),
}));

vi.mock('@/components/navigation/mobile/chrome/MainAppTabStateProvider', () => ({
    MainAppTabStateProvider: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/activity/badges/ActivityBadgeRuntime', () => ({
    ActivityBadgeRuntime: () => null,
}));

vi.mock('@/activity/adapters/ios/runtime/ActivitySurfacesRuntime', () => ({
    ActivitySurfacesRuntime: () => React.createElement('ActivitySurfacesRuntime'),
}));

vi.mock('@/activity/notifications/runtime/ActivityLocalNotificationRuntime', () => ({
    ActivityLocalNotificationRuntime: () => null,
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                                    View: (props: NativeChildrenProps) => React.createElement('View', props, props.children),
                                    ScrollView: (props: NativeChildrenProps) => React.createElement('ScrollView', props, props.children),
                                    Pressable: (props: NativeChildrenProps) => React.createElement('Pressable', props, props.children),
                                    TextInput: (props: NativeChildrenProps) => React.createElement('TextInput', props, props.children),
                                    ActivityIndicator: (props: NativeChildrenProps) => React.createElement('ActivityIndicator', props, props.children),
                                    Platform: {
                                        get OS() {
                                            return platformState.os;
                                        },
                                        select: <T,>(options: PlatformSelectOptions<T>) => (
                                            platformState.os === 'web'
                                                ? options.web ?? options.default
                                                : options.ios ?? options.default
                                        ),
                                    },
                                    Dimensions: {
                                        get: () => ({ width: 800, height: 600, scale: 2, fontScale: 1 }),
                                    },
                                    InteractionManager: {
                                        runAfterInteractions: (fn: () => void) => fn(),
                                    },
                                    StyleSheet: {
                                        create: <T,>(styles: T) => styles,
                                    },
                                    useWindowDimensions: () => ({ width: 800, height: 600 }),
                                    processColor: <T,>(value: T) => value,
                                    AppState: {
                                        addEventListener: () => ({ remove: () => {} }),
                                    },
                                    TouchableOpacity: (props: NativeChildrenProps) => React.createElement('TouchableOpacity', props, props.children),
                                    Text: (props: NativeChildrenProps) => React.createElement('Text', props, props.children),
                                }
    );
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const expoRouterMock = createExpoRouterMock({
        router: router,
        pathname: () => {
            React.useMemo(() => 0, [pathname]);
            return pathname;
        },
        params: () => globalSearchParamsState,
        segments: () => {
            React.useMemo(() => 0, [segments.join('|')]);
            return segments;
        },
    });
    const BaseStack = expoRouterMock.module.Stack;
    const Stack = Object.assign(
        (props: React.PropsWithChildren<{
            screenOptions?: unknown;
            layout?: (props: { children: React.ReactNode }) => React.ReactElement;
        }>) => {
            // Only the app root owns this capture; runtime descendants may mount other stacks.
            const isRootStack = React.Children.toArray(props.children).some((child) =>
                React.isValidElement<{ name?: string }>(child) && child.props.name === 'terminal/connect');
            if (isRootStack) stackNavigatorScreenOptionsHistory.push(props.screenOptions);
            // Expo applies layout around the active scene. Keep the real redirect gate mounted.
            return props.layout
                ? props.layout({ children: props.children })
                : React.createElement(React.Fragment, null, props.children ?? null);
        },
        {
            Screen: BaseStack.Screen,
        },
    );
    return {
        ...expoRouterMock.module,
        Stack,
        Slot: () => React.createElement('DesktopPresenterRoute'),
    };
});

vi.mock('@/auth/context/AuthContext', () => {
    const React = require('react');
    return {
        useAuth: () => {
            React.useMemo(() => 0, [isAuthenticated]);
            return { isAuthenticated };
        },
        useOptionalAuth: () => ({ isAuthenticated }),
    };
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleMock({ importOriginal, overrides: {
        useEndpointConnectivity: () => ({
            status: endpointConnectivityStatus,
            reason: null,
            attempt: 0,
            nextRetryAt: null,
            lastConnectedAt: null,
            lastDisconnectedAt: null,
            lastErrorMessage: null,
        }),
        useSyncError: () => syncErrorState,
    } });
});

vi.mock('@/auth/routing/authRouting', () => {
    return {
        isPublicRouteForUnauthenticated: () => false,
    };
});

vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({
        serverId: activeServerId,
        serverUrl: 'https://example.com',
        generation: 1,
    }),
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/utils/platform/platform', () => {
    return { isRunningOnMac: () => false };
});

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => {
    const { createDesktopHostModuleMock } = await import('@/dev/testkit/mocks/desktopHost');
    return createDesktopHostModuleMock({
        importOriginal,
        overrides: {
            isDesktopHost: () => tauriDesktopState.value,
            desktopHostKind: () => tauriDesktopState.value ? 'tauri' : null,
            invokeDesktopHost: invokeDesktopHostSpy,
            listenDesktopHostEvent: vi.fn(async () => () => {}),
        },
    });
});

// Import once under the unavailable-native-module scenario. Resetting the whole graph after
// each case forks the live root/testkit singletons while these component references survive.
platformState.os = 'ios';
notificationNativeState.unavailable = true;
const nativeUnavailableRootLayoutImport = import('@/app/(app)/_layout');
const { default: RootLayout } = await nativeUnavailableRootLayoutImport;
platformState.os = 'web';
notificationNativeState.unavailable = false;

function sessionScreenOptionsForChild(
    screen: renderer.ReactTestInstance,
    childRouteName: string,
): Record<string, unknown> {
    const route = {
        key: 'session-root',
        name: 'session/[id]',
        state: { index: 0, routes: [{ key: `session-${childRouteName}`, name: childRouteName }] },
    };
    return screen.props.options({ route });
}

afterEach(() => {
    vi.unstubAllGlobals();
    router.replace.mockReset();
    router.push.mockReset();
    invokeDesktopHostSpy.mockReset();
    notificationNativeState.unavailable = false;
    lastNotificationResponse = null;
    platformState.os = 'web';
    tauriDesktopState.value = false;
    isAuthenticated = true;
    segments = ['(app)'];
    pathname = '/';
    endpointConnectivityStatus = 'online';
    syncErrorState = null;
    activeServerId = 'server-active';
    globalSearchParamsState = {};
    stackNavigatorScreenOptionsHistory = [];
});

describe('RootLayout hooks order', () => {
    it('renders the presenter route without Home navigation or phone chrome', async () => {
        pathname = '/desktop/activity-overlay';
        segments = ['(app)', 'desktop', 'activity-overlay'];
        const internals = { invoke: invokeDesktopHostSpy };
        vi.stubGlobal('__TAURI_INTERNALS__', internals);
        vi.stubGlobal('window', { location: { href: `http://tauri.localhost${pathname}` }, __TAURI_INTERNALS__: internals });
        tauriDesktopState.value = true;
        stubFeatureFetch();

        const screen = await renderScreen(React.createElement(RootLayout));
        try {
            expect(screen.findByType('DesktopPresenterRoute' as never)).toBeTruthy();
            expect(screen.tree.root.findAllByType('MobileBottomChromeHost' as never)).toHaveLength(0);
            expect(stackNavigatorScreenOptionsHistory).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });

    it('does not throw when redirecting after a non-redirect render', async () => {
        stubFeatureFetch();

        isAuthenticated = true;
        segments = ['(app)'];

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            const screen = await renderScreen(React.createElement(RootLayout));
            tree = screen.tree;

            isAuthenticated = false;
            segments = ['(app)', 'settings'];

            await expect(screen.update(React.createElement(RootLayout))).resolves.toBeUndefined();
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 60_000);

    it('redirects an unauthenticated protected Settings route to Home with its sign-in destination', async () => {
        stubFeatureFetch();

        isAuthenticated = false;
        segments = ['(app)', 'settings', 'account'];
        pathname = '/settings/account';

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            const screen = await renderScreen(React.createElement(RootLayout));
            tree = screen.tree;

            const redirect = screen.findByType('Redirect' as never);
            const home = new URL(redirect.props.href, 'https://app.example.test');
            expect(home.pathname).toBe('/');
            expect(JSON.parse(home.searchParams.get('onboardingDestination')!)).toEqual([
                '/settings/account', 'server-active', false, null,
            ]);
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 30_000);
});

describe('RootLayout stack options', () => {
    it('registers every declared Project page with its own header', async () => {
        stubFeatureFetch();
        const { PROJECT_PAGES } = await import('@/components/workspaceCockpit/project/projectCockpitState');
        const screen = await renderScreen(React.createElement(RootLayout));
        const screens = screen.tree.root.findAllByType('StackScreen');
        for (const page of PROJECT_PAGES) {
            const name = `projects/[workspaceRefId]/${page}`;
            const matches = screens.filter(node => node.props.name === name);
            expect(matches, name).toHaveLength(1);
            expect(matches[0]?.props.options, name).toMatchObject({ headerShown: false });
        }
    });

    it('keeps Home behind a directly linked New modal without duplicating Home on a root load', async () => {
        const layout = await nativeUnavailableRootLayoutImport;
        const screen = { default: () => null };
        // Metro is the external module boundary; Expo still discovers and projects the real layout export.
        const modules: Record<string, object> = {
            './_layout.tsx': screen,
            './(app)/_layout.tsx': layout,
            './(app)/index.tsx': screen,
            './(app)/new/index.tsx': screen,
        };
        const context = Object.assign((id: string) => modules[id], {
            keys: () => Object.keys(modules),
            resolve: (id: string) => id,
            id: 'app-layout-link-state',
        }) as RequireContext;
        const routes = getRoutes(context, { skipGenerated: true, importMode: 'sync' });
        if (!routes) throw new Error('Expo Router did not discover the root layout');
        const config = getNavigationConfig(routes, true, { sitemap: false, notFound: false });
        // SDK 58 startup loads layout anchors before completing the URL's partial state.
        const getInitialAppState = async (href: string) => {
            const initialState = await withLoadedLayouts(() =>
                createSeededRootState(getStateFromPath(href, config), routes));
            return initialState.routes[0]?.state?.routes.find(route => route.name === '(app)')?.state;
        };
        const state = await getInitialAppState('/new?draftId=owned-draft');
        expect(state?.routes.map(route => route.name)).toEqual(['index', 'new/index']);
        expect(state?.index).toBe(1);
        expect(state?.routes[1]?.params).toMatchObject({ draftId: 'owned-draft' });
        expect((await getInitialAppState('/'))?.routes.map(route => route.name)).toEqual(['index']);
    });

    it('keeps root stack screen options stable across unchanged renders', async () => {
        stubFeatureFetch();

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            const screen = await renderScreen(React.createElement(RootLayout));
            tree = screen.tree;
            const initialScreenOptions = stackNavigatorScreenOptionsHistory.at(-1);
            expect(initialScreenOptions).toBeDefined();
            const initialTerminalConnectOptions = tree.root
                .findAllByType('StackScreen')
                .find((node) => node.props?.name === 'terminal/connect')
                ?.props?.options;

            await screen.update(React.createElement(RootLayout));

            expect(stackNavigatorScreenOptionsHistory.at(-1)).toBe(initialScreenOptions);
            const updatedTerminalConnectOptions = tree.root
                .findAllByType('StackScreen')
                .find((node) => node.props?.name === 'terminal/connect')
                ?.props?.options;
            expect(updatedTerminalConnectOptions).toBe(initialTerminalConnectOptions);
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 60_000);

    it('keeps main tab transitions and the settings destination instant', async () => {
        stubFeatureFetch();

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            tree = (await renderScreen(React.createElement(RootLayout))).tree;
            const mainTabRouteNames = new Set(['index', 'inbox/index', 'friends/index']);
            const mainTabScreens = tree.root
                .findAllByType('StackScreen')
                .filter((node) => mainTabRouteNames.has(node.props?.name));

            expect(mainTabScreens).toHaveLength(mainTabRouteNames.size);
            for (const screen of mainTabScreens) {
                expect(screen.props?.options).toMatchObject({ animation: 'none' });
            }

            const settingsScreen = tree.root
                .findAllByType('StackScreen')
                .find((node) => node.props?.name === 'settings');
            expect(settingsScreen?.props?.options?.presentation).toBeUndefined();
            expect(settingsScreen?.props?.options).toMatchObject({ animation: 'none' });
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 60_000);

    it('disables stack screen animations for session cockpit surface routes', async () => {
        stubFeatureFetch();

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            tree = (await renderScreen(React.createElement(RootLayout))).tree;
            const sessionSurfaceRouteNames = new Set(['files', 'git', 'details', 'terminal', 'index']);
            const sessionParentScreens = tree.root
                .findAllByType('StackScreen')
                .filter((node) => node.props?.name === 'session/[id]');
            expect(sessionParentScreens).toHaveLength(1);
            const sessionSurfaceScreens = [...sessionSurfaceRouteNames].map((name) => ({
                options: sessionScreenOptionsForChild(sessionParentScreens[0], name),
            }));

            expect(sessionSurfaceScreens).toHaveLength(sessionSurfaceRouteNames.size);
            for (const screen of sessionSurfaceScreens) {
                expect(screen.options).toMatchObject({ animation: 'none' });
                expect(screen.options).toMatchObject({ headerShown: false });
            }
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 60_000);

    it('does not freeze the native or web root index route', async () => {
        stubFeatureFetch();

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            platformState.os = 'ios';
            tree = (await renderScreen(React.createElement(RootLayout))).tree;
            const screens = tree.root.findAllByType('StackScreen');
            const indexRoute = screens.find((node) => node.props?.name === 'index');
            expect(indexRoute?.props?.options?.freezeOnBlur).not.toBe(true);
            const frozenRoutes = screens
                .filter((node) => node.props?.options?.freezeOnBlur === true)
                .map((node) => node.props?.name);
            expect(frozenRoutes).toEqual([]);

            act(() => {
                tree!.unmount();
            });
            tree = undefined;

            platformState.os = 'web';
            tree = (await renderScreen(React.createElement(RootLayout))).tree;
            const webIndexRoute = tree.root
                .findAllByType('StackScreen')
                .find((node) => node.props?.name === 'index');
            expect(webIndexRoute?.props?.options?.freezeOnBlur).not.toBe(true);
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 30_000);
});

describe('RootLayout notification routing', () => {
    it('does not fail app layout import when expo notifications are unavailable on native', async () => {
        platformState.os = 'ios';
        notificationNativeState.unavailable = true;

        await expect(nativeUnavailableRootLayoutImport).resolves.toHaveProperty('default');
    });

    it('ignores absolute URLs from notification payloads', async () => {
        stubFeatureFetch();

        isAuthenticated = true;
        platformState.os = 'ios';
        lastNotificationResponse = {
            actionIdentifier: 'default',
            notification: {
                request: { content: { data: { url: 'https://evil.example' } } },
            },
        };

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            const screen = await renderScreen(React.createElement(RootLayout));
            tree = screen.tree;
            await act(async () => {});
            expect(router.push).not.toHaveBeenCalled();
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 30_000);
});

describe('RootLayout restore navigation', () => {
    it('uses coherent headers for restore flows', async () => {
        stubFeatureFetch();

        let tree: renderer.ReactTestRenderer | undefined;
        try {
            const screen = await renderScreen(React.createElement(RootLayout));
            tree = screen.tree;
            if (!tree) throw new Error('Expected renderer');

            const screens = screen.findAllByType('StackScreen' as any);
            const restoreIndex = screens.find((s) => s.props?.name === 'restore/index');
            expect(restoreIndex?.props?.options?.headerShown).toBe(false);

            const showQr = screens.find((s) => s.props?.name === 'restore/show-qr');
            expect(showQr?.props?.options?.headerShown).toBe(false);

            const manual = screens.find((s) => s.props?.name === 'restore/manual');
            expect(manual?.props?.options?.headerShown).toBe(false);

            const lostAccess = screens.find((s) => s.props?.name === 'restore/lost-access');
            expect(lostAccess?.props?.options?.headerShown).toBe(false);

            const sessionParent = screens.find((s) => s.props?.name === 'session/[id]');
            expect(sessionParent).toBeDefined();
            expect(sessionScreenOptionsForChild(sessionParent!, 'terminal').headerShown).toBe(false);
        } finally {
            if (tree) {
                act(() => {
                    tree!.unmount();
                });
            }
        }
    }, 30_000);
});

describe('RootLayout public capability entry routes', () => {
    it('gives invitation and native-auth links the same full-viewport public shell as OAuth and restore', async () => {
        stubFeatureFetch();

        const screen = await renderScreen(React.createElement(RootLayout));

        const screens = screen.findAllByType('StackScreen' as any);
        // Both are reached before a Home Account exists, so the surrounding app
        // chrome would be answering for an Account the visitor does not have.
        const join = screens.find((node) => node.props?.name === 'join/[token]');
        expect(join?.props?.options?.headerShown).toBe(false);

        const teamSignIn = screens.find((node) => node.props?.name === 'teams/[teamId]/sign-in');
        expect(teamSignIn?.props?.options?.headerShown).toBe(false);

        const emailVerification = screens.find((node) => node.props?.name === 'auth/email/verify/[token]');
        expect(emailVerification?.props?.options?.headerShown).toBe(false);

        const passwordReset = screens.find((node) => node.props?.name === 'auth/password/reset/[token]');
        expect(passwordReset?.props?.options?.headerShown).toBe(false);

        const recovery = screens.find((node) => node.props?.name === 'auth/password/recover');
        expect(recovery?.props?.options?.headerShown).toBe(false);

        // The ordinary Team surface beside it keeps its own chrome; only the
        // exact entry leaf is a public destination.
        const teamSessions = screens.find((node) => node.props?.name === 'teams/[teamId]/sessions');
        expect(teamSessions?.props?.options?.headerShown).not.toBe(false);

        const teamSetup = screens.find((node) => node.props?.name === 'teams/[teamId]/setup');
        expect(teamSetup).toBeDefined();
        expect(teamSetup?.props?.options?.headerShown).not.toBe(false);
    }, 60_000);
});

describe('RootLayout settings routes', () => {
    it('registers only the settings navigator in the parent stack and keeps nested settings children out of it', async () => {
        stubFeatureFetch();

        const screen = await renderScreen(React.createElement(RootLayout));

        const screens = screen.findAllByType('StackScreen' as any);
        const names = screens
            .map((node) => node.props?.name)
            .filter((name): name is string => typeof name === 'string');

        expect(names).toContain('settings');
        expect(names).not.toContain('settings/index');
        expect(names).not.toContain('settings/account');
        expect(names).not.toContain('settings/machines');
        expect(names).not.toContain('settings/report-issue');
        expect(names).not.toContain('settings/session/permissions');
    }, 60_000);
});

describe('RootLayout activity surfaces', () => {
    it('mounts the iOS activity surfaces runtime in the main app shell', async () => {
        stubFeatureFetch();
        platformState.os = 'ios';

        const screen = await renderScreen(React.createElement(RootLayout));
        await act(async () => {
            await vi.dynamicImportSettled();
        });
        await flushHookEffects();

        expect(screen.findAllByType('ActivitySurfacesRuntime')).toHaveLength(1);
    }, 60_000);
});

describe('RootLayout desktop window sizing', () => {
    it('expands the Tauri desktop window for authenticated users even off the home route', async () => {
        stubFeatureFetch();
        tauriDesktopState.value = true;
        isAuthenticated = true;
        segments = ['(app)', 'settings'];
        pathname = '/settings';

        await renderScreen(React.createElement(RootLayout));

        expect(invokeDesktopHostSpy).toHaveBeenCalledWith('desktop_set_window_mode', { mode: 'main' });
    }, 60_000);

    it('keeps the standard Tauri desktop window mode for unauthenticated users at the app shell', async () => {
        stubFeatureFetch();
        tauriDesktopState.value = true;
        isAuthenticated = false;
        segments = ['(app)'];
        pathname = '/';

        await renderScreen(React.createElement(RootLayout));

        expect(invokeDesktopHostSpy).toHaveBeenCalledWith('desktop_set_window_mode', { mode: 'main' });
    }, 60_000);
});

describe('RootLayout auth recovery route hold', () => {
    it('does not redirect an unauthenticated already-open base session route when auth recovery is active', async () => {
        stubFeatureFetch();
        isAuthenticated = false;
        segments = ['(app)', 'session', '[id]'];
        pathname = '/session/s1';
        globalSearchParamsState = { id: 's1', serverId: 'server-active' };
        endpointConnectivityStatus = 'auth_failed';

        await renderScreen(React.createElement(RootLayout));

        expect(router.replace).not.toHaveBeenCalledWith('/');
    }, 60_000);

    it('retains the base Session as the sign-in destination when auth recovery is inactive', async () => {
        stubFeatureFetch();
        isAuthenticated = false;
        segments = ['(app)', 'session', '[id]'];
        pathname = '/session/s1';
        globalSearchParamsState = { id: 's1', serverId: 'server-active' };
        endpointConnectivityStatus = 'online';
        syncErrorState = null;

        const screen = await renderScreen(React.createElement(RootLayout));

        const redirect = screen.findByType('Redirect' as never);
        const home = new URL(redirect.props.href, 'https://app.example.test');
        expect(home.pathname).toBe('/');
        expect(JSON.parse(home.searchParams.get('onboardingDestination')!)).toEqual([
            '/session/s1', 'server-active', false, null,
        ]);
    }, 60_000);

    it('normalizes a nested stale-auth session route back to the base session route', async () => {
        stubFeatureFetch();
        isAuthenticated = false;
        segments = ['(app)', 'session', '[id]', 'details'];
        pathname = '/session/s1/details';
        globalSearchParamsState = { id: 's1', serverId: 'server-active' };
        endpointConnectivityStatus = 'auth_failed';

        await renderScreen(React.createElement(RootLayout));

        expect(router.replace).toHaveBeenCalledWith('/session/s1?serverId=server-active');
        expect(router.replace).not.toHaveBeenCalledWith('/');
    }, 60_000);
});
