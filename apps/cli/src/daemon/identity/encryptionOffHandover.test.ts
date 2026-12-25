import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { sealAccountEncryptionOffStatementV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import type { StoredCredentials } from '@/persistence';
import { withTempDir } from '@/testkit/fs/tempDir';

const { io } = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io }));

const accountId = 'account-off', homeId = 'srv_off', serverUrl = 'https://off.test', machineId = 'machine-off';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, extras: { session: 'own-session' } })).toString('base64url')}.fixture`;
const secret = new Uint8Array(32).fill(17), machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

// The Home's HTTP answers and its socket are the boundary; sign-in files, admission and the Machine client are real.
it('gives way to a fresh daemon when encryption was turned off or on again, and to none for the Home\'s word alone', async () => {
    await withTempDir('encryption-off-handover-', async home => {
        for (const [name, value] of Object.entries({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: serverUrl, HAPPIER_API_TOKEN: undefined,
            HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined, HAPPY_ENABLE_V2_CHANGES: '1' })) vi.stubEnv(name, value);
        vi.resetModules();
        const { configuration } = await import('@/configuration');
        const { accountKeyUseChangedAfterStart, readAccountE2eeCustody, readSettings, readStoredCredentials, sameStartedSignIn,
            writeCredentialsLegacy, writeSettings } = await import('@/persistence');
        const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
        const serverId = configuration.activeServerId;
        await writeCredentialsLegacy({ token, secret });
        const settings = await readSettings();
        await writeSettings({ ...settings, servers: { ...settings.servers,
            [serverId]: { id: serverId, name: 'Home', serverUrl, webappUrl: serverUrl, createdAt: 1, updatedAt: 1 } } });
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, observation: 'exact', descriptor: {
            v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });

        const contentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(machineKey).publicKey);
        const on = { mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signer', contentKeyFingerprint, accountScopedWriteV2At: null };
        const off = { ...on, mode: 'plain' as const };
        const encryptionOffStatement = sealAccountEncryptionOffStatementV1({ accountId, homeId, offAtMs: Date.now() + 60_000, material: { type: 'legacy', secret },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes: length => new Uint8Array(randomBytes(length)) });
        let answer: Record<string, unknown> = on;
        const network = (await import('axios')).default;
        vi.spyOn(network, 'get').mockImplementation(async url => {
            if (url.endsWith('/account/profile')) return { status: 200, data: { id: accountId } };
            if (url.includes('/account/encryption/')) return { status: 200, data: answer };
            if (url.endsWith('/account/encryption')) return { status: 200, data: { mode: answer.mode, updatedAt: 1 } };
            throw new Error(`Unexpected GET ${url}`);
        });
        vi.spyOn(network, 'post').mockImplementation(async url => { throw new Error(`Unexpected POST ${url}`); });
        const { ApiMachineClient } = await import('@/api/apiMachine');
        const machine = { id: machineId, encryptionMode: 'e2ee' as const, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            metadata: { host: 'own', platform: 'linux', happyCliVersion: '0.3.0', homeDir: home, happyHomeDir: home, happyLibDir: home },
            encryptionKey: machineKey, encryptionVariant: 'dataKey' as const };
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(io, socket);
        const givesWay = vi.fn();
        const connect = async (installedCredentials: StoredCredentials) => {
            const client = new ApiMachineClient(token, machine, undefined, { loadMachine: async () => machine,
                resolveCurrentServerIdentityId: () => homeId, installedCredentials, onAccountKeyReceived: givesWay });
            await expect(client.resolveAuthenticatedAccountId()).resolves.toBe(accountId);
            return client;
        };
        let version = 1;
        /** The Home's push never carries the statement; its answer to the read that follows does. */
        const push = (mode: typeof on | typeof off, read: Record<string, unknown> = {}) => {
            version += 1;
            answer = { ...mode, ...read, version };
            socket.trigger('update', { id: `mode-${version}`, seq: version, createdAt: version,
                body: { t: 'update-account', id: accountId, encryptionCurrentness: { ...mode, version } } });
        };

        const started = (await readStoredCredentials())!;
        const running = await connect(started);
        try {
            push(off);
            await new Promise(resolve => setTimeout(resolve, 300));
            expect(readAccountE2eeCustody((await readStoredCredentials())!)).toBe('active');
            expect(givesWay).not.toHaveBeenCalled();
            push(off, { encryptionOffStatement });
            await vi.waitFor(() => expect(givesWay).toHaveBeenCalledOnce(), { timeout: 10_000 });
        } finally { await running.shutdown(); }
        const kept = (await readStoredCredentials())!;
        expect(readAccountE2eeCustody(kept)).toBe('historical');
        expect(accountKeyUseChangedAfterStart(started, kept), 'the heartbeat replaces it too').toBe(true);
        expect(sameStartedSignIn(started, kept), 'running work keeps its sign-in').toBe(true);

        const fresh = await connect(kept);
        try {
            await new Promise(resolve => setTimeout(resolve, 300));
            expect(givesWay, 'the fresh daemon stays').toHaveBeenCalledOnce();
            push({ ...on, contentKeyFingerprint: 'other-key' });
            await new Promise(resolve => setTimeout(resolve, 300));
            expect(readAccountE2eeCustody((await readStoredCredentials())!)).toBe('historical');
            push(off, { encryptionOffStatement });
            push(on);
            await vi.waitFor(() => expect(givesWay).toHaveBeenCalledTimes(2), { timeout: 10_000 });
        } finally { await fresh.shutdown(); }
        expect(readAccountE2eeCustody((await readStoredCredentials())!)).toBe('active');
    });
}, 60_000);
