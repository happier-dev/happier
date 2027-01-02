import * as React from 'react';
import { act } from 'react-test-renderer';
import { Dimensions } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import type { IModal } from '@/modal';
import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { makeAuthorizedHomeQrResponseForTests } from '@/auth/flows/homeQrTokenResponse.testkit';
import { enrollmentPollingBackoffMs } from '@/auth/enrollment/enrollmentPollingBackoff';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { installTokenStorageWebPlatformMocks, installTokenStorageTestIsolation } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { createServerAccountConnectionProbeHttpResponse } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';
import { t } from '@/text';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('restore_requester_navigation', { preserveGenerations: true });
const boundary = vi.hoisted(() => ({
    copy: vi.fn<(value: string) => Promise<boolean>>(async () => true),
    preventRemove: vi.fn(),
    replace: vi.fn(),
    alertAsync: vi.fn<IModal['alertAsync']>(async () => {}),
    holdTiming: false,
    heldTiming: [] as Array<(finished: boolean) => void>,
    certificateGateway: '',
    certificateChoices: [] as string[],
    certificateCommits: [] as string[],
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: () => null,
    homeClientCertificateNative: {
        async prepareBinding(origin: string, attempt: string | null) {
            if (origin !== boundary.certificateGateway) return { status: 'unbound' };
            return attempt || boundary.certificateCommits.includes(origin)
                ? { status: 'ready', bindingId: 'gateway-binding' }
                : { status: 'failed', code: 'client_certificate_rejected' };
        },
        async startEndpoint() { return { handle: 'gateway', capability: 'local-only', port: 49152 }; },
        async choose(origin: string) {
            boundary.certificateChoices.push(origin);
            return { status: 'selected', binding: {
                label: 'Fixture certificate', issuer: 'Fixture CA', expiresAt: null,
                status: 'available', managed: false, locked: false,
            } };
        },
        async commitTrial(origin: string) {
            boundary.certificateCommits.push(origin);
            return { status: 'unchanged' };
        },
        async cancel() {},
        addListener() { return { remove() {} }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        async readBinding() { return null; },
    },
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock({ params: {}, router: { replace: boundary.replace } }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation'))
    .createReactNavigationNativeMock({ usePreventRemove: locked => boundary.preventRemove(locked) }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
    .createModalModuleMock({ renderCustomModals: true, spies: { alertAsync: (...args) => boundary.alertAsync(...args) } }).module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const module = createReanimatedModuleMock({ settleTimingCallbacks: true });
    return { ...module, withTiming: <T,>(value: T, config?: Parameters<typeof module.withTiming>[1], done?: (finished?: boolean) => void) => {
        if (done && boundary.holdTiming) {
            boundary.heldTiming.push(done);
            return module.withTiming(value, config);
        }
        return module.withTiming(value, config, done);
    } };
});

await initializeRealAppRuntimeForTests();
const enrolledHomeOpening = await import('@/auth/pairing/openEnrolledHome');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { parseHomeQrInviteDeepLink } = await import('@/auth/pairing/pairingUrl');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
const { beginHomeArrival, cancelHomeArrival } = await import('@/components/hub/homeArrival');
const { RestoreQrView } = await import('./RestoreQrView');
const { RestoreIndexEmbedded } = await import('@/components/onboarding/restore/RestoreIndexEmbedded');
const { default: RestoreShowQrRoute } = await import('@/app/(app)/restore/show-qr');
const { default: RestoreRoute } = await import('@/app/(app)/restore');
const { RestoreScanComputerQrView } = await import('./RestoreScanComputerQrView');
const { fetchAndApplyProfile } = await import('@/sync/engine/account/syncAccount');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');

const descriptor = HomeConnectionDescriptorV1Schema.parse({
    v: 1, homeServerIdentityId: 'srv_known_home', canonicalServerUrl: 'https://known-home.example.test',
    revision: 1, endpoints: [{ kind: 'https', url: 'https://known-home.example.test' }],
});
const homes = createHomeGovernanceHarness();
const enrolledToken = createAccountTokenForTests('known-home-account');
let storage: ReturnType<typeof installLocalStorageMock>;
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
let profileId = '';
let focusedProfileId = '';
let poll = createDeferred<Response>();
const heldResponses: Array<ReturnType<typeof createDeferred<Response>>> = [];
let link = '';
let registerCount = 0;
let registered = true;
let pendingCodeStart: Promise<Response> | null = null;
let approvalPollSignal: AbortSignal | null;
let features = createRootLayoutFeaturesResponse();

async function seedHome(connection = descriptor) {
    profileId = await homes.addHome({ name: 'Known Home', serverUrl: connection.canonicalServerUrl,
        serverIdentityId: connection.homeServerIdentityId, accountId: 'known-home-account', active: false });
    profileId = (await profiles.adoptHomeProfile({ descriptor: connection, source: 'manual',
        descriptorAuthority: 'current_connection_observation' })).id;
    // The server Account exists; this device has not enrolled into it yet.
    await TokenStorage.removeCredentialsForServerUrl(connection.canonicalServerUrl, { serverId: profileId });
    setPairingFeatures(connection);
}

function setPairingFeatures(connection: typeof descriptor) {
    features = createRootLayoutFeaturesResponse();
    features.capabilities.serverIdentity.serverIdentityId = connection.homeServerIdentityId;
    features.capabilities.server.canonicalServerUrl = connection.canonicalServerUrl;
    tryWriteServerEnabledBitInPlace(features, 'auth.pairing.desktopQrMobileScan', true);
    tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', true);
}

async function mount(
    props: Partial<React.ComponentProps<typeof RestoreQrView>> = {},
    returnTo?: string,
) {
    const screen = await renderScreen(<AuthProvider initialCredentials={null}>
        <WizardAuthReturnRouteContext.Provider value={returnTo ? { returnTo } : null}>
            <RestoreQrView embedded entryIntent="enter_home" targetProfileId={profileId} {...props} />
        </WizardAuthReturnRouteContext.Provider>
    </AuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('restore-requester-qr')).not.toBeNull());
    link = readRenderedQrLink(screen) ?? '';
    return screen;
}

function readRenderedQrLink(screen: Awaited<ReturnType<typeof renderScreen>>): string | undefined {
    // Read the rendered PairingQrCode's public link prop, independent of memo wrappers.
    return screen.findByTestId('restore-requester-qr')?.findAll(node => typeof node.props.link === 'string')[0]?.props.link;
}

let registeredPublicKey = '';
async function authorized(token = enrolledToken) {
    const parsed = parseHomeQrInviteDeepLink(link);
    if (!parsed || parsed.invite.direction !== 'requester_displays') throw new Error('Expected generated requester QR');
    return Response.json(await makeAuthorizedHomeQrResponseForTests(parsed.invite, registeredPublicKey, token));
}

const pairingFetch: Parameters<typeof setRuntimeFetch>[0] = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== descriptor.canonicalServerUrl) return homes.request(input, init);
    if (url.pathname === '/v1/features') return Response.json({ ...features });
    if (url.pathname === '/v1/auth/pairing/request') {
        registerCount += 1;
        return registered ? Response.json({ state: 'requested' }) : Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (url.pathname === '/v2/auth/account/request') {
        const body: unknown = JSON.parse(String(init?.body ?? '{}'));
        if (body && typeof body === 'object' && 'pairId' in body) {
            approvalPollSignal = init?.signal ?? null;
            return waitForNetworkResponseForTests(poll.promise, init?.signal);
        }
        if (body && typeof body === 'object' && 'publicKey' in body && typeof body.publicKey === 'string') {
            registeredPublicKey = body.publicKey;
        }
        if (pendingCodeStart) return waitForNetworkResponseForTests(pendingCodeStart, init?.signal);
        return Response.json({ state: 'requested' });
    }
    return homes.request(input, init);
};

beforeEach(async () => {
    browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/restore' });
    storage = installLocalStorageMock();
    await homes.reset();
    resetServerFeaturesClientForTests();
    boundary.copy.mockClear(); boundary.preventRemove.mockClear(); boundary.replace.mockClear();
    boundary.holdTiming = false;
    boundary.certificateGateway = '';
    boundary.certificateChoices.length = 0;
    boundary.certificateCommits.length = 0;
    boundary.heldTiming.length = 0;
    boundary.alertAsync.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn() } });
    installBrowserClipboardBoundary(async value => { await boundary.copy(value); });
    poll = createDeferred<Response>(); heldResponses.push(poll);
    link = ''; registeredPublicKey = ''; registerCount = 0; registered = true; pendingCodeStart = null; approvalPollSignal = null;
    setRuntimeFetch(pairingFetch);
});
afterEach(async () => {
    await standardCleanup();
    for (const response of heldResponses.splice(0)) response.resolve(Response.json({}, { status: 410 }));
    await flushHookEffects();
    await disconnectActiveServerConnection();
    await homes.reset(); storage.restore(); vi.unstubAllGlobals(); vi.restoreAllMocks(); browser.restore();
});

