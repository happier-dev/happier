/** @vitest-environment jsdom */
import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
// Routes, history, the redirect gate and /server are real. Only the platform's screen view is replaced.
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

/** What around it keeps a person from touching it, or a screen reader from reaching it. A decorative icon may hide itself. */
function blockedBy(node: ReactTestInstance): string | null {
    for (let current: ReactTestInstance | null = node.parent; current; current = current.parent) {
        const { pointerEvents, accessibilityElementsHidden, importantForAccessibility, inert, testID } = current.props;
        if (pointerEvents === 'none' || accessibilityElementsHidden || importantForAccessibility === 'no-hide-descendants' || inert) {
            return JSON.stringify({ node: node.props.testID, at: typeof current.type === 'string' ? current.type : current.type.name, testID,
                pointerEvents, accessibilityElementsHidden, importantForAccessibility, inert });
        }
    }
    return null;
}

it('opens the Home recovery page from the native sign-in card, and shows the card again on the way back', async () => {
    const { Platform } = await import('react-native');
    const { ExpoRoot, Stack, router } = await import('expo-router');
    const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
    const { renderRootLayoutRedirectGate } = await import('@/components/navigation/root/RootLayoutRedirectGate');
    const { default: ServerRoute } = await import('@/app/(app)/server');
    const { AuthProvider } = await import('@/auth/context/AuthContext');
    const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
    const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    // A phone from the start: its sign-in is saved to and read from the native secure store.
    const web = Platform.OS;
    Platform.OS = 'ios';
    const accountId = 'native-recovery';
    const token = createAccountTokenForTests(accountId);
    // Another device turned encryption on: the Home says so over HTTP and on each new socket.
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials({ token, secret: Buffer.alloc(32, 8).toString('base64url') });
    setSocketInitialCurrentnessBoundary(() => currentness);
    const restore = await restoreServerAccountForTest({
        serverUrl: 'https://native-recovery.example.test', serverIdentityId: 'srv_native_recovery', accountId, credentials: { token },
        retainFailedColdRestore: true, configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const context = getMockContext({
        _layout: () => <AuthProvider initialCredentials={{ token }}><AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider>
            <Stack screenOptions={{ headerShown: false }} />
        </WorkspaceAppShellProvider></AppShellPluginUiProjectionProvider></AuthProvider>,
        '(app)/_layout': () => <Stack layout={renderRootLayoutRedirectGate} screenOptions={{ headerShown: false }} />,
        '(app)/index': () => React.createElement('HomeSurface'),
        '(app)/server': ServerRoute,
    });
    try {
        for (const launch of ['open', 'relaunched']) {
            window.history.replaceState(null, '', '/');
            const screen = await renderScreen(<ExpoRoot context={context} location={new URL('http://localhost/')} />);
            try {
                const card = () => screen.findHostByTestId('home-admission-restore');
                const recovery = () => screen.root.findAll(node => typeof node.type === 'string'
                    && String(node.props.testID ?? '').startsWith('home-recovery-'));
                await vi.waitFor(() => expect(card(), launch).not.toBeNull(), { timeout: 8000 });
                expect(blockedBy(card()!), launch).toBeNull();
                expect(recovery(), launch).toHaveLength(0);

                await screen.pressByTestIdAsync('home-admission-restore');
                await vi.waitFor(() => expect(recovery().length, launch).toBeGreaterThan(0), { timeout: 8000 });
                expect(card(), launch).toBeNull();
                expect(recovery().map(blockedBy).filter(Boolean), launch).toEqual([]);

                // Leaving without signing in: the Account still needs its key.
                await act(async () => { router.back(); });
                await vi.waitFor(() => expect(card(), launch).not.toBeNull(), { timeout: 8000 });
                expect(recovery(), launch).toHaveLength(0);
            } finally { await screen.unmount(); }
        }
    } finally {
        await restore.dispose();
        Platform.OS = web;
    }
});
