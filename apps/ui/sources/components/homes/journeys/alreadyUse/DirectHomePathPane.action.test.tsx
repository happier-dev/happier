import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { Pressable, Text } from 'react-native';
import { createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { ModalProvider } from '@/modal';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';

vi.mock('react-native', async importOriginal => {
    const actual = await importOriginal<typeof import('react-native')>();
    const { reactNativeWebAppState } = await import('@/dev/testkit/mocks/reactNative');
    return { ...actual, AppState: reactNativeWebAppState.appState };
});

const nativePicker = vi.hoisted(() => {
    const selected = { status: 'selected', binding: {
        label: 'Fixture certificate', issuer: 'Fixture CA', expiresAt: null,
        status: 'available', managed: false, locked: false,
    } } as const;
    return {
        selected,
        savedOrigin: '',
        savedBinding: null as null | Omit<typeof selected.binding, 'label'> & { label: string },
        savedPort: 49152,
        direct: false,
        beforeListening: undefined as ((binding: string) => Promise<void>) | undefined,
        beforeChoice: undefined as (() => Promise<void>) | undefined,
        committed: [] as string[],
        trialIds: null as string[] | null,
        // The device's file picker and its password sheet (iOS PKCS#12), scripted per test.
        choices: [] as unknown[],
        passwords: [] as unknown[],
        cancelled: [] as string[],
    };
});

vi.mock('@/sync/runtime/homeClientCertificates/native', async () => {
    const { forwardRef, useImperativeHandle } = await import('react');
    return {
    // The native secure field: Happier never reads what is typed; the field hands it to the device on Import.
    HomeClientCertificatePasswordInput: forwardRef(function FixturePasswordInput(_props: object, ref: React.Ref<unknown>) {
        useImperativeHandle(ref, () => ({
            async submitImportPassword() { return nativePicker.passwords.shift() ?? nativePicker.selected; },
        }), []);
        return null;
    }),
    homeClientCertificateNative: {
        async readBinding(origin: string) {
            return origin === nativePicker.savedOrigin ? nativePicker.savedBinding ?? nativePicker.selected.binding : null;
        },
        async choose(_origin: string, attempt: string) {
            nativePicker.trialIds?.push(attempt);
            await nativePicker.beforeChoice?.();
            return nativePicker.choices.shift() ?? nativePicker.selected;
        },
        async cancel(_origin: string, attempt: string) { nativePicker.cancelled.push(attempt); },
        async prepareBinding(origin: string, attempt: string | null) {
            if (attempt) {
                const position = nativePicker.trialIds?.indexOf(attempt);
                return { status: 'ready', bindingId: position == null ? 'staged' : 'staged-' + position };
            }
            return origin === nativePicker.savedOrigin ? { status: 'ready', bindingId: 'saved' } : { status: 'unbound' };
        },
        async startEndpoint(_origin: string, bindingId: string) {
            if (nativePicker.direct) return { handle: bindingId, capability: bindingId, direct: true, port: 443 };
            const port = bindingId === 'saved' ? nativePicker.savedPort
                : bindingId === 'staged-1' ? 49154 : 49152;
            return { handle: bindingId, capability: 'local-only', port };
        },
        async commitTrial(_origin: string, attempt: string) {
            nativePicker.committed.push(attempt);
            return nativePicker.selected;
        },
        async stopEndpoint() {},
        async isEndpointListening(_origin: string, binding: string) {
            await nativePicker.beforeListening?.(binding);
            return true;
        },
        async removeBinding() { return { status: 'removed', previousBindingId: null }; },
        addListener() { return { remove() {} }; },
    },
    };
});

installProviderSettingsRpcBoundary(createProviderSettingsHarness({ machines: [] }));
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { DirectHomePathPane } = await import('./DirectHomePathPane');
const { useHomeAddressConnection } = await import('../../add/useHomeAddressConnection');
const { removeServerProfileUiAction } = await import('@/components/serverProfiles/removeServerProfileUiAction');
const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { HomeClientCertificateSavedSelectionProvider, useHomeClientCertificate } = await import('@/hooks/home/useHomeClientCertificate');

afterEach(async () => {
    nativePicker.savedOrigin = '';
    nativePicker.savedBinding = null;
    nativePicker.savedPort = 49152;
    nativePicker.direct = false;
    nativePicker.beforeListening = undefined;
    nativePicker.beforeChoice = undefined;
    nativePicker.committed.length = 0;
    nativePicker.trialIds = null;
    nativePicker.choices.length = 0;
    nativePicker.passwords.length = 0;
    nativePicker.cancelled.length = 0;
    await standardCleanup();
    await account.reset();
});

it.each(['welcome', 'saved Home'] as const)('offers a certificate repair and Retry for an unclear gateway reply on %s', async (entry) => {
    await account.restore({ machines: [], currentAccount: false });
    const address = 'https://sign-in-repair.test';
    const { getServerProfileById, setActiveServerId, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    const saved = await upsertServerProfile({ serverUrl: address, source: 'manual' });
    await setServerProfileIdentityForUrl(address, 'srv_sign_in_repair');
    const profile = getServerProfileById(saved.id)!;
    const { HomeSignInPane } = await import('./HomeSignInPane');
    const { WelcomeDecisionPanel } = await import('@/components/onboarding/preAuth/WelcomeDecisionPanel');
    const { useAuthEntryOptions } = await import('@/components/account/auth/useAuthEntryOptions');
    if (entry === 'welcome') await setActiveServerId(profile.id);
    nativePicker.savedOrigin = address;
    setRuntimeFetch(async (input, init) => new URL(String(input)).origin === 'http://127.0.0.1:49152'
        ? new Response(null, { status: 400 }) : account.home.request(input, init));

    function Welcome() {
        const options = useAuthEntryOptions();
        return <WelcomeDecisionPanel authEntryOptions={options} onChangeRelay={() => {}} onOpenRestore={() => {}}
            onContinueWithHomeAuthentication={() => {}} />;
    }
    const screen = await renderScreen(<ModalProvider>{entry === 'welcome' ? <Welcome />
        : <HomeSignInPane profile={profile} onBack={() => {}} onDone={() => {}} />}</ModalProvider>);
    await vi.waitFor(() => expect(screen.findHostByTestId('welcome-auth-blocked-retry')).not.toBeNull());
    expect(screen.findHostByTestId('home-unreachable-certificate')).not.toBeNull();
    await screen.pressByTestIdAsync('home-unreachable-certificate');
    await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
});

it.each([true, false])('checks signed-in Action admission before probing (disabled: %s)', async (disabled) => {
    await account.restore({
        machines: [],
        currentAccount: true,
        settings: { actionsSettingsV1: { v: 1, actions: disabled ? { 'homes.connect': { disabledSurfaces: ['ui'] } } : {} } },
    });
    const address = 'https://another-home.test';
    const probes: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== address) return account.home.request(input, init);
        probes.push(url.pathname);
        return new Response('{}', { status: 404 });
    });
    const screen = await renderScreen(<DirectHomePathPane initialAddress={address} onHomeConnected={() => {}} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(disabled
        ? t('actionConfirmations.turnedOffUnnamedMessage') : t('homesJourneys.homeUnreachable')));
    expect(probes.sort()).toEqual(disabled ? [] : ['/health', '/v1/features']);
});

