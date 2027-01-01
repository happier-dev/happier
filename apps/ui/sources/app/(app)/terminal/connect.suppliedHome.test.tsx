import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { useConnectTerminal } from '@/hooks/session/useConnectTerminal';
import { useTerminalConnectContinuation } from '@/hooks/session/useTerminalConnectContinuation';
import {
    beginTerminalConnectQuestion, clearTerminalConnectPresentation, readTerminalConnectQuestion,
    resolveTerminalConnectAccount, type AdmittedTerminalConnect,
} from '@/auth/terminal/terminalConnectContinuation';
import { useAuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import { createRootLayoutFeaturesResponse, createSignInServiceFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { buildTerminalConnectWebHref } from '@/utils/path/terminalConnectUrl';
import { parsePendingTerminalConnectPreAuthEnvelope } from '@/sync/domains/pending/pendingTerminalConnect.shared';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { MMKV } from 'react-native-mmkv';
import type { IrohNativeLifecycleModule } from '@/sync/runtime/nativeIrohTunnels/supervisor';
import { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { Modal, ModalProvider } from '@/modal';
import tweetnacl from 'tweetnacl';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { encodeBase64 } from '@/encryption/base64';

installTokenStorageWebPlatformMocks();
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(importOriginal));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const replaceSpy = vi.hoisted(() => vi.fn());
const pushSpy = vi.hoisted(() => vi.fn());
const confirmSpy = vi.hoisted(() => vi.fn(async () => true));
const routeBoundary = vi.hoisted(() => ({ params: {} as Record<string, string> }));
const nativeBoundary = vi.hoisted(() => ({ ensureHomeTunnel: vi.fn<IrohNativeLifecycleModule['ensureHomeTunnel']>() }));
const protectedHome = vi.hoisted(() => ({
    entered: 'https://terminal-certificate-home.example.test',
    suggested: 'https://terminal-certificate-home.example.test:8443',
    main: 'https://terminal-main-certificate.example.test:8443',
}));

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async prepareBinding(origin: string, attempt: string | null) {
            if (origin === protectedHome.main && attempt === 'main-trial') return { status: 'ready', bindingId: 'main-candidate' };
            return origin === protectedHome.entered && !attempt ? { status: 'ready', bindingId: 'original' } : { status: 'unbound' };
        },
        async readBinding() { return null; },
        async commitTrial() { return { status: 'unchanged' }; },
        async cancel() {},
        addListener() { return { remove() {} }; },
        async startEndpoint(origin: string) { return { handle: origin, port: 49151, capability: 'local-only' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => routeBoundary.params, router: { replace: replaceSpy, push: pushSpy } }).module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    // Presentation boundary: pairing continuity does not depend on locale catalogs.
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/text/i18n', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return { ...createTextModuleMock(), setPreferredLanguageFromSettings: vi.fn(),
        areTranslationsReadyForSettings: () => true, preloadTranslationsForSettings: async () => {} };
});
const runtimeFetchSpy = vi.hoisted(() => vi.fn<typeof import('@/utils/system/runtimeFetch').runtimeFetch>(async () => new Response('', { status: 503 })));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true, spies: { confirm: confirmSpy } }).module;
});

await initializeAuthRouteRuntimeForTests();
const { default: TerminalConnectScreen } = await import('./connect');
const { default: TerminalScreen } = await import('./index');

function signedOut({ children }: React.PropsWithChildren) {
    return <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>;
}

function createStorage(): Storage {
    const values = new Map<string, string>();
    return {
        get length() { return values.size; },
        clear: () => values.clear(),
        getItem: (key) => values.get(key) ?? null,
        key: (index) => [...values.keys()][index] ?? null,
        removeItem: (key) => { values.delete(key); },
        setItem: (key, value) => { values.set(key, value); },
    };
}

function terminalRequest(serverUrl: string, serverIdentityId: string) {
    return {
        publicKeyB64Url: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        serverUrl,
        serverIdentityId,
        pairing: {
            secretB64Url: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
            createdAtMs: 1_900_000_000_000,
            expiresAtMs: 1_900_000_060_000,
        },
    };
}

function seedAdmittedQuestion(presentation: AdmittedTerminalConnect, credentials: AuthCredentials) {
    const account = resolveTerminalConnectAccount(credentials);
    if (!account) throw new Error('Expected the focused Account');
    const question = beginTerminalConnectQuestion(presentation.request, 'inline', account);
    question.presentation = presentation;
}

function useAdmittedApproval() {
    return useTerminalConnectContinuation({ source: 'inline',
        replace: replaceSpy, revealHome: () => {},
    });
}

let restoreLocks: (() => void) | undefined;
// The browser's document as these screens use it: no launch shell in it, and focus events that never come.
const browserDocument = { getElementById: () => null, addEventListener: () => undefined, removeEventListener: () => undefined };

beforeEach(() => {
    restoreLocks = installWebLockManagerMock().restore;
    setRuntimeFetch(runtimeFetchSpy);
});
afterEach(async () => {
    await standardCleanup();
    await disposeIrohHomeTunnelRuntime();
    clearTerminalConnectPresentation();
    replaceSpy.mockClear();
    pushSpy.mockClear();
    confirmSpy.mockReset();
    confirmSpy.mockResolvedValue(true);
    routeBoundary.params = {};
    nativeBoundary.ensureHomeTunnel.mockReset();
    restoreLocks?.();
    vi.unstubAllGlobals();
});

it('presents typed Home unavailability in the terminal step without redirecting or alerting', async () => {
    runtimeFetchSpy.mockClear();
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: {
            href: `https://app.example.test${buildTerminalConnectWebHref(terminalRequest('https://unreachable.example.test', 'srv_new_home'))}`,
            pathname: '/terminal/connect',
        },
        history: { replaceState: vi.fn() },
        sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const { listServerProfiles, resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
    resetServerProfilesRuntimeForTests({ preserveGenerations: true });

    await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.alert).mockClear();
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><TerminalConnectScreen /></InjectedAuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-surface-title')?.props.children).toBe('welcome.serverUnavailableTitle'));
    expect(Modal.alert).not.toHaveBeenCalled();

    expect(runtimeFetchSpy).toHaveBeenCalledWith('https://unreachable.example.test/health', expect.any(Object));
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(listServerProfiles().some((profile) => profile.serverUrl === 'https://unreachable.example.test')).toBe(false);
    await screen.unmount();
});

it('offers a new link when an opened terminal request expires before returning to the route', async () => {
    const now = vi.spyOn(Date, 'now');
    const openedAt = Date.now();
    const address = 'https://terminal-expiry.example.test';
    const request = terminalRequest(address, 'srv_accounts_entry');
    request.pairing.createdAtMs = openedAt;
    request.pairing.expiresAtMs = openedAt + 60_000;
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
    const { clearTerminalConnectPresentation } = await import('@/auth/terminal/terminalConnectContinuation');
    runtimeFetchSpy.mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
        if (path === '/health') return Response.json({ status: 'ok' });
        if (path === '/v1/features') return Response.json(createSignInServiceFeaturesResponse(address));
        return new Response(null, { status: 404 });
    });
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const initialUrl = new URL(buildTerminalConnectWebHref(request), 'https://app.example.test');
    const location = { href: initialUrl.href, pathname: initialUrl.pathname, hash: initialUrl.hash, search: initialUrl.search };
    vi.stubGlobal('window', {
        addEventListener: () => undefined, removeEventListener: () => undefined, location,
        history: { replaceState: vi.fn() }, sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
    const entry = <InjectedAuthProvider credentials={null}><TerminalConnectScreen /></InjectedAuthProvider>;
    try {
        const screen = await renderScreen(entry);
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-surface-title')?.props.children)
            .toBe('terminal.signInToConnectTerminal'));
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(getPendingTerminalConnect()).toMatchObject(request));
        await screen.unmount();

        location.href = `https://app.example.test${location.pathname}`;
        location.hash = '';
        location.search = '';
        now.mockReturnValue(request.pairing.expiresAtMs);
        expect(getPendingTerminalConnect()).toBeNull();
        const reopened = await renderScreen(entry);
        try {
            await vi.waitFor(() => expect(reopened.findByTestId('terminal-connect-surface-title')?.props.children)
                .toBe('modals.authRequestExpired'));
            expect(reopened.findByTestId('terminal-connect-sign-in')).toBeNull();
            const { RESTORE_LINK_ENTRY_HREF } = await import('@/components/terminalConnect/terminalLinkProblem');
            replaceSpy.mockClear();
            await reopened.pressByTestIdAsync('terminal-connect-next');
            expect(replaceSpy).toHaveBeenCalledWith(RESTORE_LINK_ENTRY_HREF);
        } finally {
            await reopened.unmount();
        }
    } finally {
        clearTerminalConnectPresentation();
        now.mockRestore();
    }
});

