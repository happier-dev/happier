import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { makeAuthorizedHomeQrResponseForTests } from '@/auth/flows/homeQrTokenResponse.testkit';
import { encodeTerminalConnectLinkV4Payload } from '@happier-dev/protocol/auth/terminalConnectLinkV4';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { clearTerminalConnectPresentation, readTerminalConnectQuestion, readTerminalConnectQuestionPresentation } from '@/auth/terminal/terminalConnectContinuation';
import { getPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { buildHomeQrInviteDeepLink } from '@/auth/pairing/pairingUrl';
import { encodeBase64 } from '@/encryption/base64';
import { adoptHomeProfile, getActiveServerId, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { AccountDirectorySession } from '@/sync/domains/accountDirectory/accountDirectorySession';
import { resumeAccountServicePostAuth, type AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { RestoreScanComputerQrView } from './RestoreScanComputerQrView';

installTokenStorageWebPlatformMocks();
// The network boundary: every request the real HTTP client issues, keyed by observed origin and path.
const boundary = { request: vi.fn() };

/** Non-secret binding to the Account credential a continuation was created under. */
const ACCOUNT_CREDENTIAL_TOKEN_DIGEST = 'C0jknAf55a-WIBFlxj8xId4cq00hoNQDzcbt4__9tlM';
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: navigation }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
    await screen?.unmount();
    clearTerminalConnectPresentation();
    resetRuntimeFetch();
    restore?.();
    vi.unstubAllGlobals();
});

it.each(['valid', 'expired'] as const)('opens Terminal for a %s pasted link without enrollment or automatic approval', async state => {
    restore = installLocalStorageMock().restore;
    navigation.push.mockClear();
    navigation.replace.mockClear();
    const fixture = createDirectoryHttpFixture();
    const descriptor = fixture.home.connectionDescriptor;
    const home = await adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(home.id, { scope: 'device' });
    const authRequests: Array<{ origin: string; path: string; method: string; hasCredential: boolean }> = [];
    setRuntimeFetch(async (input, init) => {
        const { origin, pathname: path } = new URL(String(input));
        if (path.includes('/auth/')) {
            authRequests.push({ origin, path, method: init?.method ?? 'GET', hasCredential: new Headers(init?.headers).has('authorization') });
            if (path === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
            return Response.json({ error: 'unexpected_request' }, { status: 500 });
        }
        return new Response(JSON.stringify({ ...createRootLayoutFeaturesResponse({
            features: { auth: { pairing: { boundQrV2: { enabled: true }, desktopQrMobileScan: { enabled: true } } } },
            capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
        }), homeConnectionDescriptor: descriptor }), { headers: { 'Content-Type': 'application/json' } });
    });
    const payload = encodeTerminalConnectLinkV4Payload({
        v: 4, publicKeyB64Url: encodeBase64(tweetnacl.box.keyPair().publicKey, 'base64url'),
        pairing: { v: 3, secretB64Url: encodeBase64(new Uint8Array(32).fill(17), 'base64url'),
            createdAtMs: Date.now() - 60_000, expiresAtMs: state === 'expired' ? Date.now() - 1 : Date.now() + 60_000,
            homeServerIdentityId: descriptor.homeServerIdentityId, supportsTokenOnly: true },
        homeConnectionDescriptor: descriptor,
    });
    screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        <RestoreScanComputerQrView embedded entryIntent="add_home" initialPairingLink={`happier://terminal?v4=${payload}`} />
    </InjectedAuthProvider>);
    await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/terminal/connect'));
    const question = readTerminalConnectQuestion(null);
    const presentation = question && readTerminalConnectQuestionPresentation(question);

    if (state === 'expired') {
        expect(presentation).toEqual({ kind: 'expired' });
        expect(getPendingTerminalConnect()).toBeNull();
        expect(authRequests).toEqual([]);
    } else {
        expect(presentation).toMatchObject({
            kind: 'ready',
            request: { homeConnectionDescriptor: descriptor, serverIdentityId: descriptor.homeServerIdentityId },
        });
        // Nothing is stored for that Home before the person chooses to sign in there.
        expect(getPendingTerminalConnect()).toBeNull();
        expect(authRequests).toEqual([{
            origin: new URL(descriptor.canonicalServerUrl).origin,
            path: '/v1/auth/request/status',
            method: 'GET',
            hasCredential: false,
        }]);
    }
});

