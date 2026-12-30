import * as React from 'react';
import { createKeyChallengeIssueFixture } from '@/dev/testkit/fixtures/keyChallengeFixtures';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup, createDeferred, flushHookEffects } from '@/dev/testkit';
import { installTokenStorageTestIsolation } from '@/auth/storage/tokenStorage.testHelpers';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { homeConnectionDescriptorFixture } from '@/dev/testkit/fixtures/homeConnectionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { JourneyPanePresentationContext, type JourneyPanePrimary } from './journeyPaneKit';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const certificate = vi.hoisted(() => ({ origin: '', labels: new Map<string, string>() }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        addListener() { return { remove() {} }; },
        async readBinding(origin: string) {
            const label = certificate.labels.get(origin);
            return label ? { status: 'available', label, issuer: null, expiresAt: null, managed: false, locked: false } : null;
        },
        async prepareBinding(origin: string) {
            return origin === certificate.origin ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'signup-certificate', capability: 'approved-route', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));
installTokenStorageTestIsolation('home-sign-in-signup');
await initializeAuthRouteRuntimeForTests();
const { Modal } = await import('@/modal');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { HomeSignInPane } = await import('./HomeSignInPane');
const { t } = await import('@/text');
const { lastSignInMethodState, onboardingAuthHistoryState } = await import('@/sync/domains/state/onboardingUiState');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');

afterEach(async () => {
    await standardCleanup();
    certificate.origin = '';
    certificate.labels.clear();
    resetRuntimeFetch();
    resetServerFeaturesClientForTests();
    vi.clearAllMocks();
});

it.each(['success', 'refusal', 'leave', 'certificate'] as const)('one First time click settles without replay after %s', async (outcome) => {
    onboardingAuthHistoryState.remove('completed');
    const profile = await profiles.upsertServerProfile({ serverUrl: 'https://signup-loop.example.test', name: 'Signup test' });
    if (outcome === 'certificate') certificate.origin = profile.serverUrl;
    await profiles.setServerProfileIdentityForUrl(profile.serverUrl, 'srv_signup_loop');
    const saved = profiles.getServerProfileById('srv_signup_loop')!;
    const base = createRootLayoutFeaturesResponse();
    const features = createRootLayoutFeaturesResponse({
        features: {
            encryption: { plaintextStorage: { enabled: true } },
            e2ee: { keylessAccounts: { enabled: true } },
        },
        capabilities: {
            server: { canonicalServerUrl: profile.serverUrl },
            serverIdentity: { serverIdentityId: 'srv_signup_loop' },
            auth: {
                ...base.capabilities.auth,
                keyChallenge: { v2: true },
                methods: [{ id: 'key_challenge', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] }],
            },
        },
    });
    let posts = 0;
    let signupSignal: AbortSignal | null | undefined;
    const pendingSignup = createDeferred<Response>();
    const requests: string[] = [];
    const featuresRequestsBeforeSignup: string[] = [];
    let signupStarted = false;
    let signupUsedCertificate = false;
    const token = `x.${Buffer.from(JSON.stringify({ sub: 'signup-loop-account' })).toString('base64url')}.sig`;
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        const path = url.pathname;
        requests.push(path);
        const usedCertificate = url.origin === 'http://127.0.0.1:49152'
            && new Headers(init?.headers).get('x-happier-home-client-certificate-admission') === 'approved-route';
        if (path === '/v1/features') {
            if (!signupStarted) featuresRequestsBeforeSignup.push(usedCertificate ? 'certificate' : 'ordinary');
            return Response.json(features);
        }
        if (path === '/v1/auth/challenge') return Response.json(createKeyChallengeIssueFixture(profile.serverUrl, 'srv_signup_loop'));
        if (path === '/v1/auth' && init?.method === 'POST') {
            signupStarted = true;
            signupUsedCertificate = usedCertificate;
            posts++;
            signupSignal = init.signal;
            // Stop the defective path at the fake network boundary, without creating real Accounts.
            if (posts > 1) return new Promise<Response>(() => {});
            if (outcome === 'refusal') return Response.json({ error: 'signup-disabled' }, { status: 403 });
            if (outcome === 'leave') return pendingSignup.promise;
            return Response.json({ token });
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/auth/ping' || path === '/health') return Response.json({ ok: true });
        return new Response('{}', { status: 404 });
    });
    const done = vi.fn();
    const screen = await renderScreen(
        <AuthProvider initialCredentials={null}>
            <HomeSignInPane profile={saved} onBack={() => {}} onDone={done} />
        </AuthProvider>,
    );
    await vi.waitFor(() => expect(screen.findByTestId('welcome-primary-start')).toBeTruthy());
    await screen.pressByTestIdAsync('welcome-primary-start');
    if (outcome === 'leave') {
        await vi.waitFor(() => expect(posts).toBe(1));
        await screen.pressByTestIdAsync('already-use-happier.another-way');
        expect(signupSignal?.aborted).toBe(true);
        await React.act(async () => { pendingSignup.resolve(Response.json({ token })); });
        await flushHookEffects();
        expect(posts).toBe(1);
        expect(done).not.toHaveBeenCalled();
        expect(screen.findByTestId('welcome-primary-start')).toBeTruthy();
        return;
    }
    if (outcome === 'refusal') {
        // The step says what stopped the sign-up and waits for the person to try again.
        await vi.waitFor(() => expect(screen.findByTestId('home-auth-certificate-outcome')).toBeTruthy());
        expect(screen.findByTestId('home-auth-certificate-retry')).toBeTruthy();
        await flushHookEffects();
        expect(posts).toBe(1);
        expect(done).not.toHaveBeenCalled();
        return;
    }
    await vi.waitFor(() => expect(done.mock.calls.length > 0 || posts > 1, JSON.stringify(requests)).toBe(true));
    expect(posts).toBe(1);
    expect(done).toHaveBeenCalledOnce();
    if (outcome === 'certificate') {
        expect(signupUsedCertificate).toBe(true);
        expect(featuresRequestsBeforeSignup).toEqual(['certificate']);
    }
});