it('retries opening terminal sign-in without rechecking the link or changing the selected service', async () => {
    runtimeFetchSpy.mockClear();
    const address = 'https://accounts.example.test';
    const captured = terminalRequest(address, 'srv_accounts_entry');
    runtimeFetchSpy.mockImplementation(async (...args: unknown[]) => {
        const url = String(args[0]);
        if (new URL(url).pathname === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
        return new Response(JSON.stringify(url.endsWith('/health') ? { status: 'ok' } : createSignInServiceFeaturesResponse(address)), {
            status: url.endsWith('/health') || url.endsWith('/v1/features') ? 200 : 404, headers: { 'content-type': 'application/json' },
        });
    });
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: { href: `https://app.example.test${buildTerminalConnectWebHref(captured)}`, pathname: '/terminal/connect' },
        history: { replaceState: vi.fn() }, sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const pending = await import('@/sync/domains/pending/pendingTerminalConnect');
    const active = await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
    const beforeService = profiles.resolveSelectedAccountServiceEndpoint();
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><TerminalConnectScreen /></InjectedAuthProvider>);
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const readCredentials = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
    let failToOpenTarget = true;
    const credentialsBoundary = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, opts) => {
        if (url === address && failToOpenTarget) throw new Error('Temporary credential storage failure');
        return readCredentials(url, opts);
    });
    try {
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
        expect(screen.findByTestId('terminal-connect-surface-title')?.props.children).toBe('terminal.signInToConnectTerminal');
        expect(screen.getTextContent()).toContain('terminal.signInStep.subtitle');
        expect(replaceSpy).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.retry'));
        expect(replaceSpy).not.toHaveBeenCalled();

        failToOpenTarget = false;
        await screen.pressByTestIdAsync('terminal-connect-next');
        await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(`/?server=${encodeURIComponent(address)}`));
        expect(profiles.resolveSelectedAccountServiceEndpoint()).toEqual(beforeService);
        expect(profiles.listServerProfiles().some((profile) => profile.serverUrl === address)).toBe(true);
        expect(profiles.getActiveServerId()).not.toBe(active.id);
        expect(pending.getPendingTerminalConnect()).toMatchObject(captured);
        const custodyStorage = new MMKV({ id: scopedStorageId('pending-terminal-connect', readStorageScopeFromEnv()) });
        const envelope = parsePendingTerminalConnectPreAuthEnvelope(JSON.parse(custodyStorage.getString('record:pre-auth:v1')!));
        expect(envelope?.record).toMatchObject(captured);
        const pairingRequests = runtimeFetchSpy.mock.calls
            .map(([input, init]) => ({ path: new URL(String(input)).pathname, method: init?.method }))
            .filter(({ path }) => path === '/v1/auth/request/status' || path === '/v1/auth/response');
        expect(pairingRequests).toEqual([{ path: '/v1/auth/request/status', method: 'GET' }]);
    } finally {
        credentialsBoundary.mockRestore();
        await screen.unmount();
    }
});

it('opens terminal sign-in at the address in the link with its certificate, without asking about the port the Home names', async () => {
    const { entered, suggested } = protectedHome;
    const serverIdentityId = 'srv_terminal_certificate_home';
    const request = terminalRequest(entered, serverIdentityId);
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        server: { canonicalServerUrl: suggested }, serverIdentity: { serverIdentityId },
    } });
    runtimeFetchSpy.mockImplementation(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/health') return Response.json({ status: 'ok' });
        if (url.pathname === '/v1/features') {
            if (url.hostname === '127.0.0.1') return Response.json(features);
        }
        if (url.port === '49151' && url.pathname === '/v1/auth/request/status') {
            return Response.json({ status: 'pending', supportsV2: true });
        }
        return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', runtimeFetchSpy);
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: { href: `https://app.example.test${buildTerminalConnectWebHref(request)}`, pathname: '/terminal/connect' },
        history: { replaceState: vi.fn() }, sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    const { listServerProfiles, resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
    const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
    resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const screen = await renderScreen(<ModalProvider><InjectedAuthProvider credentials={null}>
        <TerminalConnectScreen />
    </InjectedAuthProvider></ModalProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
        expect(runtimeFetchSpy.mock.calls.filter(([input]) => new URL(String(input)).origin === suggested)).toEqual([]);
        expect(getPendingTerminalConnect()).toBeNull();
        expect(listServerProfiles().find(profile => profile.serverIdentityId === serverIdentityId)).toBeUndefined();
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(getPendingTerminalConnect()).not.toBeNull());
        expect(getPendingTerminalConnect()).toMatchObject({
            serverUrl: suggested, serverIdentityId, publicKeyB64Url: request.publicKeyB64Url, pairing: request.pairing,
        });
        // The person still approves the computer themselves.
        expect(runtimeFetchSpy.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/v1/auth/response')).toEqual([]);
        expect(listServerProfiles().find(profile => profile.serverIdentityId === serverIdentityId)).toMatchObject({
            addressSelection: { enteredUrl: entered, canonicalServerUrl: suggested, useCanonical: false },
        });
    } finally {
        await act(async () => { Modal.hideAll(); });
        await screen.unmount();
    }
});

it('prepares the exact same-origin Home for sign-in from a bound web terminal link', async () => {
    const address = 'https://terminal-self-host.example.test';
    const serverIdentityId = 'srv_terminal_self_host';
    const request = terminalRequest(address, serverIdentityId);
    const descriptor = {
        v: 1 as const,
        homeServerIdentityId: serverIdentityId,
        canonicalServerUrl: address,
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: address }],
    };
    const features = {
        ...createRootLayoutFeaturesResponse({
            capabilities: { server: { canonicalServerUrl: address }, serverIdentity: { serverIdentityId } },
        }),
        homeConnectionDescriptor: descriptor,
    };
    runtimeFetchSpy.mockClear();
    runtimeFetchSpy.mockImplementation(async (input) => {
        const url = String(input);
        if (new URL(url).pathname === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
        if (url === `${address}/health`) return Response.json({ status: 'ok' });
        if (url === `${address}/v1/features`) return Response.json(features);
        return new Response('', { status: 404 });
    });
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: new URL(`${address}${buildTerminalConnectWebHref(request)}`),
        history: { replaceState: vi.fn() },
        sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { resolveReverseQrTargetProfileId } = await import('@/components/onboarding/restore/loginWays');
    const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
    expect(profiles.getActiveServerUrl()).toBe(address);
    expect(profiles.getServerProfileById(profiles.getActiveServerId())?.serverIdentityId).toBeFalsy();

    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><TerminalConnectScreen /></InjectedAuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
    await screen.pressByTestIdAsync('terminal-connect-sign-in');
    await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(`/?server=${encodeURIComponent(address)}`));

    const targetProfileId = resolveReverseQrTargetProfileId(profiles.getActiveServerId());
    expect(targetProfileId).not.toBeNull();
    expect(profiles.getServerProfileById(targetProfileId ?? '')).toMatchObject({ serverIdentityId, serverUrl: address });
    expect(getPendingTerminalConnect()).toMatchObject(request);
    expect(runtimeFetchSpy.mock.calls.some(([url]) => String(url).endsWith('/v1/auth/response'))).toBe(false);
    await screen.unmount();
});