it('says that a Home answered when this App cannot read its answer', async () => {
    await account.restore({ machines: [], currentAccount: false });
    const address = 'https://newer-home.test';
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== address) return account.home.request(input, init);
        return Response.json(url.pathname === '/v1/features'
            ? { features: {}, capabilities: { encryption: { storagePolicy: 'a_newer_policy' } } }
            : { status: 'ok' });
    });
    const screen = await renderScreen(<DirectHomePathPane initialAddress={address} onHomeConnected={() => {}} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('welcome.homeIncompatibleReason')));
    expect(screen.getTextContent()).not.toContain(t('homesJourneys.homeUnreachable'));
});

it('retries a rejected saved certificate without asking for another one', async () => {
    const { serverId } = await account.restore({ machines: [], currentAccount: true, serverIdentityId: 'srv_certificate_retry' });
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const { HomeReachabilityGate } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
    const { bindEndpointConnectivityStateToRealtimeStore } = await import('@/sync/runtime/connectivity/bindManagedConnectionStateToRealtimeStore');
    const address = getServerProfileById(serverId)!.serverUrl;
    nativePicker.savedOrigin = address;
    let gatewayAccepts = false;
    let attempts = 0;
    nativePicker.choices.push({ status: 'cancelled' });
    nativePicker.passwords.push({ status: 'cancelled' });
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.port !== '49152') return account.home.request(input, init);
        if (url.pathname === '/v1/auth/ping') attempts += 1;
        if (!gatewayAccepts) {
            return new Response('<title>400 The SSL certificate error</title>', {
                status: 400, headers: { 'content-type': 'text/html' },
            });
        }
        return account.home.request(new URL(url.pathname + url.search, address), init);
    });
    const detach = bindEndpointConnectivityStateToRealtimeStore({
        subscribe: publish => {
            publish({ phase: 'offline', reason: 'server_unreachable', attempt: 1, nextRetryAt: null, lastConnectedAt: 1,
                lastDisconnectedAt: 2, lastErrorMessage: null, failure: { code: 'client_certificate_rejected', retryable: false } });
            return () => {};
        },
    });
    try {
        const screen = await renderScreen(<ModalProvider><HomeReachabilityGate variant="line">{null}</HomeReachabilityGate></ModalProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.rejectedTitle')));
        expect(screen.findHostByTestId('home-unreachable-certificate')).not.toBeNull();
        expect(screen.findHostByTestId('home-unreachable-retry')).not.toBeNull();
        const refusedAttempts = attempts;
        gatewayAccepts = true;
        await screen.pressByTestIdAsync('home-unreachable-retry');
        await vi.waitFor(() => {
            expect(attempts).toBeGreaterThan(refusedAttempts);
            expect(screen.findHostByTestId('home-unreachable')).toBeNull();
        });
        expect(screen.findHostByTestId('home-address-decision.choose-certificate')).toBeNull();
        expect(nativePicker.choices).toHaveLength(1);
        expect(nativePicker.passwords).toHaveLength(1);
    } finally {
        detach();
    }
});