describe('Standalone restore with one saved Home', () => {
    it.each(['Scan', 'Paste'])('leaves and retires the displayed code when choosing %s', async (way) => {
        await seedHome();
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><RestoreRoute /></AuthProvider>);
        await vi.waitFor(() => {
            expect(readRenderedQrLink(screen)).toBeTruthy();
            expect(approvalPollSignal).not.toBeNull();
        });
        const inFlight = approvalPollSignal;
        await screen.pressByTestIdAsync(way === 'Scan' ? 'restore-open-scan-qr' : 'restore-enter-pairing-link');
        await vi.waitFor(() => {
            if (way === 'Scan') expect(screen.findByType(RestoreScanComputerQrView)).toBeTruthy();
            else expect(screen.findByTestId('restore-pairing-link-input')).not.toBeNull();
            expect(readRenderedQrLink(screen)).toBeUndefined();
        });
        expect(inFlight?.aborted).toBe(true);
    });
});

describe('Requested Approve step from a fresh browser tab', () => {
    it('offers Home selection when the requested Home was removed from this device', async () => {
        await homes.addHome({
            name: 'Other saved Home', serverUrl: 'https://other-home.test', accountId: null,
        });

        const screen = await renderScreen(
            <AuthProvider initialCredentials={null}>
                <RestoreIndexEmbedded
                    entryIntent="enter_home"
                    initialView="qr"
                    reverseTargetProfileId="removed-home-profile"
                    onBack={() => {}}
                />
            </AuthProvider>,
        );

        await vi.waitFor(() => expect(screen.findByTestId('restore-requester-status')).not.toBeNull());
        expect(screen.findByTestId('restore-choose-home')).not.toBeNull();
        expect(readRenderedQrLink(screen)).toBeUndefined();
        expect(registerCount).toBe(0);
    });

    it('reopens the selected Home Account Profile after requester approval', async ({ onTestFailed }) => {
        const phases = new Set<string>();
        onTestFailed(() => { console.info(`Fresh-tab QR handoffs: ${[...phases].join(' → ')}`); });
        browser.reconfigureUrl('https://app.happier.dev/restore/show-qr');
        const otherAccountId = 'other-home-account';
        const otherProfileId = await homes.addHome({
            name: 'Other Home', serverUrl: 'https://other-home.test', accountId: otherAccountId,
        });
        homes.answer(otherProfileId, 'GET /v1/account/profile', {
            body: { ...profileDefaults, id: otherAccountId },
        });
        const selected = await profiles.upsertServerProfile({
            name: 'Selected Home', serverUrl: descriptor.canonicalServerUrl,
        });
        await profiles.setActiveServerId(selected.id, { scope: 'tab' });
        expect(profiles.getActiveServerId()).toBe(selected.id);
        expect(profiles.getServerProfileById(selected.id)?.serverIdentityId).toBeUndefined();
        phases.add('selected unobserved Home in the tab');

        setPairingFeatures(descriptor);
        features = { ...features, homeConnectionDescriptor: descriptor };
        const authenticatedDescriptor = { ...descriptor, revision: descriptor.revision + 1 };
        const accountId = 'known-home-account';
        let reopeningProfile = false;
        setRuntimeFetch(async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.origin === descriptor.canonicalServerUrl) {
                const signed = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
                    .get('authorization') === `Bearer ${enrolledToken}`;
                const readiness = createServerAccountConnectionProbeHttpResponse(url.pathname);
                if (readiness) {
                    if (url.pathname === '/health') return readiness;
                    phases.add(signed ? 'selected Home authenticated ping accepted' : 'selected Home authenticated ping rejected');
                    return signed ? readiness : new Response(null, { status: 401 });
                }
                if (url.pathname === '/v1/features/authenticated') {
                    phases.add(signed ? 'authenticated Home discovery accepted' : 'authenticated Home discovery rejected');
                    return signed ? Response.json({ ...features, homeConnectionDescriptor: authenticatedDescriptor })
                        : new Response(null, { status: 401 });
                }
                if (url.pathname === '/v1/account/profile') {
                    if (reopeningProfile) {
                        phases.add(signed ? 'reopened Profile request accepted' : 'reopened Profile request rejected');
                    }
                    return signed ? Response.json({ ...profileDefaults, id: accountId })
                        : new Response(null, { status: 401 });
                }
            }
            const response = await pairingFetch(input, init);
            if (url.origin === descriptor.canonicalServerUrl) {
                if (url.pathname === '/v1/features') phases.add('public Home discovery returned');
                if (url.pathname === '/v2/auth/account/request') {
                    phases.add(approvalPollSignal ? 'approval response returned' : 'requester registration returned');
                }
                if (url.pathname === '/v1/auth/pairing/request') {
                    phases.add(response.status === 404 ? 'pre-scan request returned 404' : 'trusted scan visible to requester');
                }
            }
            return response;
        });
        registered = false;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        vi.spyOn(Math, 'random').mockReturnValue(0);

        phases.add('started Approve route mount');
        const screen = await renderScreen(
            <React.Profiler id="fresh-tab-approve" onRender={() => { phases.add('Approve route committed'); }}>
                <AuthProvider initialCredentials={null}><RestoreShowQrRoute /></AuthProvider>
            </React.Profiler>,
        );
        phases.add('initial render settled');
        await vi.waitFor(() => {
            expect(Boolean(readRenderedQrLink(screen)) || screen.findHostByTestId('restore-choose-home') !== null,
                'Approve renders a requester QR or prompts for a Home').toBe(true);
        });
        const requesterQr = readRenderedQrLink(screen);
        phases.add(requesterQr ? 'requester QR visible' : 'Approve prompted for a Home');
        expect(Boolean(requesterQr), 'a fresh selected Home renders its requester QR').toBe(true);
        link = requesterQr!;
        const invite = parseHomeQrInviteDeepLink(link)?.invite;
        expect(invite?.direction).toBe('requester_displays');
        expect(invite?.home).toEqual(descriptor);
        expect(Boolean(registeredPublicKey)).toBe(true);
        await vi.waitFor(() => expect(phases.has('pre-scan request returned 404')).toBe(true));

        registered = true;
        await act(async () => { await vi.advanceTimersByTimeAsync(enrollmentPollingBackoffMs(1)); });
        await vi.waitFor(() => expect(approvalPollSignal).not.toBeNull());
        phases.add('requester waiting for approval');
        await act(async () => { poll.resolve(await authorized()); });
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/'));
        phases.add('entered the shell');
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe(descriptor.canonicalServerUrl);

        await screen.unmount();
        browser.reconfigureUrl('https://app.happier.dev/');
        const credentials = await TokenStorage.getCredentials();
        if (!credentials) throw new Error('The active Home has no retained credentials after approval');
        phases.add('reopened active Home credentials');
        reopeningProfile = true;
        let reopenedAccountId: string | undefined;
        await fetchAndApplyProfile({ credentials, applyProfile: profile => { reopenedAccountId = profile.id; } });
        expect(phases.has('reopened Profile request accepted')).toBe(true);
        expect(reopenedAccountId).toBe(accountId);
        phases.add('reopened selected Home Profile');
    });
});