it.each(['link address', 'different saved address'])('retains the single anonymous status admission across sign-in at the %s', async (entry) => {
    const address = 'https://terminal-stability.example.test';
    const serverIdentityId = 'srv_terminal_stability';
    const descriptor = { v: 1 as const, homeServerIdentityId: serverIdentityId, canonicalServerUrl: address,
        revision: 1, endpoints: [{ kind: 'https' as const, url: address }] };
    const linkUrl = entry === 'link address' ? address : 'https://terminal-link-address.example.test';
    const request = entry === 'link address' ? terminalRequest(address, serverIdentityId) : {
        ...terminalRequest(linkUrl, serverIdentityId),
        homeConnectionDescriptor: { ...descriptor, canonicalServerUrl: linkUrl, endpoints: [{ kind: 'https' as const, url: linkUrl }] },
    };
    const features = { ...createRootLayoutFeaturesResponse({
        capabilities: { server: { canonicalServerUrl: address }, serverIdentity: { serverIdentityId } },
    }), homeConnectionDescriptor: descriptor };
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: new URL(`${address}${buildTerminalConnectWebHref(request)}`),
        history: { replaceState: vi.fn() },
        sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const runtime = await import('@/sync/domains/server/serverRuntime');
    const { resolveReverseQrTargetProfileId } = await import('@/components/onboarding/restore/loginWays');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const credentials: AuthCredentials = { token: createAccountTokenForTests('terminal-account') };
    if (entry === 'different saved address') {
        await profiles.adoptHomeProfile({ descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation' });
    }
    const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
    const statusReads: (string | null)[] = [];
    runtimeFetchSpy.mockImplementation(async (input, init) => {
        switch (new URL(String(input)).pathname) {
            case '/v1/auth/request/status':
                statusReads.push(new Headers(init?.headers).get('authorization'));
                return Response.json({ status: 'pending', supportsV2: true });
            case '/health': return Response.json({ status: 'ok' });
            case '/v1/features': return Response.json(features);
            case '/v1/account/encryption/currentness': return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            default: return new Response('', { status: 404 });
        }
    });
    const render = (value: AuthCredentials | null) =>
        <InjectedAuthProvider credentials={value}><TerminalConnectScreen /></InjectedAuthProvider>;
    const screen = await renderScreen(render(null));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
        expect(statusReads).toEqual([null]);
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(`/?server=${encodeURIComponent(address)}`));
        const profileId = resolveReverseQrTargetProfileId(profiles.getActiveServerId());
        expect(profileId).not.toBeNull();
        if (!profileId) throw new Error('Terminal Home was not adopted');
        expect(profiles.getServerProfileById(profileId)).toMatchObject({ serverUrl: address, serverIdentityId });
        expect(getPendingTerminalConnect()).toMatchObject({
            serverUrl: address, serverIdentityId, publicKeyB64Url: request.publicKeyB64Url, pairing: request.pairing,
            ...(entry === 'different saved address' ? { homeConnectionDescriptor: descriptor } : {}),
        });
        // Sign-in stores credentials for the Home selected by the real reverse-QR handoff.
        expect(await TokenStorage.setCredentialsForServerUrl(address, { serverId: serverIdentityId }, credentials)).toBe(true);
        await runtime.setActiveServer({ serverId: profileId, scope: 'device' });
        const target = runtime.captureActiveServerRuntimeTarget();
        expect(runtime.publishActiveServerRuntimeOrigin({
            target, leaseId: 'terminal-stability', carrier: 'https', runtimeOrigin: address,
        })).toBe(true);
        try {
            await screen.update(render(credentials));
            await vi.waitFor(() => {
                const approve = screen.findByTestId('terminal-connect-approve');
                expect(approve).not.toBeNull();
                expect(approve?.props.disabled).toBeFalsy();
            });
            await screen.update(render({ ...credentials }));
            const approve = screen.findByTestId('terminal-connect-approve');
            expect(approve).not.toBeNull();
            expect(approve?.props.disabled).toBeFalsy();
            expect(statusReads).toEqual([null]);
        } finally {
            runtime.releaseActiveServerRuntimeOrigin({ target, leaseId: 'terminal-stability' });
        }
    } finally { await screen.unmount(); }
});

it.each(['web-link', 'native-link', 'scanner-hook', 'same-address'])(
    'opens descriptor Home sign-in while keeping canonical pairing custody and established routing (%s)',
    async (entryPoint) => {
    const homeConnectionDescriptor = {
        v: 1 as const,
        homeServerIdentityId: 'srv_descriptor_entry',
        canonicalServerUrl: 'http://localhost:3010',
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: 'https://descriptor-entry.example.test' }],
    };
    const captured = {
        ...terminalRequest(homeConnectionDescriptor.canonicalServerUrl, homeConnectionDescriptor.homeServerIdentityId),
        homeConnectionDescriptor,
    };
    const scannerApprovalRoute = Platform.OS === 'web' ? '/terminal/connect' : '/terminal';
    let custodyAtHashClear: unknown;
    runtimeFetchSpy.mockImplementation(async (...args: unknown[]) => {
        const url = String(args[0]);
        if (new URL(url).pathname === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
        if (url.endsWith('/v1/auth/entry')) return new Response('', { status: 404 });
        return new Response(JSON.stringify(url.endsWith('/health') ? { status: 'ok' } : createRootLayoutFeaturesResponse({
            capabilities: {
                server: { canonicalServerUrl: homeConnectionDescriptor.canonicalServerUrl },
                serverIdentity: { serverIdentityId: homeConnectionDescriptor.homeServerIdentityId },
            },
        })), {
            status: url.endsWith('/health') || url.endsWith('/v1/features') ? 200 : 404,
            headers: { 'content-type': 'application/json' },
        });
    });
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: {
            href: entryPoint === 'scanner-hook'
                ? `https://app.example.test${scannerApprovalRoute}`
                : `https://app.example.test${buildTerminalConnectWebHref(captured)}`,
            pathname: entryPoint === 'scanner-hook' ? scannerApprovalRoute : '/terminal/connect',
        },
        history: { replaceState: vi.fn(() => {
            const storage = new MMKV({ id: scopedStorageId('pending-terminal-connect', readStorageScopeFromEnv()) });
            const raw = storage.getString('record:pre-auth:v1');
            custodyAtHashClear = raw ? parsePendingTerminalConnectPreAuthEnvelope(JSON.parse(raw))?.record : null;
        }) }, sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({
        serverUrl: entryPoint === 'same-address' ? homeConnectionDescriptor.canonicalServerUrl : 'https://saved.example.test',
        source: 'manual', scope: 'device',
    });
    const beforeService = profiles.resolveSelectedAccountServiceEndpoint();
    const href = buildTerminalConnectWebHref(captured);
    if (entryPoint === 'scanner-hook') {
        const scanner = await renderHook(() => useConnectTerminal(), { wrapper: signedOut });
        await act(async () => {
            await scanner.getCurrent().connectWithUrl(`https://app.example.test${href}`);
        });
        expect(pushSpy).toHaveBeenCalledWith(scannerApprovalRoute);
        await scanner.unmount();
    } else {
        routeBoundary.params = Object.fromEntries(new URLSearchParams(href.split('#')[1]));
    }
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        {entryPoint === 'native-link' || (entryPoint === 'scanner-hook' && scannerApprovalRoute === '/terminal')
            ? <TerminalScreen />
            : <TerminalConnectScreen />}
    </InjectedAuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
    expect(replaceSpy).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('terminal-connect-sign-in');
    await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(`/?server=${encodeURIComponent(homeConnectionDescriptor.canonicalServerUrl)}`));
    if (entryPoint === 'web-link' || entryPoint === 'same-address') expect(custodyAtHashClear).toMatchObject(captured);

    expect(profiles.getActiveServerSnapshot()).toMatchObject({
        serverUrl: homeConnectionDescriptor.canonicalServerUrl,
    });
    const authEntry = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
    await vi.waitFor(() => expect(authEntry.getCurrent().serverAvailability).toBe('ready'));
    if (entryPoint === 'same-address') {
        // An established Home keeps its routing: QR advice cannot replace its transport.
        expect(authEntry.getCurrent().homeTransport).toBeUndefined();
    } else {
        expect(authEntry.getCurrent().homeTransport).toMatchObject({ runtimeOrigin: homeConnectionDescriptor.endpoints[0].url });
    }
    expect(authEntry.getCurrent().observedHomeServerIdentityId).toBe(homeConnectionDescriptor.homeServerIdentityId);
    expect(profiles.resolveSelectedAccountServiceEndpoint()).toEqual(beforeService);
    const custodyStorage = new MMKV({ id: scopedStorageId('pending-terminal-connect', readStorageScopeFromEnv()) });
    const envelope = parsePendingTerminalConnectPreAuthEnvelope(JSON.parse(custodyStorage.getString('record:pre-auth:v1')!));
    expect(envelope?.record).toMatchObject(captured);
    expect(runtimeFetchSpy.mock.calls.some((args) => String(args[0]).startsWith('http://localhost:3010/'))).toBe(entryPoint === 'same-address');
    await authEntry.unmount();
    await screen.unmount();
});

