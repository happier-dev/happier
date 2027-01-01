import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { preparePendingMachineContentRootDeliveryV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import { verifyMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { createReleasedTokenGenerator } from '../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../server/sources/storage/db';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '../../../../server/sources/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { encrypt } from '@/api/encryption';
import { withTempDir } from '@/testkit/fs/tempDir';

const masterSecret = 'machine-key-transfer-test';
let harness: Awaited<ReturnType<typeof createLightSqliteHarness>>;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let origin: string;
let homeId: string;
const registrations: string[] = [];

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'machine-key-transfer-', initAuth: true, initEncrypt: true,
        env: { HANDY_MASTER_SECRET: masterSecret, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    homeId = await getOrCreateServerIdentityId();
    app = createAuthenticatedTestApp({ authentication: 'real' });
    app.addHook('onResponse', async (request, reply) => {
        if (request.method === 'POST' && request.url === '/v1/machines' && reply.statusCode === 200) {
            registrations.push((request.body as { id: string }).id);
        }
    });
    machinesRoutes(app);
    featuresRoutes(app);
    registerAccountEncryptionRoutes(app);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
}, 120_000);

afterAll(async () => {
    await app?.close();
    await harness?.close();
});

it.each(['enrollment first', 'registration first'])('publishes the retained installation at key transfer [%s]', async order => {
    await withTempDir('machine-key-custody-', async cliHome => {
        vi.stubEnv('HAPPIER_HOME_DIR', cliHome);
        vi.stubEnv('HAPPIER_SERVER_URL', origin);
        vi.stubEnv('HAPPIER_LOCAL_SERVER_URL', undefined);
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', undefined);
        vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', undefined);
        vi.stubEnv('HAPPIER_API_TOKEN', undefined);
        vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
        const cli = await import('@/configuration');
        cli.reloadConfiguration();
        const { configuration } = cli;
        try {
            const { readStoredCredentials } = await import('@/persistence');
            const { ApiClient } = await import('@/api/api');
            const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
            const { upgradeOwnMachineContentRoot } = await import('./upgradeMachineContentRoot');
            const recoverySecret = randomBytes(32);
            const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
            const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
            const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
            const account = await db.account.create({ data: { ...createSignedAccountContentBinding(publicKey, signing), encryptionMode: 'e2ee' } });
            const issuer = await createReleasedTokenGenerator({ service: 'handy', seed: masterSecret });
            const token = await issuer.new({ user: account.id, extras: { session: randomUUID() } });
            const holder = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const installation = installationKeyPairFixture();
            const installationId = randomUUID();
            const machineId = randomUUID();
            const identity = { version: 1 as const, installationId, createdAt: 1,
                publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installation.secretKey, 'base64url') };
            const metadata = { host: 'computer', homeDir: '/home/user', platform: 'linux', happyCliVersion: 'test', happyHomeDir: '/home/user/.happier' };
            const key = createMachineDataEncryptionKeyV1({ material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey, randomBytes });
            await db.machine.create({ data: { id: machineId, accountId: account.id,
                installationKeyIsPredecessor: true, installationId, installationPublicKey: new Uint8Array(installation.ed25519PublicKey),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey),
                metadata: encodeBase64(encrypt(key.encryptionKey, key.encryptionVariant, metadata)),
                dataEncryptionKey: Buffer.from(key.dataEncryptionKey) } });
            const accessKey = join(configuration.activeServerDir, 'access.key');
            await mkdir(dirname(accessKey), { recursive: true });
            await writeFile(accessKey, JSON.stringify({ token, encryption: { publicKey: encodeBase64(publicKey), machineKey: encodeBase64(machineKey) } }), { mode: 0o600 });
            await writeFile(configuration.installationIdentityFile, JSON.stringify(identity), { mode: 0o600 });
            const credentials = await readStoredCredentials({ forSignIn: true });
            if (!credentials) throw new Error('Expected the retained sign-in');

            if (order === 'enrollment first') await enrollE2eeFixtureAccount(account.id, recoverySecret);
            const api = await ApiClient.create(credentials);
            const registered = await ensureMachineRegistered({ api, machineId, metadata, publishInstallationKeySelfBinding: true });
            expect(registered.machineId).toBe(machineId);
            const readMachine = async () => {
                const response = await app.inject({ method: 'GET', url: `/v1/machines/${machineId}`, headers: { authorization: `Bearer ${holder}` } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().machine;
            };
            expect((await readMachine()).installationKeySelfBindingV1).toBeUndefined();
            if (order === 'registration first') await enrollE2eeFixtureAccount(account.id, recoverySecret);

            const scope = { credentials, installation: { machineId, identity }, homeId, serverId: configuration.activeServerId,
                serverHttpBaseUrl: origin, signal: new AbortController().signal };
            await upgradeOwnMachineContentRoot(scope);
            const url = buildMachineContentRootUpgradePathV1(machineId);
            const headers = { authorization: `Bearer ${holder}` };
            const waiting = await app.inject({ method: 'GET', url, headers });
            expect(waiting.json().slot?.phase, waiting.body).toBe('pending');
            const delivery = await preparePendingMachineContentRootDeliveryV1({ state: waiting.json(), homeId, accountId: account.id,
                machineId, recoverySecret, randomBytes });
            if (!delivery) throw new Error('Expected the Account key delivery');
            const delivered = await app.inject({ method: 'POST', url, headers, payload: delivery });
            expect(delivered.json(), delivered.body).toEqual({ phase: 'delivered' });

            await upgradeOwnMachineContentRoot(scope);
            const contentRoot = deriveAccountContentRootV2(recoverySecret);
            expect((await readStoredCredentials())?.encryption).toMatchObject({ type: 'dataKey', contentRoot });
            const row = await readMachine();
            expect(row.installationKeySelfBindingV1, 'key publication before the daemon restarts').toEqual(expect.any(String));
            expect(verifyMachineInstallationKeySelfBindingV1({ binding: row.installationKeySelfBindingV1, contentRoot,
                expected: { homeId, accountId: account.id, machineId, installationId, installationMlDsa65PublicKey: installation.publicKey,
                    installationXWingPublicKey: decodeBase64(row.installationXWingPublicKey, 'base64url') } })).toBe(true);
            expect(registrations.filter(id => id === machineId)).toHaveLength(2);
        } finally {
            vi.unstubAllEnvs();
        }
    });
}, 60_000);
