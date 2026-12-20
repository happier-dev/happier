/** @vitest-environment jsdom */
import * as React from 'react';
import { registerHooks } from 'node:module';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { installExpoGlassEffectRequireStub } from '@/dev/testkit/mocks/expoGlassEffect';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';

// Execute the installed SDK58 graph; only platform/native adapters are replaced.
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    vi.importActual('expo-router/build/react-navigation/native/index'));
vi.mock('expo-router/build/react-navigation/native-stack/index', async () =>
    vi.importActual('expo-router/build/react-navigation/native-stack/index'));
vi.mock('expo-router/build/react-navigation/elements/index', async () =>
    vi.importActual('expo-router/build/react-navigation/elements/index'));
vi.mock('expo-router/build/react-navigation/elements/MaskedView', async () =>
    vi.importActual('expo-router/build/react-navigation/elements/MaskedViewNative'));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

vi.mock('react-native-screens', async () => {
    const { createNativeScreensMock } = await import('@/dev/testkit/mocks/nativeScreens');
    return createNativeScreensMock();
});
// Exercise the iOS resolver without the device's JSI binding. The production
// Base64 owner and inventory decoding still run against real encoded bytes.
vi.mock('react-native-quick-base64', () => ({
    toByteArray: (value: string) => new Uint8Array(Buffer.from(value, 'base64')),
    fromByteArray: (value: Uint8Array, urlSafe?: boolean) => Buffer.from(value).toString(urlSafe ? 'base64url' : 'base64'),
}));
// Expose the native scene to the installed SDK's CommonJS module edge.
const expoNativeSceneResolver = registerHooks({
    resolve(specifier, context, next) {
        const parent = context.parentURL ?? '';
        if (parent.includes('/expo-router/build/react-navigation/native-stack/')) {
            if (specifier === '../views/NativeStackView' || specifier === './views/NativeStackView' || specifier === './FontProcessor') {
                return next(specifier + '.native.js', context);
            }
        }
        return next(specifier, context);
    },
});
const restoreExpoGlassEffect = installExpoGlassEffectRequireStub({ isAvailable: () => false });
afterAll(() => {
    restoreExpoGlassEffect();
    expoNativeSceneResolver.deregister();
});
await initializeArtifactInventoryDemandHarness();

describe('Sync native route Artifact inventory demand', () => {
    let fixture: Awaited<ReturnType<typeof createArtifactInventoryDemandHarness>>;
    beforeEach(async () => { fixture = await createArtifactInventoryDemandHarness(); });
    afterEach(async () => { await fixture?.dispose(); vi.restoreAllMocks(); });

    it('withdraws a retained native browser full read and recovery demand beneath a pushed detail, then refreshes once on return', async () => {
        const { ExpoRoot, Stack, useNavigation } = await import('expo-router');
        const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
        const { WorkspaceRouteEntry } = await import('@/components/appShell/workspace/createWorkspaceRouteEntry');
        const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
        const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const { useArtifactInventoryRead } = await import('@/components/artifacts/useArtifactInventoryRead');
        const { storage } = await import('./domains/state/storage');
        let navigation: import('expo-router/build/react-navigation/native-stack/index').NativeStackNavigationProp<{ browser: undefined; detail: undefined }>;
        const requestStarted = createDeferred<AbortSignal | null | undefined>(), release = createDeferred<void>();
        let browserMounts = 0, browserUnmounts = 0;
        const workspace: WorkspaceNavigationContextValue = {
            active: false, ownsRoute: false,
            state: createWorkspaceState({ id: 'browser', target: { kind: 'artifacts', params: {} }, pinned: false, preview: true }),
            canGoBack: false, canGoForward: false, openHref: () => true,
            activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        };
        function BrowserBody() {
            const loaded = storage(state => state.artifactsLoaded);
            useArtifactInventoryRead(!loaded, undefined, { includeProvenance: true });
            React.useEffect(() => { browserMounts += 1; return () => { browserUnmounts += 1; }; }, []);
            return React.createElement('ArtifactBrowser', { testID: 'native-artifact-browser' });
        }
        function BrowserRoute() {
            navigation = useNavigation<typeof navigation>();
            return <WorkspaceRouteEntry Body={BrowserBody} />;
        }
        function DetailRoute() { return React.createElement('ArtifactDetail'); }
        fixture.holdList = signal => { requestStarted.resolve(signal); return release.promise; };
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const context = getMockContext({
                _layout: () => <Stack screenOptions={{ headerShown: false }} />,
                browser: BrowserRoute,
                detail: DetailRoute,
            });
            screen = await renderScreen(<WorkspaceNavigationProvider value={workspace}>
                <ExpoRoot context={context} location={new URL('http://localhost/browser')} />
            </WorkspaceNavigationProvider>);
            try {
                // Flush native scene admission before waiting on its deliberately held HTTP read.
                expect(screen.findByTestId('native-artifact-browser')).not.toBeNull();
                expect(storage.getState().settingsScope).not.toBeNull();
                await vi.waitFor(async () => {
                    await act(async () => {});
                    expect(fixture.pages).toEqual([{ kinds: null, headers: 500 }]);
                });
                const requestSignal = await requestStarted.promise;
                await act(async () => { navigation!.navigate('detail'); });
                expect(navigation!.getState().routes).toHaveLength(2);
                expect(screen.findAllByType('ScreenStackItem').map(scene => scene.props['aria-hidden'])).toEqual([true, false]);
                expect(screen.findByTestId('native-artifact-browser')).not.toBeNull();
                expect(browserMounts).toBe(1);
                expect(browserUnmounts).toBe(0);
                expect(requestSignal?.aborted).toBe(true);
            } finally { fixture.holdList = null; release.resolve(); }
            await fixture.settleInventory();
            expect(storage.getState().artifactsLoaded).toBe(false);
            expect(fixture.pages).toEqual([{ kinds: null, headers: 500 }]);
            fixture.pages.length = 0;
            await fixture.recoverSnapshot();
            expect(fixture.pages).toEqual([]);
            await act(async () => { navigation!.goBack(); });
            await vi.waitFor(() => expect(storage.getState().artifactsLoaded).toBe(true));
            expect(fixture.pages).toHaveLength(8);
            expect(fixture.pages.reduce((count, page) => count + page.headers, 0)).toBe(fixture.inventory.length);
            expect(browserMounts).toBe(1);
            expect(browserUnmounts).toBe(0);
        } finally {
            fixture.holdList = null;
            release.resolve();
            await screen?.unmount();
        }
    }, 120_000);
});
