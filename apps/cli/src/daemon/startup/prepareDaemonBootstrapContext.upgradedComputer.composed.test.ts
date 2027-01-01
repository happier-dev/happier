import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ACCOUNT_MACHINE_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { createReleasedTokenGenerator } from '../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerRefreshCredentialRoute } from '../../../../server/sources/app/api/routes/auth/registerRefreshCredentialRoute';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../server/sources/storage/db';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { encryptLegacy } from '@/api/encryption';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import type { StoredCredentials } from '@/persistence';
import { withTempDir } from '@/testkit/fs/tempDir';

const masterSecret = 'upgraded-computer-start-test';
let harness: Awaited<ReturnType<typeof createLightSqliteHarness>>;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let origin: string;
/** What the Home was asked about this computer, in order, with its answer. */
const asked: string[] = [];
const homeEnvironment = ['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL',
    'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_API_TOKEN', 'HAPPIER_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE'];

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'upgraded-computer-', initAuth: true, initEncrypt: true,
        env: { HANDY_MASTER_SECRET: masterSecret, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    await getOrCreateServerIdentityId();
    app = createAuthenticatedTestApp({ authentication: 'real' });
    app.addHook('onResponse', async (request, reply) => {
        if (request.method !== 'POST') return;
        if (request.url === '/v1/machines') asked.push(`register ${reply.statusCode}`);
        if (request.url === ACCOUNT_MACHINE_REFRESH_BOOTSTRAP_HTTP_PATH_V1) asked.push(`renew ${reply.statusCode}`);
    });
    machinesRoutes(app);
    featuresRoutes(app);
    registerAccountEncryptionRoutes(app);
    registerRefreshCredentialRoute(app);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
}, 120_000);

beforeEach(() => { asked.length = 0; });

afterAll(async () => {
    await app?.close();
    await harness?.close();
});

/** A computer as 0.2 left it: its sign-in names no computer, and its row at the Home holds only the 0.2 key. */
async function withReleasedComputer(mode: 'plain' | 'e2ee', run: (computer: Readonly<{
    machineId: string; releasedToken: string;
    /** The daemon's own preparation before it says it is ready. */
    start: () => Promise<StoredCredentials>;
    /** What the running daemon compares with the sign-in it started with. */
    readHeartbeatSignIn: () => Promise<string | undefined>;
}>) => Promise<void>) {
    await withTempDir('upgraded-computer-cli-', async cliHome => {
        // The start writes its own Home into the environment, so every name is restored.
        const env = createEnvKeyScope(homeEnvironment);
        env.patch({ ...Object.fromEntries(homeEnvironment.map(name => [name, undefined])), HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: origin });
        // Each computer is a process of its own.
        vi.resetModules();
        const { configuration, reloadConfiguration } = await import('@/configuration');
        reloadConfiguration();
        try {
            const secret = randomBytes(32);
            const publicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
            const account = await db.account.create({ data: {
                ...createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(secret)), encryptionMode: mode } });
            const issuer = await createReleasedTokenGenerator({ service: 'handy', seed: masterSecret });
            const releasedToken = await issuer.new({ user: account.id, extras: { session: randomUUID() } });
            const installation = installationKeyPairFixture();
            const identity = { version: 1 as const, installationId: randomUUID(), createdAt: 1,
                publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installation.secretKey, 'base64url') };
            const machineId = randomUUID();
            const metadata = { host: 'computer', homeDir: '/home/user', platform: 'linux', happyCliVersion: '0.2.29', happyHomeDir: '/home/user/.happier', happyLibDir: '/opt/happier' };
            await db.machine.create({ data: { id: machineId, accountId: account.id, installationKeyIsPredecessor: true,
                installationId: identity.installationId, installationPublicKey: new Uint8Array(installation.ed25519PublicKey),
                ...(mode === 'plain'
                    ? { metadata: encodePlainMachineStoredContent(metadata), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') }
                    : { metadata: encodeBase64(encryptLegacy(metadata, secret)),
                        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) }) } });
            const accessKey = join(configuration.activeServerDir, 'access.key');
            await mkdir(dirname(accessKey), { recursive: true });
            await writeFile(accessKey, JSON.stringify({ token: releasedToken, secret: encodeBase64(secret) }), { mode: 0o600 });
            if (mode === 'plain') {
                // Beside an unencrypted Account 0.2 kept its keys, and its settings say so.
                const { resolveAccountSettingsCachePath } = await import('@/settings/accountSettings/accountSettingsCache');
                const settings = resolveAccountSettingsCachePath({ token: releasedToken }, configuration.activeServerDir);
                await mkdir(dirname(settings), { recursive: true });
                await writeFile(settings, JSON.stringify({ version: 2, cachedAt: 1, settingsVersion: 1, settingsContent: { t: 'plain', v: {} } }));
            }
            await writeFile(configuration.installationIdentityFile, JSON.stringify(identity), { mode: 0o600 });
            const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
            await updateMachineRegistration(() => ({ machineId, accountId: account.id, confirmedByServer: true }));

            const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');
            const { renewStoredCredentialsForActiveHome } = await import('@/auth/refreshStoredCredentials');
            const { prepareDaemonBootstrapContext } = await import('./prepareDaemonBootstrapContext');
            await run({ machineId, releasedToken,
                start: async () => {
                    const lock = await acquireDaemonLock(5, 200);
                    if (!lock) throw new Error('Missing test daemon lock');
                    try {
                        const started = await prepareDaemonBootstrapContext({ daemonLockHandle: lock, initialMachineMetadata: metadata });
                        await started.approvalRecovery;
                        expect(started.machineId).toBe(machineId);
                        return started.credentials;
                    } finally {
                        await releaseDaemonLock(lock);
                    }
                },
                readHeartbeatSignIn: async () => (await renewStoredCredentialsForActiveHome())?.token,
            });
        } finally {
            env.restore();
            reloadConfiguration();
        }
    });
}

