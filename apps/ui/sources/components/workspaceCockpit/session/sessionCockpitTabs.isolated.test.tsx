// @vitest-environment jsdom
import * as React from 'react';
import type { NavigationProp } from '@react-navigation/native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage, usePersistSessionLastMobileSurface } from '@/sync/domains/state/storage';
import { sessionLastMobileSurfaceState } from '@/sync/domains/state/navigationUiState';
import { replacePersistentUiStateForTest } from '@/dev/testkit/harness/persistentUiState';
import { buildRealmQualifiedMobileSurfaceStorageKey } from '@/sync/domains/settings/mobileSurfacePersistence';
import { getActiveServerId, removeServerProfile, setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));
vi.unmock('@react-navigation/native');
// The native tab view is the platform boundary. The owner router, descriptors,
// standalone navigation contexts and Expo's root navigation stay real.
vi.mock('@react-navigation/bottom-tabs', () => ({
    BottomTabView: (props: Readonly<{
        state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => <>{props.descriptors[props.state.routes[props.state.index]!.key]!.render()}</>,
}));

const { ExpoRoot } = await import('expo-router/build/ExpoRoot');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { useNavigation: useRootNavigation } = await import('expo-router/build/react-navigation/native/index');
const { useNavigation: useCockpitNavigation, useTheme: useCockpitTheme } = await import('@react-navigation/native');
const { GlassMaterialRuntime } = await import('@/components/ui/glass/GlassMaterialRuntime');
const { GlassNavigationThemeProvider, useGlassNavigationTheme } = await import('@/components/ui/glass/GlassNavigationThemeProvider');
const { useSetGlassAtmosphereBehind } = await import('@/components/ui/glass/glassRuntimeEnvironment');
const { SessionCockpitNavigationTree } = await import('./SessionCockpitNavigationTree');
const { createSessionCockpitTabNavigator } = await import('./sessionCockpitTabs');
const { resolveSessionCockpitSurfaceFromNavigationState } = await import('./SessionCockpitTabNavigator');
const Tabs = createSessionCockpitTabNavigator<{ chat: undefined; browse: undefined }>();
const previousState = storage.getState();
const previousSelections = sessionLastMobileSurfaceState.readAll();
afterEach(async () => {
    await standardCleanup();
    storage.setState(previousState);
    replacePersistentUiStateForTest(sessionLastMobileSurfaceState, previousSelections);
});

it('keeps cockpit hooks, Back and persisted selection inside its standalone tree under an Expo root', async () => {
    // A Session's last surface is remembered only for the active Home's realm, so the Home is the active one.
    const restoreLocks = installBrowserStorageLockBoundary();
    const previousServerId = getActiveServerId();
    const home = await upsertServerProfile({ serverUrl: 'https://isolated-home.test', name: 'isolated-home' });
    await setActiveServerId(home.id);
    const scope = { serverId: home.id, accountId: 'isolated-account' };
    storage.setState({ profileScope: scope });
    replacePersistentUiStateForTest(sessionLastMobileSurfaceState, {});
    const selectionKey = buildRealmQualifiedMobileSurfaceStorageKey('session', scope, 'isolated-session')!;
    let cockpitNavigation: NavigationProp<{ chat: undefined; browse: undefined }> | undefined;
    let rootOutside: ReturnType<typeof useRootNavigation> | undefined;
    let rootInside: ReturnType<typeof useRootNavigation> | undefined;
    let cockpitStateType: string | undefined;
    let rootTheme: ReturnType<typeof useGlassNavigationTheme> | undefined;
    let cockpitTheme: ReturnType<typeof useCockpitTheme> | undefined;
    let setAtmosphereBehind: ReturnType<typeof useSetGlassAtmosphereBehind> | undefined;
    function Scene() {
        rootInside = useRootNavigation();
        cockpitTheme = useCockpitTheme();
        cockpitNavigation = useCockpitNavigation<NavigationProp<{ chat: undefined; browse: undefined }>>();
        cockpitStateType = cockpitNavigation.getState().type;
        return React.createElement('CockpitScene');
    }
    function Route() {
        rootOutside = useRootNavigation();
        rootTheme = useGlassNavigationTheme();
        setAtmosphereBehind = useSetGlassAtmosphereBehind();
        const persist = usePersistSessionLastMobileSurface();
        return <SessionCockpitNavigationTree onStateChange={state => {
            const surface = resolveSessionCockpitSurfaceFromNavigationState(state);
            if (surface) persist('isolated-session', surface, scope.serverId);
        }}>
            <Tabs.Navigator initialRouteName="chat" backBehavior="history" tabBar={() => null}>
                <Tabs.Screen name="chat" component={Scene} />
                <Tabs.Screen name="browse" component={Scene} />
            </Tabs.Navigator>
        </SessionCockpitNavigationTree>;
    }
    function AppRoute() {
        return <GlassMaterialRuntime><GlassNavigationThemeProvider><Route /></GlassNavigationThemeProvider></GlassMaterialRuntime>;
    }
    const context = getMockContext({ index: AppRoute });
    const screen = await renderScreen(<ExpoRoot context={context} location={new URL('http://localhost/')} />);
    try {
        expect(cockpitNavigation?.getState().routes[cockpitNavigation.getState().index]?.name).toBe('chat');
        expect(cockpitStateType).toBe('tab');
        expect(rootInside).toBe(rootOutside);
        // Expo Router 58 exposes its root route tree without a navigator type.
        if (typeof rootInside !== 'object' || rootInside === null || !('getState' in rootInside) || typeof rootInside.getState !== 'function') {
            throw new Error('Expected the root navigator state reader');
        }
        expect(rootInside.getState()).toMatchObject({ routes: [{ name: 'index' }] });
        expect(cockpitTheme).toBe(rootTheme);
        expect(rootTheme?.colors.background).not.toBe('transparent');
        await act(async () => { setAtmosphereBehind?.('wallpaper'); });
        expect(rootTheme?.colors.background).toBe('transparent');
        expect(cockpitTheme).toBe(rootTheme);
        await act(async () => { cockpitNavigation?.navigate('browse'); });
        expect(cockpitNavigation?.getState().routes[cockpitNavigation.getState().index]?.name).toBe('browse');
        expect(sessionLastMobileSurfaceState.read(selectionKey)).toBe('browse');
        await act(async () => { cockpitNavigation?.goBack(); });
        expect(cockpitNavigation?.getState().routes[cockpitNavigation.getState().index]?.name).toBe('chat');
        expect(sessionLastMobileSurfaceState.read(selectionKey)).toBe('chat');
        expect(rootInside).toBe(rootOutside);
    } finally {
        await screen.unmount();
        await setActiveServerId(previousServerId);
        await removeServerProfile(home.id);
        restoreLocks();
    }
});
