import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { encodeBase64 } from '@/encryption/base64';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { adoptHomeProfile, resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { HappyError } from '@/utils/errors/errors';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { createAuthenticationFailure, HOME_IDENTITY_MISMATCH_AUTH_CODE, isSignInRenewalRefusal } from './authenticationFailure';
import type { AuthGetTokenAtEndpointParams } from './getToken';
import { Modal } from '@/modal';
import { t } from '@/text';

installTokenStorageWebPlatformMocks();

const runtimeFetchMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
        runtimeFetch: (...args: unknown[]) => runtimeFetchMock(...args),
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});
// The address-trust decision asks the person; their answer is the boundary.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The modal testkit's own spy; re-armed per test because `vi.restoreAllMocks()` resets every vi.fn.
const confirmBoundary = vi.mocked(Modal.confirm);

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function keyChallengeV2Capabilities(serverIdentityId: string) {
    return {
        auth: {
            methods: [],
            keyChallenge: { v2: true },
            signup: { methods: [] },
            login: { methods: [], requiredProviders: [] },
            recovery: { providerReset: { providers: [] } },
            ui: { autoRedirect: { enabled: false, providerId: null } },
            providers: {},
            misconfig: [],
        },
        serverIdentity: { serverIdentityId },
    };
}

let restoreStorage: () => void;
let restoreLocks: () => void;
let focusedSnapshot: ReturnType<typeof getActiveServerSnapshot>;
beforeEach(async () => {
    restoreStorage = installLocalStorageMock().restore;
    restoreLocks = installWebLockManagerMock().restore;
    runtimeFetchMock.mockResolvedValue(jsonResponse({}, 404));
    confirmBoundary.mockReset();
    confirmBoundary.mockResolvedValue(false);
    resetServerProfilesRuntimeForTests();
    await upsertAndActivateServer({ serverUrl: 'https://focused.example.test', scope: 'device' });
    focusedSnapshot = getActiveServerSnapshot();
    runtimeFetchMock.mockClear();
});
afterEach(() => {
    vi.useRealTimers();
    runtimeFetchMock.mockReset();
    vi.restoreAllMocks();
    restoreLocks();
    restoreStorage();
});