it.each([
    { known: 'the link', endpoints: ['answers'], shown: 'https://answers.example.test' },
    { known: 'a link that lists its claimed address first', endpoints: ['claimed', 'direct'], shown: 'terminal.linkAddressUnchecked' },
    { known: 'a link reached directly', endpoints: ['direct'], shown: 'terminal.linkAddressUnchecked' },
    { known: 'its own connection', established: true, endpoints: ['answers'], shown: 'https://claimed.example.test' },
])('asks to sign in at the address that answered for a Home known from $known', async ({ endpoints, established, shown }) => {
    const claimed = 'https://claimed.example.test';
    const serverIdentityId = 'srv_shown_terminal_address';
    const homeConnectionDescriptor = {
        v: 1 as const, homeServerIdentityId: serverIdentityId, canonicalServerUrl: claimed, revision: 1,
        endpoints: endpoints.map(endpoint => endpoint === 'direct' ? { kind: 'iroh' as const, endpointId: 'd'.repeat(64) }
            : { kind: 'https' as const, url: `https://${endpoint}.example.test` }),
    };
    if (endpoints.includes('direct')) vi.stubGlobal('isTauri', true);
    getIrohHomeTunnelRuntime({ native: {
        ensureHomeTunnel: async () => ({ homeServerIdentityId: serverIdentityId, homeEndpointId: 'd'.repeat(64), leaseId: 'shown-address',
            runtimeOrigin: 'http://127.0.0.1:43124', carrier: 'iroh', observedPath: 'relay', startedAtMs: 1 }),
        releaseHomeTunnel: async () => {},
    } });
    runtimeFetchSpy.mockImplementation(async input => {
        const url = new URL(String(input));
        if (url.pathname === '/health') return Response.json({ status: 'ok' });
        // The claimed address is a real Home, only not this one.
        if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: claimed },
            serverIdentity: { serverIdentityId: url.origin === claimed ? 'srv_somebody_else' : serverIdentityId },
        } }));
        return url.pathname === '/v1/auth/request/status' && url.origin !== claimed
            ? Response.json({ status: 'pending', supportsV2: true }) : new Response('', { status: 404 });
    });
    const href = buildTerminalConnectWebHref({ ...terminalRequest(claimed, serverIdentityId), homeConnectionDescriptor });
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: { href: `https://app.example.test${href}`, pathname: '/terminal/connect' },
        history: { replaceState: vi.fn() }, sessionStorage: globalThis.sessionStorage,
    });
    vi.stubGlobal('document', browserDocument);
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    if (established) await profiles.adoptHomeProfile({
        descriptor: homeConnectionDescriptor, source: 'url', descriptorAuthority: 'current_connection_observation',
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><TerminalConnectScreen /></InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
        expect(screen.getTextContent()).toContain(shown);
        if (!established) expect(screen.getTextContent().replace(/terminal\.linkAddressUnchecked\S*/u, '')).not.toContain(claimed);
    } finally { await screen.unmount(); }
});

it('keeps another Home’s question with the Account that opened it through sign-out', async () => {
    const address = 'https://other-home.example.test';
    const serverIdentityId = 'srv_signed_out_question';
    const homeConnectionDescriptor = {
        v: 1 as const, homeServerIdentityId: serverIdentityId, canonicalServerUrl: address, revision: 1,
        endpoints: [{ kind: 'https' as const, url: address }],
    };
    const request = { ...terminalRequest(address, serverIdentityId), homeConnectionDescriptor };
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
    const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
    const { TerminalConnectRouteBody } = await import('@/components/terminalConnect/TerminalConnectRouteBody');
    const question: AdmittedTerminalConnect = { kind: 'ready', request, admittedRequest: {}, serverUrl: address };
    const credentials = { token: 'focused-account-token' };
    seedAdmittedQuestion(question, credentials);
    const render = (current: AuthCredentials | null) => <InjectedAuthProvider credentials={current}>
        <TerminalConnectRouteBody source="inline" />
    </InjectedAuthProvider>;
    const screen = await renderScreen(render(credentials));
    try {
        expect(getPendingTerminalConnect()).toBeNull();
        await screen.update(render(null));
        expect(screen.findByTestId('terminal-connect-sign-in')).toBeNull();
        await screen.update(render(credentials));
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(`/?server=${encodeURIComponent(address)}`));
        expect(getPendingTerminalConnect()).toMatchObject({ serverIdentityId, pairing: request.pairing });
    } finally { await screen.unmount(); }
});

it.each([
    { cause: 'a readable HTTP 400', opaque: false },
    { cause: 'an opaque browser network failure', opaque: true },
])('preserves the exact terminal pairing port after $cause', async ({ opaque }) => {
    const { resolveTerminalConnectLinkState } = await import('@/auth/terminal/terminalConnectContinuation');
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const canonicalServerUrl = 'https://terminal-cert.example.test';
    const applicationUrl = 'https://terminal-cert.example.test:8443';
    const request = terminalRequest(canonicalServerUrl, 'srv_terminal_certificate_port');
    const descriptor = {
        v: 1 as const,
        canonicalServerUrl,
        homeServerIdentityId: request.serverIdentityId,
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: applicationUrl }],
    };
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const refreshAuth = vi.fn(async () => {});
    const requests: string[] = [];
    runtimeFetchSpy.mockImplementation(async (input, init) => {
        requests.push(String(input));
        expect(new Headers(init?.headers).get('authorization')).toBeNull();
        if (opaque) throw new TypeError('Failed to fetch');
        return new Response('Bad Request', { status: 400 });
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(request.pairing.createdAtMs);
    try {
        const profilesBefore = profiles.listServerProfiles();
        const result = await resolveTerminalConnectLinkState({ ...request, homeConnectionDescriptor: descriptor }, {
            refreshAuth, isAuthenticated: false,
        });
        expect(result).toMatchObject(opaque ? {
            kind: 'unavailable',
            serverUrl: applicationUrl,
        } : {
            kind: 'unavailable',
            certificateRepair: { address: applicationUrl, failure: { code: 'http_bad_request' } },
        });
        if (opaque) expect(result).not.toHaveProperty('certificateRepair');
        // A dropped request is asked once more, at the same address.
        const status = expect.stringMatching(/^https:\/\/terminal-cert\.example\.test:8443\/v1\/auth\/request\/status\?/u);
        expect(requests).toEqual(opaque ? [status, status] : [status]);
        expect(profiles.listServerProfiles()).toEqual(profilesBefore);
        expect(refreshAuth).not.toHaveBeenCalled();
    } finally {
        clock.mockRestore();
    }
});

it('uses the peer after choosing a certificate for the main address in Terminal', async () => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: () => null });
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
    const { acquireEligibleHomeCarrier } = await import('@/sync/runtime/homeCarrierPolicy');
    const address = protectedHome.main;
    const request = terminalRequest(address, 'srv_terminal_main_certificate');
    const peer = { kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] };
    const descriptor = {
        v: 1 as const, canonicalServerUrl: address, homeServerIdentityId: request.serverIdentityId, revision: 1,
        endpoints: [peer, { kind: 'https' as const, url: address }],
    };
    const saved = await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
    runtimeFetchSpy.mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/v1/auth/request/status') {
            return new Headers(init?.headers).get('x-happier-home-client-certificate-admission')
                ? Response.json({ status: 'pending', supportsV2: true }) : new Response('Bad Request', { status: 400 });
        }
        return Response.json(createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId: request.serverIdentityId } },
        }));
    });
    const parsed = { ...request, homeConnectionDescriptor: descriptor };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(request.pairing.createdAtMs);
    const hook = await renderHook(() => useTerminalConnectContinuation({
        request: parsed, source: 'native', replace: replaceSpy, revealHome: () => {},
    }), { wrapper: signedOut });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().certificateRepair?.address).toBe(address));
        await act(async () => {
            await hook.getCurrent().certificateRepair!.retryWithCertificate(createHomeCertificateAttempt(address, 'main-trial'));
        });
        await vi.waitFor(() => expect(hook.getCurrent().presentation?.kind).toBe('ready'));
        await act(async () => { hook.getCurrent().signInAction?.onPress(); });
        await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalled());
        profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });

        const carrier = await acquireEligibleHomeCarrier({
            descriptor, applicationCarrierEligibility: 'automatic', verification: { kind: 'authenticated', token: 'home-token' },
            acquireNative: async () => ({
                leaseId: 'main-certificate-peer', key: 'main-certificate-peer', remoteHostId: request.serverIdentityId,
                channelMode: 'loopback-port', purpose: 'home', carrier: 'iroh', observedPath: 'direct',
                startedAt: '2026-01-01T00:00:00.000Z', homeServerIdentityId: request.serverIdentityId, endpointId: peer.endpointId,
                runtimeOrigin: 'http://127.0.0.1:43123', status: 'ready', release: async () => {},
            }),
        });
        if (carrier.kind === 'native_iroh') await carrier.release();
        expect(carrier).toMatchObject({ kind: 'native_iroh' });
    } finally {
        clock.mockRestore();
        await hook.unmount();
        await profiles.removeServerProfile(saved.id);
    }
});