it('explains when a saved address now answers as another Home', async () => {
    await account.restore({ machines: [], currentAccount: true });
    const address = 'https://changed-home.test';
    const { adoptHomeProfile, getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const saved = await adoptHomeProfile({ descriptor: {
        serverUrl: address, canonicalServerUrl: address, homeServerIdentityId: 'srv_original_home', displayName: 'Original Home',
    }, source: 'manual' });
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        server: { canonicalServerUrl: address },
        serverIdentity: { serverIdentityId: 'srv_other_home' },
    } });
    setRuntimeFetch(async (input, init) => {
        if (String(input) === `${address}/health`) return Response.json({ status: 'ok' });
        if (String(input) === `${address}/v1/features`) return Response.json(features);
        return account.home.request(input, init);
    });

    const onHomeConnected = vi.fn();
    const screen = await renderScreen(<DirectHomePathPane initialAddress={address} onHomeConnected={onHomeConnected} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('errors.homeIdentityMismatch', { home: saved.name })));
    expect(onHomeConnected).not.toHaveBeenCalled();
    expect(getServerProfileById(saved.id)?.serverIdentityId).toBe('srv_original_home');
});

it('only rerenders memoized certificate and address consumers when their values change', async () => {
    await account.restore({ machines: [], currentAccount: false });
    const address = 'https://stable-certificate-home.test:8443';
    type Connection = ReturnType<typeof useHomeAddressConnection>;
    const renderCertificate = vi.fn((_props: { control: Connection['certificate'] }) => null);
    const renderConnection = vi.fn((_props: { control: Connection }) => null);
    const CertificateConsumer = React.memo(renderCertificate);
    const AddressConsumer = React.memo(renderConnection);
    let current!: Connection;

    function Parent(_props: { unrelated: string }) {
        current = useHomeAddressConnection({ manualCertificateAddress: address });
        return <>
            <CertificateConsumer control={current.certificate} />
            <AddressConsumer control={current} />
        </>;
    }
    const screen = await renderScreen(<Parent unrelated="first" />);
    await vi.waitFor(() => expect(current.ready).toBe(true));
    renderCertificate.mockClear();
    renderConnection.mockClear();

    await screen.update(<Parent unrelated="second" />);
    expect(renderCertificate).not.toHaveBeenCalled();
    expect(renderConnection).not.toHaveBeenCalled();

    await act(async () => { await expect(current.certificate.choose()).resolves.toBe('selected'); });
    expect(renderCertificate).toHaveBeenCalled();
    expect(renderConnection).toHaveBeenCalled();
    expect(current.certificate.candidate?.label).toBe('Fixture certificate');
});

it('connects at the entered address with its certificate and sends nothing to the one the Home names', async () => {
    await account.restore({ machines: [], currentAccount: false });
    const entered = 'https://advertised-home.test';
    const advertised = 'https://advertised-home.test:8443';
    nativePicker.savedOrigin = entered;
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        server: { canonicalServerUrl: advertised },
        serverIdentity: { serverIdentityId: 'srv_advertised_home_with_certificate' },
    } });
    const contacted = new Set<string>();
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        contacted.add(url.origin);
        if (url.origin !== advertised && url.origin !== 'http://127.0.0.1:49152') return account.home.request(input, init);
        if (url.pathname === '/health') return new Response('{}', { status: 200 });
        if (url.pathname === '/v1/features') return Response.json(features);
        return new Response(null, { status: 404 });
    });
    const onHomeConnected = vi.fn();
    const screen = await renderScreen(<ModalProvider>
        <DirectHomePathPane initialAddress={entered} onHomeConnected={onHomeConnected} onLeave={() => {}} />
    </ModalProvider>);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() => expect(onHomeConnected).toHaveBeenCalledWith(expect.objectContaining({
        addressSelection: expect.objectContaining({ enteredUrl: entered, useCanonical: false }),
    }), entered));
    expect(contacted).not.toContain(advertised);
});

it.each([
    ['{}', 'application/json', 'http_bad_request'],
    // A certificate is chosen here: the phone keeps back one whose issuer the gateway doesn't list, so none arrives.
    ['<title>400 No required SSL certificate was sent</title>', 'text/html', 'client_certificate_rejected'],
    ['<title>400 The SSL certificate error</title>', 'text/html', 'client_certificate_rejected'],
])('uses the certificate selected for the displayed origin before signed-in Home discovery and names the refusal %s', async (body, contentType, code) => {
    await account.restore({ machines: [], currentAccount: true });
    const address = 'https://another-home.test:8443';
    const discovery: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname !== '127.0.0.1' && url.hostname !== 'another-home.test') return account.home.request(input, init);
        discovery.push(url.origin);
        return new Response(body, { status: 400, headers: { 'content-type': contentType } });
    });
    const hook = await renderHook(() => useHomeAddressConnection({ manualCertificateAddress: address }));
    await vi.waitFor(() => expect(hook.getCurrent().ready).toBe(true));
    await act(async () => {
        expect(await hook.getCurrent().certificate.choose()).toBe('selected');
        expect(await hook.getCurrent().connect({
            serverUrl: address,
            confirmed: true,
            confirmCanonicalUrl: async () => false,
        })).toMatchObject({ kind: 'unreachable', certificateFailure: { code } });
    });
    expect(discovery.length).toBeGreaterThan(0);
    expect([...new Set(discovery)]).toEqual(['http://127.0.0.1:49152']);
});

