import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';

import { projectAuthEntryMethodCapabilities } from '@/auth/capabilities/authMethodCapabilities';
import { AuthEntryProjectionV1Schema, AuthEntryRequestV1Schema, type AuthEntryActionV1 } from '@happier-dev/protocol/auth/entry';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';


const nativeStorage = new Map<string, string>();
const boundary = vi.hoisted(() => ({
    request: vi.fn(), openURL: vi.fn(async (_url: string) => {}), platformOS: 'web' as 'web' | 'ios' | 'android',
    certificateOrigin: null as string | null,
}));

installTokenStorageWebPlatformMocks({ reactNative: async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { get OS() { return boundary.platformOS; } }, Linking: { openURL: boundary.openURL } });
}, secureStore: async () => ({
    getItemAsync: async (key: string) => nativeStorage.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { nativeStorage.set(key, value); },
    deleteItemAsync: async (key: string) => { nativeStorage.delete(key); },
}) });
installTokenStorageTestIsolation('home-authentication-flow');

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async readBinding(origin: string) {
            return origin === boundary.certificateOrigin
                ? { status: 'available', locked: false, managed: false, label: 'My work certificate', issuer: 'Work CA', expiresAt: null }
                : null;
        },
        async prepareBinding() { return { status: 'unbound' }; },
        async startEndpoint() { throw new Error('The system browser must present its own certificate'); },
        async stopEndpoint() {},
        async isEndpointListening() { return false; },
        addListener() { return { remove() {} }; },
    },
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key, params) => key === 'settingsAccount.accountServiceOAuth.browserWait.title' ? String(params?.provider)
            : key === 'welcome.boundCertificateDescription' ? String(params?.certificate) : key,
    });
});
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { Animated } = await import('react-native');
const { renderScreen } = await import('@/dev/testkit');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { AuthProvider, InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { setReducedMotionPreferenceOverride } = await import('@/hooks/ui/useReducedMotionPreference');
const { dispatchEscapeToLayerStack } = await import('@/keyboard/escape');
const { StepMotionStage } = await import('@/components/ui/motion/stepMotion/StepMotionStage');
const { Icon } = await import('@/components/ui/icons/Icon');
const { HomeAuthenticationFlow } = await import('./HomeAuthenticationFlow');
const { AuthRouteStepFrame } = await import('@/components/onboarding/ui/AuthRouteStepFrame');
const { HomeSignInPane } = await import('@/components/homes/journeys/alreadyUse/HomeSignInPane');
const { JourneyPanePresentationContext } = await import('@/components/homes/journeys/alreadyUse/journeyPaneKit');
const { getServerProfileById, setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');

function actionFromEntry(action: Extract<AuthEntryActionV1, { kind: 'authenticate' }>) {
    return projectAuthEntryMethodCapabilities({
        v: 1, state: 'ready', scope: { kind: 'home' }, actions: [action], autoRedirect: null,
    }).authenticationActions[0]!;
}
const keyAction = actionFromEntry({ kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed', origin: 'home', presentation: { displayName: 'Secret key' } });
const passwordAction = actionFromEntry({ kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'either', origin: 'home',
    presentation: { displayName: 'Email and password' } });
const oauthAction = actionFromEntry({ kind: 'authenticate', methodId: 'team-oidc', action: 'connect', mode: 'either', origin: 'home',
    presentation: { displayName: 'Acme SSO' } });
const mtlsAction = actionFromEntry({ kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home',
    presentation: { displayName: 'Certificate' } });

describe('HomeAuthenticationFlow', () => {
    let restoreStorage: () => void;
    let restoreLocks: () => void;
    beforeEach(() => {
        boundary.platformOS = 'web';
        boundary.certificateOrigin = null;
        nativeStorage.clear();
        restoreStorage = installLocalStorageMock().restore;
        restoreLocks = installWebLockManagerMock().restore;
        boundary.request.mockReset();
        setRuntimeFetch(boundary.request);
        boundary.request.mockImplementation(async () => Response.json({ error: 'signup-disabled' }, { status: 403 }));
        boundary.openURL.mockClear();
    });
    afterEach(() => { setReducedMotionPreferenceOverride(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); restoreLocks(); restoreStorage(); });

    it('offers the browser inside the advertised certificate method and opens the exact approved gateway', async () => {
        const gateway = 'https://home.example.test:8443/happier';
        boundary.platformOS = 'ios';
        boundary.certificateOrigin = new URL(gateway).origin;
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'trusted_enrollment',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: gateway,
                        revision: 1,
                        endpoints: [{ kind: 'https', url: gateway }],
                    },
                }}
                actions={[mtlsAction, keyAction]}
                returnTo="/setup/wizard"
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider>);
        const method = 'home-auth-mtls-login-keyless';
        expect(screen.findByTestId(`${method}-subtitle`)?.props.children).toBe('My work certificate');
        expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).toBeTruthy();
        await screen.pressByTestIdAsync(`${method}-browser`);

        expect(boundary.openURL).toHaveBeenCalledOnce();
        const handoff = new URL(boundary.openURL.mock.calls[0]![0]);
        expect(handoff.origin + handoff.pathname).toBe(gateway + '/v1/auth/mtls/start');
        expect(screen.findByTestId('oauth-browser-wait-back')).toBeTruthy();
        expect(boundary.request).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('passes the saved Home auth entry through to the certificate browser choice in the sign-in sheet', async () => {
        const gateway = 'https://saved-home.example.test:8443/happier';
        const homeId = 'srv_saved_certificate_home';
        boundary.platformOS = 'ios';
        boundary.certificateOrigin = new URL(gateway).origin;
        await upsertServerProfile({ serverUrl: gateway, name: 'Work Home' });
        await setServerProfileIdentityForUrl(gateway, homeId);
        const profile = getServerProfileById(homeId)!;
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: gateway },
            serverIdentity: { serverIdentityId: homeId },
        } });
        const entry = AuthEntryProjectionV1Schema.parse({
            v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
            actions: [{
                kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home',
                presentation: { displayName: 'Certificate' },
            }],
        });
        const readEntry = vi.fn();
        boundary.request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.href === `${gateway}/v1/features`) return Response.json(features);
            if (url.href === `${gateway}/v1/auth/entry`) {
                readEntry(AuthEntryRequestV1Schema.parse(JSON.parse(String(init?.body))));
                return Response.json(entry);
            }
            return new Response(null, { status: 404 });
        });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <JourneyPanePresentationContext.Provider value="sheet">
                <HomeSignInPane profile={profile} onDone={vi.fn()} onBack={vi.fn()} onPrimaryChange={vi.fn()} />
            </JourneyPanePresentationContext.Provider>
        </AuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('welcome-way-mtls')).toBeTruthy());
            expect(readEntry).toHaveBeenCalledWith({ v: 1, scope: { kind: 'home' } });
            await vi.waitFor(() => expect(screen.findByTestId('home-auth-mtls-login-keyless-browser')).toBeTruthy());
            await screen.pressByTestIdAsync('home-auth-mtls-login-keyless-browser');
            expect(boundary.openURL).toHaveBeenCalledOnce();
            const handoff = new URL(boundary.openURL.mock.calls[0]![0]);
            expect(handoff.origin + handoff.pathname).toBe(`${gateway}/v1/auth/mtls/start`);
            expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(gateway, { serverId: homeId })).value)
                .toMatchObject({ provider: 'mtls', serverUrl: gateway, returnTo: '/' });
        } finally {
            await screen.unmount();
        }
    });

    it('returns from exact key entry to the admitted method chooser', async () => {
        setReducedMotionPreferenceOverride(true);
        const animate = vi.spyOn(Animated, 'timing');
        const screen = await renderScreen(<StepMotionStage><AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'account_directory',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: 'https://home.example.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                    },
                }}
                actions={[keyAction]}
                returnTo="/setup/wizard"
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider></StepMotionStage>);

        await screen.pressByTestIdAsync('home-auth-key_challenge-login-keyed');
        expect(screen.findByTestId('home-auth-key-back')).toBeTruthy();
        expect(animate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 200 }));

        animate.mockClear();
        await screen.pressByTestIdAsync('home-auth-key-back');
        expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).toBeTruthy();
        expect(animate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 200 }));

        await screen.pressByTestIdAsync('home-auth-key_challenge-login-keyed');
        await React.act(async () => {
            expect(dispatchEscapeToLayerStack({ key: 'Escape', target: { tagName: 'INPUT' } })).toBe(true);
        });
        expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).toBeTruthy();
        await screen.unmount();
    });

    it.each([
        { signedIn: true, way: 'home-auth-key_challenge-login-keyed', ownBack: 'home-auth-key-back' },
        { signedIn: true, way: 'home-auth-email_password-login-either', ownBack: 'email-password-back' },
        { signedIn: false, way: 'home-auth-key_challenge-login-keyed', ownBack: 'home-auth-key-back' },
        { signedIn: false, way: 'home-auth-email_password-login-either', ownBack: 'email-password-back' },
    ])('uses the step\'s one Back, first to the ways in and then out: $way, signed in $signedIn', async ({ signedIn, way, ownBack }) => {
        setReducedMotionPreferenceOverride(true);
        const onBack = vi.fn();
        const screen = await renderScreen(<StepMotionStage><InjectedAuthProvider credentials={signedIn ? { token: 'ended', secret: 'secret' } : null}>
            <AuthRouteStepFrame testID="sign-in-again" title="Sign in again" onBack={onBack}>
                <HomeAuthenticationFlow
                    target={{ kind: 'descriptor', authority: 'account_directory', descriptor: {
                        v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: 'https://home.example.test', revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                    } }}
                    actions={[keyAction, passwordAction]}
                    returnTo="/"
                    onAuthenticated={vi.fn()}
                    onBack={onBack}
                    showBackAction={false}
                    methodsLayout="doorAndWays"
                />
            </AuthRouteStepFrame>
        </InjectedAuthProvider></StepMotionStage>);
        await screen.pressByTestIdAsync(way);
        expect(screen.findByTestId(ownBack)).toBeNull();

        const stepBack = signedIn ? 'sign-in-again-back' : 'unauth-shell-back-chevron';
        await screen.pressByTestIdAsync(stepBack);
        expect(onBack).not.toHaveBeenCalled();
        expect(screen.findByTestId(way)).not.toBeNull();
        await screen.pressByTestIdAsync(stepBack);
        expect(onBack).toHaveBeenCalledTimes(1);
        await screen.unmount();
    });

    it('opens a chosen key form directly, leaving the step\'s own back as the only way out', async () => {
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'account_directory',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: 'https://home.example.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                    },
                }}
                actions={[keyAction]}
                openChosenAction
                returnTo="/setup/wizard"
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider>);

        expect(screen.findByTestId('restore-manual-secret-input')).not.toBeNull();
        expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).toBeNull();
        expect(screen.findByTestId('home-auth-key-back')).toBeNull();
    });

    it('runs a chosen one-tap action on arrival, so the person\'s one tap is the only tap', async () => {
        const generatedKeyAction = actionFromEntry({ kind: 'authenticate', methodId: 'key_challenge',
            action: 'provision', mode: 'keyed', origin: 'home', presentation: { displayName: 'Secret key' } });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'account_directory',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: 'https://home.example.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                    },
                }}
                actions={[generatedKeyAction]}
                openChosenAction
                returnTo="/teams/team-1/sign-in?serverId=srv_home"
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider>);

        await vi.waitFor(() => expect(boundary.request).toHaveBeenCalled());
        expect(boundary.request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/v1/features']);
        // The run did not finish: the step says so and offers the retry, with no Back card beside its own back.
        await vi.waitFor(() => expect(screen.findByTestId('home-auth-certificate-retry')).toBeTruthy());
        expect(screen.findByTestId('home-auth-back')).toBeNull();
    });

    it('names a lone way behind the door in words and runs it; several ways stay marks named for assistive tech', async () => {
        // The App runs on this Home's own address, so its certificate request needs no browser handoff.
        vi.stubGlobal('location', new URL('https://home.example.test/sign-in'));
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: 'https://home.example.test' },
            serverIdentity: { serverIdentityId: 'srv_home' },
        } });
        boundary.request.mockImplementation(async (input) => String(input).endsWith('/v1/features')
            ? Response.json(features) : Response.json({ error: 'refused' }, { status: 403 }));
        const render = (actions: readonly (typeof keyAction)[]) => renderScreen(<AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'account_directory',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: 'https://home.example.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                    },
                }}
                actions={actions} methodsLayout="doorAndWays" returnTo="/" onAuthenticated={vi.fn()} onBack={vi.fn()} />
        </AuthProvider>);
        const wayId = 'home-auth-mtls-login-keyless';
        const visibleWords = (node: { findAll: (predicate: (candidate: { props: { children?: unknown } }) => boolean) => { props: { children?: unknown } }[] }) =>
            node.findAll(candidate => typeof candidate.props.children === 'string').map(candidate => candidate.props.children).join(' ');

        const { t } = await import('@/text');
        const methodName = t('welcome.signInWithCertificate');
        // The method's name is what the person reads beside the door.
        const lone = await render([keyAction, mtlsAction]);
        expect(lone.findByTestId(wayId)?.props.accessibilityLabel).toBe(methodName);
        expect(visibleWords(lone.findByTestId(wayId)!)).toContain('Certificate');
        await lone.pressByTestIdAsync(wayId);
        // The Home proves who it is before the certificate is used.
        const requested = boundary.request.mock.calls.map(([url]) => String(url));
        expect(requested[0]).toBe('https://home.example.test/v1/features');
        expect(requested.filter((url) => url.includes('/v1/auth/'))).toEqual(['https://home.example.test/v1/auth/mtls']);
        await lone.unmount();

        const several = await render([keyAction, oauthAction, mtlsAction]);
        expect(several.findByTestId(wayId)?.props.accessibilityLabel).toBe(methodName);
        expect(visibleWords(several.findByTestId(wayId)!)).not.toContain('Certificate');
        await several.unmount();
    });

    it.each([
        { creates: ['keyed', 'keyless'] as const, listed: ['login-keyless'] },
        { creates: ['either'] as const, listed: ['login-keyless'] },
        { creates: ['keyed'] as const, listed: ['login-keyless', 'provision-keyed'] },
        { creates: ['keyless'] as const, listed: ['login-keyless'] },
        // The browser return of a Team sign-in has no choice of Account, so both stay named.
        { creates: ['keyed', 'keyless'] as const, team: true, listed: ['login-keyless', 'provision-keyed'] },
    ])('lists a certificate once unless it only adds encrypted Accounts (creates: $creates, Team: $team)', async ({ creates, team, listed }) => {
        const certificate = (action: 'login' | 'provision', mode: 'keyed' | 'keyless' | 'either') => actionFromEntry({
            kind: 'authenticate', methodId: 'mtls', action, mode, origin: 'home', presentation: { displayName: 'Certificate' } });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{ kind: 'descriptor', authority: 'trusted_enrollment', descriptor: {
                    v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: 'https://home.example.test', revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                } }}
                actions={[certificate('login', 'keyless'), ...creates.map((mode) => certificate('provision', mode))]}
                teamAdmission={team ? { teamId: 'team-1', accountSelection: 'current' } : undefined}
                returnTo="/" onAuthenticated={vi.fn()} onBack={vi.fn()} />
        </AuthProvider>);
        expect(screen.findByTestId('home-auth-mtls-login-keyless')?.props.accessibilityLabel).toBe('welcome.signInWithCertificate');
        const shown = ['login-keyless', 'provision-keyed', 'provision-keyless', 'provision-either']
            .filter((way) => screen.findByTestId(`home-auth-mtls-${way}`) !== null);
        expect(shown).toEqual(listed);
        await screen.unmount();
    });

    it('does not run any action on arrival when the caller did not choose one', async () => {
        await renderScreen(<AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'account_directory',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: 'https://home.example.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                    },
                }}
                actions={[oauthAction]}
                returnTo="/teams/team-1/sign-in?serverId=srv_home"
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider>);

        expect(boundary.request).not.toHaveBeenCalled();
        expect(boundary.openURL).not.toHaveBeenCalled();
    });

    it.each([
        ['ios', 'github', false, 'GitHub', 'github-logo'],
        ['ios', 'acme-oidc', false, 'Acme SSO', 'shield-check'],
        ['android', 'vercel', false, 'Vercel', 'globe'],
        ['tauri', 'github', true, 'GitHub', 'github-logo'],
        ['tauri', 'acme-oidc', true, 'Acme SSO', 'shield-check'],
        ['tauri', 'github', false, 'GitHub', 'github-logo'],
    ] as const)(
    'opens Home sign-in on %s for %s (desktop callback negotiated: %s)', async (host, providerId, desktopCallback, displayName, iconHint) => {
        // The desktop app keeps the started sign-in in its own secure storage.
        const desktopStorage = createDesktopSecureStorageBoundary();
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) =>
            command.startsWith('desktop_secure_storage_') ? desktopStorage.invoke(command, args) : null);
        const sameTab = vi.fn();
        boundary.platformOS = host === 'tauri' ? 'web' : host;
        if (host === 'tauri') {
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
            vi.stubGlobal('window', { location: { assign: sameTab } });
        }
        setReducedMotionPreferenceOverride(true);
        boundary.request.mockImplementation(async () => Response.json({
            url: 'https://github.example.test/authorize',
            ...(desktopCallback ? { desktopAttemptId: 'home-attempt' } : {}),
        }));
        const action = actionFromEntry({ kind: 'authenticate', methodId: providerId, action: 'login', mode: 'keyless', origin: 'home',
            presentation: { displayName, iconHint } });
        const testId = `home-auth-${providerId}-login-keyless`;
        const serverUrl = 'https://home.example.test';
        const serverId = 'srv_home';
        const screen = await renderScreen(<StepMotionStage><AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'account_directory',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: serverId,
                        canonicalServerUrl: serverUrl,
                        revision: 1,
                        endpoints: [{ kind: 'https', url: serverUrl }],
                    },
                }}
                actions={[action]}
                homeLabel="My Home"
                returnTo="/projects/setup"
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider></StepMotionStage>);

        expect(screen.findByTestId(testId)?.findAllByType(Icon).map(icon => icon.props.name)).toContain(iconHint);
        await screen.pressByTestIdAsync(testId);
        if (host === 'tauri') {
            const start = boundary.request.mock.calls.find(([url]) => String(url).includes(`/external/${providerId}/params`));
            expect(new URL(String(start?.[0])).searchParams.get('desktopCallbackScheme')).toBe('happier');
        }
        if (host === 'tauri' && !desktopCallback) {
            expect(sameTab).toHaveBeenCalledExactlyOnceWith('https://github.example.test/authorize');
            expect(screen.findByTestId('oauth-browser-wait-title')).toBeNull();
            return;
        }
        if (desktopCallback) {
            expect(invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url: 'https://github.example.test/authorize' });
            expect(sameTab).not.toHaveBeenCalled();
        } else {
            expect(boundary.openURL).toHaveBeenCalledExactlyOnceWith('https://github.example.test/authorize');
        }
        expect(screen.findByTestId('oauth-browser-wait-title')).toBeTruthy();
        expect(screen.getTextContent()).toContain(displayName);
        expect(screen.findByTestId('oauth-browser-wait')?.findAllByType(Icon).map((icon) => icon.props.name)).toContain(iconHint);
        expect(screen.findByTestId(testId)).toBeNull();
        expect(await TokenStorage.readPendingExternalAuthStateForServerUrl(serverUrl, { serverId }))
            .toMatchObject({ value: { provider: providerId, returnTo: '/projects/setup',
                ...(desktopCallback ? { desktopAttemptId: 'home-attempt' } : {}),
            } });

        await screen.pressByTestIdAsync('oauth-browser-wait-back');
        expect(screen.findByTestId(testId)).toBeTruthy();
        expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(serverUrl, { serverId })).value).toBeNull();
    });

    it('starts one ordinary provider proof when the Home advertises both modes and intents', async () => {
        boundary.platformOS = 'ios';
        boundary.request.mockImplementation(async () => Response.json({ url: 'https://github.example.test/authorize' }));
        const serverUrl = 'https://home.example.test';
        const actions = ([
            ['provision', 'keyed'], ['provision', 'keyless'], ['login', 'keyless'],
        ] as const).map(([action, mode]) => actionFromEntry({ kind: 'authenticate', methodId: 'github', action, mode, origin: 'home',
            presentation: { displayName: 'GitHub' } }));
        const screen = await renderScreen(<StepMotionStage><AuthProvider initialCredentials={null}>
            <HomeAuthenticationFlow
                target={{ kind: 'descriptor', authority: 'account_directory', descriptor: {
                    v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: serverUrl, revision: 1,
                    endpoints: [{ kind: 'https', url: serverUrl }],
                } }}
                actions={actions}
                returnTo="/projects/setup"
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider></StepMotionStage>);

        expect(['provision-keyed', 'provision-keyless', 'login-keyless']
            .flatMap(action => screen.findAllHostsByTestId(`home-auth-github-${action}`))).toHaveLength(1);
        await screen.pressByTestIdAsync('home-auth-github-login-keyless');
        const start = boundary.request.mock.calls.find(([url]) => String(url).includes('/external/github/params'));
        const params = new URL(String(start?.[0])).searchParams;
        expect(params.get('mode')).toBe('keyless');
        expect(params.get('proofHash')).toMatch(/^[a-f0-9]{64}$/);
        expect(boundary.openURL).toHaveBeenCalledExactlyOnceWith('https://github.example.test/authorize');
    });

    it.each(['login', 'connect'] as const)('starts native Team certificate %s and lets the person cancel', async action => {
        boundary.platformOS = 'ios';
        const connect = action === 'connect';
        const credentials = connect ? { token: 'existing-account-token', secret: 'recovered-key' } : null;
        const serverUrl = 'https://home.example.test';
        const serverId = 'srv_home';
        if (credentials) expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentials)).toBe(true);
        boundary.request.mockImplementation(async () => Response.json({
            startUrl: '/v1/auth/mtls/start?request=exact-team',
            ...(connect ? {} : { admissionReference: 'r'.repeat(43) }),
        }));
        const selectedAction = connect
            ? actionFromEntry({ kind: 'authenticate', methodId: 'mtls', action: 'connect', mode: 'keyed', origin: 'home',
                presentation: { displayName: 'Certificate' } })
            : mtlsAction;
        const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>
            <HomeAuthenticationFlow
                target={{
                    kind: 'descriptor',
                    authority: 'account_directory',
                    descriptor: {
                        v: 1,
                        homeServerIdentityId: 'srv_home',
                        canonicalServerUrl: 'https://home.example.test',
                        revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
                    },
                }}
                actions={[selectedAction]}
                returnTo="/teams/team-1/sign-in?target=srv_home"
                teamAdmission={{ teamId: 'team-1', accountSelection: 'current' }}
                onAuthenticated={vi.fn()}
                onBack={vi.fn()}
            />
        </AuthProvider>);

        const actionId = `home-auth-mtls-${action}-${selectedAction.action.mode}`;
        await screen.pressByTestIdAsync(actionId);

        expect(boundary.request.mock.calls.map(([url, init]) => ({
            url: String(url), body: JSON.parse(String(init.body)), authorization: new Headers(init.headers).get('authorization'),
        }))).toEqual([{
            url: 'https://home.example.test/v1/auth/mtls/start',
            authorization: credentials ? `Bearer ${credentials.token}` : null,
            body: {
                returnTo: expect.stringMatching(/:\/\/\/mtls$/), teamId: 'team-1', proofHash: expect.stringMatching(/^[0-9a-f]{64}$/),
                ...(connect ? { purpose: 'account_identity_connect' } : {}),
            },
        }]);
        expect(boundary.openURL).toHaveBeenCalledWith('https://home.example.test/v1/auth/mtls/start?request=exact-team');
        expect(await TokenStorage.readPendingExternalAuthStateForServerUrl('https://home.example.test', { serverId: 'srv_home' }))
            .toMatchObject({ serverMismatch: false, value: { teamContinuation: {
                teamId: 'team-1', ...(connect ? { purpose: 'account_identity_connect' } : { admissionReference: 'r'.repeat(43) }),
            } } });

        await screen.pressByTestIdAsync('oauth-browser-wait-back');
        expect(screen.findByTestId(actionId)).toBeTruthy();
        expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(
            'https://home.example.test', { serverId: 'srv_home' },
        )).value).toBeNull();
        if (connect) {
            await screen.pressByTestIdAsync(actionId);
            expect(boundary.openURL).toHaveBeenCalledTimes(2);
            expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(credentials);
            await screen.pressByTestIdAsync('oauth-browser-wait-back');
        }
    });
});
