import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeHex } from 'privacy-kit';
import type { AccountEncryptionMigrateUnsignedRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';

import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { installDisconnectedServerSocketBoundary } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { resetRuntimeFetch, setRuntimeFetch } from '../../../../ui/sources/utils/system/runtimeFetch';

vi.mock('socket.io-client', async importOriginal =>
    (await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('../../../../ui/sources/modal', async () => (await import('../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock().module);
installDisconnectedServerSocketBoundary();

const assertEmpty = { action: 'assert_empty' as const };

/** The App holds the Account's identity from its connection; a change on the Home never reaches it. */
describe('an Account KV write from an App holding the Account identity', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'kv-app-held-identity-', initAuth: true, initEncrypt: true, initFiles: true, env: {
            HAPPIER_SERVER_IDENTITY_ID: 'srv_kv_app_held_identity', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', AUTH_REQUIRED_LOGIN_PROVIDERS: '',
        } });
        await loadSyncSingletonForTests();
    }, 300_000);
    afterAll(async () => { await harness?.close(); });

    async function openApp(accountScopedWriteV2At: Date | null) {
        const secret = new Uint8Array(randomBytes(32));
        const signing = tweetnacl.sign.keyPair.fromSeed(secret);
        const contentKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret));
        const { id: accountId } = await db.account.create({ data: { ...createSignedAccountContentBinding(contentKey.publicKey, signing),
            publicKey: encodeHex(new Uint8Array(signing.publicKey)), encryptionMode: 'e2ee' }, select: { id: true } });
        await enrollE2eeFixtureAccount(accountId, secret);
        await db.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At } });

        const requests: string[] = [];
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        app.addHook('onRequest', async request => { requests.push(`${request.method} ${request.url}`); });
        featuresRoutes(app); accountRoutes(app); kvRoutes(app);
        const endpointUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        setRuntimeFetch((input, init) => fetch(input, init));

        const existing = await inTx(tx => createAccountSignInInTx(tx, { accountId, kind: 'account' }));
        const token = await auth.createToken(accountId, undefined, { signIn: { existing }, kind: 'account', authority: 'present_user' });
        const credentials = { token, secret: Buffer.from(secret).toString('base64url') };
        const { createServerFetchAtEndpoint } = await import('../../../../ui/sources/sync/http/client');
        const { createSocketAccountEncryptionObservation } = await import('../../../../ui/sources/sync/api/account/apiAccountEncryptionMode');
        const { createAccountKvJsonTransport } = await import('../../../../ui/sources/sync/ops/account/accountKvJsonTransport');
        const { Encryption } = await import('../../../../ui/sources/sync/encryption/encryption');
        const observation = createSocketAccountEncryptionObservation({ credentials, endpointUrl, runtimeOrigin: endpointUrl,
            homeCarrierEndpointId: null, request: createServerFetchAtEndpoint({ endpointUrl, credentials }), isCurrent: () => true });
        observation.connected();
        await observation.binding.read();
        const transport = createAccountKvJsonTransport({ key: 'workspace:tabs:v1', credentials, encryption: await Encryption.create(secret),
            request: createServerFetchAtEndpoint({ endpointUrl, credentials, accountEncryptionObservation: observation.binding }),
            shouldContinue: () => true });
        requests.length = 0;
        return { accountId, transport, requests,
            stored: () => db.userKVStore.findMany({ where: { accountId }, select: { version: true } }),
            async turnEncryptionOff() {
                const current = await db.account.findUniqueOrThrow({ where: { id: accountId } });
                const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
                const response = await app.inject({ method: 'POST', url: '/v1/account/encryption/migrate',
                    headers: { authorization: `Bearer ${token}`,
                        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
                    payload: { toMode: 'plain', expectedAccountVersion: current.seq, expectedSettingsVersion: current.settingsVersion,
                        expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                        settingsContent: null, connectedServices: assertEmpty, automations: assertEmpty, machines: assertEmpty, todos: assertEmpty,
                        artifacts: assertEmpty, sessions: assertEmpty, reviewComments: assertEmpty, sessionOrganization: assertEmpty, pets: assertEmpty,
                    } satisfies AccountEncryptionMigrateUnsignedRequest });
                expect(response.statusCode, response.body).toBe(200);
                requests.length = 0;
            },
            async close() {
                observation.dispose();
                resetRuntimeFetch();
                await app.close();
            } };
    }

    it('stores an encrypted row with one request', async () => {
        const home = await openApp(new Date());
        try {
            await expect(home.transport.compareAndSet({ title: 'First' }, -1)).resolves.toEqual({ success: true, version: 0 });
            expect(home.requests).toEqual(['POST /v1/kv']);
            await expect(home.transport.read()).resolves.toEqual({ value: { title: 'First' }, version: 0 });
        } finally { await home.close(); }
    });

    it('is refused after encryption was turned off', async () => {
        const home = await openApp(new Date());
        try {
            await home.turnEncryptionOff();
            await expect(home.transport.compareAndSet({ title: 'Stale' }, -1)).rejects.toThrow();
            expect(await home.stored()).toEqual([]);
            expect(home.requests).toEqual(['POST /v1/kv']);
        } finally { await home.close(); }
    });

    it('seals again once when the Account changed its write form', async () => {
        const home = await openApp(null);
        try {
            await db.account.update({ where: { id: home.accountId }, data: { accountScopedWriteV2At: new Date() } });
            await expect(home.transport.compareAndSet({ title: 'Current form' }, -1)).resolves.toEqual({ success: true, version: 0 });
            expect(home.requests).toEqual(['POST /v1/kv', 'GET /v1/account/encryption/currentness', 'POST /v1/kv']);
            await expect(home.transport.read()).resolves.toEqual({ value: { title: 'Current form' }, version: 0 });
        } finally { await home.close(); }
    });
});