it('retains an unavailable descriptor pairing without changing focus or redirecting through the focused Home', async () => {
    // A desktop WebView is a real native-carrier host; the native SDK owns refusal.
    vi.stubGlobal('isTauri', true);
    nativeBoundary.ensureHomeTunnel.mockRejectedValue(Object.assign(new Error('unavailable'), { name: 'IrohError', code: 'unavailable' }));
    getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel: nativeBoundary.ensureHomeTunnel, releaseHomeTunnel: async () => {} } });
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const active = await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
    const captured = {
        ...terminalRequest('http://localhost:3011', 'srv_unavailable_entry'),
        homeConnectionDescriptor: {
            v: 1 as const,
            homeServerIdentityId: 'srv_unavailable_entry',
            canonicalServerUrl: 'http://localhost:3011',
            revision: 1,
            endpoints: [{ kind: 'iroh' as const, endpointId: 'b'.repeat(64) }],
        },
    };
    const hook = await renderHook(() => useConnectTerminal(), { wrapper: signedOut });
    const route = Platform.OS === 'web' ? '/terminal/connect' : '/terminal';
    await act(async () => {
        await hook.getCurrent().connectWithUrl(`https://app.example.test${buildTerminalConnectWebHref(captured)}`);
    });
    expect(pushSpy).toHaveBeenCalledWith(route);
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location: { href: `https://app.example.test${route}`, pathname: route },
        history: { replaceState: vi.fn() }, sessionStorage: globalThis.sessionStorage,
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        {Platform.OS === 'web' ? <TerminalConnectScreen /> : <TerminalScreen />}
    </InjectedAuthProvider>);
    const { TerminalConnectSurface } = await import('@/components/terminalConnect/TerminalConnectSurface');
    await vi.waitFor(() => expect(screen.findByType(TerminalConnectSurface).props.state).toMatchObject({
        kind: 'message', tone: 'critical', description: expect.stringContaining(captured.serverUrl),
    }));
    expect(screen.findByTestId('terminal-connect-sign-in')).toBeNull();
    expect(nativeBoundary.ensureHomeTunnel).toHaveBeenCalled();
    expect(profiles.getActiveServerId()).toBe(active.id);
    expect(replaceSpy).not.toHaveBeenCalled();
    const custodyStorage = new MMKV({ id: scopedStorageId('pending-terminal-connect', readStorageScopeFromEnv()) });
    const raw = custodyStorage.getString('record:pre-auth:v1');
    expect(raw && parsePendingTerminalConnectPreAuthEnvelope(JSON.parse(raw))?.record).toMatchObject(captured);
    const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
    expect(getPendingTerminalConnect()).toBeNull();
    await screen.unmount();
    await hook.unmount();

    await upsertAndActivateServer({ serverUrl: captured.serverUrl, source: 'manual', scope: 'device' });
    expect(getPendingTerminalConnect()).toMatchObject(captured);
});

it('refuses approval when a Home known only by address answers with a different identity', async () => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const { getPendingTerminalConnect, setPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const serverUrl = 'https://terminal-reused.example.test';
    const profile = await upsertAndActivateServer({ serverUrl, source: 'manual', scope: 'device' });
    expect(profiles.getServerProfileById(profile.id)?.serverIdentityId).toBeUndefined();
    const createdAtMs = Date.now();
    const original = terminalRequest(serverUrl, 'srv_original_home');
    const request = { ...original, pairing: { ...original.pairing, createdAtMs, expiresAtMs: createdAtMs + 60_000 } };
    expect(setPendingTerminalConnect(request, null)).toBe(true);
    const pending = getPendingTerminalConnect();
    expect(pending).toMatchObject({ serverUrl, serverIdentityId: request.serverIdentityId });

    const received: { method: string; path: string; body: BodyInit | null | undefined }[] = [];
    runtimeFetchSpy.mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        received.push({ method: init?.method ?? 'GET', path: url.pathname, body: init?.body });
        switch (url.pathname) {
            case '/v1/auth/request/status': return Response.json({ status: 'pending', supportsV2: true });
            case '/health': case '/v1/auth/ping': return Response.json({ status: 'ok' });
            case '/v1/features': return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { server: { canonicalServerUrl: serverUrl }, serverIdentity: { serverIdentityId: 'srv_replacement_home' } },
            }));
            default: return new Response('', { status: 404 });
        }
    });
    const credentials = { token: createAccountTokenForTests('terminal-address-account') };
    function signedIn({ children }: React.PropsWithChildren) {
        return <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    }
    const hook = await renderHook(() => useTerminalConnectContinuation({
        request: pending, source: 'web', replace: replaceSpy, revealHome: () => {},
    }), { wrapper: signedIn });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().presentation).toMatchObject({
            kind: 'unavailable', serverUrl, homeFailure: { kind: 'identity_mismatch' },
        }));
        await act(async () => { await hook.getCurrent().approve(); });
        expect(received.some(({ path }) => path === '/v1/features')).toBe(true);
        expect(received.some(({ method, path, body }) => (method === 'POST' && path.startsWith('/v1/auth/'))
            || (typeof body === 'string' && body.includes(request.pairing.secretB64Url)))).toBe(false);
    } finally {
        await hook.unmount();
    }
});

it('retains the web intent across a remount while transport discovery is pending', async () => {
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const runtime = await import('@/sync/domains/server/serverRuntime');
    await runtime.upsertAndActivateServer({ serverUrl: 'https://other-home.example.test', scope: 'device' });
    const captured = {
        ...terminalRequest('http://localhost:3016', 'srv_delayed_discovery'),
        homeConnectionDescriptor: {
            v: 1 as const, homeServerIdentityId: 'srv_delayed_discovery', canonicalServerUrl: 'http://localhost:3016',
            revision: 1, endpoints: [{ kind: 'iroh' as const, endpointId: 'c'.repeat(64) }],
        },
    };
    const acquisition = createDeferred<Awaited<ReturnType<IrohNativeLifecycleModule['ensureHomeTunnel']>>>();
    nativeBoundary.ensureHomeTunnel.mockImplementation(() => acquisition.promise);
    getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel: nativeBoundary.ensureHomeTunnel, releaseHomeTunnel: async () => {} } });
    const location = { href: `https://app.example.test${buildTerminalConnectWebHref(captured)}`, pathname: '/terminal/connect' };
    vi.stubGlobal('window', {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        location, sessionStorage: globalThis.sessionStorage,
        history: { replaceState: vi.fn((_state, _title, url: string) => { location.href = `https://app.example.test${url}`; }) },
    });
    vi.stubGlobal('document', browserDocument);
    const first = await renderScreen(<InjectedAuthProvider credentials={null}><TerminalConnectScreen /></InjectedAuthProvider>);
    await vi.waitFor(() => expect(nativeBoundary.ensureHomeTunnel).toHaveBeenCalled());
    await first.unmount();
    const resumed = await renderScreen(<InjectedAuthProvider credentials={null}><TerminalConnectScreen /></InjectedAuthProvider>);
    try {
        acquisition.reject(Object.assign(new Error('unavailable'), { name: 'IrohError', code: 'unavailable' }));
        const { TerminalConnectSurface } = await import('@/components/terminalConnect/TerminalConnectSurface');
        await vi.waitFor(() => expect(resumed.findByType(TerminalConnectSurface).props.state).toMatchObject({
            kind: 'message', tone: 'critical', description: expect.stringContaining(captured.serverUrl),
        }));
        expect(replaceSpy).not.toHaveBeenCalled();
    } finally {
        await resumed.unmount();
    }
});

