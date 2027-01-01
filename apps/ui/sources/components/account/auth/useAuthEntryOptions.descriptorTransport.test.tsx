import * as React from 'react';
import { KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM } from '@happier-dev/protocol/auth/keyChallenge';
import { createKeyChallengeIssueFixture } from '@/dev/testkit/fixtures/keyChallengeFixtures';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { WelcomeDecisionPanel } from '@/components/onboarding/preAuth/WelcomeDecisionPanel';
import { adoptHomeProfile, resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot, setActiveServer, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { useServerRetentionPolicy } from '@/hooks/server/useServerRetentionPolicy';
import { t } from '@/text';
import { useAuthEntryOptions } from './useAuthEntryOptions';
import { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { homeConnectionDescriptorFixture } from '@/dev/testkit/fixtures/homeConnectionFixtures';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { resetServerRetentionPolicyClientForTests } from '@/sync/api/capabilities/serverRetentionPolicyClient';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { initializeMobileOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import type { HomeClientCertificateNative } from '@/sync/runtime/homeClientCertificates/types';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios ?? values.default } });
});
const boundary = vi.hoisted(() => ({ fetch: vi.fn() }));
const device = vi.hoisted(() => ({
    policy: null as string | null,
    policyChanged: undefined as (() => void) | undefined,
    granted: false,
    nextEndpoint: 0,
}));
vi.mock('expo-device', async (importOriginal) => ({ ...await importOriginal<typeof import('expo-device')>(), isDevice: true }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readManagedOrganizationPolicy() { return device.policy; },
        async prepareManagedBinding(origin, reference, locked, policy, scope) {
            return device.granted && origin === 'https://managed-welcome.example.test:8443'
                && reference === 'managed-B' && locked && policy === device.policy && scope === 'home' ? { status: 'ready', bindingId: 'managed-B' }
                : { status: 'failed', code: 'client_certificate_unavailable' };
        },
        async prepareBinding() { return { status: 'unbound' }; },
        async readBinding() { return null; },
        async choose() { return { status: 'cancelled' }; },
        async cancel() {},
        async commitTrial() { return { status: 'failed', code: 'client_certificate_unavailable' }; },
        async removeBinding() { return { status: 'removed', previousBindingId: null }; },
        async startEndpoint() { return { handle: `managed-${++device.nextEndpoint}`, capability: 'managed-B', port: 49189 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener(event: string, listener: (...args: never[]) => void) {
            if (event === 'managedOrganizationPolicyChanged') device.policyChanged = listener;
            return { remove() {} };
        },
    } satisfies HomeClientCertificateNative,
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

function signedOut({ children }: React.PropsWithChildren) {
    return <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>;
}
function descriptor(id: string, carrier: 'https' | 'iroh'): HomeConnectionDescriptorV1 {
    return homeConnectionDescriptorFixture({
        v: 1, homeServerIdentityId: id, canonicalServerUrl: 'http://localhost:3010', revision: 1,
        endpoints: carrier === 'https'
            ? [{ kind: 'https', url: `https://${id}.example.test` }]
            : [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
    });
}
function lease(home: HomeConnectionDescriptorV1) {
    return { homeServerIdentityId: home.homeServerIdentityId, homeEndpointId: 'a'.repeat(64),
        leaseId: home.homeServerIdentityId, runtimeOrigin: 'http://127.0.0.1:43123', carrier: 'iroh' as const,
        observedPath: 'relay' as const, startedAtMs: 1 };
}
async function focus(home: HomeConnectionDescriptorV1, descriptorAuthority: 'advisory' | 'current_connection_observation' = 'advisory') {
    const profile = await adoptHomeProfile({ descriptor: home, source: 'qr', descriptorAuthority });
    await setActiveServer({ serverId: profile.id, scope: 'device' });
}
function network(home: HomeConnectionDescriptorV1, origin: string) {
    boundary.fetch.mockImplementation(async (url: unknown) => {
        const target = String(url);
        if (!target.startsWith(origin)) return new Response('', { status: 503 });
        if (target.endsWith('/v1/auth/entry')) return new Response('', { status: 404 });
        if (target.endsWith('/v2/retention-policy')) {
            return Response.json({ version: 2, enabled: true, complete: true,
                domains: [{ id: 'toolOutputs', policy: { mode: 'delete_older_than', days: 30 } }] });
        }
        const request = new URL(target);
        if (request.pathname === '/v1/auth/challenge') {
            const requestedOrigin = request.searchParams.get(KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM);
            if (requestedOrigin !== null && requestedOrigin !== origin) return new Response(null, { status: 400 });
            return Response.json(createKeyChallengeIssueFixture(requestedOrigin ?? home.canonicalServerUrl, home.homeServerIdentityId));
        }
        return new Response(JSON.stringify(target.endsWith('/v1/auth') ? { token: 'signed-in-target-token' }
            : createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: home.canonicalServerUrl },
                serverIdentity: { serverIdentityId: home.homeServerIdentityId },
                auth: { keyChallenge: { v2: true } },
            } })), { status: 200, headers: { 'content-type': 'application/json' } });
    });
}
beforeEach(() => setRuntimeFetch(boundary.fetch));
afterEach(async () => {
    await disposeIrohHomeTunnelRuntime();
    vi.useRealTimers();
    standardCleanup();
    if (device.policy !== null) {
        device.policy = null;
        device.granted = false;
        device.policyChanged?.();
        await initializeMobileOrganizationPolicy();
    }
    resetServerProfilesRuntimeForTests();
    resetServerRetentionPolicyClientForTests();
    boundary.fetch.mockReset();
    resetRuntimeFetch();
});

