import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import sodium from '@/encryption/libsodium.lib';
import { encodeBase64 } from '@/encryption/base64';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealXWingBoxV1, type XWingDraft11Kem, type XWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createReactNativeNativeMock } from '@/dev/testkit/mocks/reactNative';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, type LocalStorageMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import { type AccountDirectoryHomeEntryV1, type HomeLoginAssertionV1 } from '@/sync/api/accountDirectory/accountDirectoryClient';
import {
    ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
    ACCOUNT_DIRECTORY_MAX_SEALED_TOKEN_BYTES,
    createHomeCredentialDestinationDigestV1,
    getHomeLoginAdmissionId,
} from '@happier-dev/protocol/auth/accountDirectory';

const endpointFetchMock = vi.hoisted(() => vi.fn());
const createServerFetchAtEndpointMock = vi.hoisted(() => vi.fn<
    (input: unknown) => typeof endpointFetchMock
>(() => endpointFetchMock));
const irohReleaseMock = vi.hoisted(() => vi.fn(async () => {}));
const acquireIrohHomeRuntimeOriginMock = vi.hoisted(() => vi.fn<(input: unknown) => Promise<unknown>>(async () => {
    throw new Error('native unavailable');
}));
const secureStoreValues = new Map<string, string>();
let secureStoreWriteError: Error | null = null;
let secureStoreDeleteError: Error | null = null;
let secureStoreWriteObserver: (() => void) | null = null;
installTokenStorageWebPlatformMocks({
    reactNative: () => createReactNativeNativeMock({ platformOS: 'ios' }),
    secureStore: () => ({
        getItemAsync: async (key: string) => secureStoreValues.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => {
            if (secureStoreWriteError) throw secureStoreWriteError;
            secureStoreValues.set(key, value);
            secureStoreWriteObserver?.();
        },
        deleteItemAsync: async (key: string) => {
            if (secureStoreDeleteError) throw secureStoreDeleteError;
            secureStoreValues.delete(key);
        },
    }),
});

vi.mock('@/sync/http/client', () => ({
    createServerFetchAtEndpoint: (input: unknown) => createServerFetchAtEndpointMock(input),
    serverFetch: vi.fn(),
}));

vi.mock('@/sync/runtime/nativeIrohTunnels/runtime', () => ({
    acquireIrohHomeRuntimeOrigin: (input: unknown) => acquireIrohHomeRuntimeOriginMock(input),
}));

let continueHomeLoginEnrollment: typeof import('./homeLoginApproval')['continueHomeLoginEnrollment'];
let TokenStorage: typeof import('@/auth/storage/tokenStorage')['TokenStorage'];
let serverProfiles: typeof import('@/sync/domains/server/serverProfiles');
let setCredentialsForServerUrlMock: MockInstance<typeof TokenStorage.setCredentialsForServerUrlWithRollback>;
let adoptHomeProfileMock: MockInstance<typeof import('@/sync/domains/server/serverProfiles').adoptHomeProfile>;
let preflightHomeProfileAdoptionMock: MockInstance<typeof import('@/sync/domains/server/serverProfiles').preflightHomeProfileAdoption>;
let reconcileServerProfileHomeConnectionDescriptorMock: MockInstance<typeof import('@/sync/domains/server/serverProfiles').reconcileServerProfileHomeConnectionDescriptor>;