it('keeps an authenticated Home focused and saves nothing before its user answers a descriptor link to another Home', async () => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const active = await upsertAndActivateServer({ serverUrl: 'https://saved.example.test', source: 'manual', scope: 'device' });
    const beforeService = profiles.resolveSelectedAccountServiceEndpoint();
    const descriptor = {
        v: 1 as const,
        homeServerIdentityId: 'srv_declined_entry',
        canonicalServerUrl: 'https://declined.example.test',
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: 'https://declined.example.test' }],
    };
    const credentials: AuthCredentials = { token: 'focused-account-token' };
    function focusedAccount({ children }: React.PropsWithChildren) {
        return <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    }
    runtimeFetchSpy.mockImplementation(async (...args: unknown[]) => new URL(String(args[0])).pathname === '/v1/auth/request/status'
        ? Response.json({ status: 'pending', supportsV2: true }) : new Response('', { status: 503 }));
    const presented = vi.fn();
    const hook = await renderHook(() => useConnectTerminal({ onPresentation: presented }), { wrapper: focusedAccount });
    vi.useFakeTimers({ now: 1_900_000_000_000, toFake: ['Date'] });
    try {
        await act(async () => {
            await hook.getCurrent().connectWithUrl(`https://app.example.test${buildTerminalConnectWebHref({
                ...terminalRequest(descriptor.canonicalServerUrl, descriptor.homeServerIdentityId),
                homeConnectionDescriptor: descriptor,
            })}`);
        });
    } finally { vi.useRealTimers(); }
    expect(presented).toHaveBeenCalledOnce();
    expect(readTerminalConnectQuestion(resolveTerminalConnectAccount(credentials))?.presentation).toMatchObject({ kind: 'ready' });
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(profiles.getActiveServerId()).toBe(active.id);
    expect(profiles.resolveSelectedAccountServiceEndpoint()).toEqual(beforeService);
    expect(profiles.listServerProfiles().some((profile) => profile.serverIdentityId === descriptor.homeServerIdentityId)).toBe(false);
    expect(replaceSpy).not.toHaveBeenCalled();
    const custodyStorage = new MMKV({ id: scopedStorageId('pending-terminal-connect', readStorageScopeFromEnv()) });
    expect(custodyStorage.getString('record:pre-auth:v1')).toBeUndefined();
    await hook.unmount();
});

it.each([
    { known: 'not at all', asks: false, carries: 'descriptor' },
    { known: 'not at all', asks: false, carries: 'address' },
    { known: 'only from a link', asks: false, carries: 'descriptor' },
    { known: 'only from a link', asks: false, carries: 'address' },
    { known: 'from another link', asks: false, carries: 'descriptor' },
    { known: 'at another address', asks: true, carries: 'descriptor' },
] as const)('opens a terminal link to a private HTTP Home known $known (asks: $asks, link carries: $carries)', async ({ known, asks, carries }) => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    vi.stubGlobal('location', { protocol: 'http:' });
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const address = 'http://192.168.10.12:3005';
    const serverIdentityId = 'srv_private_http_terminal';
    const descriptorAt = (url: string) => ({ v: 1 as const, homeServerIdentityId: serverIdentityId, canonicalServerUrl: url,
        revision: 1, endpoints: [{ kind: 'https' as const, url }] });
    if (known === 'only from a link') await profiles.adoptHomeProfile({ descriptor: descriptorAt(address), source: 'qr', descriptorAuthority: 'advisory' });
    if (known === 'from another link') await profiles.adoptHomeProfile({ descriptor: descriptorAt('http://192.168.10.11:3005'), source: 'qr', descriptorAuthority: 'advisory' });
    if (known === 'at another address') await profiles.adoptHomeProfile({ descriptor: descriptorAt('http://192.168.10.11:3005'), source: 'manual',
        descriptorAuthority: 'current_connection_observation' });
    const asked: string[] = [];
    runtimeFetchSpy.mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        asked.push(url.origin);
        expect(new Headers(init?.headers).get('authorization')).toBeNull();
        switch (url.pathname) {
            case '/v1/auth/request/status': return Response.json({ status: 'pending', supportsV2: true });
            case '/health': return Response.json({ status: 'ok' });
            case '/v1/features': return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { server: { canonicalServerUrl: address }, serverIdentity: { serverIdentityId } } }));
            default: return new Response('', { status: 404 });
        }
    });
    confirmSpy.mockClear();
    confirmSpy.mockResolvedValue(false);
    const presented = vi.fn();
    const hook = await renderHook(() => useConnectTerminal({ onPresentation: presented }), { wrapper: signedOut });
    vi.useFakeTimers({ now: 1_900_000_000_000, toFake: ['Date'] });
    try {
        await act(async () => {
            await hook.getCurrent().connectWithUrl(`https://app.example.test${buildTerminalConnectWebHref({
                ...terminalRequest(address, serverIdentityId),
                ...(carries === 'descriptor' ? { homeConnectionDescriptor: descriptorAt(address) } : {}),
            })}`);
        });
    } finally { vi.useRealTimers(); }
    expect(presented).toHaveBeenCalledOnce();
    expect(readTerminalConnectQuestion(null)?.presentation).toMatchObject(asks ? { kind: 'declined', code: 'link_open' } : { kind: 'ready' });
    expect(confirmSpy).toHaveBeenCalledTimes(asks ? 1 : 0);
    expect([...new Set(asked)]).toEqual(asks ? [] : [address]);
    await hook.unmount();
});

it.each(['https-origin', 'native-iroh-origin', 'browser-iroh-carrier'] as const)(
    'borrows the authenticated active transport while exact descriptor reconciliation is pending (%s)', async (transportKind) => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const runtime = await import('@/sync/domains/server/serverRuntime');
    const descriptor = {
        v: 1 as const, homeServerIdentityId: 'srv_new_signin_pending', canonicalServerUrl: 'http://localhost:3015',
        revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://new-signin.example.test' }],
    };
    const profile = await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'advisory' });
    await runtime.setActiveServer({ serverId: profile.id, scope: 'device' });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials: AuthCredentials = { token: 'new-signin-issued-token' };
    expect(await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, {
        serverId: descriptor.homeServerIdentityId,
    }, credentials)).toBe(true);
    expect(profiles.getServerProfileById(profile.id)?.descriptorProvenance).toBe('advisory-only');
    const runtimeOrigin = transportKind === 'native-iroh-origin'
        ? 'http://127.0.0.1:43315' : descriptor.endpoints[0].url;
    const carrierRequest = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(createPlainAccountEncryptionCurrentnessFixture()), {
        status: 200, headers: { 'content-type': 'application/json' },
    }));
    // The active connection owner publishes this handle only after its authenticated
    // carrier proof. The request function is the external byte-transport boundary.
    const homeCarrier = {
        endpointId: 'authenticated-browser-endpoint', readObservedPath: () => 'relay' as const,
        request: carrierRequest, createWebSocket: vi.fn(),
    };
    const target = runtime.captureActiveServerRuntimeTarget();
    expect(runtime.publishActiveServerRuntimeOrigin({
        target, leaseId: 'authenticated-active-signin', carrier: transportKind === 'https-origin' ? 'https' : 'iroh',
        ...(transportKind === 'browser-iroh-carrier' ? { homeCarrier } : { runtimeOrigin }),
    })).toBe(true);
    runtimeFetchSpy.mockClear();
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } } });
    runtimeFetchSpy.mockImplementation(async (...args: unknown[]) => new Response(JSON.stringify(
        String(args[0]).endsWith('/v1/features') ? features : createPlainAccountEncryptionCurrentnessFixture()), {
        status: String(args[0]).startsWith(runtimeOrigin) ? 200 : 503,
        headers: { 'content-type': 'application/json' },
    }));
    function newlySignedIn({ children }: React.PropsWithChildren) {
        return <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    }
    const request = {
        ...terminalRequest(descriptor.canonicalServerUrl, descriptor.homeServerIdentityId),
        homeConnectionDescriptor: {
            ...descriptor, endpoints: [{ kind: 'https' as const, url: 'https://untrusted-advice.example.test' }],
        },
    };
    seedAdmittedQuestion({ kind: 'ready', request, admittedRequest: {}, serverUrl: request.serverUrl }, credentials);
    const hook = await renderHook(() => useAdmittedApproval(), { wrapper: newlySignedIn });
    await vi.waitFor(() => expect(hook.getCurrent().approvalDetails).toMatchObject({
        kind: 'ready', homeUrl: descriptor.canonicalServerUrl, storageMode: 'plain',
    }));
    expect(runtimeFetchSpy.mock.calls.some((args) => String(args[0]).startsWith(descriptor.canonicalServerUrl))).toBe(false);
    expect(runtimeFetchSpy.mock.calls.some((args) => String(args[0]).includes('untrusted-advice'))).toBe(false);
    const modeRead = transportKind === 'browser-iroh-carrier'
        ? carrierRequest.mock.calls[0] : runtimeFetchSpy.mock.calls.find((args) => String(args[0]).endsWith('/v1/account/encryption/currentness'));
    expect(modeRead).toBeDefined();
    expect(new Headers((modeRead![1] as RequestInit).headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
    await hook.unmount();
    // The question names the address the approval goes to, or says the link's own claim can't be checked.
    const { TerminalConnectRouteBody } = await import('@/components/terminalConnect/TerminalConnectRouteBody');
    const question = await renderScreen(<InjectedAuthProvider credentials={credentials}>
        <TerminalConnectRouteBody source="inline" />
    </InjectedAuthProvider>);
    await vi.waitFor(() => expect(question.findByTestId('terminal-connect-details')).not.toBeNull());
    await question.pressByTestIdAsync('terminal-connect-details');
    expect(question.getTextContent()).toContain(transportKind === 'https-origin' ? runtimeOrigin : 'terminal.linkAddressUnchecked');
    if (transportKind === 'https-origin') expect(question.getTextContent()).not.toContain('localhost:3015');
    await question.unmount();
    if (transportKind === 'browser-iroh-carrier') expect(runtime.getActiveServerHomeCarrier()).toBe(homeCarrier);
    else expect(runtime.getActiveServerSnapshot().runtimeOrigin).toBe(runtimeOrigin);
    expect(runtime.releaseActiveServerRuntimeOrigin({ target, leaseId: 'authenticated-active-signin' })).toBe(true);
});