it.each(['direct address', 'saved descriptor'] as const)('uses the managed grant for Welcome on Retry and launch via %s', async (entry) => {
    const origin = 'https://managed-welcome.example.test:8443';
    device.policy = JSON.stringify({
        schemaVersion: 4,
        organization: 'Harbor',
        home: { url: origin, locked: true, clientCertificate: { reference: 'managed-B', locked: true } },
    });
    device.policyChanged?.();
    await initializeMobileOrganizationPolicy();
    const homeServerIdentityId = 'srv_managed_welcome';
    if (entry === 'saved descriptor') {
        await focus(homeConnectionDescriptorFixture({
            homeServerIdentityId, canonicalServerUrl: origin, endpoints: [{ kind: 'https', url: origin }],
        }), 'current_connection_observation');
        // The managed policy already lists this Home: only an established observation saves its descriptor.
        expect(getActiveServerSnapshot().connectionDescriptorRevision).toBe(1);
    } else {
        await upsertAndActivateServer({ serverUrl: origin, name: 'Harbor' });
    }
    const authenticatedPaths = new Set<string>();
    boundary.fetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
        const target = new URL(String(url));
        if (target.origin !== 'http://127.0.0.1:49189'
            || new Headers(init?.headers).get('x-happier-home-client-certificate-admission') !== 'managed-B') {
            return new Response(null, { status: 400 });
        }
        authenticatedPaths.add(target.pathname);
        if (target.pathname === '/v1/features') {
            return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: origin },
                serverIdentity: { serverIdentityId: homeServerIdentityId },
                auth: { methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }] },
            } }));
        }
        if (target.pathname === '/v2/retention-policy') {
            return Response.json({ version: 2, enabled: true, complete: true,
                domains: [{ id: 'toolOutputs', policy: { mode: 'delete_older_than', days: 30 } }] });
        }
        return new Response(null, { status: 404 });
    });
    function Welcome() {
        return <WelcomeDecisionPanel authEntryOptions={useAuthEntryOptions()}
            onOpenRestore={() => {}} onChangeRelay={() => {}} onConnectHomeDirectly={() => {}} />;
    }
    // Shorter than the case, so a missing request names itself instead of timing the case out.
    const wait = { timeout: 10_000 };
    const screen = await renderScreen(<Welcome />, { wrapper: signedOut });
    const expectDiscovery = () => vi.waitFor(() => {
        expect(authenticatedPaths).toContain('/v1/auth/entry');
        expect(authenticatedPaths).toContain('/v1/features');
    }, wait);
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('welcome-auth-blocked-retry')).not.toBeNull(), wait);
        expect(authenticatedPaths.size).toBe(0);
        device.granted = true;
        await screen.pressByTestIdAsync('welcome-auth-blocked-retry');
        await expectDiscovery();
        await vi.waitFor(() => {
            expect(screen.findHostByTestId('welcome-auth-blocked')).toBeNull();
            expect(authenticatedPaths).toContain('/v2/retention-policy');
        }, wait);
        // Sign-up needs the Home's identity, and a managed Home first learns it here.
        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: getActiveServerSnapshot().serverId }))
            .toMatchObject({ serverIdentityId: homeServerIdentityId, endpointUrl: origin });
    } finally {
        await screen.unmount();
    }
    authenticatedPaths.clear();
    // A launch starts without this process's features answer.
    resetServerFeaturesClientForTests();
    const freshMount = await renderScreen(<Welcome />, { wrapper: signedOut });
    try {
        await expectDiscovery();
        await vi.waitFor(() => expect(freshMount.findHostByTestId('welcome-auth-blocked')).toBeNull(), wait);
    } finally {
        await freshMount.unmount();
    }
});