function json(status: number, payload: unknown): Response {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

let kem: XWingDraft11Kem;
let keyPair: XWingDraft11Recipient;

function sealRawCredential(
    plaintext: Uint8Array,
    recipientPublicKey: Uint8Array,
    approvalId?: string,
    assertion = ASSERTION,
): string {
    return encodeBase64(sealXWingBoxV1({
        purpose: 'home-directory-approval',
        plaintext,
        recipientPublicKey,
        context: new TextEncoder().encode(JSON.stringify({
            accountId: 'home-account',
            admissionId: getHomeLoginAdmissionId(assertion, approvalId),
            direction: 'home-to-requester',
            homeId: HOME_B.homeServerIdentityId,
        })),
        kem,
        randomBytes: getRandomBytes,
    }), 'base64url');
}

function sealCredentialPayload(token: string, recipientPublicKey: Uint8Array, approvalId?: string, assertion = ASSERTION): string {
    return sealRawCredential(new TextEncoder().encode(JSON.stringify({ token })), recipientPublicKey, approvalId, assertion);
}

function sealInvalidCredentialPayload(payload: unknown, recipientPublicKey: Uint8Array): string {
    return sealRawCredential(new TextEncoder().encode(JSON.stringify(payload)), recipientPublicKey);
}

const HOME_B: AccountDirectoryHomeEntryV1 = {
    v: 1,
    homeServerIdentityId: 'srv_home_b',
    canonicalServerUrl: 'https://home-b.test',
    label: 'Home B',
    preferred: false,
    connectionDescriptor: {
        v: 1,
        homeServerIdentityId: 'srv_home_b',
        canonicalServerUrl: 'https://home-b.test',
        revision: 1,
        endpoints: [{ kind: 'https', url: 'https://home-b.test' }],
    },
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_001,
};

let ASSERTION: HomeLoginAssertionV1 = {
    v: 1,
    purpose: 'happier.home-login',
    issuerServerIdentityId: 'srv_dir_1',
    issuerSubjectId: 'account-1',
    audienceHomeServerIdentityId: 'srv_home_b',
    credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(HOME_B.connectionDescriptor),
    clientBoxPublicKeyBase64: '',
    issuedAtMs: Date.now() - 1_000,
    expiresAtMs: Date.now() + 120_000,
    keyId: 'a'.repeat(64),
    signatureBase64Url: 'A'.repeat(4412),
};

function assertionForHome(home: AccountDirectoryHomeEntryV1): HomeLoginAssertionV1 {
    return {
        ...ASSERTION,
        audienceHomeServerIdentityId: home.homeServerIdentityId,
        credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(
            home.connectionDescriptor,
        ),
    };
}

async function expectHomeCredential(
    expected: { token: string } | null,
    home: AccountDirectoryHomeEntryV1 = HOME_B,
): Promise<void> {
    await expect(TokenStorage.getCredentialsForServerUrl(
        home.connectionDescriptor.canonicalServerUrl,
        { serverId: home.homeServerIdentityId },
    )).resolves.toEqual(expected);
}

describe('Home login approval continuation (explicit target, Home-authoritative)', () => {
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    let localStorageHandle: LocalStorageMockHandle | null = null;

    beforeAll(async () => {
        await sodium.ready;
        kem = await loadXWingDraft11();
        keyPair = await createXWingDraft11Recipient(new Uint8Array(32).fill(69));
        ASSERTION = { ...ASSERTION, clientBoxPublicKeyBase64: encodeBase64(keyPair.publicKey) };
        localStorageHandle = installLocalStorageMock();
        ({ continueHomeLoginEnrollment } = await import('./homeLoginApproval'));
        ({ TokenStorage } = await import('@/auth/storage/tokenStorage'));
        serverProfiles = await import('@/sync/domains/server/serverProfiles');
    });

    beforeEach(() => {
        vi.stubGlobal('__DEV__', true);
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `home_login_approval_${Date.now()}_${Math.random()}`;
        secureStoreValues.clear();
        localStorageHandle!.store.clear();
        secureStoreWriteError = null;
        secureStoreDeleteError = null;
        secureStoreWriteObserver = null;
        setCredentialsForServerUrlMock = vi.spyOn(TokenStorage, 'setCredentialsForServerUrlWithRollback');
        adoptHomeProfileMock = vi.spyOn(serverProfiles, 'adoptHomeProfile');
        preflightHomeProfileAdoptionMock = vi.spyOn(serverProfiles, 'preflightHomeProfileAdoption');
        reconcileServerProfileHomeConnectionDescriptorMock = vi.spyOn(
            serverProfiles,
            'reconcileServerProfileHomeConnectionDescriptor',
        );
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                    homeConnectionDescriptor: HOME_B.connectionDescriptor,
                });
            }
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
        secureStoreWriteError = null;
        secureStoreDeleteError = null;
        secureStoreWriteObserver = null;
        vi.useRealTimers();
        vi.restoreAllMocks();
        endpointFetchMock.mockReset();
        createServerFetchAtEndpointMock.mockClear();
        irohReleaseMock.mockClear();
        acquireIrohHomeRuntimeOriginMock.mockReset();
        acquireIrohHomeRuntimeOriginMock.mockRejectedValue(new Error('native unavailable'));
    });

    afterAll(() => {
        localStorageHandle?.restore();
        localStorageHandle = null;
    });

    it('reports an unavailable shipped phone worker before adopting a protected Home credential', async () => {
        vi.stubGlobal('__DEV__', false);
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: HOME_B.homeServerIdentityId,
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('home-b-session-token', keyPair.publicKey),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        await expect(continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        })).resolves.toEqual({ kind: 'failed', reason: 'native_crypto_worker_unavailable' });
        await expectHomeCredential(null);
    });

    it('preserves the same assertion and approval id in an explicit resume operation', async () => {
        const sealedToken = sealCredentialPayload('home-b-session-token', keyPair.publicKey, 'approval-1');
        endpointFetchMock
            .mockResolvedValueOnce(json(202, {
                v: 1,
                outcome: 'approval_required',
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                approvalId: 'approval-1',
                deviceLabel: 'Phone',
                expiresAtMs: Date.now() + 60_000,
            }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealedToken,
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const pending = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-1',
        });

        expect(pending).toMatchObject({ kind: 'approval_required', approvalId: 'approval-1' });
        if (pending.kind !== 'approval_required') return;
        const result = await pending.resume();
        expect(result).toEqual({ kind: 'enrolled', homeServerIdentityId: 'srv_home_b' });
        expect(endpointFetchMock).toHaveBeenCalledTimes(2);
        expect(endpointFetchMock.mock.calls[0]?.[0]).toBe('/v1/auth/home-login');
        const firstBody = JSON.parse(String((endpointFetchMock.mock.calls[0]?.[1] as RequestInit).body));
        const secondBody = JSON.parse(String((endpointFetchMock.mock.calls[1]?.[1] as RequestInit).body));
        expect(firstBody.approvalId).toBe('approval-1');
        expect(firstBody.assertion).toEqual(secondBody.assertion);
        expect(secondBody.approvalId).toBe('approval-1');
        expect(serverProfiles.getServerProfileById(HOME_B.homeServerIdentityId)).toMatchObject({
            serverIdentityId: HOME_B.homeServerIdentityId,
            homeConnectionDescriptor: HOME_B.connectionDescriptor,
        });
        expect(serverProfiles.getServerProfileById(HOME_B.homeServerIdentityId))
            .not.toHaveProperty('descriptorProvenance');
        await expectHomeCredential({ token: 'home-b-session-token' });
    });

    it.each(['valid', 'wrong-home', 'wrong-account', 'wrong-exchange', 'wrong-recipient', 'retargeted-receipt'] as const)(
        'admits a %s X-Wing token only within the exact Directory approval', async (scenario) => {
            const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(91));
            const otherRecipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(92));
            const kem = await loadXWingDraft11();
            const assertion = { ...ASSERTION, clientBoxPublicKeyBase64: encodeBase64(recipient.publicKey) };
            const context = new TextEncoder().encode(JSON.stringify({
                accountId: scenario === 'wrong-account' || scenario === 'retargeted-receipt' ? 'different-home-account' : 'home-account',
                admissionId: scenario === 'wrong-exchange' ? 'approval-other' : 'approval-1',
                direction: 'home-to-requester',
                homeId: scenario === 'wrong-home' ? 'srv_home_other' : HOME_B.homeServerIdentityId,
            }));
            const sealedToken = encodeBase64(sealXWingBoxV1({
                purpose: 'home-directory-approval',
                plaintext: new TextEncoder().encode(JSON.stringify({ token: 'home-b-session-token' })),
                recipientPublicKey: scenario === 'wrong-recipient' ? otherRecipient.publicKey : recipient.publicKey,
                context,
                kem,
                randomBytes: getRandomBytes,
            }), 'base64url');
            endpointFetchMock
                .mockResolvedValueOnce(json(202, {
                    v: 1,
                    outcome: 'approval_required',
                    homeServerIdentityId: HOME_B.homeServerIdentityId,
                    homeAccountId: 'home-account',
                    approvalId: 'approval-1',
                    deviceLabel: 'Phone',
                    expiresAtMs: Date.now() + 60_000,
                }))
                .mockResolvedValueOnce(json(200, {
                    v: 1,
                    homeServerIdentityId: HOME_B.homeServerIdentityId,
                    homeAccountId: scenario === 'retargeted-receipt' ? 'different-home-account' : 'home-account',
                    sealedHomeTokenBase64Url: sealedToken,
                    issuedAtMs: Date.now() - 500,
                    expiresAtMs: Date.now() + 120_000,
                }));
            const pending = await continueHomeLoginEnrollment({
                home: HOME_B, clientSecretKey: recipient.secretKey, assertion,
            });
            expect(pending).toMatchObject({ kind: 'approval_required', approvalId: 'approval-1' });
            if (pending.kind !== 'approval_required') return;

            const result = await pending.resume();
            expect(result).toEqual(scenario === 'valid'
                ? { kind: 'enrolled', homeServerIdentityId: HOME_B.homeServerIdentityId }
                : { kind: 'failed' });
            await expectHomeCredential(scenario === 'valid' ? { token: 'home-b-session-token' } : null);
        },
    );

    it('rejects a conflicting authenticated descriptor before credential persistence', async () => {
        const advisoryHome = {
            ...HOME_B,
            canonicalServerUrl: 'https://directory-advisory-route.test',
            connectionDescriptor: {
                ...HOME_B.connectionDescriptor,
                canonicalServerUrl: 'https://directory-advisory-route.test',
                revision: 99,
                endpoints: [{ kind: 'https' as const, url: 'https://directory-advisory-route.test' }],
            },
        };
        const assertion = {
            ...ASSERTION,
            credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(
                advisoryHome.connectionDescriptor,
            ),
        };
        const authenticatedDescriptor = {
            ...HOME_B.connectionDescriptor,
            revision: 100,
            endpoints: [{
                kind: 'iroh' as const,
                endpointId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            }],
        };
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                    homeConnectionDescriptor: {
                        ...advisoryHome.connectionDescriptor,
                        revision: 100,
                    },
                });
            }
            if (path === '/v1/features/authenticated') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                    homeConnectionDescriptor: authenticatedDescriptor,
                });
            }
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload(
                'home-selected-token',
                keyPair.publicKey,
                undefined,
                assertion,
            ),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));
        await expect(continueHomeLoginEnrollment({
            home: advisoryHome,
            clientSecretKey: keyPair.secretKey,
            assertion,
        })).resolves.toMatchObject({
            kind: 'transport_unavailable',
            reason: 'home_observation_unavailable',
            resume: expect.any(Function),
            cancel: expect.any(Function),
        });

        expect(createServerFetchAtEndpointMock).toHaveBeenCalledWith(expect.objectContaining({
            endpointUrl: 'https://directory-advisory-route.test',
        }));
        expect(reconcileServerProfileHomeConnectionDescriptorMock).not.toHaveBeenCalled();
        expect(endpointFetchMock).toHaveBeenCalledOnce();
        expect(preflightHomeProfileAdoptionMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('retains an explicit retry after authenticated descriptor reconciliation conflicts', async () => {
        const approvalExpiresAtMs = Date.now() + 40_000;
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('home-reconcile-token', keyPair.publicKey, 'approval-reconciliation-conflict'),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));
        reconcileServerProfileHomeConnectionDescriptorMock.mockResolvedValueOnce({
            kind: 'conflict',
            code: 'identity_mismatch',
            profile: null,
        });

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-reconciliation-conflict',
            approvalExpiresAtMs,
        });

        expect(result).toMatchObject({
            kind: 'transport_unavailable',
            reason: 'home_observation_unavailable',
            resume: expect.any(Function),
            cancel: expect.any(Function),
        });
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
        if (result.kind !== 'transport_unavailable' || !result.resume) return;
        vi.useFakeTimers();
        vi.setSystemTime(approvalExpiresAtMs);
        await expect(result.resume()).resolves.toEqual({ kind: 'expired' });
        expect(endpointFetchMock).toHaveBeenCalledOnce();
    });

    it('rejects an assertion whose signed destination does not match the exact Directory entry before transport', async () => {

        await expect(continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: {
                ...ASSERTION,
                credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1({
                    ...HOME_B.connectionDescriptor,
                    canonicalServerUrl: 'https://attacker.test',
                    endpoints: [{ kind: 'https', url: 'https://attacker.test' }],
                }),
            },
        })).resolves.toEqual({ kind: 'failed' });

        expect(createServerFetchAtEndpointMock).not.toHaveBeenCalled();
        expect(acquireIrohHomeRuntimeOriginMock).not.toHaveBeenCalled();
        expect(endpointFetchMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('preserves Directory authentication and returns an explicit retry when Home observation is unavailable', async () => {
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features') return json(503, { error: 'temporarily_unavailable' });
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);

        const unavailable = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(unavailable).toMatchObject({
            kind: 'transport_unavailable',
            reason: 'home_observation_unavailable',
            resume: expect.any(Function),
            cancel: expect.any(Function),
        });
        expect(endpointFetchMock).not.toHaveBeenCalled();
        expect(reconcileServerProfileHomeConnectionDescriptorMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();

        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                    homeConnectionDescriptor: HOME_B.connectionDescriptor,
                });
            }
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('home-b-retried-token', keyPair.publicKey),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));
        if (unavailable.kind !== 'transport_unavailable' || !unavailable.resume) return;

        await expect(unavailable.resume()).resolves.toEqual({
            kind: 'enrolled',
            homeServerIdentityId: 'srv_home_b',
        });
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
    });

    it('retains an unavailable Home observation when the initiating screen unmounts during the probe', async () => {
        let initiatingScreenCancelled = false;
        let releaseObservation!: () => void;
        const observationGate = new Promise<void>((resolve) => {
            releaseObservation = resolve;
        });
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                await observationGate;
                return json(503, { error: 'temporarily_unavailable' });
            }
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);

        const enrollment = continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            shouldCancel: () => initiatingScreenCancelled,
        });
        await vi.waitFor(() => expect(createServerFetchAtEndpointMock).toHaveBeenCalledOnce());
        initiatingScreenCancelled = true;
        releaseObservation();

        await expect(enrollment).resolves.toMatchObject({
            kind: 'transport_unavailable',
            reason: 'home_observation_unavailable',
            resume: expect.any(Function),
            cancel: expect.any(Function),
        });
        expect(endpointFetchMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('fails closed before redemption when the observed Home identity differs from the selected target', async () => {
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_attacker' } },
                    homeConnectionDescriptor: {
                        ...HOME_B.connectionDescriptor,
                        homeServerIdentityId: 'srv_attacker',
                    },
                });
            }
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);

        await expect(continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        })).resolves.toEqual({ kind: 'failed' });

        expect(endpointFetchMock).not.toHaveBeenCalled();
        expect(reconcileServerProfileHomeConnectionDescriptorMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('rejects a published descriptor whose credential destination differs from the signed assertion', async () => {
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                    homeConnectionDescriptor: {
                        ...HOME_B.connectionDescriptor,
                        canonicalServerUrl: 'https://attacker.test',
                        endpoints: [{ kind: 'https', url: 'https://attacker.test' }],
                    },
                });
            }
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);

        await expect(continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        })).resolves.toEqual({ kind: 'failed' });

        expect(reconcileServerProfileHomeConnectionDescriptorMock).not.toHaveBeenCalled();
        expect(endpointFetchMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('does not redeem after cancellation arrives while Home observation is pending', async () => {
        let cancelled = false;
        let finishObservation!: () => void;
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path !== '/v1/features') return await endpointFetchMock(path, ...args);
            await new Promise<void>((resolve) => {
                finishObservation = resolve;
            });
            return json(200, {
                features: {},
                capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                homeConnectionDescriptor: HOME_B.connectionDescriptor,
            });
        }) as typeof endpointFetchMock);
        endpointFetchMock.mockResolvedValueOnce(json(202, {
            v: 1,
            outcome: 'approval_required',
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            approvalId: 'must-not-be-created',
            deviceLabel: null,
            expiresAtMs: Date.now() + 60_000,
        }));

        const result = continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            shouldCancel: () => cancelled,
        });
        await vi.waitFor(() => {
            expect(createServerFetchAtEndpointMock).toHaveBeenCalledTimes(1);
        });
        cancelled = true;
        finishObservation();

        await expect(result).resolves.toEqual({ kind: 'cancelled' });
        expect(endpointFetchMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('keeps a Home approval continuation resumable after its initiating screen unmounts', async () => {
        let initiatingScreenCancelled = false;
        endpointFetchMock
            .mockResolvedValueOnce(json(202, {
                v: 1,
                outcome: 'approval_required',
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                approvalId: 'approval-screen-transition',
                deviceLabel: null,
                expiresAtMs: Date.now() + 60_000,
            }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealCredentialPayload('home-b-screen-transition-token', keyPair.publicKey, 'approval-screen-transition'),
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const pending = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            shouldCancel: () => initiatingScreenCancelled,
        });
        expect(pending.kind).toBe('approval_required');
        if (pending.kind !== 'approval_required') return;

        initiatingScreenCancelled = true;
        await expect(pending.resume()).resolves.toEqual({
            kind: 'enrolled',
            homeServerIdentityId: 'srv_home_b',
        });
        expect(endpointFetchMock).toHaveBeenCalledTimes(2);
    });

    it('publishes the detached approval continuation when initiating cancellation flips after redemption resolves', async () => {
        let initiatingScreenCancelled = false;
        endpointFetchMock.mockImplementationOnce(async () => {
            initiatingScreenCancelled = true;
            return json(202, {
                v: 1,
                outcome: 'approval_required',
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                approvalId: 'approval-publication-race',
                deviceLabel: null,
                expiresAtMs: Date.now() + 60_000,
            });
        });

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            shouldCancel: () => initiatingScreenCancelled,
        });

        expect(result).toMatchObject({
            kind: 'approval_required',
            homeServerIdentityId: 'srv_home_b',
            approvalId: 'approval-publication-race',
        });
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('redeems and stores a destination-bound credential through the selected Iroh EndpointId', async () => {
        const endpointId = 'a'.repeat(64);
        acquireIrohHomeRuntimeOriginMock.mockResolvedValueOnce({
            leaseId: 'lease-home-b',
            status: 'ready',
            homeServerIdentityId: 'srv_home_b',
            runtimeOrigin: 'http://127.0.0.1:45991',
            endpointId,
            release: irohReleaseMock,
        });
        const home = {
            ...HOME_B,
            connectionDescriptor: {
                ...HOME_B.connectionDescriptor,
                canonicalServerUrl: 'http://localhost:3010',
                endpoints: [{ kind: 'iroh' as const, endpointId }],
            },
        };
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                    homeConnectionDescriptor: home.connectionDescriptor,
                });
            }
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('home-b-iroh-token', keyPair.publicKey, undefined, assertionForHome(home)),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home,
            clientSecretKey: keyPair.secretKey,
            assertion: assertionForHome(home),
        });

        expect(result).toEqual({ kind: 'enrolled', homeServerIdentityId: 'srv_home_b' });
        expect(acquireIrohHomeRuntimeOriginMock).toHaveBeenCalledTimes(1);
        expect(irohReleaseMock).toHaveBeenCalledTimes(1);
        expect(createServerFetchAtEndpointMock).toHaveBeenCalledWith(expect.objectContaining({
            endpointUrl: 'http://localhost:3010',
            runtimeOrigin: 'http://127.0.0.1:45991',
            serverId: 'srv_home_b',
        }));
        expect(endpointFetchMock).toHaveBeenCalledOnce();
        expect(serverProfiles.getServerProfileById(home.homeServerIdentityId)).toMatchObject({
            serverIdentityId: home.homeServerIdentityId,
            homeConnectionDescriptor: home.connectionDescriptor,
        });
        expect(serverProfiles.getServerProfileById(home.homeServerIdentityId))
            .not.toHaveProperty('descriptorProvenance');
        await expectHomeCredential({ token: 'home-b-iroh-token' }, home);
    });

    it('releases a transport acquired after the enrollment attempt was cancelled', async () => {
        let cancelled = false;
        const home = {
            ...HOME_B,
            connectionDescriptor: {
                ...HOME_B.connectionDescriptor,
                canonicalServerUrl: 'http://localhost:3010',
                endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
            },
        };
        const acquisition = {
            finish: null as ((lease: {
                leaseId: string;
                status: 'ready';
                homeServerIdentityId: string;
                runtimeOrigin: string;
                endpointId: string;
                release: typeof irohReleaseMock;
            }) => void) | null,
        };
        acquireIrohHomeRuntimeOriginMock.mockImplementationOnce(async () => await new Promise((resolve) => {
            acquisition.finish = resolve;
        }));

        const resultPromise = continueHomeLoginEnrollment({
            home,
            clientSecretKey: keyPair.secretKey,
            assertion: assertionForHome(home),
            shouldCancel: () => cancelled,
        });

        await vi.waitFor(() => expect(acquisition.finish).not.toBeNull());
        cancelled = true;
        acquisition.finish?.({
            leaseId: 'lease-cancelled-after-acquire',
            status: 'ready',
            homeServerIdentityId: 'srv_home_b',
            runtimeOrigin: 'http://127.0.0.1:45991',
            endpointId: 'a'.repeat(64),
            release: irohReleaseMock,
        });

        await expect(resultPromise).resolves.toEqual({ kind: 'cancelled' });
        expect(irohReleaseMock).toHaveBeenCalledTimes(1);
        expect(endpointFetchMock).not.toHaveBeenCalled();
    });

    it('reports failure without credential-bearing profile adoption when explicit-target storage fails', async () => {
        secureStoreWriteError = new Error('secure store unavailable');
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('home-b-session-token', keyPair.publicKey, 'approval-storage-failure'),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-storage-failure',
        });

        expect(result).toEqual({ kind: 'failed' });
        await expectHomeCredential(null);
        expect(serverProfiles.getServerProfileById(HOME_B.homeServerIdentityId)).toMatchObject({
            serverIdentityId: HOME_B.homeServerIdentityId,
            homeConnectionDescriptor: HOME_B.connectionDescriptor,
        });
    });

    it('does not persist a Home credential when authenticated descriptor observation is unavailable', async () => {
        createServerFetchAtEndpointMock.mockImplementation(() => (async (path: string, ...args: unknown[]) => {
            if (path === '/v1/features') {
                return json(200, {
                    features: {},
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } },
                    homeConnectionDescriptor: HOME_B.connectionDescriptor,
                });
            }
            if (path === '/v1/features/authenticated') return json(503, { error: 'temporarily_unavailable' });
            return await endpointFetchMock(path, ...args);
        }) as typeof endpointFetchMock);
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('home-b-stored-token', keyPair.publicKey),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });
        expect(result).toMatchObject({
            kind: 'transport_unavailable',
            reason: 'home_observation_unavailable',
        });
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
        expect(reconcileServerProfileHomeConnectionDescriptorMock).not.toHaveBeenCalled();
    });

    it('preserves target and rollback uncertainty for a partial credential/adoption commit', async () => {
        const rollbackError = new Error('secure store rollback failed');
        let cancelled = false;
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('partially-stored-token', keyPair.publicKey),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));
        secureStoreWriteObserver = () => {
            secureStoreWriteObserver = null;
            secureStoreDeleteError = rollbackError;
            cancelled = true;
        };

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            shouldCancel: () => cancelled,
        });

        expect(result).toMatchObject({
            kind: 'partial_commit',
            homeServerIdentityId: 'srv_home_b',
            canonicalServerUrl: 'https://home-b.test',
            error: {
                adoptionError: { message: 'Home credential adoption cancelled' },
                rollbackOutcome: { kind: 'failed', error: rollbackError },
            },
        });
        expect(result).not.toEqual({ kind: 'failed' });
    });

    it('finishes a retained profile on explicit retry without redeeming the assertion again', async () => {
        serverProfiles.resetServerProfilesRuntimeForTests();
        const retainedToken = 'retained-home-profile-token';
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload(retainedToken, keyPair.publicKey),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));
        const { MMKV } = await import('react-native-mmkv');
        const read = MMKV.prototype.getString;
        const persist = MMKV.prototype.set;
        let failProfileWrite = false;
        let rejectedProfileWrite = false;
        const profileStorageKey = (key: string) => key.endsWith('server-state-v1');
        const failNextProfileWrite = (key: string) => {
            if (failProfileWrite && profileStorageKey(key)) {
                rejectedProfileWrite = true;
                throw new Error('profile storage unavailable');
            }
        };
        vi.spyOn(MMKV.prototype, 'getString').mockImplementation(function (this: InstanceType<typeof MMKV>, key) {
            const value = read.call(this, key);
            // An older serialization gives the final adoption a profile write even when
            // the authenticated observation already recorded the exact descriptor.
            return failProfileWrite && profileStorageKey(key) && value ? ` ${value}` : value;
        });
        vi.spyOn(MMKV.prototype, 'set').mockImplementation(function (this: InstanceType<typeof MMKV>, key, value) {
            failNextProfileWrite(key);
            persist.call(this, key, value);
        });
        const afterCredentialWrite = () => {
            secureStoreWriteObserver = null;
            failProfileWrite = true;
            secureStoreDeleteError = new Error('secure store rollback failed');
        };
        secureStoreWriteObserver = afterCredentialWrite;

        const outcome: { value?: Awaited<ReturnType<typeof continueHomeLoginEnrollment>> } = {};
        const removeItem = localStorageHandle!.removeItemMock.getMockImplementation()!;
        await localStorageHandle!.getItemMock.withImplementation((key) => {
            const value = localStorageHandle!.store.get(key) ?? null;
            return failProfileWrite && profileStorageKey(key) && value ? ` ${value}` : value;
        }, async () => {
            await localStorageHandle!.setItemMock.withImplementation((key, value) => {
                failNextProfileWrite(key);
                localStorageHandle!.store.set(key, value);
                if (value.includes(retainedToken)) afterCredentialWrite();
            }, async () => {
                await localStorageHandle!.removeItemMock.withImplementation((key) => {
                    if (localStorageHandle!.store.get(key)?.includes(retainedToken)) throw new Error('storage rollback failed');
                    removeItem(key);
                }, async () => {
                    outcome.value = await continueHomeLoginEnrollment({
                        home: HOME_B, clientSecretKey: keyPair.secretKey, assertion: ASSERTION,
                    });
                });
            });
        });
        const result = outcome.value;
        expect(result).toMatchObject({ kind: 'partial_commit', resume: expect.any(Function) });
        expect(rejectedProfileWrite).toBe(true);
        if (result?.kind !== 'partial_commit' || typeof result.resume !== 'function') return;
        await expectHomeCredential({ token: retainedToken });

        failProfileWrite = false;
        await expect(result.resume()).resolves.toEqual({ kind: 'enrolled', homeServerIdentityId: 'srv_home_b' });
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        await expectHomeCredential({ token: retainedToken });
    });

    it('never sends Account Service credentials and never stores a token while approval is still pending', async () => {
        endpointFetchMock.mockResolvedValue(json(202, {
            v: 1,
            outcome: 'approval_required',
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            approvalId: 'approval-2',
            deviceLabel: 'Phone',
            expiresAtMs: Date.now() + 40_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-2',
            approvalExpiresAtMs: Date.now() + 40_000,
        });

        expect(result).toMatchObject({ kind: 'approval_required', approvalId: 'approval-2' });
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
        // Redemption at the target Home must never carry Account Service credentials.
        for (const call of createServerFetchAtEndpointMock.mock.calls) {
            expect(call[0]).toMatchObject({ credentials: null });
        }
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
    });

    it('fails closed when the sealed token names a different Home than the target descriptor', async () => {
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_other',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('other-home-token', keyPair.publicKey, 'approval-3'),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-3',
        });

        expect(result.kind).toBe('failed');
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('fails closed when the sealed token cannot be opened by this client key', async () => {
        const otherKey = await createXWingDraft11Recipient(new Uint8Array(32).fill(70));
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealCredentialPayload('token-for-someone-else', otherKey.publicKey, 'approval-4'),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-4',
        });

        expect(result.kind).toBe('failed');
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('retains assertion and key across an initial transient redemption until one explicit resume', async () => {
        endpointFetchMock
            .mockResolvedValueOnce(json(503, { error: 'home_unavailable' }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealCredentialPayload('home-b-after-initial-retry', keyPair.publicKey),
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(result).toMatchObject({
            kind: 'transport_unavailable',
            reason: 'request_failed',
            resume: expect.any(Function),
            cancel: expect.any(Function),
        });
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        if (result.kind !== 'transport_unavailable' || !result.resume) return;

        await expect(result.resume()).resolves.toEqual({
            kind: 'enrolled',
            homeServerIdentityId: 'srv_home_b',
        });
        expect(endpointFetchMock).toHaveBeenCalledTimes(2);
        const firstBody = JSON.parse(String((endpointFetchMock.mock.calls[0]?.[1] as RequestInit).body));
        const secondBody = JSON.parse(String((endpointFetchMock.mock.calls[1]?.[1] as RequestInit).body));
        expect(secondBody.assertion).toEqual(firstBody.assertion);
    });

    it('single-flights concurrent resume calls for one retained initial attempt', async () => {
        const redemption = { release: null as (() => void) | null };
        endpointFetchMock
            .mockResolvedValueOnce(json(503, { error: 'home_unavailable' }))
            .mockImplementationOnce(async () => {
                await new Promise<void>((resolve) => { redemption.release = resolve; });
                return json(202, {
                    v: 1,
                    outcome: 'approval_required',
                    homeServerIdentityId: 'srv_home_b',
                    homeAccountId: 'home-account',
                    approvalId: 'approval-single-flight',
                    deviceLabel: 'Phone',
                    expiresAtMs: Date.now() + 60_000,
                });
            });

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });
        if (result.kind !== 'transport_unavailable' || !result.resume) {
            throw new Error('expected a resumable transient continuation');
        }

        const firstResume = result.resume();
        const secondResume = result.resume();
        expect(secondResume).toBe(firstResume);
        await vi.waitFor(() => expect(endpointFetchMock).toHaveBeenCalledTimes(2));
        redemption.release?.();
        await expect(firstResume).resolves.toMatchObject({
            kind: 'approval_required',
            approvalId: 'approval-single-flight',
        });
        await expect(secondResume).resolves.toMatchObject({
            kind: 'approval_required',
            approvalId: 'approval-single-flight',
        });
        expect(endpointFetchMock).toHaveBeenCalledTimes(2);
    });

    it('keeps an initial transient continuation resumable after its initiating screen unmounts', async () => {
        let initiatingScreenCancelled = false;
        endpointFetchMock
            .mockResolvedValueOnce(json(503, { error: 'home_unavailable' }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealCredentialPayload('home-b-after-unmount', keyPair.publicKey),
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            shouldCancel: () => initiatingScreenCancelled,
        });
        expect(result).toMatchObject({ kind: 'transport_unavailable', reason: 'request_failed' });
        if (result.kind !== 'transport_unavailable' || !result.resume) return;

        initiatingScreenCancelled = true;
        await expect(result.resume()).resolves.toEqual({
            kind: 'enrolled',
            homeServerIdentityId: 'srv_home_b',
        });
        expect(endpointFetchMock).toHaveBeenCalledTimes(2);
    });

    it('stops a detached initial transient continuation through its own cancel owner', async () => {
        endpointFetchMock
            .mockResolvedValueOnce(json(503, { error: 'home_unavailable' }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealCredentialPayload('must-not-be-consumed', keyPair.publicKey),
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });
        if (result.kind !== 'transport_unavailable' || !result.resume || !result.cancel) {
            throw new Error('expected a resumable transient continuation');
        }

        await expect(result.cancel()).resolves.toEqual({ kind: 'cancelled' });
        await expect(result.resume()).resolves.toEqual({ kind: 'cancelled' });
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('does not let retained screen-unmount immunity outlive Account credential custody', async () => {
        let initiatingScreenCancelled = false;
        let credentialCustodyIsCurrent = true;
        endpointFetchMock
            .mockResolvedValueOnce(json(503, { error: 'home_unavailable' }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealCredentialPayload('must-not-be-consumed', keyPair.publicKey),
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            shouldCancel: () => initiatingScreenCancelled,
            credentialCustodyIsCurrent: () => credentialCustodyIsCurrent,
        });
        if (result.kind !== 'transport_unavailable' || !result.resume) {
            throw new Error('expected a resumable transient continuation');
        }

        initiatingScreenCancelled = true;
        credentialCustodyIsCurrent = false;
        await expect(result.resume()).resolves.toEqual({ kind: 'cancelled' });
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('retains approval state across a transient resume and retries through a fresh transport', async () => {
        endpointFetchMock
            .mockResolvedValueOnce(json(202, {
                v: 1,
                outcome: 'approval_required',
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                approvalId: 'approval-transient',
                deviceLabel: 'Phone',
                expiresAtMs: Date.now() + 60_000,
            }))
            .mockResolvedValueOnce(json(503, { error: 'home_unavailable' }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealCredentialPayload('home-b-after-retry', keyPair.publicKey, 'approval-transient'),
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const first = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });
        expect(first).toMatchObject({ kind: 'approval_required', approvalId: 'approval-transient' });
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        if (first.kind !== 'approval_required') return;

        const second = await first.resume();
        expect(second).toMatchObject({ kind: 'transport_unavailable', resume: expect.any(Function) });
        expect(endpointFetchMock).toHaveBeenCalledTimes(2);
        if (second.kind !== 'transport_unavailable' || !second.resume) return;

        await expect(second.resume()).resolves.toEqual({
            kind: 'enrolled',
            homeServerIdentityId: 'srv_home_b',
        });
        expect(endpointFetchMock).toHaveBeenCalledTimes(3);
        const firstBody = JSON.parse(String((endpointFetchMock.mock.calls[0]?.[1] as RequestInit).body));
        const secondBody = JSON.parse(String((endpointFetchMock.mock.calls[1]?.[1] as RequestInit).body));
        const thirdBody = JSON.parse(String((endpointFetchMock.mock.calls[2]?.[1] as RequestInit).body));
        expect(secondBody.assertion).toEqual(firstBody.assertion);
        expect(thirdBody).toEqual(secondBody);
    });

    it('does not retry a terminal Home rejection', async () => {
        endpointFetchMock
            .mockResolvedValueOnce(json(403, { error: 'approval_rejected' }))
            .mockResolvedValueOnce(json(200, {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                homeAccountId: 'home-account',
                sealedHomeTokenBase64Url: sealCredentialPayload('must-not-be-consumed', keyPair.publicKey),
                issuedAtMs: Date.now() - 500,
                expiresAtMs: Date.now() + 120_000,
            }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-terminal',
        });

        expect(result).toEqual({ kind: 'rejected' });
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it.each([
        ['approval_expired', 'expired'],
        ['approval_invalid', 'failed'],
        ['invalid_audience', 'failed'],
    ] as const)('maps terminal %s without retry or credential mutation', async (error, kind) => {
        endpointFetchMock
            .mockResolvedValueOnce(json(401, { error }))
            .mockResolvedValueOnce(json(200, { unexpected: true }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-terminal',
        });

        if (kind === 'expired') {
            expect(result).toEqual({ kind: 'expired' });
        } else {
            expect(result).toMatchObject({
                kind: 'failed',
                error: {
                    name: 'AccountDirectoryRequestError',
                    status: 401,
                    code: error,
                    transient: false,
                },
            });
        }
        expect(endpointFetchMock).toHaveBeenCalledTimes(1);
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('does not classify an arbitrary error containing expired as protocol expiry', async () => {
        endpointFetchMock.mockResolvedValueOnce(json(401, { error: 'attacker_controlled_expired' }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(result).toMatchObject({
            kind: 'failed',
            error: {
                name: 'AccountDirectoryRequestError',
                status: 401,
                transient: false,
            },
        });
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('returns a typed transport blocker for an Iroh-only non-focused Home', async () => {
        acquireIrohHomeRuntimeOriginMock.mockRejectedValueOnce(
            Object.assign(new Error('native unavailable'), { name: 'IrohError', code: 'unavailable' }),
        );
        const home = {
            ...HOME_B,
            connectionDescriptor: {
                ...HOME_B.connectionDescriptor,
                endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
            },
        };
        const result = await continueHomeLoginEnrollment({
            home,
            clientSecretKey: keyPair.secretKey,
            assertion: assertionForHome(home),
        });

        expect(result).toMatchObject({
            kind: 'transport_unavailable',
            reason: 'iroh_transport_unavailable',
            resume: expect.any(Function),
            cancel: expect.any(Function),
        });
        expect(createServerFetchAtEndpointMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
    });

    it('propagates a failed-closed Iroh transport reason without collapsing it', async () => {
        acquireIrohHomeRuntimeOriginMock.mockRejectedValueOnce(
            Object.assign(new Error('identity mismatch'), { name: 'IrohError', code: 'identity_mismatch' }),
        );
        const home = {
            ...HOME_B,
            connectionDescriptor: {
                ...HOME_B.connectionDescriptor,
                endpoints: [
                    { kind: 'iroh' as const, endpointId: 'a'.repeat(64) },
                    { kind: 'https' as const, url: 'https://home-b.test' },
                ],
            },
        };

        const result = await continueHomeLoginEnrollment({
            home,
            clientSecretKey: keyPair.secretKey,
            assertion: assertionForHome(home),
        });

        expect(result).toEqual({
            kind: 'transport_unavailable',
            reason: 'iroh_transport_failed_closed',
        });
        expect(endpointFetchMock).not.toHaveBeenCalled();
    });

    it('rejects malformed UTF-8 token bytes before persistence', async () => {
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealRawCredential(
                // A non-fatal decoder would replace 0xff and leave valid JSON.
                new Uint8Array([
                    0x7b, 0x22, 0x74, 0x6f, 0x6b, 0x65, 0x6e,
                    0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d,
                ]), keyPair.publicKey,
            ),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(result).toEqual({ kind: 'failed' });
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('fails closed on a legacy credential wrapper with zero credential write or profile mutation', async () => {
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealInvalidCredentialPayload(
                { credentials: { token: 'legacy-wrapped-token' } },
                keyPair.publicKey,
            ),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(result).toEqual({ kind: 'failed' });
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
        expect(preflightHomeProfileAdoptionMock).not.toHaveBeenCalled();
    });

    it('rejects an unbound legacy credential envelope before persistence', async () => {
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealInvalidCredentialPayload(
                { token: 'legacy-token', secret: 'legacy-secret' },
                keyPair.publicKey,
            ),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(result).toEqual({ kind: 'failed' });
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it.each([
        ['data-key credentials', {
            v: 1,
            credentials: {
                token: 'forged-home-token',
                encryption: { publicKey: 'forged-public-key', machineKey: 'forged-machine-key' },
            },
            connectionDescriptor: HOME_B.connectionDescriptor,
        }],
        ['an unknown field', {
            v: 1,
            credentials: { token: 'forged-home-token' },
            connectionDescriptor: HOME_B.connectionDescriptor,
            futureAuthority: true,
        }],
    ])('rejects sealed %s at the coupled redemption boundary', async (_label, payload) => {
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealInvalidCredentialPayload(payload, keyPair.publicKey),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(result).toEqual({ kind: 'failed' });
        expect(adoptHomeProfileMock).not.toHaveBeenCalled();
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('keeps the sealed token bounded and fails closed on oversized material', async () => {
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: encodeBase64(
                new Uint8Array(ACCOUNT_DIRECTORY_MAX_SEALED_TOKEN_BYTES + 1).fill(1),
                'base64url',
            ),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
            approvedHomeAccountId: 'home-account',
            approvalId: 'approval-9',
        });

        expect(result.kind).toBe('failed');
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });

    it('fails closed when decrypted credential plaintext exceeds the protocol bound', async () => {
        endpointFetchMock.mockResolvedValueOnce(json(200, {
            v: 1,
            homeServerIdentityId: 'srv_home_b',
            homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: sealInvalidCredentialPayload(
                { token: 't'.repeat(ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES) },
                keyPair.publicKey,
            ),
            issuedAtMs: Date.now() - 500,
            expiresAtMs: Date.now() + 120_000,
        }));

        const result = await continueHomeLoginEnrollment({
            home: HOME_B,
            clientSecretKey: keyPair.secretKey,
            assertion: ASSERTION,
        });

        expect(result.kind).toBe('failed');
        expect(setCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });
});
