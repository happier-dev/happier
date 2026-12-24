/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, expect, it, vi } from 'vitest';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installTokenStorageWebPlatformMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }) },
    useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
// Routes and history are real. Only the platform's screen view is replaced.
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));
vi.mock('expo-router/build/react-navigation/native-stack/index', () => ({
    NativeStackView: (props: Readonly<{
        state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => <>{props.descriptors[props.state.routes[props.state.index]!.key]!.render()}</>,
}));
vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal('SharedWorker', undefined);

await initializeRealAppRuntimeForTests();
afterAll(() => vi.unstubAllGlobals());

it("opens this device's Homes page from the card of a Home that can't be reached, and returns to the workspace once it answers", async () => {
    const { ExpoRoot, Stack, router } = await import('expo-router');
    const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
    const { default: HomesLayoutRoute } = await import('@/app/(app)/settings/server/_layout');
    const { default: DeviceRoute } = await import('@/app/(app)/settings/server/device');
    const { AuthProvider } = await import('@/auth/context/AuthContext');
    const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
    const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
    const { useWorkspaceShellEnabled } = await import('./useWorkspaceShellEnabled');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const accountId = 'unreachable-home-device-page';
    const credentials = { token: createAccountTokenForTests(accountId) };
    let answers = false;
    const restore = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`, serverIdentityId: `srv_${accountId}`, accountId, credentials,
        retainFailedColdRestore: true, requestOwnsReachabilityProbes: true, configureSocket: configureConnectedServerSocketBoundary,
        // The saved Home names an HTTPS address and a relay this browser can't use.
        prepareHome: async home => {
            const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
            await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation',
                descriptor: { v: 1, homeServerIdentityId: `srv_${accountId}`, canonicalServerUrl: home.serverUrl, revision: 1, endpoints: [
                    { kind: 'https', url: home.serverUrl },
                    { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
                ] } });
        },
        request: async (input, init) => {
            if (!answers) throw new TypeError('Failed to fetch');
            const path = new URL(String(input)).pathname;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: `srv_${accountId}` } } }));
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const Chrome = () => React.createElement('Chrome', { workspace: useWorkspaceShellEnabled() });
    const context = getMockContext({
        _layout: () => <AuthProvider initialCredentials={credentials}><AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider>
            <Stack screenOptions={{ headerShown: false }} />
        </WorkspaceAppShellProvider><Chrome /></AppShellPluginUiProjectionProvider></AuthProvider>,
        '(app)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
        '(app)/index': () => React.createElement('HomeSurface'),
        '(app)/settings/server/_layout': HomesLayoutRoute,
        '(app)/settings/server/device': DeviceRoute,
    });
    window.history.replaceState(null, '', '/');
    const screen = await renderScreen(<ExpoRoot context={context} location={new URL('http://localhost/')} />);
    const card = () => screen.findHostByTestId('home-unreachable-retry');
    const standardOnly = () => screen.findByTestId('settings.server.standardOnly.switch');
    const workspace = () => screen.root.findByType('Chrome' as never).props.workspace;
    try {
        await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 8000 });
        await act(async () => { router.push('/settings/server/device'); });
        await vi.waitFor(() => expect(standardOnly()).not.toBeNull(), { timeout: 8000 });
        expect(card()).toBeNull();
        expect(workspace()).toBe(false);

        // Leaving without a change: the Home still doesn't answer.
        await act(async () => { router.back(); });
        await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 8000 });

        await act(async () => { router.push('/settings/server/device'); });
        await vi.waitFor(() => expect(standardOnly()).not.toBeNull(), { timeout: 8000 });
        answers = true;
        const { retryActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await act(async () => { await retryActiveServerConnection(); });
        await vi.waitFor(() => expect(workspace()).toBe(true), { timeout: 8000 });
        expect(card()).toBeNull();
    } finally {
        await screen.unmount();
        await restore.dispose();
    }
}, 60_000);
