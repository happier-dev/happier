import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { subscribeHomeAccountChange } from './homeAccountChange';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const h = await createConcurrentCacheNetworkHarness('stationary-changes');
beforeEach(() => h.reset());
afterEach(async () => { await h.cleanup(); vi.restoreAllMocks(); });
afterAll(() => h.dispose());

describe('stationary Account-change transport cost', () => {
    it('keeps a usable cursor after long downtime and reads Account content only for a changed fact', async () => {
        const { sync } = await import('@/sync/sync');
        let revision = 0;
        let settingsVersion = 1;
        let unavailable = false;
        const machineId = 'reconnect-machine';
        const machine = () => ({ ...h.machine(h.homeA, machineId), seq: revision + 1, daemonStateVersion: revision + 1 });
        h.setMachines(h.homeA, [machine()]);
        h.setResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion }));
            }
            if (path === '/v2/account/settings') {
                return Response.json({ content: { t: 'plain', v: {} }, version: settingsVersion });
            }
            if (path === '/v2/cursor') return Response.json({ cursor: revision, changesFloor: 0 });
            if (path === '/v2/changes' && unavailable) return Response.json({ error: 'unavailable' }, { status: 503 });
            if (path === '/v2/changes') return Response.json({ changes: revision === 0 ? []
                : [{ cursor: revision, kind: 'machine', entityId: machineId, changedAt: revision }], nextCursor: revision });
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(
                JSON.parse(String(init?.body)), id => id === machineId ? machine() : null);
            return null;
        });
        await h.startFocused();
        await sync.resumeSync('socket-reconnect');
        const socket = h.network.socketBoundaries.find(boundary => boundary.serverUrl === h.homeA.serverUrl
            && boundary.socket.onAny.mock.calls.length > 0);
        expect(socket).toBeDefined();
        expect(socket!.socket.connected).toBe(true);
        await vi.waitFor(() => expect(h.storage.getState().settingsVersion).toBe(settingsVersion));
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const onReconnect = vi.fn();
        const unsubscribe = apiSocket.onReconnected(onReconnect);
        let now = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        h.httpRequests.length = 0;
        try {
            socket!.trigger('disconnect', 'transport close');
            now += (sync as unknown as { syncTuning: { messageForceSnapshotOfflineMs: number } }).syncTuning.messageForceSnapshotOfflineMs;
            settingsVersion++;
            await vi.waitFor(() => expect(onReconnect).toHaveBeenCalledOnce());
            const resume = sync as unknown as { resumeInFlight: Promise<void> | null };
            await resume.resumeInFlight;
            await vi.waitFor(() => expect(h.storage.getState().settingsVersion).toBe(settingsVersion));
        } finally {
            unsubscribe();
        }
        expect(h.requests('/v2/changes')).toHaveLength(1);
        // Session/Machine presence has no durable replay and keeps its own
        // lost-ephemeral recovery. Unchanged Account content needs no census.
        const accountInventories = ['/v1/artifacts', '/v1/account/profile',
            '/v1/friends', '/v1/feed', '/v1/automations', '/v1/kv'];
        expect(h.httpRequests.filter(({ url }) => accountInventories.includes(url.pathname))).toEqual([]);
        // Reconnecting discovers the Settings head that changed while the socket was offline.
        expect(h.requests('/v2/account/settings')).toHaveLength(1);
        h.httpRequests.length = 0;
        revision = 1;
        await sync.resumeSync('changes-catch-up');
        expect(h.storage.getState().machineRecordsByServerId[h.homeA.id]?.[machineId]?.seq).toBe(2);
        const cursorBeforeFailure = (sync as unknown as { changesCursor: string | null }).changesCursor;
        expect(cursorBeforeFailure).toBe('1');
        expect(h.requests('/v1/machines/read-batch')).toHaveLength(1);
        expect(h.requests('/v1/artifacts')).toEqual([]);
        h.httpRequests.length = 0;
        unavailable = true;
        await expect(sync.resumeSync('changes-catch-up')).rejects.toMatchObject({ name: 'HappyError', canTryAgain: true });
        expect(h.storage.getState().syncError).toMatchObject({ retryable: true });
        expect((sync as unknown as { changesCursor: string | null }).changesCursor).toBe(cursorBeforeFailure);
        expect(h.httpRequests.filter(({ url }) => accountInventories.includes(url.pathname))).toEqual([]);
        expect(h.requests('/v2/account/settings')).toEqual([]);
        h.httpRequests.length = 0;
        unavailable = false;
        revision = 2;
        await sync.resumeSync('changes-catch-up');
        expect(h.storage.getState().machineRecordsByServerId[h.homeA.id]?.[machineId]?.seq).toBe(3);
        expect((sync as unknown as { changesCursor: string | null }).changesCursor).toBe('2');
        expect(h.requests('/v2/changes').filter(({ url }) => url.origin === h.homeA.serverUrl)
            .map(({ url }) => url.searchParams.get('after'))).toContain(cursorBeforeFailure);
        expect(h.requests('/v1/machines/read-batch')).toHaveLength(1);
        expect(h.requests('/v1/artifacts')).toEqual([]);
    });

    it('does no Machine batch reads for applied daemon-state pushes and reads an uncovered Machine once', async () => {
        const { sync } = await import('@/sync/sync');
        const machineId = 'pushed-daemon-state';
        const deploymentApp = { environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'link',
            controller: { machineId: 'controller', installationId: 'controller-installation' } };
        let row = { ...h.machine(h.homeA, machineId), deploymentApp };
        let cursor = 0;
        h.setMachines(h.homeA, [row]);
        h.setResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v2/cursor') return Response.json({ cursor, changesFloor: 0 });
            if (url.pathname === '/v2/changes') {
                return Response.json({
                    changes: Number(url.searchParams.get('after')) < cursor
                        ? [{ cursor, kind: 'machine', entityId: machineId, changedAt: cursor }] : [],
                    nextCursor: cursor,
                });
            }
            if (url.pathname === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(
                JSON.parse(String(init?.body)), id => id === machineId ? row : null);
            return null;
        });
        await h.startFocused();
        await sync.resumeSync('socket-reconnect');
        const socket = h.network.socketBoundaries.find(boundary => boundary.serverUrl === h.homeA.serverUrl
            && boundary.socket.onAny.mock.calls.length > 0);
        expect(socket).toBeDefined();
        const readMachine = () => h.storage.getState().machineRecordsByServerId[h.homeA.id]?.[machineId];
        expect(readMachine()).toMatchObject({ storageMode: 'plain', daemonStateVersion: 1, deploymentApp });
        h.httpRequests.length = 0;

        const publish = async (deliverState: boolean) => {
            cursor++;
            const version = cursor + 1;
            const state = { status: 'running', pid: version };
            row = { ...row, daemonState: encodePlainMachineStoredContent(state), daemonStateVersion: version };
            if (deliverState) {
                socket!.trigger('update', { id: `state-${cursor}`, seq: cursor, createdAt: cursor,
                    body: { t: 'update-machine', machineId,
                        daemonState: { value: row.daemonState, version },
                        keyBasis: { dataEncryptionKey: row.dataEncryptionKey, metadataVersion: row.metadataVersion, daemonStateVersion: version } } });
                await vi.waitFor(() => expect(readMachine()).toMatchObject({ daemonStateVersion: version, daemonState: state }));
            }
            socket!.trigger('update', { id: `wake-${cursor}`, seq: cursor, createdAt: cursor,
                body: { t: 'account-change', changeKinds: ['machine'], entityIds: [machineId] } });
            await sync.resumeSync('changes-catch-up');
            expect(readMachine()).toMatchObject({ daemonStateVersion: version, daemonState: state });
        };

        for (let i = 0; i < 3; i++) await publish(true);
        expect.soft(h.requests('/v2/changes')).toHaveLength(3);
        expect.soft(h.requests('/v1/machines/read-batch'), 'three complete pushes').toHaveLength(0);

        // A newly opened Machine reader selects the current scoped row without a fetch.
        expect(resolveServerScopedMachine(h.storage.getState(), h.homeA.id, machineId)).toMatchObject({
            daemonStateVersion: 4, daemonState: { pid: 4 }, deploymentApp,
        });

        const priorBatches = h.requests('/v1/machines/read-batch').length;
        await publish(false);
        expect(h.requests('/v1/machines/read-batch').length - priorBatches).toBe(1);

        // A collapsed Machine row can hide an earlier change to another field.
        cursor++;
        row = { ...row, deploymentApp: { ...deploymentApp, targetLinkId: 'new-link' } };
        await publish(true);
        expect(h.requests('/v1/machines/read-batch').length - priorBatches).toBe(2);
        expect(readMachine()?.deploymentApp?.targetLinkId).toBe('new-link');
    });

    it('skips covered trailing Machine wakes and reads again when a queued cursor is still missing', async () => {
        const { sync } = await import('@/sync/sync');
        const machineA = { ...h.machine(h.homeA, 'burst-a'), daemonStateVersion: 2 };
        const machineB = { ...h.machine(h.homeA, 'burst-b'), daemonStateVersion: 3 };
        const machines = [machineA, machineB];
        h.setMachines(h.homeA, machines);
        const change = (cursor: number, entityId: string) => ({ cursor, kind: 'machine', entityId, changedAt: cursor });
        const coveredPage = createDeferred<Response>();
        const partialPage = createDeferred<Response>();
        let newestCursor = 0;
        h.setResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (url.pathname === '/v2/changes') {
                const after = Number(url.searchParams.get('after'));
                if (newestCursor === 2 && after === 0) return coveredPage.promise;
                if (newestCursor === 5 && after === 2) return partialPage.promise;
                if (newestCursor === 5 && after === 3) {
                    return Response.json({ changes: [change(5, machineB.id)], nextCursor: 5 });
                }
                return Response.json({ changes: [], nextCursor: after });
            }
            if (url.pathname === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(
                JSON.parse(String(init?.body)), id => machines.find(row => row.id === id) ?? null);
            return null;
        });
        await h.startFocused();
        await sync.resumeSync('socket-reconnect');
        const socket = h.socket(h.homeA);
        const runtime = sync as unknown as { resumeInFlight: Promise<void> | null };
        const readMachine = (id: string) => h.storage.getState().machineRecordsByServerId[h.homeA.id]?.[id];
        const readAfter = () => h.requests('/v2/changes').map(({ url }) => url.searchParams.get('after'));
        const wake = (id: string, seq: number, machineId?: string) => socket.trigger('update', {
            id, seq, createdAt: 1, body: machineId
                ? { t: 'account-change', changeKinds: ['machine'], entityIds: [machineId] }
                : { t: 'account-change' },
        });
        h.httpRequests.length = 0;

        try {
            newestCursor = 2;
            wake('a-1', 1, machineA.id);
            await vi.waitFor(() => expect(readAfter()).toEqual(['0']));
            wake('b-2', 2, machineB.id);
            coveredPage.resolve(Response.json({
                changes: [change(1, machineA.id), change(2, machineB.id)], nextCursor: 2,
            }));
            await vi.waitFor(() => expect(runtime.resumeInFlight).toBeNull());
            expect.soft(readAfter(), 'one GET consumed both committed wakes').toEqual(['0']);

            wake('b-2-replayed', 2, machineB.id);
            await vi.waitFor(() => expect(runtime.resumeInFlight).toBeNull());
            expect.soft(readAfter(), 'a replay of an applied wake needs no GET').toEqual(['0']);

            h.httpRequests.length = 0;
            newestCursor = 5;
            machineB.daemonStateVersion = 4;
            wake('a-3', 3, machineA.id);
            await vi.waitFor(() => expect(readAfter()).toEqual(['2']));
            // A Machine change collapsed over cursor 4, and its socket content was missed.
            wake('b-5', 5, machineB.id);
            partialPage.resolve(Response.json({ changes: [change(3, machineA.id)], nextCursor: 3 }));
            await vi.waitFor(() => {
                expect(readAfter()).toEqual(['2', '3']);
                expect(readMachine(machineB.id)?.daemonStateVersion).toBe(4);
                expect(runtime.resumeInFlight).toBeNull();
            });

            wake('legacy-coarse-wake', 0);
            await vi.waitFor(() => {
                expect(readAfter()).toEqual(['2', '3', '5']);
                expect(runtime.resumeInFlight).toBeNull();
            });
        } finally {
            coveredPage.resolve(Response.json({ changes: [], nextCursor: 0 }));
            partialPage.resolve(Response.json({ changes: [], nextCursor: 2 }));
        }
    });

    it('routes settings versions without inventory reads and retains exact Machine and unknown recovery reads', async () => {
        const sessions = Array.from({ length: 1_000 }, (_, index) => h.session({ id: `session-${index}` }));
        let machines = Array.from({ length: 137 }, (_, index) => h.machine(h.homeB, `machine-${index}`));
        h.setSessions(h.homeB, sessions);
        h.setMachines(h.homeB, machines);
        h.setResponder(async (input, init) => new URL(String(input)).pathname === '/v1/machines/read-batch'
            ? createMachineReadBatchResponseFixture(JSON.parse(String(init?.body)), id => machines.find(row => row.id === id) ?? null)
            : null);
        await h.start();
        // Join the real snapshot owner before measuring this scale-shaped corpus.
        await h.refresh();
        await h.ready();
        const inventories = () => h.httpRequests.filter(({ url }) => [
            '/v2/sessions', '/v2/sessions/active', '/v2/sessions/query', '/v2/sessions/read-batch',
            '/v1/machines', '/v1/machines/read-batch',
        ].includes(url.pathname));
        const before = inventories().length;
        const initialSessionReads = h.requests('/v2/sessions').length;
        const versions: boolean[] = [];
        const release = subscribeHomeAccountChange(event => {
            if (event.serverId === h.homeB.id) versions.push(event.accountSettingsAffects === true);
        });
        vi.useFakeTimers();
        try {
            for (let version = 2; version <= 21; version++) {
                h.socket().trigger('update', { id: `settings-${version}`, seq: version, createdAt: version,
                    body: { t: 'account-settings-changed', settingsVersion: version } });
            }
            await vi.advanceTimersByTimeAsync(601);
            expect.soft(inventories().length - before, 'Settings writes cannot demand Session or Machine rows').toBe(0);
            expect.soft(versions, 'The Settings consumer must still receive every committed settings fact').toEqual(Array(20).fill(true));

            machines = [{ ...machines[0]!, seq: 2, daemonStateVersion: 2 }, ...machines.slice(1)];
            h.setMachines(h.homeB, machines);
            const machineReads = h.requests('/v1/machines/read-batch').length;
            h.socket().trigger('update', { id: 'machine-change', seq: 22, createdAt: 22,
                body: { t: 'account-change', changeKinds: ['machine'], entityIds: ['machine-0'] } });
            await vi.advanceTimersByTimeAsync(601);
            await vi.waitFor(() => expect(h.storage.getState().machineRecordsByServerId[h.homeB.id]?.['machine-0']?.seq).toBe(2));
            expect(h.requests('/v1/machines/read-batch').slice(machineReads)
                .map(request => JSON.parse(String(request.init?.body)).machineIds)).toEqual([['machine-0']]);
            expect(h.requests('/v2/sessions')).toHaveLength(initialSessionReads);

            const sessionReads = h.requests('/v2/sessions').length;
            const machineCensuses = h.requests('/v1/machines').length;
            h.setSessions(h.homeB, [...sessions, h.session({ id: 'recovered-session' })]);
            h.socket().trigger('update', { id: 'unknown-change', seq: 23, createdAt: 23,
                body: { t: 'account-change' } });
            await vi.advanceTimersByTimeAsync(601);
            await vi.waitFor(() => expect(h.storage.getState().sessionListRowsByServerId[h.homeB.id]?.['recovered-session']).toBeDefined());
            expect(h.requests('/v2/sessions').length - sessionReads).toBe(1);
            expect(h.requests('/v1/machines').length - machineCensuses).toBe(1);
        } finally {
            release();
            vi.useRealTimers();
        }
    });
});
