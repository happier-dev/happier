import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { executeHomeAuthentication } from '@/auth/flows/executeHomeAuthentication';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { useAuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { cancelHomeArrival } from '@/components/hub/homeArrival';
import { PreAuthOnboardingWizardEntry } from '@/components/onboarding/preAuth/PreAuthOnboardingWizardEntry';
import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { emailPasswordHomeLoginEntryFixture } from '@/dev/testkit/fixtures/authEntryFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { homeConnectionDescriptorFixture } from '@/dev/testkit/fixtures/homeConnectionFixtures';
import { encodeBase64 } from '@/encryption/base64';
import {
    deleteServerFeaturesSnapshot,
    expireServerFeaturesSnapshotForReconnect,
    primeServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { resetServerRetentionPolicyClientForTests } from '@/sync/api/capabilities/serverRetentionPolicyClient';
import {
    adoptHomeProfile,
    resetServerProfilesRuntimeForTests,
} from '@/sync/domains/server/serverProfiles';
import {
    getActiveServerSnapshot,
    setActiveServer,
    upsertAndActivateServer,
} from '@/sync/domains/server/serverRuntime';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { onboardingAuthHistoryState } from '@/sync/domains/state/onboardingUiState';
import { storage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

installTokenStorageWebPlatformMocks();

const browserStorage = await vi.hoisted(async () => {
    const { installLocalStorageMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
    return { ...installLocalStorageMock(), backend: globalThis.localStorage };
});

const routerMocks = vi.hoisted(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    params: {} as Record<string, string>,
}));

const authMock = vi.hoisted(() => ({
    login: vi.fn(async () => ({ kind: 'completed' as const })),
    loginWithCredentials: vi.fn(async () => ({ kind: 'completed' as const })),
    refreshFromActiveServer: vi.fn(async () => {}),
}));

const modalAlertMock = vi.hoisted(() => vi.fn());
const modalAlertAsyncMock = vi.hoisted(() => vi.fn(async () => {}));
const modalShowMock = vi.hoisted(() => vi.fn(() => 'modal-id'));
const modalConfirmMock = vi.hoisted(() => vi.fn(async () => false));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
        Dimensions: { get: () => ({ width: 1100, height: 720, scale: 2, fontScale: 1 }) },
        useWindowDimensions: () => ({ width: 1100, height: 720, scale: 2, fontScale: 1 }),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        params: () => routerMocks.params,
        router: {
            push: routerMocks.push,
            replace: routerMocks.replace,
            back: routerMocks.back,
            canGoBack: () => false,
        },
    }).module;
});

vi.mock('expo-image', async () => {
    const R = await import('react');
    return { Image: (props: Record<string, unknown>) => R.createElement('ExpoImage', props) };
});

vi.mock('@expo/vector-icons', async () => {
    const R = await import('react');
    return { Ionicons: (props: Record<string, unknown>) => R.createElement('Ionicons', props) };
});
vi.mock('@expo/vector-icons/Ionicons', async () => {
    const R = await import('react');
    return { default: (props: Record<string, unknown>) => R.createElement('Ionicons', props) };
});

vi.mock('@react-native/virtualized-lists', () => ({
    VirtualizedList: 'VirtualizedList',
    VirtualizedSectionList: 'VirtualizedSectionList',
}));

vi.mock('react-native-keyboard-controller', () => ({}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: { show: modalShowMock, alert: modalAlertMock, alertAsync: modalAlertAsyncMock, confirm: modalConfirmMock },
    }).module;
});

vi.mock('@/assets/onboarding/planet-dark.jpg', () => ({ default: 'planet-dark.jpg' }));
vi.mock('@/assets/onboarding/planet-light.jpg', () => ({ default: 'planet-light.jpg' }));
vi.mock('@/assets/images/logotype-light.png', () => ({ default: 'logotype-light.png' }));

vi.mock('@/agents/registry/AgentIcon', async () => {
    const R = await import('react');
    return { AgentIcon: (props: Record<string, unknown>) => R.createElement('AgentIcon', props) };
});

vi.mock('@/auth/context/AuthContext', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/auth/context/AuthContext')>();
    return {
        ...actual,
        useAuth: () => ({
            isAuthenticated: false,
            login: authMock.login,
            loginWithCredentials: authMock.loginWithCredentials,
            refreshFromActiveServer: authMock.refreshFromActiveServer,
        }),
    };
});

vi.mock('@/track', () => ({
    tracking: null,
    trackAccountCreated: vi.fn(),
    trackAccountRestored: vi.fn(),
}));

vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
    useIsLandscape: () => false,
}));

vi.mock('@/utils/platform/desktopHost', () => ({
    desktopHostKind: () => null,
    isDesktopHost: () => false,
}));

vi.mock('@/sync/domains/pending/pendingSetupIntent', () => ({
    getPendingSetupIntent: () => null,
    setPendingSetupIntent: vi.fn(),
    clearPendingSetupIntent: () => {},
}));

