import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NATIVE_AUTH_EMAIL_LOGIN_PATH_V1, NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1 } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { loginEmailPassword } from '@/auth/password/loginEmailPassword';
import { renderScreen } from '@/dev/testkit';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { parseToken } from '@/utils/auth/parseToken';
import { completeEmailPasswordAuthentication } from '@/components/account/auth/emailPassword/completeEmailPasswordAuthentication';
import { AuthProvider, getCurrentAuth } from './AuthContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('auth_context_plain_sign_in');
const boundary = { request: vi.fn() };
const nativeBoundary = vi.hoisted(() => ({ protectedOrigin: '' }));
const listenerOrigin = 'http://127.0.0.1:49172';
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(address: string): Promise<HomeCertificateBindingResolution> {
            return address === nativeBoundary.protectedOrigin ? { status: 'ready', bindingId: 'approved-sign-in-certificate' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'plain-sign-in-listener', port: 49172, capability: 'plain-sign-in-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));
const modal = vi.hoisted(() => ({ confirm: vi.fn(async (..._args: unknown[]) => true) }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { dismissTo: vi.fn() } }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const otherAccountToken = 'header.eyJzdWIiOiJhY2NvdW50LWEifQ.signature';
let restore: () => void;
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
beforeEach(() => {
    restore = installLocalStorageMock().restore;
    boundary.request.mockReset();
    modal.confirm.mockClear().mockResolvedValue(true);
    nativeBoundary.protectedOrigin = '';
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        return boundary.request(url.origin, url.pathname, init);
    });
});
afterEach(async () => { await screen?.unmount(); screen = undefined; resetRuntimeFetch(); restore(); });

const key = 'A'.repeat(43);

/** A Home that reports `mode`, with active Account keys on the device unless it starts signed out. */
async function arrange(mode: 'plain' | 'e2ee', options: Readonly<{ storedToken?: string; signedOut?: boolean }> = {}) {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const identity = fixture.home.homeServerIdentityId;
    const target = { serverUrl: home.serverUrl, serverId: identity };
    const previous = options.signedOut ? null : { token: options.storedToken ?? fixture.token, secret: key };
    if (previous) await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: identity }, previous);
    const features = createRootLayoutFeaturesResponse({ capabilities: { auth: { keyChallenge: { v2: true } },
        serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: home.serverUrl } } });
    boundary.request.mockImplementation(async (_endpoint: string, path: string) => {
        if (path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/features') return Response.json(features);
        if (path === '/v1/account/encryption/currentness') return new Response(null, { status: 404 });
        if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
        throw new Error(`Unexpected request: ${path}`);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={previous}><React.Fragment /></AuthProvider>);
    const modeReads = () => boundary.request.mock.calls.filter(([, path]) => path === '/v1/account/encryption').length;
    const stored = () => TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: identity });
    return { fixture, target, stored, modeReads };
}

it.each([
    ['a recovery-key sign-in', 'key_challenge', (token: string) => ({ token, secret: key, custody: 'historical' as const })],
    ['a password sign-in', 'email_password', (token: string) => ({ token })],
])('%s on a Plain Account asks once, then turns this device\'s active keys into history', async (_name, signInMethodId, build) => {
    const { fixture, target, stored } = await arrange('plain');
    await act(async () => { await getCurrentAuth()!.loginWithCredentials(build(fixture.token), { target, signInMethodId }); });
    expect(await stored()).toMatchObject({ token: fixture.token, secret: key, custody: 'historical' });
    expect(modal.confirm).toHaveBeenCalledOnce();
});

it('keeps the saved sign-in and its active keys when the person does not expect a Plain Account', async () => {
    const { fixture, target, stored } = await arrange('plain');
    modal.confirm.mockResolvedValue(false);
    const newToken = createAccountTokenForTests(parseToken(fixture.token), { currentAccount: true, signInId: 'declined-sign-in' });
    await act(async () => {
        expect(await getCurrentAuth()!.loginWithCredentials({ token: newToken }, { target, signInMethodId: 'email_password' })).toEqual({ kind: 'kept' });
    });
    expect(await stored()).toEqual({ token: fixture.token, secret: key });
});

it('keeps the keys active when the Home reports the Account as E2EE', async () => {
    const { fixture, target, stored } = await arrange('e2ee');
    await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: fixture.token }, { target, signInMethodId: 'email_password' }); });
    expect(await stored()).toEqual({ token: fixture.token, secret: key });
    expect(modal.confirm).not.toHaveBeenCalled();
});

