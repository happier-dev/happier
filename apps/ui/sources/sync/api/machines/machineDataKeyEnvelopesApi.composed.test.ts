import { createServer } from 'node:http';
import { act } from 'react-test-renderer';
import { useMachineShareController } from '@/components/sharing/machines/useMachineShareController';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { Server } from 'socket.io';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import * as z from 'zod/mini';
import { describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDataKeyAccountEncryptionCurrentnessFixture, createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { MachineUpdateMetadataRequestSchema } from '@happier-dev/protocol/machines/metadataUpdate';
import { MachineContentKeyTransitionInputV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachineRecipientKeyEnvelopeCommitInputV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encryptLegacy } from '../../../../../cli/src/api/encryption';
import { prepareMachineDataKeyEnvelopesForScope, prepareMachineDataKeyEnvelopesForMachines } from './machineDataKeyEnvelopesApi';
import { createMachineFixture, createDeferred } from '@/dev/testkit';
import { executeMachineAccessHttpAction } from './machineAccessApi';
import { Encryption } from '@/sync/encryption/encryption';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';
import { flushHookEffects } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { readScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';

const review = vi.hoisted(() => ({ confirm: undefined as undefined | ((value: boolean) => void) }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { show: config => {
        if (config.chrome?.testID === 'actions.confirmation-review.modal' && typeof config.props?.onAnswer === 'function') {
            review.confirm = config.props.onAnswer;
        }
        return 'machine-grant-review';
    } } }).module;
});

await loadSyncSingletonForTests();

const homeId = 'srv_00000000-0000-4000-8000-000000000027';
const installationId = 'installation';
const aliceAccess = { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage' as const,
    resourceMode: 'e2ee' as const, accessState: 'ready' as const };

/** Alice's published computer metadata after she shared it with the Team. */
async function shareWithTeam<T extends object>(machineId: string, recoverySecret: Uint8Array, metadata: T): Promise<T> {
    let shared: Record<string, unknown> = Object.fromEntries(Object.entries(metadata));
    expect(await updateMachineOwnerShareStatementV1({ contentRoot: deriveAccountContentRootV2(recoverySecret), randomBytes: nacl.randomBytes,
        identity: { homeId, accountId: 'alice', machineId, installationId },
        change: { principal: { kind: 'team', teamId: 'mixed-team' }, role: 'use' }, port: {
            read: async () => ({ status: 'ready', metadata: shared, metadataVersion: 0 }),
            compareAndSwap: async write => { shared = write.metadata; return { status: 'applied', metadata: shared, metadataVersion: 1 }; },
        } })).toBe('applied');
    return { ...metadata, ownerShareStatement: shared.ownerShareStatement };
}

/** The Home's real Socket.IO endpoint; the App's own connection dials it. */
async function serveHomeSocket() {
    const http = createServer();
    const server = new Server(http, { path: '/v1/updates/' });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback Home');
    return { server, serverUrl: `http://127.0.0.1:${address.port}`, close: async () => {
        server.disconnectSockets(true);
        await new Promise<void>(resolve => server.close(() => resolve()));
    } };
}

