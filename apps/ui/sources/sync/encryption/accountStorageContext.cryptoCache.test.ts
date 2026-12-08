import { afterEach, describe, expect, it, vi } from 'vitest';
import * as accountScopedCipher from '@happier-dev/protocol/crypto/accountScopedCipher';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createCapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import type { ServerFetchOptions } from '@/sync/http/client';
import { admitHomeCredential } from '@/sync/runtime/orchestration/homeAccountChange';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resolveAccountStorageContextForDisclosure } from './accountStorageContext';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);

afterEach(async () => {
    invalidateAccountEncryptionModeCache();
    await home.reset();
    resetRuntimeFetch();
    vi.restoreAllMocks();
});

describe('resolveAccountStorageContext crypto snapshot retention', () => {
    it('derives the Curve25519 Account keypair once across repeated disclosure reads when readTransport carries serverId', async () => {
        const accountId = 'acct-storage-crypto-cache';
        const serverUrl = 'https://storage-crypto-cache.test';
        const secret = new Uint8Array(32).fill(42);
        const credentials: AuthCredentials = {
            token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url'),
        };
        const expectedFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            accountScopedCipher.createAccountScopedCryptoMaterialSnapshotV1({
                accountEncryptionMode: 'e2ee',
                material: { type: 'legacy', secret },
            }).contentPublicKeyFingerprint,
        );

        const serverId = await home.addHome({
            name: 'Crypto Cache Home',
            serverUrl,
            accountId,
            credentials,
            currentAccount: true,
            accountEncryptionMode: 'e2ee',
        });
        admitHomeCredential(serverId, credentials);
        home.answer(serverId, 'GET /v1/account/encryption/currentness', {
            body: {
                mode: 'e2ee',
                version: 1,
                signingKeyFingerprint: 'sig-fp',
                contentKeyFingerprint: expectedFingerprint,
                updatedAt: 1,
            },
        });
        setRuntimeFetch(home.request);

        function preparedRequest(path: string, init?: RequestInit, options?: ServerFetchOptions): Promise<Response>;
        function preparedRequest<T>(
            path: string,
            init: RequestInit | undefined,
            options: ServerFetchOptions | undefined,
            consumeResponse: (response: Response) => Promise<T>,
        ): Promise<T>;
        async function preparedRequest<T>(
            path: string,
            init?: RequestInit,
            _options?: ServerFetchOptions,
            consumeResponse?: (response: Response) => Promise<T>,
        ): Promise<Response | T> {
            const response = await home.request(new URL(path, serverUrl), init);
            return consumeResponse ? await consumeResponse(response) : response;
        }

        const readTransport = createCapturedServerReadTransport({
            serverId,
            credentials,
            prepared: {
                endpointUrl: serverUrl,
                generation: 1,
                request: preparedRequest,
            },
        });

        const fakeEncryption = { decryptRaw: async (v: string) => v };
        const deriveSpy = vi.spyOn(accountScopedCipher, 'createAccountScopedCryptoMaterialSnapshotV1');

        for (let i = 0; i < 5; i += 1) {
            const ctx = await resolveAccountStorageContextForDisclosure(credentials, {
                encryption: fakeEncryption,
                readTransport,
                request: (path, init) => home.request(new URL(path, serverUrl), init),
            });
            expect(ctx.mode).toBe('e2ee');
        }

        // Keypair derivation (crypto_scalarmult) must run once and then hit derivedSnapshots cache.
        expect(deriveSpy).toHaveBeenCalledTimes(1);
    });
});
