import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveHref } from 'expo-router/build/link/href';
import { flushHookEffects, invokeTestInstanceHandler, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries,
    prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';

const route = { href: '/', params: {} as Record<string, string>, replace: vi.fn(), back: vi.fn() };
const routeListeners = new Set<() => void>();
let resetRouteParams = () => {};
function isRouteHref(value: unknown): value is Parameters<typeof resolveHref>[0] {
    return typeof value === 'string' || (typeof value === 'object' && value !== null
        && 'pathname' in value && typeof value.pathname === 'string');
}

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installSessionFilesViewBoundaries();
vi.doMock('expo-router', async () => {
    const mock = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: () => new URL(React.useSyncExternalStore(listener => {
            routeListeners.add(listener);
            return () => routeListeners.delete(listener);
        }, () => route.href), 'https://happier.test').pathname,
        params: () => route.params,
        router: {
            replace: (href: unknown) => {
                if (!isRouteHref(href)) throw new Error('Expected an Expo string or structured href');
                route.href = resolveHref(href);
                if (typeof window !== 'undefined' && new URL(route.href, window.location.href).href !== window.location.href) {
                    window.history.replaceState(window.history.state, '', route.href);
                }
                route.params = { id: 's1', ...Object.fromEntries(new URL(route.href, 'https://happier.test').searchParams) };
                // Replacing an Expo route replaces its params; setParams overlays
                // from the departing route must not survive in this boundary.
                resetRouteParams();
                route.replace(href);
                for (const listener of routeListeners) listener();
            },
            canGoBack: () => true,
            back: route.back,
        },
    });
    resetRouteParams = () => { mock.resetParams(); };
    return mock.module;
});
vi.doMock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
    { platformOS: 'ios' }, { useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
        Dimensions: { get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }) } },
));
vi.mock('@react-navigation/native', async importOriginal => {
    const navigation = await importOriginal<typeof import('@react-navigation/native')>();
    return { ...navigation, NavigationContainer: ({ theme, children, onStateChange }:
        React.ComponentProps<typeof navigation.NavigationContainer>) => (
        <navigation.BaseNavigationContainer theme={theme ?? navigation.DefaultTheme} onStateChange={onStateChange}>
            {children}
        </navigation.BaseNavigationContainer>
    ) };
});
vi.mock('@react-navigation/bottom-tabs', () => ({
    BottomTabView: ({ state, descriptors, navigation, tabBar }: Readonly<{
        state: { index: number; routes: readonly { key: string }[] };
        descriptors: Readonly<Record<string, { render: () => React.ReactNode }>>;
        navigation: unknown;
        tabBar: (props: object) => React.ReactNode;
    }>) => <>{descriptors[state.routes[state.index].key].render()}{tabBar({ state, descriptors, navigation })}</>,
}));


await prepareSessionFilesViewTestkit();
await import('./SessionCockpitShell');