it.each(['unpublished', 'different-home'] as const)(
    'withholds saved advisory-profile credentials without an exact verified transport (%s)', async (activeTransport) => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const runtime = await import('@/sync/domains/server/serverRuntime');
    const descriptor = {
        v: 1 as const, homeServerIdentityId: 'srv_advisory_only', canonicalServerUrl: 'https://advisory-only.example.test',
        revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://advised-carrier.example.test' }],
    };
    const profile = await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'advisory' });
    await runtime.setActiveServer({ serverId: profile.id, scope: 'device' });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials: AuthCredentials = { token: 'saved-advisory-token' };
    await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }, credentials);
    if (activeTransport === 'different-home') {
        await runtime.upsertAndActivateServer({ serverUrl: 'https://different-home.example.test', scope: 'device' });
        expect(runtime.publishActiveServerRuntimeOrigin({
            target: runtime.captureActiveServerRuntimeTarget(), leaseId: 'different-home-lease',
            runtimeOrigin: 'https://different-home-carrier.example.test', carrier: 'https',
        })).toBe(true);
    }
    runtimeFetchSpy.mockClear();
    const request = { ...terminalRequest(descriptor.canonicalServerUrl, descriptor.homeServerIdentityId), homeConnectionDescriptor: descriptor };
    function authenticated({ children }: React.PropsWithChildren) {
        return <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>;
    }
    seedAdmittedQuestion({ kind: 'ready', request, admittedRequest: {}, serverUrl: request.serverUrl }, credentials);
    const hook = await renderHook(() => useAdmittedApproval(), { wrapper: authenticated });
    await vi.waitFor(() => expect(hook.getCurrent().approvalDetails).toMatchObject({ kind: 'error' }));
    expect(runtimeFetchSpy).not.toHaveBeenCalled();
    expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, {
        serverId: descriptor.homeServerIdentityId,
    })).toEqual(credentials);
    await hook.unmount();
});

it.each([
    { policy: 'enabled', expectedProblem: null, responseStatus: 200 },
    { policy: 'disabled', expectedProblem: 'modals.terminalPlainPairingDisabled', responseStatus: 200 },
    { policy: 'unavailable', expectedProblem: 'common.retry', responseStatus: 200 },
    { policy: 'enabled', expectedProblem: null, responseStatus: 404 },
    { policy: 'enabled', expectedProblem: null, responseStatus: 409 },
])('settles terminal approval with plain Account policy $policy and response $responseStatus', async ({ policy, expectedProblem, responseStatus }) => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const runtime = await import('@/sync/domains/server/serverRuntime');
    const focusedUrl = 'https://terminal-focused.example.test';
    const targetUrl = `https://terminal-policy-${policy}.example.test`;
    await runtime.upsertAndActivateServer({ serverUrl: focusedUrl, source: 'manual', scope: 'device' });
    const focusedHome = runtime.getActiveServerSnapshot();
    const descriptor = { v: 1 as const, homeServerIdentityId: `srv_terminal_policy_${policy}`, canonicalServerUrl: targetUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: targetUrl }] };
    await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const focusedCredentials = { token: createAccountTokenForTests('focused-terminal-account') };
    const targetCredentials = { token: createAccountTokenForTests('approved-terminal-account') };
    expect(await TokenStorage.setCredentialsForServerUrl(focusedUrl, { serverId: focusedHome.serverId }, focusedCredentials)).toBe(true);
    expect(await TokenStorage.setCredentialsForServerUrl(targetUrl, { serverId: descriptor.homeServerIdentityId }, targetCredentials)).toBe(true);
    const approvalHomes: string[] = [];
    let failToOpenTarget = true;
    const readCredentials = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
    const credentialsBoundary = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, opts) => {
        if (url === targetUrl && approvalHomes.length > 0 && failToOpenTarget) {
            throw new Error('Temporary credential storage failure');
        }
        return readCredentials(url, opts);
    });
    runtimeFetchSpy.mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        switch (url.pathname) {
            case '/v1/auth/ping': return Response.json({});
            case '/v1/account/encryption': return Response.json({ mode: 'plain', updatedAt: 1 });
            case '/v1/account/encryption/currentness': return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            case '/v1/features':
            case '/v1/features/authenticated':
                if (policy === 'unavailable') return new Response('', { status: 503 });
                return Response.json(createRootLayoutFeaturesResponse({
                    features: { encryption: { plaintextStorage: { enabled: policy === 'enabled' } } },
                }));
            case '/v1/auth/response':
                if (init?.method !== 'POST') return new Response('', { status: 405 });
                approvalHomes.push(url.origin);
                if (new Headers(init.headers).get('authorization') !== 'Bearer ' + targetCredentials.token) {
                    return new Response('', { status: 403 });
                }
                return Response.json(responseStatus === 409 ? { error: 'already_completed' } : {}, { status: responseStatus });
            default: return new Response('', { status: 404 });
        }
    });
    const { TerminalConnectRouteBody } = await import('@/components/terminalConnect/TerminalConnectRouteBody');
    const keys = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7));
    const request = { ...terminalRequest(targetUrl, descriptor.homeServerIdentityId), homeConnectionDescriptor: descriptor,
        publicKeyB64Url: encodeBase64(keys.publicKey, 'base64url'), supportsTokenOnly: true as const };
    const admission: AdmittedTerminalConnect = { kind: 'ready', request, admittedRequest: {}, serverUrl: targetUrl };
    seedAdmittedQuestion(admission, focusedCredentials);
    const screen = await renderScreen(<InjectedAuthProvider credentials={focusedCredentials}>
        <TerminalConnectRouteBody source="inline" />
    </InjectedAuthProvider>);
    let unmounted = false;
    try {
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('terminal-connect-approve');
        if (expectedProblem) {
            await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-next')).not.toBeNull());
            expect(approvalHomes).toEqual([]);
            expect(screen.getTextContent()).toContain(expectedProblem);
            if (policy === 'unavailable') {
                await screen.pressByTestIdAsync('terminal-connect-next');
                await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
                expect(approvalHomes).toEqual([]);
            }
            return;
        }
        await vi.waitFor(() => expect(approvalHomes).toEqual([targetUrl]));
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-next')).not.toBeNull());
        expect(runtime.getActiveServerSnapshot().serverId).toBe(focusedHome.serverId);
        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
        if (responseStatus !== 200) {
            const used = responseStatus === 409;
            expect(screen.findByTestId('terminal-connect-surface-title')?.props.children)
                .toBe(used ? 'terminal.linkUsed' : 'terminal.linkGone');
            expect.soft(readTerminalConnectQuestion(resolveTerminalConnectAccount(focusedCredentials))).toBeNull();
            await screen.pressByTestIdAsync(used ? 'terminal-connect-next' : 'terminal-connect-go-home');
            const { MACHINES_RAIL_ROOT } = await import('@/components/machines/page/machinePageHref');
            if (used) expect(replaceSpy).toHaveBeenCalledWith(MACHINES_RAIL_ROOT);
            expect(readTerminalConnectQuestion(resolveTerminalConnectAccount(focusedCredentials))).toBeNull();
            await screen.unmount();
            unmounted = true;
            const reopened = await renderScreen(<InjectedAuthProvider credentials={focusedCredentials}>
                <TerminalConnectRouteBody />
            </InjectedAuthProvider>);
            try {
                expect(reopened.findByTestId('terminal-connect-approve')).toBeNull();
            } finally {
                await reopened.unmount();
            }
            return;
        }
        expect(screen.findByTestId('terminal-connect-surface-title')?.props.children).toBe('terminal.connectedStep.title');
        expect(screen.getTextContent()).toContain('common.retry');
        expect(replaceSpy).not.toHaveBeenCalled();

        failToOpenTarget = false;
        await screen.pressByTestIdAsync('terminal-connect-next');
        const { PHONE_HOME_ROUTE } = await import('@/components/navigation/shell/PhoneHomeLogoButton');
        const { getDeviceType } = await import('@/utils/platform/responsive');
        await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(
            getDeviceType() === 'phone' ? PHONE_HOME_ROUTE : '/',
        ));
        expect(runtime.getActiveServerSnapshot().serverId).toBe(descriptor.homeServerIdentityId);
        expect(approvalHomes).toEqual([targetUrl]);
    } finally {
        credentialsBoundary.mockRestore();
        if (!unmounted) await screen.unmount();
        if (responseStatus !== 200) clearTerminalConnectPresentation();
    }
});

