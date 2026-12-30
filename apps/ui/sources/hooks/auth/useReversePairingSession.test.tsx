import { makeAuthorizedHomeQrResponseForTests } from '@/auth/flows/homeQrTokenResponse.testkit';
import * as React from 'react';
import { randomFillSync } from 'node:crypto';
import { act } from 'react-test-renderer';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    computeHomeQrBindingProofV2,
    deriveHomeQrRendezvousSecretV2,
    type HomeQrInviteV2,
} from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { HomeConnectionDescriptorV1Schema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { resolveHomeEnrollmentPresentation } from '@/auth/pairing/pairingPresentation';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';

installTokenStorageWebPlatformMocks();
await initializeRealAppRuntimeForTests();
const profiles = await import('@/sync/domains/server/serverProfiles');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { buildHomeQrInviteDeepLink, parseHomeQrInviteDeepLink } = await import('@/auth/pairing/pairingUrl');
const { useReversePairingSession } = await import('./useReversePairingSession');

const descriptor = HomeConnectionDescriptorV1Schema.parse({
    v: 1,
    homeServerIdentityId: 'srv_home_known',
    canonicalServerUrl: 'https://known-home.example.test',
    revision: 7,
    endpoints: [{ kind: 'https', url: 'https://known-home.example.test' }],
});
const oversizedDescriptor = HomeConnectionDescriptorV1Schema.parse({
    ...descriptor, revision: descriptor.revision + 1,
    endpoints: [descriptor.endpoints[0], ...Array.from({ length: 15 }, (_, index) => ({
        kind: 'https', url: `https://endpoint-${index}.example.test/${'segment'.repeat(40)}`,
    }))],
});
type HttpRequest = Readonly<{
    origin: string;
    path: string;
    body: Record<string, unknown>;
    token: string | null;
    signal?: AbortSignal | null;
}>;
type HttpReply = (request: HttpRequest) => Promise<Response>;
const homes = createHomeGovernanceHarness();
const requests: HttpRequest[] = [];
const http = {
    features: vi.fn<HttpReply>(),
    register: vi.fn<HttpReply>(),
    poll: vi.fn<HttpReply>(),
};
const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
let localStorage: ReturnType<typeof installLocalStorageMock> | null = null;
let homeDescriptor = descriptor;
let profileId = '';
let features = createRootLayoutFeaturesResponse();
// Release holds after each test, including continuations that deliberately
// survive presentation teardown while the requester adopts an opened approval.
const heldResponses: Array<ReturnType<typeof createDeferred<Response>>> = [];

function json(status: number, body: unknown): Response {
    return Response.json(body, { status });
}

function holdResponse(): ReturnType<typeof createDeferred<Response>> {
    const held = createDeferred<Response>();
    heldResponses.push(held);
    return held;
}

function requestsFor(path: string): HttpRequest[] {
    return requests.filter(request => request.path === path);
}

const request: Parameters<typeof setRuntimeFetch>[0] = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const bearer = new Headers(init?.headers).get('Authorization');
    const observed: HttpRequest = {
        origin: url.origin,
        path: url.pathname,
        body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {},
        token: bearer?.startsWith('Bearer ') ? bearer.slice(7) : null,
        signal: init?.signal,
    };
    requests.push(observed);
    if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return json(200, {});
    let pending: Promise<Response>;
    if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') pending = http.features(observed);
    else if (url.pathname === '/v1/auth/pairing/request') pending = http.register(observed);
    else if (url.pathname === '/v2/auth/account/request') {
        pending = 'pairId' in observed.body ? http.poll(observed) : Promise.resolve(json(200, { state: 'requested' }));
    } else return homes.request(input, init);
    return await waitForNetworkResponseForTests(pending, init?.signal);
};

async function seedHome(connectionDescriptor: HomeConnectionDescriptorV1 = descriptor): Promise<void> {
    homeDescriptor = connectionDescriptor;
    profileId = await homes.addHome({
        name: 'Known Home', serverUrl: connectionDescriptor.canonicalServerUrl,
        serverIdentityId: connectionDescriptor.homeServerIdentityId,
        accountId: null, active: false,
    });
    const profile = await profiles.adoptHomeProfile({
        descriptor: connectionDescriptor, source: 'manual', descriptorAuthority: 'current_connection_observation',
    });
    profileId = profile.id;
    features = createRootLayoutFeaturesResponse();
    features.capabilities.serverIdentity.serverIdentityId = connectionDescriptor.homeServerIdentityId;
    features.capabilities.server.canonicalServerUrl = connectionDescriptor.canonicalServerUrl;
    if (!tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', true)) {
        throw new Error('Expected the bound QR feature fixture');
    }
}