it.each(['ordinary', 'failed desktop notification'])('resumes no-Homes recovery after exact QR credentials commit (%s)', async (mode) => {
    restore = installLocalStorageMock().restore;
    const vault = createDesktopSecureStorageBoundary();
    let failNotification = false;
    const nativeInvoke = vi.fn(async (command: string, args?: Readonly<Record<string, unknown>>) => {
        if (failNotification && command === 'desktop_app_windows_auth_changed') throw new Error('desktop notification unavailable');
        if (command === 'start_system_task') throw new Error('local computer setup unavailable');
        return await vault.invoke(command, args);
    });
    if (mode === 'failed desktop notification') {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: nativeInvoke, metadata: { currentWindow: { label: 'main' } } });
    }
    const fixture = createDirectoryHttpFixture();
    fixture.state.homes = [];
    const descriptorA = { ...fixture.home.connectionDescriptor, homeServerIdentityId: 'srv_home_a',
        canonicalServerUrl: 'https://home-a.test', endpoints: [{ kind: 'https' as const, url: 'https://home-a.test' }] };
    const homeA = await adoptHomeProfile({ descriptor: descriptorA, source: 'qr', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(homeA.id, { scope: 'device' });
    const activeHomeA = getActiveServerId();
    const credentialsA = { token: 'header.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' };
    await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: 'srv_home_a' }, credentialsA);
    if (mode === 'failed desktop notification') {
        const descriptor = fixture.home.connectionDescriptor;
        await adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
        await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl,
            { serverId: descriptor.homeServerIdentityId }, { token: createAccountTokenForTests('incumbent') });
        nativeInvoke.mockClear();
        failNotification = true;
    }
    const secret = new Uint8Array(32).fill(37);
    const issuedAtMs = Date.now();
    const expiresAtMs = issuedAtMs + 60_000;
    const invite = { v: 2 as const, intent: 'home_device' as const, direction: 'trusted_home_displays' as const,
        pairId: 'pair-home-b', home: fixture.home.connectionDescriptor,
        qrSecretBase64Url: encodeBase64(secret, 'base64url'), issuedAtMs, expiresAtMs };
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        return boundary.request(url.origin, url.pathname, init);
    });
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/features') {
            const descriptor = endpoint === homeA.serverUrl ? descriptorA : fixture.home.connectionDescriptor;
            return json({ ...createRootLayoutFeaturesResponse({
                features: { auth: { pairing: { boundQrV2: { enabled: true }, desktopQrMobileScan: { enabled: true } } } },
                capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
            }), homeConnectionDescriptor: descriptor });
        }
        if (path === '/v1/auth/pairing/request') return json({ state: 'requested' });
        if (path === '/v2/auth/account/request') {
            const body = JSON.parse(String(init?.body));
            if (!body.pairId) return json({});
            return json(await makeAuthorizedHomeQrResponseForTests(invite, body.publicKey, fixture.token));
        }
        return fixture.request(endpoint, path, init);
    });
    const input = { service: fixture.service,
        credentialTokenDigest: ACCOUNT_CREDENTIAL_TOKEN_DIGEST,
        session: new AccountDirectorySession({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId }, { capability: fixture.service.capability }),
        intent: { kind: 'enroll' as const, homeServerIdentityId: fixture.home.homeServerIdentityId } };
    let result: AccountPostAuthResult | undefined;
    screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        <RestoreScanComputerQrView embedded entryIntent="add_home"
            initialPairingLink={buildHomeQrInviteDeepLink({ invite })}
            onAuthenticated={async (authenticatedHome) => {
                expect(await TokenStorage.getCredentialsForServerUrl(fixture.home.canonicalServerUrl,
                    { serverId: fixture.home.homeServerIdentityId })).toEqual(authenticatedHome.credentials);
                result = await resumeAccountServicePostAuth(input, { kind: 'account_connected_no_homes' }, authenticatedHome);
            }} />
    </InjectedAuthProvider>);
    if (mode === 'failed desktop notification') {
        await vi.waitFor(() => expect(screen?.findByTestId('enrolled-computer-setup.go-home')).toBeTruthy());
        await act(async () => screen?.pressByTestId('enrolled-computer-setup.go-home'));
    }
    await vi.waitFor(() => expect(result).toEqual({ kind: 'home_enrolled', homeServerIdentityId: fixture.home.homeServerIdentityId }));
    expect(await TokenStorage.getCredentialsForServerUrl(fixture.home.canonicalServerUrl,
        { serverId: fixture.home.homeServerIdentityId })).toEqual({ token: fixture.token });
    if (mode === 'failed desktop notification') {
        expect(nativeInvoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_auth_changed')).toHaveLength(1);
    }
    expect(getActiveServerId()).toBe(activeHomeA);
    expect(await TokenStorage.getCredentialsForServerUrl(homeA.serverUrl, { serverId: 'srv_home_a' })).toEqual(credentialsA);
    expect(fixture.state.calls.some(({ path }) => path.startsWith('/v1/account-directory/') || path === '/v1/auth/home-login')).toBe(false);
});