it.each(['page', 'sheet'] as const)('opens email signup at the selected Home from last-used email on the %s', async (presentation) => {
    onboardingAuthHistoryState.set('completed', true);
    lastSignInMethodState.set('method', 'email_password');
    const origin = `https://email-signup-${presentation}.example.test`;
    const identity = `srv_email_signup_${presentation}`;
    await profiles.upsertServerProfile({ serverUrl: origin, name: 'Email Home' });
    await profiles.setServerProfileIdentityForUrl(origin, identity);
    const saved = profiles.getServerProfileById(identity)!;
    const features = createRootLayoutFeaturesResponse({
        capabilities: {
            server: { canonicalServerUrl: origin },
            serverIdentity: { serverIdentityId: identity },
        },
    });
    const verification = vi.fn();
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/v1/features' && url.origin === origin) return Response.json(features);
        if (url.pathname === '/v1/auth/entry' && url.origin === origin) return Response.json({
            v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
            actions: [
                { kind: 'authenticate', methodId: 'key_challenge', action: 'provision', mode: 'keyed', origin: 'home', presentation: { displayName: 'Recovery key' } },
                { kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email and password' } },
                { kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email and password' } },
            ],
        });
        if (url.pathname === '/v1/auth/email/verify/request') {
            verification(url.origin, init?.method, JSON.parse(String(init?.body)));
            return Response.json({ accepted: true });
        }
        return new Response(null, { status: 404 });
    });
    const primary = vi.fn<(value: JourneyPanePrimary | null) => void>();
    const screen = await renderScreen(
        <AuthProvider initialCredentials={null}>
            <JourneyPanePresentationContext.Provider value={presentation === 'sheet' ? 'sheet' : 'pane'}>
                <HomeSignInPane profile={saved} onBack={() => {}} onDone={() => {}}
                    {...(presentation === 'sheet' ? { onPrimaryChange: primary } : {})} />
            </JourneyPanePresentationContext.Provider>
        </AuthProvider>,
    );
    try {
        if (presentation === 'page') {
            await vi.waitFor(() => expect(screen.findByTestId('welcome-email-password-login'), screen.getTextContent()).toBeTruthy());
            await screen.pressByTestIdAsync('welcome-email-password-login');
        } else {
            await vi.waitFor(() => expect(screen.findByTestId('welcome-way-email-password-login'), screen.getTextContent()).toBeTruthy());
        }
        expect(screen.findByTestId('email-password-email')).toBeTruthy();
        expect(screen.findByTestId('email-password-open-provision')).toBeTruthy();
        await screen.pressByTestIdAsync('email-password-open-provision');
        await React.act(async () => screen.changeTextByTestId('email-password-email', 'person@example.test'));
        if (presentation === 'sheet') {
            await React.act(async () => primary.mock.lastCall?.[0]?.onPress());
        } else {
            await screen.pressByTestIdAsync('email-password-create');
        }
        expect(verification.mock.calls).toEqual([[origin, 'POST', { v: 1, email: 'person@example.test' }]]);
    } finally {
        await screen.unmount();
        lastSignInMethodState.remove('method');
        onboardingAuthHistoryState.remove('completed');
    }
});

