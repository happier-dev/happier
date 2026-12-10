import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodePlainMachineStoredContent} from '@happier-dev/protocol/machines/machineStoredContent';
import { type MachineUpdateMetadataRequest, type MachineUpdateMetadataResponse } from '@happier-dev/protocol/machines/metadataUpdate';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { AccessibleMachineAccessV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { MachineMetadata } from '@/sync/domains/state/storageTypes';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred } from '@/dev/testkit';
import type { Socket } from 'socket.io-client';

// The host graph imports Socket before the configured transport harness;
// hoist this genuine network boundary before those first imports.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const sent: MachineUpdateMetadataRequest[] = [];
let respond: (request: MachineUpdateMetadataRequest) => Promise<MachineUpdateMetadataResponse>;
const syncSockets: Socket[] = [];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
installDisconnectedServerSocketBoundary();
const configureMetadataSocket = (socket: Socket) => {
    if (typeof socket.auth === 'object' && socket.auth.clientPurpose === 'sync') syncSockets.push(socket);
    configureConnectedServerSocketBoundary(socket);
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, request: MachineUpdateMetadataRequest) => {
        if (event !== 'machine-update-metadata') throw new Error('Unexpected metadata socket event: ' + event);
        sent.push(request);
        return await respond(request);
    });
};

// Prepare the real Sync graph after transport boundaries, outside timed test setup.
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();