it('keeps a saved verification visible on the collection row and shows the result when details reopen', async () => {
    await account.restore({ machines: [], currentAccount: false });
    const address = 'https://saved-home.test:8443';
    const profile = await upsertServerProfile({ serverUrl: address, source: 'manual' });
    let finishGateway!: () => void;
    const pendingGateway = new Promise<void>(resolve => { finishGateway = resolve; });
    const discovery: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== 'http://127.0.0.1:49152') return account.home.request(input, init);
        discovery.push(url.pathname);
        await pendingGateway;
        return new Response(null, { status: 400 });
    });

    type CertificateView = ReturnType<typeof useHomeClientCertificate>;
    let detail!: CertificateView;
    let row!: CertificateView;
    function Detail() {
        detail = useHomeClientCertificate({ address, mode: 'saved', enabled: true });
        return null;
    }
    function CollectionRow() {
        row = useHomeClientCertificate({ address, mode: 'saved', enabled: true, observeBinding: false });
        return null;
    }
    const layout = (showDetail: boolean, showRow = true) => <HomeClientCertificateSavedSelectionProvider>
        {showRow ? <CollectionRow /> : null}
        {showDetail ? <Detail /> : null}
    </HomeClientCertificateSavedSelectionProvider>;
    const screen = await renderScreen(layout(true));
    let outcome: ReturnType<CertificateView['choose']> | undefined;
    try {
        await act(async () => { outcome = detail.choose(); });
        await vi.waitFor(() => expect(discovery.length).toBeGreaterThan(0));
        await screen.update(layout(false));
        expect(row.phase).toBe('checking');
        expect(row.candidate?.label).toBe('Fixture certificate');
        await act(async () => {
            finishGateway();
            await expect(outcome).resolves.toBe('failed');
        });
        await screen.update(layout(true));
        expect(detail.phase).toBe('idle');
        expect(detail.failure).toEqual({ code: 'http_bad_request' });
        expect(detail.candidate).toBeNull();
        await act(async () => {
            await expect(removeServerProfileUiAction({
                profileId: profile.id, serverUrl: address, thisComputer: 'disconnected',
            })).resolves.toEqual({ kind: 'completed' });
        });
        await screen.update(layout(false, false));
        await upsertServerProfile({ serverUrl: address, source: 'manual' });
        await screen.update(layout(true));
        expect(detail.failure).toBeNull();
    } finally {
        finishGateway();
        await outcome;
    }
});

it('shows the signed-in Home notice the trial certificate reply after foreground reconnect', async () => {
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { serverId } = await account.restore({ machines: [], currentAccount: true });
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const { storage } = await import('@/sync/domains/state/storage');
    const { HomeReachabilityGate } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
    const { bindEndpointConnectivityStateToRealtimeStore } = await import('@/sync/runtime/connectivity/bindManagedConnectionStateToRealtimeStore');
    const address = getServerProfileById(serverId)!.serverUrl;
    nativePicker.savedOrigin = address;
    nativePicker.savedPort = 49153;
    const trialPaths: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.port === '49152') {
            trialPaths.push(url.pathname);
            return new Response(null, { status: 400 });
        }
        // The real applied supervisor also reads this gateway. Its saved route
        // must agree with the simulated foreground lifecycle below.
        if (url.pathname === '/v1/auth/ping' || url.pathname === '/health') {
            return new Response('<html>The SSL certificate error</html>', { status: 400, headers: { 'content-type': 'text/html' } });
        }
        if (url.port === '49153') return account.home.request(new URL(url.pathname + url.search, address), init);
        return account.home.request(input, init);
    });
    await expect(apiSocket.recheckHome()).rejects.toMatchObject({ code: 'client_certificate_rejected' });

    type Publish = Parameters<Parameters<typeof bindEndpointConnectivityStateToRealtimeStore>[0]['subscribe']>[0];
    let publish!: Publish;
    const scope = {};
    const unbind = bindEndpointConnectivityStateToRealtimeStore({ subscribe: listener => {
        publish = listener;
        return () => {};
    } });
    const rejected = {
        phase: 'offline', reason: 'server_unreachable', attempt: 1, nextRetryAt: null, lastConnectedAt: 1,
        lastDisconnectedAt: 2, lastErrorMessage: null, failure: { code: 'client_certificate_rejected', retryable: false },
    } as const;
    function ForegroundHome() {
        return <HomeReachabilityGate variant="line">{null}</HomeReachabilityGate>;
    }
    publish(rejected, scope);
    try {
        const screen = await renderScreen(<ModalProvider><ForegroundHome /></ModalProvider>);
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.rejectedTitle'));
        await screen.pressByTestIdAsync('home-unreachable-certificate');
        await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        nativePicker.beforeChoice = async () => {
            // Reopening the foreground transport gives no new gateway verdict.
            await act(async () => publish({ ...rejected, phase: 'shutting_down', reason: null, failure: undefined }, scope));
            await act(async () => publish({ ...rejected, phase: 'connecting', attempt: 0, reason: null, failure: undefined }, scope));
        };
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await vi.waitFor(() => expect(nativePicker.cancelled).toHaveLength(1));

        expect(trialPaths).toContain('/health');
        expect(nativePicker.committed).toEqual([]);
        await act(async () => publish(rejected, scope));
        expect(storage.getState().endpointReason).toBe('client_certificate_rejected');
        const notice = screen.findHostByTestId('home-unreachable');
        expect(notice).not.toBeNull();
        expect(screen.getTextContent(notice!)).toContain(t('homesJourneys.homeUnreachable'));
        expect(screen.getTextContent(notice!)).not.toContain(t('homesJourneys.certificate.rejectedTitle'));

        await act(async () => publish({
            ...rejected, failure: { code: 'client_certificate_expired', retryable: false },
        }, scope));
        expect(screen.getTextContent(screen.findHostByTestId('home-unreachable')!)).toContain(t('homesJourneys.homeUnreachable'));
        await act(async () => publish(rejected, scope));
        expect(screen.getTextContent(screen.findHostByTestId('home-unreachable')!)).toContain(t('homesJourneys.homeUnreachable'));

        await act(async () => publish({ ...rejected, phase: 'online', reason: null, failure: undefined }, scope));
        expect(screen.findHostByTestId('home-unreachable')).toBeNull();
        await act(async () => publish(rejected, scope));
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.rejectedTitle'));
        await act(async () => publish({ ...rejected, phase: 'connecting', attempt: 0, reason: null, failure: undefined }, {}));
        expect(screen.findHostByTestId('home-unreachable')).toBeNull();
    } finally {
        unbind();
    }
});

