import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup, createDeferred, flushHookEffects } from '@/dev/testkit';
import { installTokenStorageTestIsolation } from '@/auth/storage/tokenStorage.testHelpers';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
installTokenStorageTestIsolation('home-sign-in-signup');
await initializeAuthRouteRuntimeForTests();
const { Modal } = await import('@/modal');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { HomeSignInPane } = await import('./HomeSignInPane');
const { onboardingAuthHistoryState } = await import('@/sync/domains/state/onboardingUiState');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');

afterEach(async () => {
    await standardCleanup();
    resetRuntimeFetch();
    resetServerFeaturesClientForTests();
    vi.clearAllMocks();
});

it.each(['success', 'refusal', 'leave'] as const)('one First time click settles without replay after %s', async (outcome) => {
    onboardingAuthHistoryState.remove('completed');
    const profile = await profiles.upsertServerProfile({ serverUrl: 'https://signup-loop.example.test', name: 'Signup test' });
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
                keyChallenge: { v2: false },
                methods: [{ id: 'key_challenge', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] }],
            },
        },
    });
    let posts = 0;
    let signupSignal: AbortSignal | null | undefined;
    const pendingSignup = createDeferred<Response>();
    const requests: string[] = [];
    const token = `x.${Buffer.from(JSON.stringify({ sub: 'signup-loop-account' })).toString('base64url')}.sig`;
    setRuntimeFetch(async (input, init) => {
        const path = new URL(String(input)).pathname;
        requests.push(path);
        if (path === '/v1/features') return Response.json(features);
        if (path === '/v1/auth' && init?.method === 'POST') {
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
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledOnce());
        await flushHookEffects();
        expect(posts).toBe(1);
        expect(done).not.toHaveBeenCalled();
        return;
    }
    await vi.waitFor(() => expect(done.mock.calls.length > 0 || posts > 1, JSON.stringify(requests)).toBe(true));
    expect(posts).toBe(1);
    expect(done).toHaveBeenCalledOnce();
});