it('finishes after one review when the same Home has a new address that is not yet saved', async () => {
    const { fixture, target, stored } = await arrange('e2ee');
    const moved = { ...target, serverUrl: 'https://keylost-new-address.test' };
    const next = { token: createAccountTokenForTests('keylost-moved-account'), secret: key };
    // Decline a repeat review so the test fails promptly if the snapshots disagree again.
    modal.confirm.mockResolvedValueOnce(true).mockResolvedValue(false);

    await act(async () => {
        await expect(getCurrentAuth()!.loginWithCredentials(next, { target: moved }))
            .rejects.toThrow('Failed to save credentials');
    });

    expect(modal.confirm).toHaveBeenCalledOnce();
    expect(await stored()).toEqual({ token: fixture.token, secret: key });
});

it('asks again after another sign-in replaces the reviewed key and keeps that sign-in on cancel', async () => {
    const { target, stored } = await arrange('e2ee');
    const next = { token: createAccountTokenForTests('keylost-next'), secret: key };
    const third = { token: createAccountTokenForTests('keylost-third'), secret: Buffer.alloc(32, 3).toString('base64url') };
    modal.confirm
        .mockImplementationOnce(async () => {
            expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, third)).toBe(true);
            return true;
        })
        .mockResolvedValueOnce(false);

    await act(async () => {
        expect(await getCurrentAuth()!.loginWithCredentials(next, { target })).toEqual({ kind: 'kept' });
    });

    expect(modal.confirm).toHaveBeenCalledTimes(2);
    expect(await stored()).toEqual(third);
});

it('retains active keys as history when a certificate-protected Plain password sign-in completes', async () => {
    const { fixture, target, stored } = await arrange('plain', { signedOut: true });
    expect(await stored()).toBeNull();
    const home = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: target.serverId });
    if (!home) throw new Error('Expected the saved Home authentication target');
    nativeBoundary.protectedOrigin = home.endpointUrl;
    const email = 'person@example.test';
    const password = 'a valid test password';
    installPasswordKdfWorkerBoundary();
    const newToken = createAccountTokenForTests(parseToken(fixture.token), { currentAccount: true, signInId: 'password-sign-in' });
    const ordinaryHome = boundary.request.getMockImplementation()!;
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1 || path === NATIVE_AUTH_EMAIL_LOGIN_PATH_V1 || path === '/v1/account/encryption') {
            const headers = new Headers(init?.headers);
            if (endpoint !== listenerOrigin || headers.get('x-happier-home-client-certificate-admission') !== 'plain-sign-in-admission') {
                return new Response(null, { status: 400 });
            }
            if (path === NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1) {
                expect(init?.method).toBe('POST');
                expect(JSON.parse(String(init?.body))).toEqual({ v: 1, email });
                return Response.json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } });
            }
            if (path === NATIVE_AUTH_EMAIL_LOGIN_PATH_V1) {
                expect(init?.method).toBe('POST');
                expect(JSON.parse(String(init?.body))).toEqual({ v: 1, email, authKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
                // A concurrent recovery can restore active keys while the admitted password POST is in flight.
                expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, {
                    token: fixture.token, secret: key,
                })).toBe(true);
                return Response.json({ token: newToken });
            }
            if (headers.get('authorization') !== `Bearer ${newToken}`) {
                return new Response(null, { status: 401 });
            }
        }
        return ordinaryHome(endpoint, path, init);
    });

    const acquired = await acquireAccountServiceAuthTransport({
        serverIdentityId: home.serverIdentityId,
        canonicalServerUrl: home.canonicalServerUrl,
        certificateScope: 'home',
    }, { runtimeOrigin: home.endpointUrl });
    try {
        await act(async () => {
            const credentials = await loginEmailPassword({
                target: { ...home, ...acquired.transport, runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined },
                email,
                password,
            });
            await expect(completeEmailPasswordAuthentication({
                outcome: { credentials },
                target: { serverUrl: home.canonicalServerUrl, serverId: home.serverId },
                loginWithCredentials: getCurrentAuth()!.loginWithCredentials,
                onCompleted: () => {},
            })).resolves.toBe('completed');
        });
        expect(await stored()).toEqual({ token: newToken, secret: key, custody: 'historical' });
    } finally {
        await acquired.close();
    }
});

it('never demotes on an implicit refresh, which reads nothing from the Home', async () => {
    const { fixture, target, stored, modeReads } = await arrange('plain');
    await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: fixture.token }, { target }); });
    expect(await stored()).toEqual({ token: fixture.token, secret: key });
    expect(modeReads()).toBe(0);
});

it('does not demote another Account\'s keys', async () => {
    const { fixture, target, stored, modeReads } = await arrange('plain', { storedToken: otherAccountToken });
    await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: fixture.token }, { target, signInMethodId: 'email_password' }); });
    expect(await stored()).toEqual({ token: fixture.token });
    expect(modeReads()).toBe(0);
});