it.each(['picker', 'gateway'] as const)('checks a saved Home certificate when the reason changes during the %s', async (phase) => {
    await account.restore({ machines: [], currentAccount: false });
    const address = 'https://saved-trial-reconnect.test';
    const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
    const profile = await adoptHomeProfile({ descriptor: {
        serverUrl: address, canonicalServerUrl: address, homeServerIdentityId: 'srv_saved_trial_reconnect',
    }, source: 'manual' });
    const { useHomeCertificateProblem } = await import('@/components/navigation/connectionStatus/useHomeCertificateProblem');
    const trials: string[] = [];
    nativePicker.trialIds = trials;
    const repaired = vi.fn();
    const reachedGateway = createDeferred<void>();
    const releaseGateway = createDeferred<void>();
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.port !== '49152') return account.home.request(input, init);
        if (url.pathname === '/health' && phase === 'gateway') {
            reachedGateway.resolve();
            await releaseGateway.promise;
        }
        if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: address },
            serverIdentity: { serverIdentityId: 'srv_saved_trial_reconnect' },
        } }));
        return Response.json({ status: 'ok' });
    });
    function SettingsTrial({ reason }: { reason: string | null }) {
        const problem = useHomeCertificateProblem(profile, reason, repaired);
        return problem?.action
            ? <Pressable testID={problem.action.testID} onPress={() => { void problem.action?.onPress(); }} /> : null;
    }
    const renderTrial = (reason: string | null) => <ModalProvider><SettingsTrial reason={reason} /></ModalProvider>;
    const screen = await renderScreen(renderTrial('client_certificate_rejected'));
    try {
        if (phase === 'picker') nativePicker.beforeChoice = () => screen.update(renderTrial(null));
        await screen.pressByTestIdAsync('home-unreachable-certificate');
        await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        if (phase === 'gateway') {
            await reachedGateway.promise;
            await screen.update(renderTrial('client_certificate_expired'));
            await act(async () => { releaseGateway.resolve(); });
        }
        await vi.waitFor(() => expect([...nativePicker.committed, ...nativePicker.cancelled]).toContain(trials[0]));
        expect(nativePicker.committed).toEqual(trials);
        expect(repaired).toHaveBeenCalledOnce();
    } finally {
        releaseGateway.resolve();
        await screen.unmount();
    }
});

it.each(['later choice', 'left page', 'wrong Home'] as const)(
    'limits a saved certificate trial to its admitted Home and lifetime (%s)', async (scenario) => {
        await account.restore({ machines: [], currentAccount: false });
        const address = 'https://saved-trial-home.test';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        const profile = await adoptHomeProfile({ descriptor: {
            serverUrl: address, canonicalServerUrl: address, homeServerIdentityId: 'srv_saved_trial',
        }, source: 'manual' });
        const { useHomeCertificateProblem } = await import('@/components/navigation/connectionStatus/useHomeCertificateProblem');
        let reachedGateway = false;
        const releaseGateway = createDeferred<void>();
        const trials: string[] = [];
        nativePicker.trialIds = trials;
        setRuntimeFetch(async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.port !== '49152' && url.port !== '49154') return account.home.request(input, init);
            if (url.pathname === '/health' && url.port === '49152') {
                reachedGateway = true;
                await releaseGateway.promise;
            }
            if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: address },
                serverIdentity: { serverIdentityId: scenario === 'wrong Home' ? 'srv_wrong_trial' : 'srv_saved_trial' },
            } }));
            return Response.json({ status: 'ok' });
        });
        const repaired = vi.fn();
        function Trial() {
            const problem = useHomeCertificateProblem(profile, 'client_certificate_rejected', repaired);
            return <>
                {problem ? <><Text>{problem.title}</Text><Text>{problem.body}</Text></> : null}
                {problem?.action ? <Pressable testID={problem.action.testID} onPress={() => { void problem.action?.onPress(); }} /> : null}
            </>;
        }
        const screen = await renderScreen(<ModalProvider><Trial /></ModalProvider>);
        async function beginChoice() {
            await screen.pressByTestIdAsync('home-unreachable-certificate');
            await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
            await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        }
        try {
            await beginChoice();
            await vi.waitFor(() => expect(reachedGateway).toBe(true));
            if (scenario === 'later choice') {
                await beginChoice();
                await vi.waitFor(() => expect(nativePicker.committed).toHaveLength(1));
            } else if (scenario === 'left page') {
                await screen.update(<ModalProvider>{null}</ModalProvider>);
            }
            await act(async () => { releaseGateway.resolve(); });
            await vi.waitFor(() => expect([...nativePicker.committed, ...nativePicker.cancelled]).toContain(trials[0]));
            if (scenario === 'wrong Home') {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('errors.homeIdentityMismatch', { home: profile.name })));
            }
            expect(nativePicker.cancelled).toContain(trials[0]);
            expect(nativePicker.committed).toEqual(scenario === 'later choice' ? [trials[1]] : []);
            if (scenario !== 'left page') expect(screen.getTextContent()).not.toContain(t('homesJourneys.certificate.checking'));
            expect(repaired).toHaveBeenCalledTimes(scenario === 'later choice' ? 1 : 0);
        } finally {
            releaseGateway.resolve();
            await screen.unmount();
        }
    },
);

