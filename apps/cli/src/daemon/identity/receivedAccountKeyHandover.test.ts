import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { computeAccountPqEnrollmentPredecessorInstallationId, enrollAccountFromRecoverySecretV1,
    type AccountPqEnrollmentV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createMachineContentRootAccountKeyProofV1, signMachineContentRootRequestV1, type MachineContentRootUpgradeStateV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { preparePendingMachineContentRootDeliveryV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import type { z } from 'zod/mini';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import type { StoredCredentials } from '@/persistence';
import { withTempDir } from '@/testkit/fs/tempDir';

const { io } = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io }));

const accountId = 'account-upgraded', homeId = 'srv_upgraded', serverUrl = 'https://upgraded.test', machineId = 'machine-upgraded';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, extras: { session: 'released-session' } })).toString('base64url')}.fixture`;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

it('leaves confirming a received Account key to a fresh daemon', async () => {
    await withTempDir('received-account-key-', async home => {
        for (const [name, value] of Object.entries({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: serverUrl, HAPPIER_API_TOKEN: undefined,
            HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined, HAPPY_ENABLE_V2_CHANGES: '1' })) vi.stubEnv(name, value);
        vi.resetModules();
        const { configuration } = await import('@/configuration');
        const { readSettings, readStoredCredentials, receivedAccountKeyAfterStart, writeCredentialsDataKey, writeSettings } = await import('@/persistence');
        const { readOrCreateInstallationXWingSeed } = await import('./store');
        const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
        const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
        const serverId = configuration.activeServerId;
        const recoverySecret = new Uint8Array(32).fill(17), machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
        const signer = deriveEd25519KeyPair(new Uint8Array(32).fill(42));
        const identity = { version: 1 as const, installationId: 'installation-upgraded', createdAt: 1,
            publicKey: encodeBase64(signer.publicKey, 'base64url'), privateKey: encodeBase64(signer.secretKey, 'base64url') };
        await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
        await writeFile(configuration.installationIdentityFile, JSON.stringify(identity), { mode: 0o600 });
        // The 0.2 pairing: this computer holds the content key, never the root.
        await writeCredentialsDataKey({ token, machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey });
        const settings = await readSettings();
        await writeSettings({ ...settings, servers: { ...settings.servers,
            [serverId]: { id: serverId, name: 'Upgraded Home', serverUrl, webappUrl: serverUrl, createdAt: 1, updatedAt: 1 } } });
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, observation: 'exact', descriptor: {
            v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
        await updateMachineRegistration(current => ({ ...current, machineId, accountId, confirmedByServer: true }));

        const facts = { accountId, homeId, ed25519Pk: encodeBase64(deriveEd25519KeyPair(recoverySecret).publicKey, 'base64url'),
            predecessorInstallations: [computeAccountPqEnrollmentPredecessorInstallationId(machineId, signer.publicKey)] };
        let enrollment: z.infer<typeof AccountPqEnrollmentV1Schema> | undefined;
        await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes, credentialIsCurrent: async () => true, mutate: async body => {
            if (body.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
            const { operation: _, incumbentSignature, possessionSignature, ...keys } = body;
            enrollment = { binding: { v: 1, ...facts, ...keys }, incumbentSignature, possessionSignature };
            return { status: 'enrolled', enrollment };
        } });
        if (!enrollment) throw new Error('Expected an enrolled Account');
        // The App has already delivered the root to this computer's request.
        const { publicKey: xwingPk } = await createXWingDraft11Recipient(await readOrCreateInstallationXWingSeed(identity));
        const request = { v: 1 as const, homeId, accountId, machineId, installationId: identity.installationId,
            installationEd25519Pk: identity.publicKey, signInId: null, xwingPk: encodeBase64(xwingPk, 'base64url') };
        const pending: MachineContentRootUpgradeStateV1 = { enrollment, slot: { phase: 'pending', request: { op: 'request', request,
            installationSignature: signMachineContentRootRequestV1(request, signer.secretKey),
            accountKeyProof: createMachineContentRootAccountKeyProofV1(request, machineKey) } } };
        const delivered = await preparePendingMachineContentRootDeliveryV1({ state: pending, homeId, accountId, machineId, recoverySecret, randomBytes });
        if (!delivered || !pending.slot) throw new Error('Expected a delivered content root');

        const before = { mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signer', contentKeyFingerprint: 'content',
            accountScopedWriteV2At: null };
        const enrolled = { ...before, version: 2, pqEnrollmentAvailable: true as const };
        const publishedMachine = { id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 0, daemonState: null,
            daemonStateVersion: 0, dataEncryptionKey: null, installationId: identity.installationId };
        let acknowledged = false;
        const network = (await import('axios')).default;
        vi.spyOn(network, 'get').mockImplementation(async url => {
            if (url.endsWith('/content-root-upgrade')) return { status: 200, data: { enrollment,
                slot: { phase: 'delivered', request: pending.slot!.request, sealed: delivered.sealed } } };
            if (url.endsWith('/account/profile')) return { status: 200, data: { id: accountId } };
            if (url.endsWith('/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            if (url.includes('/account/encryption/')) return { status: 200, data: before };
            if (url.endsWith(`/machines/${machineId}`)) return { status: 200, data: { machine: publishedMachine } };
            throw new Error(`Unexpected GET ${url}`);
        });
        vi.spyOn(network, 'post').mockImplementation(async url => {
            if (url.endsWith('/content-root-upgrade')) { acknowledged = true; return { status: 200, data: { phase: 'ready' } }; }
            throw new Error(`Unexpected POST ${url}`);
        });
        const { ApiMachineClient } = await import('@/api/apiMachine');
        const machine = { id: machineId, encryptionMode: 'e2ee' as const, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            metadata: { host: 'upgraded', platform: 'linux', happyCliVersion: '0.3.0', homeDir: home, happyHomeDir: home, happyLibDir: home },
            encryptionKey: machineKey, encryptionVariant: 'dataKey' as const };
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(io, socket);
        const onAccountKeyReceived = vi.fn();
        const connect = (installedCredentials: StoredCredentials | null) => new ApiMachineClient(token, machine, undefined, {
            loadMachine: async () => machine, resolveCurrentServerIdentityId: () => homeId, installedCredentials: installedCredentials!, onAccountKeyReceived });
        const wake = async (client: InstanceType<typeof ApiMachineClient>, seq: number) => {
            await expect(client.resolveAuthenticatedAccountId()).resolves.toBe(accountId);
            const detach = client.readSessionHostAccountCurrentnessSource({ accountId, credentialEpoch: 0 })?.subscribe(() => {});
            socket.trigger('update', { id: `enrollment-${seq}`, seq, createdAt: seq,
                body: { t: 'update-account', id: accountId, encryptionCurrentness: { ...enrolled, version: seq } } });
            detach?.();
        };
        const started = await readStoredCredentials();
        const running = connect(started);
        try {
            await wake(running, 2);
            await vi.waitFor(async () => expect((await readStoredCredentials())?.encryption).toMatchObject({
                type: 'dataKey', contentRoot: deriveAccountContentRootV2(recoverySecret) }), { timeout: 10_000 });
            await vi.waitFor(() => expect(onAccountKeyReceived, 'the replacement does not wait for a heartbeat').toHaveBeenCalledOnce());
        } finally { await running.shutdown(); }
        const saved = await readStoredCredentials();
        expect(receivedAccountKeyAfterStart(started!, saved!), 'the heartbeat replaces this daemon').toBe(true);

        // The replacement failed and the old daemon connects again: it still leaves the confirmation to a fresh one.
        const reconnected = connect(started);
        const reads = vi.mocked(network.get).mock.calls.length;
        try {
            await wake(reconnected, 3);
            await new Promise(resolve => setTimeout(resolve, 500));
            expect(vi.mocked(network.get).mock.calls.slice(reads).some(([url]) => url.endsWith('/content-root-upgrade'))).toBe(false);
        } finally { await reconnected.shutdown(); }
        expect(acknowledged).toBe(false);

        const fresh = connect(saved);
        try {
            await wake(fresh, 4);
            await vi.waitFor(() => expect(acknowledged).toBe(true), { timeout: 10_000 });
        } finally { await fresh.shutdown(); }
        expect(onAccountKeyReceived, 'the fresh daemon stays').toHaveBeenCalledOnce();
    });
}, 90_000);