it.each(['plain', 'e2ee'] as const)('starts an updated 0.2 computer with the sign-in it keeps, so nothing replaces it later (%s)', async mode => {
    await withReleasedComputer(mode, async ({ machineId, releasedToken, start, readHeartbeatSignIn }) => {
        const { readStoredCredentials, sameStartedSignIn } = await import('@/persistence');
        const before = await readStoredCredentials();
        const started = await start();
        // The daemon registers again once it runs; only then did the Home renew the sign-in before.
        const { ApiClient } = await import('@/api/api');
        const stored = await readStoredCredentials();
        if (!stored) throw new Error('Expected the stored sign-in');
        expect(stored.encryption, 'only the token changes').toEqual(before?.encryption);
        await (await ApiClient.create(stored)).getOrCreateMachine({ machineId, publishInstallationKeySelfBinding: true,
            metadata: { host: 'computer', homeDir: '/home/user', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/user/.happier', happyLibDir: '/opt/happier' } });
        expect(await readHeartbeatSignIn() === started.token, 'the running daemon keeps the sign-in it started with').toBe(true);
        expect(sameStartedSignIn(started, await readStoredCredentials()), 'the daemon may start Agents').toBe(true);
        expect(started.token === releasedToken).toBe(false);

        asked.length = 0;
        expect((await start()).token === started.token, 'the next start has nothing to renew').toBe(true);
        expect(asked).toEqual([]);
    });
}, 60_000);

it('starts with the saved sign-in when the Home no longer takes this computer', async () => {
    await withReleasedComputer('plain', async ({ machineId, releasedToken, start }) => {
        await db.machine.update({ where: { id: machineId }, data: { revokedAt: new Date() } });
        expect((await start()).token === releasedToken).toBe(true);
        expect(asked.filter(request => request === 'renew 200')).toEqual([]);
    });
}, 60_000);
