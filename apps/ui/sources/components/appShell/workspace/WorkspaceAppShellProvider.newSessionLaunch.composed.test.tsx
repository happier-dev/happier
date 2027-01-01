/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, expect, it, vi } from 'vitest';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import {
    createAccountEncryptionCurrentnessFixtureForCredentials,
    createE2eeAccountScopedStorageFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import {
    configureConnectedServerSocketBoundary,
    restoreServerAccountForTest,
    setSocketInitialCurrentnessBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const keyDigestBoundary = vi.hoisted(() => ({
    pause: null as ((identity: string) => Promise<void> | undefined) | null,
}));
vi.mock('@/platform/digest', async importOriginal => {
    const real = await importOriginal<typeof import('@/platform/digest')>();
    return {
        ...real,
        async digest(algorithm: Parameters<typeof real.digest>[0], data: Uint8Array) {
            await keyDigestBoundary.pause?.(new TextDecoder().decode(data));
            return real.digest(algorithm, data);
        },
    };
});

const route = vi.hoisted(() => ({ href: '/new', listeners: new Set<() => void>() }));
installTokenStorageWebPlatformMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }) },
    useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const subscribePathname = (listener: () => void) => {
    route.listeners.add(listener);
    return () => { route.listeners.delete(listener); };
};
const readHref = () => route.href;
const useHref = () => React.useSyncExternalStore(subscribePathname, readHref, readHref);
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        segments: () => ['(app)', ...window.location.pathname.split('/').filter(Boolean)],
        router: {
            canGoBack: () => false,
            replace: href => {
                if (typeof href === 'string') setHref(href);
            },
        },
    }).module,
    Redirect: ({ href }: { href: string }) => {
        React.useEffect(() => setHref(href), [href]);
        return null;
    },
    usePathname: () => useHref().split(/[?#]/, 1)[0]!,
    useGlobalSearchParams: () => {
        const href = useHref();
        return React.useMemo(() => Object.fromEntries(new URL(href, window.location.origin).searchParams), [href]);
    },
}));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown is outside composer launch'); },
}));

vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(prefers-reduced-motion: reduce)',
    addEventListener() {}, removeEventListener() {},
}));
const portals = installReactDomPortalBoundaryForTests();
afterAll(() => { portals.restore(); vi.unstubAllGlobals(); });

await import('fake-indexeddb/auto');
await initializeRealAppRuntimeForTests();
const { AuthProvider, getCurrentAuth, useAuth } = await import('@/auth/context/AuthContext');
const { resetLaunchCurtainForTests, whenLaunchUsable } = await import('@/boot/launchCurtain');
type AppBootReadyState = import('@/boot/runAppBootSequence').AppBootReadyState;
const { runAppBootSequence } = await import('@/boot/runAppBootSequence');
const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { prepareWarmCacheStorage } = await import('@/sync/domains/state/warmCachePersistence');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { preloadTranslations } = await import('@/text/i18n');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { storage } = await import('@/sync/domains/state/storage');
const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
const { LaunchCurtain } = await import('./AppLaunchState');
const { RootLayoutRedirectGate } = await import('@/components/navigation/root/RootLayoutRedirectGate');
const { NewSessionShellHostProvider } = await import('@/components/sessions/new/navigation/newSessionEntry');
const { AppPaneModalProvider } = await import('@/components/appShell/providers/AppPaneModalProvider');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { CurrentUiContextProvider } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
const { NewSessionDockedHost } = await import('@/components/sessions/new/components/NewSessionDockedHost');
const { default: NewSessionRoute } = await import('@/app/(app)/new/index');

