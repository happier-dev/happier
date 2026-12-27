/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// First: its text boundary must be in place before any module below reads the texts.
import { initializeTerminalRouteRuntimeForTests, installTerminalRouteCommonModuleMocks } from '@/__tests__/routes/(app)/terminal/terminalRouteTestHelpers';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { readHomeShownUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { adoptHomeProfile, upsertServerProfile, resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, setActiveServer, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { HomeAuthenticationFlow } from './HomeAuthenticationFlow';
import { HomeRecoveryAuthenticationFlow } from './HomeRecoveryAuthenticationFlow';
import { useExactSavedHomeAuthenticationCatalog } from './useExactSavedHomeAuthenticationCatalog';

const certificateStore = vi.hoisted(() => ({ expiredOrigin: '', repairedOrigin: '' }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: {
    async prepareBinding(origin: string) {
        if (origin === certificateStore.expiredOrigin) return { status: 'failed', code: 'client_certificate_expired' };
        if (origin === certificateStore.repairedOrigin) return { status: 'ready', bindingId: 'replacement' };
        return { status: 'unbound' };
    },
    async startEndpoint() { return { handle: 'replacement', capability: 'replacement', port: 0, direct: true }; },
    async stopEndpoint() {},
    async isEndpointListening() { return true; },
} }));

installTokenStorageWebPlatformMocks();
installTerminalRouteCommonModuleMocks();
await initializeTerminalRouteRuntimeForTests();

let localStorage: ReturnType<typeof installLocalStorageMock>;
beforeEach(() => {
    certificateStore.expiredOrigin = '';
    certificateStore.repairedOrigin = '';
    localStorage = installLocalStorageMock();
    resetServerProfilesRuntimeForTests();
    resetServerFeaturesClientForTests();
});
afterEach(async () => {
    await standardCleanup();
    await resetServerReachabilitySupervisors();
    resetServerFeaturesClientForTests();
    resetServerProfilesRuntimeForTests();
    localStorage.restore();
});

async function createRecoveryHome(entryGate?: Promise<void>, options: Readonly<{ named?: boolean }> = {}) {
    const fixture = createDirectoryHttpFixture();
    const state = {
        transportReady: true, featureReady: true, featureIdentityId: fixture.home.homeServerIdentityId,
        entryReady: true, entryRefusal: null as object | null, requests: [] as URL[],
    };
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        state.requests.push(url);
        if (url.origin !== fixture.home.canonicalServerUrl) return new Response('{}', { status: 404 });
        if (!state.transportReady) throw new TypeError('Network request failed');
        if (url.pathname === '/health') return Response.json({ status: 'ok' });
        if (url.pathname === '/v1/features' && !state.featureReady) return Response.json({ invalid: true });
        if (url.pathname === '/v1/features' && state.featureIdentityId !== fixture.home.homeServerIdentityId) {
            return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: fixture.home.canonicalServerUrl },
                serverIdentity: { serverIdentityId: state.featureIdentityId },
            } }));
        }
        if (url.pathname === '/v1/auth/entry' && !state.entryReady) return Response.json({ v: 999 });
        if (url.pathname === '/v1/auth/entry' && state.entryRefusal) return Response.json(state.entryRefusal);
        if (url.pathname === '/v1/auth/entry') await entryGate;
        if (url.pathname === '/v1/features' || url.pathname === '/v1/auth/entry') return fixture.request(url.origin, url.pathname + url.search, init);
        return new Response('{}', { status: 404 });
    });
    await upsertAndActivateServer({ serverUrl: 'https://focused-other.example.test', scope: 'device' });
    const focused = getActiveServerSnapshot();
    const selected = await adoptHomeProfile({
        descriptor: fixture.home.connectionDescriptor, suggestedName: options.named === false ? undefined : fixture.home.label,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation',
    });
    return { fixture, state, focused, selected };
}

function renderRecovery(profileRef: string) {
    return renderScreen(<InjectedAuthProvider credentials={null}><HomeRecoveryAuthenticationFlow
        profileRef={profileRef} returnTo="/session/session-1"
        onAuthenticated={vi.fn()} onBack={vi.fn()}
    /></InjectedAuthProvider>);
}