it.each(['line', 'pane'] as const)('keeps Blair’s bare 400 when saved Alex is refused again (%s)', async (variant) => {
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { createServerAccountConnectionProbeHttpResponse } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { reactNativeWebAppState } = await import('@/dev/testkit/mocks/reactNative');
    const { startNativeLoopbackTunnelRuntimeAppStateLifecycle } = await import('@/sync/runtime/nativeLoopbackTunnels/runtime');
    startNativeLoopbackTunnelRuntimeAppStateLifecycle();
    const { storage } = await import('@/sync/domains/state/storage');
    const { HomeReachabilityGate } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
    const action = await import('@/sync/ops/home/executeSavedHomeCertificateChange');
    const execute = vi.spyOn(action, 'executeSavedHomeCertificateChange');
    const address = 'https://provider-settings-account.test';
    const alex = { ...nativePicker.selected.binding, label: 'Alex' };
    nativePicker.savedBinding = alex;
    nativePicker.savedOrigin = address;
    nativePicker.direct = true;
    await account.restore({ machines: [], currentAccount: true });

    const allowAlex = createDeferred<void>();
    const verifySavedEndpoint = createDeferred<void>();
    let alexRequests = 0;
    let reopening = false;
    const trials: string[] = [];
    nativePicker.trialIds = trials;
    const trialPaths: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        const binding = headers.get('x-happier-home-client-certificate-admission');
        if (binding === 'staged-0') {
            trialPaths.push(url.pathname);
            return new Response('<html><title>400 Bad Request</title></html>', { status: 400, headers: { 'content-type': 'text/html' } });
        }
        if (binding === 'saved' && (url.pathname === '/v1/auth/ping' || url.pathname === '/health')) {
            if (reopening) {
                ++alexRequests;
                await allowAlex.promise;
            }
            return new Response('<html>The SSL certificate error</html>', { status: 400, headers: { 'content-type': 'text/html' } });
        }
        return createServerAccountConnectionProbeHttpResponse(url.pathname) ?? account.home.request(input, init);
    });

    await act(async () => {
        await expect(apiSocket.recheckHome()).rejects.toMatchObject({ code: 'client_certificate_rejected' });
    });
    const readEndpointVerdict = () => ({
        status: storage.getState().endpointStatus,
        reason: storage.getState().endpointReason,
    });
    expect(readEndpointVerdict()).toEqual({ status: 'offline', reason: 'client_certificate_rejected' });
    const endpointVerdicts: ReturnType<typeof readEndpointVerdict>[] = [];
    const unsubscribe = storage.subscribe(() => { endpointVerdicts.push(readEndpointVerdict()); }, {
        endpointStatus: true, endpointReason: true,
    });

    let mounts = 0;
    let unmounts = 0;
    function Gate() {
        React.useEffect(() => {
            ++mounts;
            return () => { ++unmounts; };
        }, []);
        return <HomeReachabilityGate variant={variant}>{null}</HomeReachabilityGate>;
    }
    const screen = await renderScreen(<ModalProvider><Gate /></ModalProvider>);
    const refused = t('homesJourneys.certificate.rejectedTitle');
    const generic = t('welcome.homeUnreachableTitle', { home: address });
    expect(screen.getTextContent()).toContain(refused);

    try {
        await screen.pressByTestIdAsync('home-unreachable-certificate');
        await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        expect(mounts).toBe(1);
        expect(unmounts).toBe(0);
        nativePicker.choices.push({ status: 'selected', binding: { ...alex, label: 'Blair' } });
        nativePicker.beforeListening = async binding => {
            if (binding === 'saved') await verifySavedEndpoint.promise;
        };
        nativePicker.beforeChoice = async () => {
            await act(async () => { reactNativeWebAppState.emit('background'); });
            reopening = true;
            await act(async () => { reactNativeWebAppState.emit('active'); });
        };
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await vi.waitFor(() => expect(endpointVerdicts, JSON.stringify(endpointVerdicts)).toContainEqual({
            status: 'offline', reason: 'server_unreachable',
        }));
        verifySavedEndpoint.resolve();
        await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
        // Blair has to reach the gateway while Alex's saved probe is still held.
        await vi.waitFor(() => expect([...trialPaths].sort()).toEqual(['/health', '/v1/features']));
        await expect(execute.mock.results[0]?.value).resolves.toEqual({ code: 'http_bad_request' });
        expect(trials).toHaveLength(1);
        await vi.waitFor(() => expect(nativePicker.cancelled).toEqual(trials));
        await vi.waitFor(() => expect(Boolean(screen.findHostByTestId('home-address-decision.choose-certificate'))).toBe(false));
        expect(nativePicker.committed).toEqual([]);
        expect(screen.getTextContent()).toContain(generic);

        // A fresh answer about Alex arrives only after Blair's trial settles.
        const earlierAlexRequests = alexRequests;
        let reprobe = Promise.resolve();
        await act(async () => {
            reprobe = apiSocket.recheckHome();
            void reprobe.catch(() => {});
        });
        await vi.waitFor(() => expect(alexRequests).toBeGreaterThan(earlierAlexRequests));
        await act(async () => {
            allowAlex.resolve();
            await reprobe.catch(() => {});
        });
        expect(readEndpointVerdict()).toEqual({ status: 'offline', reason: 'client_certificate_rejected' });
        expect(await (await import('@/sync/runtime/homeClientCertificates/runtime')).readHomeClientCertificateBinding(address))
            .toEqual(alex);
        expect({ mounts, unmounts }).toEqual({ mounts: 1, unmounts: 0 });
        const notice = screen.findHostByTestId('home-unreachable');
        expect(notice).not.toBeNull();
        expect(screen.getTextContent(notice!), JSON.stringify(endpointVerdicts)).toContain(generic);
        expect(screen.getTextContent(notice!)).toContain(t('homesJourneys.homeUnreachable'));
        expect(screen.getTextContent(notice!)).not.toContain(refused);

        await screen.pressByTestIdAsync('home-unreachable-retry');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(refused));
        expect(screen.getTextContent()).not.toContain(generic);
    } finally {
        verifySavedEndpoint.resolve();
        allowAlex.resolve();
        await Promise.allSettled(execute.mock.results.map(result => result.value));
        execute.mockRestore();
        unsubscribe();
    }
});