it.each([true, false])('reads signed-in features only with the Home certificate before a connection exists (granted: %s)', async (granted) => {
    const origin = 'https://managed-welcome.example.test:8443';
    device.policy = JSON.stringify({
        schemaVersion: 4,
        organization: 'Harbor',
        home: { url: origin, locked: true, clientCertificate: { reference: 'managed-B', locked: true } },
    });
    device.granted = granted;
    device.policyChanged?.();
    await initializeMobileOrganizationPolicy();
    resetServerFeaturesClientForTests();
    const home = await upsertAndActivateServer({ serverUrl: origin, name: 'Harbor' });
    await TokenStorage.setCredentialsForServerUrl(origin, { serverId: home.id }, { token: 'first-sign-in' });
    const requests: Array<{ url: string; certificate: string | null }> = [];
    boundary.fetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
        const certificate = new Headers(init?.headers).get('x-happier-home-client-certificate-admission');
        requests.push({ url: String(url), certificate });
        return certificate === 'managed-B' ? Response.json(createRootLayoutFeaturesResponse()) : new Response(null, { status: 400 });
    });
    const snapshot = await getServerFeaturesSnapshot({ force: true });
    if (granted) {
        expect(snapshot.status).toBe('ready');
        expect(requests).toEqual([{ url: 'http://127.0.0.1:49189/v1/features/authenticated', certificate: 'managed-B' }]);
    } else {
        expect(snapshot).toMatchObject({ status: 'error', certificateFailure: { code: 'client_certificate_unavailable' } });
        expect(requests).toEqual([]);
    }
});

it('keeps one Welcome discovery in flight until it can present actions or a failure', async () => {
    resetServerProfilesRuntimeForTests();
    const origin = 'https://welcome-retry.example.test';
    await upsertAndActivateServer({ serverUrl: origin, name: 'Retry Home' });
    const firstFeatures = createDeferred<Response>();
    const featureSignals: Array<AbortSignal | null | undefined> = [];
    boundary.fetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
        if (String(url).endsWith('/v1/auth/entry')) return new Response('', { status: 404 });
        if (String(url).endsWith('/v1/features')) {
            featureSignals.push(init?.signal);
            if (featureSignals.length === 1) return await firstFeatures.promise;
            return Response.json(createRootLayoutFeaturesResponse());
        }
        return new Response('', { status: 404 });
    });
    function Welcome() {
        return <WelcomeDecisionPanel authEntryOptions={useAuthEntryOptions()}
            onOpenRestore={() => {}} onChangeRelay={() => {}} onConnectHomeDirectly={() => {}} />;
    }
    const screen = await renderScreen(<Welcome />, { wrapper: signedOut });
    try {
        await vi.waitFor(() => expect(featureSignals).toHaveLength(1));
        expect(screen.findHostByTestId('welcome-auth-loading')).not.toBeNull();
        expect(screen.findByTestId('welcome-auth-loading-retry')).toBeNull();
        firstFeatures.resolve(Response.json(createRootLayoutFeaturesResponse()));
        await vi.waitFor(() => expect(screen.findHostByTestId('welcome-auth-loading')).toBeNull());
        expect(featureSignals).toHaveLength(1);
    } finally {
        firstFeatures.resolve(new Response('', { status: 503 }));
        await screen.unmount();
    }
});