async function mount(beforeAdoption?: (signal: AbortSignal) => Promise<(() => void) | undefined>) {
    return renderHook(() => useReversePairingSession({ enabled: true, targetProfileId: profileId, beforeAdoption }));
}

function readyInvite(hook: Awaited<ReturnType<typeof mount>>): HomeQrInviteV2 {
    const presentation = hook.getCurrent().presentation;
    if (presentation.phase !== 'ready') throw new Error('Expected a ready reverse invite');
    const parsed = parseHomeQrInviteDeepLink(presentation.link, {
        homeServerIdentityId: homeDescriptor.homeServerIdentityId, direction: 'requester_displays',
    });
    if (!parsed) throw new Error('Expected the real link to contain a valid target-bound invite');
    return parsed.invite;
}

function registeredRequesterKey(invite: HomeQrInviteV2): string {
    const registration = requestsFor('/v1/auth/pairing/request').find(({ body }) => body.pairId === invite.pairId)
        ?? requestsFor('/v2/auth/account/request').find(({ body }) => !('pairId' in body));
    const publicKey = registration?.body.publicKey;
    if (typeof publicKey !== 'string') throw new Error('Expected the registered requester key');
    return publicKey;
}

async function authorized(
    invite: HomeQrInviteV2,
    token: string,
    material: Parameters<typeof makeAuthorizedHomeQrResponseForTests>[3] = { type: 'tokenOnly' },
): Promise<Response> {
    return json(200, await makeAuthorizedHomeQrResponseForTests(invite, registeredRequesterKey(invite), token, material));
}

beforeEach(async () => {
    vi.useRealTimers();
    process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = 'reverse_pairing_' + crypto.randomUUID();
    localStorage = installLocalStorageMock();
    await homes.reset();
    requests.length = 0;
    heldResponses.length = 0;
    resetServerFeaturesClientForTests();
    http.features.mockReset().mockImplementation(async () => json(200, { ...features, homeConnectionDescriptor: homeDescriptor }));
    http.register.mockReset().mockImplementation(async () => json(200, { state: 'requested' }));
    const poll = holdResponse();
    http.poll.mockReset().mockImplementation(() => poll.promise);
    setRuntimeFetch(request);
    await seedHome();
});

afterEach(async () => {
    await standardCleanup();
    for (const held of heldResponses) held.resolve(json(410, { error: 'expired' }));
    await flushHookEffects();
    vi.useRealTimers();
    await homes.reset();
    localStorage?.restore();
    localStorage = null;
    if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
    vi.restoreAllMocks();
});

