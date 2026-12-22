import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AuthProvider, getCurrentAuth } from './AuthContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

installTokenStorageWebPlatformMocks();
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
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { dismissTo: vi.fn() } }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const otherAccountToken = 'header.eyJzdWIiOiJhY2NvdW50LWEifQ.signature';
let restore: () => void;
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
beforeEach(() => {
    restore = installLocalStorageMock().restore;
    boundary.request.mockReset();
    nativeBoundary.protectedOrigin = '';
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        return boundary.request(url.origin, url.pathname, init);
    });
});
afterEach(async () => { await screen?.unmount(); screen = undefined; resetRuntimeFetch(); restore(); });

const key = 'A'.repeat(43);

/** A Home that reports `mode`, and a device that already holds `storedToken`'s Account keys as active. */
async function arrange(mode: 'plain' | 'e2ee', storedToken?: string) {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const identity = fixture.home.homeServerIdentityId;
    const target = { serverUrl: home.serverUrl, serverId: identity };
    const previous = { token: storedToken ?? fixture.token, secret: key };
    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: identity }, previous);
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
])('%s on a Plain Account turns this device\'s active keys into history', async (_name, signInMethodId, build) => {
    const { fixture, target, stored } = await arrange('plain');
    await act(async () => { await getCurrentAuth()!.loginWithCredentials(build(fixture.token), { target, signInMethodId }); });
    expect(await stored()).toMatchObject({ token: fixture.token, secret: key, custody: 'historical' });
});

it('keeps the keys active when the Home reports the Account as E2EE', async () => {
    const { fixture, target, stored } = await arrange('e2ee');
    await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: fixture.token }, { target, signInMethodId: 'email_password' }); });
    expect(await stored()).toEqual({ token: fixture.token, secret: key });
});

it('retains the active keys as history after explicit sign-in on a certificate-protected Plain Home', async () => {
    const { fixture, target, stored } = await arrange('plain');
    nativeBoundary.protectedOrigin = target.serverUrl;
    const ordinaryHome = boundary.request.getMockImplementation()!;
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/account/encryption') {
            const headers = new Headers(init?.headers);
            if (endpoint !== listenerOrigin || headers.get('x-happier-home-client-certificate-admission') !== 'plain-sign-in-admission') {
                return new Response(null, { status: 400 });
            }
        }
        return ordinaryHome(endpoint, path, init);
    });

    await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: fixture.token }, { target, signInMethodId: 'email_password' }); });
    expect(await stored()).toMatchObject({ token: fixture.token, secret: key, custody: 'historical' });
});

it('never demotes on an implicit refresh, which reads nothing from the Home', async () => {
    const { fixture, target, stored, modeReads } = await arrange('plain');
    await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: fixture.token }, { target }); });
    expect(await stored()).toEqual({ token: fixture.token, secret: key });
    expect(modeReads()).toBe(0);
});

it('does not demote another Account\'s keys', async () => {
    const { fixture, target, stored, modeReads } = await arrange('plain', otherAccountToken);
    await act(async () => { await getCurrentAuth()!.loginWithCredentials({ token: fixture.token }, { target, signInMethodId: 'email_password' }); });
    expect(await stored()).toEqual({ token: fixture.token });
    expect(modeReads()).toBe(0);
});