it.each(['saved-descriptor', 'identity-publication'] as const)('keeps one slow anonymous Home entry observation through %s', async (target) => {
    resetServerProfilesRuntimeForTests();
    const home = descriptor('srv_entry_slow', 'https');
    const origin = 'https://srv_entry_slow.example.test';
    if (target === 'saved-descriptor') await focus(home);
    else await upsertAndActivateServer({ serverUrl: origin, name: 'Slow Home' });
    const initialGeneration = getActiveServerSnapshot().generation;
    const entry = createDeferred<Response>();
    const signals: (AbortSignal | null | undefined)[] = [];
    boundary.fetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
        if (String(url).endsWith('/v1/auth/entry')) {
            signals.push(init?.signal);
            return await new Promise<Response>((resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('Retired', 'AbortError')), { once: true });
                void entry.promise.then(resolve, reject);
            });
        }
        if (String(url).endsWith('/v2/retention-policy')) {
            return Response.json({ version: 2, enabled: true, complete: true,
                domains: [{ id: 'toolOutputs', policy: { mode: 'delete_older_than', days: 30 } }] });
        }
        return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: target === 'saved-descriptor' ? home.canonicalServerUrl : origin },
            serverIdentity: { serverIdentityId: home.homeServerIdentityId },
            auth: { keyChallenge: { v2: true } },
        } }));
    });
    vi.useFakeTimers();
    const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
    await flushHookEffects({ cycles: 3, turns: 4 });
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });
    await flushHookEffects({ cycles: 3, turns: 4 });
    if (target === 'identity-publication') expect(getActiveServerSnapshot().generation).toBeGreaterThan(initialGeneration);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    entry.resolve(new Response('', { status: 404 }));
    await flushHookEffects({ cycles: 3, turns: 4 });
    expect(hook.getCurrent().serverAvailability).toBe('ready');
    expect(hook.getCurrent().authEntryUnavailable).toBe(false);
    expect(hook.getCurrent().retentionDisclosure).toEqual({
        kind: 'summary', summary: expect.stringContaining('tool outputs after 30 days'),
    });
    const policyCalls = boundary.fetch.mock.calls.filter(([url]) => String(url).endsWith('/v2/retention-policy'));
    expect(policyCalls.map(([url]) => String(url))).toEqual([`${origin}/v2/retention-policy`]);
    expect(policyCalls[0]?.[1]?.credentials ?? 'same-origin').toBe('same-origin');
    await hook.unmount();
});

it('uses the descriptor carrier for exact Home discovery and the actual sign-in request', async () => {
    resetServerProfilesRuntimeForTests();
    const home = descriptor('srv_entry_https', 'https');
    const origin = 'https://srv_entry_https.example.test';
    network(home, origin);
    await focus(home);
    const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
    await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('ready'));
    expect(hook.getCurrent().homeTransport).toMatchObject({ runtimeOrigin: origin });
    expect(hook.getCurrent().observedHomeServerIdentityId).toBe(home.homeServerIdentityId);
    await flushHookEffects();
    expect(hook.getCurrent().retentionDisclosure).toMatchObject({ kind: 'summary' });
    expect(await authGetTokenAtEndpoint({
        endpointUrl: home.canonicalServerUrl, serverIdentityId: home.homeServerIdentityId,
        secret: new Uint8Array(32).fill(3),
        ...hook.getCurrent().homeTransport,
        runtimeOrigin: hook.getCurrent().homeTransport?.runtimeOrigin ?? undefined,
    })).toMatchObject({ token: 'signed-in-target-token' });
    expect(boundary.fetch.mock.calls.map(([url]) => String(url))).toEqual(expect.arrayContaining([
        `${origin}/v1/features`, `${origin}/v1/auth/entry`, `${origin}/v1/auth`, `${origin}/v2/retention-policy`,
    ]));
    const challenge = boundary.fetch.mock.calls
        .map(([url]) => new URL(String(url)))
        .find(url => url.pathname === '/v1/auth/challenge');
    expect(challenge?.origin).toBe(origin);
    expect(challenge?.searchParams.get(KEY_CHALLENGE_REQUESTED_AUDIENCE_ORIGIN_QUERY_PARAM)).toBe(origin);
    const [, policyRequest] = boundary.fetch.mock.calls.find(([url]) => String(url) === `${origin}/v2/retention-policy`) ?? [];
    expect(policyRequest?.credentials ?? 'same-origin').toBe('same-origin');
    expect(boundary.fetch.mock.calls.some(([url]) => String(url).startsWith(home.canonicalServerUrl))).toBe(false);
    await hook.unmount();
});

