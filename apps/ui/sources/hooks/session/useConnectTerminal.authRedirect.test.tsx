import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import tweetnacl from 'tweetnacl';
import { encodeTerminalConnectLinkV4Payload } from '@happier-dev/protocol/auth/terminalConnectLinkV4';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { TerminalConnectPresentation } from '@/auth/terminal/terminalConnectContinuation';
import type { IModal } from '@/modal';
import { buildTerminalConnectLinks } from '@happier-dev/cli-common/links';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installBrowserIrohSharedWorkerBoundary } from '@/dev/testkit/mocks/browserIrohSharedWorker';
import { resetPackagedBrowserIrohEndpointClientForTests } from '@/sync/runtime/browserIroh/endpointClient';
import { installTerminalRouteCommonModuleMocks } from '../../__tests__/routes/(app)/terminal/terminalRouteTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Expo Router is the navigation boundary. Its mock is registered before the static
// imports below load any route owner, so every navigation reaches this record.
const navigation = vi.hoisted(() => ({
    destination: null as unknown,
    async routerModule() {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const navigate = (href: unknown) => { navigation.destination = href; };
        return createExpoRouterMock({ router: { replace: navigate, push: navigate } }).module;
    },
}));
vi.mock('expo-router', () => navigation.routerModule());
const modalAlertSpy = vi.fn<IModal['alert']>();
const modalAlertAsyncSpy = vi.fn<IModal['alertAsync']>(async (...args) => { modalAlertSpy(...args); });
const modalConfirmSpy = vi.fn<IModal['confirm']>(async () => true);
const secureStore = vi.hoisted(() => new Map<string, string>());

// Only presentation, navigation, device storage and native SDK ports are replaced.
// Credential qualification, Home selection, Account currentness and sealing stay real.
installTerminalRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' }, {
            Dimensions: { get: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }) },
            useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
        });
    },
    router: navigation.routerModule,
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: key => key });
    },
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: {
        alert: (...args) => modalAlertSpy(...args),
        alertAsync: (...args) => modalAlertAsyncSpy(...args),
        confirm: (...args) => modalConfirmSpy(...args),
    } }).module;
});
vi.mock('expo-camera', () => ({ CameraView: {
    isModernBarcodeScannerAvailable: false,
    onModernBarcodeScanned: vi.fn(), launchScanner: vi.fn(), dismissScanner: vi.fn(),
} }));
vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => secureStore.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { secureStore.set(key, value); },
    deleteItemAsync: async (key: string) => { secureStore.delete(key); },
}));
vi.mock('@tauri-apps/api/core', async () => {
    const { createDesktopSecureStorageBoundary } = await import('@/dev/testkit/mocks/desktopSecureStorage');
    return { invoke: createDesktopSecureStorageBoundary().invoke };
});

const { renderScreen, standardCleanup } = await import('@/dev/testkit');
await initializeRealAppRuntimeForTests();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { useConnectTerminal } = await import('./useConnectTerminal');
const { clearTerminalConnectPresentation, takeTerminalConnectRouteHandoff, terminalConnectResumeHref } = await import('@/auth/terminal/terminalConnectContinuation');
const { useScannedAuthUrlProcessor } = await import('@/hooks/auth/useScannedAuthUrlProcessor');
const profiles = await import('@/sync/domains/server/serverProfiles');
const runtime = await import('@/sync/domains/server/serverRuntime');
const connection = await import('@/sync/runtime/orchestration/connectionManager');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const pending = await import('@/sync/domains/pending/pendingTerminalConnect');
const {
    createHomeGovernanceHarness, createAccountTokenForTests, installHomeGovernanceBoundaries,
} = await import('@/dev/testkit/harness/homeGovernanceHarness');

const CURRENT_URL = 'https://api.happier.dev';
const CURRENT_ID = 'srv_home_current';
const defaultPlatform = Platform.OS;
type Home = Readonly<{ id: string; url: string; identity: string; credentials: AuthCredentials | null }>;
let boundary: ReturnType<typeof createHomeGovernanceHarness>;
let restored: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let homes: Home[];

