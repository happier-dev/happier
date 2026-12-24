/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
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

await initializeRealAppRuntimeForTests();

it("opens this device's Homes page on a phone that starts while its Home refuses it, and comes back once it answers", async () => {
    const { Platform } = await import('react-native');
    const { ExpoRoot, Stack, router } = await import('expo-router');
    const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
    const { default: HomesLayoutRoute } = await import('@/app/(app)/settings/server/_layout');
    // The list as a phone shows it: the route's own choice needs a measured page width.
    const { HomesSettingsStageSurface } = await import('@/components/settings/server/collection/HomesSettingsIndex');
    const { default: DeviceRoute } = await import('@/app/(app)/settings/server/device');
    const { AuthProvider } = await import('@/auth/context/AuthContext');
    const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
    const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const { saveAccountProfile } = await import('@/sync/domains/state/accountProfilePersistence');
    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    // A phone from the start: its sign-in is saved to and read from the native secure store.
    const web = Platform.OS;
    Platform.OS = 'ios';
    const accountId = 'phone-refused-home-device-page';
    const credentials = { token: createAccountTokenForTests(accountId), secret: Buffer.alloc(32, 8).toString('base64url') };
    let answers = false;
    const restore = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`, serverIdentityId: `srv_${accountId}`, accountId, credentials,
        retainFailedColdRestore: true, requestOwnsReachabilityProbes: true, configureSocket: configureConnectedServerSocketBoundary,
        // The phone was used before, so this start has its Account to draw.
        prepareHome: async home => {
            const scope = { serverId: getServerProfileById(home.id)?.serverIdentityId ?? home.id, accountId };
            saveAccountProfile(scope, { ...profileDefaults, id: accountId });
            saveAccountSettings(scope, settingsDefaults, 1);
        },
        request: async (input, init) => {
            // The Home's gateway after this phone's certificate is gone.
            if (!answers) return new Response('<center>No required SSL certificate was sent</center>', { status: 400 });
            const path = new URL(String(input)).pathname;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: `srv_${accountId}` } } }));
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const context = getMockContext({
        _layout: () => <AuthProvider initialCredentials={credentials}><AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider>
            <Stack screenOptions={{ headerShown: false }} />
        </WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider></AuthProvider>,
        '(app)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
        '(app)/index': () => React.createElement('HomeSurface'),
        '(app)/settings/server/_layout': HomesLayoutRoute,
        '(app)/settings/server/index': () => <HomesSettingsStageSurface />,
        '(app)/settings/server/device': DeviceRoute,
    });
    window.history.replaceState(null, '', '/');
    try {
        const screen = await renderScreen(<ExpoRoot context={context} location={new URL('http://localhost/')} />);
        try {
            const card = () => screen.findHostByTestId('home-unreachable');
            const standardOnly = () => screen.findByTestId('settings.server.standardOnly.switch');
            await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 8000 });
            await act(async () => { router.push('/settings/server'); });
            await vi.waitFor(() => expect(screen.findByTestId('settings.homes.device')).not.toBeNull(), { timeout: 8000 });
            await screen.pressByTestIdAsync('settings.homes.device');
            await vi.waitFor(() => expect(standardOnly()).not.toBeNull(), { timeout: 8000 });
            expect(card()).toBeNull();

            // Leaving without a change: the Home still refuses this phone.
            await act(async () => { router.back(); });
            await act(async () => { router.back(); });
            await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 8000 });

            answers = true;
            const { retryActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
            await act(async () => { await retryActiveServerConnection(); });
            await vi.waitFor(() => expect(card()).toBeNull(), { timeout: 8000 });
        } finally { await screen.unmount(); }
    } finally {
        await restore.dispose();
        Platform.OS = web;
    }
}, 60_000);
