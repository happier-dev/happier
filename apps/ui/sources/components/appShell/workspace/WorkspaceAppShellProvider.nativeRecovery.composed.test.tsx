/** @vitest-environment jsdom */
import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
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

it.each(['encrypted on another device', 'revoked paired device', 'revoked 0.2 device'] as const)(
    'opens the Home recovery page from the native sign-in card, and shows the card again on the way back (%s)', async reason => {
    const { Platform } = await import('react-native');
    const { ExpoRoot, Stack, router } = await import('expo-router');
    const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
    const { renderRootLayoutRedirectGate } = await import('@/components/navigation/root/RootLayoutRedirectGate');
    const { default: ServerRoute } = await import('@/app/(app)/server');
    const { AuthProvider } = await import('@/auth/context/AuthContext');
    const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
    const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    // A phone from the start: its sign-in is saved to and read from the native secure store.
    const web = Platform.OS;
    Platform.OS = 'ios';
    const revoked = reason !== 'encrypted on another device';
    const accountId = 'native-recovery-' + (reason === 'revoked paired device' ? 'paired' : reason === 'revoked 0.2 device' ? 'released' : 'keyless');
    const token = createAccountTokenForTests(accountId, reason === 'revoked paired device' ? { currentAccount: true, signInId: 'paired-phone' } : undefined);
    const credentials: AuthCredentials = reason === 'revoked paired device' ? { token, refreshCredential: 'hpr1.paired-phone.secret', custody: 'historical',
        encryption: { publicKey: Buffer.from(tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7)).publicKey).toString('base64'),
            machineKey: Buffer.alloc(32, 7).toString('base64') } }
        : reason === 'revoked 0.2 device' ? { token, secret: Buffer.alloc(32, 7).toString('base64url'), custody: 'historical' } : { token };
    let refuses = false;
    // Another device turned encryption on: the Home says so over HTTP and on each new socket.
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials({ token, secret: Buffer.alloc(32, 8).toString('base64url') });
    setSocketInitialCurrentnessBoundary(() => revoked ? null : currentness);
    const restore = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`, serverIdentityId: `srv_${accountId}`, accountId, credentials,
        retainFailedColdRestore: true, requestOwnsReachabilityProbes: true, configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (refuses && (new Headers(init?.headers).has('Authorization') || path === '/v1/auth/refresh-credential')) return Response.json({ error: path === '/v1/auth/refresh-credential' ? 'invalid_refresh_credential' : 'invalid_token' }, { status: 401 });
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption') return Response.json({ mode: revoked ? 'plain' : 'e2ee', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(revoked ? createPlainAccountEncryptionCurrentnessFixture() : currentness);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const context = getMockContext({
        _layout: () => <AuthProvider initialCredentials={credentials}><AppShellPluginUiProjectionProvider><WorkspaceAppShellProvider>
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
                if (revoked && launch === 'open') {
                    // The phone is in use when another device revokes it.
                    await vi.waitFor(() => expect(screen.root.findAllByType('HomeSurface' as never)).toHaveLength(1), { timeout: 8000 });
                    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1000)); });
                    expect(card()).toBeNull();
                    refuses = true;
                    const { invalidateAllServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
                    await act(async () => { await invalidateAllServerReachabilitySupervisors(); });
                }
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
                expect(await TokenStorage.getCredentialsForServerUrl(restore.home.serverUrl, { serverId: restore.serverId }), launch).toEqual(credentials);
            } finally { await screen.unmount(); }
        }
    } finally {
        await restore.dispose();
        Platform.OS = web;
    }
});