it('keeps the entered recovery key when the last-used way moves to the first row', async () => {
    onboardingAuthHistoryState.set('completed', true);
    lastSignInMethodState.set('method', 'github');
    const origin = 'https://recovery-way-order.example.test';
    const identity = 'srv_recovery_way_order';
    const profile = await profiles.upsertServerProfile({ serverUrl: origin, name: 'Another Home' });
    await profiles.setServerProfileIdentityForUrl(profile.serverUrl, identity);
    const saved = profiles.getServerProfileById(identity)!;
    const base = createRootLayoutFeaturesResponse();
    const features = createRootLayoutFeaturesResponse({
        features: { encryption: { plaintextStorage: { enabled: true } } },
        capabilities: {
            server: { canonicalServerUrl: origin },
            serverIdentity: { serverIdentityId: identity },
            auth: {
                ...base.capabilities.auth,
                keyChallenge: { v2: true },
                methods: [
                    { id: 'github', actions: [{ id: 'login', enabled: true, mode: 'keyless' }] },
                    { id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] },
                ],
            },
        },
    });
    const redeem = createDeferred<Response>();
    const token = `x.${Buffer.from(JSON.stringify({ sub: 'exact-recovery-account' })).toString('base64url')}.sig`;
    let pendingRedemption = false;
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/v1/auth/ping') return Response.json({ ok: true });
        if (url.origin !== origin) return new Response(null, { status: 404 });
        if (url.pathname === '/v1/features') return Response.json(features);
        if (url.pathname === '/v1/auth/challenge') return Response.json(createKeyChallengeIssueFixture(origin, identity));
        if (url.pathname === '/v1/auth' && init?.method === 'POST') {
            pendingRedemption = true;
            return redeem.promise;
        }
        if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        return new Response(null, { status: 404 });
    });
    const done = vi.fn();
    const primary = vi.fn<(value: JourneyPanePrimary | null) => void>();
    const screen = await renderScreen(
        <AuthProvider initialCredentials={null}>
            <JourneyPanePresentationContext.Provider value="sheet">
                <HomeSignInPane profile={saved} onBack={() => {}} onDone={done} onPrimaryChange={primary} />
            </JourneyPanePresentationContext.Provider>
        </AuthProvider>,
    );
    try {
        await vi.waitFor(() => {
            expect(screen.findByTestId('welcome-way-provider-github')).toBeTruthy();
            expect(screen.findByTestId('welcome-way-key-entry')).toBeTruthy();
        });
        React.act(() => { screen.pressByTestId('welcome-way-key-entry'); });
        const keyInput = 'restore-manual-secret-input';
        await vi.waitFor(() => expect(screen.findByTestId(keyInput)).toBeTruthy());
        const recoveryKey = 'A'.repeat(43);
        React.act(() => { screen.changeTextByTestId(keyInput, recoveryKey); });
        expect(screen.findByTestId(keyInput)?.props.value).toBe(recoveryKey);
        React.act(() => { primary.mock.lastCall?.[0]?.onPress(); });
        await vi.waitFor(() => expect(pendingRedemption, 'the selected Recovery way started its Home request').toBe(true));
        // The device remembers a successful Recovery sign-in while this Home is still answering.
        React.act(() => { lastSignInMethodState.set('method', 'key_challenge'); });
        expect(screen.findByTestId(keyInput)?.props.value, 'the admitted Recovery form keeps the entered key').toBe(recoveryKey);
        // The Home answers that the key's Account isn't encrypted: the person says to go on.
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await React.act(async () => { redeem.resolve(Response.json({ token })); });
        await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
        expect(Modal.confirm).toHaveBeenCalledOnce();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        expect(await TokenStorage.getCredentialsForServerUrl(origin, { serverId: identity })).toMatchObject({ token });
    } finally {
        redeem.resolve(Response.json({ token }));
        await screen.unmount();
        lastSignInMethodState.remove('method');
        onboardingAuthHistoryState.remove('completed');
    }
});