type StoreState = ReturnType<ReturnType<typeof import('@/sync/domains/state/storage').getStorage>['getState']>;
let initialState: StoreState;
let webLocks: ReturnType<typeof installWebLockManagerMock>;
async function fixture(mode: 'plain' | 'e2ee') {
    syncSockets.length = 0;
    const { encodeBase64 } = await import('@/encryption/base64');
    // Keep this Account's ordinary bearer valid through the live Socket dial.
    const token = createAccountTokenForTests('account-a', { currentAccount: true, expiresAtSeconds: Math.floor(Date.now() / 1000) + 3600 });
    const credentials = mode === 'plain' ? { token } : { token, secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') };
    // Reachability probes and captured Account requests share runtimeFetch.
    // Keep the canonical Home boundary installed so its Machine/settings/mode
    // replies reach the real finite-policy and Action admission owners too.
    const serverUrl = 'https://machine-metadata.test';
    const homeId = await homes.addHome({ name: 'Metadata Home', serverUrl,
        accountId: 'account-a', accountEncryptionMode: mode, credentials });
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    homes.answer(homeId, '/v1/account/encryption/currentness', { body: currentness });
    setSocketInitialCurrentnessBoundary((url, bearer) => new URL(url).origin === serverUrl && bearer === token ? currentness : undefined);
    connection = await restoreServerAccountForTest({ serverUrl, accountId: 'account-a', credentials, request: homes.request,
        configureSocket: configureMetadataSocket });
    await vi.waitFor(() => expect(syncSockets.some(socket => socket.connected)).toBe(true));
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    const sync = getSyncSingleton();
    // Cold restore deliberately leaves Profile hydration asynchronous. Settle
    // that real HTTP work before a metadata write captures the Account identity
    // across encryption; a connected Socket alone is not a hydrated Profile.
    await sync.refreshProfile();
    const { getStorage } = await import('@/sync/domains/state/storage');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    expect(getActiveServerAccountScope()).toEqual({ serverId: homeId, accountId: 'account-a' });
    expect(getStorage().getState().profile.id).toBe('account-a');
    const { MACHINE_PLAIN_DATA_KEY_MARKER } = await import('@happier-dev/protocol/machines/machineStoredContent');
    let dataEncryptionKey = MACHINE_PLAIN_DATA_KEY_MARKER;
    if (mode === 'e2ee') {
        if (!sync.encryption) throw new Error('expected_real_account_encryption');
        dataEncryptionKey = encodeBase64(await sync.encryption.encryptEncryptionKey(new Uint8Array(32).fill(23), { suite: 'legacy', purpose: 'machine' }), 'base64');
        sync.encryption.captureMachineEncryptionContext('m1', { dataEncryptionKey, expectedDataEncryptionKey: dataEncryptionKey });
        await sync.encryption.initializeMachines(new Map([['m1', new Uint8Array(32).fill(23)]]));
    }
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const machine = createMachineFixture({ id: 'm1', storageMode: mode, metadataVersion: 4, dataEncryptionKey });
    getStorage().getState().applyMachines([machine], false, { sourceServerId: homeId, sourceAccountId: 'account-a' });
    const metadata: MachineMetadata = { ...machine.metadata!, displayName: 'New Name' };
    return { sync, metadata, homeId, dataEncryptionKey };
}

function answerMachineMetadata(homeId: string, metadata: string, dataEncryptionKey: string, metadataVersion = 4) {
    const machine = createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' });
    homes.answer(homeId, '/v1/machines/m1', { body: { machine: {
        ...machine, metadata, metadataVersion, dataEncryptionKey,
        access: AccessibleMachineAccessV1Schema.parse({ ...machine.access,
            resourceMode: dataEncryptionKey === MACHINE_PLAIN_DATA_KEY_MARKER ? 'plain' : 'e2ee' }),
    } } });
}

describe('machineUpdateMetadata', () => {
    beforeEach(async () => {
        webLocks = installWebLockManagerMock();
        await homes.reset();
        // afterEach restores the native credential boundary; each real Action
        // capture must read this test's Home rather than the unseeded device store.
        installHomeGovernanceBoundaries(homes);
        await loadSyncSingletonForTests();
        const { getStorage } = await import('@/sync/domains/state/storage');
        initialState = getStorage().getState();
        sent.length = 0;
    });
    afterEach(async () => {
        await connection?.dispose();
        connection = undefined;
        setSocketInitialCurrentnessBoundary(() => undefined);
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        resetRuntimeFetch();
        await homes.reset();
        const { getStorage } = await import('@/sync/domains/state/storage');
        getStorage().setState(initialState, true);
        const { syncPerformanceTelemetry } = await import('@/sync/runtime/syncPerformanceTelemetry');
        syncPerformanceTelemetry.configure({ enabled: false });
        syncPerformanceTelemetry.reset();
        vi.restoreAllMocks();
        webLocks.restore();
    });

    it('observes a completed rename once after losing its acknowledgement', async () => {
        const { metadata, homeId, dataEncryptionKey } = await fixture('plain');
        respond = async request => {
            answerMachineMetadata(homeId, request.metadata, dataEncryptionKey, 5);
            throw new Error('metadata ACK lost');
        };
        const { machineUpdateMetadata } = await import('./machines');
        await expect(machineUpdateMetadata('m1', metadata, 4)).resolves.toMatchObject({ version: 5 });
        expect(sent).toHaveLength(1);
        expect(decodePlainMachineStoredContent(sent[0]!.metadata)).toMatchObject({ displayName: 'New Name' });
    });

    it('encrypts E2EE metadata and applies the updated metadata locally on success', async () => {
        const { sync, metadata, dataEncryptionKey } = await fixture('e2ee');
        const cipher = sync.encryption?.getMachineEncryption('m1');
        if (!cipher) throw new Error('expected_real_machine_cipher');
        const serverBytes = await cipher.encryptRaw(metadata);
        respond = async () => ({ result: 'success', version: 5, metadata: serverBytes });
        const { syncPerformanceTelemetry } = await import('@/sync/runtime/syncPerformanceTelemetry');
        syncPerformanceTelemetry.configure({ enabled: true });
        syncPerformanceTelemetry.reset();
        const { machineUpdateMetadata } = await import('./machines');
        await expect(machineUpdateMetadata('m1', metadata, 4)).resolves.toEqual({ version: 5 });
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ machineId: 'm1', expectedVersion: 4, expectedDataEncryptionKey: dataEncryptionKey });
        expect(() => decodePlainMachineStoredContent(sent[0]!.metadata)).toThrow();
        expect(await cipher.decryptRaw(sent[0]!.metadata)).toEqual(metadata);
        const { getStorage } = await import('@/sync/domains/state/storage');
        expect(getStorage().getState().machines.m1).toMatchObject({ metadataVersion: 5, metadata });
        expect(syncPerformanceTelemetry.snapshot().events.find((event) => event.name === 'sync.encryption.machine.encryptRaw.metadataWrite'))
            .toMatchObject({ count: 1, fields: { items: 1 } });
    });

    it('writes plaintext Machine metadata without requiring Account or Machine encryption', async () => {
        const { sync, metadata, dataEncryptionKey } = await fixture('plain');
        expect(sync.encryption).toBeNull();
        respond = async (request) => ({ result: 'success', version: 5, metadata: request.metadata });
        const { machineUpdateMetadata } = await import('./machines');
        await machineUpdateMetadata('m1', metadata, 4);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ machineId: 'm1', expectedVersion: 4, expectedDataEncryptionKey: dataEncryptionKey });
        expect(decodePlainMachineStoredContent(sent[0]!.metadata)).toEqual(metadata);
    });

    it('settles an acknowledged old write without publishing it over a replaced context', async () => {
        const { sync, metadata, dataEncryptionKey } = await fixture('e2ee');
        const issued = createDeferred<void>();
        const reply = createDeferred<MachineUpdateMetadataResponse>();
        respond = async () => { issued.resolve(); return await reply.promise; };
        const { machineUpdateMetadata } = await import('./machines');
        const pending = machineUpdateMetadata('m1', metadata, 4);
        await issued.promise;
        const { getStorage } = await import('@/sync/domains/state/storage');
        const current = getStorage().getState().machines.m1!;
        sync.encryption!.captureMachineEncryptionContext('m1', {
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        });
        getStorage().getState().applyMachines([{
            ...current, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            metadataVersion: 7, metadata: { ...current.metadata!, displayName: 'Converted current' },
        }]);
        reply.resolve({ result: 'success', version: 5, metadata: sent[0]!.metadata });
        expect(await pending).toMatchObject({ version: 5 });
        expect(sent).toHaveLength(1);
        expect(sent[0]?.expectedDataEncryptionKey).toBe(dataEncryptionKey);
        expect(getStorage().getState().machines.m1).toMatchObject({ metadataVersion: 7, metadata: { displayName: 'Converted current' } });
    });

    it('rebases finite policy over an unrelated metadata CAS change on the exact Machine', async () => {
        const { metadata, homeId } = await fixture('plain');
        const current = { ...metadata, displayName: 'Current Name' };
        answerMachineMetadata(homeId, encodePlainMachineStoredContent(current), MACHINE_PLAIN_DATA_KEY_MARKER);
        respond = async (request) => request.expectedVersion === 4
            ? { result: 'version-mismatch', version: 5, metadata: encodePlainMachineStoredContent({ ...current, displayName: 'Concurrent Name' }) }
            : { result: 'success', version: 6, metadata: request.metadata };
        const { machineWorkerPolicySet } = await import('./machineFinitePolicy');
        expect(await machineWorkerPolicySet('m1', {
            expectedPolicy: { accepting: true, runAtMost: null }, expectedMetadataVersion: 4,
            policy: { accepting: false, runAtMost: 2 },
        })).toEqual({ status: 'applied', policy: { accepting: false, runAtMost: 2 }, metadataVersion: 6 });
        expect(sent).toHaveLength(2);
        expect(decodePlainMachineStoredContent(sent[1]!.metadata)).toMatchObject({
            displayName: 'Concurrent Name', finitePolicyV1: { accepting: false, runAtMost: 2 },
        });
    });

    it('preserves a confirmed E2EE policy receipt after Account material retirement without stale publication', async () => {
        const { sync, metadata, homeId, dataEncryptionKey } = await fixture('e2ee');
        const capturedEncryption = sync.encryption;
        const cipher = capturedEncryption?.getMachineEncryption('m1');
        if (!cipher) throw new Error('expected_real_machine_cipher');
        answerMachineMetadata(homeId, await cipher.encryptRaw(metadata), dataEncryptionKey);
        const issued = createDeferred<void>();
        const reply = createDeferred<MachineUpdateMetadataResponse>();
        respond = async () => { issued.resolve(); return await reply.promise; };
        const { machineWorkerPolicySet } = await import('./machineFinitePolicy');
        const pending = machineWorkerPolicySet('m1', {
            expectedPolicy: { accepting: true, runAtMost: null }, expectedMetadataVersion: 4,
            policy: { accepting: false, runAtMost: 2 },
        });
        await issued.promise;
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ machineId: 'm1', expectedVersion: 4, expectedDataEncryptionKey: dataEncryptionKey });
        expect(() => decodePlainMachineStoredContent(sent[0]!.metadata)).toThrow();
        expect(await cipher.decryptRaw(sent[0]!.metadata)).toMatchObject({ finitePolicyV1: { accepting: false, runAtMost: 2 } });

        await homes.switchAccount(homeId, 'replacement');
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        // The real credential boundary returns the replacement's token-only
        // credential; the connection owner replaces the original E2EE runtime.
        await switchConnectionToActiveServer();
        expect(sync.encryption).toBeNull();
        const { getStorage } = await import('@/sync/domains/state/storage');
        expect(getStorage().getState().profileScope).toMatchObject({ serverId: homeId, accountId: 'replacement' });
        expect(getStorage().getState().machines.m1).toBeUndefined();

        reply.resolve({ result: 'success', version: 5, metadata: sent[0]!.metadata });
        expect(await pending).toEqual({ status: 'applied', policy: { accepting: false, runAtMost: 2 }, metadataVersion: 5 });
        expect(sync.encryption).toBeNull();
        expect(getStorage().getState().machines.m1).toBeUndefined();
        expect(sent).toHaveLength(1);
        expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
        expect(homes.requestsFor('/v1/machines/read-batch')[0]?.input).toMatchObject({ machineIds: ['m1'] });
    });

    it.each(['confirmed', 'lost', 'malformed', 'mismatched', 'version-mismatch', 'key-mismatch'] as const)(
        'verifies policy receipt custody after credential retirement without stale metadata (%s acknowledgement)', async (acknowledgement) => {
        const { metadata, homeId } = await fixture('plain');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { parseToken } = await import('@/utils/auth/parseToken');
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://machine-metadata.test', { serverId: homeId });
        if (!credentials) throw new Error('expected_current_metadata_home_credential');
        const accountId = parseToken(credentials.token);
        const { getStorage } = await import('@/sync/domains/state/storage');
        expect(getStorage().getState().profileScope).toMatchObject({ serverId: homeId, accountId });
        const settingsScope = getStorage().getState().settingsScope;
        expect(settingsScope).toMatchObject({ serverId: homeId, accountId });
        if (!settingsScope) throw new Error('expected_current_metadata_settings_scope');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const configuredSettings = settingsParse({ ...getStorage().getState().settings,
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.worker.policy.set': ['ui'] } },
        });
        const settingsVersion = (getStorage().getState().settingsVersion ?? 0) + 1;
        answerMachineMetadata(homeId, encodePlainMachineStoredContent(metadata), MACHINE_PLAIN_DATA_KEY_MARKER);
        homes.answer(homeId, '/v2/account/settings', { body: { content: { t: 'plain', v: configuredSettings }, version: settingsVersion } });
        // The restored active Account is the Action's canonical settings source;
        // a later HTTP answer alone cannot replace its already-published baseline.
        getStorage().getState().applySettingsForScope(settingsScope, configuredSettings, settingsVersion);
        expect(getStorage().getState().settingsVersion).toBe(settingsVersion);
        expect(getStorage().getState().settings.actionsSettingsV1.approvalWaivedSurfaces?.['machines.worker.policy.set']).toEqual(['ui']);
        respond = async (request) => {
            expect(request.expectedDataEncryptionKey).toBe(MACHINE_PLAIN_DATA_KEY_MARKER);
            expect(decodePlainMachineStoredContent(request.metadata)).toMatchObject({ finitePolicyV1: { accepting: false, runAtMost: 2 } });
            await homes.switchAccount(homeId, 'replacement');
            if (acknowledgement === 'lost') throw new TypeError('Metadata acknowledgement disconnected after dispatch');
            if (acknowledgement === 'malformed') return { result: 'success', version: -1, metadata: request.metadata };
            if (acknowledgement === 'mismatched') return { result: 'success', version: 5,
                metadata: encodePlainMachineStoredContent({ ...metadata, finitePolicyV1: { accepting: true, runAtMost: null } }) };
            if (acknowledgement === 'version-mismatch') return { result: 'version-mismatch', version: 5, metadata: request.metadata };
            if (acknowledgement === 'key-mismatch') return { result: 'key-mismatch' };
            return { result: 'success', version: 5, metadata: request.metadata };
        };
        const { createDefaultActionExecutor } = await import('./actions/defaultActionExecutor');
        expect(await createDefaultActionExecutor().execute('machines.worker.policy.set', {
            serverId: homeId, machineId: 'm1',
            expectedPolicy: { accepting: true, runAtMost: null }, expectedMetadataVersion: 4,
            policy: { accepting: false, runAtMost: 2 },
        }, { surface: 'ui', serverId: homeId, expectedAccountId: accountId })).toMatchObject({ ok: true,
            result: acknowledgement === 'confirmed'
                ? { status: 'applied', policy: { accepting: false, runAtMost: 2 }, metadataVersion: 5 }
                : { status: 'outcomeUnknown' } });
        expect(getStorage().getState().profileScope).toEqual({ serverId: homeId, accountId: 'replacement' });
        expect(getStorage().getState().machines.m1).toBeUndefined();
        expect(homes.findByServerUrl('https://machine-metadata.test')?.accountId).toBe('replacement');
        expect(sent).toHaveLength(1);
        expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
        expect(homes.requestsFor('/v1/machines/read-batch')[0]?.input).toMatchObject({ machineIds: ['m1'] });
    });

    it('preserves a typed Home stored-content upgrade requirement without a local snapshot preflight', async () => {
        const { sync, metadata, homeId } = await fixture('plain');
        expect(sync.encryption).toBeNull();
        homes.answer(homeId, '/v1/features', { body: { capabilities: { encryption: { storagePolicy: 'optional' } } } });
        respond = async () => ({
            error: 'client-upgrade-required',
            requirement: { v: 1, kind: 'account-stored-content', minimumProtocolVersion: 2 },
        });
        const { machineUpdateMetadata } = await import('./machines');
        await expect(machineUpdateMetadata('m1', metadata, 4)).rejects.toMatchObject({
            code: 'client-upgrade-required', retryable: false,
            requirement: { v: 1, kind: 'account-stored-content', minimumProtocolVersion: 2 },
        });
        // Compatibility admission is the server socket owner's verdict today,
        // not an invented client feature-snapshot preflight or plaintext fallback.
        expect(sent).toHaveLength(1);
        expect(decodePlainMachineStoredContent(sent[0]!.metadata)).toEqual(metadata);
        const { getStorage } = await import('@/sync/domains/state/storage');
        expect(getStorage().getState().machines.m1?.metadataVersion).toBe(4);
    });

    it.each(['plain', 'e2ee'] as const)('accepts a version-only slim success ACK without echoed metadata (%s)', async (mode) => {
        const { metadata } = await fixture(mode);
        respond = async () => ({ result: 'success', version: 5 });
        const { machineUpdateMetadata } = await import('./machines');
        await expect(machineUpdateMetadata('m1', metadata, 4)).resolves.toEqual({ version: 5 });
        expect(sent).toHaveLength(1);
        const { getStorage } = await import('@/sync/domains/state/storage');
        expect(getStorage().getState().machines.m1).toMatchObject({
            metadataVersion: 5,
            metadata: expect.objectContaining({ displayName: 'New Name' }),
        });
    });
});