describe('HomeRecoveryAuthenticationFlow', () => {
    it('releases the pending recovery when its own Home becomes unavailable and stays gone on return', async () => {
        const launch = startTestLaunchCurtain();
        const entry = createDeferred<void>();
        const { selected, focused } = await createRecoveryHome(entry.promise);
        const { endpointStatus, endpointReason, socketStatus, syncError } = storage.getState();
        publishAppliedActiveServerSnapshot(focused);
        storage.setState({ endpointStatus: 'online', endpointReason: null, socketStatus: 'connected', syncError: null });
        const page = (show: boolean) => <InjectedAuthProvider credentials={null}>
            {show && <HomeRecoveryAuthenticationFlow profileRef={selected.id} returnTo="/" onAuthenticated={vi.fn()} onBack={vi.fn()} />}
            <CurtainProbe />
        </InjectedAuthProvider>;
        const screen = await renderScreen(page(true));
        const curtain = () => screen.root.findByType('CurtainProbe').props.state;
        try {
            expect(screen.findByTestId('home-recovery-authentication-loading-line')).not.toBeNull();
            launch.releaseShell();
            await launch.paint();
            expect(curtain()).toBe('up');

            await act(async () => { storage.setState({ endpointStatus: 'offline' }); });
            expect(readHomeShownUnavailable(focused.serverId)).toBe(true);
            expect(readHomeShownUnavailable(selected.id)).toBe(false);
            await launch.paint();
            expect(curtain()).toBe('up');

            await act(async () => {
                publishAppliedActiveServerSnapshot({ ...focused, serverId: selected.id, serverUrl: selected.serverUrl });
            });
            expect(readHomeShownUnavailable(selected.id)).toBe(true);
            await launch.paint();
            expect(curtain()).toBe('leaving');
            expect(screen.findByTestId('home-recovery-authentication-loading-line')).not.toBeNull();
            await act(async () => { launch.finish(); });

            await screen.update(page(false));
            await act(async () => { storage.setState({ endpointStatus: 'online' }); });
            await screen.update(page(true));
            expect(screen.findByTestId('home-recovery-authentication-loading-line')).not.toBeNull();
            await launch.paint();
            expect(curtain()).toBe('gone');
            entry.resolve();
            await vi.waitFor(() => expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).not.toBeNull());
        } finally {
            entry.resolve();
            await screen.unmount();
            storage.setState({ endpointStatus, endpointReason, socketStatus, syncError });
            publishAppliedActiveServerSnapshot(focused, false);
            launch.dispose();
        }
    });

    it('shows the exact saved Home methods even while another Home is focused', async () => {
        const { selected, fixture, state, focused } = await createRecoveryHome();
        const screen = await renderRecovery(selected.id);
        await vi.waitFor(() => expect(screen.findByTestId('home-auth-key_challenge-login-keyed'),
            `${screen.getTextContent()} ${JSON.stringify(state.requests.map(url => url.href))}`).not.toBeNull());
        const flow = screen.findByType(HomeAuthenticationFlow);
        expect(flow.props.target).toEqual({ kind: 'saved_profile', profileRef: selected.id });
        expect(flow.props.actions).toEqual([expect.objectContaining({
            method: expect.objectContaining({ id: 'key_challenge' }),
            action: { id: 'login', mode: 'keyed' },
        })]);
        expect(flow.props.transport).toEqual({ runtimeOrigin: fixture.home.canonicalServerUrl });
        expect(flow.props.returnTo).toBe('/session/session-1');
        expect(flow.props.homeLabel).toBe('Home B');
        expect(state.requests.filter(url => url.pathname === '/v1/auth/entry').map(url => url.origin))
            .toEqual([fixture.home.canonicalServerUrl]);
        expect(getActiveServerSnapshot()).toEqual(focused);
    });

    it('carries a locally expired certificate through discovery for the exact saved Home', async () => {
        const { fixture, selected, focused, state } = await createRecoveryHome();
        certificateStore.expiredOrigin = fixture.home.canonicalServerUrl;
        const catalog = await renderHook(() => useExactSavedHomeAuthenticationCatalog(selected));

        await vi.waitFor(() => expect(catalog.getCurrent().state).toBe('unavailable'));
        expect(catalog.getCurrent()).toMatchObject({
            transport: null,
            actions: [],
            certificateFailure: {
                failure: { code: 'client_certificate_expired' },
                locked: false,
                repairTarget: { profileId: selected.id, address: fixture.home.canonicalServerUrl },
            },
        });
        expect(state.requests.filter(url => url.origin === fixture.home.canonicalServerUrl
            && ['/v1/auth/entry', '/v1/features'].includes(url.pathname))).toEqual([]);

        certificateStore.repairedOrigin = certificateStore.expiredOrigin;
        certificateStore.expiredOrigin = '';
        await act(async () => { catalog.getCurrent().retry(); });
        await vi.waitFor(() => expect(catalog.getCurrent()).toMatchObject({
            state: 'ready',
            transport: { certificateEndpoint: { origin: fixture.home.canonicalServerUrl } },
        }));
        expect(state.requests.filter(url => url.pathname === '/v1/auth/entry').map(url => url.origin))
            .toEqual([fixture.home.canonicalServerUrl]);
        expect(getActiveServerSnapshot()).toEqual(focused);
    });

    it('offers certificate repair at the saved gateway for a Home with a different canonical address', async () => {
        const { fixture, focused } = await createRecoveryHome();
        const home = fixture.home.connectionDescriptor;
        const gateway = 'https://saved-gateway.example.test';
        const selected = await adoptHomeProfile({
            descriptor: { ...home, revision: home.revision + 1, endpoints: [{ kind: 'https', url: gateway }] },
            source: 'account-directory',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: {
                serverIdentityId: home.homeServerIdentityId, enteredUrl: gateway,
                canonicalServerUrl: home.canonicalServerUrl, useCanonical: false,
            },
        });
        certificateStore.expiredOrigin = gateway;

        const catalog = await renderHook(() => useExactSavedHomeAuthenticationCatalog(selected));

        await vi.waitFor(() => expect(catalog.getCurrent()).toMatchObject({
            state: 'unavailable',
            certificateFailure: {
                failure: { code: 'client_certificate_expired' },
                repairTarget: { profileId: selected.id, address: gateway },
            },
        }));
        expect(getActiveServerSnapshot()).toEqual(focused);
    });

    it('offers certificate repair at the gateway when it refuses the auth-entry request after acquisition', async () => {
        const { fixture, focused } = await createRecoveryHome();
        const home = fixture.home.connectionDescriptor;
        const gateway = 'https://saved-gateway.example.test';
        const selected = await adoptHomeProfile({
            descriptor: { ...home, revision: home.revision + 1, endpoints: [{ kind: 'https', url: gateway }] },
            source: 'account-directory',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: {
                serverIdentityId: home.homeServerIdentityId, enteredUrl: gateway,
                canonicalServerUrl: home.canonicalServerUrl, useCanonical: false,
            },
        });
        certificateStore.repairedOrigin = gateway;

        const refusedAt: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/health' && url.origin === gateway) return Response.json({ status: 'ok' });
            if (url.pathname === '/v1/auth/entry') {
                refusedAt.push(url.origin);
                return new Response('No required SSL certificate was sent', { status: 400, headers: { 'Content-Type': 'text/html' } });
            }
            if (url.pathname === '/v1/features' && url.origin === gateway) {
                return fixture.request(home.canonicalServerUrl, url.pathname, init);
            }
            return new Response('{}', { status: 404 });
        });

        const catalog = await renderHook(() => useExactSavedHomeAuthenticationCatalog(selected));

        await vi.waitFor(() => expect(catalog.getCurrent().state).toBe('unavailable'));
        expect(refusedAt).toEqual([gateway]);
        expect(catalog.getCurrent().certificateFailure).toMatchObject({
            failure: { code: 'client_certificate_rejected' },
            repairTarget: { profileId: selected.id, address: gateway },
        });
        expect(getActiveServerSnapshot()).toEqual(focused);
    });

    it('fails closed when the saved Home has no established identity', async () => {
        const selected = await upsertServerProfile({ serverUrl: 'https://identity-missing.example.test', name: 'Unverified Home' });
        const screen = await renderRecovery(selected.id);
        expect(screen.findByTestId('home-recovery-authentication-target-unavailable')).not.toBeNull();
        expect(screen.findAllByType(HomeAuthenticationFlow)).toHaveLength(0);
        expect(screen.findAllByTestId('home-auth-key_challenge-login-keyed')).toHaveLength(0);
    });

    it('reports the saved Home as incompatible when public features name another Home', async () => {
        const { selected, state, focused } = await createRecoveryHome();
        state.featureIdentityId = 'srv_different_home';
        state.entryRefusal = { v: 1, scope: { kind: 'home' }, state: 'denied', reason: 'entry_not_available', autoRedirect: null };
        const catalog = await renderHook(() => useExactSavedHomeAuthenticationCatalog(selected));

        await vi.waitFor(() => expect(catalog.getCurrent().state).toBe('unavailable'));
        expect(catalog.getCurrent()).toMatchObject({ incompatible: true, actions: [], transport: null });
        expect(catalog.getCurrent().refusal).toBeUndefined();
        expect(getActiveServerSnapshot()).toEqual(focused);
    });

    it('says that another Home answers at a plain-HTTP address, and offers no Retry that cannot help', async () => {
        const serverUrl = 'http://192.0.2.10:3005';
        const signedPaths: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (new Headers(init?.headers).has('Authorization')) signedPaths.push(url.pathname);
            return url.pathname === '/v1/features' ? Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId: 'srv_reinstalled_home' },
            } })) : Response.json({ status: 'ok' });
        });
        const saved = await adoptHomeProfile({ source: 'url', suggestedName: 'Home B',
            descriptor: { serverUrl, canonicalServerUrl: serverUrl, homeServerIdentityId: 'srv_saved_plain_home' } });
        const screen = await renderRecovery(saved.id);
        await vi.waitFor(() => expect(screen.findByTestId('home-recovery-authentication-unavailable')).not.toBeNull());
        const card = screen.findByType(SurfaceStateCard);
        expect(card.props.reason).toBe(t('errors.homeIdentityMismatch', { home: resolveHomeDisplayLabel(saved, saved.id) }));
        expect(card.props.action).toBeUndefined();
        expect(signedPaths).toEqual([]);
    });

    it('offers a way back when a recovery link names a Home absent from this device', async () => {
        const screen = await renderRecovery('missing-profile');
        const card = screen.findByType(SurfaceStateCard);
        expect(card.props.title).toBe(t('teams.join.unknownHomeTitle'));
        expect(card.props.reason).toBe(t('server.notificationAddServerHint'));
        expect(screen.findAllByType(HomeAuthenticationFlow)).toHaveLength(0);
    });

    it('names an incompatible Home and retries its actual authentication entry', async () => {
        const { selected, state, focused } = await createRecoveryHome();
        state.entryReady = false;
        const screen = await renderRecovery(selected.id);
        await vi.waitFor(() => expect(screen.findByTestId('home-recovery-authentication-unavailable')).not.toBeNull());
        const card = screen.findByType(SurfaceStateCard);
        expect(card.props.title).toBe('welcome.serverIncompatibleTitle');
        expect(card.props.reason).toBe(t('welcome.serverIncompatibleBody', { serverUrl: 'Home B' }));
        expect(screen.findAllByType(HomeAuthenticationFlow)).toHaveLength(0);
        state.entryReady = true;
        await screen.pressByTestIdAsync('home-recovery-authentication-unavailable-action');
        await vi.waitFor(() => expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).not.toBeNull());
        expect(getActiveServerSnapshot()).toEqual(focused);
    });

    it.each([
        { state: 'denied', reason: 'entry_not_available', title: t('welcome.homeSignInRefusedTitle'), recovery: t('identityAdministration.providerContactAdmin') },
        { state: 'unavailable', reason: 'authentication_policy_unavailable', title: t('welcome.homeSignInPolicyUnavailableTitle'), recovery: t('identityAdministration.providerContactAdmin') },
        { state: 'update_required', reason: 'client_update_required', title: t('welcome.homeSignInClientUpdateTitle'), recovery: undefined },
    ])('presents $reason from the exact Home without offering Retry', async ({ state, reason, title, recovery }) => {
        const { selected, state: wire } = await createRecoveryHome();
        wire.entryRefusal = { v: 1, scope: { kind: 'home' }, state, reason, autoRedirect: null };
        const screen = await renderRecovery(selected.id);
        await vi.waitFor(() => expect(screen.findByTestId('home-recovery-authentication-unavailable')).not.toBeNull());
        expect(screen.findByType(SurfaceStateCard).props.title).toBe(title);
        expect(screen.findByType(SurfaceStateCard).props.reason).toBe(recovery);
        expect(screen.findByTestId('home-recovery-authentication-unavailable-action')).toBeNull();
        expect(screen.findAllByType(HomeAuthenticationFlow)).toHaveLength(0);
    });

    it('reports an unreachable saved Home and offers Retry without changing focus', async () => {
        const { selected, state, focused } = await createRecoveryHome();
        state.transportReady = false;
        const screen = await renderRecovery(selected.id);
        await vi.waitFor(() => expect(screen.findByTestId('home-recovery-authentication-unavailable')).not.toBeNull());
        expect(screen.findAllByType(HomeAuthenticationFlow)).toHaveLength(0);
        expect(getActiveServerSnapshot()).toEqual(focused);

        state.transportReady = true;
        await screen.pressByTestIdAsync('home-recovery-authentication-unavailable-action');
        await vi.waitFor(() => expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).not.toBeNull());
        expect(getActiveServerSnapshot()).toEqual(focused);
    });

    it('names the unnamed current Home inside the sentence that says it cannot be reached ("connect to this Home")', async () => {
        const { selected, state } = await createRecoveryHome(undefined, { named: false });
        await setActiveServer({ serverId: selected.id, scope: 'device' });
        state.transportReady = false;
        const text = await import('@/text');
        const translate = vi.spyOn(text, 't');
        const screen = await renderRecovery(selected.id);
        await vi.waitFor(() => expect(screen.findByTestId('home-recovery-authentication-unavailable')).not.toBeNull());
        // This file's copy boundary drops parameters, so the sentence is read as the Home name it was given:
        // the sentence form ("this Home"), never the title form that opens a line ("This Home").
        const { resolveHomeDisplayLabel, resolveHomeSentenceLabel } = await import('@/components/settings/server/homeDisplayName');
        expect(resolveHomeSentenceLabel(selected, selected.id)).not.toBe(resolveHomeDisplayLabel(selected, selected.id));
        expect(translate.mock.calls.filter(([key]) => key === 'welcome.serverUnavailableBody').at(-1))
            .toEqual(['welcome.serverUnavailableBody', { serverUrl: resolveHomeSentenceLabel(selected, selected.id) }]);
    });

    it('re-observes the exact saved Home features on Retry and recovers without borrowing focus', async () => {
        const { selected, fixture, state, focused } = await createRecoveryHome();
        state.featureReady = false;
        expect((await getServerFeaturesSnapshot({ serverId: selected.id, force: true })).status).toBe('unsupported');
        const screen = await renderRecovery(selected.id);
        await vi.waitFor(() => expect(screen.findByTestId('home-recovery-authentication-unavailable')).not.toBeNull());
        expect(screen.findAllByType(HomeAuthenticationFlow)).toHaveLength(0);
        const observedBeforeRetry = state.requests.filter(url => url.origin === fixture.home.canonicalServerUrl && url.pathname === '/v1/features').length;
        state.featureReady = true;
        await screen.pressByTestIdAsync('home-recovery-authentication-unavailable-action');
        await vi.waitFor(() => expect(screen.findByTestId('home-auth-key_challenge-login-keyed')).not.toBeNull());
        expect(state.requests.filter(url => url.origin === fixture.home.canonicalServerUrl && url.pathname === '/v1/features').length)
            .toBeGreaterThan(observedBeforeRetry);
        expect(getActiveServerSnapshot()).toEqual(focused);
    });
});
