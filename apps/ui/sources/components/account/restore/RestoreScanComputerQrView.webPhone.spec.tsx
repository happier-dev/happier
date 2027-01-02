import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { HomeQrInviteV2Schema, HomeQrPairingStatusV2Schema, computeHomeQrBindingProofV2,
    createHomeQrReverseInviteV2, deriveHomeQrRendezvousSecretV2,
    type HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { makeAuthorizedHomeQrResponseForTests } from '@/auth/flows/homeQrTokenResponse.testkit';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { LEGACY_PAIRING_UPDATE_REQUIRED_RESTORE_ROUTE_PATH } from '@/auth/pairing/legacyPairingUpdateRequiredRoute';
import { enrollmentPollingBackoffMs } from '@/auth/enrollment/enrollmentPollingBackoff';
import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createAccountEncryptionCurrentnessFixtureForCredentials,
    createLegacyAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';
import { installBrowserIrohSharedWorkerBoundary } from '@/dev/testkit/mocks/browserIrohSharedWorker';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';

import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';

const boundary = vi.hoisted(() => ({
    focused: true, replace: vi.fn(), push: vi.fn(), preventRemove: vi.fn(), alert: vi.fn(async (..._args: unknown[]) => {}),
    params: {} as Record<string, string>,
    desktopStartupLinks: null as string[] | null,
    restored: vi.fn(), retried: vi.fn(), permission: { granted: true, status: 'granted', canAskAgain: true, expires: 'never' },
    requestPermission: vi.fn(async () => ({ granted: true })),
}));
installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('restore_scan_web_phone', { preserveGenerations: true });
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock({ router: { replace: boundary.replace, push: boundary.push }, params: () => boundary.params }).module);
vi.mock('@/utils/web/reactDomCjs', async () =>
    (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    invokeDesktopHost: async () => boundary.desktopStartupLinks,
    listenDesktopHostEvent: async () => () => {},
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
    .createModalModuleMock({ spies: { alertAsync: (...args) => boundary.alert(...args) } }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () => ({ ...(await import('@/dev/testkit/mocks/reactNavigation'))
    .createReactNavigationNativeMock({ usePreventRemove: locked => boundary.preventRemove(locked) }),
    useIsFocused: () => boundary.focused }));
vi.mock('@/text', async () => {
    const { en } = await import('@/text/translations/en');
    return (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
        translate: (key, params) => {
            if (key === 'connect.browserHomeUnreachable') return en.connect.browserHomeUnreachable;
            if (key === 'connect.addRequesterDeviceTitle') return en.connect.addRequesterDeviceTitle({ device: String(params?.device) });
            return key;
        },
    });
});
// Native camera SDK only: scanner permission, deduplication and restore routing remain real.
vi.mock('expo-camera', () => ({ CameraView: 'CameraView',
    useCameraPermissions: () => [boundary.permission, boundary.requestPermission] }));
// test-policy-boundary: analytics emits to an external telemetry service.
vi.mock('@/track', async importOriginal => ({ ...await importOriginal<typeof import('@/track')>(),
    trackAccountRestored: boundary.restored, trackAuthEnrollmentTransientRetry: boundary.retried }));

await initializeRealAppRuntimeForTests();
const profiles = await import('@/sync/domains/server/serverProfiles');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { buildHomeQrInviteDeepLink } = await import('@/auth/pairing/pairingUrl');
const { AuthProvider, InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { resetLaunchCurtainForTests } = await import('@/boot/launchCurtain');
const { clearPendingTerminalConnect, setPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
const { default: RestoreRoute } = await import('@/app/(app)/restore/index');
const { default: RestoreLostAccessRoute } = await import('@/app/(app)/restore/lost-access');
const { default: RestoreManualRoute } = await import('@/app/(app)/restore/manual');
const { default: RestoreShowQrRoute } = await import('@/app/(app)/restore/show-qr');
const { redirectSystemPath } = await import('@/app/+native-intent');
const { installDesktopDeepLinks } = await import('@/desktop/deepLinks/installDesktopDeepLinks');
const { openMarkdownLinkUrl } = await import('@/components/markdown/enriched/enrichedMarkdownLinkHandling');
const { RestoreScanComputerQrView } = await import('./RestoreScanComputerQrView');
const { QrCodeScannerView } = await import('@/components/qr/QrCodeScannerView');
const { RestoreIndexEmbedded } = await import('@/components/onboarding/restore/RestoreIndexEmbedded');
const { StepWaysRow } = await import('@/components/onboarding/unauthShell/StepFormParts');
const { FIRST_RUN_WORKFLOW_LAYER, StepMotionLayer } = await import('@/components/ui/motion/stepMotion/StepMotionLayer');

const { fetchPushTokens } = await import('@/sync/api/session/apiPush');
const { fetchSessionOrganizationSnapshot } = await import('@/sync/api/session/sessionOrganizationApi');

const privateOrigin = 'http://192.168.10.11:3005';
let observeHomeRequests: Array<{ path: string; protocol: string; signedIn: boolean }> | null = null;
const home = HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: 'srv_home_b',
    canonicalServerUrl: 'https://home-b.test', revision: 1, endpoints: [{ kind: 'https', url: 'https://home-b.test' }] });
const homes = createHomeGovernanceHarness();
const enrolledToken = createAccountTokenForTests('enrolled-home-b');
const encryptedApprover = { token: createAccountTokenForTests('trusted-home-b'),
    secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') };
type HttpRequest = Readonly<{ url: URL; body: Record<string, unknown>; token: string | null; signal?: AbortSignal | null }>;
type HttpReply = (request: HttpRequest) => Response | Promise<Response>;
const requests: HttpRequest[] = [];
const http = { features: vi.fn<HttpReply>(), register: vi.fn<HttpReply>(), request: vi.fn<HttpReply>(),
    poll: vi.fn<HttpReply>(), start: vi.fn<HttpReply>(), status: vi.fn<HttpReply>(), complete: vi.fn<HttpReply>() };
let localStorage: ReturnType<typeof installLocalStorageMock>;
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
let focusedHomeId = '';
let targetHomeId = '';
let focusedRuntimeOrigin: string | null = null;
let features = createRootLayoutFeaturesResponse();
let activeInvite: HomeQrInviteV2;
const holds: Array<ReturnType<typeof createDeferred<Response>>> = [];
function hold() { const result = createDeferred<Response>(); holds.push(result); return result; }
function observed(path: string) { return requests.filter(request => request.url.pathname === path); }
function forwardInvite() {
    return HomeQrInviteV2Schema.parse({ v: 2, intent: 'home_device', direction: 'trusted_home_displays', pairId: 'pair-b',
        home, qrSecretBase64Url: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
        issuedAtMs: Date.now() - 1_000, expiresAtMs: Date.now() + 120_000 });
}
const requesterKeys = new Map<string, Uint8Array>();
async function reverseInvite(requestedDeviceLabel: string | null = 'Marta’s phone') {
    const material = await createHomeQrReverseInviteV2({ home, nowMs: Date.now(),
        ...(requestedDeviceLabel === null ? {} : { requestedDeviceLabel }) });
    requesterKeys.set(material.invite.pairId, material.requesterPublicKey);
    return material.invite;
}
async function authorized(request: HttpRequest, token = enrolledToken) {
    return Response.json(await makeAuthorizedHomeQrResponseForTests(activeInvite, String(request.body.publicKey), token));
}
function requestedStatus() {
    if (activeInvite.direction !== 'requester_displays') throw new Error('Expected requester-displayed invite');
    const publicKey = requesterKeys.get(activeInvite.pairId);
    if (!publicKey) throw new Error('Requester registration is missing');
    return HomeQrPairingStatusV2Schema.parse({ state: 'requested', pairId: activeInvite.pairId,
        expiresAt: new Date(activeInvite.expiresAtMs).toISOString(), requestedPublicKey: encodeBase64(publicKey),
        requestedDeviceLabel: "Marta’s phone", homeServerIdentityId: home.homeServerIdentityId,
        bindingProof: computeHomeQrBindingProofV2({ direction: activeInvite.direction,
            qrSecret: decodeBase64(activeInvite.qrSecretBase64Url, 'base64url'), pairId: activeInvite.pairId,
            homeServerIdentityId: home.homeServerIdentityId, requesterPublicKey: publicKey, expiresAtMs: activeInvite.expiresAtMs }) });
}
async function trustTargetHome() {
    await TokenStorage.setCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId },
        { token: createAccountTokenForTests('trusted-home-b') });
}
async function mount(props: Partial<React.ComponentProps<typeof RestoreScanComputerQrView>> = {}) {
    return renderScreen(<AuthProvider initialCredentials={null}>
        <RestoreScanComputerQrView entryIntent="add_home" {...props} />
    </AuthProvider>);
}
function enterBrowserDocument(href: string, type: 'navigate' | 'reload' = 'navigate') {
    browser.reconfigureUrl(new URL(href, browser.window.location.href).href);
    const name = browser.window.location.href;
    Object.defineProperty(browser.window.performance, 'getEntriesByType', {
        configurable: true,
        value: (entryType: string) => entryType === 'navigation' ? [{ name, type }] : [],
    });
    resetLaunchCurtainForTests();
    browser.window.document.documentElement.classList.add('launch-planet');
}

async function mountRestoreRoute(href: string, signedIn: boolean | AuthCredentials = true) {
    const url = new URL(href, 'https://app.test');
    expect(url.pathname).toBe('/restore');
    boundary.params = Object.fromEntries(url.searchParams);
    const credentials = typeof signedIn === 'object' ? signedIn : signedIn ? { token: createAccountTokenForTests('approver') } : null;
    return renderScreen(<AuthProvider initialCredentials={credentials}>
        <RestoreRoute />
    </AuthProvider>);
}

async function openRequesterInvite(origin: 'scan' | 'paste' | 'native' | 'desktop' | 'transcript', invite: HomeQrInviteV2) {
    activeInvite = invite;
    const link = buildHomeQrInviteDeepLink({ invite });
    if (origin === 'scan') {
        const screen = await mountRestoreRoute('/restore?entryIntent=add_home');
        await scan(screen, invite);
        return screen;
    }
    if (origin === 'paste') {
        const screen = await mountRestoreRoute('/restore?view=link');
        await act(async () => screen.findByTestId('restore-pairing-link-input')!.props.onChangeText(link));
        return screen;
    }
    if (origin === 'native') return mountRestoreRoute(redirectSystemPath({ path: link, initial: true }));
    if (origin === 'desktop') {
        boundary.desktopStartupLinks = [link];
        const navigate = vi.fn<(href: string) => void>();
        const dispose = installDesktopDeepLinks(navigate);
        try {
            await vi.waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
            return await mountRestoreRoute(navigate.mock.calls[0]![0]);
        } finally {
            dispose();
            boundary.desktopStartupLinks = null;
        }
    }
    const openAppHref = vi.fn((_href: string) => true);
    await openMarkdownLinkUrl(link, undefined, { openAppHref });
    expect(openAppHref).toHaveBeenCalledTimes(1);
    return mountRestoreRoute(openAppHref.mock.calls[0]![0]);
}
function cameraScan(screen: Awaited<ReturnType<typeof mount>>, value: string) {
    return screen.findByType('CameraView').props.onBarcodeScanned({ type: 'qr', data: value }) as Promise<void>;
}
async function scan(screen: Awaited<ReturnType<typeof mount>>, invite = forwardInvite()) {
    activeInvite = invite;
    await act(async () => { await cameraScan(screen, buildHomeQrInviteDeepLink({ invite })); });
}
async function beginScan(screen: Awaited<ReturnType<typeof mount>>, invite = forwardInvite()) {
    activeInvite = invite;
    let completion!: Promise<void>;
    await act(async () => { completion = cameraScan(screen, buildHomeQrInviteDeepLink({ invite })); });
    return { completion };
}
async function beginRequesterApproval(screen: Awaited<ReturnType<typeof mount>>, invite?: HomeQrInviteV2) {
    await scan(screen, invite ?? await reverseInvite());
    const button = screen.findAllByTestId('restore-enrollment-approve').find(node => typeof node.props.action === 'function');
    if (!button) throw new Error('Expected an Approve button action');
    let completion!: Promise<void>;
    await act(async () => { completion = button.props.action(); });
    return { completion };
}
async function expectNoAdoption() {
    expect(await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId })).toBeNull();
    expect(boundary.replace).not.toHaveBeenCalled();
    expect(profiles.getActiveServerSnapshot().serverId).toBe(focusedHomeId);
}

