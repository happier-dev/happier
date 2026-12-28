import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { keyChallengeV2Fixture } from '@/dev/testkit/fixtures/authChallengeFixtures';
import { createRootLayoutFeaturesResponse, createSignInServiceFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
    configureConnectedServerSocketBoundaryWithoutInitialCurrentness,
    installDisconnectedServerSocketBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createdSshHomeDescriptor, createPersonalHomeOverSshHost } from '@/dev/testkit/harness/personalHomeOverSshHost';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';
import { Modal, ModalProvider } from '@/modal';

// One setup runner serves the whole file; it talks to the simulated desktop.
vi.hoisted(() => { process.env.EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE = 'tauri'; });
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@/utils/web/reactDomCjs', async () =>
    (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
installDisconnectedServerSocketBoundary();

installTokenStorageWebPlatformMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: 1100, height: 720, scale: 1, fontScale: 1 }),
        });
    },
});

const runtimeFetchMock = vi.hoisted(() => vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === 'https://unreachable-home.example.test/health') {
        return new Response(null, { status: 404 });
    }
    return new Response(null, { status: 404 });
}));
const modalAlert = vi.hoisted(() => vi.fn(async () => {}));
const protectedHome = vi.hoisted(() => ({
    entered: 'https://remote-certificate-home.example.test',
    suggested: 'https://remote-certificate-home.example.test:8443',
}));

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async prepareBinding(origin: string) {
            return origin === protectedHome.entered ? { status: 'ready', bindingId: 'original' } : { status: 'unbound' };
        },
        async readBinding() { return null; },
        addListener() { return { remove() {} }; },
        async startEndpoint() { return { handle: 'remote-home', port: 49151, capability: 'local-only' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/system/runtimeFetch')>();
    return { ...actual, runtimeFetch: runtimeFetchMock };
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        renderCustomModals: true,
        spies: { confirm: async () => true, alert: modalAlert },
    }).module;
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const authEntryOptions = {
    authenticationCatalog: { provenance: 'structured', methods: [] },
    authenticationActions: [],
    authEntryUnavailable: false,
    serverAvailability: 'ready',
    serverUrlForCopy: '',
    showAuthActions: false,
    retryServerCheck: vi.fn(),
} satisfies AuthEntryOptions;

// Collect the real UI graph before the behavior deadline; no internal owner is mocked.
await loadSyncSingletonForTests();
await import('./OnboardingWizardSurface');

/** The Home chooser's address choice opens the Welcome's connect step (one address flow on every width). */
async function enterManualHomeAddress(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const customAddress = screen.findByTestId('onboarding-wizard-relay:customUrl');
    expect(customAddress).toBeTruthy();
    await act(async () => { customAddress!.props.onPress(); });
    const next = screen.findByTestId('onboarding-wizard-primary');
    expect(next).toBeTruthy();
    await act(async () => { await next!.props.onPress(); });
    expect(screen.findByTestId('already-use-happier.home-address')).toBeTruthy();
}

async function typeAndConnect(screen: Awaited<ReturnType<typeof renderScreen>>, address?: string) {
    if (address !== undefined) await act(async () => {
        screen.findByTestId('already-use-happier.home-address')?.props.onChangeText?.(address);
    });
    await act(async () => {
        await screen.findByTestId('already-use-happier.home-connect')?.props.onPress?.();
    });
    await flushHookEffects({ cycles: 3, turns: 3 });
}

function omitDefaultHome() {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', '{}');
    vi.stubEnv('EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS', '');
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', '');
    vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_URL', '');
    vi.stubEnv('EXPO_PUBLIC_SERVER_URL', '');
    vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_CONTEXT', 'stack');
}

function withoutSyntheticTimestamps(items: readonly import('@/sync/domains/server/serverProfiles').ServerProfile[]) {
    return items.map(({ createdAt, updatedAt, ...profile }) => profile);
}

