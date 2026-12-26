import * as React from 'react';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';

const envState = vi.hoisted(() => ({
    authenticated: true,
    width: 1440,
    voiceMountRenders: 0,
    desktopHost: false,
    safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 },
    bootstrapHookCalls: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        Dimensions: {
            get: () => ({ width: envState.width, height: 900, scale: 1, fontScale: 1 }),
            addEventListener: () => ({ remove() {} }),
        },
        useWindowDimensions: () => ({ width: envState.width, height: 900, scale: 1, fontScale: 1 }),
    });
});

vi.mock('react-native-safe-area-context', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-native-safe-area-context')>()),
    useSafeAreaInsets: () => envState.safeAreaInsets,
    initialWindowMetrics: { insets: { top: 0, bottom: 0, left: 0, right: 0 } },
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: () => '/',
        segments: () => ['(app)'],
    }).module;
});

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({
        isAuthenticated: envState.authenticated,
        credentials: { token: 't', secret: 's' },
        refreshFromActiveServer: vi.fn(),
    }),
}));

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/desktopHost')>()),
    isDesktopHost: () => envState.desktopHost,
}));

vi.mock('@/utils/platform/personalHomeBootstrapHost', () => ({
    isPersonalHomeBootstrapRuntimeHost: () => envState.desktopHost,
}));

vi.mock('@/components/personalHome/bootstrap/personalHomeBootstrapRequest', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/personalHome/bootstrap/personalHomeBootstrapRequest')>();
    return {
        ...actual,
        useFirstRunPersonalHome: () => {
            envState.bootstrapHookCalls += 1;
            return false;
        },
    };
});

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>();
    return {
        ...actual,
        getServerProfileById: (id: string) => ({
            id: id || 'explicit-home',
            name: 'Explicit Home',
            serverUrl: 'https://home.example.test',
            source: 'manual',
            createdAt: 1,
            updatedAt: 1,
            lastUsedAt: 1,
        }),
        findPersonalHomeBootstrapCompletedProfile: () => ({
            id: 'personal-home',
            name: 'Personal Home',
            serverUrl: 'http://127.0.0.1:3005',
            source: 'desktop-personal-home',
            personalHomeBootstrapCompletedAt: 1,
            createdAt: 1,
            updatedAt: 1,
            lastUsedAt: 1,
        }),
        listServerProfiles: () => [],
    };
});

vi.mock('@/sync/domains/server/serverRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>();
    return {
        ...actual,
        useActiveServerSnapshot: () => ({
            serverId: 'explicit-home',
            serverUrl: 'https://home.example.test',
            generation: 1,
            isSelectionExplicit: true,
        }),
        getActiveServerSnapshot: () => ({
            serverId: 'explicit-home',
            serverUrl: 'https://home.example.test',
            generation: 1,
            isSelectionExplicit: true,
        }),
    };
});

vi.mock('@/components/voice/presence/VoicePresenceAppShellMount', () => ({
    VoicePresenceAppShellMount: function MockVoicePresenceAppShellMount() {
        envState.voiceMountRenders += 1;
        return null;
    },
}));

vi.mock('@/components/navigation/mobile/chrome/MobileBottomChromeHost', () => ({
    MobileBottomChromeHost: () => null,
}));

vi.mock('@/components/appShell/workspace/WorkspaceNavigationContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/appShell/workspace/WorkspaceNavigationContext')>()),
    useWorkspaceNavigationActive: () => true,
    useWorkspaceRouterFacts: () => null,
    useWorkspaceRouterOperations: () => null,
}));

vi.mock('@/boot/launchCurtain', () => ({
    useLaunchCurtainState: () => 'down',
}));

vi.mock('@/components/ui/popover/portal', () => ({
    tryRenderWebPortal: () => null,
}));

vi.mock('@/components/appShell/panes/details/detailsPaneAvailability', () => ({
    useDetailsPaneAvailable: () => true,
}));

vi.mock('@/components/appShell/panes/useOpenPaneDestinationWindow', () => ({
    useOpenPaneDestinationWindow: () => vi.fn(),
}));

const rightSidebarNavMod = await import('@/components/appShell/rightSidebar/appScopeRightSidebarNavigation');

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    envState.authenticated = true;
    envState.width = 1440;
    envState.voiceMountRenders = 0;
    envState.desktopHost = false;
    envState.bootstrapHookCalls = 0;
    envState.safeAreaInsets = { top: 0, bottom: 0, left: 0, right: 0 };
});