it.each([
    { otherWay: false, ways: 'its only way in' },
    { otherWay: true, ways: 'one of two ways in' },
])('opens the recovery key from "I already use Happier" when it is $ways', async ({ otherWay }) => {
    onboardingAuthHistoryState.remove('completed');
    const origin = 'https://page-ways.example.test';
    const identity = 'srv_page_ways';
    const profile = await profiles.upsertServerProfile({ serverUrl: origin, name: 'Chosen Home' });
    await profiles.setServerProfileIdentityForUrl(profile.serverUrl, identity);
    const saved = profiles.getServerProfileById(identity)!;
    const base = createRootLayoutFeaturesResponse();
    const features = createRootLayoutFeaturesResponse({
        capabilities: {
            server: { canonicalServerUrl: origin },
            serverIdentity: { serverIdentityId: identity },
            auth: {
                ...base.capabilities.auth,
                methods: [
                    ...(otherWay ? [{ id: 'github', actions: [{ id: 'login' as const, enabled: true, mode: 'keyless' as const }] }] : []),
                    { id: 'key_challenge', actions: [
                        { id: 'provision', enabled: true, mode: 'keyed' },
                        { id: 'login', enabled: true, mode: 'keyed' },
                    ] },
                ],
            },
        },
    });
    setRuntimeFetch(async (input) => {
        const url = new URL(String(input));
        return url.origin === origin && url.pathname === '/v1/features' ? Response.json(features) : new Response(null, { status: 404 });
    });
    const crashes: unknown[] = [];
    class CrashRecorder extends React.Component<React.PropsWithChildren, { crashed: boolean }> {
        state = { crashed: false };
        static getDerivedStateFromError() { return { crashed: true }; }
        componentDidCatch(error: unknown) { crashes.push(error); }
        render() { return this.state.crashed ? null : this.props.children; }
    }
    const screen = await renderScreen(
        <AuthProvider initialCredentials={null}>
            <CrashRecorder><HomeSignInPane profile={saved} onBack={() => {}} onDone={() => {}} /></CrashRecorder>
        </AuthProvider>,
    );
    await vi.waitFor(() => expect(screen.findByTestId('welcome-scan-existing-home')).toBeTruthy());
    await screen.pressByTestIdAsync('welcome-scan-existing-home');
    await vi.waitFor(() => expect(crashes.length > 0 || screen.findByTestId('welcome-home-key') !== null).toBe(true));
    expect(crashes).toEqual([]);
    await screen.pressByTestIdAsync('welcome-home-key');
    await vi.waitFor(() => expect(screen.findByTestId('restore-manual-secret-input')).toBeTruthy());
});

