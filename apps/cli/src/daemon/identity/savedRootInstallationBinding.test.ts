import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { computeAccountPqEnrollmentPredecessorInstallationId, enrollAccountFromRecoverySecretV1,
    type AccountPqEnrollmentV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineContentRootRequestV1, type MachineContentRootUpgradeStateV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { preparePendingMachineContentRootDeliveryV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import { verifyMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { z } from 'zod/mini';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { withTempDir } from '@/testkit/fs/tempDir';

const { io } = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io }));

const accountId = 'account-upgraded', homeId = 'srv_upgraded', serverUrl = 'https://upgraded.test', machineId = 'machine-upgraded';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, extras: { session: 'released-session' } })).toString('base64url')}.fixture`;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

it('publishes the installation key binding when a running daemon receives its content root', async () => {
    await withTempDir('saved-root-binding-', async home => {
        for (const [name, value] of Object.entries({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: serverUrl, HAPPIER_API_TOKEN: undefined,
            HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined, HAPPY_ENABLE_V2_CHANGES: '1' })) vi.stubEnv(name, value);
        vi.resetModules();
        const { configuration } = await import('@/configuration');
        const { readSettings, readStoredCredentials, writeCredentialsDataKey, writeSettings } = await import('@/persistence');
        const { readOrCreateInstallationXWingSeed } = await import('./store');
        const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
        const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
        const serverId = configuration.activeServerId;
        const recoverySecret = new Uint8Array(32).fill(17), machineKey = new Uint8Array(32).fill(18);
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
            installationSignature: signMachineContentRootRequestV1(request, signer.secretKey) } } };
        const delivered = await preparePendingMachineContentRootDeliveryV1({ state: pending, homeId, accountId, machineId, recoverySecret, randomBytes });
        if (!delivered || !pending.slot) throw new Error('Expected a delivered content root');

        const before = { mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signer', contentKeyFingerprint: 'content',
            accountScopedWriteV2At: null };
        const enrolled = { ...before, version: 2, pqEnrollmentAvailable: true as const };
        const publishedMachine = { id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 0, daemonState: null,
            daemonStateVersion: 0, dataEncryptionKey: null, installationId: identity.installationId };
        const registrations: Record<string, unknown>[] = [];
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
        vi.spyOn(network, 'post').mockImplementation(async (url, body: unknown) => {
            if (url.endsWith('/content-root-upgrade')) { acknowledged = true; return { status: 200, data: { phase: 'ready' } }; }
            if (url.endsWith('/v1/machines')) {
                registrations.push(body as Record<string, unknown>);
                return { status: 200, data: { machine: publishedMachine } };
            }
            throw new Error(`Unexpected POST ${url}`);
        });
        const { ApiMachineClient } = await import('@/api/apiMachine');
        const machine = { id: machineId, encryptionMode: 'e2ee' as const, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            metadata: { host: 'upgraded', platform: 'linux', happyCliVersion: '0.3.0', homeDir: home, happyHomeDir: home, happyLibDir: home },
            encryptionKey: machineKey, encryptionVariant: 'dataKey' as const };
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(io, socket);
        const client = new ApiMachineClient(token, machine, undefined, { loadMachine: async () => machine, resolveCurrentServerIdentityId: () => homeId });
        try {
            await expect(client.resolveAuthenticatedAccountId()).resolves.toBe(accountId);
            const detach = client.readSessionHostAccountCurrentnessSource({ accountId, credentialEpoch: 0 })?.subscribe(() => {});
            socket.trigger('update', { id: 'enrollment', seq: 2, createdAt: 2,
                body: { t: 'update-account', id: accountId, encryptionCurrentness: enrolled } });
            detach?.();
            await vi.waitFor(() => expect(acknowledged).toBe(true), { timeout: 10_000 });
            const contentRoot = deriveAccountContentRootV2(recoverySecret);
            expect((await readStoredCredentials())?.encryption).toMatchObject({ type: 'dataKey', contentRoot });
            await vi.waitFor(() => expect(registrations).toHaveLength(1), { timeout: 10_000 });
            const [published] = registrations;
            expect(published).toMatchObject({ id: machineId, installationId: identity.installationId });
            expect(verifyMachineInstallationKeySelfBindingV1({ binding: published!.installationKeySelfBindingV1, contentRoot, expected: {
                homeId, accountId, machineId, installationId: identity.installationId, installationPublicKey: signer.publicKey,
                installationXWingPublicKey: decodeBase64(String(published!.installationXWingPublicKey), 'base64url') } })).toBe(true);
            expect(published!.installationXWingPublicKey).toBe(request.xwingPk);
        } finally { await client.shutdown(); }
    });
}, 90_000);