vi.mock('@/sync/domains/server/readConfiguredServerUrlEnv', () => ({
    readConfiguredServerUrlEnv: () => '',
    readConfiguredServerUrlEnvRaw: () => '',
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

function signedOut({ children }: React.PropsWithChildren) {
    return <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>;
}

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });

function buildFeaturesPayload(params: Readonly<{
    canonicalServerUrl: string;
    serverIdentityId: string;
    keyChallengeV2: boolean;
    allowRecoveryLogin?: boolean;
}>) {
    return createRootLayoutFeaturesResponse({
        capabilities: {
            server: { canonicalServerUrl: params.canonicalServerUrl },
            serverIdentity: { serverIdentityId: params.serverIdentityId },
            auth: {
                keyChallenge: { v2: params.keyChallengeV2 },
                methods: [{
                    id: 'key_challenge',
                    actions: [
                        { id: 'provision', enabled: true, mode: 'keyed' },
                        ...(params.allowRecoveryLogin ? [{ id: 'login', enabled: true, mode: 'keyed' } as const] : []),
                    ],
                }],
            },
        },
    });
}

function createGeneratedKeyRequest(profileId: string): WelcomeAuthenticationMethod {
    const target = { kind: 'saved_profile' as const, profileRef: profileId };
    return {
        method: { id: 'key_challenge', enabledActions: [{ id: 'provision', mode: 'keyed' }] },
        action: { id: 'provision', mode: 'keyed' },
        execution: { kind: 'generated_key' },
        authority: { purpose: 'home', target },
        intendedHome: target,
    };
}

function bearerFor(accountId: string): string {
    return `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
}

describe('FO-2a: Welcome verified /v1/features reuse (same Home and while current only)', () => {
    const network = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
    let previousStorageState: StorageState;
    let previousAuthHistory: boolean | undefined;

    const featureCalls = () =>
        network.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/v1/features');
    const featureOrigins = () =>
        featureCalls().map(([input]) => new URL(String(input)).origin);

    function installHomeServer(homes: Readonly<Record<string, Readonly<{
        serverIdentityId: string;
        canonicalServerUrl?: string;
        keyChallengeV2?: boolean;
        featuresStatus?: number;
        challengeStatus?: number;
        allowRecoveryLogin?: boolean;
        authHandler?: (body: Record<string, unknown>) => Response;
    }>>>) {
        network.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            const config = homes[url.origin];
            if (!config) return new Response('', { status: 404 });
            const canonicalUrl = config.canonicalServerUrl ?? url.origin;
            const keyChallengeV2 = config.keyChallengeV2 ?? true;

            if (url.pathname === '/health') return json({ status: 'ok' });
            if (url.pathname === '/v1/auth/entry') return new Response('', { status: 404 });
            if (url.pathname === '/v2/retention-policy') return new Response('', { status: 503 });
            if (url.pathname === '/v1/features') {
                if (config.featuresStatus && config.featuresStatus !== 200) {
                    return new Response('', { status: config.featuresStatus });
                }
                return json(buildFeaturesPayload({
                    canonicalServerUrl: canonicalUrl,
                    serverIdentityId: config.serverIdentityId,
                    keyChallengeV2,
                    allowRecoveryLogin: config.allowRecoveryLogin,
                }));
            }
            if (url.pathname === '/v1/auth/challenge') {
                if (config.challengeStatus && config.challengeStatus !== 200) {
                    return new Response('', { status: config.challengeStatus });
                }
                return json({
                    challengeId: `challenge-${config.serverIdentityId}`,
                    nonce: `nonce-${config.serverIdentityId}`,
                    issuedAt: new Date().toISOString(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: canonicalUrl, serverIdentityId: config.serverIdentityId },
                });
            }
            if (url.pathname === '/v1/auth') {
                const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
                if (config.authHandler) return config.authHandler(body);
                return json({ token: bearerFor(`acct-${config.serverIdentityId}`) });
            }
            if (url.pathname === '/v1/account/encryption/currentness' && config.allowRecoveryLogin) {
                return json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (url.pathname === '/v1/account/encryption') {
                return json({ mode: 'plain', updatedAt: 1 });
            }
            return new Response('', { status: 404 });
        });
    }

    beforeEach(() => {
        vi.stubGlobal('localStorage', browserStorage.backend);
        browserStorage.store.clear();
        resetServerProfilesRuntimeForTests();
        resetServerFeaturesClientForTests();
        resetServerRetentionPolicyClientForTests();
        routerMocks.params = {};
        previousAuthHistory = onboardingAuthHistoryState.read('completed');
        onboardingAuthHistoryState.set('completed', true);
        previousStorageState = storage.getState();
        act(() => {
            storage.setState((state) => ({
                ...state,
                localSettings: { ...localSettingsDefaults },
            }));
        });
        authMock.login.mockClear();
        authMock.loginWithCredentials.mockClear();
        authMock.refreshFromActiveServer.mockClear();
        modalAlertMock.mockClear();
        modalAlertAsyncMock.mockClear();
        modalShowMock.mockClear();
        network.mockReset();
        setRuntimeFetch(network);
    });

    afterEach(() => {
        if (previousAuthHistory === undefined) onboardingAuthHistoryState.remove('completed');
        else onboardingAuthHistoryState.set('completed', previousAuthHistory);
        act(() => {
            storage.setState(previousStorageState, true);
        });
        standardCleanup();
        vi.useRealTimers();
        resetRuntimeFetch();
        resetServerProfilesRuntimeForTests();
        resetServerFeaturesClientForTests();
    });

    it('returns from a cold password recovery without starting the Home’s automatic sign-in', async () => {
        const home = 'https://recovery-return.example.test';
        const identity = 'srv_recovery_return';
        const github = { methodId: 'github', action: 'login', mode: 'keyless' } as const;
        const starts: string[] = [];
        network.mockImplementation(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/health') return json({ status: 'ok' });
            if (url.pathname === '/v1/features') return json(createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: home }, serverIdentity: { serverIdentityId: identity },
                auth: { methods: [{ id: 'github', actions: [{ id: 'login', mode: 'keyless', enabled: true }] }] },
            } }));
            if (url.pathname === '/v1/auth/entry') return json({
                v: 1, state: 'ready', scope: { kind: 'home' },
                actions: [{ kind: 'authenticate', ...github, origin: 'home', presentation: { displayName: 'GitHub' } }],
                autoRedirect: github,
            });
            if (url.pathname === '/v1/auth/external/github/params') starts.push(url.pathname);
            return new Response(null, { status: 404 });
        });
        const profile = await adoptHomeProfile({
            descriptor: { serverUrl: home, canonicalServerUrl: home, homeServerIdentityId: identity },
            source: 'manual',
        });
        await setActiveServer({ serverId: profile.id });
        const { SignedOutRecoveryWorkflow, PASSWORD_RECOVERY_ROUTE } = await import('@/components/onboarding/preAuth/SignedOutRecoveryWorkflow');
        const { WelcomeHost, WelcomeRoute } = await import('@/components/onboarding/preAuth/WelcomeHost');
        const { UNAUTH_BACK_TEST_ID } = await import('@/components/onboarding/unauthShell/stepBack');
        function RecoveryJourney() {
            const [pathname, replace] = React.useState<string>(PASSWORD_RECOVERY_ROUTE);
            return <WelcomeHost>
                <SignedOutRecoveryWorkflow pathname={pathname} homeTarget={null} signedIn={false}
                    navigation={{ replace: (href) => replace(String(href)) }}>{null}</SignedOutRecoveryWorkflow>
            </WelcomeHost>;
        }
        const screen = await renderScreen(<RecoveryJourney />);
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(UNAUTH_BACK_TEST_ID)).not.toBeNull());
            await screen.pressByTestIdAsync(UNAUTH_BACK_TEST_ID);
            await vi.waitFor(() => expect(screen.findByTestId('unauth-shell-route-welcome')).not.toBeNull());
            await flushHookEffects({ cycles: 4, turns: 8 });
            expect(starts).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
        const fresh = await renderScreen(<WelcomeHost><WelcomeRoute /></WelcomeHost>);
        try {
            await vi.waitFor(() => expect(starts).toHaveLength(1));
        } finally {
            await fresh.unmount();
        }
    });

    it.each(['direct open', 'retry after a failed feature read'] as const)(
        'reads public readiness for an identity-known HTTP Home before sign-in (%s)',
        async (scenario) => {
            const home = 'http://happier-settings-qa.localhost:3014';
            const identity = 'srv_settings_qa';
            let featuresAvailable = scenario === 'direct open';
            let policyAvailable = featuresAvailable;
            const entry = emailPasswordHomeLoginEntryFixture();
            network.mockImplementation(async (input) => {
                const url = new URL(String(input));
                if (url.origin !== home) return new Response(null, { status: 404 });
                if (url.pathname === '/v1/auth/entry') return json(entry);
                if (url.pathname === '/health') return json({ status: 'ok' });
                if (url.pathname === '/v2/retention-policy') {
                    return policyAvailable ? json({
                        version: 2,
                        enabled: true,
                        complete: true,
                        domains: [{ id: 'sessions', policy: { mode: 'delete_older_than', days: 13 } }],
                    }) : new Response(null, { status: 503 });
                }
                if (url.pathname !== '/v1/features') return new Response(null, { status: 404 });
                return featuresAvailable
                    ? json(buildFeaturesPayload({
                        canonicalServerUrl: home,
                        serverIdentityId: identity,
                        keyChallengeV2: true,
                    }))
                    : new Response(null, { status: 503 });
            });

            const profile = await adoptHomeProfile({
                descriptor: { serverUrl: home, canonicalServerUrl: home, homeServerIdentityId: identity },
                source: 'url',
            });
            await setActiveServer({ serverId: profile.id });
            const active = getActiveServerSnapshot();
            expect(active.serverUrl).toBe(home);
            expect(active.runtimeOrigin).toBeUndefined();

            const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
            try {
                await flushHookEffects({ cycles: 4, turns: 8 });
                expect(network.mock.calls.some(([input]) => new URL(String(input)).pathname === '/v1/auth/entry')).toBe(true);
                if (scenario === 'retry after a failed feature read') {
                    expect(hook.getCurrent().serverAvailability).toBe('unavailable');
                    featuresAvailable = true;
                    await act(async () => hook.getCurrent().retryServerCheck());
                    await flushHookEffects({ cycles: 4, turns: 8 });
                }
                expect(hook.getCurrent().serverAvailability).toBe('ready');
                expect(hook.getCurrent()).toMatchObject({
                    showAuthActions: true,
                    verifiedServerFeatures: { endpointUrl: home, serverIdentityId: identity },
                });
                const policyCalls = () => network.mock.calls.filter(([input]) =>
                    new URL(String(input)).pathname === '/v2/retention-policy');
                expect(policyCalls()).toHaveLength(1);
                if (scenario === 'retry after a failed feature read') {
                    const disclosure = hook.getCurrent().retentionDisclosure;
                    expect(disclosure?.kind).toBe('unreadable');
                    if (disclosure?.kind !== 'unreadable') throw new Error('Expected the policy retry');
                    policyAvailable = true;
                    await act(async () => disclosure.retry());
                    await flushHookEffects({ cycles: 4, turns: 8 });
                    expect(policyCalls()).toHaveLength(2);
                }
                expect(hook.getCurrent().retentionDisclosure).toEqual({
                    kind: 'summary',
                    summary: expect.any(String),
                });
                expect(featureOrigins()).toContain(home);
                for (const [input, init] of [...featureCalls(), ...policyCalls()]) {
                    expect(new URL(String(input)).origin).toBe(home);
                    expect(new Headers(init?.headers).get('authorization')).toBeNull();
                    expect(init?.credentials ?? 'same-origin').toBe('same-origin');
                }
            } finally {
                await hook.unmount();
            }
        },
    );

    it('reuses Welcome verified /v1/features on Create Account for the same current Home (1 total, 0 on click)', async () => {
        const homeA = 'https://home-a.example.test';
        installHomeServer({
            [homeA]: { serverIdentityId: 'srv_home_a', keyChallengeV2: true },
        });
        await upsertAndActivateServer({ serverUrl: homeA, name: 'Home A' });

        const screen = await renderScreen(<PreAuthOnboardingWizardEntry />);
        await flushHookEffects({ cycles: 4, turns: 4 });

        const panel = screen.find((candidate) => (
            candidate.props.authEntryOptions != null
            && typeof candidate.props.onContinueWithHomeAuthentication === 'function'
        ));
        expect(panel).toBeTruthy();
        await vi.waitFor(() => expect(panel!.props.authEntryOptions.serverAvailability).toBe('ready'));
        expect(featureCalls()).toHaveLength(1);

        const projected = panel!.props.authEntryOptions.authenticationActions.find(
            (candidate: { execution: { kind: string } }) => candidate.execution.kind === 'generated_key',
        );
        expect(projected).toBeTruthy();

        const callsBeforeClick = network.mock.calls.length;
        // The press stays the one at work until Home is there, and no Home mounts in this fixture.
        let pressed: Promise<unknown> | undefined;
        await act(async () => {
            pressed = panel!.props.onContinueWithHomeAuthentication({
                ...projected,
                authority: { purpose: 'home', target: panel!.props.authEntryOptions.homeTarget },
                intendedHome: panel!.props.authEntryOptions.homeTarget,
            }, { signal: new AbortController().signal });
        });
        await vi.waitFor(() => expect(authMock.loginWithCredentials).toHaveBeenCalledTimes(1));
        await act(async () => {
            cancelHomeArrival();
            await pressed;
        });
        // Cost contract: 1 GET /v1/features on Welcome, 0 redundant re-probes on click.
        expect(featureCalls()).toHaveLength(1);
        const clickPaths = network.mock.calls
            .slice(callsBeforeClick)
            .map(([input]) => new URL(String(input)).pathname)
            .filter((path) => path !== '/health');
        expect(clickPaths).not.toContain('/v1/features');
        expect(clickPaths).toEqual(['/v1/auth/challenge', '/v1/auth', '/v1/account/encryption']);
    });

    it('reuses the verified Welcome feature observation when recovering on the same Home', async () => {
        const home = 'https://recovery-home.example.test';
        installHomeServer({
            [home]: { serverIdentityId: 'srv_recovery_home', allowRecoveryLogin: true },
        });
        await upsertAndActivateServer({ serverUrl: home, name: 'Recovery Home' });

        const screen = await renderScreen(<PreAuthOnboardingWizardEntry />);
        const panel = screen.find(candidate => candidate.props.authEntryOptions != null
            && typeof candidate.props.onContinueWithHomeAuthentication === 'function');
        expect(panel).toBeTruthy();
        await vi.waitFor(() => expect(panel!.props.authEntryOptions.verifiedServerFeatures).toBeDefined());
        await screen.pressByTestIdAsync('welcome-scan-existing-home');
        await vi.waitFor(() => {
            expect(screen.findByTestId('restore-manual-secret-input') ?? screen.findByTestId('restore-open-manual')).toBeTruthy();
        });
        if (!screen.findByTestId('restore-manual-secret-input')) {
            await screen.pressByTestIdAsync('restore-open-manual');
        }
        await vi.waitFor(() => expect(screen.findByTestId('restore-manual-secret-input')).toBeTruthy());
        await act(async () => screen.changeTextByTestId(
            'restore-manual-secret-input', encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
        ));

        // This Home holds the Account unencrypted, which the person accepts before a recovery key signs in to it.
        modalConfirmMock.mockResolvedValueOnce(true);
        const callsBeforeSubmit = network.mock.calls.length;
        await screen.pressByTestIdAsync('restore-manual-submit');
        await vi.waitFor(() => expect(authMock.loginWithCredentials).toHaveBeenCalledTimes(1));
        const requests = network.mock.calls.slice(callsBeforeSubmit).map(([input]) => new URL(String(input)));
        const authPaths = requests.filter(url => url.origin === home).map(url => url.pathname);
        const challengeIndex = authPaths.indexOf('/v1/auth/challenge');
        expect(challengeIndex).toBeGreaterThanOrEqual(0);
        expect(authPaths.indexOf('/v1/auth')).toBeGreaterThan(challengeIndex);
        expect(authPaths.indexOf('/v1/account/encryption/currentness')).toBeGreaterThan(authPaths.indexOf('/v1/auth'));
        expect(authPaths.slice(0, challengeIndex)).not.toContain('/v1/features');
    });

    it('keeps a recovery key typed before the Home first answers, and clears it for another Home', async () => {
        const home = 'https://first-visit.example.test';
        const otherHome = 'https://other-visit.example.test';
        installHomeServer({
            [home]: { serverIdentityId: 'srv_first_visit', allowRecoveryLogin: true },
            [otherHome]: { serverIdentityId: 'srv_other_visit', allowRecoveryLogin: true },
        });
        const answer = network.getMockImplementation()!;
        const firstAnswer = createDeferred<void>();
        network.mockImplementation(async (input, init) => {
            if (new URL(String(input)).href.startsWith(`${home}/v1/features`)) await firstAnswer.promise;
            return answer(input, init);
        });
        const opened = await upsertAndActivateServer({ serverUrl: home });

        const screen = await renderScreen(<PreAuthOnboardingWizardEntry />);
        await screen.pressByTestIdAsync('welcome-scan-existing-home');
        await vi.waitFor(() => expect(screen.findByTestId('restore-open-manual')).toBeTruthy());
        await screen.pressByTestIdAsync('restore-open-manual');
        await vi.waitFor(() => expect(screen.findByTestId('restore-manual-secret-input')).toBeTruthy());
        const typedKey = () => screen.findByTestId('restore-manual-secret-input')?.props.value;
        await act(async () => screen.changeTextByTestId('restore-manual-secret-input', 'synthetic-draft'));
        expect(getActiveServerSnapshot().serverId).toBe(opened.id);

        // The welcome's own features read names the Home, so its profile moves from its address to that identity.
        await act(async () => { firstAnswer.resolve(); });
        await vi.waitFor(() => expect(
            screen.find(candidate => candidate.props.verifiedServerFeatures != null), 'the key form received the answer',
        ).toBeTruthy());
        await flushHookEffects();
        expect(getActiveServerSnapshot().serverId).toBe('srv_first_visit');
        expect(opened.id).not.toBe('srv_first_visit');
        expect(typedKey()).toBe('synthetic-draft');

        await act(async () => { await upsertAndActivateServer({ serverUrl: otherHome }); });
        await vi.waitFor(() => expect(typedKey()).toBe(''));
    });

    it('reuses Welcome verified /v1/features for a descriptor-backed enrollment transport on the same Home', async () => {
        const canonical = 'http://localhost:3010';
        const transportOrigin = 'https://srv-desc.example.test';
        installHomeServer({
            [transportOrigin]: {
                serverIdentityId: 'srv_desc',
                canonicalServerUrl: canonical,
                keyChallengeV2: true,
            },
        });
        const profile = await adoptHomeProfile({
            descriptor: homeConnectionDescriptorFixture({
                v: 1,
                homeServerIdentityId: 'srv_desc',
                canonicalServerUrl: canonical,
                revision: 1,
                endpoints: [{ kind: 'https', url: transportOrigin }],
            }),
            source: 'qr',
            descriptorAuthority: 'advisory',
        });
        await setActiveServer({ serverId: profile.id, scope: 'device' });

        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
        expect(featureCalls()).toHaveLength(1);

        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(profile.id),
            loginWithCredentials,
            returnTo: '/',
            transport: hook.getCurrent().homeTransport,
            verifiedServerFeatures: hook.getCurrent().verifiedServerFeatures,
        });

        expect(loginWithCredentials).toHaveBeenCalledTimes(1);
        expect(featureCalls()).toHaveLength(1);
        await hook.unmount();
    });

    it('NEVER reuses Home A verified snapshot when authenticating against a different Home URL (Home B)', async () => {
        const homeA = 'https://home-a.example.test';
        const homeB = 'https://home-b.example.test';
        installHomeServer({
            [homeA]: { serverIdentityId: 'srv_home_a', keyChallengeV2: true },
            [homeB]: { serverIdentityId: 'srv_home_b', keyChallengeV2: true },
        });
        const profileB = await adoptHomeProfile({
            descriptor: {
                serverUrl: homeB,
                canonicalServerUrl: homeB,
                homeServerIdentityId: 'srv_home_b',
            },
            source: 'url',
        });
        await upsertAndActivateServer({ serverUrl: homeA, name: 'Home A' });

        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
        expect(featureOrigins()).toEqual([homeA]);
        const homeAVerified = hook.getCurrent().verifiedServerFeatures;
        expect(homeAVerified).toBeDefined();

        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(profileB.id),
            loginWithCredentials,
            returnTo: '/',
            verifiedServerFeatures: homeAVerified,
        });

        expect(loginWithCredentials).toHaveBeenCalledTimes(1);
        expect(featureOrigins()).toEqual([homeA, homeB]);
        await hook.unmount();
    });

    it('clears Home A verified snapshot immediately when Welcome switches to Home B', async () => {
        const homeA = 'https://home-a.example.test';
        const homeB = 'https://home-b.example.test';
        installHomeServer({
            [homeA]: { serverIdentityId: 'srv_home_a', keyChallengeV2: true },
            [homeB]: { serverIdentityId: 'srv_home_b', keyChallengeV2: true },
        });
        await upsertAndActivateServer({ serverUrl: homeA, name: 'Home A' });
        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
        expect(hook.getCurrent().verifiedServerFeatures?.endpointUrl).toBe(homeA);

        await act(async () => {
            await upsertAndActivateServer({ serverUrl: homeB, name: 'Home B' });
        });
        await vi.waitFor(() => expect(hook.getCurrent().verifiedServerFeatures?.endpointUrl).toBe(homeB));
        expect(featureOrigins()).toEqual([homeA, homeB]);
        await hook.unmount();
    });

    it('re-probes /v1/features when the verified snapshot was expired by reconnect or deleted', async () => {
        const homeA = 'https://home-a.example.test';
        installHomeServer({
            [homeA]: { serverIdentityId: 'srv_home_a', keyChallengeV2: true },
        });
        await upsertAndActivateServer({ serverUrl: homeA, name: 'Home A' });
        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
        const verified = hook.getCurrent().verifiedServerFeatures;
        expect(verified).toBeDefined();
        expect(featureCalls()).toHaveLength(1);

        // Expire via the canonical reconnect owner (unmounted so no background listener auto-refreshes).
        const profileId = getActiveServerSnapshot().serverId;
        await hook.unmount();
        expireServerFeaturesSnapshotForReconnect({ serverId: profileId });

        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(profileId),
            loginWithCredentials,
            returnTo: '/',
            verifiedServerFeatures: verified,
        });
        expect(loginWithCredentials).toHaveBeenCalledTimes(1);
        expect(featureCalls()).toHaveLength(2);

        // Deleting the canonical cache entry must also force a fresh probe.
        deleteServerFeaturesSnapshot({ serverId: profileId });
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(profileId),
            loginWithCredentials,
            returnTo: '/',
            verifiedServerFeatures: verified,
        });
        expect(featureCalls()).toHaveLength(3);
    });

    it('re-probes /v1/features when Welcome only holds a degraded retained-on-error snapshot', async () => {
        const homeA = 'https://home-a.example.test';
        let featuresStatus = 503;
        network.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/health') return json({ status: 'ok' });
            if (url.pathname === '/v1/auth/entry') return new Response('', { status: 503 });
            if (url.pathname === '/v2/retention-policy') return new Response('', { status: 503 });
            if (url.pathname === '/v1/features') {
                if (featuresStatus !== 200) return new Response('', { status: featuresStatus });
                return json(buildFeaturesPayload({
                    canonicalServerUrl: homeA,
                    serverIdentityId: 'srv_home_a',
                    keyChallengeV2: true,
                }));
            }
            if (url.pathname === '/v1/auth/challenge') {
                return json({
                    challengeId: 'challenge-srv_home_a',
                    nonce: 'nonce-srv_home_a',
                    issuedAt: new Date().toISOString(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: homeA, serverIdentityId: 'srv_home_a' },
                });
            }
            if (url.pathname === '/v1/auth') return json({ token: bearerFor('acct-a') });
            if (url.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
            return new Response('', { status: 404 });
        });

        const profile = await adoptHomeProfile({
            descriptor: { serverUrl: homeA, canonicalServerUrl: homeA, homeServerIdentityId: 'srv_home_a' },
            source: 'url',
        });
        await setActiveServer({ serverId: profile.id, scope: 'device' });

        // Seed an expired snapshot, then fail live refresh with 503 so serverFeaturesClient
        // retains the last-known snapshot while marking transientRetryAtByHome.
        primeServerFeaturesSnapshot({
            serverId: profile.id,
            snapshot: {
                status: 'ready',
                serverIdentityId: 'srv_home_a',
                features: buildFeaturesPayload({
                    canonicalServerUrl: homeA,
                    serverIdentityId: 'srv_home_a',
                    keyChallengeV2: true,
                }),
            },
        });
        expireServerFeaturesSnapshotForReconnect({ serverId: profile.id });

        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(hook.getCurrent().serverAvailability).toBe('ready');
        const featuresBeforeClick = featureCalls().length;
        expect(featuresBeforeClick).toBe(1);

        // Now Home recovers; clicking Create Account must NOT trust the retained-on-error snapshot.
        featuresStatus = 200;
        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(profile.id),
            loginWithCredentials,
            returnTo: '/',
            verifiedServerFeatures: hook.getCurrent().verifiedServerFeatures,
        });

        expect(loginWithCredentials).toHaveBeenCalledTimes(1);
        expect(featureCalls()).toHaveLength(featuresBeforeClick + 1);
        await hook.unmount();
    });

    it('asks an upgraded Home again when the remembered answer offered no challenge', async () => {
        const homeA = 'https://home-a.example.test';
        let upgradedToV2 = false;
        network.mockImplementation(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/health') return json({ status: 'ok' });
            if (url.pathname === '/v1/auth/entry') return new Response('', { status: 404 });
            if (url.pathname === '/v2/retention-policy') return new Response('', { status: 503 });
            if (url.pathname === '/v1/features') {
                return json(buildFeaturesPayload({
                    canonicalServerUrl: homeA,
                    serverIdentityId: 'srv_home_a',
                    keyChallengeV2: upgradedToV2,
                }));
            }
            if (url.pathname === '/v1/auth/challenge') {
                return json({
                    challengeId: 'challenge-upgraded',
                    nonce: 'nonce-upgraded',
                    issuedAt: new Date().toISOString(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: homeA, serverIdentityId: 'srv_home_a' },
                });
            }
            if (url.pathname === '/v1/auth') return json({ token: bearerFor('acct-upgraded') });
            if (url.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
            return new Response('', { status: 404 });
        });

        await upsertAndActivateServer({ serverUrl: homeA, name: 'Home A' });
        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
        expect(featureCalls()).toHaveLength(1);

        // The Home is upgraded between Welcome load and clicking Create Account.
        upgradedToV2 = true;
        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(getActiveServerSnapshot().serverId),
            loginWithCredentials,
            returnTo: '/',
            verifiedServerFeatures: hook.getCurrent().verifiedServerFeatures,
        });

        expect(loginWithCredentials).toHaveBeenCalledTimes(1);
        // One initial Welcome probe and one live probe at the click.
        expect(featureCalls()).toHaveLength(2);
        await hook.unmount();
    });

    it('re-probes cleanly when authGetTokenAtEndpoint receives a verified snapshot with a different serverIdentityId', async () => {
        const homeB = 'https://home-b.example.test';
        installHomeServer({
            [homeB]: { serverIdentityId: 'srv_home_b', keyChallengeV2: true },
        });
        const wrongHomeSnapshot = {
            status: 'ready' as const,
            serverIdentityId: 'srv_home_a',
            features: buildFeaturesPayload({
                canonicalServerUrl: 'https://home-a.example.test',
                serverIdentityId: 'srv_home_a',
                keyChallengeV2: true,
            }),
        };

        const credentials = await authGetTokenAtEndpoint({
            endpointUrl: homeB,
            canonicalServerUrl: homeB,
            serverIdentityId: 'srv_home_b',
            secret: new Uint8Array(32).fill(5),
            verifiedServerFeaturesSnapshot: wrongHomeSnapshot,
        });

        expect(credentials.token).toBeTruthy();
        expect(featureOrigins()).toEqual([homeB]);
    });

    it('re-probes cleanly when transport runtimeOrigin differs from the verified Welcome observation', async () => {
        const canonical = 'http://localhost:3010';
        const originA = 'https://origin-a.example.test';
        const originB = 'https://origin-b.example.test';
        installHomeServer({
            [originA]: { serverIdentityId: 'srv_desc_rt', canonicalServerUrl: canonical, keyChallengeV2: true },
            [originB]: { serverIdentityId: 'srv_desc_rt', canonicalServerUrl: canonical, keyChallengeV2: true },
        });
        const profile = await adoptHomeProfile({
            descriptor: homeConnectionDescriptorFixture({
                v: 1,
                homeServerIdentityId: 'srv_desc_rt',
                canonicalServerUrl: canonical,
                revision: 1,
                endpoints: [{ kind: 'https', url: originA }],
            }),
            source: 'qr',
            descriptorAuthority: 'advisory',
        });
        await setActiveServer({ serverId: profile.id, scope: 'device' });

        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
        expect(featureOrigins()).toEqual([originA]);

        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(profile.id),
            loginWithCredentials,
            returnTo: '/',
            transport: { runtimeOrigin: originB },
            verifiedServerFeatures: hook.getCurrent().verifiedServerFeatures,
        });

        expect(loginWithCredentials).toHaveBeenCalledTimes(1);
        expect(featureOrigins()).toEqual([originA, originB]);
        await hook.unmount();
    });

    it('does not expose a verified snapshot for an unsupported (404) legacy Home and still probes on direct auth', async () => {
        const legacyHome = 'https://legacy-home.example.test';
        installHomeServer({
            [legacyHome]: { serverIdentityId: 'srv_legacy', keyChallengeV2: false, featuresStatus: 404 },
        });
        const profile = await adoptHomeProfile({
            descriptor: { serverUrl: legacyHome, canonicalServerUrl: legacyHome, homeServerIdentityId: 'srv_legacy' },
            source: 'url',
        });
        await setActiveServer({ serverId: profile.id, scope: 'device' });

        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('legacy'));
        expect(hook.getCurrent().verifiedServerFeatures).toBeUndefined();
        expect(featureCalls()).toHaveLength(1);
        await hook.unmount();

        // Direct call without Welcome verified snapshot still probes cleanly.
        const directHome = 'https://direct-home.example.test';
        installHomeServer({
            [directHome]: { serverIdentityId: 'srv_direct', keyChallengeV2: true },
        });
        const directProfile = await adoptHomeProfile({
            descriptor: { serverUrl: directHome, canonicalServerUrl: directHome, homeServerIdentityId: 'srv_direct' },
            source: 'url',
        });
        network.mockClear();
        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(directProfile.id),
            loginWithCredentials,
            returnTo: '/',
        });
        expect(loginWithCredentials).toHaveBeenCalledTimes(1);
        expect(featureOrigins()).toEqual([directHome]);
    });

    it('asks a downgraded Home again (404 challenge) without signing for it, and does not retry 403 signup-disabled', async () => {
        const homeA = 'https://home-a.example.test';
        let downgraded = false;
        let authPosts = 0;
        let signupDisabled = false;
        network.mockImplementation(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/health') return json({ status: 'ok' });
            if (url.pathname === '/v1/auth/entry') return new Response('', { status: 404 });
            if (url.pathname === '/v2/retention-policy') return new Response('', { status: 503 });
            if (url.pathname === '/v1/features') {
                return json(buildFeaturesPayload({
                    canonicalServerUrl: homeA,
                    serverIdentityId: 'srv_home_a',
                    keyChallengeV2: !downgraded,
                }));
            }
            if (url.pathname === '/v1/auth/challenge') {
                if (downgraded) return new Response('', { status: 404 });
                return json({
                    challengeId: 'challenge-srv_home_a',
                    nonce: 'nonce-srv_home_a',
                    issuedAt: new Date().toISOString(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: homeA, serverIdentityId: 'srv_home_a' },
                });
            }
            if (url.pathname === '/v1/auth') {
                authPosts += 1;
                if (signupDisabled) return json({ error: 'signup-disabled' }, 403);
                return json({ token: bearerFor('acct-downgraded') });
            }
            if (url.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
            return new Response('', { status: 404 });
        });

        await upsertAndActivateServer({ serverUrl: homeA, name: 'Home A' });
        const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
        await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
        const verified = hook.getCurrent().verifiedServerFeatures;
        expect(featureCalls()).toHaveLength(1);

        // 403 signup-disabled must NOT silently retry /v1/auth.
        signupDisabled = true;
        const retryServerCheck = vi.fn();
        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(getActiveServerSnapshot().serverId),
            loginWithCredentials,
            returnTo: '/',
            verifiedServerFeatures: verified,
            retryServerCheck,
        });
        expect(authPosts).toBe(1);
        expect(retryServerCheck).toHaveBeenCalledTimes(1);
        expect(loginWithCredentials).not.toHaveBeenCalled();

        // A downgraded Home answers 404 to the challenge: its live answer offers none, so nothing is signed.
        signupDisabled = false;
        downgraded = true;
        const featuresBeforeDowngrade = featureCalls().length;
        await executeHomeAuthentication({
            request: createGeneratedKeyRequest(getActiveServerSnapshot().serverId),
            loginWithCredentials,
            returnTo: '/',
            verifiedServerFeatures: verified,
        });
        expect(authPosts).toBe(1);
        expect(loginWithCredentials).not.toHaveBeenCalled();
        expect(featureCalls()).toHaveLength(featuresBeforeDowngrade + 1);
        await hook.unmount();
    });
});