it.each(['clean', 'file', 'retained'] as const)('returns from phone Files through Chat to the list that opened the Session (%s)', async (entry) => {
    const { Platform } = await import('react-native');
    const platform = Platform.OS;
    Object.assign(Platform, { OS: 'web' });
    onTestFinished(() => { Object.assign(Platform, { OS: platform }); });

    const { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } = await import('@/text');
    const previousLanguage = getPreferredLanguage();
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    onTestFinished(() => { setPreferredLanguageFromSettings(previousLanguage); });

    const rootPath = '/tmp/repo';
    const snapshot = fileViewSnapshot({ rootPath, ...(entry === 'clean' ? {} : { entries: [{
        path: 'README.md', kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified',
        hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 1, isBinary: false },
    }] }) });
    const fixture = await createSessionFilesViewFixture({
        serverUrl: 'https://phone-intents.test',
        serverIdentityId: 'srv_phone_intents',
        rootPath,
        rpc: request => {
            if (request.method === RPC_METHODS.LIST_DIRECTORY) {
                return { success: true, truncated: false, entries: [{ name: 'README.md', type: 'file' }] };
            }
            if (request.method === 'scm.status.snapshot') return { success: true, snapshot };
            return { success: true, exists: true, kind: 'file', sizeBytes: 16 };
        },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); resetRouteParams(); });
    fixture.setSnapshot(snapshot);
    fixture.storage.getState().applySettingsLocal({ mobileWorkspaceExperienceV1: 'cockpit' });
    fixture.storage.setState({ isDataReady: true });

    const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
    const browser = await installBrowserRuntimeForTests({ url: 'https://happier.test/' });
    onTestFinished(() => browser.restore());

    const { WorkspaceShell } = await import('@/components/appShell/workspace/WorkspaceShell');
    const { registerWorkspaceRouteContext } = await import('@/components/appShell/workspace/workspaceRouteContext');
    registerWorkspaceRouteContext(key => {
        if (key === './(app)/index.tsx') return { WorkspaceRouteBody: () => null };
        throw new Error(`Unexpected workspace route: ${key}`);
    });
    const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
    const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const { SessionCockpitChromeRegistryProvider } = await import('./SessionCockpitChromeRegistry');
    const { MobileBottomChromeHost } = await import('@/components/navigation/mobile/chrome/MobileBottomChromeHost');
    const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
    const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
        externalSessions: false, inbox: false, workflows: false, friends: false,
    } });
    let workspace!: WorkspaceNavigationContextValue;
    const screen = await fixture.render(
        <InboxSummaryProvider><MainAppTabStateProvider><SessionCockpitChromeRegistryProvider>
            <WorkspaceProvider enabled={false} phone catalog={catalog}>{navigation => {
                workspace = navigation;
                return <>
                    <WorkspaceShell catalog={catalog} />
                    <MobileBottomChromeHost />
                </>;
            }}</WorkspaceProvider>
        </SessionCockpitChromeRegistryProvider></MainAppTabStateProvider></InboxSummaryProvider>,
    );
    const settle = async () => {
        await act(async () => {
            for (const host of screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')) {
                invokeTestInstanceHandler(host, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } });
            }
        });
        await flushHookEffects({ cycles: 20 });
    };

    await settle();
    const params = new URLSearchParams({ serverId: fixture.home.id });
    await act(async () => { workspace.openHref(`/session/s1?${params}`); });
    await settle();
    expect(screen.findHostByTestId('session-cockpit-scene:chat')).not.toBeNull();

    await screen.pressByTestIdAsync('session-cockpit-tab-browse');
    await settle();
    await vi.waitFor(() => expect(screen.findHostByTestId('repository-tree-row-README.md')).not.toBeNull());

    if (entry !== 'clean') {
        await screen.pressByTestIdAsync('repository-tree-row-README.md');
        await settle();
        const fileUrl = new URL(window.location.href);
        expect(fileUrl.pathname).toBe('/session/s1/details');
        expect(fileUrl.searchParams.get('path')).toBe('README.md');
        await vi.waitFor(() => expect(screen.findHostByTestId('file-details-header')).not.toBeNull());

        if (entry === 'retained') {
            const fileTabId = workspace.state.groups[workspace.state.focusedGroupId].activeTabId;
            expect(workspace.state.tabs[fileTabId]?.target).toMatchObject({
                kind: 'sessionDetails', params: { path: 'README.md' },
            });
            await act(async () => { workspace.openHref('/', { section: true, mode: 'newTab' }); });
            await settle();
            expect(window.location.pathname).toBe('/');
            await act(async () => { workspace.openHref(`/session/s1?${params}`); });
            await settle();
            expect(workspace.state.tabs[fileTabId]?.target).toMatchObject({
                kind: 'sessionDetails', params: { path: 'README.md' },
            });
            await screen.pressByTestIdAsync('session-cockpit-tab-browse');
            await settle();
        } else {
            await screen.pressByTestIdAsync('session-header-back');
            await settle();
        }
        expect(window.location.pathname).toBe('/session/s1');
        expect(new URL(window.location.href).searchParams.get('mobileSurface')).toBe('browse');
        expect(screen.findHostByTestId('repository-tree-row-README.md')).not.toBeNull();
    }

    await screen.pressByTestIdAsync('session-header-back');
    await settle();
    expect(screen.findHostByTestId('session-cockpit-scene:chat')).not.toBeNull();

    const surfaceAfterFirstBack = new URL(window.location.href).searchParams.get('mobileSurface');

    await screen.pressByTestIdAsync('session-header-back');
    await settle();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(surfaceAfterFirstBack).toBe('chat');
    expect(route.back).not.toHaveBeenCalled();
});