describe('RestoreQrView known-target requester QR', () => {
    beforeEach(async () => {
        focusedProfileId = await homes.addHome({ name: 'Focused Home', serverUrl: 'https://focused-home.test' });
        await seedHome();
    });

    function focusedFeatureReads(): number {
        return homes.requests.filter(request => request.serverId === focusedProfileId
            && (request.path === '/v1/features' || request.path === '/v1/features/authenticated')).length;
    }

    it('reads the focused Home features for the standalone recovery footer', async () => {
        resetServerFeaturesClientForTests();
        const recoveryFeatures = createRootLayoutFeaturesResponse();
        tryWriteServerEnabledBitInPlace(recoveryFeatures, 'auth.recovery.providerReset', true);
        homes.answer(focusedProfileId, '/v1/features', { body: recoveryFeatures });
        homes.answer(focusedProfileId, '/v1/features/authenticated', { body: recoveryFeatures });
        const before = focusedFeatureReads();
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <RestoreQrView entryIntent="enter_home" />
        </AuthProvider>);
        await vi.waitFor(() => expect(screen.findHostByTestId('restore-open-lost-access')).not.toBeNull());
        expect(focusedFeatureReads() - before).toBe(1);
    });

    it('reports the other device’s decision and offers a fresh requester code', async () => {
        const screen = await mount();
        await vi.waitFor(() => expect(approvalPollSignal).toBeTruthy());
        await act(async () => poll.resolve(Response.json({ state: 'rejected' })));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('The other device didn’t add this one. You can try again.'));
        expect(screen.findHostByTestId('restore-requester-create-new-qr')).toBeTruthy();
    });

    it('registers the embedded requester QR without a focused Home features read', async () => {
        resetServerFeaturesClientForTests();
        const before = focusedFeatureReads();
        const screen = await mount();
        expect(parseHomeQrInviteDeepLink(link)?.invite.home).toEqual(descriptor);
        expect(registeredPublicKey).toBeTruthy();
        expect(screen.findHostByTestId('restore-open-lost-access')).toBeNull();
        expect(focusedFeatureReads() - before).toBe(0);
    });

    it('names the new Account while it is made, and offers a new code only if that ends without one', async () => {
        let leave = () => {};
        const screen = await mount({ renderAdditionalSignInWays: (onLeave) => { leave = onLeave ?? leave; return null; } });
        try {
            await act(async () => { leave(); beginHomeArrival({ onButton: true }); });
            await vi.waitFor(() => expect(screen.findHostByTestId('restore-requester-qr-pending')).toBeTruthy());
            expect(screen.getTextContent()).toContain(t('welcome.welcomeMakingKeyTitle'));
            expect(screen.findHostByTestId('restore-requester-create-new-qr')).toBeNull();
            await act(async () => cancelHomeArrival());
            expect(screen.findHostByTestId('restore-requester-create-new-qr')).toBeTruthy();
        } finally { await act(async () => cancelHomeArrival()); }
    });

    it('keeps the pairing-link way in the row before the invite arrives and cannot open it early', async () => {
        const codeStart = createDeferred<Response>();
        pendingCodeStart = codeStart.promise;
        heldResponses.push(codeStart);
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <RestoreQrView embedded entryIntent="enter_home" targetProfileId={profileId} />
        </AuthProvider>);
        expect(screen.findHostByTestId('restore-requester-qr-pending')).toBeTruthy();
        const way = screen.findHostByTestId('restore-requester-link-details');
        expect(way).toBeTruthy();
        expect(way?.props.accessibilityState?.disabled).toBe(true);
        codeStart.resolve(Response.json({ state: 'requested' }));
        await vi.waitFor(() => expect(screen.findHostByTestId('restore-requester-qr')).toBeTruthy());
        expect(screen.findHostByTestId('restore-requester-link-details')).toBe(way);
        expect(way?.props.accessibilityState?.disabled).not.toBe(true);
    });

    it.each([
        { embedded: true, width: 390 },
        { embedded: true, width: 1440 },
        { embedded: false, width: 390 },
        { embedded: false, width: 1440 },
    ])('offers one certificate repair for a rejected pairing (embedded: $embedded, width: $width)', async ({ embedded, width }) => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        const { WelcomeDecisionPanel } = await import('@/components/onboarding/preAuth/WelcomeDecisionPanel');
        const target = { kind: 'saved_profile', profileRef: profileId } as const;
        const options: AuthEntryOptions = {
            homeTarget: target, requestedHomeTarget: target, serverUrlForCopy: descriptor.canonicalServerUrl,
            authEntryUnavailable: true, serverAvailability: 'unavailable', showAuthActions: false, authenticationActions: [],
            retryServerCheck: () => {},
            certificateFailure: {
                failure: { code: 'client_certificate_rejected' }, locked: false,
                repairTarget: { profileId, address: descriptor.canonicalServerUrl },
            },
        };
        let admitted = false;
        setRuntimeFetch((input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            return !admitted && url.origin === descriptor.canonicalServerUrl
                ? Promise.resolve(new Response('<title>400 The SSL certificate error</title>', { status: 400, headers: { 'content-type': 'text/html' } }))
                : pairingFetch(input, init);
        });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <RestoreQrView embedded={embedded} entryIntent="enter_home" targetProfileId={profileId}
                renderAdditionalSignInWays={(onLeave, leading, onOpenTerminalLink, approvalVisible, pairingCertificateRepairProfileId) =>
                    <WelcomeDecisionPanel showGreeting={false} restoreWays restoreApprovalVisible={approvalVisible} waysLeading={leading}
                        onLeaveRestore={onLeave} onOpenTerminalLink={onOpenTerminalLink}
                        pairingCertificateRepairProfileId={pairingCertificateRepairProfileId} authEntryOptions={options} onOpenRestore={() => {}} onChangeRelay={() => {}} />}
            />
        </AuthProvider>);
        await vi.waitFor(() => expect(screen.findHostByTestId('restore-requester-retry')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.rejectedTitle'));
        expect(screen.findAllHostsByTestId('home-unreachable-certificate')).toHaveLength(1);
        admitted = true;
        await screen.pressByTestIdAsync('restore-requester-retry');
        await vi.waitFor(() => expect(screen.findHostByTestId('restore-requester-qr')).toBeTruthy());
    });

    it.each([
        ['its own', true, 1], ['another Home\'s', false, 2],
    ] as const)('says once per Home, beside the code, that a private http address is not encrypted (the ways are %s)', async (_case, sameHome, times) => {
        const { WelcomeDecisionPanel } = await import('@/components/onboarding/preAuth/WelcomeDecisionPanel');
        const address = 'http://192.168.10.12:3005';
        // An https page may not contact a plain http address at all.
        vi.stubGlobal('location', new URL('http://app.test/restore'));
        await seedHome(HomeConnectionDescriptorV1Schema.parse({
            ...descriptor, homeServerIdentityId: 'srv_private_home', canonicalServerUrl: address, endpoints: [{ kind: 'https', url: address }],
        }));
        setRuntimeFetch((input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            return pairingFetch(url.origin === address ? new URL(url.pathname + url.search, descriptor.canonicalServerUrl) : input, init);
        });
        const target = { kind: 'saved_profile', profileRef: sameHome ? profileId : focusedProfileId } as const;
        const options: AuthEntryOptions = {
            homeTarget: target, requestedHomeTarget: target, serverUrlForCopy: address, homeAddress: address,
            authEntryUnavailable: false, serverAvailability: 'ready', showAuthActions: true, authenticationActions: [], retryServerCheck: () => {},
        };
        const screen = await mount({
            renderAdditionalSignInWays: (onLeave, leading, onOpenTerminalLink, approvalVisible, repairProfileId, plainHttpSaidProfileId) =>
                <WelcomeDecisionPanel showGreeting={false} restoreWays restoreApprovalVisible={approvalVisible} waysLeading={leading}
                    onLeaveRestore={onLeave} onOpenTerminalLink={onOpenTerminalLink} pairingCertificateRepairProfileId={repairProfileId}
                    pairingPlainHttpProfileId={plainHttpSaidProfileId} authEntryOptions={options} onOpenRestore={() => {}} onChangeRelay={() => {}} />,
        });
        expect(screen.getTextContent().split(t('errors.privateHomeHttpNotice'))).toHaveLength(times + 1);
        expect(screen.findHostByTestId('restore-home-plain-http')).toBeTruthy();
    });

    it('replaces the certificate at the refused gateway and resumes the same Home pairing', async () => {
        const gateway = 'https://pairing-gateway.example.test';
        const throughGateway = HomeConnectionDescriptorV1Schema.parse({
            ...descriptor, revision: 2, endpoints: [{ kind: 'https', url: gateway }],
        });
        await seedHome(throughGateway);
        expect(profiles.getServerProfileById(profileId)?.serverUrl).toBe(descriptor.canonicalServerUrl);
        boundary.certificateGateway = gateway;
        setRuntimeFetch((input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.port === '49152') {
                if (url.pathname === '/health' || url.pathname === '/healthz') return Promise.resolve(Response.json({ status: 'ok' }));
                return pairingFetch(new URL(url.pathname + url.search, descriptor.canonicalServerUrl), init);
            }
            return pairingFetch(input, init);
        });
        const screen = await renderScreen(<ModalProvider><AuthProvider initialCredentials={null}>
            <RestoreQrView embedded entryIntent="enter_home" targetProfileId={profileId} />
        </AuthProvider></ModalProvider>);
        await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable-certificate')).toBeTruthy());
        await screen.pressByTestIdAsync('home-unreachable-certificate');
        await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).toBeTruthy());
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await vi.waitFor(() => expect(boundary.certificateChoices).toEqual([gateway]));
        await vi.waitFor(() => expect(readRenderedQrLink(screen)).toBeTruthy());
        expect(boundary.certificateCommits).toEqual([gateway]);
        expect(parseHomeQrInviteDeepLink(readRenderedQrLink(screen) ?? '')?.invite.home).toEqual(throughGateway);
    });

    it('renders the exact known-target requester QR with no code or approval controls', async () => {
        const screen = await mount();
        expect(parseHomeQrInviteDeepLink(link)?.invite.home).toEqual(descriptor);
        // The step's heading says where to approve; no raw host line stands over the code (lab direction A).
        expect(screen.getTextContent()).not.toContain('known-home.example.test');
        expect(screen.findByTestId('restore-scan-confirm-code')).toBeNull();
        expect(screen.findByTestId('restore-approve')).toBeNull();
        expect(screen.findByTestId('restore-reject')).toBeNull();
    });
    it('keeps the secret-bearing link behind explicit warned disclosure, then copies the exact value', async () => {
        const screen = await mount();
        expect(screen.getTextContent()).not.toContain(t('connect.pairingLinkSecurityWarning'));
        expect(screen.findByTestId('restore-requester-link-value')).toBeNull();
        expect(screen.findByTestId('restore-copy-requester-link')).toBeNull();
        const details = screen.findByTestId('restore-requester-link-details');
        expect(details?.props.accessibilityState).toMatchObject({ expanded: false });
        await act(async () => details?.props.onPress());
        expect(screen.getTextContent()).toContain(t('connect.pairingLinkSecurityWarning'));
        expect(screen.findByTestId('restore-requester-link-value')?.props.value).toBe(link);
        // PQ row 58: the step column runs over the planet, so the opened link stands on the column's glass.
        expect(screen.findAllByType(GlassSurface).some((surface) =>
            surface.findAll((node) => node.props.testID === 'restore-requester-link').length > 0)).toBe(true);
        await screen.pressByTestIdAsync('restore-requester-link-copy');
        expect(boundary.copy).toHaveBeenCalledWith(link);
    });
    it('keeps the exact live link row when only QR encoding is unavailable', async () => {
        await seedHome(HomeConnectionDescriptorV1Schema.parse({ ...descriptor, revision: 2,
            endpoints: [descriptor.endpoints[0], ...Array.from({ length: 15 }, (_, index) => ({
                kind: 'https', url: `https://endpoint-${index}.example.test/${'segment'.repeat(40)}`,
            }))],
        }));
        const screen = await mount();
        expect(readRenderedQrLink(screen)).toBeUndefined();
        expect(screen.getTextContent()).toContain(t('connect.pairingQrTooLargeBody'));
        await screen.pressByTestIdAsync('restore-requester-link-details');
        const disclosed = screen.findByTestId('restore-requester-link-value')?.props.value;
        expect(parseHomeQrInviteDeepLink(disclosed)?.invite.home.endpoints).toHaveLength(16);
    });
    it('removes the secret-bearing disclosure after terminal success', async () => {
        const screen = await mount({ entryIntent: 'add_home' });
        await act(async () => poll.resolve(await authorized()));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('connect.homeAddedPreservedFocusBody')));
        expect(screen.findByTestId('restore-requester-link-details')).toBeNull();
        expect(screen.findByTestId('restore-requester-link')).toBeNull();
    });
    it('keeps Approved visible until its entrance settles before navigating Home', async () => {
        const screen = await mount();
        boundary.holdTiming = true;
        await act(async () => poll.resolve(await authorized()));
        await vi.waitFor(() => expect(screen.findByTestId('restore-requester-approved')).not.toBeNull());
        expect(boundary.replace).not.toHaveBeenCalled();
        expect(boundary.heldTiming).toHaveLength(1);
        await act(async () => boundary.heldTiming.shift()?.(true));
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/'));
    });
    it('keeps the admitted sign-in ways during approval even as the auth catalog reloads', async () => {
        const { WelcomeDecisionPanel } = await import('@/components/onboarding/preAuth/WelcomeDecisionPanel');
        const target = { kind: 'saved_profile', profileRef: profileId } as const;
        const options: AuthEntryOptions = {
            homeTarget: target, requestedHomeTarget: target, serverUrlForCopy: descriptor.canonicalServerUrl,
            authEntryUnavailable: false, serverAvailability: 'ready', showAuthActions: true,
            retryServerCheck: () => {},
            authenticationActions: [{
                method: { id: 'github', enabledActions: [{ id: 'login', mode: 'keyless' }] },
                action: { id: 'login', mode: 'keyless' }, execution: { kind: 'oauth', providerId: 'github', mode: 'keyless' },
            }],
        };
        let reloadCatalog: () => void = () => {};
        const Ways = ({ leading, approvalVisible }: { leading?: React.ComponentProps<typeof WelcomeDecisionPanel>['waysLeading']; approvalVisible?: boolean }) => {
            const [reloading, setReloading] = React.useState(false);
            reloadCatalog = () => setReloading(true);
            return <WelcomeDecisionPanel showGreeting={false} restoreWays restoreApprovalVisible={approvalVisible} waysLeading={leading}
                authEntryOptions={reloading ? { ...options, serverAvailability: 'loading', showAuthActions: false, authenticationActions: [] } : options}
                onContinueWithHomeAuthentication={() => {}}
                onChooseAccountService={() => {}} onOpenRestore={() => {}} onChangeRelay={() => {}} />;
        };
        const screen = await mount({
            renderAdditionalSignInWays: (_leave, leading, _terminal, approvalVisible) => <Ways leading={leading} approvalVisible={approvalVisible} />,
        });
        const ways = ['restore-open-manual', 'restore-requester-link-details', 'welcome-provider-primary', 'welcome-account-service-choose'];
        const wayIds = () => [...new Set(screen.findByTestId('welcome-quiet-ways')
            ?.findAll(node => ways.includes(node.props.testID))
            .map(node => node.props.testID as string) ?? [])];
        expect(wayIds()).toEqual(ways);
        const approvedWays = ways.filter(id => id !== 'restore-requester-link-details');

        boundary.holdTiming = true;
        const gate = createDeferred<void>();
        const requestLock = navigator.locks.request.bind(navigator.locks);
        vi.spyOn(navigator.locks, 'request').mockImplementation(async (...args: Parameters<typeof navigator.locks.request>) => {
            await gate.promise;
            return requestLock(...args);
        });
        try {
            await act(async () => poll.resolve(await authorized()));
            await vi.waitFor(() => expect(boundary.preventRemove).toHaveBeenLastCalledWith(true));
            expect(wayIds()).toEqual(approvedWays);
            await act(async () => reloadCatalog());
            expect(wayIds()).toEqual(approvedWays);
        } finally { gate.resolve(); }
        await vi.waitFor(() => expect(boundary.preventRemove).toHaveBeenLastCalledWith(false));
        expect(wayIds()).toEqual(approvedWays);
    });
    it('locks route removal only after trusted completion reaches credential adoption', async () => {
        const onNavigationLockChange = vi.fn();
        const screen = await mount({ onNavigationLockChange });
        expect(boundary.preventRemove).toHaveBeenLastCalledWith(false);
        const gate = createDeferred<void>();
        const requestLock = navigator.locks.request.bind(navigator.locks);
        vi.spyOn(navigator.locks, 'request').mockImplementation(async (...args: Parameters<typeof navigator.locks.request>) => {
            await gate.promise;
            return requestLock(...args);
        });
        try {
            await act(async () => poll.resolve(await authorized()));
            await vi.waitFor(() => expect(boundary.preventRemove).toHaveBeenLastCalledWith(true));
            expect(onNavigationLockChange).toHaveBeenCalledWith(true);
            expect(screen.findByTestId('restore-requester-cancel')).toBeNull();
            expect(screen.findByTestId('restore-open-scan-qr')).toBeNull();
            expect(screen.findByTestId('restore-open-manual')?.props.disabled).toBe(true);
        } finally { gate.resolve(); }
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/'));
    });
    it('does not register the waiting invite while the requester is hidden', async () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        await mount();
        expect(registerCount).toBe(0);
        await act(async () => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await vi.waitFor(() => expect(registerCount).toBe(1));
    });
    it('stops the authorization poll when leaving a registered but unapproved QR', async () => {
        const screen = await mount();
        await vi.waitFor(() => expect(approvalPollSignal).not.toBeNull());
        const inFlight = approvalPollSignal;
        await act(async () => screen.tree.unmount());
        expect(inFlight?.aborted).toBe(true);
    });
    it('opens the recovery key step from the key on the ways row, not the pairing-link entry', async () => {
        registered = false;
        const onOpenSecretKeyLogin = vi.fn();
        const onOpenPairingLinkEntry = vi.fn();
        const screen = await mount({ onOpenSecretKeyLogin, onOpenPairingLinkEntry });
        await screen.pressByTestIdAsync('restore-open-manual');
        expect(onOpenSecretKeyLogin).toHaveBeenCalledOnce();
        expect(onOpenPairingLinkEntry).not.toHaveBeenCalled();
    });
    it('names the code and the recovery key as the two ways on after a recognized certificate', async () => {
        const onOpenSecretKeyLogin = vi.fn();
        const screen = await mount({ certificateVerified: true, onOpenSecretKeyLogin });
        expect(readRenderedQrLink(screen)).toEqual(expect.any(String));
        expect(screen.getTextContent()).toContain(t('connect.approveFromDeviceTitle'));
        expect(screen.getTextContent()).toContain(t('connect.approveFromDeviceSubtitle'));
        expect(screen.getTextContent()).toContain(t('connect.secretKeyInputLabel'));
        await screen.pressByTestIdAsync('restore-open-manual');
        expect(onOpenSecretKeyLogin).toHaveBeenCalledOnce();
    });
    it('starts a fresh requester invite when the presentation requires a new QR', async () => {
        const screen = await mount();
        const oldLink = link;
        await act(async () => poll.resolve(Response.json({}, { status: 410 })));
        await vi.waitFor(() => expect(screen.findByTestId('restore-requester-create-new-qr')).not.toBeNull());
        poll = createDeferred<Response>(); heldResponses.push(poll);
        await screen.pressByTestIdAsync('restore-requester-create-new-qr');
        await vi.waitFor(() => expect(readRenderedQrLink(screen)).toEqual(expect.any(String)));
        expect(readRenderedQrLink(screen)).not.toBe(oldLink);
        expect(registerCount).toBe(2);
        expect(screen.findByTestId('restore-requester-retry')).toBeNull();
    });
    it('replaces an invite after its deadline when the requester comes back into view', async () => {
        const screen = await mount();
        const oldLink = link;
        const invite = parseHomeQrInviteDeepLink(oldLink)?.invite;
        if (!invite) throw new Error('Expected a valid requester invite');
        await vi.waitFor(() => expect(approvalPollSignal).not.toBeNull());

        const realNow = Date.now;
        await act(async () => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
            vi.spyOn(Date, 'now').mockImplementation(() => Math.max(realNow(), invite.expiresAtMs + 1));
        });
        expect(registerCount).toBe(1);

        await act(async () => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await vi.waitFor(() => {
            const renewed = readRenderedQrLink(screen);
            expect(renewed).toEqual(expect.any(String));
            expect(renewed).not.toBe(oldLink);
            expect(parseHomeQrInviteDeepLink(renewed!)?.invite.pairId).not.toBe(invite.pairId);
        });
        expect(registerCount).toBe(2);
    });
    it('opens the exact adopted Home and enters the shell for enter_home', async () => {
        await mount();
        await act(async () => poll.resolve(await authorized()));
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/'));
        expect(profiles.getActiveServerSnapshot().serverId).toBe(profiles.resolveServerProfileScopeIdForIdentifier(profileId));
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl,
            { serverId: profiles.resolveServerProfileScopeIdForIdentifier(profileId) }))
            .toEqual({ token: enrolledToken });
        expect(boundary.preventRemove).toHaveBeenLastCalledWith(false);
        expect(boundary.preventRemove.mock.invocationCallOrder.at(-1)!).toBeLessThan(boundary.replace.mock.invocationCallOrder[0]!);
    });
    it('leaves the root-owned protected destination available after the approved QR signs in', async () => {
        // RootLayoutRedirectGate provides this return entry when opening a protected page.
        const returnTo = '/?' + new URLSearchParams({
            onboardingDestination: JSON.stringify(['/settings/account', profiles.resolveServerProfileScopeIdForIdentifier(profileId), false, 'known-home-account']),
        });
        browser.reconfigureUrl('https://app.happier.dev' + returnTo);
        boundary.replace.mockImplementationOnce((href: string) => browser.window.history.replaceState(null, '', href));
        const openOwner = vi.spyOn(enrolledHomeOpening, 'openEnrolledHomeOrReturnToShell');
        onTestFinished(() => { openOwner.mockRestore(); });
        await mount({}, returnTo);
        await act(async () => poll.resolve(await authorized()));
        await vi.waitFor(() => expect(openOwner).toHaveBeenCalledOnce());
        await act(async () => { expect(await openOwner.mock.results[0]!.value).toBe('opened'); });
        await flushHookEffects();
        expect(browser.window.location.pathname + browser.window.location.search).toBe(returnTo);
    });

    it('retries the exact retained profile when opening enter_home is initially blocked', async () => {
        await mount();
        const setItem = browser.window.Storage.prototype.setItem;
        let refused = false;
        vi.spyOn(browser.window.Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
            if (!refused && key === 'activeServerId' && value === profileId) { refused = true; throw new Error('Storage temporarily unavailable'); }
            setItem.call(this, key, value);
        });
        boundary.alertAsync.mockImplementationOnce(async (_title, _message, buttons) => {
            buttons?.find(button => button.style !== 'cancel')?.onPress?.();
        });
        await act(async () => poll.resolve(await authorized()));
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/'));
        expect(refused).toBe(true);
        expect(boundary.alertAsync).toHaveBeenCalledOnce();
        expect(profiles.getActiveServerSnapshot().serverId).toBe(profiles.resolveServerProfileScopeIdForIdentifier(profileId));
    });
    it('returns to the shell without switching focus for add_home', async () => {
        const screen = await mount({ entryIntent: 'add_home' });
        await act(async () => poll.resolve(await authorized()));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('connect.homeAddedPreservedFocusBody')));
        expect(profiles.getActiveServerSnapshot().serverId).toBe(focusedProfileId);
        expect(boundary.replace).not.toHaveBeenCalled();
    });
});
