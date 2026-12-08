import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { primeServerFeaturesForTests } from '@/hooks/server/serverFeaturesTestUtils';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';

import { getStyleValue, installSessionRouteCommonModuleMocks } from './sessionRouteTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerBackSpy = vi.fn();
const routerPushSpy = vi.fn();
const routerReplaceSpy = vi.fn();
let mockSessionId = 'session-1';
let mockServerId: string | undefined;
let isFocused = true;
let canGoBack = true;
let resolvedTerminalServerId: string;
let terminalDockLocation = 'sidebar';
let deviceType: 'phone' | 'tablet' | 'desktop' = 'desktop';
let mobileWorkspaceExperience: 'classic' | 'cockpit' = 'classic';
let safeAreaInsets = { top: 47, right: 0, bottom: 34, left: 0 };
let hydrateState: 'available' | 'loading' | 'missing' = 'available';

const openRightSpy = vi.fn();
const closeRightSpy = vi.fn();
const setRightTabSpy = vi.fn();
const ensureSessionVisibleSpy = vi.fn((_sessionId: string) => Promise.resolve());
const hydrateSpy = vi.fn((sessionId: string, _tag: string, options?: { serverId?: string }) => {
    ensureSessionVisibleSpy(sessionId);
    if (hydrateState === 'available') {
        return { kind: 'available', sessionId, serverId: options?.serverId };
    }
    if (hydrateState === 'missing') {
        return { kind: 'missing', sessionId, serverId: options?.serverId, cause: 'not_found' };
    }
    return { kind: 'loading', sessionId, serverId: options?.serverId, reason: 'cold' };
});

let scopeState: any = {
    right: { isOpen: false, activeTabId: null, tabState: {} },
    details: null,
};

vi.mock('@react-navigation/native', () => ({
    useIsFocused: () => isFocused,
}));

installSessionRouteCommonModuleMocks({
    safeAreaInsets: () => safeAreaInsets,
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            ActivityIndicator: 'ActivityIndicator',
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const routerMock = createExpoRouterMock({
            router: {
                back: routerBackSpy,
                push: routerPushSpy,
                replace: routerReplaceSpy,
                setParams: vi.fn(),
            },
        });

        return {
            ...routerMock.module,
            useLocalSearchParams: () => ({ id: mockSessionId, serverId: mockServerId }),
            useGlobalSearchParams: () => ({ id: mockSessionId, serverId: mockServerId }),
            useNavigation: () => ({ canGoBack: () => canGoBack }),
        };
    },
    storageModule: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                // Narrow boundary fixture: this route only reads cockpit and embedded-terminal dock settings.
                useSetting: ((key: string) => {
                    if (key === 'mobileWorkspaceExperienceV1') return mobileWorkspaceExperience;
                    return null;
                }) as any,
                useSettingMutable: ((key: string) => [
                    key === 'mobileWorkspaceExperienceV1' ? mobileWorkspaceExperience : null,
                    vi.fn(),
                ]) as any,
                useLocalSetting: ((key: string) => {
                    if (key === 'embeddedTerminalDockLocation') return terminalDockLocation;
                    if (key === 'sessionLastMobileSurfaceBySessionId') return {};
                    return null;
                }) as any,
            },
        });
    },
});

vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
    useAppPaneScope: () => ({
        scopeId: `session:${mockSessionId}`,
        scopeState,
        openRight: openRightSpy,
        closeRight: closeRightSpy,
        setRightTab: setRightTabSpy,
        setRightTabState: vi.fn(),
        openDetailsTab: vi.fn(),
        setDetailsTabState: vi.fn(),
        pinDetailsTab: vi.fn(),
        closeDetails: vi.fn(),
        closeDetailsTab: vi.fn(),
        setActiveDetailsTab: vi.fn(),
    }),
}));

vi.mock('@/components/sessions/panes/SessionRightPanel', () => ({
    SessionRightPanel: (props: any) => React.createElement('SessionRightPanel', props),
}));

vi.mock('@/components/workspaceCockpit/session/SessionCockpitShell', () => ({
    SessionCockpitShell: (props: any) => React.createElement('SessionCockpitShell', props),
}));

vi.mock('@/hooks/session/useHydrateSessionForRoute', () => ({
    useHydrateSessionForRoute: (sessionId: string, tag: string, options?: { serverId?: string }) => {
        return hydrateSpy(sessionId, tag, options);
    },
}));

vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => deviceType,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
    usePreferredServerIdForSession: () => resolvedTerminalServerId,
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        ensureSessionVisibleForMessageRoute: (sessionId: string) => ensureSessionVisibleSpy(sessionId),
    },
}));