it.each([
    { known: 'a link', endpoints: ['answers'], shown: 'https://answers.example.test' },
    { known: 'a link that lists its claimed address first', endpoints: ['claimed', 'direct'], shown: null },
    { known: 'a link reached directly', endpoints: ['direct'], shown: null },
    { known: 'its own connection', established: true, endpoints: ['answers'], shown: 'https://claimed.example.test' },
])('shows the address Welcome signs in at for a Home known from $known', async ({ endpoints, established, shown }) => {
    const claimed = 'https://claimed.example.test';
    resetServerProfilesRuntimeForTests();
    const home = homeConnectionDescriptorFixture({
        homeServerIdentityId: 'srv_shown_address', canonicalServerUrl: claimed,
        endpoints: endpoints.map(endpoint => endpoint === 'direct' ? { kind: 'iroh' as const, endpointId: 'a'.repeat(64) }
            : { kind: 'https' as const, url: `https://${endpoint}.example.test` }),
    });
    const answering = endpoints.includes('direct') ? 'http://127.0.0.1:43123' : 'https://answers.example.test';
    getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel: async () => lease(home), releaseHomeTunnel: async () => {} } });
    network(home, answering);
    const answer = boundary.fetch.getMockImplementation()!;
    // The claimed address is a real Home, only not this one.
    boundary.fetch.mockImplementation(async (url: unknown, init?: RequestInit) => String(url).startsWith(`${claimed}/`)
        ? Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_somebody_else' } } }))
        : await answer(url, init));
    await focus(home, established ? 'current_connection_observation' : 'advisory');
    const seen = new Set<string>();
    let options: ReturnType<typeof useAuthEntryOptions> | undefined;
    function Welcome() {
        options = useAuthEntryOptions();
        return <WelcomeDecisionPanel authEntryOptions={options}
            onOpenRestore={() => {}} onChangeRelay={() => {}} onConnectHomeDirectly={() => {}} />;
    }
    const screen = await renderScreen(<Welcome />, { wrapper: signedOut });
    seen.add(screen.getTextContent());
    await vi.waitFor(() => {
        seen.add(screen.getTextContent());
        expect(options?.homeTransport?.runtimeOrigin).toBe(answering);
    });
    // Without an address to show, the Home is "This Home" (WelcomeDecisionPanel's own test), and the page says what
    // the link claims, as a claim and nowhere else.
    const claim = t('terminal.linkAddressUnchecked', { address: claimed });
    if (shown) expect(screen.getTextContent()).toContain(shown);
    else expect(screen.findByTestId('welcome-trust')?.props.children).toBe(claim);
    if (!established) expect([...seen, screen.getTextContent()].join().replaceAll(claim, '')).not.toContain(claimed);
    await screen.unmount();
});

it('refuses Home authentication actions when HTTPS discovery observes a different descriptor identity', async () => {
    resetServerProfilesRuntimeForTests();
    const home = descriptor('srv_entry_identity', 'https');
    network({ ...home, homeServerIdentityId: 'srv_other_home' }, 'https://srv_entry_identity.example.test');
    await focus(home);
    const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
    await vi.waitFor(() => expect(hook.getCurrent().serverAvailability).toBe('incompatible'));
    expect(hook.getCurrent().showAuthActions).toBe(false);
    expect(hook.getCurrent().incompatibleCause).toBe('enrollment_identity_mismatch');
    expect(hook.getCurrent().homeTransport).toBeUndefined();
    await hook.unmount();
});