beforeEach(async () => {
    retirePresentationNotice();
    vi.useRealTimers();
    browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/restore' });
    localStorage = installLocalStorageMock();
    await homes.reset(); resetServerFeaturesClientForTests();
    boundary.focused = true;
    for (const spy of [boundary.replace, boundary.push, boundary.preventRemove, boundary.restored, boundary.retried]) spy.mockClear();
    boundary.alert.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn() } });
    focusedHomeId = await homes.addHome({ name: 'Focused Home A', serverUrl: 'https://home-a.test' });
    targetHomeId = await homes.addHome({ name: 'Home B', serverUrl: home.canonicalServerUrl,
        serverIdentityId: home.homeServerIdentityId, active: false, accountId: 'enrolled-home-b' });
    targetHomeId = (await profiles.adoptHomeProfile({ descriptor: home, source: 'manual',
        descriptorAuthority: 'current_connection_observation' })).id;
    // The server Account exists; this device has not enrolled into it yet.
    await TokenStorage.removeCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId });
    features = createRootLayoutFeaturesResponse();
    features.capabilities.serverIdentity.serverIdentityId = home.homeServerIdentityId;
    features.capabilities.server.canonicalServerUrl = home.canonicalServerUrl;
    tryWriteServerEnabledBitInPlace(features, 'auth.pairing.desktopQrMobileScan', true);
    tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', true);
    activeInvite = forwardInvite(); requests.length = 0; requesterKeys.clear(); focusedRuntimeOrigin = null;
    http.features.mockReset().mockImplementation(() => Response.json(features));
    http.register.mockReset().mockImplementation(() => Response.json({ state: 'requested' }));
    http.request.mockReset().mockImplementation(() => Response.json({ state: 'requested' }));
    http.poll.mockReset().mockImplementation(request => authorized(request));
    http.start.mockReset().mockImplementation(() => Response.json({ pairId: activeInvite.pairId, expiresAt: new Date(activeInvite.expiresAtMs).toISOString() }));
    http.status.mockReset().mockImplementation(() => Response.json(requestedStatus()));
    http.complete.mockReset().mockImplementation(() => Response.json({}));
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (observeHomeRequests && (url.origin === privateOrigin || url.origin === home.canonicalServerUrl)
            && (url.pathname === '/v2/session-organization' || url.pathname === '/v1/push-tokens')) {
            observeHomeRequests.push({ path: url.pathname, protocol: url.protocol, signedIn: new Headers(init?.headers).has('Authorization') });
            return url.pathname === '/v1/push-tokens' ? Response.json({ tokens: [] }) : Response.json({ error: 'Not found' }, { status: 404 });
        }
        if (observeHomeRequests && url.origin === privateOrigin && url.pathname === '/v1/features') {
            return Response.json(features);
        }
        if (url.origin !== home.canonicalServerUrl && url.origin !== focusedRuntimeOrigin) return homes.request(input, init);
        const bearer = new Headers(init?.headers).get('Authorization');
        const request: HttpRequest = { url, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {},
            token: bearer?.startsWith('Bearer ') ? bearer.slice(7) : null, signal: init?.signal };
        requests.push(request);
        let handler: HttpReply | undefined;
        if (url.pathname === '/v1/features') handler = http.features;
        if (url.pathname === '/v2/auth/account/request') handler = 'pairId' in request.body ? http.poll : http.register;
        if (url.pathname === '/v1/auth/pairing/request') handler = http.request;
        if (url.pathname === '/v1/auth/pairing/start') handler = http.start;
        if (url.pathname === '/v1/auth/pairing/status') handler = http.status;
        if (url.pathname === '/v1/auth/account/response') handler = http.complete;
        if (url.pathname === '/v1/account/encryption/currentness') {
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId });
            if (credentials) return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
        }
        if (url.pathname === '/v1/auth/pairing/consume') return Response.json({ success: true });
        if (url.origin === privateOrigin && url.pathname === '/health') return Response.json({ status: 'ok' });
        return handler ? await waitForNetworkResponseForTests(Promise.resolve(handler(request)), init?.signal) : homes.request(input, init);
    });
});
afterEach(async () => {
    await standardCleanup();
    for (const held of holds.splice(0)) held.resolve(Response.json({}, { status: 410 }));
    await flushHookEffects();
    await disconnectActiveServerConnection();
    resetLaunchCurtainForTests();
    vi.useRealTimers(); await homes.reset(); localStorage.restore(); vi.unstubAllGlobals(); vi.restoreAllMocks(); browser.restore();
});