describe('explicit endpoint authentication foundations', () => {
    it('waits for a slow endpoint observation before asking for a challenge', async () => {
        const { authGetTokenAtEndpoint } = await import('./getToken');
        vi.useFakeTimers();
        const paths: string[] = [];
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            paths.push(new URL(url).pathname);
            if (url.endsWith('/v1/features')) {
                await new Promise<void>((resolve) => setTimeout(resolve, 1_500));
                return jsonResponse(createRootLayoutFeaturesResponse({ capabilities: keyChallengeV2Capabilities('srv_slow_home') }));
            }
            if (url.endsWith('/v1/auth/challenge')) return jsonResponse({
                challengeId: 'slow-challenge', nonce: 'nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: 'https://slow.example.test', serverIdentityId: 'srv_slow_home' },
            });
            if (url.endsWith('/v1/auth')) return jsonResponse({ token: 'slow-home-token' });
            throw new Error(`Unexpected request: ${url}`);
        });
        let settled = false;
        const result = authGetTokenAtEndpoint({
            endpointUrl: 'https://slow.example.test', serverIdentityId: 'srv_slow_home',
            secret: new Uint8Array(32).fill(7),
        }).then((credentials) => { settled = true; return credentials; }, (error: unknown) => {
            settled = true;
            return error;
        });
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(800);
        expect(settled).toBe(false);
        expect(paths).toEqual(['/v1/features']);
        await vi.advanceTimersByTimeAsync(700);
        await expect(result).resolves.toEqual({ token: 'slow-home-token' });
        expect(paths).toEqual(['/v1/features', '/v1/auth/challenge', '/v1/auth']);
        const authInit = runtimeFetchMock.mock.calls.find(([input]) => String(input).endsWith('/v1/auth'))?.[1] as RequestInit;
        const authBody = JSON.parse(String(authInit.body)) as Record<string, unknown>;
        expect(authBody).toHaveProperty('challengeId', 'slow-challenge');
        expect(authBody).not.toHaveProperty('challenge');
    });

    it.each([
        { refusal: 'Invalid signature', shouldRetry: true },
        { refusal: 'account-disabled', shouldRetry: false },
    ])('handles $refusal from a native response that cannot be cloned', async ({ refusal, shouldRetry }) => {
        const { authGetTokenAtEndpoint } = await import('./getToken');
        const issued: string[] = [];
        const proofs: Array<{ proofSuite?: string; challengeId: string; signature: string }> = [];
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return jsonResponse(createRootLayoutFeaturesResponse({
                capabilities: keyChallengeV2Capabilities('srv_pq_home'),
            }));
            if (path === '/v1/auth/challenge') {
                const challengeId = `pq-challenge-${issued.length}`;
                issued.push(challengeId);
                return jsonResponse({ challengeId, nonce: 'nonce', issuedAt: new Date().toISOString(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: 'https://pq.example.test', serverIdentityId: 'srv_pq_home' } });
            }
            if (path === '/v1/auth') {
                const proof = JSON.parse(String(init?.body)) as (typeof proofs)[number];
                proofs.push(proof);
                if (proof.proofSuite !== 'ml-dsa-65') return jsonResponse({ token: 'bootstrap-token' });
                const response = jsonResponse({ error: refusal }, 401);
                vi.spyOn(response, 'clone').mockImplementation(() => { throw new Error('Not implemented'); });
                return response;
            }
            throw new Error(`Unexpected authentication request: ${path}`);
        });
        const credentials = authGetTokenAtEndpoint({
            endpointUrl: 'https://pq.example.test', serverIdentityId: 'srv_pq_home',
            secret: new Uint8Array(32).fill(54), proofSuite: 'discover',
        });
        const initial = { proofSuite: 'ml-dsa-65', challengeId: 'pq-challenge-0', signature: expect.stringMatching(/^.{4412}$/) };
        if (shouldRetry) {
            await expect(credentials).resolves.toEqual({ token: 'bootstrap-token' });
            expect(proofs).toMatchObject([initial, { proofSuite: 'ed25519', challengeId: 'pq-challenge-1', contentPublicKeySig: expect.any(String) }]);
            expect(proofs[0]).not.toHaveProperty('contentPublicKeySig');
        } else {
            await expect(credentials).rejects.toMatchObject({ kind: 'auth', status: 401, code: refusal });
            expect(proofs).toMatchObject([initial]);
        }
    });

    it.each([
        { flow: 'upgrades a known Account enrolled between the two proofs', expectedAccountId: 'account-a',
            refusals: ['Invalid signature', 'Invalid signature', null], suites: ['ml-dsa-65', 'ed25519', 'ml-dsa-65'] },
        { flow: 'stops a known Account after the third refused proof', expectedAccountId: 'account-a',
            refusals: ['Invalid signature', 'Invalid signature', 'Invalid signature'], suites: ['ml-dsa-65', 'ed25519', 'ml-dsa-65'] },
        { flow: 'stops a known Account at another refusal', expectedAccountId: 'account-a',
            refusals: ['Invalid signature', 'Invalid token'], suites: ['ml-dsa-65', 'ed25519'] },
        { flow: 'stops at the 401 of a gateway', expectedAccountId: 'account-a',
            refusals: ['Invalid signature', 'gateway'], suites: ['ml-dsa-65', 'ed25519'] },
        { flow: 'stops a wrong typed key after two proofs', expectedAccountId: undefined,
            refusals: ['Invalid signature', 'Invalid signature'], suites: ['ml-dsa-65', 'ed25519'] },
    ])('$flow', async ({ expectedAccountId, refusals, suites }) => {
        const { authGetTokenAtEndpoint } = await import('./getToken');
        const proofs: string[] = [];
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return jsonResponse(
                createRootLayoutFeaturesResponse({ capabilities: keyChallengeV2Capabilities('srv_race') }),
            );
            if (path === '/v1/auth/challenge') return jsonResponse({
                challengeId: `race-challenge-${proofs.length}`, nonce: 'nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: 'https://race.example.test', serverIdentityId: 'srv_race' },
            });
            if (path === '/v1/auth') {
                const { proofSuite } = JSON.parse(String(init?.body)) as { proofSuite: string };
                const refusal = refusals[proofs.push(proofSuite) - 1];
                if (refusal === undefined) throw new Error(`Unexpected proof ${proofs.length}`);
                return refusal === null ? jsonResponse({ token: 'upgraded-token' }) : jsonResponse({ error: refusal }, 401);
            }
            throw new Error(`Unexpected test request: ${path}`);
        });
        const result = authGetTokenAtEndpoint({
            endpointUrl: 'https://race.example.test', serverIdentityId: 'srv_race',
            secret: new Uint8Array(32).fill(7), requireExistingAccount: true, proofSuite: 'discover',
            ...(expectedAccountId ? { expectedAccountId, replacesBearer: 'released-token' } : {}),
        });
        if (refusals.at(-1) === null) await expect(result).resolves.toEqual({ token: 'upgraded-token' });
        else {
            const failure: unknown = await result.catch((error: unknown) => error);
            expect(failure).toMatchObject({ kind: 'auth', status: 401 });
            // The Home answered for good: a renewal ends here, unlike a gateway's own 401.
            expect(isSignInRenewalRefusal(failure)).toBe(refusals.at(-1) !== 'gateway');
        }
        expect(proofs).toEqual(suites);
    });

    it.each([
        { body: { error: 'method_not_available' }, refused: true },
        { body: { error: 'account-disabled' }, refused: true },
        { body: { error: 'provider-required', provider: 'github' }, refused: true },
        { body: { error: 'not-eligible' }, refused: true },
        { body: null, refused: false },
        { body: { error: 'forbidden' }, refused: false },
    ])('classifies a renewal HTTP 403 with body $body', ({ body, refused }) => {
        expect(isSignInRenewalRefusal(createAuthenticationFailure(403, body))).toBe(refused);
    });

    it('sends an upgrade bearer only when redeeming the existing Account proof', async () => {
        const { authGetTokenAtEndpoint } = await import('./getToken');
        const authorizations = new Map<string, string | null>();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            authorizations.set(path, new Headers(init?.headers).get('Authorization'));
            if (path === '/v1/features') return jsonResponse(
                createRootLayoutFeaturesResponse({ capabilities: keyChallengeV2Capabilities('srv_upgrade') }),
            );
            if (path === '/v1/auth/challenge') return jsonResponse({
                challengeId: 'upgrade-challenge', nonce: 'nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: 'https://upgrade.example.test', serverIdentityId: 'srv_upgrade' },
            });
            if (path === '/v1/auth') return jsonResponse({ token: 'upgraded-token' });
            throw new Error(`Unexpected test request: ${path}`);
        });
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://upgrade.example.test', serverIdentityId: 'srv_upgrade',
            secret: new Uint8Array(32).fill(7),
            expectedAccountId: 'account-a', requireExistingAccount: true, replacesBearer: 'released-token',
        })).resolves.toEqual({ token: 'upgraded-token' });
        expect(authorizations).toEqual(new Map([
            ['/v1/features', null],
            ['/v1/auth/challenge', null],
            ['/v1/auth', 'Bearer released-token'],
        ]));
    });

    it('repairs retained 0.2 secret credentials during focused Account currentness without a restore action', async () => {
        const token = 'header.eyJzdWIiOiJhY2NvdW50LTEifQ.signature';
        const credentials = { token, secret: encodeBase64(new Uint8Array(32).fill(7)) };
        await TokenStorage.setCredentialsForServerUrl(focusedSnapshot.serverUrl, { serverId: focusedSnapshot.serverId }, credentials);
        const readCredentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
        let repaired = false;
        const request = vi.fn(async () => jsonResponse(repaired
            ? { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } }
            : { error: 'migration-required', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } },
        repaired ? 200 : 400));
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url.endsWith('/v1/account/encryption/currentness')) return request();
            if (url.endsWith('/v1/features')) return jsonResponse({ features: {}, capabilities: keyChallengeV2Capabilities('srv_home') });
            if (url.endsWith('/v1/auth/challenge')) return jsonResponse({
                challengeId: 'challenge-retained', nonce: 'nonce-retained',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: 'https://focused.example.test', serverIdentityId: 'srv_home' },
            });
            if (url.endsWith('/v1/auth')) {
                expect(JSON.parse(String(init?.body))).toMatchObject({
                    requireExistingAccount: true,
                    contentPublicKey: expect.any(String),
                    contentPublicKeySig: expect.any(String),
                });
                repaired = true;
                return jsonResponse({ token });
            }
            throw new Error(`Unexpected test request: ${url}`);
        });
        const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
        // Only the focused request owner can authorize retained-credential recovery;
        // an explicitly captured transport must not borrow active Home authority.
        const result = await fetchAccountEncryptionCurrentness(credentials).catch((error: unknown) => error);
        expect(readCredentials).toHaveBeenCalledWith('https://focused.example.test', { serverId: focusedSnapshot.serverId });
        expect(runtimeFetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
            'https://focused.example.test/v1/account/encryption/currentness',
            'https://focused.example.test/v1/features',
            'https://focused.example.test/v1/auth/challenge',
            'https://focused.example.test/v1/auth',
            'https://focused.example.test/v1/account/encryption/currentness',
        ]);
        expect(result).toMatchObject({ mode: 'e2ee' });
        expect(request).toHaveBeenCalledTimes(2);
    });

    describe('missing 0.2 content key met by a request captured for one Home', () => {
        const capturedUrl = 'https://captured.example.test';
        const accountToken = (accountId: string) => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;

        /** An upgraded Home that isn't the selected one, and the start-up read captured for it. */
        async function readThroughCapturedHome(options: Readonly<{
            issuedAccountId?: string; beforeProof?: () => Promise<unknown>; keepsOtherKey?: true;
        }> = {}) {
            const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
            const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
            const home = await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation', descriptor: {
                v: 1, homeServerIdentityId: 'srv_captured', canonicalServerUrl: capturedUrl, revision: 1, endpoints: [{ kind: 'https', url: capturedUrl }] } });
            const credentials = { token: accountToken('account-1'), secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
            await TokenStorage.setCredentialsForServerUrl(capturedUrl, { serverId: home.id }, credentials);
            let repaired = false;
            const requests: string[] = [];
            runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
                const url = new URL(String(input));
                requests.push(`${url.origin}${url.pathname}`);
                if (url.origin !== capturedUrl) return jsonResponse({}, 404);
                if (url.pathname === '/v1/account/encryption/currentness') return repaired
                    ? jsonResponse({ mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1,
                        recipientEnvelopeReadiness: { status: 'available' } })
                    : jsonResponse({ error: 'migration-required', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }, 400);
                if (url.pathname === '/v1/features') return jsonResponse({ features: {}, capabilities: keyChallengeV2Capabilities('srv_captured') });
                if (url.pathname === '/v1/auth/challenge') {
                    await options.beforeProof?.();
                    return jsonResponse({ challengeId: 'challenge-captured', nonce: 'nonce-captured', issuedAt: new Date().toISOString(),
                        expiresAt: new Date(Date.now() + 60_000).toISOString(), audience: { origin: capturedUrl, serverIdentityId: 'srv_captured' } });
                }
                if (url.pathname === '/v1/auth') {
                    // The Home keeps a key it already has and refuses another one.
                    if (options.keepsOtherKey) return jsonResponse({ error: 'content_public_key_mismatch' }, 409);
                    repaired = true;
                    return jsonResponse({ token: accountToken(options.issuedAccountId ?? 'account-1') });
                }
                throw new Error(`Unexpected test request: ${url}`);
            });
            const result = await fetchAccountEncryptionCurrentness(credentials, { request: createServerFetchAtEndpoint({
                endpointUrl: capturedUrl, serverId: home.id, credentials,
            }) }).catch((error: unknown) => error);
            return { result, requests, home, credentials, stored: () => TokenStorage.getCredentialsForServerUrl(capturedUrl, { serverId: home.id }) };
        }
        const refusedReadiness = { recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } };

        it('repairs that Home and leaves the selected one alone, even when the selection changes meanwhile', async () => {
            const selectedCredentials = { token: accountToken('account-selected'), secret: encodeBase64(new Uint8Array(32).fill(9), 'base64url') };
            await TokenStorage.setCredentialsForServerUrl(focusedSnapshot.serverUrl, { serverId: focusedSnapshot.serverId }, selectedCredentials);
            const read = await readThroughCapturedHome({
                beforeProof: () => upsertAndActivateServer({ serverUrl: 'https://later-selected.example.test', scope: 'device' }),
            });
            expect(read.result).toMatchObject({ mode: 'e2ee' });
            expect(getActiveServerSnapshot().serverUrl).toBe('https://later-selected.example.test');
            expect(read.requests).toEqual(['/v1/account/encryption/currentness', '/v1/features', '/v1/auth/challenge', '/v1/auth',
                '/v1/account/encryption/currentness'].map(path => capturedUrl + path));
            expect(await read.stored()).toMatchObject(read.credentials);
            expect(await TokenStorage.getCredentialsForServerUrl(focusedSnapshot.serverUrl, { serverId: focusedSnapshot.serverId })).toMatchObject(selectedCredentials);
        });

        it.each([
            ['the Home answers with another Account', { issuedAccountId: 'account-2' }],
            ['the Home already keeps a different key', { keepsOtherKey: true }],
        ] as const)('keeps the typed refusal when %s', async (_case, options) => {
            const read = await readThroughCapturedHome(options);
            expect(read.result).toMatchObject(refusedReadiness);
            expect(read.requests.filter(url => url.endsWith('/v1/auth'))).toHaveLength(1);
            expect(await read.stored()).toMatchObject(read.credentials);
        });
    });

    it('does not redeem when the captured authentication flow retires during challenge issuance', async () => {
        let current = true;
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) return jsonResponse({ features: {}, capabilities: keyChallengeV2Capabilities('srv_home_b') });
            if (url.endsWith('/v1/auth/challenge')) {
                current = false;
                return jsonResponse({
                    challengeId: 'retired-challenge', nonce: 'nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: 'https://home-b.example.test', serverIdentityId: 'srv_home_b' },
                });
            }
            return jsonResponse({ token: 'must-not-mint' });
        });
        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://home-b.example.test', serverIdentityId: 'srv_home_b',
            secret: new Uint8Array(32).fill(7),
            isCurrent: () => current,
        })).rejects.toMatchObject({ name: 'AbortError' });
        expect(runtimeFetchMock.mock.calls.map(([url]) => String(url))).not.toContain('https://home-b.example.test/v1/auth');
    });

    it('signs a scanned descriptor address at first contact without asking, even from a loopback endpoint', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return jsonResponse({ features: {}, capabilities: keyChallengeV2Capabilities('srv_qr_home') });
            }
            if (new URL(url).pathname === '/v1/auth/challenge') {
                return jsonResponse({
                    challengeId: 'challenge-qr', nonce: 'nonce-qr',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: 'https://qr-home.example.test', serverIdentityId: 'srv_qr_home' },
                });
            }
            return jsonResponse({ token: 'qr-home-token' });
        });

        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'http://127.0.0.1:4310',
            // Out of band: this canonical URL arrived with the scanned descriptor,
            // not from the endpoint being contacted.
            addressAnchorUrl: 'https://qr-home.example.test',
            canonicalServerUrl: 'https://qr-home.example.test',
            serverIdentityId: 'srv_qr_home',
            secret: new Uint8Array(32).fill(3),
        })).resolves.toMatchObject({ token: 'qr-home-token' });
        expect(confirmBoundary).not.toHaveBeenCalled();
    });

    it('asks before signing a first-contact address that only the caller-supplied canonical URL vouches for', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return jsonResponse({ features: {}, capabilities: keyChallengeV2Capabilities('srv_unanchored_home') });
            }
            if (url.endsWith('/v1/auth/challenge')) {
                return jsonResponse({
                    challengeId: 'challenge-unanchored', nonce: 'nonce-unanchored',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: 'https://unanchored-home.example.test', serverIdentityId: 'srv_unanchored_home' },
                });
            }
            return jsonResponse({ token: 'must-not-redeem' });
        });

        const { authGetTokenAtEndpoint } = await import('./getToken');
        // No out-of-band anchor: a canonical URL the flow read back from profile
        // state is not a fact the contacted endpoint could not have supplied.
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'http://127.0.0.1:4311',
            canonicalServerUrl: 'https://unanchored-home.example.test',
            serverIdentityId: 'srv_unanchored_home',
            secret: new Uint8Array(32).fill(4),
        })).rejects.toMatchObject({ kind: 'auth', code: 'home-address-mismatch' });
        expect(confirmBoundary).toHaveBeenCalledTimes(1);
        expect(runtimeFetchMock.mock.calls.map(([url]) => String(url)))
            .not.toContain('http://127.0.0.1:4311/v1/auth');
    });

    it('authenticates at an explicit endpoint while signing the stable canonical audience', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return jsonResponse({
                    features: {},
                    capabilities: keyChallengeV2Capabilities('srv_home_b'),
                });
            }
            if (url.endsWith('/health')) {
                return jsonResponse({ status: 'ok' });
            }
            if (url.endsWith('/v1/auth/challenge')) {
                return jsonResponse({
                    challengeId: 'challenge-home-b',
                    nonce: 'nonce-home-b',
                    issuedAt: '2026-08-22T12:00:00.000Z',
                    expiresAt: '2026-08-22T12:05:00.000Z',
                    audience: {
                        origin: 'https://home-b.example.test',
                        serverIdentityId: 'srv_home_b',
                    },
                });
            }
            if (url.endsWith('/v1/auth')) {
                return jsonResponse({ token: 'home-b-token' });
            }
            throw new Error(`Unexpected test request: ${url}`);
        });

        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://home-b.example.test/api',
            canonicalServerUrl: 'https://home-b.example.test/api',
            serverIdentityId: 'srv_home_b',
            secret: new Uint8Array(32).fill(7),
            requireExistingAccount: true,
        })).resolves.toEqual({ token: 'home-b-token' });
        expect(runtimeFetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
            'https://home-b.example.test/api/v1/features',
            'https://home-b.example.test/api/v1/auth/challenge',
            'https://home-b.example.test/api/v1/auth',
        ]);
        const authInit = runtimeFetchMock.mock.calls[2]?.[1] as RequestInit;
        const authBody = JSON.parse(String(authInit.body)) as Record<string, unknown>;
        expect(authBody).toMatchObject({
            challengeId: 'challenge-home-b',
            publicKey: expect.any(String),
            signature: expect.any(String),
            requireExistingAccount: true,
        });
        expect(authBody).not.toHaveProperty('challenge');
        expect(authBody).not.toHaveProperty('contentPublicKeySig');
        expect(getActiveServerSnapshot()).toEqual(focusedSnapshot);
    });

    it('offers a signed content binding on ordinary v2 secret-key sign-in even without content-key sharing', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return jsonResponse({ features: {}, capabilities: keyChallengeV2Capabilities('srv_home_b') });
            }
            if (url.endsWith('/health')) return jsonResponse({ status: 'ok' });
            if (url.endsWith('/v1/auth/challenge')) {
                return jsonResponse({
                    challengeId: 'challenge-ordinary',
                    nonce: 'nonce-ordinary',
                    issuedAt: '2026-08-22T12:00:00.000Z',
                    expiresAt: '2026-08-22T12:05:00.000Z',
                    audience: { origin: 'https://home-b.example.test', serverIdentityId: 'srv_home_b' },
                });
            }
            if (url.endsWith('/v1/auth')) return jsonResponse({ token: 'home-b-token' });
            throw new Error(`Unexpected test request: ${url}`);
        });

        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://home-b.example.test/api',
            canonicalServerUrl: 'https://home-b.example.test/api',
            serverIdentityId: 'srv_home_b',
            secret: new Uint8Array(32).fill(7),
        })).resolves.toEqual({ token: 'home-b-token' });
        const authInit = runtimeFetchMock.mock.calls.find((call) => String(call[0]).endsWith('/v1/auth'))?.[1] as RequestInit;
        expect(JSON.parse(String(authInit.body))).toMatchObject({
            contentPublicKey: expect.any(String),
            contentPublicKeySig: expect.any(String),
        });
    });

    it('uses the dedicated v2-only Account Directory key routes for a restricted credential target', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return jsonResponse({
                    features: {},
                    capabilities: keyChallengeV2Capabilities('srv_directory'),
                });
            }
            if (url.endsWith('/health')) {
                return jsonResponse({ status: 'ok' });
            }
            if (url.endsWith('/v1/auth/account-directory/challenge')) {
                return jsonResponse({
                    challengeId: 'account-directory:challenge-1',
                    nonce: 'nonce-directory',
                    issuedAt: '2026-08-22T12:00:00.000Z',
                    expiresAt: '2026-08-22T12:05:00.000Z',
                    audience: {
                        origin: 'https://accounts.example.test',
                        serverIdentityId: 'srv_directory',
                    },
                });
            }
            if (url.endsWith('/v1/auth/account-directory')) {
                return jsonResponse({ token: 'restricted-directory-token' });
            }
            throw new Error(`Unexpected test request: ${url}`);
        });

        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://accounts.example.test',
            canonicalServerUrl: 'https://accounts.example.test',
            serverIdentityId: 'srv_directory',
            secret: new Uint8Array(32).fill(9),
            credentialTarget: 'account_directory',
        })).resolves.toEqual({ token: 'restricted-directory-token' });

        expect(runtimeFetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
            'https://accounts.example.test/v1/features',
            'https://accounts.example.test/v1/auth/account-directory/challenge',
            'https://accounts.example.test/v1/auth/account-directory',
        ]);
        expect(getActiveServerSnapshot()).toEqual(focusedSnapshot);
    });

    it('reuses an already verified Account Service discovery snapshot instead of probing twice', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/auth/account-directory/challenge')) {
                return jsonResponse({
                    challengeId: 'account-directory:challenge-discovered',
                    nonce: 'nonce-directory',
                    issuedAt: '2026-08-22T12:00:00.000Z',
                    expiresAt: '2026-08-22T12:05:00.000Z',
                    audience: {
                        origin: 'https://accounts.example.test',
                        serverIdentityId: 'srv_directory',
                    },
                });
            }
            if (url.endsWith('/v1/auth/account-directory')) {
                return jsonResponse({ token: 'restricted-directory-token' });
            }
            throw new Error(`Unexpected test request: ${url}`);
        });

        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://accounts.example.test',
            canonicalServerUrl: 'https://accounts.example.test',
            serverIdentityId: 'srv_directory',
            secret: new Uint8Array(32).fill(9),
            credentialTarget: 'account_directory',
            verifiedServerFeaturesSnapshot: {
                status: 'ready',
                serverIdentityId: 'srv_directory',
                features: createRootLayoutFeaturesResponse({
                    capabilities: keyChallengeV2Capabilities('srv_directory'),
                }),
            },
        })).resolves.toEqual({ token: 'restricted-directory-token' });

        expect(runtimeFetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
            'https://accounts.example.test/v1/auth/account-directory/challenge',
            'https://accounts.example.test/v1/auth/account-directory',
        ]);
    });

    it('authenticates through a semantic Iroh carrier while signing the canonical Home audience', async () => {
        const carrierRequest = vi.fn(async (url: string) => {
            if (url.endsWith('/v1/features')) return jsonResponse({
                features: {},
                capabilities: keyChallengeV2Capabilities('srv_iroh_home'),
            });
            if (url.endsWith('/health')) return jsonResponse({ status: 'ok' });
            if (url.endsWith('/v1/auth/challenge')) return jsonResponse({
                challengeId: 'challenge-iroh',
                nonce: 'nonce-iroh',
                issuedAt: new Date(Date.now() - 1_000).toISOString(),
                expiresAt: new Date(Date.now() + 300_000).toISOString(),
                audience: {
                    origin: 'https://canonical-iroh-home.example.test',
                    serverIdentityId: 'srv_iroh_home',
                },
            });
            if (url.endsWith('/v1/auth')) return jsonResponse({ token: 'iroh-home-token' });
            throw new Error(`Unexpected carrier request: ${url}`);
        });
        const { authGetTokenAtEndpoint } = await import('./getToken');

        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://canonical-iroh-home.example.test',
            canonicalServerUrl: 'https://canonical-iroh-home.example.test',
            serverIdentityId: 'srv_iroh_home',
            homeCarrier: {
                endpointId: 'a'.repeat(64),
                readObservedPath: () => 'relay',
                request: carrierRequest,
                createWebSocket: () => ({}),
            },
            secret: new Uint8Array(32).fill(5),
        })).resolves.toEqual({ token: 'iroh-home-token' });

        expect(carrierRequest.mock.calls.map(([url]) => url)).toEqual([
            'https://canonical-iroh-home.example.test/v1/features',
            'https://canonical-iroh-home.example.test/v1/auth/challenge',
            'https://canonical-iroh-home.example.test/v1/auth',
        ]);
        expect(runtimeFetchMock).not.toHaveBeenCalled();
    });

    it('keeps identity-pinned authentication fail closed when feature discovery is unavailable', async () => {
        runtimeFetchMock.mockRejectedValue(new Error('feature endpoint unavailable'));

        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://home-b.example.test',
            canonicalServerUrl: 'https://home-b.example.test',
            serverIdentityId: 'srv_home_b',
            secret: new Uint8Array(32).fill(7),
        })).rejects.toMatchObject({
            name: 'HappyError',
            canTryAgain: true,
        });

        expect(runtimeFetchMock.mock.calls.map((call) => String(call[0]))).not.toContain(
            'https://home-b.example.test/v1/auth',
        );
        expect(getActiveServerSnapshot()).toEqual(focusedSnapshot);
    });

    it('rejects an endpoint whose observed identity does not match the expected Home before authentication', async () => {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return jsonResponse({
                features: {},
                capabilities: {
                    serverIdentity: { serverIdentityId: 'srv_other_home' },
                },
                });
            }
            if (url.endsWith('/health')) return jsonResponse({ status: 'ok' });
            return jsonResponse({ token: 'must-not-authenticate' });
        });

        const { authGetTokenAtEndpoint } = await import('./getToken');
        await expect(authGetTokenAtEndpoint({
            endpointUrl: 'https://home-b.example.test',
            serverIdentityId: 'srv_home_b',
            secret: new Uint8Array(32).fill(7),
        })).rejects.toMatchObject({
            name: 'HappyError',
            kind: 'auth',
            canTryAgain: false,
            // The same refusal as a challenge from another identity, so the person is told
            // this address now answers as a different Home instead of a bare failure.
            code: HOME_IDENTITY_MISMATCH_AUTH_CODE,
        });

        const requestedUrls = runtimeFetchMock.mock.calls.map((call) => String(call[0]));
        expect(requestedUrls).toContain('https://home-b.example.test/v1/features');
        expect(requestedUrls).not.toContain('https://home-b.example.test/v1/auth/challenge');
        expect(requestedUrls).not.toContain('https://home-b.example.test/v1/auth');
        expect(getActiveServerSnapshot()).toEqual(focusedSnapshot);
    });
});