describe('W42-G cross-screen UI fan-out, hidden-screen tax, and cold-boot module boundaries', () => {
    it('coalesces useChromeSafeAreaInsets web probes, listeners, and resize stability across mounted callers', async () => {
        let cssTop = '0px';
        let domProbeCreates = 0;
        const resizeListeners = new Set<() => void>();
        const fakeBody = {
            appendChild: (node: unknown) => node,
            removeChild: (node: unknown) => node,
        };
        vi.stubGlobal('document', {
            body: fakeBody,
            createElement: () => {
                domProbeCreates += 1;
                return { style: {} };
            },
        });
        vi.stubGlobal('getComputedStyle', () => ({
            paddingTop: cssTop,
            paddingBottom: '0px',
            paddingLeft: '0px',
            paddingRight: '0px',
        }));
        vi.stubGlobal('window', {
            location: { href: 'https://happier.test/' },
            addEventListener: (event: string, fn: () => void) => {
                if (event === 'resize') resizeListeners.add(fn);
            },
            removeEventListener: (event: string, fn: () => void) => {
                if (event === 'resize') resizeListeners.delete(fn);
            },
        });

        const { useChromeSafeAreaInsets } = await import('@/components/ui/layout/useChromeSafeAreaInsets');
        let totalRenders = 0;
        const latestReturns: Array<ReturnType<typeof useChromeSafeAreaInsets>> = [];

        function Caller(props: Readonly<{ index: number; tick: number }>) {
            totalRenders += 1;
            latestReturns[props.index] = useChromeSafeAreaInsets();
            return null;
        }

        const screen = await renderScreen(
            <>
                {[0, 1, 2, 3, 4].map((index) => <Caller key={index} index={index} tick={0} />)}
            </>,
        );

        try {
            expect(domProbeCreates).toBeLessThanOrEqual(1);
            expect(totalRenders).toBe(5);
            expect(resizeListeners.size).toBe(1);

            const firstObj = latestReturns[0];
            await screen.update(
                <>
                    {[0, 1, 2, 3, 4].map((index) => <Caller key={index} index={index} tick={1} />)}
                </>,
            );
            expect(Object.is(firstObj, latestReturns[0])).toBe(true);

            const rendersBeforeResize = totalRenders;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    for (const fn of [...resizeListeners]) fn();
                }
            });
            expect(totalRenders - rendersBeforeResize).toBe(0);

            cssTop = '44px';
            await act(async () => {
                for (const fn of [...resizeListeners]) fn();
            });
            expect(latestReturns.every((r) => r.top === 44)).toBe(true);
        } finally {
            await screen.unmount();
        }
        expect(resizeListeners.size).toBe(0);
    });

    it('keeps useWorkspaceShellEnabled idle across authenticated workspace route navigations', async () => {
        const { CurrentRouteLocationProvider } = await import('@/components/appShell/workspace/currentRouteLocation');
        const { useWorkspacePresentation, useWorkspaceShellEnabled } = await import('@/components/appShell/workspace/useWorkspaceShellEnabled');

        let renders = 0;
        let lastShell = false;
        let lastPresentation: ReturnType<typeof useWorkspacePresentation> = null;
        const Probe = React.memo(function Probe() {
            renders += 1;
            lastShell = useWorkspaceShellEnabled();
            lastPresentation = useWorkspacePresentation();
            return null;
        });

        const screen = await renderScreen(
            <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
                <Probe />
            </CurrentRouteLocationProvider>,
        );
        try {
            expect(lastShell).toBe(true);
            expect(lastPresentation).toBe('shell');
            const initialRenders = renders;

            for (const pathname of ['/session/s1', '/workflows', '/boards', '/machines', '/settings/appearance']) {
                await screen.update(
                    <CurrentRouteLocationProvider value={{ pathname, params: {} }}>
                        <Probe />
                    </CurrentRouteLocationProvider>,
                );
            }
            expect(renders - initialRenders).toBe(0);

            await screen.update(
                <CurrentRouteLocationProvider value={{ pathname: '/terminal/connect', params: {} }}>
                    <Probe />
                </CurrentRouteLocationProvider>,
            );
            expect(lastPresentation).toBe('entry');
            expect(lastShell).toBe(false);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps useOpenAppRightSidebarTab and useAppScopeRightSidebarDestinationHandler idle across route and pane-scope switches', async () => {
        const { CurrentRouteLocationProvider } = await import('@/components/appShell/workspace/currentRouteLocation');
        const { AppPaneContext } = await import('@/components/appShell/panes/AppPaneContext');
        const {
            useAppScopeRightSidebarDestinationHandler,
            useOpenAppRightSidebarTab,
        } = rightSidebarNavMod;

        let renders = 0;
        const dispatched: unknown[] = [];
        const listeners = new Set<() => void>();
        let activeScopeId: string | null = 'session:s0';
        let currentState: any = { activeScopeId, scopes: {} };
        const getReadState = () => currentState;
        const dispatch = (action: unknown) => {
            dispatched.push(action);
        };
        let currentSnapshot: any = { state: currentState, getReadState, dispatch };
        const subscription = {
            getSnapshot: () => currentSnapshot,
            subscribe: (fn: () => void) => {
                listeners.add(fn);
                return () => { listeners.delete(fn); };
            },
            notifyDriverUpdated: vi.fn(),
        };

        let openTabRef: ReturnType<typeof useOpenAppRightSidebarTab> | null = null;
        const NavigationOwners = React.memo(function NavigationOwners() {
            renders += 1;
            openTabRef = useOpenAppRightSidebarTab();
            useAppScopeRightSidebarDestinationHandler();
            return null;
        });

        const appTree = (
            <AppPaneContext.Provider value={subscription}>
                <NavigationOwners />
            </AppPaneContext.Provider>
        );

        const screen = await renderScreen(
            <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
                {appTree}
            </CurrentRouteLocationProvider>,
        );
        try {
            const initialRenders = renders;
            for (const pathname of ['/session/s1', '/workflows', '/boards', '/machines']) {
                await screen.update(
                    <CurrentRouteLocationProvider value={{ pathname, params: {} }}>
                        {appTree}
                    </CurrentRouteLocationProvider>,
                );
            }
            for (const nextScope of ['session:s1', 'session:s2', 'session:s3']) {
                await act(async () => {
                    activeScopeId = nextScope;
                    currentState = { activeScopeId, scopes: {} };
                    currentSnapshot = { state: currentState, getReadState, dispatch };
                    for (const fn of [...listeners]) fn();
                });
            }
            expect(renders - initialRenders).toBe(0);

            await act(async () => {
                openTabRef!({ pluginId: 'acme.inspector', localId: 'panel' });
            });
            expect(dispatched).toEqual([
                {
                    type: 'selectRightDestination',
                    scopeId: 'session:s3',
                    destination: {
                        kind: 'plugin',
                        destination: { pluginId: 'acme.inspector', localId: 'panel' },
                    },
                },
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps FloatingVoicePresence inside MobileBottomChromePortal idle across normal route navigations', async () => {
        const { CurrentRouteLocationProvider } = await import('@/components/appShell/workspace/currentRouteLocation');
        const { MobileBottomChromePortal } = await import('@/components/navigation/mobile/chrome/MobileBottomChromePortal');

        const portalElement = <MobileBottomChromePortal site="shell" />;
        const screen = await renderScreen(
            <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
                {portalElement}
            </CurrentRouteLocationProvider>,
        );
        try {
            const initialRenders = envState.voiceMountRenders;
            expect(initialRenders).toBe(1);
            for (const pathname of ['/session/s1', '/workflows', '/boards', '/machines']) {
                await screen.update(
                    <CurrentRouteLocationProvider value={{ pathname, params: {} }}>
                        {portalElement}
                    </CurrentRouteLocationProvider>,
                );
            }
            expect(envState.voiceMountRenders - initialRenders).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps PersonalHomeBootstrapRuntimeMount desktop root wrapper idle across authenticated route navigations', async () => {
        envState.desktopHost = true;
        const { CurrentRouteLocationProvider } = await import('@/components/appShell/workspace/currentRouteLocation');
        const { PersonalHomeBootstrapRuntimeMount } = await import('@/components/personalHome/bootstrap/usePersonalHomeBootstrapRuntime');

        const mountElement = <PersonalHomeBootstrapRuntimeMount>{null}</PersonalHomeBootstrapRuntimeMount>;
        const screen = await renderScreen(
            <CurrentRouteLocationProvider value={{ pathname: '/', params: {} }}>
                {mountElement}
            </CurrentRouteLocationProvider>,
        );
        try {
            const initialCalls = envState.bootstrapHookCalls;
            expect(initialCalls).toBeGreaterThanOrEqual(1);
            for (const pathname of ['/session/s1', '/workflows', '/boards', '/machines']) {
                await screen.update(
                    <CurrentRouteLocationProvider value={{ pathname, params: {} }}>
                        {mountElement}
                    </CurrentRouteLocationProvider>,
                );
            }
            expect(envState.bootstrapHookCalls - initialCalls).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps usePaneOverlayFocusReturnRef unsubscribed from AppPaneContext state ticks', async () => {
        const { AppPaneContext, AppPaneFocusReturnContext } = await import('@/components/appShell/panes/AppPaneContext');
        const { createPaneOverlayFocusReturnOwner } = await import('@/components/appShell/panes/paneOverlayFocusReturn');
        const { usePaneOverlayFocusReturnRef } = await import('@/components/appShell/panes/hooks/usePaneOverlayFocusReturnRef');

        const owner = createPaneOverlayFocusReturnOwner();
        const subscribeSpy = vi.fn(() => () => {});
        const fakeSubscription = {
            getSnapshot: () => ({ overlayFocusReturnOwner: owner }) as any,
            subscribe: subscribeSpy,
            notifyDriverUpdated: vi.fn(),
        };

        let resolvedRef: unknown = null;
        function Probe() {
            resolvedRef = usePaneOverlayFocusReturnRef('session:s1', 'right');
            return null;
        }

        const screen = await renderScreen(
            <AppPaneContext.Provider value={fakeSubscription}>
                <AppPaneFocusReturnContext.Provider value={owner}>
                    <Probe />
                </AppPaneFocusReturnContext.Provider>
            </AppPaneContext.Provider>,
        );
        try {
            expect(subscribeSpy).toHaveBeenCalledTimes(0);
            expect(resolvedRef).toBe(owner.getRef('session:s1', 'right'));
        } finally {
            await screen.unmount();
        }
    });

    it('isolates ActionOperationRuntime and SameFolderWorktreeHint from live streaming sessionMessages writes', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const sameFolderHelper = await import('@/components/sessions/new/hooks/screenModel/sameFolderWorkingSessions');
        const { ActionOperationRuntime } = await import('@/sync/domains/actionOperations/actionOperationRuntime');
        const { SameFolderWorktreeHint } = await import('@/components/sessions/new/components/SameFolderWorktreeHint');

        storage.setState((prev) => ({
            ...prev,
            isDataReady: true,
            machines: { m1: createMachineFixture({ id: 'm1', active: true }) },
            sessions: { s1: createSessionFixture({ id: 's1', active: true }) },
        }));

        const subscribeSpy = vi.spyOn(storage, 'subscribe');
        let firstStreamStack: string | null = null;
        let streamingNow = false;
        const origHasWorking = sameFolderHelper.hasWorkingSessionInSameFolder;
        const sameFolderSpy = vi.spyOn(sameFolderHelper, 'hasWorkingSessionInSameFolder').mockImplementation((input) => {
            if (streamingNow && !firstStreamStack) {
                firstStreamStack = new Error('SAME_FOLDER_CALLED_DURING_STREAM').stack ?? '';
            }
            return origHasWorking(input);
        });

        const quickCreateRef = { current: null };
        const sameFolderRef = { current: null };
        const screen = await renderScreen(
            <>
                <ActionOperationRuntime />
                <SameFolderWorktreeHint
                    serverId="server-a"
                    machineId="m1"
                    path="/repo"
                    machineHomeDir="/home/u"
                    machinePlatform="linux"
                    snapshot={null}
                    checkoutCreationDraft={null}
                    quickCreateWorktreeRef={quickCreateRef}
                    sameFolderSelectedRef={sameFolderRef}
                />
            </>,
        );
        try {
            // Every storage.subscribe registered by ActionOperationRuntime & SameFolderWorktreeHint must be scoped!
            const unscopedSubscriptions = subscribeSpy.mock.calls.filter((args) => args.length < 2 || args[1] == null);
            expect(unscopedSubscriptions).toHaveLength(0);

            sameFolderSpy.mockClear();
            streamingNow = true;
            await act(async () => {
                for (let token = 1; token <= 20; token += 1) {
                    storage.setState((prev) => ({
                        ...prev,
                        sessionMessages: {
                            ...prev.sessionMessages,
                            s1: {
                                ...(prev.sessionMessages.s1 ?? {
                                    messages: [],
                                    messagesMap: {},
                                    reducerState: {} as any,
                                    isLoaded: true,
                                    messageIdsOldestFirst: [],
                                    messagesById: {},
                                    messagesVersion: 0,
                                }),
                                messagesVersion: token,
                            } as any,
                        },
                    }));
                }
            });

            expect(sameFolderSpy).toHaveBeenCalledTimes(0);
        } finally {
            await screen.unmount();
        }
    });

    it('enforces lazy cold-boot boundaries for DesktopDestinationWindow and PhoneDetailsStartSheet SessionDetailsPanel', () => {
        const appWindowWorkspaceSrc = readFileSync(
            resolvePath(__dirname, '../../desktop/window/AppWindowWorkspace.tsx'),
            'utf8',
        );
        const phoneDetailsStartSheetSrc = readFileSync(
            resolvePath(__dirname, './panes/details/PhoneDetailsStartSheet.tsx'),
            'utf8',
        );

        expect(appWindowWorkspaceSrc).not.toMatch(/import\s+\{[^}]*DesktopDestinationWindow[^}]*\}\s+from\s+['"]\.\/DesktopDestinationWindow['"]/);
        expect(appWindowWorkspaceSrc).toContain('retryableLazy');

        expect(phoneDetailsStartSheetSrc).not.toMatch(/import\s+\{[^}]*SessionDetailsPanel[^}]*\}\s+from\s+['"]@\/components\/sessions\/panes\/SessionDetailsPanelHost['"]/);
        expect(phoneDetailsStartSheetSrc).toContain('retryableLazy');
    });
});