let SessionTerminalRouteScreen: React.ComponentType<any>;

describe('/session/[id]/terminal', () => {
    let enabledTerminalServerId: string;
    let disabledTerminalServerId: string;

    beforeAll(async () => {
        SessionTerminalRouteScreen = (await import('@/app/(app)/session/[id]/terminal')).default;
    }, 60_000);

    beforeEach(async () => {
        mockSessionId = 'session-1';
        mockServerId = undefined;
        isFocused = true;
        canGoBack = true;
        enabledTerminalServerId = await primeServerFeaturesForTests('https://terminal-enabled.test', { terminalEmbeddedPtyEnabled: true });
        disabledTerminalServerId = await primeServerFeaturesForTests('https://terminal-disabled.test');
        resolvedTerminalServerId = enabledTerminalServerId;
        terminalDockLocation = 'sidebar';
        deviceType = 'desktop';
        mobileWorkspaceExperience = 'classic';
        hydrateState = 'available';
        safeAreaInsets = { top: 47, right: 0, bottom: 34, left: 0 };
        scopeState = {
            right: { isOpen: false, activeTabId: null, tabState: {} },
            details: null,
        };
        openRightSpy.mockClear();
        closeRightSpy.mockClear();
        setRightTabSpy.mockClear();
        routerBackSpy.mockClear();
        routerPushSpy.mockClear();
        routerReplaceSpy.mockClear();
        ensureSessionVisibleSpy.mockClear();
        hydrateSpy.mockClear();
        vi.clearAllMocks();
    });

    afterEach(() => {
        standardCleanup();
        resetServerFeaturesClientForTests();
        vi.unstubAllGlobals();
    });

    async function renderRouteScreen() {
        return renderScreen(<SessionTerminalRouteScreen />);
    }

    it('keeps the fullscreen terminal surface inside the vertical safe area', async () => {
        const screen = await renderRouteScreen();
        const surface = screen.findByTestId('session-terminal-screen');
        if (!surface) throw new Error('Expected session terminal screen surface to render');

        expect(getStyleValue(surface.props.style, 'paddingTop')).toBe(47);
        expect(getStyleValue(surface.props.style, 'paddingBottom')).toBe(34);
    });

    it('opens the right pane with the terminal tab selected', async () => {
        const screen = await renderRouteScreen();

        const panel = screen.findByType('SessionRightPanel' as any);
        expect(panel.props.sessionId).toBe('session-1');
        expect(panel.props.scopeId).toBe('session:session-1');
        expect(panel.props.presentation).toBe('screen');
        expect(openRightSpy).toHaveBeenCalledWith({ tabId: 'terminal' });
        expect(setRightTabSpy).toHaveBeenCalledWith('terminal');
    });

    it('renders the session cockpit shell on phone in cockpit mode', async () => {
        deviceType = 'phone';
        mobileWorkspaceExperience = 'cockpit';

        const screen = await renderRouteScreen();

        const cockpit = screen.findByType('SessionCockpitShell' as any);
        expect(cockpit.props.sessionId).toBe('session-1');
        expect(cockpit.props.scopeId).toBe('session:session-1');
        expect(cockpit.props.surface).toBe('terminal');
        expect(cockpit.props.safeAreaPadding).toBe(false);
        expect(cockpit.props.terminalTabAvailable).toBe(true);
        const routeSurface = screen.findByTestId('session-cockpit-route-screen');
        expect(getStyleValue(routeSurface?.props.style, 'paddingTop')).toBe(0);
        expect(getStyleValue(routeSurface?.props.style, 'paddingBottom')).toBe(34);
        expect(screen.findAllByType('SessionRightPanel' as any)).toHaveLength(0);
    });

    it('re-targets the pane to terminal when an existing non-terminal tab is already active', async () => {
        scopeState = {
            right: { isOpen: true, activeTabId: 'files', tabState: {} },
            details: null,
        };

        await renderRouteScreen();

        expect(openRightSpy).toHaveBeenCalledWith({ tabId: 'terminal' });
        expect(setRightTabSpy).toHaveBeenCalledWith('terminal');
    });

    it('hydrates the session for deep links by requesting session visibility', async () => {
        mockServerId = enabledTerminalServerId;
        await renderRouteScreen();

        expect(ensureSessionVisibleSpy).toHaveBeenCalledWith('session-1');
        expect(hydrateSpy).toHaveBeenCalledWith(
            'session-1',
            'SessionTerminalRoute.ensureSessionVisible',
            { serverId: enabledTerminalServerId },
        );
    });

    it('keeps loading routes in progress instead of showing the unavailable fallback', async () => {
        hydrateState = 'loading';

        const screen = await renderRouteScreen();

        expect(screen.findAllByTestId('session-invalid-link')).toHaveLength(0);
        expect(openRightSpy).not.toHaveBeenCalled();
        expect(setRightTabSpy).not.toHaveBeenCalled();
    });

    it('renders the unavailable fallback when route hydration resolves missing', async () => {
        hydrateState = 'missing';

        const screen = await renderRouteScreen();

        expect(screen.findByTestId('session-invalid-link')).toBeTruthy();
        expect(openRightSpy).not.toHaveBeenCalled();
        expect(setRightTabSpy).not.toHaveBeenCalled();
    });

    it('closes by navigating back and closing the right-pane state', async () => {
        const screen = await renderRouteScreen();

        const panel = screen.findByType('SessionRightPanel' as any);
        await act(async () => {
            panel.props.onRequestClose();
        });

        expect(closeRightSpy).toHaveBeenCalled();
        expect(routerBackSpy).toHaveBeenCalled();
    });

    it('falls back to the parent session route when there is no back stack', async () => {
        mockServerId = enabledTerminalServerId;
        canGoBack = false;

        const screen = await renderRouteScreen();

        const panel = screen.findByType('SessionRightPanel' as any);
        await act(async () => {
            panel.props.onRequestClose();
        });

        expect(routerBackSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).toHaveBeenCalledWith(`/session/session-1?serverId=${enabledTerminalServerId}`);
    });

    it('does not open the terminal pane when the route is unavailable and is redirecting away', async () => {
        resolvedTerminalServerId = disabledTerminalServerId;

        await renderRouteScreen();

        expect(openRightSpy).not.toHaveBeenCalled();
        expect(setRightTabSpy).not.toHaveBeenCalled();
    });

    it('keeps the terminal route available when the viewed session server supports embedded terminal', async () => {
        mockServerId = enabledTerminalServerId;

        await renderRouteScreen();

        expect(openRightSpy).toHaveBeenCalledWith({ tabId: 'terminal' });
        expect(setRightTabSpy).toHaveBeenCalledWith('terminal');
        expect(routerBackSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).not.toHaveBeenCalled();
    });

    it('uses the enabled route server when the preferred session server disables terminal', async () => {
        mockServerId = enabledTerminalServerId;
        resolvedTerminalServerId = disabledTerminalServerId;

        await renderRouteScreen();

        expect(openRightSpy).toHaveBeenCalledWith({ tabId: 'terminal' });
        expect(setRightTabSpy).toHaveBeenCalledWith('terminal');
        expect(routerReplaceSpy).not.toHaveBeenCalled();
    });

    it('pushes the details route again when the session id changes even if the details key is unchanged', async () => {
        mockServerId = enabledTerminalServerId;
        scopeState = {
            right: { isOpen: true, activeTabId: 'terminal', tabState: {} },
            details: {
                isOpen: true,
                activeTabKey: 'file:README.md',
                tabs: [
                    {
                        key: 'file:README.md',
                        kind: 'file',
                        resource: { path: 'README.md' },
                    },
                ],
            },
        };

        const screen = await renderRouteScreen();

        expect(routerPushSpy).toHaveBeenCalledTimes(1);
        expect(routerPushSpy).toHaveBeenLastCalledWith(`/session/session-1/details?serverId=${enabledTerminalServerId}&details=file&path=README.md&sourceSurface=terminal`);

        mockSessionId = 'session-2';

        await screen.update(<SessionTerminalRouteScreen />);

        expect(routerPushSpy).toHaveBeenCalledTimes(2);
        expect(routerPushSpy).toHaveBeenLastCalledWith(`/session/session-2/details?serverId=${enabledTerminalServerId}&details=file&path=README.md&sourceSurface=terminal`);
    });

    it('stays on the terminal route in cockpit mode when a details tab opens', async () => {
        deviceType = 'phone';
        mobileWorkspaceExperience = 'cockpit';
        scopeState = {
            right: { isOpen: true, activeTabId: 'terminal', tabState: {} },
            details: {
                isOpen: true,
                activeTabKey: 'file:README.md',
                tabs: [{ key: 'file:README.md', kind: 'file', resource: { path: 'README.md' } }],
            },
        };

        await renderRouteScreen();

        expect(routerPushSpy).not.toHaveBeenCalled();
    });
});