function keyedCredentials(account: string, byte = 7): AuthCredentials {
    const machineKey = new Uint8Array(32).fill(byte);
    return { token: createAccountTokenForTests(account, { currentAccount: true }), encryption: {
        machineKey: Buffer.from(machineKey).toString('base64'),
        contentRoot: Buffer.from(new Uint8Array(32).fill(91)).toString('base64'),
        publicKey: Buffer.from(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey).toString('base64'),
    } };
}
function descriptor(url = CURRENT_URL, identity = CURRENT_ID): HomeConnectionDescriptorV1 {
    return { v: 1, homeServerIdentityId: identity, canonicalServerUrl: url, revision: 1,
        endpoints: [{ kind: 'https', url }] };
}
function currentness(credentials: AuthCredentials | null, mode: 'plain' | 'e2ee') {
    if (mode === 'plain') return createPlainAccountEncryptionCurrentnessFixture();
    const key = credentials && 'encryption' in credentials
        ? new Uint8Array(Buffer.from(credentials.encryption.machineKey, 'base64'))
        : new Uint8Array(32).fill(99);
    return AccountEncryptionCurrentnessResponseSchema.parse({
        mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: 'signing-key-fingerprint',
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(key).publicKey),
        recipientEnvelopeReadiness: { status: 'available' },
    });
}
async function addHome(options: Readonly<{
    url?: string; identity?: string; credentials?: AuthCredentials | null; mode?: 'plain' | 'e2ee';
    publishDescriptor?: boolean;
}> = {}): Promise<Home> {
    const url = options.url ?? CURRENT_URL;
    const identity = options.identity ?? CURRENT_ID;
    const credentials = options.credentials === undefined ? null : options.credentials;
    const { parseToken } = await import('@/utils/auth/parseToken');
    const mode = options.mode ?? (credentials && ('encryption' in credentials || 'secret' in credentials) ? 'e2ee' : 'plain');
    const id = await boundary.addHome({
        name: identity, serverUrl: url, serverIdentityId: identity,
        ...(options.publishDescriptor === false ? {} : { publicServerUrl: url }),
        accountId: credentials ? parseToken(credentials.token) : null, ...(credentials ? { credentials } : {}),
        accountEncryptionMode: mode, active: false,
    });
    boundary.answer(id, '/v1/account/encryption/currentness', { body: currentness(credentials, mode) });
    boundary.answer(id, '/v1/auth/request/status', { body: { status: 'pending', supportsV2: true } });
    boundary.answer(id, 'POST /v1/auth/response', { body: { success: true } });
    const home = { id, url, identity, credentials };
    homes.push(home);
    return home;
}
async function renderEntry(home: Home) {
    if (home.credentials) {
        restored = await restoreServerAccountForTest({
            serverUrl: home.url, serverIdentityId: home.identity, credentials: home.credentials,
            additionalRequestOrigins: homes.map(item => item.url), request: boundary.request,
        });
    } else {
        await runtime.setActiveServer({ serverId: home.id });
        installHomeGovernanceBoundaries(boundary);
    }
    let direct: ReturnType<typeof useConnectTerminal> | undefined;
    let scanner: ReturnType<typeof useScannedAuthUrlProcessor> | undefined;
    let scannerPresentation: TerminalConnectPresentation | undefined;
    function Probe() {
        direct = useConnectTerminal();
        scanner = useScannedAuthUrlProcessor({
            allowedUrlKind: 'terminal', onPresentation: value => { scannerPresentation = value; },
        });
        return null;
    }
    await renderScreen(<AuthProvider initialCredentials={home.credentials}><Probe /></AuthProvider>);
    navigation.destination = null;
    modalAlertSpy.mockClear();
    modalConfirmSpy.mockClear();
    boundary.requests.length = 0;
    return async (url: string, origin: 'scanner' | 'manual' = 'manual') => {
        if (origin === 'scanner') {
            await act(async () => { await scanner!.processAuthUrl(url); });
            expect(navigation.destination).toBeNull();
            return scannerPresentation;
        }
        await act(async () => { await direct!.connectWithUrl(url); });
        expect(navigation.destination).toBe(terminalConnectResumeHref());
        return takeTerminalConnectRouteHandoff()?.presentation;
    };
}
function pairing(byte = 5) {
    const terminalSecretKey = new Uint8Array(32).fill(byte);
    const createdAtMs = Date.now();
    return {
        terminalPublicKey: tweetnacl.box.keyPair.fromSecretKey(terminalSecretKey).publicKey,
        secret: new Uint8Array(32).fill(12),
        createdAtMs,
        expiresAtMs: createdAtMs + 60_000,
    };
}
type Pairing = ReturnType<typeof pairing>;
function link(p: Pairing, options: Readonly<{
    url?: string; identity?: string; supportsTokenOnly?: boolean; descriptor?: HomeConnectionDescriptorV1;
}> = {}) {
    const homeDescriptor = options.descriptor ?? descriptor(options.url, options.identity);
    const payload = encodeTerminalConnectLinkV4Payload({
        v: 4, publicKeyB64Url: Buffer.from(p.terminalPublicKey).toString('base64url'),
        pairing: { v: 3, secretB64Url: Buffer.from(p.secret).toString('base64url'),
            createdAtMs: p.createdAtMs, expiresAtMs: p.expiresAtMs,
            homeServerIdentityId: homeDescriptor.homeServerIdentityId, supportsTokenOnly: options.supportsTokenOnly ?? true },
        homeConnectionDescriptor: homeDescriptor,
    });
    return 'happier://terminal?v4=' + payload;
}
function identityLink(p: Pairing, url: string, identity: string) {
    // The local web producer keeps explicit loopback targets that a mobile
    // producer correctly omits; the reader accepts either current carrier.
    return buildTerminalConnectLinks({
        webappUrl: new URL(url).origin, serverUrl: url, serverIdentityId: identity,
        publicKeyB64Url: Buffer.from(p.terminalPublicKey).toString('base64url'),
        pairing: { secretB64Url: Buffer.from(p.secret).toString('base64url'),
            createdAtMs: p.createdAtMs, expiresAtMs: p.expiresAtMs },
        supportsTokenOnly: true,
    }).webUrl;
}
function posts() { return boundary.requestsFor('/v1/auth/response'); }
function reads() { return boundary.requests.filter(request => request.path.split('?', 1)[0] === '/v1/auth/request/status'); }
async function authority() {
    return {
        active: runtime.getActiveServerSnapshot(),
        profiles: structuredClone(profiles.listServerProfiles()),
        credentials: await Promise.all(homes.map(async home => ({
            id: home.id, value: await TokenStorage.getCredentialsForServerUrl(home.url, { serverId: home.identity }),
        }))),
    };
}
beforeEach(async () => {
    await connection.disconnectActiveServerConnection();
    secureStore.clear();
    homes = [];
    boundary = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(boundary);
    clearTerminalConnectPresentation();
    modalConfirmSpy.mockReset().mockResolvedValue(true);
    modalAlertAsyncSpy.mockReset().mockImplementation(async (...args) => { modalAlertSpy(...args); });
});
afterEach(async () => {
    standardCleanup();
    clearTerminalConnectPresentation();
    await connection.disconnectActiveServerConnection();
    await restored?.dispose();
    restored = undefined;
    await boundary.reset();
    resetPackagedBrowserIrohEndpointClientForTests();
    vi.unstubAllGlobals();
    Platform.OS = defaultPlatform;
    secureStore.clear();
    vi.restoreAllMocks();
});

