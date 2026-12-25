import { createRequire, Module } from 'node:module';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { vi } from 'vitest';
import type { Href, HrefObject } from 'expo-router';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { Slot } from 'expo-router/build/views/Navigator';
import { router } from 'expo-router/build/imperative-api';
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams';
import { usePathname } from 'expo-router/build/hooks/usePathname';
import { useIsFocused, useRoute } from 'expo-router/build/react-navigation/core/index';
import { renderScreen } from '../render/renderScreen';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('../mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));

// Expo's router loads these two on first use through Node's own loader, past Vitest's mocks: the DOM-component flag, whose
// entry only a bundler resolves by platform, and the URL opener, an OS boundary. Route parsing, reduction and history stay real.
const openedUrls: string[] = [];
const nodeRequire = createRequire(import.meta.url);
function provideToNodeLoader(specifier: string, exports: object): void {
    const filename = nodeRequire.resolve(specifier);
    nodeRequire.cache[filename] = Object.assign(new Module(filename), { filename, loaded: true, exports });
}
provideToNodeLoader('expo/dom', { IS_DOM: false });
provideToNodeLoader('expo-linking', { ...nodeRequire('expo-linking'), openURL: async (url: string) => { openedUrls.push(url); } });

type RuntimeHref = string | HrefObject;
type NavigationMethod = 'push' | 'navigate' | 'replace';
type RouteObservation = Readonly<{
    name: string;
    pathname: string;
    params: Readonly<Record<string, string | string[] | undefined>>;
}>;

/** Mount the installed router's real URL, route tree and navigation owner. */
export async function mountInstalledExpoRuntimeRouter(initialHref = '/') {
    openedUrls.length = 0;
    let observation: RouteObservation | undefined;
    function RouteProbe() {
        const route = useRoute();
        const pathname = usePathname();
        const params = useLocalSearchParams();
        if (useIsFocused()) observation = { name: route.name, pathname, params };
        return React.createElement('ExpoRouteProbe');
    }
    const context = getMockContext({
        _layout: () => React.createElement(Slot),
        index: RouteProbe,
        'settings/[section]': RouteProbe,
        'session/[id]': RouteProbe,
        '+not-found': RouteProbe,
    });
    window.history.replaceState(null, '', initialHref);
    await renderScreen(React.createElement(ExpoRoot, { context, location: new URL(window.location.href) }));
    return {
        async navigate(method: NavigationMethod, href: RuntimeHref) {
            // SDK runtime paths include values outside this app's generated route-membership type.
            await act(async () => { router[method](href as Href); });
        },
        get route() {
            if (!observation) throw new Error('Installed Expo route has not rendered');
            return observation;
        },
        get href() { return `${window.location.pathname}${window.location.search}${window.location.hash}`; },
        get canGoBack() { return router.canGoBack(); },
        openedUrls,
    };
}