function PrivateRoute() {
    const pathname = useHref().split(/[?#]/, 1)[0];
    return useAuth().isAuthenticated && pathname === '/new' ? <NewSessionRoute /> : null;
}

function setHref(href: string) {
    route.href = href;
    window.history.replaceState(null, '', href);
    for (const listener of route.listeners) listener();
}

it.each([
    ['fresh browser', false, false, false],
    ['saved settings', true, false, false],
    ['sign-in', false, true, false],
    ['failed settings request', false, false, true],
    ['held key configuration on cold restore', false, false, false, true],
    ['held key configuration with older saved settings', true, false, false, true],
    ['held key configuration after sign-in', false, true, false, true],
] as const)('opens /new after %s', async (entry, warm, signIn, failSettings, holdKey = false) => {
    const initialHref = window.location.href;
    const launch = startTestLaunchCurtain();
    storage.setState(storage.getInitialState(), true);
    setHref('/new');
    const accountId = entry.replaceAll(' ', '-');
    const credentials = {
        token: createAccountTokenForTests(accountId),
        ...(!holdKey ? { secret: Buffer.alloc(32, 7).toString('base64url') } : {}),
    };
    const mode = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    const keyHeld = createDeferred<void>();
    const releaseKey = createDeferred<void>();
    const settingsRead = createDeferred<void>();
    const requestedSettings = vi.fn();
    const settingsAnswer = createDeferred<Response>();
    const saved = settingsParse({ analyticsOptOut: true });
    const incoming = { analyticsOptOut: false };
    const settingsContent = (() => {
        if (holdKey) return { t: 'plain', v: incoming };
        const { material, writePolicy } = createE2eeAccountScopedStorageFixture(credentials);
        return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy, material, kind: 'account_settings', payload: incoming,
            randomBytes: length => new Uint8Array(length).fill(42),
        }) };
    })();
    setSocketInitialCurrentnessBoundary((_server, token) => token === credentials.token ? mode : null);
    const home = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`,
        accountId, credentials, activation: 'deferred',
        ...(signIn ? { credentialsFromStorage: true } : {}),
        configureSocket: configureConnectedServerSocketBoundary,
        prepareHome: async ({ id }) => {
            if (warm) saveAccountSettings({ serverId: id, accountId }, saved, 4);
            if (holdKey) {
                const expectedIdentity = [id, accountId].join('\u0000');
                keyDigestBoundary.pause = identity => {
                    if (identity !== expectedIdentity) return;
                    keyHeld.resolve();
                    return releaseKey.promise;
                };
            }
        },
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: mode.mode, updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(mode);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/account/settings') {
                requestedSettings();
                settingsRead.resolve();
                if (failSettings) return new Response(null, { status: 500 });
                return (await settingsAnswer.promise).clone();
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    let bootCredentials: AppBootReadyState['credentials'] = null;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await runAppBootSequence({
            loadFonts: async () => {},
            sodiumReady: import('@/encryption/libsodium.lib').then(module => module.default.ready),
            resolveCredentials: receivePrepared => resolveBootCredentials('web', undefined, receivePrepared),
            prepareWarmCache: prepareWarmCacheStorage,
            prepareSessionDrafts: prepareSessionDraftPersistenceStorage,
            prepareTranslations: preloadTranslations,
            restoreSync: restoreConnectionToActiveServer,
            onReady: state => { bootCredentials = state.credentials; },
        });
        expect(Boolean(bootCredentials)).toBe(!signIn);
        const rendered = screen = await renderScreen(<>
            <AuthProvider initialCredentials={bootCredentials}>
                <AppShellPluginUiProjectionProvider>
                    <AppPaneModalProvider>
                        <WorkspaceAppShellProvider>
                            <NewSessionShellHostProvider>
                                <MainAppTabStateProvider><CurrentUiContextProvider>
                                    <CommandPaletteProvider>
                                        <NewSessionDockedHost enabled>
                                            <RootLayoutRedirectGate><PrivateRoute /></RootLayoutRedirectGate>
                                        </NewSessionDockedHost>
                                    </CommandPaletteProvider>
                                </CurrentUiContextProvider></MainAppTabStateProvider>
                            </NewSessionShellHostProvider>
                        </WorkspaceAppShellProvider>
                    </AppPaneModalProvider>
                </AppShellPluginUiProjectionProvider>
            </AuthProvider>
            <LaunchCurtain />
        </>);
        launch.releaseShell();
        const input = () => rendered.findAllByTestId('new-session-composer-input')
            .find(node => typeof node.props.onChangeText === 'function' && typeof node.props.value === 'string');
        if (signIn) {
            await whenLaunchUsable();
            expect(window.location.pathname).toBe('/');
            expect(input()).toBeUndefined();
            await act(async () => {
                expect(await getCurrentAuth()?.loginWithCredentials(credentials)).toEqual({ kind: 'completed' });
            });
        }
        await vi.waitFor(() => {
            expect(storage.getState().profileScope?.accountId).toBe(accountId);
        });
        if (holdKey) {
            await keyHeld.promise;
            expect(storage.getState().settingsScope?.accountId).toBe(accountId);
            expect(storage.getState().settingsVersion).toBe(warm ? 4 : null);
            expect(captureActiveServerAccountScopeLifetime()).toBeNull();
            expect(requestedSettings).not.toHaveBeenCalled();
            expect(input()).toBeUndefined();
            expect(rendered.findHostByTestId('new-session-composer-send')).toBeNull();
            await act(async () => releaseKey.resolve());
        }
        await settingsRead.promise;
        // The Home has received the GET. Except for the 500 control, the
        // response stays open until after the editor has accepted an edit.
        await vi.waitFor(() => expect(input()).toBeDefined(), { timeout: 5000 });
        if (failSettings) {
            expect(storage.getState().settingsVersion).toBeNull();
            return;
        }
        expect(storage.getState().settingsVersion).toBe(warm ? 4 : null);
        if (warm) expect(storage.getState().settings.analyticsOptOut).toBe(true);
        expect(storage.getState().isDataReady).toBe(false);
        const prompt = 'Keep this draft when settings arrive';
        await act(async () => input()!.props.onChangeText(prompt));
        expect(input()?.props.value).toBe(prompt);
        await act(async () => settingsAnswer.resolve(Response.json({ content: settingsContent, version: 5 })));
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        expect(storage.getState().settingsVersion).toBe(5);
        expect(storage.getState().settings.analyticsOptOut).toBe(false);
        expect(input()?.props.value).toBe(prompt);
    } finally {
        keyDigestBoundary.pause = null;
        releaseKey.resolve();
        settingsAnswer.resolve(new Response(null, { status: 500 }));
        await screen?.unmount();
        await home.dispose();
        launch.dispose();
        resetLaunchCurtainForTests();
        storage.setState(storage.getInitialState(), true);
        window.history.replaceState(null, '', initialHref);
    }
});