describe('first-run custom Home address connection', () => {
    const originalScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | null = null;

    beforeEach(async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `onboarding_connect_${Date.now()}_${Math.random()}`;
        browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev' });
        runtimeFetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 404 }));
        // The feature probe uses the platform fetch, the reachability probe runtimeFetch: one fake Home answers both.
        vi.stubGlobal('fetch', runtimeFetchMock);
        modalAlert.mockClear();
        (await import('@/sync/domains/server/serverProfiles')).resetServerProfilesRuntimeForTests();
    });

    afterEach(async () => {
        standardCleanup();
        await (await import('@/sync/runtime/orchestration/connectionManager')).disconnectActiveServerConnection();
        browser?.restore();
        browser = null;
        vi.unstubAllGlobals();
        if (originalScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = originalScope;
    });

    it('opens the existing Home address step if recovery-key sign-in has no Home', async () => {
        omitDefaultHome();
        const { getActiveServerSnapshot, resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
        resetServerProfilesRuntimeForTests();
        expect(getActiveServerSnapshot().serverUrl).toBe('');
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><OnboardingWizardSurface
            layout="portrait" isDesktopShell={false} initialStepId="auth_restore" authEntryOptions={authEntryOptions} /></AuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('restore-open-manual')).not.toBeNull());
            await screen.pressByTestIdAsync('restore-open-manual');
            expect(screen.findByTestId('already-use-happier.home-address')).not.toBeNull();
            expect(screen.findByTestId('restore-manual-secret-input')).toBeNull();
        } finally {
            await screen.unmount();
            vi.unstubAllEnvs();
        }
    });

    it.each(['onboarding-wizard-primary', 'onboarding-wizard-skip'])('opens the welcome of the Home made over SSH after phone reach (%s)', async (leave) => {
        omitDefaultHome();
        const host = createPersonalHomeOverSshHost();
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('__TAURI_INTERNALS__', host.internals);
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { adoptHomeProfile, listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        const focused = await adoptHomeProfile({ descriptor: { canonicalServerUrl: 'https://focused-home.example.test' }, source: 'manual' });
        const { setActiveServerAndSwitch } = await import('@/sync/domains/server/activeServerSwitch');
        await setActiveServerAndSwitch({ serverId: focused.id, scope: 'device' });
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><OnboardingWizardSurface
            layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={authEntryOptions} />
        </ModalProvider></AuthProvider>);
        try {
            const field = (name: string) => screen.findAllByTestId(`onboarding-wizard-server-home.ssh-ssh-${name}`)
                .find((node) => typeof node.props.onChangeText === 'function');
            await screen.pressByTestIdAsync('onboarding-wizard-relay:remoteComputer');
            await screen.pressByTestIdAsync('onboarding-wizard-primary');
            await vi.waitFor(() => expect(field('sshHostInput')).toBeTruthy());
            await act(async () => { field('sshUsernameInput')!.props.onChangeText('dev'); });
            await act(async () => { field('sshHostInput')!.props.onChangeText('devbox'); });
            await screen.pressByTestIdAsync('onboarding-wizard-primary');
            await screen.pressByTestIdAsync('onboarding-wizard-primary');
            await vi.waitFor(() => expect(screen.findByTestId('onboarding-wizard-server-home.ssh-complete-checklist')).not.toBeNull());
            const made = listServerProfiles().find((home) => home.serverIdentityId === createdSshHomeDescriptor.homeServerIdentityId);
            expect(made).toMatchObject({ name: 'devbox', homeConnectionDescriptor: createdSshHomeDescriptor });

            await screen.pressByTestIdAsync('onboarding-wizard-primary');
            await vi.waitFor(() => expect(screen.findAllByTestId('settings.server.relayAccess.choice:localOnly').length).toBeGreaterThan(0));
            expect(getActiveServerSnapshot().serverId).toBe(focused.id);
            if (leave.endsWith('primary')) {
                await vi.waitFor(() => expect(screen.findAllByTestId('settings.server.relayAccess.choice:localOnly').at(-1)?.props.disabled).toBe(false));
                await screen.pressByTestIdAsync('settings.server.relayAccess.choice:localOnly');
            }
            await screen.pressByTestIdAsync(leave);

            await vi.waitFor(() => expect(getActiveServerSnapshot().serverId).toBe(createdSshHomeDescriptor.homeServerIdentityId));
            await vi.waitFor(() => expect(screen.findByTestId('onboarding-wizard-lost-access')).not.toBeNull());
            expect(screen.findByTestId('already-use-happier.home-address')).toBeNull();
        } finally {
            await act(async () => { Modal.hideAll(); });
            await screen.unmount();
        }
    });

    it('signs in and stores credentials for the chosen Home when another signed-out Home is focused', async () => {
        omitDefaultHome();
        const homeUrl = 'https://first-home.example.test';
        const homeId = 'srv_first_home';
        const otherUrl = 'https://other-home.example.test';
        const features = createRootLayoutFeaturesResponse({
            homeConnectionDescriptor: {
                v: 1, homeServerIdentityId: homeId, canonicalServerUrl: homeUrl, revision: 1,
                endpoints: [{ kind: 'https', url: homeUrl }],
            },
            capabilities: {
                server: { canonicalServerUrl: homeUrl },
                serverIdentity: { serverIdentityId: homeId },
                auth: {
                    keyChallenge: { v2: true },
                    methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }],
                },
            },
        });
        const accountId = 'account-a';
        const token = createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'sign-in-a' });
        const recoverySecret = new Uint8Array(32).fill(13);
        const redemption = createDeferred<void>();
        const authenticatedFeatures = createDeferred<void>();
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret: recoverySecret, homeId, accountId,
        });
        runtimeFetchMock.mockImplementation(async (input, init?: RequestInit) => {
            const url = new URL(String(input));
            if (url.origin !== homeUrl) return new Response(null, { status: 404 });
            switch (url.pathname) {
                case '/health': return Response.json({ status: 'ok' });
                case '/v1/features': return Response.json(features);
                case '/v1/features/authenticated':
                    await authenticatedFeatures.promise;
                    return new Headers(init?.headers).get('authorization') === `Bearer ${token}`
                        ? Response.json(features) : new Response(null, { status: 401 });
                case '/v1/auth/challenge': return Response.json(keyChallengeV2Fixture({
                    audience: { origin: homeUrl, serverIdentityId: homeId },
                }));
                case '/v1/auth':
                    await redemption.promise;
                    return Response.json({ token });
                case '/v1/auth/ping': return Response.json({});
                case '/v1/account/encryption': return Response.json({ mode: 'e2ee', updatedAt: 1 });
                case '/v1/account/encryption/currentness': return Response.json(currentness);
                default: return new Response(null, { status: 404 });
            }
        });
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const {
            adoptHomeProfile,
            getActiveServerSnapshot,
            resetServerProfilesRuntimeForTests,
            resolveServerProfileScopeId,
            setActiveServerId,
        } = await import('@/sync/domains/server/serverProfiles');
        const { readUsableHomeServerIds } = await import('@/sync/domains/scope/usableHomeServerIds');
        resetServerProfilesRuntimeForTests();
        const otherHome = await adoptHomeProfile({
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_other_home',
                canonicalServerUrl: otherUrl,
                revision: 1,
                endpoints: [{ kind: 'https', url: otherUrl }],
            },
            source: 'manual',
            descriptorAuthority: 'current_connection_observation',
        });
        const otherHomeScopeId = resolveServerProfileScopeId(otherHome);
        await setActiveServerId(otherHome.id, { scope: 'device' });
        expect(getActiveServerSnapshot().serverId).toBe(otherHomeScopeId);
        await vi.waitFor(() => expect(readUsableHomeServerIds()).toEqual([]));
        const socket = installDisconnectedServerSocketBoundary(
            configureConnectedServerSocketBoundaryWithoutInitialCurrentness, { serverUrl: homeUrl, token },
        );
        try {
            const screen = await renderScreen(<AuthProvider initialCredentials={null}><OnboardingWizardSurface
                layout="portrait" isDesktopShell={false} initialStepId="connect_home"
                authEntryOptions={authEntryOptions} hasPendingDestination /></AuthProvider>);
            try {
                await typeAndConnect(screen, homeUrl);
                await vi.waitFor(() => expect(screen.findByTestId('welcome-scan-existing-home')).not.toBeNull());
                await screen.pressByTestIdAsync('welcome-scan-existing-home');
                await screen.pressByTestIdAsync('welcome-home-key');
                await act(async () => screen.changeTextByTestId(
                    'restore-manual-secret-input', encodeBase64(recoverySecret, 'base64url'),
                ));
                await screen.pressByTestIdAsync('restore-manual-submit');
                const readSubmitBusy = () => (
                    screen.findHostByTestId('restore-manual-submit')?.props.accessibilityState?.busy ?? false
                );
                expect(readSubmitBusy()).toBe(true);
                redemption.resolve();
                await vi.waitFor(() => expect(readSubmitBusy()).toBe(false));
                expect(screen.findByTestId('restore-manual-secret-error')).toBeNull();
                expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId })).toMatchObject({ token });
                expect(await TokenStorage.getCredentialsForServerUrl(otherUrl, { serverId: otherHomeScopeId })).toBeNull();
                const retainedKeyDraft = screen.findByTestId('restore-manual-secret-reveal') !== null;
                expect(retainedKeyDraft, 'key sign-in settles while authenticated features are still pending').toBe(false);
                authenticatedFeatures.resolve();
                await vi.waitFor(() => expect(getActiveServerSnapshot().serverId).toBe(homeId));
                await vi.waitFor(() => expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials: { token } }));
                await flushHookEffects({ cycles: 3, turns: 3 });
            } finally {
                redemption.resolve();
                authenticatedFeatures.resolve();
                await screen.unmount();
            }
        } finally {
            socket.dispose();
            vi.unstubAllEnvs();
        }
    });

    it('keeps an unreachable typed address and does not adopt or focus it', async () => {
        const { listServerProfiles, getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
        const beforeProfiles = listServerProfiles();
        const beforeFocus = getActiveServerSnapshot();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: true,
            initialStepId: 'relay_select',
            authEntryOptions,
        }));
        await enterManualHomeAddress(screen);
        await typeAndConnect(screen, 'https://unreachable-home.example.test');

        expect(runtimeFetchMock.mock.calls.some(([url]) => String(url) === 'https://unreachable-home.example.test/health')).toBe(true);
        await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.home-address-error')).toBeTruthy());
        expect(screen.findByTestId('already-use-happier.home-address')?.props.value).toBe('https://unreachable-home.example.test');
        expect(withoutSyntheticTimestamps(listServerProfiles())).toEqual(withoutSyntheticTimestamps(beforeProfiles));
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: beforeFocus.serverId, serverUrl: beforeFocus.serverUrl });
    });

    it('adopts a reachable entered Home and continues to that Home\'s own sign-in', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            if (url.endsWith('/v1/features')) {
                return new Response(JSON.stringify(createRootLayoutFeaturesResponse({
                    capabilities: {
                        server: { canonicalServerUrl: 'https://connected-home.example.test' },
                        serverIdentity: { serverIdentityId: 'srv_onboarding_connected' },
                    },
                })), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            return new Response(null, { status: 404 });
        });
        const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const beforeProfiles = listServerProfiles();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>{React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: true,
            initialStepId: 'relay_select',
            authEntryOptions,
        })}</AuthProvider>);
        await enterManualHomeAddress(screen);
        await typeAndConnect(screen, 'https://connected-home.example.test');

        const added = listServerProfiles().filter((profile) => !beforeProfiles.some((existing) => existing.id === profile.id));
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ serverUrl: 'https://connected-home.example.test', serverIdentityId: 'srv_onboarding_connected' });
        // The Home's own sign-in follows in the same step; the add-a-Home owner focuses it once signed in.
        await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.pane.home-sign-in')).toBeTruthy());
        const context = screen.findByTestId('welcome-home-context');
        expect(context?.props.accessibilityLabel).toBe('https://connected-home.example.test');
    });

    it('opens the Home that `home create` made from the address it printed', async () => {
        // The command's last line: "Personal Home ready at http://127.0.0.1:43123".
        const printed = 'http://127.0.0.1:43123';
        // Chromium lets a page served over HTTPS reach a Home on this computer.
        Object.defineProperty(globalThis.navigator, 'userAgentData', { configurable: true, value: {} });
        const features = createRootLayoutFeaturesResponse({
            capabilities: { server: { canonicalServerUrl: printed }, serverIdentity: { serverIdentityId: 'srv_created_here' } },
        });
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url === `${printed}/health`) return Response.json({ status: 'ok' });
            return url === `${printed}/v1/features` ? Response.json(features) : new Response(null, { status: 404 });
        });
        const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><OnboardingWizardSurface
            layout="portrait" isDesktopShell={false} initialStepId="relay_select" authEntryOptions={authEntryOptions} /></AuthProvider>);
        await act(async () => { screen.findByTestId('onboarding-wizard-relay:thisComputer')!.props.onPress(); });
        await screen.pressByTestIdAsync('onboarding-wizard-primary');
        await flushHookEffects({ cycles: 3, turns: 3 });
        await vi.waitFor(() => expect(screen.findByTestId('onboarding-wizard-desktop-handoff')).toBeTruthy());
        // The page is about the command: Copy is its one main button, and the address it prints is the quiet way on.
        expect(screen.findAllByTestId('onboarding-wizard-primary')).toHaveLength(0);
        expect(screen.findByTestId('onboarding-wizard-desktop-handoff-copy')).toBeTruthy();
        await screen.pressByTestIdAsync('onboarding-wizard-desktop-handoff-address');
        await typeAndConnect(screen, printed);

        await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.pane.home-sign-in')).toBeTruthy());
        expect(listServerProfiles().find((profile) => profile.serverUrl === printed)?.serverIdentityId).toBe('srv_created_here');
        Reflect.deleteProperty(globalThis.navigator, 'userAgentData');
    });

    it.each(['typed', 'supplied'] as const)('connects a %s Directory-capable Home without selecting it as the sign-in service', async (entry) => {
        const endpointUrl = 'https://accounts.example.test';
        const features = createSignInServiceFeaturesResponse(endpointUrl);
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            return new Response(JSON.stringify(url.endsWith('/health') ? { status: 'ok' } : features), {
                status: url.endsWith('/health') || url.endsWith('/v1/features') ? 200 : 404,
                headers: { 'content-type': 'application/json' },
            });
        });
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const beforeProfiles = profiles.listServerProfiles();
        const beforeService = profiles.resolveSelectedAccountServiceEndpoint();
        const { selectAccountServiceEndpoint } = await import('@/sync/ops/accountDirectory/selectAccountServiceEndpoint');
        const { useAccountServiceEntryOptions } = await import('@/components/account/auth/useAccountServiceEntryOptions');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        function Entry() {
            const accountServiceEntry = useAccountServiceEntryOptions();
            return <OnboardingWizardSurface
                layout="portrait" isDesktopShell initialStepId="relay_select"
                initialServerUrl={entry === 'supplied' ? endpointUrl : undefined}
                authEntryOptions={authEntryOptions} accountServiceEntry={accountServiceEntry}
                onSelectAccountService={selectAccountServiceEndpoint}
                accountContinuationIntent={{ kind: 'enter', target: { kind: 'automatic' } }}
                onAccountDirectoryKeyResult={vi.fn()}
            />;
        }
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><Entry /></AuthProvider>);
        await enterManualHomeAddress(screen);
        // A supplied address is already in the field; a typed one is entered there.
        await typeAndConnect(screen, entry === 'typed' ? endpointUrl : undefined);

        expect(profiles.resolveSelectedAccountServiceEndpoint()).toEqual(beforeService);
        expect(modalAlert).not.toHaveBeenCalled();
        expect(profiles.listServerProfiles()).toHaveLength(beforeProfiles.length + 1);
        await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.pane.home-sign-in')).toBeTruthy());
    });
});