it('releases the retained enrollment carrier when Home focus changes and on unmount', async () => {
    resetServerProfilesRuntimeForTests();
    const first = descriptor('srv_entry_iroh_first', 'iroh');
    const second = { ...descriptor('srv_entry_iroh_second', 'iroh'), canonicalServerUrl: 'http://localhost:3011' };
    const releaseFirst = vi.fn(async () => {});
    const releaseSecond = vi.fn(async () => {});
    // Only the native lifecycle SDK is replaced; the supervisor verifies features and health.
    getIrohHomeTunnelRuntime({ native: {
        ensureHomeTunnel: async (input) => input.homeServerIdentityId === first.homeServerIdentityId ? lease(first) : lease(second),
        releaseHomeTunnel: async (leaseId) => {
            if (leaseId === first.homeServerIdentityId) await releaseFirst();
            else if (leaseId === second.homeServerIdentityId) await releaseSecond();
        },
    } });
    network(first, 'http://127.0.0.1:43123');
    await focus(first);
    const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
    await vi.waitFor(() => expect(hook.getCurrent().homeTransport).toMatchObject({ runtimeOrigin: 'http://127.0.0.1:43123' }));
    network(second, 'http://127.0.0.1:43123');
    await act(async () => { await focus(second); });
    await vi.waitFor(() => expect(releaseFirst).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(hook.getCurrent().observedHomeServerIdentityId).toBe(second.homeServerIdentityId));
    await hook.unmount();
    await vi.waitFor(() => expect(releaseSecond).toHaveBeenCalledOnce());
});

it('releases an enrollment carrier whose acquisition finishes after the auth entry unmounts', async () => {
    resetServerProfilesRuntimeForTests();
    const home = descriptor('srv_entry_obsolete', 'iroh');
    const release = vi.fn(async () => {});
    const acquired = createDeferred<ReturnType<typeof lease>>();
    const acquire = vi.fn(async () => acquired.promise);
    getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel: acquire, releaseHomeTunnel: release } });
    network(home, 'http://127.0.0.1:43123');
    await focus(home);
    const hook = await renderHook(() => useAuthEntryOptions(), { wrapper: signedOut });
    await vi.waitFor(() => expect(acquire).toHaveBeenCalled());
    await hook.unmount();
    await act(async () => { acquired.resolve(lease(home)); });
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(boundary.fetch.mock.calls.some(([url]) => String(url).endsWith('/v1/auth/entry'))).toBe(false);
    expect(boundary.fetch.mock.calls.some(([url]) => String(url).endsWith('/v1/auth'))).toBe(false);
});

function legacyRetentionFeatures(home: HomeConnectionDescriptorV1) {
    const keep = { mode: 'keep_forever' } as const;
    return createRootLayoutFeaturesResponse({ capabilities: {
        server: { canonicalServerUrl: home.canonicalServerUrl, retention: {
            policyVersion: 1, enabled: true, sessions: keep, accountChanges: keep, usageEvents: keep,
            voiceSessionLeases: keep, userFeedItems: keep, publicShareAccessLogs: keep, terminalAuthRequests: keep,
            accountAuthRequests: keep, authPairingSessions: keep, repeatKeys: keep, globalLocks: keep,
            automationRuns: keep, automationRunEvents: keep,
        } },
        serverIdentity: { serverIdentityId: home.homeServerIdentityId },
    } });
}

