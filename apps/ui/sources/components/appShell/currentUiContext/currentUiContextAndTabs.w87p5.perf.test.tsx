import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { CurrentRouteLocationProvider, type CurrentRouteLocation } from '@/components/appShell/workspace/currentRouteLocation';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createWorkspaceState, reduceWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { storage } from '@/sync/domains/state/storageStore';
import type { CurrentUiContextReader } from './CurrentUiContextProvider';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const capturedTabStripProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'web', select: (options: Record<string, unknown>) => options.web ?? options.default },
    Dimensions: { get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/utils/runtime/useHostActivelyViewed', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/runtime/useHostActivelyViewed')>()),
    readHostActivelyViewed: () => true,
    subscribeToHostActivelyViewed: () => () => {},
    useHostActivelyViewed: () => true,
}));
vi.mock('@/components/ui/navigation/DocumentTabStrip', () => ({
    DocumentTabStrip: (props: Record<string, unknown>) => {
        capturedTabStripProps.push(props);
        return null;
    },
}));

const { CurrentUiContextProvider, useOptionalCurrentUiContextReader } = await import('./CurrentUiContextProvider');
const { PhoneOpenTabsRail } = await import('@/components/appShell/workspace/PhoneOpenTabsRail');

const previousScope = storage.getState().profileScope;

afterEach(async () => {
    capturedTabStripProps.length = 0;
    storage.setState({ profileScope: previousScope });
    await standardCleanup();
});

describe('W87-P5 W8a & W9a: CurrentUiContextProvider & PhoneOpenTabsRail', () => {
    it('W8a: CurrentUiContextProvider skips notifying reader subscribers when composed snapshot & location are unchanged', async () => {
        let setRoute!: (next: CurrentRouteLocation) => void;
        let reader: CurrentUiContextReader | null = null;
        let notifications = 0;

        function Probe() {
            reader = useOptionalCurrentUiContextReader();
            return null;
        }

        function Host() {
            const [route, updateRoute] = React.useState<CurrentRouteLocation>({
                pathname: '/workflows',
                params: {},
            });
            setRoute = updateRoute;
            return (
                <CurrentRouteLocationProvider value={route}>
                    <AppPaneProvider>
                        <MainAppTabStateProvider>
                            <PluginSurfaceFocusEligibilityProvider active>
                                <CurrentUiContextProvider>
                                    <Probe />
                                </CurrentUiContextProvider>
                            </PluginSurfaceFocusEligibilityProvider>
                        </MainAppTabStateProvider>
                    </AppPaneProvider>
                </CurrentRouteLocationProvider>
            );
        }

        const screen = await renderScreen(<Host />);
        expect(reader).not.toBeNull();
        const initialSnapshot = reader!.readCurrentUiContext();
        const unsubscribe = reader!.subscribe(() => { notifications += 1; });

        // Mutate unrelated voice settings fields (recreates voiceSettings & recomposes identical snapshot!)
        const prevSettings = storage.getState().settings;
        for (let i = 0; i < 6; i += 1) {
            await act(async () => {
                storage.setState({
                    settings: {
                        ...storage.getState().settings,
                        voice: {
                            ...storage.getState().settings.voice,
                            assistantLanguage: i % 2 === 0 ? 'en' : 'fr',
                        } as never,
                    },
                });
            });
        }
        storage.setState({ settings: prevSettings });

        expect(notifications).toBe(0);
        expect(reader!.readCurrentUiContext()).toBe(initialSnapshot);

        // Real route change MUST notify immediately
        await act(async () => {
            setRoute({
                pathname: '/boards',
                params: {},
            });
        });
        expect(notifications).toBe(1);
        unsubscribe();
        await screen.unmount();
    });

    it('W9a: PhoneOpenTabsRail retains entityDragSource identity across unrelated activeTabId switches', async () => {
        storage.setState({ profileScope: { serverId: 'home-a', accountId: 'account-a' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
        let state = createWorkspaceState({
            id: 'tab-1', target: { kind: 'session', params: { id: 's1', serverId: 'home-a' } }, pinned: false, preview: false,
        });
        state = reduceWorkspaceState(state, {
            type: 'openTab',
            groupId: state.focusedGroupId,
            tab: { id: 'tab-2', target: { kind: 'workflows', params: {} }, pinned: false, preview: false },
        });

        let setWorkspaceState!: React.Dispatch<React.SetStateAction<typeof state>>;
        function Host() {
            const [wsState, setWsState] = React.useState(state);
            setWorkspaceState = setWsState;
            const value = React.useMemo<WorkspaceNavigationContextValue>(() => ({
                active: false,
                state: wsState,
                catalog,
                phone: { catalog, onTab: true, activateTab: () => {}, closeTab: () => {}, openHref: () => true },
                canGoBack: false,
                canGoForward: false,
                openHref: () => false,
                activateTab: () => {},
                closeTab: () => {},
                closeTabs: () => {},
                dispatch: () => {},
                navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
                registerBackStep: () => () => {},
                back: () => {},
                forward: () => {},
            }), [wsState]);
            return (
                <WorkspaceNavigationProvider value={value}>
                    <PhoneOpenTabsRail />
                </WorkspaceNavigationProvider>
            );
        }

        const screen = await renderScreen(<Host />);
        expect(capturedTabStripProps.length).toBeGreaterThanOrEqual(1);
        const firstDragSource = capturedTabStripProps[capturedTabStripProps.length - 1]?.entityDragSource;
        expect(firstDragSource).toBeTruthy();

        await act(async () => {
            setWorkspaceState(prev => reduceWorkspaceState(prev, { type: 'activateTab', groupId: state.focusedGroupId, tabId: 'tab-1' }));
        });
        const secondDragSource = capturedTabStripProps[capturedTabStripProps.length - 1]?.entityDragSource;
        // Must retain exact object identity across active tab switches!
        expect(secondDragSource).toBe(firstDragSource);
        await screen.unmount();
    });
});