it('leads from a refused approval to the key repair of the Home in the link', async () => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://focused-other.example.test', source: 'manual', scope: 'device' });
    const address = 'https://key-repair.example.test';
    const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_key_repair', canonicalServerUrl: address,
        revision: 1, endpoints: [{ kind: 'https' as const, url: address }] };
    await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    // This device was added before Accounts had a content root, so it can't hand a computer the Account's keys.
    const keys = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(5));
    expect(await TokenStorage.setCredentialsForServerUrl(address, { serverId: descriptor.homeServerIdentityId }, {
        token: createAccountTokenForTests('key-repair-account'),
        encryption: { publicKey: encodeBase64(keys.publicKey), machineKey: encodeBase64(keys.secretKey) },
    })).toBe(true);
    runtimeFetchSpy.mockImplementation(async (input) => String(input).endsWith('/v1/account/encryption/currentness')
        ? Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: 'e2ee',
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(keys.publicKey) })
        : new Response('', { status: 404 }));
    const { TerminalConnectRouteBody } = await import('@/components/terminalConnect/TerminalConnectRouteBody');
    const request = { ...terminalRequest(address, descriptor.homeServerIdentityId), homeConnectionDescriptor: descriptor };
    const question: AdmittedTerminalConnect = { kind: 'ready', request, admittedRequest: {}, serverUrl: address };
    const credentials = { token: 'focused-account-token' };
    seedAdmittedQuestion(question, credentials);
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
        <TerminalConnectRouteBody source="inline" />
    </InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('terminal-connect-approve');
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-next')).not.toBeNull());
        expect(screen.getTextContent()).toContain('status.encryptedRepairNeeded');
        await screen.pressByTestIdAsync('terminal-connect-next');
        expect(pushSpy).toHaveBeenCalledExactlyOnceWith({ pathname: '/restore/show-qr', params: {
            serverId: profiles.resolveServerProfileScopeIdForIdentifier(descriptor.homeServerIdentityId), repairAccountId: 'key-repair-account',
        } });
        expect(replaceSpy).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

it('reads the target Account mode for approval preview without using focused Account key material', async () => {
    vi.stubGlobal('localStorage', createStorage());
    vi.stubGlobal('sessionStorage', createStorage());
    const profiles = await import('@/sync/domains/server/serverProfiles');
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const focused = await upsertAndActivateServer({ serverUrl: 'https://focused-e2ee.example.test', source: 'manual', scope: 'device' });
    const descriptor = {
        v: 1 as const,
        homeServerIdentityId: 'srv_plain_preview',
        canonicalServerUrl: 'https://plain-preview.example.test',
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: 'https://plain-preview.example.test' }],
    };
    await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const targetCredentials: AuthCredentials = { token: 'plain-preview-account-token' };
    expect(await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, {
        serverId: descriptor.homeServerIdentityId,
    }, targetCredentials)).toBe(true);
    const focusedCredentials: AuthCredentials = {
        token: 'focused-e2ee-account-token',
        secret: 'AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM=',
    };
    function focusedAccount({ children }: React.PropsWithChildren) {
        return <InjectedAuthProvider credentials={focusedCredentials}>{children}</InjectedAuthProvider>;
    }
    runtimeFetchSpy.mockClear();
    runtimeFetchSpy.mockImplementation(async (...args: unknown[]) => {
        const url = String(args[0]);
        return new Response(JSON.stringify({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: url.startsWith(descriptor.canonicalServerUrl) ? 'plain' : 'e2ee' }), {
            status: 200, headers: { 'content-type': 'application/json' },
        });
    });
    const request = {
        ...terminalRequest(descriptor.canonicalServerUrl, descriptor.homeServerIdentityId),
        homeConnectionDescriptor: descriptor,
    };
    seedAdmittedQuestion({ kind: 'ready', request, admittedRequest: {}, serverUrl: request.serverUrl }, focusedCredentials);
    const hook = await renderHook(() => useAdmittedApproval(), { wrapper: focusedAccount });
    await vi.waitFor(() => expect(hook.getCurrent().approvalDetails).toMatchObject({
        kind: 'ready', homeUrl: descriptor.canonicalServerUrl, storageMode: 'plain',
    }));
    expect(profiles.getActiveServerId()).toBe(focused.id);
    const modeReads = runtimeFetchSpy.mock.calls.filter((args) => String(args[0]).endsWith('/v1/account/encryption/currentness'));
    expect(modeReads).toHaveLength(1);
    expect(String(modeReads[0][0])).toBe(`${descriptor.canonicalServerUrl}/v1/account/encryption/currentness`);
    expect(new Headers(modeReads[0][1]?.headers).get('authorization')).toBe(`Bearer ${targetCredentials.token}`);
    await hook.unmount();

    // A link can repeat a saved Home id; that is not authority to reroute its bearer.
    const forgedUrl = 'https://untrusted-pairing-endpoint.example.test';
    const forgedRequest = {
        ...request,
        serverUrl: forgedUrl,
        homeConnectionDescriptor: {
            ...descriptor,
            canonicalServerUrl: forgedUrl,
            endpoints: [{ kind: 'https' as const, url: forgedUrl }],
        },
    };
    runtimeFetchSpy.mockClear();
    seedAdmittedQuestion({ kind: 'ready', request: forgedRequest, admittedRequest: {}, serverUrl: forgedUrl }, focusedCredentials);
    const forgedHook = await renderHook(() => useAdmittedApproval(), { wrapper: focusedAccount });
    // The explicit destination is kept for a fresh sign-in; no saved bearer is sent anywhere.
    await vi.waitFor(() => expect(forgedHook.getCurrent().approvalDetails).toEqual({
        kind: 'needs_sign_in', homeUrl: forgedUrl,
    }));
    expect(runtimeFetchSpy.mock.calls.filter((args) => String(args[0]).endsWith('/v1/account/encryption/currentness'))).toEqual([]);
    await forgedHook.unmount();
});