describe('RestoreScanComputerQrView (web phone)', () => {
    it.each(['navigate', 'reload'] as const)('replaces a signed-in browser %s to bare restore without mounting the page', async type => {
        const credentials = { token: createAccountTokenForTests('returning-account'), secret: encryptedApprover.secret };
        await homes.switchAccount(focusedHomeId, 'returning-account', credentials);
        homes.answer(focusedHomeId, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
        });
        enterBrowserDocument('/restore', type);
        const screen = await mountRestoreRoute('/restore', credentials);
        expect(boundary.replace).toHaveBeenCalledExactlyOnceWith('/');
        expect(screen.findByTestId('unauth-shell-route-restore')).toBeNull();
    });

    it('replaces bare restore for a signed-in Account missing its key without reading currentness', async () => {
        const credentials = { token: createAccountTokenForTests('returning-account') };
        await homes.switchAccount(focusedHomeId, 'returning-account', credentials);
        const endpoint = '/v1/account/encryption/currentness';
        homes.answer(focusedHomeId, endpoint, {
            body: createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(11) }),
        });
        enterBrowserDocument('/restore');
        boundary.params = {};
        // Inject auth so unrelated connection startup does not read currentness in this route test.
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><RestoreRoute /></InjectedAuthProvider>);
        expect(homes.requestsFor(endpoint)).toHaveLength(0);
        expect(boundary.replace).toHaveBeenCalledExactlyOnceWith('/');
        expect(screen.findByTestId('unauth-shell-route-restore')).toBeNull();
    });

    it('keeps bare restore reachable when a signed-in Session opens it inside the App', async () => {
        enterBrowserDocument('/session/session-a');
        browser.window.history.pushState(null, '', '/restore');
        const screen = await mountRestoreRoute('/restore', encryptedApprover);
        expect(screen.findByTestId('unauth-shell-route-restore')).not.toBeNull();
        expect(boundary.replace).not.toHaveBeenCalled();
    });

    it.each([
        ['entryIntent=add_home', 'restore-wizard'],
        ['view=link', 'restore-pairing-link-input'],
        ['provider=github&reason=provider_already_linked', 'restore-wizard'],
        ['returnTo=%2Fsettings%2Faccount', 'restore-wizard'],
    ])('keeps a signed-in restore visit with %s', async (query, testID) => {
        const href = '/restore?' + query;
        enterBrowserDocument('/restore');
        const screen = await mountRestoreRoute(href, encryptedApprover);
        expect(screen.findByTestId(testID)).not.toBeNull();
        expect(boundary.replace).not.toHaveBeenCalled();
    });

    it('opens the requester approval from a pairing handoff while signed in', async () => {
        enterBrowserDocument('/restore');
        const link = buildHomeQrInviteDeepLink({ invite: await reverseInvite() });
        const screen = await mountRestoreRoute(redirectSystemPath({ path: link, initial: true }), encryptedApprover);
        expect(screen.findByTestId('restore-requester-approval-title')).not.toBeNull();
        expect(boundary.replace).not.toHaveBeenCalled();
    });

    it('shows the legacy pairing notice while signed in', async () => {
        enterBrowserDocument('/restore');
        const screen = await mountRestoreRoute(LEGACY_PAIRING_UPDATE_REQUIRED_RESTORE_ROUTE_PATH, encryptedApprover);
        expect(screen.getTextContent()).toContain('connect.legacyPairingUpdateRequiredBody');
        expect(boundary.replace).not.toHaveBeenCalled();
    });

    it.each([
        ['/restore/manual', RestoreManualRoute, 'restore-manual-wizard'],
        ['/restore/show-qr', RestoreShowQrRoute, 'restore-show-qr'],
        ['/restore/lost-access', RestoreLostAccessRoute, 'restore-lost-access-wizard'],
    ] as const)('opens %s directly with a signed-in Account', async (href, Route, testID) => {
        enterBrowserDocument(href);
        boundary.params = {};
        const screen = await renderScreen(<AuthProvider initialCredentials={encryptedApprover}><Route /></AuthProvider>);
        expect(screen.findByTestId(testID)).not.toBeNull();
        expect(boundary.replace).not.toHaveBeenCalled();
    });

    it('lets pairing complete on a bare restore document that opened signed out', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        enterBrowserDocument('/restore');
        const screen = await mountRestoreRoute('/restore', false);
        expect(screen.findByTestId('unauth-shell-route-restore')).not.toBeNull();
        expect(boundary.replace).not.toHaveBeenCalled();
        const openScanner = screen.findByTestId('restore-open-scan-qr');
        if (openScanner) await screen.pressByTestIdAsync('restore-open-scan-qr');
        await scan(screen);
        expect(boundary.replace).toHaveBeenCalledExactlyOnceWith('/');
        expect(boundary.restored).toHaveBeenCalledTimes(1);
    });

    it('offers Lost access alongside a fresh link after a pasted link expires', async () => {
        const onOpenPairingLinkEntry = vi.fn();
        const onOpenLostAccess = vi.fn();
        const invite = { ...forwardInvite(), expiresAtMs: Date.now() - 1 };
        const screen = await mount({ entryIntent: 'enter_home', embedded: true,
            initialPairingLink: buildHomeQrInviteDeepLink({ invite }),
            onHeadingChange: () => {}, onOpenPairingLinkEntry, onOpenLostAccess });
        await flushHookEffects();
        expect(screen.findByTestId('restore-enrollment-paste-new')).toBeTruthy();
        await screen.pressByTestIdAsync('restore-open-lost-access');
        expect(onOpenLostAccess).toHaveBeenCalledTimes(1);
    });

    it('offers a fresh scan when the approving device needs to re-link', async () => {
        http.poll.mockImplementation(() => Response.json({ state: 're_link_required' }));
        const screen = await mount({ entryIntent: 'enter_home', embedded: true, onHeadingChange: () => {} });
        await scan(screen);

        expect(screen.getTextContent()).toContain('connect.pairingApproverRelinkRequiredBody');
        expect(screen.findByTestId('restore-enrollment-scan-new')).toBeTruthy();
        await expectNoAdoption();
    });

    it.each(['scan', 'paste'] as const)('hands a new device’s code to its host by %s without asking or calling the Home', async (entry) => {
        const invite = await reverseInvite();
        const link = buildHomeQrInviteDeepLink({ invite });
        const onRequesterInvite = vi.fn();
        const screen = await mount({ entryIntent: 'add_home', embedded: true, onRequesterInvite,
            ...(entry === 'paste' ? { initialPairingLink: link } : {}) });
        if (entry === 'scan') await scan(screen, invite);
        else await flushHookEffects();

        expect(onRequesterInvite).toHaveBeenCalledExactlyOnceWith(link);
        expect(screen.findByTestId('restore-enrollment-approve')).toBeNull();
        expect(observed('/v1/auth/pairing/start')).toHaveLength(0);
    });

    it.each([true, false])('says it is looking for a code only while the camera can look (allowed: %s)', async (granted) => {
        const allowed = boundary.permission;
        boundary.permission = { ...allowed, granted, status: granted ? 'granted' : 'denied' };
        try {
            const screen = await mount({ entryIntent: 'enter_home', embedded: true, onHeadingChange: () => {} });
            expect(screen.getTextContent().includes('connect.lookingForCode')).toBe(granted);
            expect(screen.getTextContent().includes('modals.cameraPermissionsRequiredToScanQr')).toBe(!granted);
        } finally {
            boundary.permission = allowed;
        }
    });

    // VISUAL-E round 12, lab No camera: a refused camera is said plainly, Paste becomes the step's action and Retry the
    // quiet second; the paste well is not offered twice.
    it('makes Paste the step’s action when the camera is refused, with Retry as the quiet second way', async () => {
        const allowed = boundary.permission;
        boundary.permission = { ...allowed, granted: false, status: 'denied' };
        try {
            const onOpenPairingLinkEntry = vi.fn();
            const headings: unknown[] = [];
            const screen = await mount({ entryIntent: 'enter_home', embedded: true, onOpenPairingLinkEntry,
                onHeadingChange: (heading) => { headings.push(heading); } });
            await flushHookEffects();
            expect(headings.at(-1)).toBe('camera_refused');
            expect(screen.findByTestId('restore-scan-retry-permission')).not.toBeNull();
            expect(screen.findByTestId('restore-enter-pairing-link')).toBeNull();
            await screen.pressByTestIdAsync('restore-scan-paste-link');
            expect(onOpenPairingLinkEntry).toHaveBeenCalledOnce();
        } finally {
            boundary.permission = allowed;
        }
    });

    it('renders the real scanner and keeps pairing-link entry reachable on web', async () => {
        const onOpenPairingLinkEntry = vi.fn();
        const screen = await mount({ onOpenPairingLinkEntry });
        expect(screen.findByType('CameraView')).toBeTruthy();
        expect(screen.findByTestId('restore-open-manual')).toBeNull();
        expect(screen.findByTestId('restore-show-qr-instead')).toBeNull();
        expect(screen.findByTestId('restore-pairing-link-details')).toBeNull();
        await screen.pressByTestIdAsync('restore-enter-pairing-link');
        expect(onOpenPairingLinkEntry).toHaveBeenCalledOnce();
    });

    it('opens the supplied recovery step when adding a Home in an embedded scanner', async () => {
        const onOpenSecretKeyLogin = vi.fn();
        const screen = await mount({ embedded: true, onOpenSecretKeyLogin, onHeadingChange: () => {} });
        await screen.pressByTestIdAsync('restore-open-manual');
        expect(onOpenSecretKeyLogin).toHaveBeenCalledOnce();
    });

    it('offers pairing-link entry when Welcome hosts the phone scanner actions', async () => {
        const onOpenPairingLinkEntry = vi.fn();
        const screen = await mount({
            entryIntent: 'enter_home',
            embedded: true,
            onOpenPairingLinkEntry,
            renderAdditionalSignInWays: (_onLeave, ways) => <StepWaysRow ways={ways ?? []} />,
        });

        expect(screen.findByType('CameraView')).toBeTruthy();
        expect(screen.findByTestId('restore-enter-pairing-link')).not.toBeNull();
        await screen.pressByTestIdAsync('restore-enter-pairing-link');
        expect(onOpenPairingLinkEntry).toHaveBeenCalledOnce();
    });
    it('does not let focused Home A disable scanning a feature-enabled Home B invite', async () => {
        // Home A's real default feature catalog disables QR pairing.
        const screen = await mount();
        await scan(screen);
        expect(screen.getTextContent()).toContain('connect.homeAddedPreservedFocusBody');
    });
    it('fails closed against the parsed target Home when that Home disables QR enrollment', async () => {
        tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', false);
        const screen = await mount(); await scan(screen);
        expect(observed('/v2/auth/account/request')).toHaveLength(0);
        expect(observed('/v1/auth/pairing/request')).toHaveLength(0);
        expect(screen.getTextContent()).toContain('connect.updateRequiredBody');
        expect(screen.findByTestId('restore-enrollment-retry')).toBeNull();
        await expectNoAdoption();
    });
    it('ends a browser scan after one attempt when its private Home route requires a relay', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('location', { origin: 'https://app.test', href: 'https://app.test/restore' });
        const worker = installBrowserIrohSharedWorkerBoundary({ respond: () => Response.json(features) });
        const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...home, revision: 2,
            endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] });
        const screen = await mount();
        const { completion } = await beginScan(screen, HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: descriptor }));

        // A terminal result must render before either a retry wake or invite expiration.
        const firstResult = screen.getTextContent();
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); await completion; });
        expect.soft(firstResult).toContain('This browser can’t reach this Home. An HTTPS address for this Home can help.');
        expect.soft(screen.getTextContent()).not.toContain('connect.pairingQrExpired');
        expect.soft(screen.findByTestId('restore-enrollment-retry')).toBeNull();
        expect.soft(boundary.retried).not.toHaveBeenCalled();
        expect(worker.commands.filter(command => command.kind === 'acquireLease')).toHaveLength(0);
        await expectNoAdoption();
    });

    it('retries transient browser-Iroh setup and probes the exact Home through its real semantic carrier', async () => {
        vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0);
        vi.stubGlobal('location', { origin: 'https://app.test', href: 'https://app.test/restore' });
        const descriptor = HomeConnectionDescriptorV1Schema.parse({ ...home, revision: 2,
            endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.test/'] }] });
        tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', false);
        let featureFailures = 1;
        const worker = installBrowserIrohSharedWorkerBoundary({ acquireFailures: 1, respond: () => {
            if (featureFailures-- > 0) return Response.json({}, { status: 503 });
            return Response.json(features);
        } });
        const screen = await mount();
        const { completion } = await beginScan(screen, HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: descriptor }));
        await vi.waitFor(() => expect(worker.commands.some(command => command.kind === 'acquireLease')).toBe(true));
        await act(async () => { await vi.advanceTimersByTimeAsync(3_000); await completion; });
        expect(worker.commands.filter(command => command.kind === 'acquireLease')).toHaveLength(2);
        expect(worker.commands.some(command => command.kind === 'openStream' && command.endpointId === 'a'.repeat(64))).toBe(true);
        expect(worker.writtenRequests().some(request => request.startsWith('GET /v1/features HTTP/1.1'))).toBe(true);
        expect(observed('/v1/features')).toHaveLength(0);
        expect(screen.getTextContent()).toContain('connect.updateRequiredBody');
    });
    it('marks the QR scanner inactive when the restore route is covered by another screen', async () => {
        boundary.focused = false;
        const screen = await mount();
        expect(screen.findByType(QrCodeScannerView).props.active).toBe(false);
        expect(screen.findAllByType('CameraView')).toHaveLength(0);
    });
    it.each([true, false])('routes account-connect guidance through the embedded restore owner (alternate QR %s)', async supported => {
        const onShowQrInstead = supported ? vi.fn() : undefined;
        if (supported) boundary.alert.mockImplementationOnce(async (...args: unknown[]) => {
            (args[2] as Array<{ text?: string; onPress?: () => void }>).find(button => button.text === 'connect.showQrInstead')?.onPress?.();
        });
        const screen = await mount({ embedded: true, onShowQrInstead });
        await act(async () => { await cameraScan(screen, 'happier:///account?abc123'); });
        expect(observed('/v1/auth/pairing/start')).toHaveLength(0);
        expect(boundary.alert).toHaveBeenCalled();
        if (supported) expect(onShowQrInstead).toHaveBeenCalledOnce();
        else expect(boundary.alert.mock.calls[0]?.[2]).toEqual([{ text: 'common.ok' }]);
    });
    it('enrolls the exact V2 Home without an advisory descriptor or focused login', async () => {
        const screen = await mount(); await scan(screen);
        const request = observed('/v1/auth/pairing/request')[0]!;
        expect(request.body).toMatchObject({ pairId: 'pair-b', homeServerIdentityId: home.homeServerIdentityId,
            secret: encodeBase64(deriveHomeQrRendezvousSecretV2(new Uint8Array(32).fill(4)), 'base64url') });
        expect(request.token).toBeNull();
        expect(await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId })).toEqual({ token: enrolledToken });
        expect(profiles.getServerProfileById(targetHomeId)?.serverIdentityId).toBe(home.homeServerIdentityId);
        expect(profiles.getActiveServerSnapshot().serverId).toBe(focusedHomeId);
        expect(boundary.restored).toHaveBeenCalledOnce();
        expect(screen.getTextContent()).toContain('connect.homeAddedPreservedFocusBody');
        expect(screen.getTextContent()).toContain('home-b.test');
        expect(screen.findByTestId('restore-enrollment-done')).not.toBeNull();
        expect(boundary.alert).not.toHaveBeenCalled();
    });
    it.each([
        { saved: 'nowhere', asks: false }, { saved: 'at another address', asks: true },
        { saved: 'from another link', asks: false }, { saved: 'from another link, signed in', asks: true },
        { saved: 'from another link, signed in, and twice', asks: false },
    ] as const)('joins a private HTTP Home from its code (saved $saved, asks: $asks)', async ({ saved, asks }) => {
        // An https page may not contact a plain http address at all.
        vi.stubGlobal('location', new URL('http://app.test/restore'));
        const { Modal } = await import('@/modal');
        const answer = createDeferred<boolean>();
        const confirm = vi.spyOn(Modal, 'confirm').mockReturnValue(answer.promise);
        const descriptorAt = (url: string) => ({ ...home, canonicalServerUrl: url, endpoints: [{ kind: 'https' as const, url }] });
        await profiles.removeServerProfile(targetHomeId);
        const earlier = 'http://192.168.10.12:3005';
        if (saved !== 'nowhere') await profiles.adoptHomeProfile({ descriptor: descriptorAt(earlier), source: saved === 'at another address' ? 'manual' : 'qr',
            descriptorAuthority: saved === 'at another address' ? 'current_connection_observation' : 'advisory' });
        if (saved.includes('signed in')) await TokenStorage.setCredentialsForServerUrl(earlier, { serverId: home.homeServerIdentityId },
            { token: createAccountTokenForTests('kept-sign-in') });
        if (saved.endsWith('twice')) {
            const key = [...localStorage.store.keys()].find((name) => name.endsWith('server-state-v1'))!;
            const state = JSON.parse(localStorage.store.get(key)!);
            state.servers[focusedHomeId].legacyServerIds = [home.homeServerIdentityId];
            localStorage.store.set(key, JSON.stringify(state));
            expect(profiles.resolveServerProfileForPortableIdentity(home.homeServerIdentityId).kind).toBe('ambiguous');
        }
        features.capabilities.server.canonicalServerUrl = privateOrigin;
        focusedRuntimeOrigin = privateOrigin;
        const poll = hold();
        if (!asks) http.poll.mockImplementationOnce(() => poll.promise);
        const screen = await mount({ entryIntent: 'enter_home' });
        const invite = HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: descriptorAt(privateOrigin) });
        const homesBefore = structuredClone(profiles.listServerProfiles());
        const { completion } = await beginScan(screen, invite);
        if (asks) {
            await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
            // The question says it; the page behind and the page after a no stay silent.
            expect(confirm.mock.calls[0]![1]).toContain('errors.privateHomeHttpNotice');
            expect(screen.getTextContent()).not.toContain('errors.privateHomeHttpNotice');
            answer.resolve(false);
            await act(async () => { await completion; });
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(requests).toEqual([]);
            expect(screen.getTextContent()).not.toContain('errors.privateHomeHttpNotice');
            // Nobody refused anything: the camera is live again, and the code still in front of it doesn't ask by itself.
            expect(screen.getTextContent()).not.toContain('connect.pairingRejected');
            await scan(screen, invite);
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(profiles.listServerProfiles()).toEqual(homesBefore);
            await scan(screen, HomeQrInviteV2Schema.parse({ ...invite, pairId: 'pair-c' }));
            expect(confirm).toHaveBeenCalledTimes(2);
            return;
        }
        if (saved.endsWith('twice')) {
            // Nothing says which of the two the code means, so nothing is joined.
            await act(async () => { await completion; });
            expect(new Set(requests.map(({ url }) => url.pathname))).toEqual(new Set(['/v1/features', '/health']));
            expect(requests.filter(({ token }) => token !== null)).toEqual([]);
            return;
        }
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalled());
        // Said while this device joins; the code itself was the person's choice.
        expect(screen.getTextContent().split('errors.privateHomeHttpNotice')).toHaveLength(2);
        poll.resolve(await authorized(observed('/v2/auth/account/request').at(-1)!));
        await act(async () => { await completion; });
        expect(confirm).not.toHaveBeenCalled();
        expect(boundary.replace).toHaveBeenCalledWith('/');
        expect(new Set(requests.map(({ url }) => url.origin))).toEqual(new Set([privateOrigin]));
    });
    it('tells the ways under a pasted link which Home the page or its question calls not encrypted', async () => {
        vi.stubGlobal('location', new URL('http://app.test/restore'));
        const { Modal } = await import('@/modal');
        const answer = createDeferred<boolean>();
        vi.spyOn(Modal, 'confirm').mockReturnValue(answer.promise);
        const at = (url: string) => ({ ...home, canonicalServerUrl: url, endpoints: [{ kind: 'https' as const, url }] });
        await profiles.removeServerProfile(targetHomeId);
        await profiles.adoptHomeProfile({ descriptor: at('http://192.168.10.12:3005'), source: 'manual', descriptorAuthority: 'current_connection_observation' });
        const saved = profiles.resolveServerProfileForPortableIdentity(home.homeServerIdentityId);
        let submit!: (link: string) => Promise<true | 'cancelled'>;
        let said: string | undefined;
        const screen = await mount({ entryIntent: 'enter_home', embedded: true,
            renderPairingLinkEntry: (send, plainHttpProfileId) => { submit = send; said = plainHttpProfileId; return null; } });
        const invite = HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: at(privateOrigin) });
        expect(said).toBeUndefined();
        let completion!: Promise<true | 'cancelled'>;
        await act(async () => { completion = submit(buildHomeQrInviteDeepLink({ invite })); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalled());
        expect(said).toBe(saved.kind === 'resolved' ? saved.profile.id : null);
        expect(screen.getTextContent()).not.toContain('errors.privateHomeHttpNotice');
        answer.resolve(false);
        await act(async () => { await completion; });
    });
    it.each(['first open', 'route', 'opened link'] as const)('takes a cancelled address question back to where the link came from ($0)', async (entry) => {
        vi.stubGlobal('location', new URL('http://app.test/restore'));
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const at = (url: string) => ({ ...home, canonicalServerUrl: url, endpoints: [{ kind: 'https' as const, url }] });
        await profiles.removeServerProfile(targetHomeId);
        await profiles.adoptHomeProfile({ descriptor: at('http://192.168.10.12:3005'), source: 'manual', descriptorAuthority: 'current_connection_observation' });
        const link = buildHomeQrInviteDeepLink({ invite: HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: at(privateOrigin) }) });
        const screen = entry === 'first open' ? await renderScreen(<AuthProvider initialCredentials={null}>
            <StepMotionLayer layerKey={FIRST_RUN_WORKFLOW_LAYER}>
                <RestoreIndexEmbedded entryIntent="enter_home" initialView="paste" onBack={() => {}} />
            </StepMotionLayer>
        </AuthProvider>) : await mountRestoreRoute(entry === 'route'
            ? '/restore?view=link' : redirectSystemPath({ path: link, initial: true }), false);
        if (entry !== 'opened link') {
            await act(async () => screen.findByTestId('restore-pairing-link-input')!.props.onChangeText(link));
        }
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        await flushHookEffects();

        expect(screen.getTextContent()).not.toContain('connect.pairingRejected');
        expect(requests).toEqual([]);
        if (entry === 'opened link') {
            expect(screen.findByType('CameraView')).toBeTruthy();
            expect(confirm).toHaveBeenCalledTimes(1);
            return;
        }
        expect(screen.findByTestId('restore-pairing-link-input')!.props.value).toBe(link);
        expect(screen.findByTestId('restore-pairing-link-error')).toBeNull();
        await screen.pressByTestIdAsync('restore-pairing-link-submit');
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    });
    it('reads session organization at the address used to add the Home', async () => {
        await profiles.removeServerProfile(targetHomeId);
        const descriptor = HomeConnectionDescriptorV1Schema.parse({
            ...home,
            canonicalServerUrl: privateOrigin,
            endpoints: [...home.endpoints, { kind: 'iroh', endpointId: 'a'.repeat(64) }],
        });
        features.capabilities.server.canonicalServerUrl = privateOrigin;
        observeHomeRequests = [];
        try {
            const screen = await mount({ entryIntent: 'enter_home' });
            await scan(screen, HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: descriptor }));
            const profile = profiles.getServerProfileById(descriptor.homeServerIdentityId);
            expect(profile?.addressSelection).toMatchObject({
                canonicalServerUrl: privateOrigin, enteredUrl: home.canonicalServerUrl, useCanonical: false,
            });
            expect(boundary.replace).toHaveBeenCalledWith('/');
            const credentials = await TokenStorage.getCredentialsForServerUrl(privateOrigin, { serverId: profile!.id });
            expect(Boolean(credentials)).toBe(true);
            await fetchSessionOrganizationSnapshot({ credentials: credentials!, serverUrl: privateOrigin });
            await expect(fetchPushTokens(credentials!, { apiEndpoint: privateOrigin })).resolves.toEqual([]);
            // The App may read the organization by itself as well.
            expect(new Set(observeHomeRequests!.map(request => JSON.stringify(request)))).toEqual(new Set([
                JSON.stringify({ path: '/v2/session-organization', protocol: 'https:', signedIn: true }),
                JSON.stringify({ path: '/v1/push-tokens', protocol: 'https:', signedIn: true }),
            ]));
        } finally {
            observeHomeRequests = null;
        }
    });
    it.each(['identified', 'address only', 'with a descriptor'] as const)('enrolls a signed-out saved HTTPS Home (%s)', async savedAs => {
        await profiles.removeServerProfile(targetHomeId);
        const saved = savedAs === 'with a descriptor'
            ? await profiles.adoptHomeProfile({ descriptor: home, source: 'manual' })
            : savedAs === 'identified'
            ? await profiles.adoptHomeProfile({
                descriptor: { serverUrl: home.canonicalServerUrl, homeServerIdentityId: home.homeServerIdentityId },
                source: 'manual',
            })
            : await profiles.upsertServerProfile({ serverUrl: home.canonicalServerUrl, source: 'manual' });
        await profiles.setActiveServerId(saved.id);
        const descriptor = HomeConnectionDescriptorV1Schema.parse({
            ...home,
            revision: home.revision + 1,
            canonicalServerUrl: 'http://127.0.0.1:3005',
            endpoints: [...home.endpoints, { kind: 'iroh', endpointId: 'a'.repeat(64) }],
        });
        expect(profiles.getServerProfileById(saved.id)?.homeConnectionDescriptor)
            .toEqual(savedAs === 'with a descriptor' ? home : undefined);
        features.capabilities.server.canonicalServerUrl = descriptor.canonicalServerUrl;

        const screen = await mount({ entryIntent: 'enter_home' });
        await vi.waitFor(() => expect(screen.findAllByType('CameraView').length).toBeGreaterThan(0));
        await scan(screen, HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: descriptor }));

        expect(http.poll).toHaveBeenCalled();
        expect(boundary.replace).toHaveBeenCalledWith('/');
        expect(profiles.getServerProfileById(saved.id)).toMatchObject({
            homeConnectionDescriptor: descriptor,
            addressSelection: { enteredUrl: home.canonicalServerUrl, useCanonical: false },
        });
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: saved.id }))
            .toEqual({ token: enrolledToken });
        expect(requests.every(request => request.url.origin === home.canonicalServerUrl)).toBe(true);
    });
    it('leaves the enrollment code usable when the saved Home rejects the descriptor', async () => {
        const conflictingDescriptor = HomeConnectionDescriptorV1Schema.parse({
            ...home,
            endpoints: [...home.endpoints, { kind: 'iroh', endpointId: 'b'.repeat(64) }],
        });
        const screen = await mount();
        await scan(screen, HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: conflictingDescriptor }));

        expect(screen.getTextContent()).toContain('terminal.invalidConnectionLinkDescription');
        expect(http.start).not.toHaveBeenCalled();
        expect(http.request).not.toHaveBeenCalled();
        expect(http.poll).not.toHaveBeenCalled();
        expect(profiles.getServerProfileById(targetHomeId)?.homeConnectionDescriptor).toEqual(home);
    });

    it('ignores an advisory descriptor retarget and persists the exact V2 invite Home', async () => {
        http.features.mockImplementation(() => Response.json({ ...features, homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({
            ...home, canonicalServerUrl: 'https://retarget.test', endpoints: [{ kind: 'https', url: 'https://retarget.test' }], revision: 2,
        }) }));
        const screen = await mount(); await scan(screen);
        expect(profiles.getServerProfileById(targetHomeId)?.serverUrl).toBe(home.canonicalServerUrl);
        expect(await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId })).toEqual({ token: enrolledToken });
        expect(requests.every(request => request.url.origin === home.canonicalServerUrl)).toBe(true);
    });
    it.each(['scan', 'paste', 'native', 'desktop', 'transcript'] as const)('firstOpen.F2.approve gates requester pairing from %s on one press', async origin => {
        await TokenStorage.setCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId }, encryptedApprover);
        const invite = await reverseInvite();
        const screen = await openRequesterInvite(origin, invite);
        await flushHookEffects();
        expect(observed('/v1/auth/pairing/start')).toHaveLength(0);
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
        // The question shows the name reported by the invite and the Home it would join.
        expect(screen.findByTestId('restore-requester-approval-title')).not.toBeNull();
        expect(screen.getTextContent()).toMatch(/device that says it’s/i);
        expect(screen.getTextContent()).toContain('connect.addRequesterDeviceLead');
        expect(screen.getTextContent()).not.toContain('setupOnboarding.addHomeTitle');
        expect(screen.findByTestId('restore-enrollment-cancel')).not.toBeNull();
        await screen.pressByTestIdAsync('restore-enrollment-approve');
        await vi.waitFor(() => expect(observed('/v1/auth/pairing/start')).toHaveLength(1));
        await vi.waitFor(() => expect(readPresentationNotices()).toEqual([expect.objectContaining({ severity: 'info', message: 'connect.requesterDeviceAddedNamed connect.requesterDeviceInDevices', emphasis: 'connect.requesterDeviceAddedNamed' })]));
        expect(observed('/v1/auth/account/response')).toHaveLength(1);
        expect(observed('/v1/auth/pairing/start')[0]?.body).toMatchObject({ direction: 'requester_displays', pairId: invite.pairId });
        expect(observed('/v1/auth/account/response')[0]?.body).toMatchObject({ pairId: invite.pairId,
            homeServerIdentityId: home.homeServerIdentityId, responseKind: 'dataKey', response: expect.any(String) });
        expect(observed('/v1/auth/account/response')[0]?.token).toBe(encryptedApprover.token);
        expect(observed('/v2/auth/account/request')).toHaveLength(0);
        expect(screen.findByTestId('restore-scan-confirm-code')).toBeNull();
        expect(screen.getTextContent()).not.toContain('connect.confirmCodeComparisonBody');
        expect(profiles.getActiveServerSnapshot().serverId).toBe(focusedHomeId);
    });
    it.each([
        { name: 'a named device', label: 'Marta’s browser' },
        { name: 'an unnamed device', label: null },
    ])('asks about $name with an Add device action', async ({ label }) => {
        await trustTargetHome();
        const screen = await mount();
        await scan(screen, await reverseInvite(label));
        const button = screen.findAllByTestId('restore-enrollment-approve').find(node => typeof node.props.action === 'function');
        expect(button?.props.title).toBe('connect.addRequesterDeviceUnnamed');
        if (label) expect(screen.getTextContent()).toContain(label);
        else expect(screen.getTextContent()).toContain('connect.addRequesterDeviceUnnamedTitle');
    });
    it('declines a requester invite on its Home before leaving the question', async () => {
        await trustTargetHome();
        const onBack = vi.fn();
        const screen = await mount({ onBack });
        const invite = await reverseInvite();
        await scan(screen, invite);
        await screen.pressByTestIdAsync('restore-enrollment-cancel');
        expect(onBack).toHaveBeenCalledOnce();
        expect(observed('/v1/auth/pairing/start').map(request => request.body)).toEqual([
            expect.objectContaining({ direction: 'requester_displays', pairId: invite.pairId }),
        ]);
        expect(observed('/v1/auth/pairing/consume').map(request => request.body)).toEqual([
            { pairId: invite.pairId, intent: 'reject' },
        ]);
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
        expect(readPresentationNotices()).toEqual([expect.objectContaining({ message: 'connect.requesterDeviceNotAddedNamed' })]);
    });
    it('asks for a fresh scan when the Home refuses a conflicting requester pair id', async () => {
        await trustTargetHome();
        http.start.mockImplementationOnce(() => Response.json({ error: 'pair_id_conflict' }, { status: 409 }));
        const screen = await mount();
        const { completion } = await beginRequesterApproval(screen);
        await completion;

        expect(screen.findByTestId('restore-enrollment-scan-new')).not.toBeNull();
        expect(screen.getTextContent()).toContain('connect.requesterDeviceRequestInvalidBody');
        expect(screen.findByTestId('restore-enrollment-retry')).toBeNull();
        expect(screen.findByTestId('restore-enrollment-open-devices')).toBeNull();
        expect(observed('/v1/auth/pairing/status')).toHaveLength(0);
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
        expect(readPresentationNotices()).toEqual([]);
    });

    it('names each requester problem with one way on and Go to Home', async () => {
        await trustTargetHome();
        const cases = [
            { endpoint: 'complete', status: 409, body: { error: 'already_completed' }, title: 'connect.requesterAlreadyAddedTitle', next: 'restore-enrollment-open-devices' },
            { endpoint: 'start', status: 400, body: { error: 'invalid_proposed_expiry' }, title: 'connect.requesterDeviceNotAddedTitleNamed', next: 'restore-enrollment-scan-new' },
        ] as const;
        for (const problem of cases) {
            http[problem.endpoint].mockImplementation(() => Response.json(problem.body, { status: problem.status }));
            const screen = await mount();
            const { completion } = await beginRequesterApproval(screen);
            await completion;
            expect(screen.getTextContent()).toContain(problem.title);
            expect(screen.findByTestId(problem.next)).not.toBeNull();
            expect(screen.findByTestId('restore-enrollment-go-home')).not.toBeNull();
            expect(screen.findByTestId('restore-enrollment-approve')).toBeNull();
            expect(readPresentationNotices()).toEqual([]);
            await screen.unmount();
            http.start.mockReset().mockImplementation(() => Response.json({ pairId: activeInvite.pairId, expiresAt: new Date(activeInvite.expiresAtMs).toISOString() }));
            http.complete.mockReset().mockImplementation(() => Response.json({}));
        }
    });
    it('lets a newer requester question replace the previous device’s outcome line', async () => {
        await trustTargetHome();
        const first = await mount();
        const added = await beginRequesterApproval(first, await reverseInvite('Marta’s phone'));
        await added.completion;
        await vi.waitFor(() => expect(readPresentationNotices()).toEqual([expect.objectContaining({ key: 'requester-device-added' })]));
        await first.unmount();

        http.complete.mockImplementation(() => Response.json({ error: 'already_completed' }, { status: 409 }));
        const second = await mount();
        const problem = await beginRequesterApproval(second, await reverseInvite('Marta’s phone'));
        await problem.completion;
        expect(second.getTextContent()).toContain('connect.requesterAlreadyAddedTitle');
        expect(readPresentationNotices()).toEqual([]);
        await second.unmount();
    });
    it.each(['scan', 'paste', 'native', 'desktop', 'transcript'] as const)('never asks about a new device’s expired code from %s and offers a fresh scan', async origin => {
        await trustTargetHome();
        const invite = await reverseInvite();
        const screen = await openRequesterInvite(origin, { ...invite, issuedAtMs: Date.now() - 120_000, expiresAtMs: Date.now() - 1_000 });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('connect.requesterCodeExpiredTitle'));
        expect(screen.findByTestId('restore-enrollment-approve')).toBeNull();
        expect(screen.findByTestId('restore-enrollment-go-home')).not.toBeNull();
        expect(screen.findByTestId('restore-pairing-link-input')).toBeNull();
        expect(requests.filter(request => request.url.pathname.startsWith('/v1/auth/pairing/'))).toEqual([]);
        await screen.pressByTestIdAsync('restore-enrollment-scan-new');
        expect(boundary.replace).toHaveBeenCalledWith('/scan/account');
    });
    it.each(['features', 'start'] as const)('keeps an unreachable Home’s code and retries the same admitted requester (lost at %s)', async lostAt => {
        await trustTargetHome();
        const invite = await reverseInvite();
        http[lostAt].mockImplementation(() => { throw new TypeError('Failed to fetch'); });
        const screen = await mount();
        const { completion } = await beginRequesterApproval(screen, invite);
        await completion;
        expect(screen.getTextContent()).toContain('welcome.homeUnreachableTitle');
        expect(screen.getTextContent()).toContain('connect.requesterUnreachableBody');
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
        const readsBeforeRetry = observed('/v1/features').length;
        http.features.mockImplementation(() => Response.json(features));
        http.start.mockImplementation(() => Response.json({ pairId: invite.pairId, expiresAt: new Date(invite.expiresAtMs).toISOString() }));
        const retry = screen.findAllByTestId('restore-enrollment-retry').find(node => typeof node.props.action === 'function');
        if (!retry) throw new Error('Expected a Retry button action');
        await act(async () => { await retry.props.action(); });
        if (lostAt === 'features') expect(observed('/v1/features')).toHaveLength(readsBeforeRetry + 1);
        expect(readPresentationNotices()).toEqual([expect.objectContaining({ severity: 'info' })]);
        expect(observed('/v1/auth/account/response')).toHaveLength(1);
        expect(observed('/v1/auth/pairing/start').at(-1)?.body).toMatchObject({ pairId: invite.pairId });
    });
    it('retains the requester approval and reports the certificate refusal at its exact port', async () => {
        const address = 'https://verified-home-b.test:8443';
        focusedRuntimeOrigin = address;
        const descriptor = HomeConnectionDescriptorV1Schema.parse({
            ...home, revision: home.revision + 1, endpoints: [{ kind: 'https', url: address }],
        });
        expect((await profiles.adoptHomeProfile({
            descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation',
            addressSelection: {
                serverIdentityId: descriptor.homeServerIdentityId,
                enteredUrl: address, canonicalServerUrl: home.canonicalServerUrl, useCanonical: false,
            },
        })).id).toBe(targetHomeId);
        await trustTargetHome();
        http.features.mockImplementation(({ url }) =>
            url.origin === address ? new Response('Bad Request', { status: 400 }) : Response.json(features));
        const renderCertificateRepair = vi.fn(() => null);
        const screen = await mount({ renderCertificateRepair });
        const { completion } = await beginRequesterApproval(screen);
        await completion;
        expect(observed('/v1/features').some(({ url }) => url.origin === address)).toBe(true);
        expect(renderCertificateRepair).toHaveBeenCalledWith(expect.objectContaining({
            address, failure: { code: 'http_bad_request' }, retryWithCertificate: expect.any(Function),
        }));
        expect(observed('/v1/auth/pairing/start')).toHaveLength(0);
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
        await screen.unmount();
    });

    it('sends an approved requester through the focused transport without re-reading fresh features', async () => {
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await TokenStorage.setCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId }, encryptedApprover);
        await profiles.setActiveServerId(targetHomeId);
        const screen = await openRequesterInvite('native', await reverseInvite());
        await flushHookEffects();
        focusedRuntimeOrigin = 'https://verified-home-b.test';
        const target = profiles.captureActiveServerRuntimeTarget();
        const leaseId = 'requester-approval-test-lease';
        expect(profiles.publishActiveServerRuntimeOrigin({ target, leaseId, runtimeOrigin: focusedRuntimeOrigin, carrier: 'https' })).toBe(true);
        try {
            expect(await getServerFeaturesSnapshot({ serverId: targetHomeId })).toMatchObject({ status: 'ready', serverIdentityId: home.homeServerIdentityId });
            expect(profiles.readActiveHomeTransport({ serverIdentityId: home.homeServerIdentityId, canonicalServerUrl: home.canonicalServerUrl }))
                .toMatchObject({ runtimeOrigin: focusedRuntimeOrigin });
            const featuresBeforeApprove = observed('/v1/features').length;
            await screen.pressByTestIdAsync('restore-enrollment-approve');
            await vi.waitFor(() => expect(readPresentationNotices()).toEqual([expect.objectContaining({ severity: 'info', message: 'connect.requesterDeviceAddedNamed connect.requesterDeviceInDevices', emphasis: 'connect.requesterDeviceAddedNamed' })]));
            expect(observed('/v1/features')).toHaveLength(featuresBeforeApprove);
            expect(observed('/v1/auth/pairing/start').map(request => request.url.origin)).toEqual([focusedRuntimeOrigin]);
            expect(observed('/v1/auth/account/response').map(request => request.url.origin)).toEqual([focusedRuntimeOrigin]);
        } finally {
            profiles.releaseActiveServerRuntimeOrigin({ target, leaseId });
        }
    });
    it('reports reverse-direction success once after a transient status failure', async () => {
        await trustTargetHome(); vi.useFakeTimers();
        http.status.mockImplementationOnce(() => Response.json({}, { status: 503 }));
        const onBack = vi.fn();
        const screen = await mount({ onBack }); const { completion } = await beginRequesterApproval(screen);
        await vi.waitFor(() => expect(http.status).toHaveBeenCalled());
        await act(async () => { await vi.advanceTimersByTimeAsync(2_000); await completion; });
        expect(onBack).toHaveBeenCalledOnce();
        expect(readPresentationNotices()).toEqual([expect.objectContaining({ severity: 'info', message: 'connect.requesterDeviceAddedNamed connect.requesterDeviceInDevices' })]);
        expect(observed('/v1/auth/account/response')).toHaveLength(1);
    });
    it('suspends the approver lifecycle without timers while hidden and polls on return', async () => {
        const { runDirectHomeQrCompletion } = await import('@happier-dev/cli-common/homeEnrollment');
        const { createTrustedHomeQrCompletionAdapters } = await import('@/auth/pairing/trustedHomeQrCompletionAdapters');
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        await trustTargetHome();
        const transport = await resolveHomeEnrollmentTransport(home);
        if (!transport.ok) throw new Error('Expected the fixture Home transport');
        const invite = await reverseInvite();
        activeInvite = invite;
        const pending = { state: 'pending', pairId: invite.pairId, expiresAt: new Date(invite.expiresAtMs).toISOString() };
        http.status.mockImplementation(() => Response.json(pending));
        const firstPoll = createDeferred<void>();
        let visible = true;
        Object.defineProperty(browser.document, 'visibilityState', { configurable: true, get: () => visible ? 'visible' : 'hidden' });
        const setVisible = (value: boolean) => {
            visible = value;
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
        };
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const run = runDirectHomeQrCompletion({
            ...invite,
            homeServerIdentityId: home.homeServerIdentityId,
            qrSecret: decodeBase64(invite.qrSecretBase64Url, 'base64url'),
            adapters: createTrustedHomeQrCompletionAdapters({
                target: { ...transport.transport, serverId: targetHomeId },
                onStatus: () => firstPoll.resolve(),
            }),
        });
        try {
            await firstPoll.promise;
            await vi.advanceTimersByTimeAsync(0);
            setVisible(false);
            await vi.advanceTimersByTimeAsync(0);
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(30_000);
            expect(http.status).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);
            setVisible(true);
            await vi.advanceTimersByTimeAsync(0);
            expect(http.status).toHaveBeenCalledTimes(2);
        } finally {
            await run.cancel();
            await run.completion;
            vi.useRealTimers();
        }
    });
    it.each([
        { endpoint: 'start', status: 400, body: { error: 'invalid_proposed_expiry' }, copy: 'connect.requesterDeviceRequestInvalidBody' },
        { endpoint: 'start', status: 403, body: { error: 'present_user_required' }, copy: 'approvals.decisionAuthorityError' },
        { endpoint: 'status', status: 403, body: { error: 'present_user_required' }, copy: 'approvals.decisionAuthorityError' },
        { endpoint: 'complete', status: 403, body: { error: 'present_user_required' }, copy: 'approvals.decisionAuthorityError' },
        { endpoint: 'complete', status: 409, body: { error: 'recipient_key_unavailable', reason: 'encryption_inconsistent' }, copy: 'connect.restoreWithSecretKeyInstead' },
    ] as const)('presents the Home’s $body.error refusal at $endpoint without connection recovery', async ({ endpoint, status, body, copy }) => {
        await trustTargetHome();
        http[endpoint].mockImplementation(() => Response.json(body, { status }));
        const screen = await mount();
        const { completion } = await beginRequesterApproval(screen);
        await completion;

        expect(observed('/v1/auth/pairing/start')).toHaveLength(1);
        expect(observed('/v1/auth/account/response')).toHaveLength(endpoint === 'complete' ? 1 : 0);
        expect(screen.getTextContent()).toContain(copy);
        expect(screen.findByTestId('restore-enrollment-retry')).toBeNull();
        if (body.error === 'recipient_key_unavailable') {
            expect(observed('/v1/auth/pairing/consume').at(-1)?.body.intent).toBe('re_link_required');
        }
        expect(readPresentationNotices()).toEqual([]);
    });
    it.each(['scan', 'paste', 'native'] as const)('sends no approval response to a different requester from %s', async origin => {
        await TokenStorage.setCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId }, encryptedApprover);
        const invite = await reverseInvite();
        const otherInvite = await reverseInvite();
        // The Home status now describes a different device with the same display name.
        requesterKeys.set(invite.pairId, requesterKeys.get(otherInvite.pairId)!);
        const screen = await openRequesterInvite(origin, invite);
        expect(observed('/v1/auth/pairing/start')).toHaveLength(0);
        await screen.pressByTestIdAsync('restore-enrollment-approve');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('connect.requesterDeviceRequestInvalidBody'));
        expect(observed('/v1/auth/pairing/start')).toHaveLength(1);
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
        expect(readPresentationNotices()).toEqual([]);
        await screen.unmount();
    });

    it('does not dispatch reverse completion UI after unmount', async () => {
        await trustTargetHome(); const held = hold(); http.complete.mockImplementation(() => held.promise);
        const screen = await mount(); const { completion } = await beginRequesterApproval(screen);
        await vi.waitFor(() => expect(http.complete).toHaveBeenCalled());
        await screen.unmount(); held.resolve(Response.json({})); await completion;
        expect(boundary.alert).not.toHaveBeenCalled(); expect(boundary.replace).not.toHaveBeenCalled();
    });
    it('hides close while adding and consumes the exact pending reverse row if the screen unmounts', async () => {
        await trustTargetHome(); const held = hold(); http.status.mockImplementation(() => held.promise);
        const screen = await mount(); const invite = await reverseInvite(); const { completion } = await beginRequesterApproval(screen, invite);
        await vi.waitFor(() => expect(http.status).toHaveBeenCalled());
        const signal = http.status.mock.calls[0]![0].signal;
        expect(screen.findByTestId('restore-enrollment-adding')?.props.disabled).toBe(true);
        expect(screen.findByTestId('unauth-shell-back-chevron')).toBeNull();
        expect(screen.findByTestId('restore-requester-approval-close')).toBeNull();
        expect(screen.findByTestId('restore-enrollment-cancel')).toBeNull();
        await screen.unmount();
        await vi.waitFor(() => expect(observed('/v1/auth/pairing/consume')[0]?.body).toEqual({ pairId: invite.pairId, intent: 'cancel' }));
        expect(signal?.aborted).toBe(true);
        held.resolve(Response.json(requestedStatus())); await completion;
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
        expect(boundary.replace).not.toHaveBeenCalled();
    });
    it('aborts reverse start and consumes the row when unmount races its response', async () => {
        await trustTargetHome(); const held = hold(); http.start.mockImplementation(() => held.promise);
        const screen = await mount(); const invite = await reverseInvite(); const { completion } = await beginRequesterApproval(screen, invite);
        await vi.waitFor(() => expect(http.start).toHaveBeenCalled());
        const signal = http.start.mock.calls[0]![0].signal;
        await screen.unmount();
        held.resolve(Response.json({ pairId: invite.pairId, expiresAt: new Date(invite.expiresAtMs).toISOString() })); await completion;
        expect(signal?.aborted).toBe(true);
        expect(observed('/v1/auth/pairing/consume')[0]?.body).toEqual({ pairId: invite.pairId, intent: 'cancel' });
        expect(observed('/v1/auth/account/response')).toHaveLength(0);
    });
    it('retries transient initial auth and bound-request failures with the same key and proof', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0);
        http.register.mockImplementationOnce(() => Response.json({}, { status: 503 }));
        http.request.mockImplementationOnce(() => Response.json({}, { status: 503 }));
        const screen = await mount();
        await scan(screen);
        expect(http.register.mock.calls.map(([request]) => request.body.publicKey)).toEqual([expect.any(String), http.register.mock.calls[0]![0].body.publicKey]);
        expect(http.request.mock.calls[1]?.[0].body).toEqual(http.request.mock.calls[0]?.[0].body);
        expect(screen.getTextContent()).toContain('connect.homeAddedPreservedFocusBody');
    });
    it('stops retry timer wakes and requests while a scan tab is hidden, then resumes enrollment', async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0);
        const firstReply = hold();
        http.register.mockImplementationOnce(() => firstReply.promise);
        const screen = await mount();
        const { completion } = await beginScan(screen);
        expect(observed('/v2/auth/account/request')).toHaveLength(1);

        const schedule = globalThis.setTimeout;
        let retryWakes = 0;
        const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) =>
            schedule(() => {
                if (delay === enrollmentPollingBackoffMs(1)) retryWakes += 1;
                callback(...args);
            }, delay));
        function setVisibility(visibilityState: 'visible' | 'hidden') {
            Object.defineProperty(browser.document, 'visibilityState', { configurable: true, value: visibilityState });
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
        }

        try {
            await act(async () => { firstReply.resolve(Response.json({}, { status: 503 })); });
            expect(boundary.retried).toHaveBeenCalledOnce();
            await act(async () => {
                setVisibility('hidden');
                await vi.advanceTimersByTimeAsync(2_000);
            });
            expect.soft(retryWakes, 'hidden retry timer wakes').toBe(0);
            expect.soft(observed('/v2/auth/account/request'), 'requests while hidden').toHaveLength(1);

            await act(async () => {
                setVisibility('visible');
                await vi.advanceTimersByTimeAsync(2_000);
            });
            await act(async () => { await completion; });
            expect(http.register).toHaveBeenCalledTimes(2);
            expect(screen.getTextContent()).toContain('connect.homeAddedPreservedFocusBody');
        } finally {
            timer.mockRestore();
        }
    });
    it('retries a transient target feature request until the exact invite succeeds', async () => {
        vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0);
        http.features.mockImplementationOnce(() => { throw new TypeError('Network disconnected'); });
        const screen = await mount(); const { completion } = await beginScan(screen);
        await act(async () => { await vi.advanceTimersByTimeAsync(2_000); await completion; });
        expect(observed('/v1/auth/pairing/request')[0]?.body.pairId).toBe('pair-b');
        expect(screen.getTextContent()).toContain('connect.homeAddedPreservedFocusBody');
    });
    it.each(['saved_identity_conflict', 'invite_identity_mismatch', 'invalid_payload'] as const)('fails closed against the real %s feature payload', async failure => {
        // With no saved identity, the response is valid but disagrees with the invite;
        // a saved Home instead makes the real profile owner refuse identity learning.
        if (failure === 'invite_identity_mismatch') await profiles.removeServerProfile(targetHomeId);
        http.features.mockImplementation(() => Response.json(failure === 'invalid_payload' ? { invalid: true }
            : { ...features, capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: 'srv_other' } } }));
        const screen = await mount(); await scan(screen);
        expect(screen.getTextContent()).toContain(failure === 'invalid_payload' ? 'connect.updateRequiredBody' : 'connect.wrongHomeBody');
        expect(screen.findByTestId('restore-enrollment-retry')).toBeNull();
        expect(screen.findByTestId('restore-enrollment-scan-new') !== null).toBe(failure !== 'invalid_payload');
        expect(boundary.alert).not.toHaveBeenCalled();
        expect(observed('/v1/auth/pairing/request')).toHaveLength(0); await expectNoAdoption();
    });
    it.each(['network', 'invalid_payload', 'bad_request'] as const)('classifies the saved reverse Home feature %s response', async failure => {
        await trustTargetHome();
        const screen = await mount();
        http.features.mockImplementation(() => {
            if (failure === 'network') throw new TypeError('Network disconnected');
            return failure === 'bad_request' ? Response.json({}, { status: 400 }) : Response.json({ invalid: true });
        });
        await scan(screen, await reverseInvite());
        await screen.pressByTestIdAsync('restore-enrollment-approve');
        await vi.waitFor(() => expect(screen.findByTestId('restore-enrollment-approve')).toBeNull());
        expect(screen.getTextContent()).toContain(failure === 'invalid_payload' ? 'connect.updateRequiredBody'
            : failure === 'bad_request' ? 'connect.requesterDeviceRequestInvalidBody' : 'connect.requesterUnreachableBody');
        expect(observed('/v1/auth/pairing/start')).toHaveLength(0);
        expect(screen.findByTestId('restore-enrollment-retry') !== null).toBe(failure === 'network');
        expect(screen.findByTestId('restore-enrollment-scan-new') !== null).toBe(failure === 'bad_request');
    });
    it('does not retry a bad-request feature response on a forward QR invite', async () => {
        http.features.mockImplementation(() => Response.json({}, { status: 400 }));
        const screen = await mount(); await scan(screen);
        expect(http.features).toHaveBeenCalledOnce(); expect(boundary.retried).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('terminal.invalidConnectionLinkDescription');
    });
    it('keeps the pasted Home invitation available to Retry after cancelling contact with an unreachable Home', async () => {
        vi.useFakeTimers();
        http.features.mockImplementation(() => { throw new TypeError('Failed to fetch'); });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <StepMotionLayer layerKey={FIRST_RUN_WORKFLOW_LAYER}>
                <RestoreIndexEmbedded entryIntent="enter_home" initialView="paste" onBack={() => {}} />
            </StepMotionLayer>
        </AuthProvider>);
        const link = buildHomeQrInviteDeepLink({ invite: activeInvite });
        await act(async () => screen.findByTestId('restore-pairing-link-input')!.props.onChangeText(link));
        await vi.waitFor(() => expect(observed('/v1/features').some(({ url }) =>
            url.origin === new URL(activeInvite.home.canonicalServerUrl).origin)).toBe(true));
        expect(observed('/v1/auth/pairing/request')).toHaveLength(0);

        await vi.waitFor(() => expect(screen.findByTestId('restore-enrollment-cancel')).not.toBeNull());
        await screen.pressByTestIdAsync('restore-enrollment-cancel');

        expect(screen.findByTestId('restore-enrollment-retry')).not.toBeNull();
        await expectNoAdoption();

        const { Modal } = await import('@/modal');
        const confirm = vi.mocked(Modal.confirm).mockClear();
        http.features.mockImplementation(() => Response.json(features));
        await screen.pressByTestIdAsync('restore-enrollment-retry');

        await vi.waitFor(() =>
            expect(observed('/v1/auth/pairing/request').map(({ body }) => body.pairId)).toEqual([activeInvite.pairId]));
        expect(confirm).not.toHaveBeenCalled();
    });

    it('keeps the first-open paste form visible while a submitted pairing link awaits credentials', async () => {
        const pending = hold();
        http.poll.mockImplementation(() => pending.promise);
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <StepMotionLayer layerKey={FIRST_RUN_WORKFLOW_LAYER}>
                <RestoreIndexEmbedded entryIntent="enter_home" initialView="paste" onBack={() => {}} />
            </StepMotionLayer>
        </AuthProvider>);
        const link = buildHomeQrInviteDeepLink({ invite: activeInvite });
        await act(async () => screen.findByTestId('restore-pairing-link-input')!.props.onChangeText(link));
        try {
            await vi.waitFor(() => expect(http.poll).toHaveBeenCalled());
            expect(screen.findByTestId('restore-pairing-link-input')).toBeTruthy();
            expect(screen.findByTestId('restore-enrollment-securing')).toBeNull();
        } finally {
            pending.resolve(Response.json({}, { status: 410 }));
        }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('connect.pairingQrExpired'));
    });

    it('waits automatically without a confirmation code and keeps status stable across poll progress', async () => {
        vi.useFakeTimers(); http.poll.mockImplementation(() => Response.json({ state: 'requested' }));
        const screen = await mount(); const { completion } = await beginScan(screen);
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalled());
        const waiting = screen.getTextContent();
        expect(waiting).toContain('connect.securingCredentials');
        expect(waiting).toContain('home-b.test'); expect(waiting).toContain('connect.requestingDeviceLabel');
        expect(waiting).toContain('connect.expiresAtLabel'); expect(waiting).not.toContain('connect.confirmCodeComparisonBody');
        expect(waiting).toMatch(/common\.homeProductName\b/);
        expect(waiting).not.toMatch(/common\.home\b/);
        expect(waiting).not.toContain('connect.waitingForApproval');
        expect(screen.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityLiveRegion === 'polite')).toHaveLength(1);
        expect(screen.findByTestId('restore-scan-confirm-code')).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        expect(http.poll.mock.calls.length).toBeGreaterThan(1); expect(screen.getTextContent()).toBe(waiting);
        http.poll.mockImplementation(request => authorized(request));
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); await completion; });
    });
    it('retries the accepted pairing when a credential poll fails', async () => {
        http.poll.mockImplementationOnce(() => new Response(null, { status: 400 }));
        const screen = await mount();
        await scan(screen);
        const accepted = observed('/v1/auth/pairing/request');
        expect(accepted).toHaveLength(1);
        expect(observed('/v2/auth/account/request').at(-1)?.body.publicKey).toBe(accepted[0]?.body.publicKey);

        await screen.pressByTestIdAsync('restore-enrollment-retry');

        await vi.waitFor(async () => {
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId });
            expect(Boolean(credentials)).toBe(true);
        });
        expect(observed('/v1/auth/pairing/request')).toHaveLength(1);
        expect(observed('/v2/auth/account/request').at(-1)?.body.publicKey).toBe(accepted[0]?.body.publicKey);
    });

    it.each([
        ['expired', 410, {}, 'connect.pairingQrExpired'],
        ['rejected', 200, { state: 'rejected' }, 'connect.pairingRejectedBody'],
        ['wrong_target', 403, {}, 'connect.wrongHomeBody'],
        ['malformed_response', 200, { state: 'authorized', token: 'plaintext' }, 'connect.unsupportedEnrollmentResponseBody'],
    ] as const)('preserves precise guidance for the real %s auth response', async (reason, status, body, copy) => {
        http.poll.mockImplementation(() => Response.json(body, { status }));
        const screen = await mount(); await scan(screen);
        expect(screen.getTextContent()).toContain(copy);
        const needsNewCode = reason === 'expired' || reason === 'wrong_target';
        expect(screen.findByTestId('restore-enrollment-retry') !== null).toBe(!needsNewCode);
        expect(screen.findByTestId('restore-enrollment-scan-new') !== null).toBe(needsNewCode);
        expect(boundary.alert).not.toHaveBeenCalled(); await expectNoAdoption();
    });
    it.each(['the same address', 'a new address'])('keeps the key saved for this Home when the person declines a scanned sign-in for another Account (%s)', async (address) => {
        const { Modal } = await import('@/modal');
        const key = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7));
        const saved = { token: createAccountTokenForTests('earlier-account'),
            encryption: { machineKey: encodeBase64(key.secretKey), publicKey: encodeBase64(key.publicKey) } };
        // The device still has the old address when the Home announces a new one.
        const newUrl = address === 'a new address' ? 'https://home-b-moved.test' : null;
        if (newUrl) {
            const moved = { ...home, canonicalServerUrl: newUrl, revision: 2, endpoints: [{ kind: 'https', url: newUrl }] };
            activeInvite = HomeQrInviteV2Schema.parse({ ...forwardInvite(), home: moved });
            features.capabilities.server.canonicalServerUrl = newUrl;
            focusedRuntimeOrigin = newUrl;
        }
        const read = () => TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId });
        await TokenStorage.setCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId }, saved);
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        http.poll.mockImplementation(request => authorized(request));
        const screen = await mount();
        await scan(screen, activeInvite);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(screen.getTextContent()).toContain('settingsAccount.accountKeyReplacement.kept');
        expect(await read()).toEqual(saved);
        expect(boundary.replace).not.toHaveBeenCalled();
    });
    it('cancels a pre-request attempt quietly and ignores a stale successful registration', async () => {
        const held = hold(); http.register.mockImplementation(() => held.promise);
        const screen = await mount(); const { completion } = await beginScan(screen);
        await vi.waitFor(() => expect(http.register).toHaveBeenCalled());
        await screen.pressByTestIdAsync('restore-enrollment-cancel');
        held.resolve(Response.json({ state: 'requested' })); await completion;
        expect(http.register.mock.calls[0]?.[0].signal?.aborted).toBe(true);
        expect(screen.findAllByType('CameraView')).toHaveLength(1);
        expect(observed('/v1/auth/pairing/request')).toHaveLength(0); await expectNoAdoption();
    });
    it('owns one attempt and removes cancellation from the bound request boundary', async () => {
        const held = hold(); http.request.mockImplementation(() => held.promise);
        const screen = await mount(); const handler = screen.findByType(QrCodeScannerView).props.onScan;
        const { completion } = await beginScan(screen);
        await vi.waitFor(() => expect(http.request).toHaveBeenCalled());
        await act(async () => { await handler(buildHomeQrInviteDeepLink({ invite: activeInvite })); });
        expect(http.register).toHaveBeenCalledOnce(); expect(http.request).toHaveBeenCalledOnce();
        expect(screen.findByTestId('restore-enrollment-cancel')).toBeNull();
        expect(screen.findByTestId('restore-enter-pairing-link')).toBeNull();
        expect(boundary.preventRemove).toHaveBeenLastCalledWith(true);
        held.resolve(Response.json({}, { status: 404 })); await act(async () => { await completion; });
        expect(boundary.preventRemove).toHaveBeenLastCalledWith(false);
    });
    it('makes credential adoption non-cancellable while the browser storage lock is pending', async () => {
        const held = hold(); http.poll.mockImplementation(() => held.promise);
        const screen = await mount(); const { completion } = await beginScan(screen);
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalled());
        const gate = createDeferred<void>(); const requestLock = navigator.locks.request.bind(navigator.locks);
        vi.spyOn(navigator.locks, 'request').mockImplementation(async (...args: Parameters<typeof navigator.locks.request>) => {
            await gate.promise; return requestLock(...args);
        });
        try {
            held.resolve(await authorized(http.poll.mock.calls[0]![0]));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('connect.securingCredentials'));
            expect(screen.findByTestId('restore-enrollment-cancel')).toBeNull();
            expect(boundary.preventRemove).toHaveBeenLastCalledWith(true);
        } finally { gate.resolve(); await act(async () => { await completion; }); }
        expect(await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId })).toEqual({ token: enrolledToken });
    });
    it.each([false, true])('opens the exact retained Home for enter_home (already focused %s)', async focused => {
        if (focused) { await profiles.setActiveServerId(targetHomeId); }
        const screen = await mount({ entryIntent: 'enter_home' }); await scan(screen);
        expect(profiles.getActiveServerSnapshot().serverId).toBe(profiles.resolveServerProfileScopeIdForIdentifier(targetHomeId));
        expect(boundary.replace).toHaveBeenCalledWith('/');
        expect(boundary.preventRemove).toHaveBeenLastCalledWith(false);
    });
    it.each([false, true])('reopens link entry for an expired trusted Home link (signed in %s)', async signedIn => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const invite = { ...activeInvite, issuedAtMs: Date.now() - 120_000, expiresAtMs: Date.now() - 1_000 };
        const link = buildHomeQrInviteDeepLink({ invite });
        enterBrowserDocument('/restore');
        const screen = await mountRestoreRoute(redirectSystemPath({ path: link, initial: true }), signedIn ? encryptedApprover : false);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain('connect.pairingQrExpired'));
        expect(boundary.replace).not.toHaveBeenCalled();
        expect(screen.findByTestId('restore-enrollment-scan-new')).toBeNull();
        await screen.pressByTestIdAsync('restore-enrollment-paste-new');
        await vi.waitFor(() => expect(screen.findByTestId('restore-pairing-link-input')).not.toBeNull());
    });

    it.each(['scan', 'paste'] as const)('returns to the exact Team invitation after %s restores the Account', async (way) => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const returnTo = '/teams/team-1/sign-in?' + new URLSearchParams({
            target: home.homeServerIdentityId,
            postAuthInvitation: '1',
        });
        const params = new URLSearchParams({ returnTo });
        if (way === 'paste') params.set('view', 'link');
        const screen = await mountRestoreRoute('/restore?' + params, false);
        if (way === 'scan') {
            const openScanner = screen.findByTestId('restore-open-scan-qr');
            if (openScanner) await screen.pressByTestIdAsync('restore-open-scan-qr');
            await scan(screen);
        } else {
            const link = buildHomeQrInviteDeepLink({ invite: activeInvite });
            await act(async () => screen.findByTestId('restore-pairing-link-input')!.props.onChangeText(link));
        }

        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledExactlyOnceWith(returnTo));
        expect(await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId }))
            .toEqual({ token: enrolledToken });
    });

    it.each(['scan', 'paste'] as const)('keeps the Team invitation when %s opens recovery-key entry', async (way) => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const returnTo = '/teams/team-1/sign-in?' + new URLSearchParams({
            target: home.homeServerIdentityId,
            postAuthInvitation: '1',
        });
        const params = new URLSearchParams({ returnTo });
        if (way === 'paste') params.set('view', 'link');
        const screen = await mountRestoreRoute('/restore?' + params, false);
        if (way === 'scan' && screen.findByTestId('restore-open-scan-qr')) {
            await screen.pressByTestIdAsync('restore-open-scan-qr');
        }

        await screen.pressByTestIdAsync('restore-open-manual');
        expect(boundary.push).toHaveBeenCalledWith({ pathname: '/restore/manual', params: { returnTo } });
    });

    it.each([390, 1280])('says why a recognized certificate needs another step and offers the named recovery key at %i px', async (width) => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        const returnTo = '/setup/wizard';
        const screen = await mountRestoreRoute('/restore?' + new URLSearchParams({ returnTo, reason: 'certificate_verified' }), false);

        expect(screen.getTextContent()).toContain('welcome.certificateUnlockTitle');
        expect(screen.getTextContent()).toContain('welcome.certificateUnlockBody');
        // The key's name is readable, not only its well's accessible name.
        expect(screen.getTextContent()).toContain('connect.secretKeyInputLabel');
        await screen.pressByTestIdAsync('restore-open-manual');
        expect(boundary.push).toHaveBeenCalledWith({ pathname: '/restore/manual', params: expect.objectContaining({ returnTo }) });
    });

    it.each(['/restore', '/restore?reason=something_else'])('keeps an ordinary visit to %s as it is', async (href) => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1280, height: 844, scale: 1, fontScale: 1 });
        const screen = await mountRestoreRoute(href, false);
        expect(screen.findByTestId('unauth-shell-route-restore')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('welcome.certificateUnlock');
    });

    it('leaves the root-owned protected destination available after a phone QR signs in', async () => {
        // The root gate supplied this entry to the embedded Welcome scanner.
        const returnTo = '/?' + new URLSearchParams({
            onboardingDestination: JSON.stringify(['/settings/account', targetHomeId, false, null]),
        });
        // Load the root return context after real App and browser preparation.
        const { WizardAuthReturnRouteContext } = await import('@/components/onboarding/state/wizardResume');
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <WizardAuthReturnRouteContext.Provider value={{ returnTo }}>
                <RestoreScanComputerQrView entryIntent="enter_home" embedded />
            </WizardAuthReturnRouteContext.Provider>
        </AuthProvider>);
        await scan(screen);
        expect(profiles.getActiveServerSnapshot().serverId).toBe(profiles.resolveServerProfileScopeIdForIdentifier(targetHomeId));
        expect(boundary.replace).not.toHaveBeenCalledWith('/');
    });

    it('resumes the retained terminal approval after signing into its Home by phone QR', async () => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        await profiles.setActiveServerId(targetHomeId);
        setPendingTerminalConnect({
            publicKeyB64Url: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
            serverUrl: home.canonicalServerUrl,
            serverIdentityId: home.homeServerIdentityId,
            homeConnectionDescriptor: home,
            pairing: {
                secretB64Url: encodeBase64(new Uint8Array(32).fill(5), 'base64url'),
                createdAtMs: Date.now(),
                expiresAtMs: Date.now() + 60_000,
            },
        });
        try {
            const screen = await mount({ entryIntent: 'enter_home', embedded: true });
            await scan(screen);
            expect(boundary.replace.mock.calls).toEqual([['/terminal/connect']]);
        } finally {
            clearPendingTerminalConnect();
        }
    });
    it.each(['retry', 'return'] as const)('keeps the adopted Home after focus storage failure and allows %s', async response => {
        const setItem = browser.window.Storage.prototype.setItem; let refused = false;
        vi.spyOn(browser.window.Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
            if (key === 'activeServerId' && value === targetHomeId && (!refused || response === 'return')) { refused = true; throw new Error('Storage unavailable'); }
            setItem.call(this, key, value);
        });
        boundary.alert.mockImplementationOnce(async (...args: unknown[]) => {
            if (response === 'retry') (args[2] as Array<{ style?: string; onPress?: () => void }>).find(button => button.style !== 'cancel')?.onPress?.();
        });
        const screen = await mount({ entryIntent: 'enter_home' }); await scan(screen);
        expect(refused).toBe(true); expect(boundary.replace).toHaveBeenCalledWith('/');
        expect(profiles.getActiveServerSnapshot().serverId).toBe(response === 'retry' ? profiles.resolveServerProfileScopeIdForIdentifier(targetHomeId) : focusedHomeId);
        expect(await TokenStorage.getCredentialsForServerUrl(home.canonicalServerUrl, { serverId: targetHomeId })).toEqual({ token: enrolledToken });
    });
    it('presents target-qualified recovery after a real credential/profile partial adoption', async () => {
        const read = localStorage.setItemMock.getMockImplementation()!;
        localStorage.setItemMock.mockImplementation((key, value) => {
            read(key, value);
            if (value !== JSON.stringify({ token: enrolledToken })) return;
            const entry = [...localStorage.store].find(([key]) => key.endsWith(':server-state-v1'));
            if (!entry) throw new Error('Expected Home persistence boundary');
            const [profileStorageKey, raw] = entry;
            const persisted = JSON.parse(raw) as { servers: Record<string, { homeConnectionDescriptor?: typeof home }> };
            persisted.servers[targetHomeId]!.homeConnectionDescriptor = { ...home,
                endpoints: [...home.endpoints, { kind: 'https', url: 'https://concurrent.test' }] };
            localStorage.store.set(profileStorageKey, JSON.stringify(persisted));
            localStorage.store.set(key, JSON.stringify({ token: 'concurrent-account-token' }));
        });
        const screen = await mount(); await scan(screen);
        expect(screen.getTextContent()).toContain('connect.homeEnrollmentPartialCommitBody');
        expect(screen.getTextContent()).toContain('home-b.test');
        expect(screen.findByTestId('restore-enrollment-done')).not.toBeNull();
        expect(boundary.restored).not.toHaveBeenCalled(); expect(boundary.alert).not.toHaveBeenCalled();
    });
    it('recognizes the released V1 golden invite without enrollment side effects or secret disclosure', async () => {
        // cli-v0.2.1 commit 98ea8fb76733b1dd785d38c31360179cafa84824, also used by releasedV021.clientReaders.test.ts.
        const releasedV1Link = 'happier-dev:///pair?v=1&pairId=pid123&secret=sec_abc&server=https%3A%2F%2Fstack.example.test%2Fpath%3Fx%3D1';
        const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info'), vi.spyOn(console, 'error'), vi.spyOn(console, 'debug')];
        const screen = await mount(); await act(async () => { await cameraScan(screen, releasedV1Link); });
        expect(requests.filter(request => request.url.pathname.includes('/auth/') && !request.url.pathname.endsWith('/ping'))).toHaveLength(0);
        expect(screen.getTextContent()).toContain('connect.legacyPairingUpdateRequiredBody');
        expect(screen.findByTestId('restore-enrollment-scan-new')).not.toBeNull();
        expect(boundary.alert).not.toHaveBeenCalled();
        const guidance = screen.getTextContent(); expect(guidance).not.toContain('sec_abc'); expect(guidance).not.toContain('pid123');
        for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain('sec_abc');
        await expectNoAdoption();
    });
    it('treats malformed pairing input as persistent invalid input rather than a recognized V1 invite', async () => {
        const screen = await mount();
        await act(async () => { await cameraScan(screen, 'happier:///pair?v=1&secret=orphan_secret'); });
        expect(screen.getTextContent()).toContain('terminal.invalidConnectionLinkDescription');
        expect(screen.findByTestId('restore-enrollment-retry')).not.toBeNull();
        expect(observed('/v1/auth/pairing/request')).toHaveLength(0); expect(boundary.alert).not.toHaveBeenCalled();
        await expectNoAdoption();
    });
});