describe('terminal presentation admission through the shared entry points', () => {
    it('admits a Plain identity-bearing URL-only link at the recorded loopback address', async () => {
        Platform.OS = 'web';
        vi.stubGlobal('location', new URL('http://127.0.0.1:45437/terminal/connect'));
        const home = await addHome({
            url: 'http://127.0.0.1:41757', publishDescriptor: false,
            credentials: { token: createAccountTokenForTests('plain-account', { currentAccount: true }) }, mode: 'plain',
        });
        const open = await renderEntry(home);
        await expect(open(identityLink(pairing(), home.url, home.identity))).resolves.toMatchObject({ kind: 'ready' });
        expect(reads()).toEqual([expect.objectContaining({ token: null })]);
        expect(posts()).toHaveLength(0);
    });
    it('preserves the transport admission cause before an anonymous status request', async () => {
        Platform.OS = 'web';
        vi.stubGlobal('location', new URL('https://client.example.test/terminal/connect'));
        vi.stubGlobal('SharedWorker', undefined);
        const home = await addHome({ publishDescriptor: false });
        const open = await renderEntry(home);
        const strict: HomeConnectionDescriptorV1 = {
            ...descriptor(), endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] }],
        };
        await expect(open(link(pairing(), { descriptor: strict }))).resolves.toMatchObject({
            kind: 'unavailable', code: 'iroh_transport_unavailable',
        });
        expect(reads()).toHaveLength(0);
        expect(posts()).toHaveLength(0);
    });
    it.each(['scanner', 'manual'] as const)('presents a usable request through %s without sending credentials', async origin => {
        // Each case signs in as its own Account, so it can't join a read that the case before it left running.
        const home = await addHome({ credentials: keyedCredentials(`focused-account-${origin}`) });
        const open = await renderEntry(home);
        const request = pairing();
        await expect(open(link(request), origin)).resolves.toMatchObject({ kind: 'ready', serverUrl: home.url });
        expect(reads()).toEqual([expect.objectContaining({ token: null })]);
        expect(posts()).toHaveLength(0);
        expect(pending.getPendingTerminalConnect()).toMatchObject({
            serverIdentityId: CURRENT_ID,
            publicKeyB64Url: Buffer.from(request.terminalPublicKey).toString('base64url'),
        });
    });

    it.each([
        ['https', '&server=https%3A%2F%2Fhome.example.test'],
        ['http', '&server=http%3A%2F%2Fhome.tailnet.ts.net'],
        ['no-server', ''],
    ])('refuses immutable preview.2 %s links before network or authority changes', async (_name, server) => {
        const open = await renderEntry(await addHome());
        const before = await authority();
        const url = 'happier://terminal?key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
            + server + '&pairingSecret=AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE'
            + '&createdAt=1000&expiresAt=61000';
        await expect(open(url)).resolves.toMatchObject({ kind: 'update_required' });
        expect(await authority()).toEqual(before);
        expect(pending.getPendingTerminalConnect()).toBeNull();
        expect(boundary.requests).toHaveLength(0);
        expect(modalAlertSpy).not.toHaveBeenCalled();
    });

    it.each([['authorized', 'used'], ['not_found', 'gone']] as const)(
        'presents a signed-out %s answer as %s without sign-in custody', async (status, kind) => {
            const home = await addHome();
            const open = await renderEntry(home);
            boundary.answer(home.id, '/v1/auth/request/status', { body: { status, supportsV2: true } });
            await expect(open(link(pairing()))).resolves.toMatchObject({ kind });
            expect(pending.getPendingTerminalConnect()).toBeNull();
            expect(posts()).toHaveLength(0);
        });

    it('sends the anonymous request through the strict Iroh carrier when HTTPS is absent', async () => {
        Platform.OS = 'web';
        vi.stubGlobal('location', new URL('https://client.example.test/terminal/connect'));
        const home = await addHome({ publishDescriptor: false });
        const open = await renderEntry(home);
        const homeEndpointId = 'a'.repeat(64);
        boundary.answer(home.id, '/v1/auth/request/status', { body: { status: 'authorized', supportsV2: true } });
        const worker = installBrowserIrohSharedWorkerBoundary({
            respond: (request) => {
                const [method, target] = request.split(' ', 3);
                return boundary.request(new URL(target ?? '/', home.url).href, { method });
            },
        });
        const strict: HomeConnectionDescriptorV1 = {
            ...descriptor(), endpoints: [{ kind: 'iroh', endpointId: homeEndpointId, relayUrls: ['https://relay.example.test/'] }],
        };
        await expect(open(link(pairing(), { descriptor: strict }))).resolves.toMatchObject({ kind: 'used' });
        const statusRequests = worker.writtenRequests().filter(request => request.startsWith('GET /v1/auth/request/status?'));
        expect(statusRequests).toHaveLength(1);
        expect(statusRequests[0]).not.toMatch(/^authorization:/im);
        expect(reads()).toHaveLength(1);
        expect(pending.getPendingTerminalConnect()).toBeNull();
        expect(posts()).toHaveLength(0);
    });

    it('does not disclose signed-in credentials on an identity mismatch at the same URL', async () => {
        const home = await addHome({ credentials: keyedCredentials('focused-account') });
        const open = await renderEntry(home);
        const before = await authority();
        await expect(open(identityLink(pairing(), home.url, 'srv_other_home'))).resolves.toMatchObject({
            kind: 'unavailable', homeFailure: { kind: 'identity_mismatch' },
        });
        expect(await authority()).toEqual(before);
        expect(pending.getPendingTerminalConnect()).toBeNull();
        expect(reads()).toHaveLength(0);
        expect(posts()).toHaveLength(0);
    });

    it('fails before changing authority when anonymous status is forbidden', async () => {
        const home = await addHome({ credentials: keyedCredentials('focused-account') });
        const open = await renderEntry(home);
        const before = await authority();
        boundary.answer(home.id, '/v1/auth/request/status', { status: 403, body: { error: 'forbidden' } });
        await expect(open(link(pairing()))).resolves.toMatchObject({ kind: 'unavailable' });
        expect(await authority()).toEqual(before);
        expect(pending.getPendingTerminalConnect()).toBeNull();
        expect(posts()).toHaveLength(0);
    });

    it('leaves the focused Home unchanged until the person answers for another Home', async () => {
        const home = await addHome({ credentials: keyedCredentials('focused-account') });
        const other = await addHome({ url: 'https://other.example.test', identity: 'srv_other_home' });
        const open = await renderEntry(home);
        const before = await authority();
        await expect(open(link(pairing(), { url: other.url, identity: other.identity }))).resolves.toMatchObject({
            kind: 'ready', serverUrl: other.url,
        });
        expect(modalConfirmSpy).not.toHaveBeenCalled();
        expect(await authority()).toEqual(before);
        expect(pending.getPendingTerminalConnect()).toBeNull();
        expect(posts()).toHaveLength(0);
    });
});