describe('key-challenge negotiation, typed failures and address trust at an explicit endpoint', () => {
    const homeOrigin = 'https://negotiation.example.test';
    const keyChallengeEnabled = { auth: { login: { keyChallenge: { enabled: true } } }, sharing: { contentKeys: { enabled: false } } };
    const accountBoundFeatures = { auth: { login: { keyChallenge: { enabled: true } } }, sharing: { contentKeys: { enabled: true } } };
    const currentStoredContentDeclaration = {
        v: 1,
        minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        declarationTransport: 'http-header-and-socket-auth-v1',
    };
    type Route = (init: RequestInit | undefined, url: URL) => Response | Promise<Response>;

    /** One Home's network boundary: every request must reach `origin` and a declared path. */
    function serve(routes: Record<string, Route>, origin = homeOrigin) {
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            if (url.origin !== origin) throw new Error(`Unexpected origin: ${url}`);
            if (url.pathname === '/health') return jsonResponse({ status: 'ok' });
            const route = routes[url.pathname];
            if (!route) throw new Error(`Unexpected request: ${url}`);
            return await route(init, url);
        });
    }
    function requestedPaths(): string[] {
        return runtimeFetchMock.mock.calls
            .map(([input]) => new URL(String(input)).pathname)
            .filter((path) => path !== '/health');
    }
    function requestBody(path: string): Record<string, unknown> {
        const call = runtimeFetchMock.mock.calls.find(([input]) => new URL(String(input)).pathname === path);
        return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body)) as Record<string, unknown>;
    }
    function issuedChallenge(audience: Readonly<{ origin: string | null; serverIdentityId: string }>): Response {
        return jsonResponse({
            challengeId: `challenge-${audience.serverIdentityId}`, nonce: `nonce-${audience.serverIdentityId}`,
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience,
        });
    }
    async function authenticate(params: Partial<AuthGetTokenAtEndpointParams> = {}) {
        const { authGetTokenAtEndpoint } = await import('./getToken');
        return await authGetTokenAtEndpoint({
            endpointUrl: homeOrigin, secret: new Uint8Array(32).fill(9), ...params,
        });
    }

    it('explains a refused recovery key using the Home’s existing proof failure', async () => {
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_policy') }),
            '/v1/auth/challenge': () => issuedChallenge({ origin: homeOrigin, serverIdentityId: 'srv_policy' }),
            '/v1/auth': () => jsonResponse({ error: 'Invalid signature' }, 401),
        });
        const failure = await authenticate().catch((error: unknown) => error);
        expect(failure).toMatchObject({ kind: 'auth', code: 'invalid-signature', status: 401 });
        const { authenticationErrorMessage } = await import('./authenticationErrorMessage');
        expect(authenticationErrorMessage(failure, homeOrigin, { isRecoveryKeySignIn: true }))
            .toBe("This recovery key doesn't open this Account. If you made a new one, use the newest.");
    });

    it('fails fast when the Home disables key-challenge login', async () => {
        serve({ '/v1/features': () => jsonResponse({ features: { auth: { login: { keyChallenge: { enabled: false } } } }, capabilities: {} }) });
        await expect(authenticate()).rejects.toMatchObject({ kind: 'config', code: 'key-sign-in-unavailable' });
        expect(requestedPaths()).toEqual(['/v1/features']);
    });

    it.each([
        { name: 'names itself but offers no challenge', serverIdentityId: 'srv_named_home', code: 'key-sign-in-unavailable', canTryAgain: false },
        { name: 'is still starting and has not named itself', serverIdentityId: null, code: undefined, canTryAgain: true },
    ])('tells a refusal from an outage when a Home $name', async ({ serverIdentityId, code, canTryAgain }) => {
        serve({ '/v1/features': () => jsonResponse({ features: accountBoundFeatures, capabilities: { serverIdentity: { serverIdentityId } } }) });
        await expect(authenticate({ expectedAccountId: 'account-expected' })).rejects.toMatchObject({ name: 'HappyError', code, canTryAgain });
        expect(requestedPaths()).toEqual(['/v1/features']);
    });

    it('never signs for a Home that offers no challenge', async () => {
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: { serverIdentity: { serverIdentityId: 'srv_older' } } }),
            '/v1/auth': () => jsonResponse({ token: 'must-not-redeem' }),
        });
        await expect(authenticate()).rejects.toMatchObject({ code: 'key-sign-in-unavailable' });
        expect(requestedPaths()).toEqual(['/v1/features']);
    });

    describe('a Home without a configured address', () => {
        const challenge = {
            challengeId: 'challenge-no-address', nonce: 'nonce-no-address',
            issuedAt: '2026-08-22T12:00:00.000Z', expiresAt: '2026-08-22T12:05:00.000Z',
            audience: { origin: null, serverIdentityId: 'srv_no_address' },
        };
        const serveWithoutAddress = () => serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_no_address') }),
            '/v1/auth/challenge': () => jsonResponse(challenge),
            '/v1/auth': () => jsonResponse({ token: 'no-address-token' }),
        });

        it('signs in to the Home Account with a proof that names no address, without asking', async () => {
            serveWithoutAddress();
            await expect(authenticate()).resolves.toEqual({ token: 'no-address-token' });
            const body = requestBody('/v1/auth');
            const { createKeyChallengeProofSigningInputV3 } = await import('@happier-dev/protocol/auth/keyChallenge');
            const { decodeBase64 } = await import('@/encryption/base64');
            const sodium = (await import('@/encryption/libsodium.lib')).default;
            const locator = decodeBase64(String(body.publicKey));
            expect(sodium.crypto_sign_verify_detached(decodeBase64(String(body.signature)),
                createKeyChallengeProofSigningInputV3({ proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator, challenge }),
                locator)).toBe(true);
            expect(confirmBoundary).not.toHaveBeenCalled();
        });

        it('is refused when the Home reports a configured address', async () => {
            serve({
                '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: {
                    ...keyChallengeV2Capabilities('srv_no_address'), server: { canonicalServerUrl: 'https://configured.example.test' },
                } }),
                '/v1/auth/challenge': () => jsonResponse(challenge),
                '/v1/auth': () => jsonResponse({ token: 'must-not-redeem' }),
            });
            await expect(authenticate()).rejects.toMatchObject({ code: 'key-sign-in-unavailable' });
            expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge']);
        });

        it('never signs in to the Account directory', async () => {
            serve({
                '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_no_address') }),
                '/v1/auth/account-directory/challenge': () => jsonResponse(challenge),
                '/v1/auth/account-directory': () => jsonResponse({ token: 'must-not-redeem' }),
            });
            await expect(authenticate({ credentialTarget: 'account_directory' })).rejects.toThrow();
            expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/account-directory/challenge']);
        });

        it('is refused when it names another Home than the one it announced', async () => {
            serve({
                '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_no_address') }),
                '/v1/auth/challenge': () => issuedChallenge({ origin: null, serverIdentityId: 'srv_other_home' }),
                '/v1/auth': () => jsonResponse({ token: 'must-not-redeem' }),
            });
            await expect(authenticate()).rejects.toMatchObject({ code: HOME_IDENTITY_MISMATCH_AUTH_CODE });
            expect(requestedPaths()).not.toContain('/v1/auth');
        });
    });

    it('asks an upgraded Home again instead of trusting a cached observation', async () => {
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: { serverIdentity: { serverIdentityId: 'srv_upgraded' } } }),
        });
        await expect(authenticate()).rejects.toMatchObject({ code: 'key-sign-in-unavailable' });
        runtimeFetchMock.mockClear();
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_upgraded') }),
            '/v1/auth/challenge': () => issuedChallenge({ origin: homeOrigin, serverIdentityId: 'srv_upgraded' }),
            '/v1/auth': () => jsonResponse({ token: 'v2-token' }),
        });
        await expect(authenticate()).resolves.toEqual({ token: 'v2-token' });
        expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge', '/v1/auth']);
        expect(requestBody('/v1/auth')).toMatchObject({ challengeId: 'challenge-srv_upgraded' });
        expect(requestBody('/v1/auth')).not.toHaveProperty('challenge');
    });

    it('reports an incompatible answer before sending a sign-in proof', async () => {
        serve({ '/v1/features': () => jsonResponse({ features: 'later-shape', capabilities: {} }) });
        await expect(authenticate()).rejects.toMatchObject({ name: 'HappyError', kind: 'server',
            code: 'invalid_payload', canTryAgain: true, message: t('welcome.homeIncompatibleReason') });
        expect(requestedPaths()).toEqual(['/v1/features']);
    });

    it.each([
        { name: 'cannot be reached', kind: 'network', features: (): Response => { throw new TypeError('network unavailable'); } },
        { name: 'is busy', kind: 'server', features: () => new Response('{}', { status: 429 }) },
        { name: 'gives an answer that cannot be read', kind: undefined, features: () => new Response('not-json', { headers: { 'Content-Type': 'application/json' } }) },
        { name: 'has no such answer', kind: undefined, features: () => new Response(null, { status: 404 }) },
    ])('asks to try again and signs nothing when the Home $name', async ({ features, kind }) => {
        serve({ '/v1/features': features, '/v1/auth': () => jsonResponse({ error: 'Invalid signature' }, 401) });
        await expect(authenticate()).rejects.toMatchObject({ name: 'HappyError', ...(kind ? { kind } : {}), canTryAgain: true });
        expect(requestedPaths()).not.toContain('/v1/auth');
    });

    it.each([
        {
            name: 'preserves a recognized signup policy error',
            response: () => jsonResponse({ error: 'signup-disabled' }, 403),
            failure: { code: 'signup-disabled', status: 403, kind: 'auth', canTryAgain: false },
        },
        {
            name: 'does not promote an unknown JSON error code into the typed auth contract',
            response: () => jsonResponse({ error: 'signup-disable' }, 403),
            failure: { code: undefined, status: 403, kind: 'auth', canTryAgain: false },
        },
        {
            name: 'classifies a non-JSON server failure as retryable without inventing an auth code',
            response: () => new Response('relay failure', { status: 500 }),
            failure: { code: undefined, status: 500, kind: 'server', canTryAgain: true },
        },
    ])('$name from the auth endpoint', async ({ response, failure }) => {
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_policy') }),
            '/v1/auth/challenge': () => issuedChallenge({ origin: homeOrigin, serverIdentityId: 'srv_policy' }),
            '/v1/auth': response,
        });
        await expect(authenticate()).rejects.toMatchObject({ name: 'HappyError', ...failure });
    });

    it('sends the signed expected Account id through negotiated v2 Account-bound login', async () => {
        serve({
            '/v1/features': () => jsonResponse({
                features: accountBoundFeatures,
                capabilities: { ...keyChallengeV2Capabilities('srv_selected'), accountStoredContentCompatibility: currentStoredContentDeclaration },
            }),
            '/v1/auth/challenge': () => issuedChallenge({ origin: homeOrigin, serverIdentityId: 'srv_selected' }),
            '/v1/auth': () => jsonResponse({ token: 'recovery-token' }),
        });
        await expect(authenticate({ serverIdentityId: 'srv_selected', expectedAccountId: 'account-expected' }))
            .resolves.toEqual({ token: 'recovery-token' });
        expect(requestBody('/v1/auth/challenge')).toEqual({ expectedAccountId: 'account-expected' });
        const body = requestBody('/v1/auth');
        expect(body).toMatchObject({
            expectedAccountId: 'account-expected',
            challengeId: 'challenge-srv_selected',
            publicKey: expect.any(String),
            signature: expect.stringMatching(/^.{4412}$/),
            proofSuite: 'ml-dsa-65',
        });
        expect(body).not.toHaveProperty('challenge');
        expect(body).not.toHaveProperty('contentPublicKey');
        expect(body).not.toHaveProperty('contentPublicKeySig');
    });

    it.each([
        { name: 'current', declaration: currentStoredContentDeclaration },
        { name: 'missing', declaration: undefined },
        {
            name: 'pre-current',
            declaration: { v: 1, minimumProtocolVersion: 1, currentProtocolVersion: 1, declarationTransport: 'http-header-and-socket-auth-v1' },
        },
    ])('sends no Account-bound proof when a ready Home with a $name stored-content declaration offers no challenge', async ({ declaration }) => {
        serve({
            '/v1/features': () => jsonResponse({
                features: accountBoundFeatures,
                capabilities: declaration ? { accountStoredContentCompatibility: declaration } : {},
            }),
            '/v1/auth': () => jsonResponse({ token: 'must-not-redeem' }),
        });
        await expect(authenticate({ expectedAccountId: 'account-expected' }))
            .rejects.toBeInstanceOf(HappyError);
        expect(requestedPaths()).toEqual(['/v1/features']);
    });

    it('fails Account-bound login closed when the Home publishes a malformed stored-content declaration', async () => {
        serve({
            '/v1/features': () => jsonResponse({
                features: accountBoundFeatures,
                capabilities: {
                    accountStoredContentCompatibility: {
                        v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 'not-a-version',
                        declarationTransport: 'http-header-and-socket-auth-v1',
                    },
                },
            }),
            '/v1/auth': () => jsonResponse({ token: 'must-not-redeem' }),
        });
        await expect(authenticate({ expectedAccountId: 'account-expected' }))
            .rejects.toBeInstanceOf(HappyError);
        expect(requestedPaths()).toEqual(['/v1/features']);
    });

    it('refuses a v2 challenge issued by a different Home identity before signing or redeeming', async () => {
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_selected') }),
            // Relayed proof: the reached origin looks right, the Home does not.
            '/v1/auth/challenge': () => issuedChallenge({ origin: homeOrigin, serverIdentityId: 'srv_other_home' }),
            '/v1/auth': () => jsonResponse({ token: 'must-not-redeem' }),
        });
        await expect(authenticate({ serverIdentityId: 'srv_selected' })).rejects.toMatchObject({
            kind: 'auth',
            code: HOME_IDENTITY_MISMATCH_AUTH_CODE,
        });
        expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge']);
    });

    describe('first contact with a Personal Home at its public or loopback address', () => {
        const publicAddress = 'https://home.example.test';
        const loopbackAddress = 'http://127.0.0.1:4310';
        const foreignAddress = 'https://other.example.test';
        const serverIdentityId = 'srv_public_personal_home';

        function serveHomeAt(endpointUrl: string, issuedOrigin: string) {
            serve({
                '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities(serverIdentityId) }),
                '/v1/auth/challenge': () => issuedChallenge({ origin: issuedOrigin, serverIdentityId }),
                '/v1/auth': () => jsonResponse({ token: 'personal-home-token' }),
            }, endpointUrl);
        }

        function serveCanonicalHomeAt(endpointUrl: string, resolveHint: (requestedOrigin: string | null) => string | null) {
            serve({
                '/v1/features': () => jsonResponse({
                    features: keyChallengeEnabled,
                    capabilities: { ...keyChallengeV2Capabilities(serverIdentityId), server: { canonicalServerUrl: loopbackAddress } },
                }),
                '/v1/auth/challenge': (_init, url) => {
                    const requestedOrigin = resolveHint(url.searchParams.get('audienceOrigin'));
                    const origin = requestedOrigin === publicAddress ? publicAddress : loopbackAddress;
                    return issuedChallenge({ origin, serverIdentityId });
                },
                '/v1/auth': () => jsonResponse({ token: 'personal-home-token' }),
            }, endpointUrl);
        }

        function requestedOriginHint(): string | null {
            const call = runtimeFetchMock.mock.calls.find(([input]) => new URL(String(input)).pathname === '/v1/auth/challenge');
            return call ? new URL(String(call[0])).searchParams.get('audienceOrigin') : null;
        }

        it.each([
            { name: 'fresh public address', endpointUrl: publicAddress, requestedOrigin: publicAddress },
            { name: 'fresh loopback address', endpointUrl: loopbackAddress, requestedOrigin: null },
        ])('signs in at the $name without confirmation', async ({ endpointUrl, requestedOrigin }) => {
            serveCanonicalHomeAt(endpointUrl, (hint) => hint);
            await expect(authenticate({ endpointUrl })).resolves.toEqual({ token: 'personal-home-token' });
            expect(confirmBoundary).not.toHaveBeenCalled();
            expect(requestedOriginHint()).toBe(requestedOrigin);
        });

        it('offers the existing confirmation when the old Home ignores the public address hint', async () => {
            serveCanonicalHomeAt(publicAddress, () => null);
            await expect(authenticate({ endpointUrl: publicAddress }))
                .rejects.toMatchObject({ kind: 'auth', code: 'home-address-mismatch' });
            expect(confirmBoundary).toHaveBeenCalledTimes(1);
            expect(confirmBoundary.mock.calls[0]?.[1]).toContain(publicAddress);
            expect(confirmBoundary.mock.calls[0]?.[1]).toContain(loopbackAddress);
            expect(requestedOriginHint()).toBe(publicAddress);
            expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge']);
        });

        it.each([
            { forwarding: 'relays', resolveHint: (hint: string | null) => hint, claimed: loopbackAddress },
            { forwarding: 'rewrites', resolveHint: () => publicAddress, claimed: publicAddress },
            { forwarding: 'drops', resolveHint: () => null, claimed: loopbackAddress },
        ])('asks before signing when a foreign address $forwarding the hint', async ({ resolveHint, claimed }) => {
            serveCanonicalHomeAt(foreignAddress, resolveHint);
            await expect(authenticate({ endpointUrl: foreignAddress, canonicalServerUrl: loopbackAddress }))
                .rejects.toMatchObject({ kind: 'auth', code: 'home-address-mismatch' });
            expect(confirmBoundary).toHaveBeenCalledTimes(1);
            const [, body, buttons] = confirmBoundary.mock.calls[0]!;
            expect(body).toContain(foreignAddress);
            expect(body).toContain(claimed);
            expect(buttons).toMatchObject({ confirmText: t('common.continue'), cancelText: t('common.cancel') });
            expect(requestedOriginHint()).toBe(foreignAddress);
            expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge']);
        });

        it.each([
            { name: 'public address from a link with a loopback anchor', target: {
                endpointUrl: publicAddress, addressAnchorUrl: loopbackAddress,
            } },
            { name: 'public route selected for an address anchored to loopback', target: {
                endpointUrl: loopbackAddress, runtimeOrigin: publicAddress, confirmAlternateAddress: false as const,
            } },
        ])('signs in at the $name without confirmation', async ({ target }) => {
            const contactedAddress = target.runtimeOrigin ?? target.endpointUrl;
            serveCanonicalHomeAt(contactedAddress, (hint) => hint);
            await expect(authenticate(target)).resolves.toEqual({ token: 'personal-home-token' });
            expect(confirmBoundary).not.toHaveBeenCalled();
            expect(requestedOriginHint()).toBe(publicAddress);
            expect(requestBody('/v1/auth')).toMatchObject({
                challengeId: `challenge-${serverIdentityId}`,
                signature: expect.any(String),
            });
        });

        it('names the contacted foreign address when the request uses it instead of the link address', async () => {
            serveHomeAt(foreignAddress, publicAddress);
            await expect(authenticate({
                endpointUrl: publicAddress, runtimeOrigin: foreignAddress, addressAnchorUrl: loopbackAddress,
            })).rejects.toMatchObject({ kind: 'auth', code: 'home-address-mismatch' });
            expect(confirmBoundary.mock.calls[0]?.[1]).toContain(foreignAddress);
            expect(confirmBoundary.mock.calls[0]?.[1]).toContain(publicAddress);
            expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge']);
        });

        it('keeps the existing anchor when a native tunnel substitutes a loopback request origin', async () => {
            const tunnelOrigin = 'http://127.0.0.1:4311';
            serveHomeAt(tunnelOrigin, tunnelOrigin);
            await expect(authenticate({ endpointUrl: publicAddress, runtimeOrigin: tunnelOrigin }))
                .rejects.toMatchObject({ kind: 'auth', code: 'home-address-mismatch' });
            expect(confirmBoundary.mock.calls[0]?.[1]).toContain(publicAddress);
            expect(requestedOriginHint()).toBeNull();
            expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge']);
        });
    });

    it('signs a first-contact alternate address once the person confirms it', async () => {
        confirmBoundary.mockResolvedValue(true);
        const lanEndpoint = 'http://192.168.1.5:3005';
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_lan_home') }),
            // Reaching the Home over a third address leaves its canonical challenge audience in place.
            '/v1/auth/challenge': () => issuedChallenge({ origin: 'https://home.example.test', serverIdentityId: 'srv_lan_home' }),
            '/v1/auth': () => jsonResponse({ token: 'lan-home-token' }),
        }, lanEndpoint);
        await expect(authenticate({ endpointUrl: lanEndpoint, serverIdentityId: 'srv_lan_home' }))
            .resolves.toEqual({ token: 'lan-home-token' });
        expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge', '/v1/auth']);
        expect(confirmBoundary).toHaveBeenCalledTimes(1);
        // Nothing changed about a Home met for the first time: it only has a second address.
        expect(confirmBoundary.mock.calls[0]![1]).toBe(t('errors.homeFirstContactAddressBody', { reached: lanEndpoint, claimed: 'https://home.example.test' }));
        expect(confirmBoundary.mock.calls[0]![1]).toContain('https://home.example.test');
        expect(confirmBoundary.mock.calls[0]![1]).toContain(lanEndpoint);
    });

    it.each([
        { name: 'once when both proofs meet the same address', second: 'https://home.example.test', questions: 1 },
        { name: 'again when the second proof meets another address', second: 'https://other.example.test', questions: 2 },
    ])('asks about a first-contact alternate address $name', async ({ second, questions }) => {
        confirmBoundary.mockResolvedValue(true);
        const lanEndpoint = 'http://192.168.1.5:3005';
        const origins = ['https://home.example.test', second];
        const answers = [jsonResponse({ error: 'Invalid signature' }, 401), jsonResponse({ token: 'lan-home-token' })];
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_lan_home') }),
            '/v1/auth/challenge': () => issuedChallenge({ origin: origins.shift()!, serverIdentityId: 'srv_lan_home' }),
            '/v1/auth': () => answers.shift()!,
        }, lanEndpoint);
        await expect(authenticate({ endpointUrl: lanEndpoint, serverIdentityId: 'srv_lan_home', proofSuite: 'discover' }))
            .resolves.toEqual({ token: 'lan-home-token' });
        expect(confirmBoundary).toHaveBeenCalledTimes(questions);
    });

    it('signs for an established Home answering on another address without asking again', async () => {
        const profile = await adoptHomeProfile({
            descriptor: {
                v: 1, homeServerIdentityId: 'srv_established_home', canonicalServerUrl: 'https://established.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://established.example.test' }],
            },
            source: 'qr',
            descriptorAuthority: 'advisory',
        });
        // A credential stored for this identity is the record of a completed authentication.
        await TokenStorage.setCredentialsForServerUrl(
            profile.canonicalServerUrl ?? profile.serverUrl,
            { serverId: 'srv_established_home' },
            { token: 'stored-token', secret: encodeBase64(new Uint8Array(32).fill(5)) },
        );
        const lanEndpoint = 'http://192.168.3.9:3005';
        serve({
            '/v1/features': () => jsonResponse({ features: keyChallengeEnabled, capabilities: keyChallengeV2Capabilities('srv_established_home') }),
            '/v1/auth/challenge': () => issuedChallenge({ origin: 'https://established.example.test', serverIdentityId: 'srv_established_home' }),
            '/v1/auth': () => jsonResponse({ token: 'established-home-token' }),
        }, lanEndpoint);
        await expect(authenticate({ endpointUrl: lanEndpoint, serverIdentityId: 'srv_established_home' }))
            .resolves.toEqual({ token: 'established-home-token' });
        expect(requestedPaths()).toEqual(['/v1/features', '/v1/auth/challenge', '/v1/auth']);
        expect(confirmBoundary).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'features of an identity-pinned Home', phase: 'features', serverIdentityId: 'srv_cancelled_home' },
        // Cancellation must never turn into a redeem for an unbound Home.
        { name: 'features of an unbound Home', phase: 'features', serverIdentityId: undefined },
        { name: 'auth', phase: 'auth', serverIdentityId: 'srv_cancelled_home' },
    ] as const)('cancels key authentication during $name without accepting a late response', async ({ phase, serverIdentityId }) => {
        let releaseHeld!: (response: Response) => void;
        const held = new Promise<Response>((resolve) => { releaseHeld = resolve; });
        let heldSignal: AbortSignal | null | undefined;
        let arrived = false;
        const hold: Route = async (init) => {
            heldSignal = init?.signal;
            arrived = true;
            return await held;
        };
        const features = () => jsonResponse(createRootLayoutFeaturesResponse({ capabilities: keyChallengeV2Capabilities('srv_cancelled_home') }));
        serve({
            '/v1/features': phase === 'features' ? hold : features,
            '/v1/auth/challenge': () => issuedChallenge({ origin: homeOrigin, serverIdentityId: 'srv_cancelled_home' }),
            '/v1/auth': phase === 'auth' ? hold : () => jsonResponse({ token: 'late-token' }),
        });
        const controller = new AbortController();
        const result = authenticate({
            ...(serverIdentityId ? { serverIdentityId } : {}),
            signal: controller.signal,
        }).then((credentials) => ({ credentials }), (error: unknown) => ({ error }));
        try {
            await vi.waitFor(() => expect(arrived).toBe(true));
            controller.abort();
            expect(heldSignal?.aborted).toBe(true);
        } finally {
            releaseHeld(phase === 'features' ? features() : jsonResponse({ token: 'late-token' }));
        }
        const settled = await result;
        expect(settled).not.toHaveProperty('credentials');
        // An identity-pinned Home fails closed on the abandoned probe before any request
        // (a retryable HappyError today, not AbortError — see the lane report follow-up).
        if (phase === 'auth' || !serverIdentityId) expect(settled).toMatchObject({ error: { name: 'AbortError' } });
        if (phase === 'features') expect(requestedPaths()).toEqual(['/v1/features']);
    });
});