describe('useReversePairingSession', () => {
    it('saves the Home approved through the SSH App question beside a signed-in Home', async () => {
        const { RemoteSshHomeAppSignIn } = await import('@/components/onboarding/checklists/remoteSsh/RemoteSshHomeAppSignIn');
        const otherUrl = 'https://other-home.example.test';
        const otherProfileId = await homes.addHome({
            name: 'Other Home', serverUrl: otherUrl, serverIdentityId: 'srv_other_home', accountId: 'other-account', active: true,
        });
        expect(await TokenStorage.setCredentialsForServerUrl(otherUrl, { serverId: otherProfileId }, { token: 'other-token' })).toBe(true);
        const respond = vi.fn<import('@/components/systemTasks/types').SystemTaskRunner['respond']>().mockResolvedValue(undefined);
        const onProgress = vi.fn();
        const screen = await renderScreen(React.createElement(RemoteSshHomeAppSignIn, {
            taskId: 'remote-setup', descriptor, awaitingInput: true, runner: { respond }, onProgress,
        }));
        await vi.waitFor(() => expect(respond).toHaveBeenCalledOnce());
        const [taskId, answer] = respond.mock.calls[0]!;
        expect(taskId).toBe('remote-setup');
        assert(answer && typeof answer === 'object' && 'link' in answer && typeof answer.link === 'string');
        const code = parseHomeQrInviteDeepLink(answer.link, {
            homeServerIdentityId: descriptor.homeServerIdentityId, direction: 'requester_displays',
        });
        assert(code);
        expect(requestsFor('/v1/auth/pairing/request')).toEqual([expect.objectContaining({ origin: descriptor.canonicalServerUrl })]);
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'setup-account' })))}.signature`;
        heldResponses[0]!.resolve(await authorized(code.invite, token));
        await vi.waitFor(() => expect(onProgress).toHaveBeenLastCalledWith({
            taskId, home: expect.objectContaining({ id: profileId }), pending: false,
        }));
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: profileId })).toEqual({ token });
        expect(await TokenStorage.getCredentialsForServerUrl(otherUrl, { serverId: otherProfileId })).toEqual({ token: 'other-token' });
        await screen.unmount();
    });

    it.each([
        { approval: 'same Account', material: 'dataKey', responseAccountId: 'original-account', phase: 'succeeded' },
        { approval: 'another Account', material: 'dataKey', responseAccountId: 'another-account', phase: 'invalid' },
        { approval: 'same Account', material: 'rotatedContent', responseAccountId: 'original-account', phase: 'succeeded' },
        { approval: 'another Account', material: 'rotatedContent', responseAccountId: 'another-account', phase: 'invalid' },
    ] as const)('only updates rootless encrypted access with approval from the same Account ($approval, $material)', async ({ material, responseAccountId, phase }) => {
        const accountId = 'original-account';
        const key = new Uint8Array(32).fill(17);
        const contentRoot = new Uint8Array(32).fill(81);
        const tokenForAccount = (sub: string, signature: string) =>
            `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub })))}.${signature}`;
        const oldCredentials = {
            token: tokenForAccount(accountId, 'previous'),
            encryption: {
                machineKey: encodeBase64(key),
                publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(key).publicKey),
            },
        };
        const scope = { serverId: profileId };
        expect(await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, scope, oldCredentials)).toBe(true);
        const hook = await renderHook(() => useReversePairingSession({
            enabled: true,
            targetProfileId: profileId,
            repairAccountId: accountId,
        }));
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        const newToken = tokenForAccount(responseAccountId, 'current');
        const recoveryLocator = new Uint8Array(32).fill(29);
        heldResponses[0]!.resolve(await authorized(readyInvite(hook), newToken, material === 'dataKey'
            ? { type: 'dataKey', key, contentRoot } : { type: 'rotatedContent', contentRoot, recoveryLocator }));

        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe(phase));
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, scope)).toEqual(
            phase !== 'succeeded' ? oldCredentials
                : material === 'dataKey'
                    ? { token: newToken, encryption: { ...oldCredentials.encryption, contentRoot: encodeBase64(contentRoot) } }
                    : { token: newToken, rotatedContent: { contentRoot: encodeBase64(contentRoot), recoveryLocator: encodeBase64(recoveryLocator) } },
        );
    });

    it.each([
        { account: 'another-account', accepts: false, phase: 'account_key_kept' },
        { account: 'another-account', accepts: true, phase: 'succeeded' },
        { account: 'original-account', accepts: false, phase: 'succeeded' },
    ])('asks before pairing with $account removes the key saved for this Home (accepts: $accepts)', async ({ account, accepts, phase }) => {
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(accepts);
        const tokenForAccount = (sub: string, signature: string) =>
            `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub })))}.${signature}`;
        const key = new Uint8Array(32).fill(17);
        const saved = { token: tokenForAccount('original-account', 'previous'), encryption: {
            machineKey: encodeBase64(key), publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(key).publicKey) } };
        const scope = { serverId: profileId };
        expect(await TokenStorage.setCredentialsForServerUrl(descriptor.canonicalServerUrl, scope, saved)).toBe(true);
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        const token = tokenForAccount(account, 'current');
        heldResponses[0]!.resolve(await authorized(readyInvite(hook), token));

        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe(phase));
        const sameAccount = account === 'original-account';
        expect(confirm).toHaveBeenCalledTimes(sameAccount ? 0 : 1);
        expect(await TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, scope))
            .toEqual(sameAccount ? { ...saved, token } : accepts ? { token } : saved);
    });

    it('owns and aborts target verification from the beginning of the generation', async () => {
        const pending = holdResponse();
        http.features.mockImplementation(() => pending.promise);
        const hook = await mount();
        await vi.waitFor(() => expect(http.features).toHaveBeenCalledOnce());
        const signal = requestsFor('/v1/features')[0]?.signal;
        expect(signal).toBeInstanceOf(AbortSignal);
        await hook.unmount();
        expect(signal?.aborted).toBe(true);
        expect(requestsFor('/v2/auth/account/request')).toEqual([]);
    });

    it('settles a missing target as its own typed state without acquiring a carrier', async () => {
        const hook = await renderHook(() => useReversePairingSession({ enabled: true, targetProfileId: null }));
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('no_target'));
        expect(requests).toEqual([]);
        await hook.unmount();
    });

    it('shows a retryable Home failure when the requested Home is unreachable', async () => {
        http.features.mockRejectedValue(new TypeError('Failed to fetch'));
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).not.toBe('generating'));
        const outcome = hook.getCurrent().presentation;
        assert(outcome.phase === 'target_failure', 'Expected a requester Home failure');
        expect(outcome.reason).toBe('network');
        expect(resolveHomeEnrollmentPresentation({ kind: 'requester_display', phase: outcome.phase, reason: outcome.reason }))
            .toMatchObject({ primaryTranslationKey: 'welcome.serverUnavailableTitle', recoveryAction: 'retry' });
        expect(requestsFor('/v2/auth/account/request')).toEqual([]);
        expect(requestsFor('/v1/auth/pairing/request')).toEqual([]);
        await hook.unmount();
    });

    it('keeps an unclear gateway reply recoverable for the requested Home', async () => {
        http.features.mockResolvedValue(new Response(null, { status: 400 }));
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).not.toBe('generating'));
        expect(hook.getCurrent().presentation).toMatchObject({
            phase: 'target_failure', reason: 'network', certificateFailure: { code: 'http_bad_request' },
        });
        expect(requestsFor('/v2/auth/account/request')).toEqual([]);

        http.features.mockImplementation(async () => json(200, features));
        await act(async () => { void hook.getCurrent().start(); });
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        expect(hook.getCurrent().presentation).toMatchObject({ descriptor });
        await hook.unmount();
    });

    it('shows a non-retryable Home failure when the requested Home answers with another identity', async () => {
        features.capabilities.serverIdentity.serverIdentityId = 'srv_other_home';
        http.features.mockImplementation(async () => json(200, features));
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).not.toBe('generating'));
        const outcome = hook.getCurrent().presentation;
        assert(outcome.phase === 'target_failure', 'Expected a requester Home failure');
        expect(outcome.reason).toBe('identity_conflict');
        expect(resolveHomeEnrollmentPresentation({ kind: 'requester_display', phase: outcome.phase, reason: outcome.reason }))
            .toMatchObject({ primaryTranslationKey: 'errors.homeAddressMismatchTitle', recoveryAction: 'none' });
        expect(requestsFor('/v2/auth/account/request')).toEqual([]);
        expect(requestsFor('/v1/auth/pairing/request')).toEqual([]);
        await hook.unmount();
    });

    it.each([
        { link: 'claims an address that is not the Home', published: 'https://answers.example.test', phase: 'target_failure' },
        { link: 'names the main address of a Home that answers at another one', published: 'https://claimed.example.test', phase: 'ready' },
    ])('asks only the address the link leads to when the link $link', async ({ published, phase }) => {
        const claimed = 'https://claimed.example.test';
        const answers = 'https://answers.example.test';
        const linked = HomeConnectionDescriptorV1Schema.parse({
            ...descriptor, homeServerIdentityId: 'srv_linked_home', canonicalServerUrl: claimed,
            endpoints: [{ kind: 'https', url: answers }],
        });
        profileId = (await profiles.adoptHomeProfile({ descriptor: linked, source: 'qr', descriptorAuthority: 'advisory' })).id;
        features.capabilities.serverIdentity.serverIdentityId = linked.homeServerIdentityId;
        // Whoever holds the claimed address names it as this Home's own.
        http.features.mockImplementation(async ({ origin }) => {
            const canonicalServerUrl = origin === claimed ? claimed : published;
            return json(200, { ...features,
                capabilities: { ...features.capabilities, server: { ...features.capabilities.server, canonicalServerUrl } },
                homeConnectionDescriptor: { ...linked, canonicalServerUrl, endpoints: [{ kind: 'https', url: canonicalServerUrl }] } });
        });
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe(phase));
        expect(requests.filter(request => request.origin === claimed)).toEqual([]);
        if (phase === 'target_failure') {
            expect(hook.getCurrent().presentation).toMatchObject({ reason: 'address_mismatch' });
            expect(requestsFor('/v2/auth/account/request')).toEqual([]);
        } else {
            homeDescriptor = linked;
            const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'linked-account' })))}.signature`;
            heldResponses[0]!.resolve(await authorized(readyInvite(hook), token));
            await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('succeeded'));
            expect(requests.filter(request => request.token === token).map(({ origin }) => origin)).toContain(answers);
            expect(requests.filter(request => request.origin === claimed && request.token)).toEqual([]);
        }
        await hook.unmount();
    });

    it('displays a requester invite for an explicit fresh profile before Welcome has cached discovery', async () => {
        homeDescriptor = HomeConnectionDescriptorV1Schema.parse({
            ...descriptor,
            homeServerIdentityId: 'srv_fresh_requester_home',
            canonicalServerUrl: 'https://fresh-home.example.test',
            endpoints: [{ kind: 'https', url: 'https://fresh-home.example.test' }],
        });
        const profile = await profiles.upsertServerProfile({ serverUrl: homeDescriptor.canonicalServerUrl, source: 'manual' });
        profileId = profile.id;
        features.capabilities.serverIdentity.serverIdentityId = homeDescriptor.homeServerIdentityId;
        features.capabilities.server.canonicalServerUrl = homeDescriptor.canonicalServerUrl;

        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        const invite = readyInvite(hook);
        expect(invite.expiresAtMs - invite.issuedAtMs).toBe(120_000);
        expect(requestsFor('/v1/features')).toEqual([
            expect.objectContaining({ origin: homeDescriptor.canonicalServerUrl, token: null }),
        ]);
        const requestsToStartPairing = requestsFor('/v2/auth/account/request');
        expect(requestsToStartPairing.length).toBeGreaterThan(0);
        for (const request of requestsToStartPairing) {
            expect(request).toMatchObject({ origin: homeDescriptor.canonicalServerUrl, token: null });
        }
        expect(profiles.getServerProfileById(profileId)?.serverIdentityId).toBeUndefined();
        await hook.unmount();
    });

    it('shows a requester code when only the platform provides secure randomness', async () => {
        // Metro's TweetNaCl browser module has no ambient PRNG on a native
        // runtime without Web Crypto. The platform adapter still has one.
        tweetnacl.setPRNG(() => { throw new Error('no PRNG'); });
        const hook = await mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
            const invite = readyInvite(hook);
            if (invite.direction !== 'requester_displays') throw new Error('Expected a requester-displayed code');
            const publicKey = registeredRequesterKey(invite);
            const registrations = requestsFor('/v2/auth/account/request').filter(request => !('pairId' in request.body));
            expect(registrations).toEqual([
                expect.objectContaining({ body: { publicKey }, token: null }),
            ]);
        } finally {
            await hook.unmount();
            tweetnacl.setPRNG((bytes, length) => { randomFillSync(bytes, 0, length); });
        }
    });

    it('reports an unavailable code when the platform cannot generate it', async () => {
        const platformRandom = await import('@/platform/cryptoRandom');
        vi.spyOn(platformRandom, 'getRandomBytes').mockImplementation(() => { throw new Error('secure randomness unavailable'); });
        const hook = await mount();
        const phase = 'code_generation_failed';
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe(phase));
        expect(resolveHomeEnrollmentPresentation({ kind: 'requester_display', phase }))
            .toMatchObject({ primaryTranslationKey: 'connect.requesterCodeUnavailableBody', recoveryAction: 'none' });
        expect(requestsFor('/v2/auth/account/request')).toEqual([]);
        await hook.unmount();
    });

    it('reports disabled pairing for the exact Home that does not advertise bound QR v2', async () => {
        tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', false);
        const hook = await mount();
        const phase = 'pairing_disabled';
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe(phase));
        const presentation = resolveHomeEnrollmentPresentation({ kind: 'requester_display', phase });
        expect(presentation.primaryTranslationKey).toBe('connect.scanComputerQrUnavailableBody');
        expect(presentation.recoveryAction).toBe('none');
        expect(requestsFor('/v2/auth/account/request')).toEqual([]);
        expect(requestsFor('/v1/auth/pairing/start')).toEqual([]);
        expect(requestsFor('/v1/auth/pairing/request')).toEqual([]);
        await hook.unmount();
    });

    it('displays the requester invite before the authenticated scanner creates the Home pairing row', async () => {
        const pending = holdResponse();
        http.register.mockImplementation(() => pending.promise);
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        readyInvite(hook);
        expect(requestsFor('/v1/auth/pairing/start')).toEqual([]);
        expect(requestsFor('/v2/auth/account/request')).toHaveLength(1);
        expect(requestsFor('/v1/auth/pairing/request')).toHaveLength(1);
        expect(hook.getCurrent().canCancel).toBe(true);
        await hook.unmount();
    });

    it('keeps the registered invite visible and cancellable until trusted approval', async () => {
        const hook = await mount();
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
        const invite = readyInvite(hook);
        expect(hook.getCurrent().canCancel).toBe(true);
        const signal = requestsFor('/v2/auth/account/request')[1]?.signal;
        const lateApproval = await authorized(invite, 'cancelled-home-token');

        await act(async () => hook.getCurrent().cancel());
        expect(signal?.aborted).toBe(true);
        expect(hook.getCurrent().presentation).toEqual({ phase: 'cancelled', descriptor });
        await act(async () => heldResponses[0]!.resolve(lateApproval));
        await expect(TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, {
            serverId: descriptor.homeServerIdentityId,
        })).resolves.toBeNull();
        await hook.unmount();
    });

    it('retains the Home’s refusal of the exact pairing request', async () => {
        const hook = await mount();
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
        await act(async () => heldResponses[0]!.resolve(json(200, { state: 'rejected' })));
        const phase = 'rejected';
        await vi.waitFor(() => expect(hook.getCurrent().presentation).toEqual({ phase, descriptor }));
        expect(resolveHomeEnrollmentPresentation({ kind: 'requester_display', phase }))
            .toMatchObject({ primaryTranslationKey: 'connect.requesterPairingRejectedBody', recoveryAction: 'create_new_qr' });
        await expect(TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .resolves.toBeNull();
        await hook.unmount();
    });

    it('shows recovery guidance when the approving CLI lacks the current content root', async () => {
        const hook = await mount();
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
        await act(async () => heldResponses[0]!.resolve(json(200, { state: 're_link_required' })));
        await vi.waitFor(() => expect(hook.getCurrent().presentation).toEqual({
            phase: 'invalid', descriptor, reason: 're_link_required',
        }));
        const outcome = hook.getCurrent().presentation;
        if (outcome.phase !== 'invalid') throw new Error('Expected the invalid pairing outcome');
        expect(resolveHomeEnrollmentPresentation({ kind: 'requester_display', phase: outcome.phase, failure: outcome.reason }))
            .toMatchObject({ primaryTranslationKey: 'connect.pairingApproverRelinkRequiredBody', recoveryAction: 'create_new_qr' });
        await expect(TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .resolves.toBeNull();
        await hook.unmount();
    });

    it('presents a wrong-format response as unsupported and leaves credentials untouched', async () => {
        const hook = await mount();
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
        const invite = readyInvite(hook);
        const response = await (await authorized(invite, 'unclaimed-home-token')).json();
        await act(async () => heldResponses[0]!.resolve(json(200, { ...response, response: 'AA==' })));
        await vi.waitFor(() => expect(hook.getCurrent().presentation).toEqual({
            phase: 'invalid', descriptor, reason: 'unknown_pairing_envelope',
        }));
        const outcome = hook.getCurrent().presentation;
        if (outcome.phase !== 'invalid') throw new Error('Expected the invalid pairing outcome');
        expect(resolveHomeEnrollmentPresentation({ kind: 'requester_display', phase: outcome.phase, failure: outcome.reason }))
            .toMatchObject({ primaryTranslationKey: 'connect.unsupportedEnrollmentResponseBody', recoveryAction: 'create_new_qr' });
        await expect(TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .resolves.toBeNull();
        await hook.unmount();
    });

    it('uses one exact known HTTPS target through claim, polling, and non-focusing adoption', async () => {
        const hook = await mount();
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
        const invite = readyInvite(hook);
        expect(requestsFor('/v1/auth/pairing/start')).toEqual([]);
        const focused = await profiles.upsertServerProfile({ serverUrl: 'https://another-home.example.test', source: 'manual' });
        await profiles.setActiveServerId(focused.id);
        const focusBefore = profiles.getActiveServerSnapshot();
        await act(async () => heldResponses[0]!.resolve(await authorized(invite, 'known-home-token')));
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('succeeded'));
        const qrSecret = decodeBase64(invite.qrSecretBase64Url, 'base64url');
        if (invite.direction !== 'requester_displays') throw new Error('Expected reverse invite');
        const publicKey = decodeBase64(registeredRequesterKey(invite));
        expect(requestsFor('/v1/auth/pairing/request')[0]).toMatchObject({
            origin: descriptor.canonicalServerUrl, token: null,
            body: {
                pairId: invite.pairId, homeServerIdentityId: descriptor.homeServerIdentityId,
                expiresAtMs: invite.expiresAtMs, publicKey: encodeBase64(publicKey),
                secret: encodeBase64(deriveHomeQrRendezvousSecretV2(qrSecret), 'base64url'),
                bindingProof: computeHomeQrBindingProofV2({
                    direction: invite.direction, qrSecret, pairId: invite.pairId,
                    homeServerIdentityId: descriptor.homeServerIdentityId, requesterPublicKey: publicKey,
                    expiresAtMs: invite.expiresAtMs,
                }),
            },
        });
        expect(requestsFor('/v2/auth/account/request').every(request => request.origin === descriptor.canonicalServerUrl && request.token === null)).toBe(true);
        await expect(TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .resolves.toEqual({ token: 'known-home-token' });
        expect(profiles.getServerProfileById(profileId)?.name).toBe('Known Home');
        expect(profiles.getActiveServerSnapshot()).toEqual(focusBefore);
        expect(hook.getCurrent().presentation).toEqual({ phase: 'succeeded', descriptor, profileId });
        await hook.unmount();
    });

    it('captures the settled Approved presentation before writing the Home credential', async () => {
        let captureApproved: () => void = () => {};
        const painted = new Promise<undefined>(resolve => { captureApproved = () => resolve(undefined); });
        const hook = await mount(() => painted);
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
        const invite = readyInvite(hook);
        await act(async () => heldResponses[0]!.resolve(await authorized(invite, 'known-home-token')));
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('adding'));
        const readCredentials = () => TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId });
        await expect(readCredentials()).resolves.toBeNull();
        await act(async () => captureApproved());
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('succeeded'));
        await expect(readCredentials()).resolves.toEqual({ token: 'known-home-token' });
        await hook.unmount();
    });

    it('finishes adoption after presentation detaches once trusted approval opens', async () => {
        const adoptionMayProceed = createDeferred<undefined>();
        const hook = await mount(() => adoptionMayProceed.promise);
        const readCredentials = () => TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, {
            serverId: descriptor.homeServerIdentityId,
        });
        try {
            await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
            const invite = readyInvite(hook);
            const signal = requestsFor('/v2/auth/account/request')[1]?.signal;
            await act(async () => heldResponses[0]!.resolve(await authorized(invite, 'immutable-home-token')));
            await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('adding'));
            expect(hook.getCurrent().canCancel).toBe(false);
            await act(async () => hook.getCurrent().cancel());
            expect(hook.getCurrent().presentation.phase).toBe('adding');
            await expect(readCredentials()).resolves.toBeNull();
            await hook.unmount();
            expect(signal?.aborted).toBe(false);
        } finally {
            await act(async () => adoptionMayProceed.resolve(undefined));
        }
        await vi.waitFor(async () => expect(await readCredentials()).toEqual({ token: 'immutable-home-token' }));
        expect(profiles.getServerProfileById(profileId)?.homeConnectionDescriptor).toEqual(descriptor);
    });

    it('keeps an oversized valid invite live as an exact warned link without a QR image', async () => {
        await seedHome(oversizedDescriptor);
        const pending = holdResponse();
        http.register.mockImplementation(() => pending.promise);
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        const invite = readyInvite(hook);
        expect(hook.getCurrent().presentation).toMatchObject({
            phase: 'ready', qrAvailable: false, link: buildHomeQrInviteDeepLink({ invite }), descriptor: oversizedDescriptor,
        });
        expect(hook.getCurrent().canCancel).toBe(true);
        await hook.unmount();
    });

    it('cancels the one pre-claim attempt without allowing it to continue', async () => {
        await seedHome(oversizedDescriptor);
        const pending = holdResponse();
        http.register.mockImplementation(() => pending.promise);
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().canCancel).toBe(true));
        expect(hook.getCurrent().presentation).toMatchObject({ qrAvailable: false });
        const signal = requestsFor('/v1/auth/pairing/request')[0]?.signal;
        await act(async () => hook.getCurrent().cancel());
        expect(signal?.aborted).toBe(true);
        expect(requestsFor('/v1/auth/pairing/start')).toEqual([]);
        expect(requestsFor('/v1/auth/pairing/consume')).toEqual([]);
        expect(hook.getCurrent().presentation).toEqual({ phase: 'cancelled', descriptor: oversizedDescriptor });
        expect(http.poll).not.toHaveBeenCalled();
        await act(async () => pending.resolve(json(200, { state: 'requested' })));
        expect(http.poll).not.toHaveBeenCalled();
        const retry = holdResponse();
        http.register.mockImplementation(() => retry.promise);
        await act(async () => { void hook.getCurrent().start(); });
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('ready'));
        expect(requestsFor('/v1/auth/pairing/request')).toHaveLength(2);
        await hook.unmount();
    });

    it('waits through a missing pre-row response and retries the same bound request after the scanner starts it', async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0);
        http.register.mockResolvedValueOnce(json(404, { error: 'not_found' }));
        const hook = await mount();
        await vi.waitFor(() => expect(http.register).toHaveBeenCalledOnce());
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        expect(requestsFor('/v1/auth/pairing/request')).toHaveLength(2);
        expect(requestsFor('/v1/auth/pairing/request')[1]?.body).toEqual(requestsFor('/v1/auth/pairing/request')[0]?.body);
        expect(requestsFor('/v1/auth/pairing/start')).toEqual([]);
        expect(hook.getCurrent().presentation.phase).toBe('ready');
        expect(http.poll).toHaveBeenCalledOnce();
        expect(hook.getCurrent().canCancel).toBe(true);
        await hook.unmount();
    });

    it('treats a malformed or target-rejected request as terminal instead of retrying', async () => {
        http.register.mockResolvedValueOnce(json(403, { error: 'invalid_target' }));
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('invalid'));
        expect(requestsFor('/v1/auth/pairing/request')).toHaveLength(1);
        expect(http.poll).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('distinguishes the canonical target-qualified adoption partial commit', async () => {
        const { MMKV } = await import('react-native-mmkv');
        const profileStorage: { current: InstanceType<typeof MMKV> | null } = { current: null };
        const getString = MMKV.prototype.getString;
        // The Node fixture has no DOM, so the profile owner uses its native
        // MMKV port even though the credential owner uses the web storage port.
        vi.spyOn(MMKV.prototype, 'getString').mockImplementation(function (this: InstanceType<typeof MMKV>, key) {
            if (key === 'server-state-v1') profileStorage.current = this;
            return getString.call(this, key);
        });
        const hook = await mount();
        await vi.waitFor(() => expect(http.poll).toHaveBeenCalledOnce());
        expect(profileStorage.current).not.toBeNull();
        const invite = readyInvite(hook);
        const storage = localStorage!;
        const credential = { token: 'partial-home-token' };
        const concurrentWinner = { token: 'concurrent-home-token' };
        let ownershipChanged = false;
        // A second storage writer changes descriptor content and credential
        // ownership between the two commits. Conflict detection and rollback stay real.
        storage.setItemMock.mockImplementation((key, value) => {
            storage.store.set(key, value);
            if (value !== JSON.stringify(credential)) return;
            const raw = profileStorage.current?.getString('server-state-v1');
            if (!raw) throw new Error('Expected the persisted Home profile boundary');
            const persisted: unknown = JSON.parse(raw);
            if (!persisted || typeof persisted !== 'object' || !('servers' in persisted)) {
                throw new Error('Expected stored Home profiles');
            }
            const state = persisted as { servers: Record<string, { homeConnectionDescriptor?: HomeConnectionDescriptorV1 }> };
            const profile = state.servers[profileId];
            if (!profile?.homeConnectionDescriptor) throw new Error('Expected the target Home descriptor');
            profile.homeConnectionDescriptor = {
                ...descriptor,
                endpoints: [...descriptor.endpoints, { kind: 'https', url: 'https://conflicting-endpoint.example.test' }],
            };
            profileStorage.current!.set('server-state-v1', JSON.stringify(state));
            storage.store.set(key, JSON.stringify(concurrentWinner));
            ownershipChanged = true;
        });
        await act(async () => heldResponses[0]!.resolve(await authorized(invite, credential.token)));
        await vi.waitFor(() => expect(hook.getCurrent().presentation.phase).toBe('retryable_error'));
        expect(ownershipChanged).toBe(true);
        expect(hook.getCurrent().presentation).toMatchObject({
            phase: 'retryable_error', descriptor,
            partialCommit: {
                canonicalServerUrl: descriptor.canonicalServerUrl,
                serverIdentityId: descriptor.homeServerIdentityId,
                rollbackOutcome: { kind: 'not_applied', reason: 'ownership_changed' },
            },
        });
        await expect(TokenStorage.getCredentialsForServerUrl(descriptor.canonicalServerUrl, { serverId: descriptor.homeServerIdentityId }))
            .resolves.toEqual(concurrentWinner);
        await hook.unmount();
    });
});