it.each([200, 404])('reads another saved Home’s retention anonymously and holds its carrier through the body (HTTP %i)', async (status) => {
    const home = { ...descriptor('srv_retention_background', 'iroh'), canonicalServerUrl: 'https://linked-retention.example.test' };
    const other = await adoptHomeProfile({ descriptor: home, source: 'qr' });
    await upsertAndActivateServer({ serverUrl: 'https://focused-retention.example.test', name: 'Focused Home' });
    const focused = getActiveServerSnapshot().serverId;
    await TokenStorage.setCredentialsForServerUrl(other.serverUrl, { serverId: other.id }, { token: 'background-home-account-token' });
    const origin = 'http://127.0.0.1:43123';
    const release = vi.fn(async () => {});
    getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel: async () => lease(home), releaseHomeTunnel: release } });
    network(home, origin);
    const fetchDefault = boundary.fetch.getMockImplementation()!;
    const body = createDeferred<void>();
    function deferredJson(payload: unknown): Response {
        const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
                await body.promise;
                controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)));
                controller.close();
            },
        });
        return new Response(stream, { headers: { 'content-type': 'application/json' } });
    }
    const legacyRequested = vi.fn();
    let legacyFeaturesEndpointChecked = false;
    const reads: { url: string; authorization: string | null }[] = [];
    boundary.fetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
        if (!String(url).endsWith('/v2/retention-policy')) {
            if (String(url).endsWith('/health')) return Response.json({ ok: true });
            if (String(url) === origin + '/v1/features/authenticated' && reads.length > 0) {
                legacyFeaturesEndpointChecked = true;
                return new Response(null, { status: 404 });
            }
            if (String(url) === origin + '/v1/features' && legacyFeaturesEndpointChecked) {
                legacyRequested(new Headers(init?.headers).get('authorization'));
                return deferredJson(legacyRetentionFeatures(home));
            }
            return fetchDefault(url, init);
        }
        reads.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization') });
        if (String(url) !== origin + '/v2/retention-policy') return new Response(null, { status: 503 });
        if (status === 404) return new Response(null, { status });
        return deferredJson({
            version: 2, enabled: true, complete: true,
            domains: [{ id: 'toolOutputs', policy: { mode: 'delete_older_than', days: 30 } }],
        });
    });
    const hook = await renderHook(() => useServerRetentionPolicy(other.id));
    try {
        await vi.waitFor(() => expect(reads).toEqual([{ url: origin + '/v2/retention-policy', authorization: null }]));
        if (status === 404) await vi.waitFor(() => expect(legacyRequested).toHaveBeenCalledExactlyOnceWith(null));
        expect(hook.getCurrent().status).toBe('loading');
        expect(release).not.toHaveBeenCalled();
        await act(async () => { body.resolve(); });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
            status: 'ready',
            policy: status === 404 ? { enabled: true, completeness: 'legacy_partial' }
                : { completeness: 'complete', domains: [{ id: 'toolOutputs', policy: { mode: 'delete_older_than', days: 30 } }] },
        }));
        await vi.waitFor(() => expect(release).toHaveBeenCalledExactlyOnceWith(home.homeServerIdentityId));
        expect(getActiveServerSnapshot().serverId).toBe(focused);
    } finally {
        body.resolve();
        await hook.unmount();
    }
});

it.each([200, 404])('reads retention at the chosen alternate HTTPS address (HTTP %i)', async (status) => {
    const home = { ...descriptor('srv_retention_kept', 'iroh'), canonicalServerUrl: 'https://canonical-retention.example.test' };
    const kept = 'https://kept-retention.example.test';
    const other = await adoptHomeProfile({
        descriptor: home,
        source: 'url',
        descriptorAuthority: 'current_connection_observation',
        addressSelection: { serverIdentityId: home.homeServerIdentityId, enteredUrl: kept, canonicalServerUrl: home.canonicalServerUrl, useCanonical: false },
    });
    await upsertAndActivateServer({ serverUrl: 'https://focused-retention.example.test', name: 'Focused Home' });
    await TokenStorage.setCredentialsForServerUrl(other.serverUrl, { serverId: other.id }, { token: 'kept-home-account-token' });
    const acquire = vi.fn(async () => lease(home));
    getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel: acquire, releaseHomeTunnel: async () => {} } });
    const reads: { url: string; authorization: string | null }[] = [];
    boundary.fetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
        const target = new URL(String(url));
        if (target.origin !== kept) return new Response(null, { status: 503 });
        if (target.pathname === '/v2/retention-policy') {
            reads.push({ url: target.href, authorization: new Headers(init?.headers).get('authorization') });
            return status === 404 ? new Response(null, { status }) : Response.json({ version: 2, enabled: true, complete: true, domains: [] });
        }
        if (target.pathname === '/v1/features/authenticated') return new Response(null, { status: 404 });
        if (target.pathname === '/v1/features') {
            reads.push({ url: target.href, authorization: new Headers(init?.headers).get('authorization') });
            return Response.json(legacyRetentionFeatures(home));
        }
        return Response.json({ ok: true });
    });
    const hook = await renderHook(() => useServerRetentionPolicy(other.id));
    try {
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
            status: 'ready', policy: { enabled: true, completeness: status === 404 ? 'legacy_partial' : 'complete' },
        }));
        expect(reads.filter(({ url }) => url.endsWith('/v2/retention-policy')))
            .toEqual([{ url: kept + '/v2/retention-policy', authorization: null }]);
        expect(reads).toContainEqual({ url: kept + '/v1/features', authorization: null });
        expect(acquire).not.toHaveBeenCalled();
    } finally {
        await hook.unmount();
    }
});
