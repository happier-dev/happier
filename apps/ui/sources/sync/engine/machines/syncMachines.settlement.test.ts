import { useLayoutEffect, useSyncExternalStore } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as platformCrypto from 'rn-encryption';
import { readSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { MACHINE_PAIRING_STATUS_QUERY_V1, MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { StoredMachinePublishedMetadataV1Schema, StoredMachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { countStoreNotifications, createDeferred, createMachineFixture, createSessionFixture, renderHook } from '@/dev/testkit';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { hasCurrentMachineContent, readLiveMachineInventoryRows, resolveServerScopedMachineInventory } from '@/sync/domains/machines/resolveServerScopedMachines';
import { resolveAllProfileMachineInventorySnapshots } from '@/sync/domains/machines/machineInventorySnapshots';
import { Encryption } from '@/sync/encryption/encryption';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { resolveScopedMachineTransport } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { createFakeCryptoWorker } from '@/sync/encryption/nativeCryptoWorker/fakeCryptoWorker';
import { InvalidateSync } from '@/utils/sessions/sync';
import * as cryptoBatchYield from '@/sync/encryption/cryptoBatchYield';

import { buildUpdatedMachineFromSocketUpdate, fetchAndApplyMachines, type FetchedMachineRow } from './syncMachines';
import { createHydrationPublication } from './hydrationPublication';

const credentials = { token: 'header.eyJzdWIiOiJhY2NvdW50LTEifQ==.signature' };
const initialState = storage.getState();

afterEach(() => {
    vi.restoreAllMocks();
    storage.setState(initialState, true);
});

function createInventory() {
    const serverId = resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId);
    storage.setState({ machines: {}, machineDisplayById: {}, machinePresenceById: {},
        machinePresenceByServerId: {}, machineListByServerId: {}, machineRecordsByServerId: {}, machineListStatusByServerId: {} });
    const read = () => resolveServerScopedMachineInventory({ serverId, activeServerId: serverId,
        activeMachines: Object.values(storage.getState().machines),
        machineListByServerId: storage.getState().machineListByServerId,
        machineListStatusByServerId: storage.getState().machineListStatusByServerId });
    return { serverId, read, callbacks: {
        sourceServerId: serverId,
        getExistingMachine: (id: string) => storage.getState().machines[id],
        getMachineSnapshot: () => storage.getState().machines,
        applyMachines: (machines: Machine[], replace: boolean, _publishedRows?: readonly FetchedMachineRow[],
            warmDisplays?: NonNullable<Parameters<typeof initialState.applyMachines>[2]>['warmDisplays']) =>
            storage.getState().applyMachines(machines, replace, { sourceServerId: serverId, warmDisplays }),
        onListComplete: () => storage.getState().markMachineListSettled(serverId),
        onListUnavailable: () => storage.getState().markMachineListUnavailable(serverId),
    } };
}

describe('Machine-list settlement through sync and the real store', () => {

    it.each([[2, 1], [32, 17], [50, 370]])('publishes one Machine census for %i Sessions and %i Machines', async (sessionCount, machineCount) => {
        const inventory = createInventory();
        const sessions = Array.from({ length: sessionCount }, (_, index) => {
            const machineId = `machine-${index % machineCount}`;
            return buildSessionListRenderableFromSession(createSessionFixture({
                id: `session-${index}`,
                metadata: { machineId, host: machineId, path: `/home/tester/project-${index}` },
            }));
        });
        const rows = Array.from({ length: machineCount }, (_, index) => {
            const id = `machine-${index}`;
            return createPlainMachineRowFixture({ id, accountId: 'account-1' });
        });
        storage.getState().applyServerScopedSessionListRows(inventory.serverId, sessions, { source: 'query', mode: 'replace' });

        const readSessions = () => storage.getState().sessionListRowsByServerId[inventory.serverId];
        const readDisplay = () => storage.getState().machineDisplayById;
        const readInventory = () => storage.getState().machineListByServerId[inventory.serverId];
        const readIndex = () => storage.getState().sessionListIndexByServerId?.[inventory.serverId];
        let commits = 0;
        const mounted = await renderHook(() => {
            const sessions = useSyncExternalStore(storage.subscribe, readSessions);
            const displays = useSyncExternalStore(storage.subscribe, readDisplay);
            const machines = useSyncExternalStore(storage.subscribe, readInventory);
            const index = useSyncExternalStore(storage.subscribe, readIndex);
            useLayoutEffect(() => { commits++; });
            return { sessions, displays, machines, index };
        });
        const publications: { displayIds: string[]; inventoryIds: string[] }[] = [];
        const stop = storage.subscribe((state, previous) => {
            if (state.machineDisplayById !== previous.machineDisplayById
                || state.machineListByServerId !== previous.machineListByServerId
                || state.sessionListIndexByServerId !== previous.sessionListIndexByServerId) {
                publications.push({
                    displayIds: Object.keys(state.machineDisplayById),
                    inventoryIds: (state.machineListByServerId[inventory.serverId] ?? []).map(machine => machine.id),
                });
            }
        });
        const refresh = () => fetchAndApplyMachines({
            ...inventory.callbacks, credentials, expectedAccountMode: 'plain', encryption: null, machineDataKeys: new Map(),
            replace: true, request: async () => Response.json(rows),
            displayFirst: true,
        });
        try {
            const before = commits;
            await act(async () => { await refresh(); });
            const hydrated = mounted.getCurrent();
            const ids = rows.map(row => row.id);
            expect.soft(publications).toEqual([{ displayIds: ids, inventoryIds: ids }]);
            expect.soft(commits - before).toBe(1);
            expect(Object.keys(hydrated.sessions ?? {})).toEqual(sessions.map(session => session.id));
            expect(Object.keys(hydrated.displays)).toEqual(ids);
            expect(hydrated.machines?.map(machine => machine.id)).toEqual(ids);
            expect(hydrated.index).toBeDefined();

            const beforeReplay = commits;
            publications.length = 0;
            await act(async () => { await refresh(); });
            expect.soft(publications).toEqual([]);
            expect.soft(commits - beforeReplay).toBe(0);
            expect(mounted.getCurrent()).toBe(hydrated);
        } finally { stop(); await mounted.unmount(); }
    });

    it('publishes each released completion cohort once, with only changed records', async () => {
        const inventory = createInventory();
        const unchanged = createMachineFixture({ id: 'unchanged' });
        inventory.callbacks.applyMachines([unchanged], false);
        const retained = storage.getState().machines.unchanged;
        let released = false;
        const batches: Machine[][] = [];
        const publication = createHydrationPublication({
            readCurrentMachine: inventory.callbacks.getExistingMachine,
            isCohortReleased: () => released,
            cohortSize: 4,
            hasWaitingTasks: () => true,
            publish: machines => { batches.push(machines); inventory.callbacks.applyMachines(machines, false); },
        });
        for (let cohort = 0; cohort < 49; cohort++) {
            released = false;
            publication.enqueue({ ...unchanged });
            const machines = Array.from({ length: 4 }, (_, index) => createMachineFixture({ id: `cohort-${cohort}-${index}` }));
            for (const machine of machines) {
                publication.enqueue(machine);
                // Completions can arrive in different microtasks behind the
                // same existing crypto boundary; they still form one cohort.
                await Promise.resolve();
            }
            expect(batches).toHaveLength(cohort);
            released = true;
            publication.flush();
            expect(batches).toHaveLength(cohort + 1);
            expect(batches[cohort]!.map(machine => machine.id)).toEqual(machines.map(machine => machine.id));
        }
        expect(storage.getState().machines.unchanged).toBe(retained);
        publication.enqueue({ ...unchanged });
        await Promise.resolve();
        publication.flush();
        expect(batches).toHaveLength(49);
    });

    it.each([
        { consumer: 'healthy', daemon: false }, { consumer: 'throwing', daemon: false },
        { consumer: 'healthy', daemon: true },
    ])('coalesces completed 196-Machine hydration cohorts ($consumer, daemon=$daemon)', async ({ consumer, daemon }) => {
        const inventory = createInventory();
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const key = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
        const rows = Array.from({ length: 196 }, (_, index) => createPlainMachineRowFixture({
            id: `hydration-${index}`, accountId: 'account-1',
        }));
        await encryption.initializeMachines(new Map(rows.map(row => [row.id, key])));
        const metadata = createMachineFixture().metadata!;
        const ciphertext = await encryption.getMachineEncryption(rows[0]!.id)!.encryptMetadata(metadata);
        const daemonCiphertext = daemon ? await encryption.getMachineEncryption(rows[0]!.id)!.encryptDaemonState({ status: 'running' }) : null;
        for (const row of rows) Object.assign(row, { metadata: ciphertext, daemonState: daemonCiphertext,
            daemonStateVersion: daemon ? 1 : 0, dataEncryptionKey: envelope,
            access: { ...row.access!, resourceMode: 'e2ee' } });
        const unrelated = createMachineFixture({ id: 'unrelated' });
        inventory.callbacks.applyMachines([unrelated], false);
        const before = storage.getState().machines.unrelated;
        const cohorts = vi.spyOn(cryptoBatchYield, 'yieldToEventLoop');
        const errors = vi.spyOn(console, 'error');
        const consumerError = new Error('hydration consumer failed');
        let unrelatedRenders = 0;
        const hook = await renderHook(() => { unrelatedRenders++; return storage(state => state.machines.unrelated); });
        unrelatedRenders = 0;
        let hydrationPublications = 0;
        let unrelatedNotifications = 0;
        let consumerFailed = false;
        const stop = storage.subscribe((state, previous) => {
            if (state.machines.unrelated !== previous.machines.unrelated) unrelatedNotifications++;
            if (state.machines !== previous.machines && rows.some(row =>
                state.machines[row.id]?.metadata != null
                && state.machines[row.id] !== previous.machines[row.id])) {
                hydrationPublications++;
                if (consumer === 'throwing' && !consumerFailed) {
                    consumerFailed = true;
                    throw consumerError;
                }
            }
        });
        try {
            await fetchAndApplyMachines({ ...inventory.callbacks,
                credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') },
                expectedAccountMode: 'e2ee', encryption, machineDataKeys: new Map(), machineDisplayHydrationConcurrencyLimit: 4,
                request: async () => Response.json(rows),
                displayFirst: true,
            });
            console.info('[MACHINES-HYDRATE] cohorts', { consumer, daemon, publications: hydrationPublications,
                cohorts: cohorts.mock.calls.length, unrelatedRenders });
            // Timer releases are only one cohort boundary. Full completion
            // batches consume at least the existing concurrency's worth of
            // facts; once the FIFO drains only its in-flight phases remain.
            // Daemon admission can additionally release the last metadata names;
            // one completion can be handed out of the limiter during settlement.
            const concurrency = 4;
            const phases = daemon ? 2 : 1;
            const completionCohortBound = cohorts.mock.calls.length
                + Math.floor(rows.length * phases / concurrency)
                + concurrency * phases + (daemon ? concurrency : 0) + 1;
            expect.soft(hydrationPublications).toBeLessThanOrEqual(completionCohortBound);
            expect.soft(cohorts.mock.calls.length).toBeLessThan(rows.length);
            expect.soft(unrelatedNotifications).toBe(0);
            expect.soft(unrelatedRenders).toBe(0);
            expect(storage.getState().machines.unrelated).toBe(before);
            expect.soft(rows.every(row => storage.getState().machines[row.id]?.metadata?.host === metadata.host)).toBe(true);
            expect.soft(inventory.read().status).toBe('idle');
            if (consumer === 'throwing') expect(errors.mock.calls.some(args => args.includes(consumerError))).toBe(true);
        } finally { stop(); await hook.unmount(); }
    });

    it('publishes a cold fleet\'s hydration in a number of store commits that does not grow with the fleet', async () => {
        // QA A (483 Machines): a cold Home made 192 Machine store commits over 115 s, and each one re-rendered every
        // fleet-wide consumer, so the page stayed busy until hydration ended (BL2-MACHINE-CHOOSER-1119).
        const secret = new Uint8Array(32).fill(17);
        const hydrate = async (count: number) => {
            const inventory = createInventory();
            const encryption = await Encryption.create(secret);
            encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
            const key = new Uint8Array(32).fill(23);
            const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
            const rows = Array.from({ length: count }, (_, index) => createPlainMachineRowFixture({ id: `fleet-${index}`, accountId: 'account-1' }));
            await encryption.initializeMachines(new Map(rows.map(row => [row.id, key])));
            const cipher = encryption.getMachineEncryption(rows[0]!.id)!;
            const metadata = createMachineFixture().metadata!;
            const ciphertext = await cipher.encryptMetadata(metadata);
            const daemonCiphertext = await cipher.encryptDaemonState({ status: 'running' });
            for (const row of rows) Object.assign(row, { metadata: ciphertext, daemonState: daemonCiphertext, daemonStateVersion: 1,
                dataEncryptionKey: envelope, access: { ...row.access!, resourceMode: 'e2ee' } });
            const notifications = countStoreNotifications(storage);
            try {
                await fetchAndApplyMachines({ ...inventory.callbacks,
                    credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') },
                    expectedAccountMode: 'e2ee', encryption, machineDataKeys: new Map(), machineDisplayHydrationConcurrencyLimit: 4,
                    request: async () => Response.json(rows),
                    displayFirst: true,
                });
                // Every Machine is fully opened, so fewer commits did not drop content.
                expect(rows.every(row => storage.getState().machines[row.id]?.metadata?.host === metadata.host)).toBe(true);
                return notifications.read().filter(keys => keys.includes('machines')).length;
            } finally { notifications.stop(); storage.setState(initialState, true); }
        };
        const smallerFleetMachineCount = 160;
        const fleet = await hydrate(smallerFleetMachineCount);
        const doubled = await hydrate(2 * smallerFleetMachineCount);
        // Commits grow with the cohort count (logarithmically, 11 to 20 measured), never with the Machine count. A
        // per-Machine publication makes at least one commit per Machine, so the doubled fleet stays under the smaller
        // fleet's Machine count. (`doubled < 2 * fleet` cannot fail it: n + c commits double to 2n + c < 2 * (n + c).)
        expect(doubled).toBeLessThan(smallerFleetMachineCount);
    });

    it.each(['plain', 'e2ee'] as const)('reuses admitted %s page content and store identities until a revision changes', async (mode) => {
        const inventory = createInventory();
        const encryption = mode === 'e2ee' ? await Encryption.create(new Uint8Array(32).fill(17)) : null;
        encryption?.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const rows = Array.from({ length: 137 }, (_, index) => createPlainMachineRowFixture({
            id: `page-machine-${index}`, accountId: 'account-1',
        }));
        const metadata = createMachineFixture().metadata!;
        if (encryption) {
            const key = new Uint8Array(32).fill(23);
            const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
            await encryption.initializeMachines(new Map(rows.map(row => [row.id, key])));
            const cipher = encryption.getMachineEncryption(rows[0]!.id)!;
            const ciphertext = await cipher.encryptMetadata(metadata);
            const daemonState = await cipher.encryptDaemonState({ status: 'running' });
            for (const row of rows) Object.assign(row, { metadata: ciphertext, daemonState,
                dataEncryptionKey: envelope, access: { ...row.access!, resourceMode: 'e2ee' } });
        }
        const published: (readonly Parameters<typeof initialState.applyMachines>[0][number][])[] = [];
        const params = { ...inventory.callbacks,
            credentials: encryption ? { ...credentials, secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') } : credentials,
            expectedAccountMode: mode,
            encryption, machineDataKeys: new Map(), replace: true,
            request: async () => Response.json(rows),
            displayFirst: true,
            applyMachines: (machines: Parameters<typeof initialState.applyMachines>[0], replace: boolean) => {
                inventory.callbacks.applyMachines(machines, replace);
                published.push(machines.map(machine => storage.getState().machines[machine.id]!));
            },
        };
        await fetchAndApplyMachines(params);
        const baseline = storage.getState().machines;
        expect(Object.keys(baseline)).toHaveLength(rows.length);
        expect(Object.values(baseline).every(machine => machine.availability?.kind === 'available')).toBe(true);
        // Observe the real parsers without replacing internal behavior. These
        // counts measure repeated content admission, not incidental helper calls.
        const metadataParses = vi.spyOn(StoredMachinePublishedMetadataV1Schema, 'safeParse');
        const daemonParses = vi.spyOn(StoredMachinePublishedDaemonStateV1Schema, 'safeParse');
        const notifications = countStoreNotifications(storage);
        try {
            published.length = 0;
            await fetchAndApplyMachines(params);
            expect.soft(metadataParses).not.toHaveBeenCalled();
            expect.soft(daemonParses).not.toHaveBeenCalled();
            expect.soft(notifications.read()).toHaveLength(0);
            expect.soft(published.flat().every(machine => machine === baseline[machine.id])).toBe(true);
            expect(storage.getState().machines).toBe(baseline);

            metadataParses.mockClear(); daemonParses.mockClear(); notifications.reset(); published.length = 0;
            const changed = rows[0]!;
            const nextMetadata = { ...metadata, host: 'changed.example.test' };
            Object.assign(changed, { metadataVersion: changed.metadataVersion + 1,
                metadata: encryption ? await encryption.getMachineEncryption(changed.id)!.encryptMetadata(nextMetadata)
                    : (await import('@happier-dev/protocol/machines/machineStoredContent')).encodePlainMachineStoredContent(nextMetadata) });
            await fetchAndApplyMachines(params);
            expect(metadataParses).toHaveBeenCalledTimes(1);
            expect(daemonParses).not.toHaveBeenCalled();
            expect(notifications.read().length).toBeGreaterThan(0);
            expect(storage.getState().machines[changed.id]?.metadata?.host).toBe(nextMetadata.host);
            expect(storage.getState().machines[changed.id]).not.toBe(baseline[changed.id]);
            expect(Object.values(storage.getState().machines).filter(machine => machine.id !== changed.id)
                .every(machine => machine === baseline[machine.id])).toBe(true);
        } finally { notifications.stop(); }
    });

    it('withholds legacy E2EE admission after an envelope replacement until its content opens', async () => {
        const inventory = createInventory();
        const profile = { id: inventory.serverId, serverIdentityId: inventory.serverId, name: 'Test Home',
            serverUrl: 'https://census.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 };
        const liveRows = () => readLiveMachineInventoryRows({ profile, serverIdentityId: inventory.serverId,
            activeServerId: inventory.serverId, activeMachines: Object.values(storage.getState().machines),
            machineListByServerId: storage.getState().machineListByServerId,
            machineListStatusByServerId: storage.getState().machineListStatusByServerId });
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const oldKey = new Uint8Array(32).fill(23);
        const oldEnvelope = encodeBase64(await encryption.encryptEncryptionKey(oldKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
        const incumbent = createMachineFixture({ id: 'legacy-opened', activeAt: Date.now(), storageMode: 'e2ee',
            metadataVersion: 1, daemonStateVersion: 0, dataEncryptionKey: oldEnvelope });
        await encryption.initializeMachines(new Map([[incumbent.id, oldKey]]));
        storage.getState().applyMachines([incumbent], true, { sourceServerId: inventory.serverId });
        storage.getState().markMachineListSettled(inventory.serverId);
        expect(incumbent.keyBasis).toBeUndefined();
        expect([...liveRows()].map(machine => machine.id)).toEqual([incumbent.id]);

        const writer = await Encryption.create(secret);
        writer.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const nextKey = new Uint8Array(32).fill(29);
        const nextEnvelope = encodeBase64(await writer.encryptEncryptionKey(nextKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
        await writer.initializeMachines(new Map([[incumbent.id, nextKey]]));
        const nextMetadata = { ...incumbent.metadata!, host: 'opened-new-content.example.test' };
        const row: FetchedMachineRow = { ...incumbent, seq: incumbent.seq + 1, updatedAt: incumbent.updatedAt + 1,
            metadata: await writer.getMachineEncryption(incumbent.id)!.encryptMetadata(nextMetadata),
            metadataVersion: 2, daemonState: null, dataEncryptionKey: nextEnvelope };
        expect(row.keyBasis).toBeUndefined();
        const entered = createDeferred<void>(), release = createDeferred<void>();
        const decrypt = platformCrypto.decryptAsyncAES;
        // Hold the platform content decode, not the list, crypto admission, store, or inventory owner.
        vi.spyOn(platformCrypto, 'decryptAsyncAES').mockImplementationOnce(async (...args) => {
            entered.resolve(); await release.promise; return decrypt(...args);
        });
        const pending = fetchAndApplyMachines({ ...inventory.callbacks,
            credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') }, expectedAccountMode: 'e2ee',
            encryption, machineDataKeys: new Map([[incumbent.id, { envelope: oldEnvelope, dataKey: oldKey }]]),
            request: async () => Response.json([row]),
            displayFirst: true,
        });
        try {
            await entered.promise;
            const warm = storage.getState().machines[incumbent.id]!;
            // The new key basis may carry its published version, but none of
            // the previous basis's opened content survives while it hydrates.
            expect(warm).toMatchObject({ seq: row.seq, dataEncryptionKey: nextEnvelope,
                metadataVersion: row.metadataVersion, metadata: null, daemonState: null });
            expect.soft(warm.availability?.kind).not.toBe('available');
            expect.soft(liveRows().size).toBe(0);
            release.resolve();
            await pending;
            expect(storage.getState().machines[incumbent.id]).toMatchObject({ metadata: nextMetadata,
                metadataVersion: 2, availability: { kind: 'available' } });
            expect([...liveRows()].map(machine => machine.id)).toEqual([incumbent.id]);
        } finally { release.resolve(); await pending; }
    });

    it('retains already opened eligibility when list hydration catches up behind a newer same-key hint', async () => {
        const inventory = createInventory();
        const row = { ...createPlainMachineRowFixture({ id: 'opening', accountId: 'account-1' }),
            keyBasis: { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadataVersion: 1, daemonStateVersion: 1 } };
        const params = { ...inventory.callbacks, credentials, expectedAccountMode: 'plain' as const,
            encryption: null, machineDataKeys: new Map(),
            displayFirst: true,
        };
        await fetchAndApplyMachines({ ...params, request: async () => Response.json([row]) });
        expect(storage.getState().machines.opening?.availability).toEqual({ kind: 'available' });
        const entered = createDeferred<void>(), release = createDeferred<void>();
        const pending = fetchAndApplyMachines({ ...params, request: async () => {
            entered.resolve(); await release.promise; return Response.json([row]);
        } });
        try {
            await entered.promise;
            const opened = storage.getState().machines.opening!;
            storage.getState().applyMachines([{ ...opened,
                keyBasis: { ...row.keyBasis, daemonStateVersion: 2 },
            }], false, { sourceServerId: inventory.serverId });
            release.resolve(); await pending;
            const retained = storage.getState().machines.opening!;
            expect(retained).toMatchObject({ metadata: opened.metadata, availability: { kind: 'available' },
                daemonStateVersion: 1, keyBasis: { daemonStateVersion: 2 } });
            expect(hasCurrentMachineContent(retained)).toBe(false);
        } finally { release.resolve(); await pending; }
    });

    it('does not report a data-key opening cancelled by its Encryption as a failed list', async () => {
        // Startup moves the Encryption to its Account scope while the first Machine read is still opening keys.
        // That stops the opening; it is not a refusal, so the list is neither logged as failed nor marked
        // unavailable, and the read that replaces it settles the list.
        const inventory = createInventory();
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const scope = { accountId: 'account-1', serverId: inventory.serverId };
        encryption.configureNativeCryptoWorker({ scope: { ...scope, generation: 0 } });
        const dataKey = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
        const plain = createPlainMachineRowFixture({ id: 'cold', accountId: 'account-1' });
        const row = { ...plain, dataEncryptionKey: envelope, access: { ...plain.access!, resourceMode: 'e2ee' as const } };
        // Order the scope change after the opening starts; the opening itself stays the real owner's.
        const open = encryption.decryptEncryptionKeys.bind(encryption);
        vi.spyOn(encryption, 'decryptEncryptionKeys').mockImplementation((...args) => {
            const opening = open(...args);
            encryption.configureNativeCryptoWorker({ scope: { ...scope, generation: 1 } });
            return opening;
        });
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const onListComplete = vi.fn();
        // The caller that retries (the Machines InvalidateSync) receives the cancellation, as it does from the key phase.
        await expect(fetchAndApplyMachines({ ...inventory.callbacks, onListComplete, throwOnError: true,
            credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') }, expectedAccountMode: 'e2ee',
            encryption, machineDataKeys: new Map(), request: async () => Response.json([row]), displayFirst: true }))
            .rejects.toMatchObject({ name: 'DataKeyOpeningCancelledError' });
        expect(errors.mock.calls.some(args => args.some(arg => typeof arg === 'string' && arg.includes('[machinesSnapshot]')))).toBe(false);
        expect(inventory.read().status).not.toBe('error');
        expect(onListComplete).not.toHaveBeenCalled();
    });

    it.each(['same-key', 'newer-content-hint', 'different-owner-key'] as const)('hydrates a presence shell while socket hints advance during the list read: %s', async (hint) => {
        const inventory = createInventory();
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const dataKey = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
        const otherEnvelope = encodeBase64(await encryption.encryptEncryptionKey(new Uint8Array(32).fill(29), { suite: 'legacy', purpose: 'machine' }), 'base64');
        await encryption.initializeMachines(new Map([['online', dataKey]]));
        const machine = createMachineFixture({ id: 'online', active: true, activeAt: Date.now(),
            metadataVersion: 2, daemonStateVersion: 0, dataEncryptionKey: envelope });
        const row: FetchedMachineRow = { ...machine,
            metadata: await encryption.getMachineEncryption('online')!.encryptMetadata(machine.metadata!),
            daemonState: null, daemonStateVersion: 0,
            keyBasis: { dataEncryptionKey: envelope, metadataVersion: 2, daemonStateVersion: 0 } };
        encryption.removeMachineEncryption('online');
        const seed = { ...createMachineFixture({ id: 'online', active: true, activeAt: machine.activeAt,
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            dataEncryptionKey: envelope }), availability: undefined,
            keyBasis: { dataEncryptionKey: envelope, metadataVersion: 1, daemonStateVersion: 0 } };
        const shell = (await buildUpdatedMachineFromSocketUpdate({ existingMachine: seed,
            machineUpdate: { machineId: 'online' }, updateSeq: 1, updateCreatedAt: seed.updatedAt,
            keyBasis: seed.keyBasis, getMachineEncryption: id => encryption.getMachineEncryption(id) }))!;
        storage.getState().applyMachines([shell], false, { sourceServerId: inventory.serverId });
        const entered = createDeferred<void>(), release = createDeferred<void>();
        const pending = fetchAndApplyMachines({ ...inventory.callbacks,
            credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') }, expectedAccountMode: 'e2ee',
            encryption, machineDataKeys: new Map(), request: async () => {
                entered.resolve(); await release.promise; return Response.json([row]);
            }, displayFirst: true,
        });
        try {
            await entered.promise;
            const updated = await buildUpdatedMachineFromSocketUpdate({
                existingMachine: storage.getState().machines.online,
                machineUpdate: { machineId: 'online' }, updateSeq: 2, updateCreatedAt: shell.updatedAt + 1,
                keyBasis: { ...row.keyBasis!, metadataVersion: hint === 'newer-content-hint' ? 3 : 2,
                    dataEncryptionKey: hint === 'different-owner-key' ? otherEnvelope : envelope },
                getMachineEncryption: id => encryption.getMachineEncryption(id),
            });
            storage.getState().applyMachines([updated!], false, { sourceServerId: inventory.serverId });
            release.resolve(); await pending;
            expect(storage.getState().machines.online).toMatchObject(hint === 'same-key'
                ? { metadata: machine.metadata, metadataVersion: 2, availability: { kind: 'available' } }
                : hint === 'newer-content-hint'
                ? { metadata: machine.metadata, metadataVersion: 2, availability: undefined,
                    keyBasis: { metadataVersion: 3 } }
                : { metadata: null, metadataVersion: 0, keyBasis: { dataEncryptionKey: otherEnvelope } });
        } finally { release.resolve(); await pending; }
    });

    it('opens online content without joining an offline peer data-key batch', async () => {
        const inventory = createInventory();
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        const rows: FetchedMachineRow[] = [];
        for (const [index, id] of ['offline-key', 'online-key'].entries()) {
            const key = new Uint8Array(32).fill(23 + index);
            const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
            await encryption.initializeMachines(new Map([[id, key]]));
            const machine = createMachineFixture({ id, active: id === 'online-key', activeAt: id === 'online-key' ? Date.now() : 1,
                metadataVersion: 1, daemonStateVersion: 0, dataEncryptionKey: envelope });
            rows.push({ ...machine, metadata: await encryption.getMachineEncryption(id)!.encryptMetadata(machine.metadata!),
                daemonState: null, daemonStateVersion: 0 });
            encryption.removeMachineEncryption(id);
        }
        const offlineEnvelope = rows[0]!.dataEncryptionKey;
        const entered = createDeferred<void>(), release = createDeferred<void>();
        const worker = createFakeCryptoWorker();
        // The native batch is the boundary: one slow batch must not hold online content.
        encryption.configureNativeCryptoWorker({ routing: { mode: 'require', minPayloadBytes: 0 }, worker: {
            ...worker, decryptDataKeyEnvelopeV1: async request => {
                if (request.items.some(item => item.envelopeBase64 === offlineEnvelope)) {
                    entered.resolve(); await release.promise;
                }
                return worker.decryptDataKeyEnvelopeV1(request);
            },
        } });
        const pending = fetchAndApplyMachines({ ...inventory.callbacks,
            credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') }, expectedAccountMode: 'e2ee',
            encryption, machineDataKeys: new Map(), request: async () => Response.json(rows),
            displayFirst: true,
        });
        try {
            await entered.promise;
            await vi.waitFor(() => expect(storage.getState().machines['online-key']).toMatchObject({
                metadata: createMachineFixture().metadata, availability: { kind: 'available' },
            }));
            expect(storage.getState().machines['offline-key']?.metadata).toBeNull();
            expect(inventory.read().status).toBe('loading');
        } finally { release.resolve(); await pending; }
    });

    it('finishes current metadata hydration when a socket has already opened newer daemon state', async () => {
        const inventory = createInventory();
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const key = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
        await encryption.initializeMachines(new Map([['online', key]]));
        const cipher = encryption.getMachineEncryption('online')!;
        const machine = createMachineFixture({ id: 'online', metadataVersion: 2, daemonStateVersion: 1,
            dataEncryptionKey: envelope, storageMode: 'e2ee', active: true });
        const rows: FetchedMachineRow[] = [{ ...machine, metadata: await cipher.encryptMetadata(machine.metadata!),
            daemonState: await cipher.encryptDaemonState({ status: 'running', httpPort: 3000 }) }];
        const socketState = { status: 'running', httpPort: 4000 };
        const socketCiphertext = await cipher.encryptDaemonState(socketState);
        const entered = createDeferred<void>(), release = createDeferred<void>();
        const decrypt = platformCrypto.decryptAsyncAES;
        // Only hold the platform metadata decode; the socket, cipher and store remain real.
        vi.spyOn(platformCrypto, 'decryptAsyncAES').mockImplementationOnce(async (...args) => {
            entered.resolve(); await release.promise; return decrypt(...args);
        });
        const pending = fetchAndApplyMachines({ ...inventory.callbacks,
            credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') }, expectedAccountMode: 'e2ee',
            encryption, machineDataKeys: new Map(), request: async () => Response.json(rows),
            displayFirst: true,
        });
        try {
            await entered.promise;
            const update = await buildUpdatedMachineFromSocketUpdate({ existingMachine: storage.getState().machines.online,
                machineUpdate: { machineId: 'online', daemonState: { version: 2, value: socketCiphertext } },
                updateSeq: 2, updateCreatedAt: machine.updatedAt + 1,
                getMachineEncryption: id => encryption.getMachineEncryption(id) });
            expect(update).not.toBeNull();
            storage.getState().applyMachines([update!], false, { sourceServerId: inventory.serverId });
            release.resolve(); await pending;
            expect(storage.getState().machines.online).toMatchObject({ metadata: machine.metadata, metadataVersion: 2,
                daemonState: socketState, daemonStateVersion: 2, availability: { kind: 'available' } });
        } finally { release.resolve(); await pending; }
    });

    it.each(['cold', 'retained', 'refreshing'] as const)('admits a hydrated active row before an offline peer completes, starting %s', async (initial) => {
        const inventory = createInventory();
        const profile = { id: inventory.serverId, serverIdentityId: inventory.serverId, name: 'Test Home',
            serverUrl: 'https://census.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 };
        const snapshot = () => resolveAllProfileMachineInventorySnapshots({ profiles: [profile],
            activeServerId: inventory.serverId, activeMachines: Object.values(storage.getState().machines),
            machineListByServerId: storage.getState().machineListByServerId,
            machineListStatusByServerId: storage.getState().machineListStatusByServerId,
            accountScopesByServerId: new Map([[inventory.serverId, { serverId: inventory.serverId, accountId: 'account-1' }]]),
            loadWarmEntries: () => ({}) })[0];
        const liveRows = () => readLiveMachineInventoryRows({ profile, serverIdentityId: inventory.serverId,
            activeServerId: inventory.serverId, activeMachines: Object.values(storage.getState().machines),
            machineListByServerId: storage.getState().machineListByServerId,
            machineListStatusByServerId: storage.getState().machineListStatusByServerId });
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const dataKey = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
        const rows: FetchedMachineRow[] = [];
        for (const id of ['offline', 'active']) {
            const machine = createMachineFixture({ id, active: id === 'active', activeAt: id === 'active' ? Date.now() : 1, metadataVersion: 2 });
            await encryption.initializeMachines(new Map([[id, dataKey]]));
            rows.push({ ...machine, metadata: await encryption.getMachineEncryption(id)!.encryptMetadata(machine.metadata!),
                daemonState: null, daemonStateVersion: 0, dataEncryptionKey: envelope });
        }
        if (initial !== 'cold') storage.getState().applyMachines([createMachineFixture({ id: 'active',
            activeAt: Date.now(), daemonStateVersion: 0, storageMode: 'e2ee', dataEncryptionKey: envelope, availability: { kind: 'available' } })],
            false, { sourceServerId: inventory.serverId });
        if (initial === 'refreshing') storage.getState().markMachineListSettled(inventory.serverId);
        const inventoryStatus = initial === 'refreshing' ? 'idle' : 'loading';
        const activeStarted = createDeferred<void>();
        const offlineStarted = createDeferred<void>();
        const releaseActive = createDeferred<void>();
        const releaseOffline = createDeferred<void>();
        let decryptions = 0;
        const decrypt = platformCrypto.decryptAsyncAES;
        // Hold only native crypto; real sync ordering, admission, encryption and store remain composed.
        vi.spyOn(platformCrypto, 'decryptAsyncAES').mockImplementation(async (...args) => {
            const active = decryptions++ === 0;
            (active ? activeStarted : offlineStarted).resolve();
            await (active ? releaseActive : releaseOffline).promise;
            return decrypt(...args);
        });
        const pending = fetchAndApplyMachines({ ...inventory.callbacks,
            credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') }, expectedAccountMode: 'e2ee',
            encryption, machineDataKeys: new Map(), replace: true, machineDisplayHydrationConcurrencyLimit: 1,
            request: async () => Response.json(rows),
            displayFirst: true,
        });
        try {
            await activeStarted.promise;
            expect(inventory.read().machines).toHaveLength(2);
            expect(snapshot()).toMatchObject({ inventoryStatus, executionEligibleMachineIds: [] });
            expect(liveRows().size).toBe(0);
            releaseActive.resolve();
            await offlineStarted.promise;
            // Input order was offline first: the existing owner hydrated the active row first.
            expect(storage.getState().machines.active).toMatchObject({ metadataVersion: 2, availability: { kind: 'available' } });
            expect(storage.getState().machines.offline?.metadata).toBeNull();
            expect(inventory.read().status).toBe(inventoryStatus);
            expect([...liveRows()].map(machine => machine.id)).toEqual(['active']);
            expect(snapshot()).toMatchObject({ inventoryStatus, executionEligibleMachineIds: ['active'] });
            for (const status of ['error', 'signedOut'] as const) {
                storage.setState({ machineListStatusByServerId: { [inventory.serverId]: status } });
                // A failed read never proves the admitted row gone; a signed-out Home withdraws it.
                expect([...liveRows()].map(machine => machine.id)).toEqual(status === 'error' ? ['active'] : []);
                expect(snapshot()).toMatchObject({ executionEligibleMachineIds: status === 'error' ? ['active'] : [] });
            }
        } finally {
            releaseActive.resolve();
            releaseOffline.resolve();
            await pending;
        }
        expect(inventory.read().status).toBe('idle');
    });

    it('starts opening online Machine daemon state while offline metadata is still waiting', async () => {
        // A fleet of offline Machines used to hold up Needs you on the online Machine.
        const secret = new Uint8Array(32).fill(17);
        const inventory = createInventory();
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const key = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
        const offline = Array.from({ length: 160 }, (_, index) => createPlainMachineRowFixture({ id: `offline-${index}`, accountId: 'account-1' }));
        const online = createPlainMachineRowFixture({ id: 'online', accountId: 'account-1' });
        const rows = [...offline, online];
        await encryption.initializeMachines(new Map(rows.map(row => [row.id, key])));
        const cipher = encryption.getMachineEncryption(online.id)!;
        const metadata = createMachineFixture().metadata!;
        const onlineCiphertext = await cipher.encryptMetadata(metadata);
        const offlineCiphertext = await cipher.encryptMetadata(metadata);
        const offlineBundle = readSessionDataKeyBundle(decodeBase64(offlineCiphertext));
        if (offlineBundle.status !== 'ready') throw new Error('Expected an encrypted offline metadata fixture');
        const offlinePayload = encodeBase64(offlineBundle.payload);
        const daemonCiphertext = await cipher.encryptDaemonState({ status: 'running' });
        const daemonBundle = readSessionDataKeyBundle(decodeBase64(daemonCiphertext));
        if (daemonBundle.status !== 'ready') throw new Error('Expected an encrypted daemon state fixture');
        const daemonPayload = encodeBase64(daemonBundle.payload);
        for (const row of offline) Object.assign(row, { active: false, activeAt: 1, metadata: offlineCiphertext, daemonState: null,
            daemonStateVersion: 0, dataEncryptionKey: envelope, access: { ...row.access!, resourceMode: 'e2ee' } });
        Object.assign(online, { active: true, activeAt: Date.now(), metadata: onlineCiphertext, daemonState: daemonCiphertext,
            daemonStateVersion: 1, dataEncryptionKey: envelope, access: { ...online.access!, resourceMode: 'e2ee' } });
        const offlineStarted = createDeferred<void>();
        const releaseOffline = createDeferred<void>();
        const onlineDaemonStarted = createDeferred<void>();
        const decrypt = platformCrypto.decryptAsyncAES;
        vi.spyOn(platformCrypto, 'decryptAsyncAES').mockImplementation(async (ciphertext, key) => {
            if (ciphertext === offlinePayload) {
                offlineStarted.resolve();
                await releaseOffline.promise;
            }
            if (ciphertext === daemonPayload) onlineDaemonStarted.resolve();
            return decrypt(ciphertext, key);
        });
        const pending = fetchAndApplyMachines({ ...inventory.callbacks,
            credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') },
            expectedAccountMode: 'e2ee', encryption, machineDataKeys: new Map(), machineDisplayHydrationConcurrencyLimit: 4,
            request: async () => Response.json(rows),
            displayFirst: true,
        });
        onTestFinished(async () => {
            releaseOffline.resolve();
            await pending;
        });
        try {
            const started = await Promise.race([
                Promise.all([onlineDaemonStarted.promise, offlineStarted.promise]).then(() => true),
                pending.then(() => false),
            ]);
            expect(started).toBe(true);
        } finally {
            releaseOffline.resolve();
            await pending;
        }
        expect(storage.getState().machines.online?.daemonState).toEqual({ status: 'running' });
        expect(storage.getState().machines['offline-0']?.metadata).toEqual(metadata);
    });

    it.each([
        { shared: true, overlap: false },
        { shared: true, overlap: true },
        { shared: false, overlap: true },
    ])('opens offline details when the roster and addressed read settle (shared=$shared, overlap=$overlap)', async ({ shared, overlap }) => {
        const inventory = createInventory();
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const machineId = 'offline-details';
        const dataKey = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
        await encryption.initializeMachines(new Map([[machineId, dataKey]]));
        const cipher = encryption.getMachineEncryption(machineId)!;
        const metadata = createMachineFixture().metadata!;
        const daemonState = { status: 'running', cliVersion: '0.3.0' } as const;
        const encryptedMetadata = await cipher.encryptMetadata(metadata);
        const encryptedDaemonState = await cipher.encryptDaemonState(daemonState);
        encryption.removeMachineEncryption(machineId);
        const row = {
            ...createPlainMachineRowFixture({ id: machineId, accountId: 'account-1' }),
            active: false, activeAt: 1, metadata: encryptedMetadata, metadataVersion: 3,
            daemonState: encryptedDaemonState, daemonStateVersion: 4, dataEncryptionKey: envelope,
            keyBasis: { dataEncryptionKey: envelope, metadataVersion: 3, daemonStateVersion: 4 },
            access: { custodian: { accountId: shared ? 'owner' : 'account-1', displayName: 'Owner' },
                role: shared ? 'use' : 'manage', resourceMode: 'e2ee', accessState: 'ready' },
        };
        const releaseMetadata = createDeferred<void>();
        const openingMetadata = createDeferred<void>();
        const decrypt = platformCrypto.decryptAsyncAES;
        vi.spyOn(platformCrypto, 'decryptAsyncAES').mockImplementationOnce(async (payload, key) => {
            openingMetadata.resolve();
            await releaseMetadata.promise;
            return decrypt(payload, key);
        });
        const enteredBatch = createDeferred<void>();
        const releaseBatch = createDeferred<void>();
        const reader = { ...inventory.callbacks, credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') },
            expectedAccountMode: 'e2ee' as const, encryption, machineDataKeys: new Map(), displayFirst: true, throwOnError: true };
        const readStored = () => storage.getState().machines[machineId];
        const census = fetchAndApplyMachines({ ...reader, replace: true, daemonStateScope: 'active',
            request: async () => Response.json([{ ...row, daemonState: null }]) });
        let exact: Promise<void> | undefined;
        try {
            await Promise.race([openingMetadata.promise, census]);
            expect(readStored()).toMatchObject({ metadata: null, daemonState: null, offlineDaemonStateOmitted: true });
            if (!overlap) {
                releaseMetadata.resolve();
                await census;
            }
            exact = fetchAndApplyMachines({ ...reader, exactSelection: true, machineIds: [machineId],
                request: async (path, init) => {
                    const url = new URL(path, 'https://home.test');
                    expect(url.pathname).toBe('/v1/machines/read-batch');
                    expect(url.searchParams.get(MACHINE_PAIRING_STATUS_QUERY_V1)).toBe('1');
                    enteredBatch.resolve();
                    await releaseBatch.promise;
                    return createMachineReadBatchResponseFixture(init.body, () => row);
                } });
            await Promise.race([enteredBatch.promise, exact]);
            releaseMetadata.resolve();
            await census;
            expect(readStored()).toMatchObject({ metadata, daemonState: null, offlineDaemonStateOmitted: true });
            releaseBatch.resolve();
            await exact;
            expect(readStored()).toMatchObject({ metadata, daemonState, isShared: shared });
            expect(readStored()?.offlineDaemonStateOmitted).toBeUndefined();
        } finally {
            releaseMetadata.resolve();
            releaseBatch.resolve();
            await Promise.allSettled([census, exact]);
        }
    });

    it('does not settle on a socket row while the full Home list is still in flight', async () => {
        const inventory = createInventory();
        const response = createDeferred<Response>();
        const rows = ['first', 'last'].map(id => createPlainMachineRowFixture({ id, accountId: 'account-1' }));
        const pending = fetchAndApplyMachines({ ...inventory.callbacks, credentials,
            encryption: null, machineDataKeys: new Map(), replace: true, request: () => response.promise });
        try {
            storage.getState().applyMachines([createMachineFixture({ id: 'socket-first' })], false,
                { sourceServerId: inventory.serverId });
            expect(inventory.read().machines).toHaveLength(1);
            expect(inventory.read().status).not.toBe('idle');
            response.resolve(Response.json(rows));
            await pending;
            expect(inventory.read().status).toBe('idle');
            expect(inventory.read().machines?.map(machine => machine.id).sort()).toEqual(['first', 'last', 'socket-first']);
            // Once a full read has completed, incremental updates retain its settled fact.
            storage.getState().applyMachines([createMachineFixture({ id: 'later-socket' })]);
            expect(inventory.read().status).toBe('idle');
        } finally {
            response.resolve(Response.json(rows));
            await pending;
        }
    });

    it.each(['success', 'failure'] as const)('keeps display-first hydration joined before a newer list %s', async (outcome) => {
        const inventory = createInventory();
        const secret = new Uint8Array(32).fill(17);
        const encryption = await Encryption.create(secret);
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const machine = createMachineFixture({ id: 'slow-machine' });
        const dataKey = new Uint8Array(32).fill(23);
        const envelope = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64');
        await encryption.initializeMachines(new Map([[machine.id, dataKey]]));
        const ciphertext = await encryption.getMachineEncryption(machine.id)!.encryptMetadata(machine.metadata!);
        const rows: FetchedMachineRow[] = [{ ...machine, metadata: ciphertext, daemonState: null,
            dataEncryptionKey: envelope, daemonStateVersion: 0 }];
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        let reads = 0;
        const refresh = new InvalidateSync(async () => {
            const first = reads++ === 0;
            await fetchAndApplyMachines({ ...inventory.callbacks,
                credentials: { ...credentials, secret: encodeBase64(secret, 'base64url') },
                expectedAccountMode: 'e2ee', encryption, machineDataKeys: new Map(), replace: true,
                request: async () => first ? Response.json(rows) : outcome === 'failure'
                    ? Response.json({}, { status: 503 }) : Response.json([]),
                displayFirst: true,
            });
        });
        const decrypt = platformCrypto.decryptAsyncAES;
        // Gate only the native crypto boundary; the list, encryption, and store owners stay real.
        vi.spyOn(platformCrypto, 'decryptAsyncAES').mockImplementationOnce(async (...args) => {
            started.resolve();
            await release.promise;
            return decrypt(...args);
        });
        const first = refresh.invalidateAndAwait();
        let next: Promise<void> | undefined;
        try {
            await started.promise;
            expect(inventory.read().machines).toHaveLength(1);
            expect(inventory.read().machines?.[0]?.metadata).toBeNull();
            expect(inventory.read().status).not.toBe('idle');
            next = refresh.invalidateAndAwait();
            // Drain the next event-loop turn: a detached first read would let
            // the real invalidation owner run the second list before release.
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            expect(reads).toBe(1);
            release.resolve();
            await first;
            await next;
            expect(reads).toBe(2);
            expect(inventory.read().status).toBe(outcome === 'failure' ? 'error' : 'idle');
            expect(inventory.read().machines).toHaveLength(outcome === 'failure' ? 1 : 0);
            if (outcome === 'failure') expect(inventory.read().machines?.[0]?.metadata?.host).toBe(machine.metadata?.host);
        } finally {
            release.resolve();
            await first;
            await next;
            refresh.stop();
        }
    });

    it('settles a completed empty list', async () => {
        const inventory = createInventory();
        await fetchAndApplyMachines({ ...inventory.callbacks, credentials,
            encryption: null, machineDataKeys: new Map(), request: async () => Response.json([]) });
        expect(inventory.read()).toEqual({ machines: [], status: 'idle' });
    });

    it('does not report completion for a retired read or clear a list failure on an incremental row', async () => {
        const inventory = createInventory();
        const response = createDeferred<Response>();
        let current = true;
        const pending = fetchAndApplyMachines({ ...inventory.callbacks, credentials, encryption: null,
            machineDataKeys: new Map(), shouldContinue: () => current, request: () => response.promise });
        current = false;
        response.resolve(Response.json([]));
        await pending;
        expect(inventory.read().status).not.toBe('idle');
        await fetchAndApplyMachines({ ...inventory.callbacks, credentials, encryption: null,
            machineDataKeys: new Map(), request: async () => Response.json({}, { status: 503 }) });
        storage.getState().applyMachines([createMachineFixture()], false, { sourceServerId: inventory.serverId });
        expect(inventory.read().status).toBe('error');
        // Recovery also uses a completed read, including an empty response.
        await fetchAndApplyMachines({ ...inventory.callbacks, credentials, encryption: null,
            machineDataKeys: new Map(), replace: true, request: async () => Response.json([]) });
        expect(inventory.read().status).toBe('idle');
        expect(inventory.read().machines).toEqual([]);
    });
});

describe('A computer the Home answered is never shown as removed', () => {
    const home = async () => {
        const inventory = createInventory();
        const encryption = await Encryption.create(new Uint8Array(32).fill(17));
        encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        const metadata = createMachineFixture().metadata!;
        const row = async (id: string, keyByte: number) => {
            const key = new Uint8Array(32).fill(keyByte);
            const cipher = await encryption.openEncryption(key);
            const plain = createPlainMachineRowFixture({ id, accountId: 'account-1' });
            return { ...plain, storageMode: 'e2ee' as const, access: { ...plain.access, resourceMode: 'e2ee' as const },
                dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64'),
                metadata: encodeBase64((await cipher.encrypt([metadata]))[0]!, 'base64'), daemonState: null, daemonStateVersion: 0 };
        };
        const used = await row('used', 21);
        const rows = [used, await row('other', 22)];
        const answerExact = (init?: RequestInit) => createMachineReadBatchResponseFixture(init?.body, id => rows.find(candidate => candidate.id === id) ?? null);
        const validators: (string | null)[] = [];
        const read = (options: Partial<Parameters<typeof fetchAndApplyMachines>[0]> = {}) => fetchAndApplyMachines({
            ...inventory.callbacks, credentials, encryption, machineDataKeys: new Map(), expectedAccountMode: 'e2ee',
            replace: true, displayFirst: true, throwOnError: true,
            request: async () => Response.json(rows, { headers: { etag: '"list"' } }),
            onCensusValidator: value => { validators.push(value); },
            ...options,
        });
        // What a call to this computer does before it is sent: select the context of the row it has just read.
        const call = async (observed: typeof used = used) => {
            const transport = await resolveScopedMachineTransport({ serverId: inventory.serverId, serverUrl: 'https://home.test', credentials,
                machineId: observed.id, accountId: 'account-1', encryption, observedMachine: MachinePublishedRowV1Schema.parse(observed),
                decryptEncryptionKey: value => encryption.decryptEncryptionKey(value, { serverId: inventory.serverId, accountId: 'account-1',
                    dataKeyPurpose: 'machine', workClass: 'interactive', shouldContinue: () => true }) });
            expect(transport).not.toBeNull();
        };
        const readWithCall = async (observed: typeof used, options: Partial<Parameters<typeof fetchAndApplyMachines>[0]> = {}) => {
            const started = createDeferred<void>();
            const answer = createDeferred<Response>();
            const pending = read({ ...options, request: () => { started.resolve(); return answer.promise; } });
            await started.promise;
            await call(observed);
            const context = encryption.getMachineEncryptionContext(observed.id);
            answer.resolve(Response.json(rows, { headers: { etag: '"list"' } }));
            await pending;
            return context;
        };
        const shown = () => ({ status: inventory.read().status, ids: (inventory.read().machines ?? []).map(machine => machine.id).sort() });
        return { ...inventory, encryption, row, used, answerExact, validators, read, readWithCall, shown };
    };

    it.each([true, false])('keeps its first row when a call selected the same context during the list read (display first: %s)', async displayFirst => {
        const h = await home();
        const context = await h.readWithCall(h.used, { displayFirst });
        expect(h.shown()).toEqual({ status: 'idle', ids: ['other', 'used'] });
        expect(h.validators.at(-1)).toBe('"list"');
        // The call in flight keeps the context it was prepared with.
        expect(context?.isCurrent()).toBe(true);
    });

    it.each([true, false])('reports the list as unread, without a validator, when its context changed during the read (display first: %s)', async displayFirst => {
        const h = await home();
        const newer = { ...await h.row('used', 23), metadataVersion: h.used.metadataVersion };
        const context = await h.readWithCall(newer, { displayFirst });
        expect(h.shown()).toEqual({ status: 'error', ids: ['other'] });
        expect(h.validators).toEqual([null]);
        expect(context?.isCurrent()).toBe(true);
        await h.read();
        expect(h.shown()).toEqual({ status: 'idle', ids: ['other', 'used'] });
    });

    it.each([true, false])('completes the list when it also names a revoked computer without its content (display first: %s)', async displayFirst => {
        const h = await home();
        const revoked = { ...await h.row('revoked', 24), active: false, revokedAt: 100, metadata: null, dataEncryptionKey: null,
            historicalContentOmitted: true };
        await h.read({ displayFirst, request: async () => Response.json([h.used, revoked], { headers: { etag: '"list"' } }) });
        expect(h.shown().status).toBe('idle');
        expect(h.validators.at(-1)).toBe('"list"');
    });

    it('a read of a named computer says nothing about the list', async () => {
        const h = await home();
        storage.getState().applyMachineActivityUpdates([{ id: 'other', active: true, activeAt: Date.now() }], { sourceServerId: h.serverId });
        const readTransport = { key: 'home', read: async (_path: string, init: RequestInit | undefined, _options: unknown,
            consume: (response: Response) => unknown) => consume(h.answerExact(init)) } as unknown as CapturedServerReadTransport;
        await h.read({ machineIds: ['other'], readTransport });
        expect(h.shown()).toEqual({ status: 'loading', ids: ['other'] });
        await h.read();
        expect(h.shown()).toEqual({ status: 'idle', ids: ['other', 'used'] });
    });
});