it.each([
    { origin: 'https://api-alpha.happier.dev', says: 'errors.signupNotOpenYet' },
    { origin: 'https://closed-signup.example.test', says: 'errors.signupDisabled' },
] as const)('says at $origin what somebody without an Account can do', async ({ origin, says }) => {
    const identity = `srv_closed_${new URL(origin).hostname.replace(/[^a-z]/gu, '_')}`;
    const profile = await profiles.upsertServerProfile({ serverUrl: origin, name: 'Typed Home' });
    await profiles.setServerProfileIdentityForUrl(profile.serverUrl, identity);
    const base = createRootLayoutFeaturesResponse();
    const features = createRootLayoutFeaturesResponse({
        capabilities: {
            server: { canonicalServerUrl: origin },
            serverIdentity: { serverIdentityId: identity },
            auth: { ...base.capabilities.auth, methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }] },
        },
    });
    setRuntimeFetch(async (input) => {
        const url = new URL(String(input));
        return url.origin === origin && url.pathname === '/v1/features' ? Response.json(features) : new Response(null, { status: 404 });
    });
    const screen = await renderScreen(
        <AuthProvider initialCredentials={null}>
            <HomeSignInPane profile={profiles.getServerProfileById(identity)!} onBack={() => {}} onDone={() => {}} />
        </AuthProvider>,
    );
    await vi.waitFor(() => expect(screen.findByTestId('welcome-signup-disabled')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t(says));
});

it('labels certificate sign-in using the newer gateway verified by Welcome', async () => {
    onboardingAuthHistoryState.set('completed', true);
    lastSignInMethodState.set('method', 'mtls');
    const origin = 'https://welcome-certificate-home.example.test';
    const gateway = 'https://welcome-certificate-gateway.example.test';
    const identity = 'srv_welcome_certificate_label';
    const descriptor = homeConnectionDescriptorFixture({
        homeServerIdentityId: identity, canonicalServerUrl: origin, endpoints: [{ kind: 'https', url: origin }],
    });
    const saved = await profiles.adoptHomeProfile({ descriptor, source: 'url' });
    certificate.labels.set(origin, 'Original device certificate');
    certificate.labels.set(gateway, 'New gateway certificate');
    const features = {
        ...createRootLayoutFeaturesResponse({
            capabilities: { server: { canonicalServerUrl: origin }, serverIdentity: { serverIdentityId: identity } },
        }),
        homeConnectionDescriptor: { ...descriptor, revision: 2, endpoints: [{ kind: 'https', url: gateway }] },
    };
    setRuntimeFetch(async (input) => {
        const url = new URL(String(input));
        if (url.origin !== origin) return new Response(null, { status: 404 });
        if (url.pathname === '/v1/features') return Response.json(features);
        if (url.pathname === '/v1/auth/entry') return Response.json({
            v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
            actions: [
                { kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'Certificate' } },
            ],
        });
        return new Response(null, { status: 404 });
    });
    try {
        const screen = await renderScreen(
            <AuthProvider initialCredentials={null}>
                <HomeSignInPane profile={saved} onBack={() => {}} onDone={() => {}} />
            </AuthProvider>,
        );
        await vi.waitFor(() => {
            expect(screen.findByTestId('welcome-mtls-primary') ?? screen.findByTestId('welcome-mtls-login')).toBeTruthy();
            expect(screen.getTextContent()).toContain('New gateway certificate');
        });
        expect(screen.getTextContent()).not.toContain('Original device certificate');
    } finally {
        lastSignInMethodState.remove('method');
        onboardingAuthHistoryState.remove('completed');
    }
});