it('offers a client certificate on the address line and shows the chosen one under the address', async () => {
    await account.restore({ machines: [], currentAccount: true });
    const screen = await renderScreen(<DirectHomePathPane initialAddress="https://cert-home.test" onHomeConnected={() => {}} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.certificate.use')).not.toBeNull());
    await screen.pressByTestIdAsync('already-use-happier.certificate.use');
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.certificate.card')).not.toBeNull());
    expect(screen.getTextContent()).toContain('Fixture certificate');
    // The card names the one address the certificate was chosen for.
    expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.forAddress', { address: 'cert-home.test' }));
    // One certificate at a time: the card replaces the phrase that chose it.
    expect(screen.findHostByTestId('already-use-happier.certificate.use')).toBeNull();
});

it('asks for the certificate password on the device and asks again after a wrong one', async () => {
    await account.restore({ machines: [], currentAccount: true });
    nativePicker.choices.push({ status: 'password_required' });
    nativePicker.passwords.push({ status: 'failed', code: 'client_certificate_import_authentication' });
    const screen = await renderScreen(<DirectHomePathPane initialAddress="https://cert-home.test" onHomeConnected={() => {}} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.certificate.use')).not.toBeNull());
    await screen.pressByTestIdAsync('already-use-happier.certificate.use');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.passwordTitle')));
    // Connect waits while the device holds the file.
    expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(true);

    await screen.pressByTestIdAsync('already-use-happier.certificate.password.import');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.wrongPasswordTitle')));
    await screen.pressByTestIdAsync('already-use-happier.certificate.password.import');
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.certificate.card')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(t('homesJourneys.certificate.passwordTitle'));
});

it('turns Connect into Import certificate when the Home asks for one, then carries on once by itself', async () => {
    await account.restore({ machines: [], currentAccount: true });
    const address = 'https://needs-cert.test';
    const discovery: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname !== '127.0.0.1' && url.hostname !== 'needs-cert.test') return account.home.request(input, init);
        discovery.push(url.origin);
        return new Response('{}', { status: 400 });
    });
    const screen = await renderScreen(<DirectHomePathPane initialAddress={address} onHomeConnected={() => {}} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    // An unclear answer names no cause, and keeps the one phrase that may help.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.homeUnreachable')));
    expect(discovery).not.toContain('http://127.0.0.1:49152');

    await screen.pressByTestIdAsync('already-use-happier.certificate.use');
    // The press on Connect carries on through the chosen certificate without a second press.
    await vi.waitFor(() => expect(discovery).toContain('http://127.0.0.1:49152'));
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.certificate.card')).not.toBeNull());
});