describe('captured Machine recipient preparation transport', () => {
    it('runs one exact preparation pass for the owner’s cold row, and none for a computer they only manage', async () => {
        const secret = new Uint8Array(32).fill(62);
        const author = await Encryption.create(secret);
        author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const id = 'recipient-unknown-fact';
        const key = new Uint8Array(32).fill(11);
        const managedId = 'recipient-managed-only';
        await author.initializeMachines(new Map([[id, key], [managedId, key]]));
        const envelope = encodeBase64(await author.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }));
        const machine = createMachineFixture({ id, storageMode: 'e2ee', access: aliceAccess });
        const row = { ...machine, installationId, kind: 'persistent' as const, revokedAt: null, replacedByMachineId: null,
            metadata: await author.getMachineEncryption(id)!.encryptMetadata(await shareWithTeam(id, secret, machine.metadata!)),
            metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
            dataEncryptionKey: envelope, keyBasis: { dataEncryptionKey: envelope, metadataVersion: 1, daemonStateVersion: 0 } };
        const managed = { ...row, id: managedId, access: { ...aliceAccess, custodian: { accountId: 'carol', displayName: 'Carol' } } };
        const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl: 'https://recipient-unknown-fact.test', serverIdentityId: homeId,
            accountId: 'alice', accountMode: 'e2ee',
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            credentials: { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret) } }],
            route: request => request.path.endsWith('/data-key-envelopes') ? Response.json({
                machineId: request.path.split('/')[3], installationId, encryptionMode: 'e2ee',
                custodianAccountId: request.path.includes(managedId) ? 'carol' : 'alice',
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(envelope)),
                callerDataEncryptionKey: envelope, nextCursor: null,
                content: { metadata: row.metadata, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 }, recipients: [],
            }) : undefined });
        try {
            const scope = { serverId: home.homes.resource!.id, accountId: 'alice' };
            await prepareMachineDataKeyEnvelopesForMachines({ scope,
                machines: [row, managed], publishedRows: [row, managed], recipientChangeCursors: new Map(), isCurrent: () => true });
            const envelopeRequests = () => home.requests.filter(request => request.path.endsWith('/data-key-envelopes'))
                .map(request => [request.method, request.path.split('/')[3]]);
            expect(envelopeRequests()).toEqual([['GET', id]]);
            // Asked explicitly, a Manage holder with an open key still sends nothing for its owner.
            expect(await prepareMachineDataKeyEnvelopesForScope({ scope, machineId: managedId,
                resolveTransferableMachineDataKey: async () => key })).toEqual({ kind: 'pending_holder' });
            expect(envelopeRequests()).toEqual([['GET', id], ['GET', managedId]]);
        } finally { await home.dispose(); }
    });

    it('reports an unavailable shipped phone worker instead of an unavailable Machine', async () => {
        const secret = new Uint8Array(32).fill(63);
        const author = await Encryption.create(secret);
        author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const envelope = encodeBase64(await author.encryptEncryptionKey(new Uint8Array(32).fill(12), { suite: 'legacy', purpose: 'machine' }));
        const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl: 'https://native-worker-unavailable.test', serverIdentityId: homeId,
            accountId: 'alice', accountMode: 'e2ee',
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            credentials: { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret) } }],
            route: request => request.path.endsWith('/data-key-envelopes') ? Response.json({
                machineId: 'shared-machine', installationId, custodianAccountId: 'alice', encryptionMode: 'e2ee',
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(envelope)),
                callerDataEncryptionKey: envelope, nextCursor: null,
                content: { metadata: '', metadataVersion: 1, daemonState: null, daemonStateVersion: 0 }, recipients: [],
            }) : undefined });
        const { NativeCryptoWorkerUnavailableError, NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON } = await import('@/sync/encryption/nativeCryptoWorker/types');
        try {
            await expect(prepareMachineDataKeyEnvelopesForScope({ scope: { serverId: home.homes.resource!.id, accountId: 'alice' },
                machineId: 'shared-machine', isCurrent: () => true,
                resolveTransferableMachineDataKey: async () => {
                    throw new NativeCryptoWorkerUnavailableError(NATIVE_CRYPTO_WORKER_PROBE_FAILURE_REASON.missing);
                } })).resolves.toEqual({ kind: 'unavailable', code: 'native_crypto_worker_unavailable' });
        } finally { await home.dispose(); }
    });

    it('reads only pending recipient work across cold start, navigation and recipient changes', async () => {
        const secret = new Uint8Array(32).fill(61);
        const author = await Encryption.create(secret);
        author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const ids = Array.from({ length: 128 }, (_, index) => `recipient-scale-${index}`);
        const keys = new Map(ids.map((id, index) => [id, new Uint8Array(32).fill((index % 200) + 1)]));
        await author.initializeMachines(keys);
        let revision = 1;
        let machines = await Promise.all(ids.map(async id => {
            const machine = createMachineFixture({ id, access: aliceAccess, storageMode: 'e2ee' });
            const envelope = encodeBase64(await author.encryptEncryptionKey(keys.get(id)!, { suite: 'legacy', purpose: 'machine' }));
            return { ...machine, installationId, kind: 'persistent' as const, revokedAt: null, replacedByMachineId: null,
                metadata: await author.getMachineEncryption(id)!.encryptMetadata(await shareWithTeam(id, secret, machine.metadata!)),
                metadataVersion: revision, daemonState: null, daemonStateVersion: revision,
                keyBasis: { dataEncryptionKey: envelope, metadataVersion: revision, daemonStateVersion: revision },
                dataEncryptionKey: envelope, recipientWorkPending: false, recipientWorkCursor: 0 };
        }));
        const rowsById = () => new Map(machines.map(machine => [machine.id, machine]));
        const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl: 'https://recipient-scale.test', serverIdentityId: homeId,
            accountId: 'alice', accountMode: 'e2ee',
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            credentials: { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret) } }],
            route: request => {
                if (!request.path.endsWith('/data-key-envelopes')) return undefined;
                const machine = rowsById().get(request.path.split('/')[3]!);
                if (!machine?.dataEncryptionKey) return Response.json({ kind: 'refused', code: 'machine_unavailable' });
                return Response.json({ machineId: machine.id, installationId, custodianAccountId: 'alice', encryptionMode: 'e2ee',
                    machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(machine.keyBasis!.dataEncryptionKey!)),
                    callerDataEncryptionKey: machine.dataEncryptionKey, nextCursor: null,
                    content: { metadata: machine.metadata, metadataVersion: machine.metadataVersion,
                        daemonState: machine.daemonState, daemonStateVersion: machine.daemonStateVersion }, recipients: [] });
            } });
        const scope = { serverId: home.homes.resource!.id, accountId: 'alice' };
        const recipientChangeCursors = new Map<string, number>();
        const reads = () => home.requests.filter(request => request.path.endsWith('/data-key-envelopes'));
        const refresh = () => prepareMachineDataKeyEnvelopesForMachines({ scope, machines, publishedRows: machines,
            recipientChangeCursors, isCurrent: () => true });
        try {
            await refresh();
            expect(reads()).toHaveLength(0);
            for (revision = 2; revision <= 5; revision++) {
                machines = machines.map(machine => ({ ...machine, daemonStateVersion: revision,
                    keyBasis: { ...machine.keyBasis!, daemonStateVersion: revision } }));
                const before = reads().length;
                await refresh();
                expect(reads().length - before).toBe(0);
            }
            const changedId = ids[73]!;
            const pendingIds = new Set([ids[3]!, ids[17]!, changedId]);
            machines = machines.map(machine => ({ ...machine, recipientWorkPending: pendingIds.has(machine.id) }));
            await refresh();
            expect(reads()).toHaveLength(pendingIds.size);
            const beforeNavigation = reads().length;
            await refresh();
            expect(reads()).toHaveLength(beforeNavigation);
            const beforeRecipientChange = reads().length;
            recipientChangeCursors.set(changedId, 1);
            await refresh();
            expect(reads().slice(beforeRecipientChange).map(request => request.path.split('/')[3])).toEqual([changedId]);
        } finally { await home.dispose(); }
    });

    it('keeps pending recipient work once per real Sync census across warm and hydrated publications, then retries a new census', async () => {
        const secret = new Uint8Array(32).fill(39);
        const author = await Encryption.create(secret);
        author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const ids = ['sync-recipient-a', 'sync-recipient-b'];
        const keys = new Map(ids.map((id, index) => [id, new Uint8Array(32).fill(index + 7)]));
        await author.initializeMachines(keys);
        const authored = await Promise.all(ids.map(async id => {
            const machine = createMachineFixture({ id, activeAt: Date.now(), access: aliceAccess });
            const envelope = encodeBase64(await author.encryptEncryptionKey(keys.get(id)!, { suite: 'legacy', purpose: 'machine' }));
            return { ...machine, kind: 'persistent' as const, revokedAt: null, replacedByMachineId: null,
                metadata: await author.getMachineEncryption(id)!.encryptMetadata(machine.metadata!),
                daemonState: null, daemonStateVersion: 0,
                keyBasis: { dataEncryptionKey: envelope, metadataVersion: 1, daemonStateVersion: 0 },
                dataEncryptionKey: envelope, recipientWorkPending: true, recipientWorkCursor: 0 } satisfies FetchedMachineRow;
        }));
        let rows: readonly FetchedMachineRow[] = [];
        const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl: 'https://sync-recipient-pass.test',
            accountId: 'alice', accountMode: 'e2ee',
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            credentials: { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret) } }],
            route: request => {
                if (request.path === '/v1/machines') return Response.json(rows);
                if (!request.path.endsWith('/data-key-envelopes')) return undefined;
                // The owner's missing published key is retryable at the next census,
                // not once for every display/hydration publication of this census.
                return Response.json({ machineId: request.path.split('/')[3], custodianAccountId: 'alice', encryptionMode: 'e2ee',
                    machineOwnerEnvelopeFingerprint: null, callerDataEncryptionKey: null, nextCursor: null,
                    content: { metadata: '', metadataVersion: 1, daemonState: null, daemonStateVersion: 0 }, recipients: [] });
            } });
        try {
            const { sync } = await import('@/sync/sync');
            const { storage } = await import('@/sync/domains/state/storage');
            rows = authored;
            const reads = () => home.requests.filter(request => request.path.endsWith('/data-key-envelopes'));
            await sync.refreshMachines();
            await vi.waitFor(() => expect(ids.map(id => storage.getState().machines[id]?.metadataVersion)).toEqual([1, 1]));
            await vi.waitFor(() => expect(reads()).toHaveLength(ids.length));
            await flushHookEffects({ cycles: 12, turns: 2 });
            expect.soft(reads().map(request => request.path.split('/')[3]).sort()).toEqual([...ids].sort());
            await sync.refreshMachines();
            await vi.waitFor(() => expect(reads()).toHaveLength(ids.length * 2));
            await flushHookEffects({ cycles: 12, turns: 2 });
            expect(reads().map(request => request.path.split('/')[3]).sort()).toEqual([...ids, ...ids].sort());
        } finally { await home.dispose(); }
    });

    it.each(['replaced', 'revoked'] as const)('does not prepare a %s Machine despite a stale Manage-ready projection', async retirement => {
        const secret = new Uint8Array(32).fill(27);
        const terminal = retirement === 'replaced' ? { replacedByMachineId: 'replacement', revokedAt: null }
            : { replacedByMachineId: null, revokedAt: 0 };
        const access = { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage' as const,
            resourceMode: 'e2ee' as const, accessState: 'ready' as const };
        const row = { id: 'retired-machine', ...terminal, storageMode: 'e2ee', dataEncryptionKey: null,
            metadata: encodeBase64(encryptLegacy({ host: 'host', platform: 'linux', happyCliVersion: '0.2',
                homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }, secret)),
            metadataVersion: 1, daemonState: null, daemonStateVersion: 0, access };
        const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl: `https://retired-${retirement}.test`,
            accountId: 'alice', accountMode: 'e2ee',
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            credentials: { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret) } }],
            route: request => request.path === '/v1/machines/retired-machine'
                ? Response.json({ machine: row }) : Response.json({ kind: 'refused', code: 'machine_unavailable' }) });
        const scope = { serverId: home.homes.resource!.id, accountId: 'alice' };
        const machine = createMachineFixture({ id: row.id, ...terminal, access });
        const machineRequests = () => home.requests.filter(request => request.path.startsWith('/v1/machines/'));
        try {
            for (let pass = 0; pass < 3; pass++) {
                await prepareMachineDataKeyEnvelopesForMachines({ scope, machines: [{ ...machine, activeAt: pass }],
                    recipientChangeCursors: new Map([[machine.id, pass]]), isCurrent: () => true });
            }
            expect.soft(machineRequests()).toEqual([]);
            const beforeExplicit = machineRequests().length;
            expect(await prepareMachineDataKeyEnvelopesForScope({ scope, machineId: machine.id }))
                .toEqual({ kind: 'unavailable', code: 'machine_unavailable' });
            expect(machineRequests().slice(beforeExplicit).map(request => [request.method, request.path]))
                .toEqual([['GET', '/v1/machines/retired-machine']]);
        } finally { await home.dispose(); }
    });

    it('retries an unprepared recipient on a later census even under the same current authority', async () => {
        const secret = new Uint8Array(32).fill(27);
        const author = await Encryption.create(secret);
        author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const key = new Uint8Array(32).fill(28);
        const dataEncryptionKey = encodeBase64(await author.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }));
        const metadata = encodeBase64((await new AES256Encryption(key).encrypt([{ host: 'fleet', platform: 'linux', happyCliVersion: '0.3',
            homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }]))[0]!);
        const ids = Array.from({ length: 12 }, (_, index) => `fleet-${index}`);
        const rowFor = (id: string) => ({ id, revokedAt: null, replacedByMachineId: null, storageMode: 'e2ee' as const, dataEncryptionKey, metadata,
            metadataVersion: 1, daemonState: null, daemonStateVersion: 0, access: aliceAccess, recipientWorkPending: true, recipientWorkCursor: 0 });
        const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl: 'https://fleet-read.test',
            accountId: 'alice', accountMode: 'e2ee',
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
            credentials: { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret) } }],
            // The Home names no current owner key yet, so the preparation ends pending rather than prepared.
            route: request => request.path.endsWith('/data-key-envelopes') ? Response.json({
                machineId: request.path.split('/')[3], custodianAccountId: 'alice', encryptionMode: 'e2ee',
                machineOwnerEnvelopeFingerprint: null, callerDataEncryptionKey: null, nextCursor: null,
                content: { metadata: '', metadataVersion: 1, daemonState: null, daemonStateVersion: 0 }, recipients: [] })
                : Response.json({ kind: 'refused', code: 'machine_unavailable' }) });
        const scope = { serverId: home.homes.resource!.id, accountId: 'alice' };
        const machines = ids.map(id => createMachineFixture({ id, access: aliceAccess }));
        const publishedRows = ids.map(id => ({ ...createMachineFixture({ id, access: aliceAccess }), ...rowFor(id) }));
        const isCurrent = () => true;
        try {
            for (let census = 0; census < 3; census++) {
                await prepareMachineDataKeyEnvelopesForMachines({ scope, machines, publishedRows, recipientChangeCursors: new Map(), isCurrent });
            }
            const requests = home.requests.filter(request => request.path.startsWith('/v1/machines/fleet-'));
            expect(requests.filter(request => request.path.endsWith('/data-key-envelopes'))).toHaveLength(ids.length * 3);
            expect(requests.filter(request => !request.path.endsWith('/data-key-envelopes'))).toEqual([]);
        } finally { await home.dispose(); }
    });

    it('converts retained historical content through the custodian snapshot when persisted Account mode is plain', async () => {
        const secret = new Uint8Array(32).fill(73);
        const historicalMetadata = { host: 'old-host', platform: 'linux', happyCliVersion: '0.2', homeDir: '/home/owner',
            happyHomeDir: '/home/owner/.happier', displayName: 'Retained workstation' };
        const historicalState = { status: 'stopped' };
        let metadata = encodeBase64(encryptLegacy(historicalMetadata, secret));
        let daemonState = encodeBase64(encryptLegacy(historicalState, secret));
        let envelope: string | null = null;
        let revision = 1;
        let storageMode: 'e2ee' | 'plain' = 'e2ee';
        const row = () => ({ id: 'historical-machine', storageMode, metadata, daemonState,
            dataEncryptionKey: envelope, metadataVersion: revision, daemonStateVersion: revision,
            keyBasis: { dataEncryptionKey: envelope, metadataVersion: revision, daemonStateVersion: revision } });
        const path = '/v1/machines/historical-machine';
        const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl: 'https://plain-history.test',
            accountId: 'alice', accountMode: 'plain', encryptionCurrentness: createPlainAccountEncryptionCurrentnessFixture,
            credentials: { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret), custody: 'historical' } }],
            route: request => {
                if (request.path === path) return Response.json({ machine: { ...row(), storageMode: 'plain',
                    metadata: storageMode === 'plain' ? metadata : null, daemonState: storageMode === 'plain' ? daemonState : null,
                    access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain',
                        accessState: storageMode === 'plain' ? 'ready' : 'refused' } } });
                if (request.path === `${path}/content-key/transition`) {
                    if (request.method === 'GET') return Response.json({ machine: row() });
                    const input = MachineContentKeyTransitionInputV1Schema.parse(request.body);
                    expect(input.expected).toEqual(row().keyBasis);
                    envelope = input.next.dataEncryptionKey;
                    metadata = input.next.metadata;
                    daemonState = input.next.daemonState!;
                    revision++;
                    storageMode = 'plain';
                    return Response.json({ kind: 'committed', machine: row() });
                }
                if (request.path === `${path}/data-key-envelopes`) return storageMode === 'plain'
                    ? Response.json({ machineId: 'historical-machine', custodianAccountId: 'alice', encryptionMode: 'plain',
                        machineOwnerEnvelopeFingerprint: null, callerDataEncryptionKey: null, nextCursor: null, recipients: [],
                        content: { metadata, metadataVersion: revision, daemonState, daemonStateVersion: revision } })
                    : Response.json({ kind: 'refused', code: 'access_denied' });
                return undefined;
            } });
        try {
            expect(await prepareMachineDataKeyEnvelopesForScope({
                scope: { serverId: home.homes.resource!.id, accountId: 'alice' }, machineId: 'historical-machine',
            })).toEqual({ kind: 'prepared' });
            expect(envelope).toBe(MACHINE_PLAIN_DATA_KEY_MARKER);
            expect(decodePlainMachineStoredContent(metadata)).toEqual(historicalMetadata);
            expect(decodePlainMachineStoredContent(daemonState)).toEqual(historicalState);
            expect(readScopedAccountEncryption(home.homes.resource!.id)).toBeNull();
            expect(home.requests.filter(request => request.path.startsWith(path)).map(request => [request.method, request.path]))
                .toEqual([['GET', path], ['GET', `${path}/content-key/transition`],
                    ['POST', `${path}/content-key/transition`], ['GET', `${path}/data-key-envelopes`]]);
        } finally { await home.dispose(); }
    });

    it.each(['dataKey', 'legacy', 'mixed-legacy', 'malformed-present', 'lost-ack', 'paired-after-rotation'] as const)('prepares %s custody under the resource Home and preserves edited content', async variant => {
        const secret = new Uint8Array(32).fill(27);
        const previousSecret = new Uint8Array(32).fill(26);
        const rotated = variant === 'paired-after-rotation'
            ? await createRotatedRecoveryAccountFixture({ homeId, accountId: 'alice', previousSecret, currentSecret: secret })
            : null;
        const firstGrant = variant === 'mixed-legacy' || rotated !== null;
        const usesDataKey = variant === 'dataKey' || variant === 'lost-ack' || rotated !== null;
        const owner = usesDataKey ? nacl.box.keyPair() : nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret));
        const recipient = nacl.box.keyPair();
        const signing = nacl.sign.keyPair();
        // Both Accounts are enrolled: the Home publishes their signed current recipients, and new keys seal only to those.
        const contentRoot = deriveAccountContentRootV2(secret);
        const ownerRecipient = await makeSignedAccountResourceRecipient({ homeId, accountId: 'alice', recoverySecret: secret });
        const bobRecipient = await makeSignedAccountResourceRecipient({ homeId, accountId: 'bob', recoverySecret: new Uint8Array(32).fill(28) });
        const kem = await loadXWingDraft11();
        const [ownerXWing, bobXWing] = await Promise.all([ownerRecipient, bobRecipient].map(({ xWingSeed }) => createXWingDraft11Recipient(xWingSeed)));
        const openMachineKey = (envelope: string, xWing: typeof ownerXWing) => openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(envelope), purpose: 'machine', recipient: xWing!, kem });
        // Observed ../0.2 f2dd8f01185784676b639cec5cf8a5ed79973301 legacy factory:
        // recovery-secret ciphertext, encryptionVariant='legacy', dataEncryptionKey=null.
        let ownerEnvelope: string | null = rotated ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine', suite: 'self', contentRoot: deriveAccountContentRootV2(previousSecret),
            dataKey: owner.secretKey, randomBytes: nacl.randomBytes,
        })) : usesDataKey ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: owner.secretKey, recipientPublicKey: owner.publicKey, randomBytes: nacl.randomBytes }))
            : variant === 'malformed-present' ? encodeBase64(new Uint8Array([0, 1, 2])) : null;
        const ownMetadata = { host: 'host', platform: 'linux', happyCliVersion: '0.2', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier', displayName: 'Edited workstation', username: 'alice' };
        // The grant itself writes the first share record; the other computers are already shared.
        const editedMetadata = firstGrant ? ownMetadata : await shareWithTeam('machine', secret, ownMetadata);
        const editedState = { status: 'running', pid: 42, httpPort: 4321 };
        let metadata = encodeBase64(usesDataKey ? (await new AES256Encryption(owner.secretKey).encrypt([editedMetadata]))[0]! : encryptLegacy(editedMetadata, secret));
        let daemonState = encodeBase64(usesDataKey ? (await new AES256Encryption(owner.secretKey).encrypt([editedState]))[0]! : encryptLegacy(editedState, secret));
        let revision = 3;
        let delivered: Uint8Array | null = null;
        let recipientBindingAvailable = true;
        const isSharingRace = variant === 'mixed-legacy';
        const team = { kind: 'team' as const, teamId: 'mixed-team' };
        let grantSaved = false;
        const releaseDelivery = createDeferred<void>();
        let deliveryStarted = false;
        let censusGate: Promise<void> | undefined;
        let censusEntered: (() => void) | undefined;
        const fingerprint = bobRecipient.verified.bindingFingerprint;
        const row = () => ({ id: 'machine', installationId, dataEncryptionKey: ownerEnvelope, metadata, metadataVersion: revision, daemonState, daemonStateVersion: revision,
            keyBasis: { dataEncryptionKey: ownerEnvelope, metadataVersion: revision, daemonStateVersion: revision },
            access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const } });
        const homeSocket = firstGrant ? await serveHomeSocket() : null;
        homeSocket?.server.on('connection', socket => socket.on('machine-update-metadata', (raw, acknowledge) => {
            const write = MachineUpdateMetadataRequestSchema.parse(raw);
            if (write.expectedVersion !== revision || write.expectedDataEncryptionKey !== ownerEnvelope) {
                acknowledge({ result: 'error' });
                return;
            }
            metadata = write.metadata;
            revision++;
            acknowledge({ result: 'success', version: revision, metadata });
        }));
        const home = await serveAccountHomes({ homes: [
            { key: 'resource', serverUrl: homeSocket?.serverUrl ?? 'https://machine-custodian.test', serverIdentityId: homeId, accountId: 'alice', accountMode: 'e2ee',
                encryptionCurrentness: () => rotated?.currentness ?? (usesDataKey
                    ? createDataKeyAccountEncryptionCurrentnessFixture({ machineKey: owner.secretKey, publicKey: owner.publicKey })
                    : createLegacyAccountEncryptionCurrentnessFixture({ secret })),
                credentials: rotated ? { token: createAccountTokenForTests('alice'), rotatedContent: {
                    contentRoot: encodeBase64(contentRoot), recoveryLocator: encodeBase64(rotated.locator),
                } } : usesDataKey ? { token: createAccountTokenForTests('alice'), encryption: { publicKey: encodeBase64(owner.publicKey), machineKey: encodeBase64(owner.secretKey), contentRoot: encodeBase64(contentRoot) } }
                    : { token: createAccountTokenForTests('alice'), secret: encodeBase64(secret) } },
            { key: 'focused', serverUrl: 'https://machine-focused-custodian.test', accountId: 'cara' },
        ], route: async request => {
            if (request.home !== 'resource') return undefined;
            if (rotated && request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return Response.json(rotated.historyResponse);
            // A Home reached over plain HTTP proves its saved identity first.
            if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({ features: {},
                capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
            if (request.path.endsWith('/data-key-envelopes') && request.method === 'GET' && censusGate) {
                censusEntered?.();
                await censusGate;
            }
            if (request.path === '/v1/machines/machine/access' && request.method === 'PUT') {
                grantSaved = true;
                return Response.json({ kind: 'saved', grant: { machineId: 'machine', principal: team, level: 'view' },
                    readiness: isSharingRace ? 'key_pending' : 'refused', canPrepareKeys: true });
            }
            if (isSharingRace && request.path === '/v1/machines/machine/access' && request.method === 'GET') {
                const readiness = delivered ? 'ready' : 'key_pending';
                return Response.json({ machineId: 'machine', custodian: aliceAccess.custodian, access: aliceAccess,
                    canManage: true, ownDirectGrant: false, ownAccessSources: [],
                    grants: grantSaved ? [{ machineId: 'machine', principal: team, level: 'view', display: { name: 'Team' }, readiness,
                        audience: [{ accountId: 'bob', displayName: 'Bob', readiness, canPrepareKeys: !delivered,
                            reason: delivered ? null : 'recipient_key_pending' }],
                        removal: { losesAccessAccountIds: ['bob'] } }] : [],
                });
            }
            if (request.path === '/v1/machines/machine') return Response.json({ machine: row() });
            if (request.path.endsWith('/content-key/transition')) {
                if (request.method === 'GET') return Response.json({ machine: row(), accountRecipient: ownerRecipient.projection });
                const input = MachineContentKeyTransitionInputV1Schema.parse(request.body);
                expect(input.expected).toEqual(row().keyBasis);
                expect(input.recipientContentPublicKeyFingerprint).toBe(ownerRecipient.verified.bindingFingerprint);
                ownerEnvelope = input.next.dataEncryptionKey;
                metadata = input.next.metadata;
                daemonState = input.next.daemonState!;
                revision++;
                if (variant === 'lost-ack') throw new TypeError('Connection lost after commit');
                return Response.json({ kind: 'committed', machine: row() });
            }
            if (request.path.endsWith('/data-key-envelopes') && request.method === 'PATCH') {
                const input = MachineRecipientKeyEnvelopeCommitInputV1Schema.parse({ machineId: 'machine',
                    ...lazyZodSchema(() => z.omit(MachineRecipientKeyEnvelopeCommitInputV1Schema, { machineId: true })).parse(request.body) });
                expect(input.expectedCallerDataEncryptionKey).toBe(ownerEnvelope);
                expect(input.expectedMachineOwnerEnvelopeFingerprint).toBe(computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(ownerEnvelope!)));
                expect(input.expectedMetadataVersion).toBe(revision);
                expect(input.recipientKeyEnvelopes).toMatchObject([{ recipientAccountId: 'bob', recipientContentPublicKeyFingerprint: fingerprint }]);
                if (isSharingRace) {
                    deliveryStarted = true;
                    await releaseDelivery.promise;
                }
                delivered = openMachineKey(input.recipientKeyEnvelopes[0]!.encryptedDataKey, bobXWing);
                return Response.json({ appliedRecipientAccountIds: ['bob'], skippedRecipientAccountIds: [] });
            }
            if (request.path.endsWith('/data-key-envelopes') && (!ownerEnvelope || variant === 'malformed-present')) return Response.json({ kind: 'refused', code: 'encryption_material_unavailable' }, { status: 409 });
            if (request.path.endsWith('/data-key-envelopes')) return Response.json({ machineId: 'machine', installationId, custodianAccountId: 'alice', encryptionMode: 'e2ee',
                machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(ownerEnvelope!)), callerDataEncryptionKey: ownerEnvelope, nextCursor: null,
                content: { metadata, metadataVersion: revision, daemonState, daemonStateVersion: revision }, recipients: [...(delivered ? [] : [{ recipientAccountId: 'bob', teamIds: ['mixed-team'],
                    contentKey: recipientBindingAvailable ? { status: 'available', accountSigningPublicKey: Buffer.from(signing.publicKey).toString('hex'), contentPublicKey: encodeBase64(recipient.publicKey),
                        contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: recipient.publicKey })) }
                        : { status: 'unavailable', reason: 'encryption_setup_required' },
                    ...(recipientBindingAvailable ? bobRecipient.projection : {}),
                    contentPublicKeyFingerprint: recipientBindingAvailable ? fingerprint : null, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }]),
                    ...(variant === 'mixed-legacy' ? [{ recipientAccountId: 'plain-member', teamIds: ['mixed-team'], contentKey: { status: 'unavailable', reason: 'plain_account' },
                        contentPublicKeyFingerprint: null, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] : [])] });
            return undefined;
        } });
        const machineRequests = () => home.requests.filter(request => request.path.startsWith('/v1/machines/'));
        try {
            if (variant === 'malformed-present') {
                expect(await prepareMachineDataKeyEnvelopesForScope({ scope: { serverId: home.homes.resource!.id, accountId: 'alice' }, machineId: 'machine' })).toMatchObject({ kind: 'unavailable' });
                expect(machineRequests().some(request => request.method === 'POST' || request.method === 'PATCH')).toBe(false);
                expect(delivered).toBeNull();
                return;
            }
            const scope = { serverId: home.homes.resource!.id, accountId: 'alice' };
            if (firstGrant) {
                if (isSharingRace) {
                    const restoreExecutor = await installRealActionExecutorModuleLoader();
                    const hook = await renderHook(() => useMachineShareController({ machineId: 'machine', machineName: 'Devbox', scope }));
                    try {
                        await vi.waitFor(() => expect(hook.getCurrent().response?.canManage).toBe(true));
                        review.confirm = undefined;
                        await act(async () => { hook.getCurrent().actions.addPrincipal(team); });
                        await vi.waitFor(() => expect(review.confirm).toBeTypeOf('function'));
                        await act(async () => { review.confirm!(true); });
                        await vi.waitFor(() => expect(deliveryStarted).toBe(true));
                        await act(async () => { publishHomeAccountChange(scope.serverId, ['machine']); });
                        await vi.waitFor(() => expect(hook.getCurrent().response?.grants[0]?.readiness).toBe('key_pending'));
                        await act(async () => { releaseDelivery.resolve(); });
                        await vi.waitFor(() => expect(hook.getCurrent().model.grants[0]?.operation.kind).toBe('idle'));
                        expect(hook.getCurrent().response?.grants[0]?.readiness).toBe('ready');
                    } finally {
                        releaseDelivery.resolve();
                        await hook.unmount();
                        restoreExecutor();
                    }
                } else {
                    expect(await executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set',
                        input: { serverId: scope.serverId, machineId: 'machine', principal: { kind: 'team', teamId: 'mixed-team' }, level: 'view' },
                    })).toMatchObject({ kind: 'saved', readiness: 'refused', canPrepareKeys: true });
                }
            } else {
                const fromList = { scope, machineId: 'machine', initialMachineRow: row() };
                expect(await prepareMachineDataKeyEnvelopesForScope(fromList)).toEqual({ kind: 'prepared' });
                // The authenticated list already supplied the owner observation. Only
                // unknown transition outcomes may require another physical row read.
                expect(machineRequests().filter(request => request.path === '/v1/machines/machine'))
                    .toHaveLength(variant === 'lost-ack' ? 1 : 0);
            }
            const currentKey = openMachineKey(ownerEnvelope!, ownerXWing);
            expect(delivered).toEqual(currentKey);
            expect(delivered).not.toBeNull();
            expect(delivered).not.toEqual(owner.secretKey);
            expect(delivered).not.toEqual(secret);
            expect((await new AES256Encryption(currentKey!).decrypt([decodeBase64(metadata)]))[0]).toEqual(firstGrant
                ? { ...editedMetadata, ownerShareStatement: { t: 'encrypted', c: expect.any(String) } } : editedMetadata);
            expect((await new AES256Encryption(currentKey!).decrypt([decodeBase64(daemonState)]))[0]).toEqual(editedState);
            const physical = machineRequests();
            expect(physical.every(request => request.home === 'resource' && request.accountId === 'alice')).toBe(true);
            expect(physical.filter(request => request.method === 'POST')).toHaveLength(1);
            if (variant === 'lost-ack') {
                expect(physical.filter(request => request.path === '/v1/machines/machine')).toHaveLength(1);
            }
            if (variant === 'dataKey') {
                // A later record of the same key goes on from an older list observation.
                const olderListRow = row();
                revision++;
                delivered = null;
                expect(await prepareMachineDataKeyEnvelopesForScope({ scope, machineId: 'machine', initialMachineRow: olderListRow }))
                    .toEqual({ kind: 'prepared' });
                expect(delivered).toEqual(currentKey);
                // Another key since that observation ends the pass before disclosure.
                const replacedKeyListRow = row();
                const replacementKey = new Uint8Array(32).fill(29);
                ownerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'self', contentRoot,
                    dataKey: replacementKey, randomBytes: nacl.randomBytes }));
                const replaced = await new AES256Encryption(replacementKey).encrypt([editedMetadata, editedState]);
                metadata = encodeBase64(replaced[0]!);
                daemonState = encodeBase64(replaced[1]!);
                revision++;
                delivered = null;
                const sent = () => machineRequests().filter(request => request.method === 'PATCH').length;
                const beforeReplacedKey = sent();
                expect(await prepareMachineDataKeyEnvelopesForScope({ scope, machineId: 'machine', initialMachineRow: replacedKeyListRow }))
                    .toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
                expect(sent()).toBe(beforeReplacedKey);
                // A later unseeded attempt still uses the ordinary fresh owner path.
                expect(await prepareMachineDataKeyEnvelopesForScope({ scope, machineId: 'machine' })).toEqual({ kind: 'prepared' });
                expect(delivered).toEqual(replacementKey);
                const accountModeReads = () => home.httpRequests.filter(request =>
                    request.home === 'resource' && request.path === '/v1/account/encryption').length;
                const beforeRepeatedPreparation = accountModeReads();
                for (let pass = 0; pass < 3; pass += 1) {
                    expect(await prepareMachineDataKeyEnvelopesForScope({ scope, machineId: 'machine' })).toEqual({ kind: 'prepared' });
                }
                // Explicit current Machine mode owns these resource reads. Repeated
                // invalidation must not perform an unrelated Account-mode N+1.
                expect(accountModeReads() - beforeRepeatedPreparation).toBe(0);
                expect(home.httpRequests.filter(request => request.path === '/v1/machines/machine')).toHaveLength(4);
                expect(machineRequests().filter(request => request.method === 'POST')).toHaveLength(1);
                const machine = createMachineFixture({ id: 'machine', active: false, dataEncryptionKey: ownerEnvelope,
                    keyBasis: row().keyBasis, metadataVersion: revision, daemonStateVersion: revision, access: { ...row().access, role: 'manage',
                        resourceMode: 'e2ee', accessState: 'ready' } });
                const recipientChangeCursors = new Map<string, number>();
                let lifetimeCurrent = true;
                const refresh = (activeAt: number) => prepareMachineDataKeyEnvelopesForMachines({ scope,
                    machines: [{ ...machine, activeAt, active: activeAt % 2 === 0 }],
                    publishedRows: [{ ...machine, ...row(), recipientWorkPending: delivered === null, recipientWorkCursor: 0 }],
                    recipientChangeCursors, isCurrent: () => lifetimeCurrent });
                const rowReadsBeforeRefresh = machineRequests().filter(request => request.path === '/v1/machines/machine').length;
                await refresh(1);
                expect(machineRequests().filter(request => request.path === '/v1/machines/machine')).toHaveLength(rowReadsBeforeRefresh);
                const censusReads = () => machineRequests().filter(request => request.path.endsWith('/data-key-envelopes') && request.method === 'GET').length;
                const before = censusReads();
                for (let presence = 2; presence <= 6; presence++) await refresh(presence);
                expect(censusReads() - before).toBe(0);
                recipientChangeCursors.set(machine.id, 1);
                const preparedKey = delivered;
                delivered = null; // A newly admitted recipient needs real delivery, not just a census.
                await refresh(7);
                expect(censusReads() - before).toBe(2); // Admission plus the existing final empty census.
                expect(delivered).toEqual(preparedKey);
                expect(machineRequests().filter(request => request.method === 'PATCH')).toHaveLength(4);
                await refresh(8);
                expect(censusReads() - before).toBe(2);
                const entered = createDeferred<void>();
                const release = createDeferred<void>();
                censusGate = release.promise;
                censusEntered = () => entered.resolve();
                recipientChangeCursors.set(machine.id, 2);
                const oldPass = refresh(9);
                await entered.promise;
                recipientChangeCursors.set(machine.id, 3);
                const changedWhileRunning = refresh(10);
                release.resolve();
                await Promise.all([oldPass, changedWhileRunning]);
                expect(censusReads() - before).toBe(4);
                const revokedEntered = createDeferred<void>();
                const revokedRelease = createDeferred<void>();
                censusGate = revokedRelease.promise;
                censusEntered = () => revokedEntered.resolve();
                recipientChangeCursors.set(machine.id, 4);
                const beforeAccessChange = refresh(11);
                await revokedEntered.promise;
                await prepareMachineDataKeyEnvelopesForMachines({ scope,
                    machines: [{ ...machine, access: { ...machine.access!, role: 'use' } }], recipientChangeCursors,
                    isCurrent: () => lifetimeCurrent });
                const afterAccessChange = refresh(12);
                revokedRelease.resolve();
                await Promise.all([beforeAccessChange, afterAccessChange]);
                // The completed pass delivered the key. Re-admitting Manage
                // with a settled work fact and the same cursor needs no pass.
                expect(censusReads() - before).toBe(5);
                censusGate = undefined;
                revision++;
                machine.keyBasis = row().keyBasis;
                await refresh(13); // Content revisions on the same owner envelope are not recipient demand.
                expect(censusReads() - before).toBe(5);
                machine.metadataVersion = revision;
                machine.daemonStateVersion = revision;
                await refresh(14);
                expect(censusReads() - before).toBe(5); // Hydrating that same published basis is not another input change.
                recipientChangeCursors.set(machine.id, 5);
                delivered = null;
                recipientBindingAvailable = false;
                await refresh(15);
                expect(delivered).toBeNull();
                recipientBindingAvailable = true;
                await refresh(16); // Missing binding is repaired without a Machine edit or cursor change.
                expect(delivered).toEqual(preparedKey);
                const beforeNewLifetime = censusReads();
                lifetimeCurrent = false;
                delivered = null;
                await prepareMachineDataKeyEnvelopesForMachines({ scope, machines: [machine], recipientChangeCursors, isCurrent: () => true });
                expect(censusReads() - beforeNewLifetime).toBe(2); // A retired crypto/Home lifetime cannot suppress new work.
                const beforeRetiredScope = machineRequests().length;
                const retiredScopePreparation = { scope, machineId: 'machine', initialMachineRow: row(), isCurrent: () => false };
                expect(await prepareMachineDataKeyEnvelopesForScope(retiredScopePreparation))
                    .toMatchObject({ kind: 'unavailable' });
                expect(machineRequests().slice(beforeRetiredScope)).toEqual([]);
            }
        } finally { await home.dispose(); await homeSocket?.close(); }
    });
});