it('carries on to the address as it reads after the certificate password, not the one before', async () => {
    await account.restore({ machines: [], currentAccount: true });
    const probes: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.hostname !== '127.0.0.1' && url.hostname !== 'two-homes.test') return account.home.request(input, init);
        probes.push(url.pathname);
        return new Response('{}', { status: 400 });
    });
    const screen = await renderScreen(<DirectHomePathPane initialAddress="https://two-homes.test/a" onHomeConnected={() => {}} onLeave={() => {}} />);
    await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.homeUnreachable')));

    nativePicker.choices.push({ status: 'password_required' });
    await screen.pressByTestIdAsync('already-use-happier.certificate.use');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.passwordTitle')));
    await act(async () => { screen.changeTextByTestId('already-use-happier.home-address', 'https://two-homes.test/b'); });
    probes.length = 0;
    await screen.pressByTestIdAsync('already-use-happier.certificate.password.import');
    await vi.waitFor(() => expect(probes.length).toBeGreaterThan(0));
    expect(probes.every(path => path.startsWith('/b/'))).toBe(true);
});

it('abandons the pending Home when the address changes to another path at the same origin', async () => {
    await account.restore({ machines: [], currentAccount: false });
    const origin = 'https://two-pending-homes.test';
    const first = `${origin}/a`;
    const second = `${origin}/b`;
    let releaseFirst!: () => void;
    const pending = new Promise<void>(resolve => { releaseFirst = resolve; });
    const featureProbes: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== origin) return account.home.request(input, init);
        if (url.pathname.endsWith('/health')) return Response.json({});
        if (!url.pathname.endsWith('/v1/features')) return new Response(null, { status: 404 });
        const isFirst = url.pathname.startsWith('/a/');
        featureProbes.push(url.pathname);
        if (isFirst) await pending;
        return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: isFirst ? first : second },
            serverIdentity: { serverIdentityId: isFirst ? 'srv_pending_a' : 'srv_pending_b' },
        } }));
    });
    const onHomeConnected = vi.fn();
    const screen = await renderScreen(<ModalProvider>
        <DirectHomePathPane initialAddress={first} onHomeConnected={onHomeConnected} onLeave={() => {}} />
    </ModalProvider>);
    const connect = 'already-use-happier.home-connect';
    await vi.waitFor(() => expect(screen.findHostByTestId(connect)?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync(connect);
    await vi.waitFor(() => expect(featureProbes).toContain('/a/v1/features'));
    await act(async () => { screen.changeTextByTestId('already-use-happier.home-address', second); });
    await act(async () => { releaseFirst(); });
    expect(onHomeConnected).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(connect);
    await vi.waitFor(() => expect(onHomeConnected.mock.calls.map(([, address]) => address)).toEqual([second]));
});

it('lets a saved Home without a certificate choose again after an unreachable check', async () => {
    await account.restore({ machines: [], currentAccount: false });
    const address = 'https://unreachable-home.test:8443';
    const home = await upsertServerProfile({ serverUrl: address, source: 'manual' });
    const { HomeDeviceCertificateSection } = await import('@/components/settings/server/sections/HomeDeviceCertificateSection');
    const { HomeAddressCertificateLink } = await import('@/components/homes/add/HomeAddressCertificate');
    const chooseFile = vi.fn(async () => {});
    nativePicker.beforeChoice = chooseFile;
    setRuntimeFetch(async (input, init) => {
        if (new URL(String(input)).origin === 'http://127.0.0.1:49152') throw new TypeError('Home is offline');
        return account.home.request(input, init);
    });

    function FirstCertificateChoice() {
        const certificate = useHomeClientCertificate({ address, mode: 'saved', enabled: true });
        return <HomeAddressCertificateLink testID="first-choice" onPress={certificate.choose} />;
    }
    const screen = await renderScreen(<HomeClientCertificateSavedSelectionProvider>
        <FirstCertificateChoice />
        <HomeDeviceCertificateSection home={home} testID="home-certificate" />
    </HomeClientCertificateSavedSelectionProvider>);
    try {
        expect(screen.findHostByTestId('home-certificate.card')).toBeNull();
        await screen.pressByTestIdAsync('first-choice');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.homeUnreachable')));
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.chooseOtherCertificate'));
        await screen.pressByTestIdAsync('home-certificate.choose-another');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('homesJourneys.homeUnreachable')));
        expect(chooseFile).toHaveBeenCalledTimes(2);
        expect(nativePicker.committed).toEqual([]);
    } finally {
        await screen.unmount();
    }
});

it('says after ten seconds that a silent address does not answer, and still takes its late answer', async () => {
    await account.restore({ machines: [], currentAccount: false });
    try {
        const answer = createDeferred<void>();
        setRuntimeFetch(async (input) => {
            await answer.promise;
            return new URL(String(input)).pathname === '/v1/features'
                ? Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_silent_then_late' } } }))
                : Response.json({ ok: true });
        });
        const connected = vi.fn();
        const screen = await renderScreen(<DirectHomePathPane initialAddress="https://silent-home.example.test" onHomeConnected={connected} onLeave={() => {}} />);
        const connect = 'already-use-happier.home-connect';
        await vi.waitFor(() => expect(screen.findHostByTestId(connect)?.props.accessibilityState?.disabled).toBe(false));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await screen.pressByTestIdAsync(connect);
        await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
        expect(screen.getTextContent()).not.toContain(t('homesJourneys.homeUnreachable'));
        await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
        expect(screen.getTextContent()).toContain(t('homesJourneys.homeUnreachable'));
        expect(connected).not.toHaveBeenCalled();
        await act(async () => { answer.resolve(); });
        vi.useRealTimers();
        await vi.waitFor(() => expect(connected).toHaveBeenCalledOnce());
    } finally {
        vi.useRealTimers();
    }
});
