import { createServer } from 'node:http';
import { Server } from 'socket.io';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, readRpcRequestDisposition, socketRpcCodec } from '@happier-dev/sync-client';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import type { DataKeyAuthCredentials } from '@/auth/storage/tokenStorage';
import { MachineVitalsGetInputV1Schema, MachineVitalsSnapshotV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { MachineGuardViewV1Schema } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import { MachineVitalsHistoryV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1';
import { createMachineGuardViewFixture } from '../guard/guardViewFixtures';
import { MachineGuardActivityListV1Schema } from '@happier-dev/protocol/machines/guard/activityV1';
import { HappierStorageSummaryV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { MachineProcessesAnswerV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { CompositionStrip } from '@happier-dev/plugin-ui/presentation';

// HTTP/auth are the Home boundary; the Action, route, codec and Socket.IO path stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { fetchMachineVitalsViaMachineRpc, watchMachineVitalsViaMachineRpc } = await import('./machineRpc');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { fetchMachineGuardViewViaAction } = await import('../guard/machineGuardRpc');
const { watchMachineGuardViaMachineRpc, watchMachineGuardActivityViaMachineRpc } = await import('../guard/machineGuardRpc');
const { watchMachineProcessesViaMachineRpc } = await import('../processes/machineProcessesRpc');
const { watchMachineStorageViaMachineRpc } = await import('../storage/machineRpc');
const { watchLocalServiceInventorySnapshotViaMachineRpc } = await import('@/sync/domains/local/services/inventory/machineRpc');
const { watchWorkspaceSyncStatuses } = await import('@/sync/ops/workspaceSync');
const { machineResourceStore } = await import('./machineResourceStore');
const { useMachineVitalsOverview } = await import('./useMachineVitalsOverview');
const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
const { useMachineDaemonReadTarget, useMachineDaemonReadTargets } = await import('../useMachineDaemonReadTarget');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { useMachineStorageSummary } = await import('../storage/useMachineStorageSummary');
const { StorageVolumeRow } = await import('@/components/machines/storage/StorageVolumes');
const { machineStorageStore } = await import('../storage/machineStorageStore');
const { useMachineProcesses } = await import('../processes/useMachineProcesses');
const { machineProcessesStore, scopedMachineProcessesStore } = await import('../processes/machineProcessesStore');
const { useMachineGuardView, useMachineGuardActivity, useMachinesGuardActivity } = await import('../guard/useMachineGuardView');
const { machineGuardStore } = await import('../guard/machineGuardStore');
const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { subscribeLocalServiceInventoryStore, getLocalServiceInventoryState, resetLocalServiceInventoryStoreForTests } = await import('@/sync/domains/local/services/inventory/sharedStore');
const { DEFAULT_BROWSER_CAPABILITIES } = await import('@happier-dev/protocol/features/payload/capabilities/browserCapabilities');
const { useLocalServiceInventoryState } = await import('@/sync/domains/local/services/inventory/useLocalServiceInventoryState');
const { clearMachineRequestReachabilityForMachine } = await import('@/sync/domains/machines/reachability/machineReachability');
const { storage } = await import('@/sync/domains/state/storageStore');
const { MachineOverview } = await import('@/components/machines/page/MachineOverview');
const { MachinePageStateContext } = await import('@/components/machines/page/machinePageContext');
const { MachinePagePresenceProvider, useMachinePageOnline, useMachinePageStatus } = await import('@/components/machines/page/machinePagePresence');
const { MachineWorkingCountsProvider } = await import('@/components/machines/work/machineWorkingCounts');
const { useManagedEnrolledMachine } = await import('@/components/settings/machines/managed/ManagedMachineSections');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const beforeState = storage.getState();

type MachineCall = Readonly<{ method: string; requestId: string; params: unknown; reply(value: unknown): Promise<void>;
    push(value: unknown): Promise<void>; refuse(errorCode: string): void }>;

// This is the existing family harness: physical Home readiness, real Socket.IO, codec and Action wiring.
async function withMachineHome(run: (home: Readonly<{
    serverId: string; serverUrl: string; socketServer: Server; calls: MachineCall[]; cancellations: string[];
    setAnswer(answer: (call: MachineCall) => Promise<void>): void;
}>) => Promise<void>, options: Readonly<{
    serverIdentityId?: string;
    encrypted?: Readonly<{ credentials: DataKeyAuthCredentials; cipher: NonNullable<ReturnType<import('@/sync/encryption/encryption').Encryption['getMachineEncryption']>> }>;
}> = {}) {
    await loadSyncSingletonForTests();
    let serverUrl = '';
    const http = createServer(async (request, response) => {
        if (request.url === '/health' || request.url === '/v1/auth/ping') {
            response.setHeader('content-type', 'application/json'); response.end('{}'); return;
        }
        try {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined;
            const answer = await homes.request(new URL(request.url ?? '/', serverUrl), {
                method: request.method, headers: request.headers.authorization ? { Authorization: request.headers.authorization } : {},
                ...(body === undefined ? {} : { body }),
            });
            response.writeHead(answer.status, { 'content-type': 'application/json' }); response.end(await answer.text());
        } catch (error) {
            // A simulated lost HTTP connection must reach fetch, not leave its socket parked.
            response.destroy(error instanceof Error ? error : undefined);
        }
    });
    const server = new Server(http, { path: '/v1/updates/' });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback Home');
    serverUrl = `http://127.0.0.1:${address.port}`;
    const serverId = await homes.addHome({ name: 'Resources seam', serverUrl, accountId: 'owner', currentAccount: true,
        ...(options.encrypted ? { credentials: options.encrypted.credentials, accountEncryptionMode: 'e2ee' as const } : {}),
        ...(options.serverIdentityId ? { serverIdentityId: options.serverIdentityId } : {}) });
    const machine = createPlainMachineRowFixture({ id: 'shared-machine', accountId: 'owner' });
    homes.answer(serverId, '/v1/machines/shared-machine', { body: { machine } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({
        id: 'shared-machine', active: true, activeAt: Date.now(), storageMode: 'plain',
    })]);
    const calls: MachineCall[] = [];
    const cancellations: string[] = [];
    let answer: (call: MachineCall) => Promise<void> = async () => {};
    const content = options.encrypted ? { mode: 'e2ee' as const, cipher: options.encrypted.cipher } : { mode: 'plain' as const };
    server.on('connection', socket => {
        socket.on(SOCKET_RPC_EVENTS.CANCEL, (raw: { requestId: string }) => { cancellations.push(raw.requestId); });
        socket.on(SOCKET_RPC_EVENTS.CALL, async (raw: { method: string; params: unknown; requestId: string }, acknowledge: (reply: unknown) => void) => {
            const request = await socketRpcCodec.decodeRequestParams(content, raw.params, raw.method);
            if (raw.method.endsWith(`:${RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT}`)) {
                // A daemon without the pushed Vitals stream refuses its source admission; live demand then uses the legacy watch.
                acknowledge({ ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' },
                    { protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } }, request.callId) });
                return;
            }
            const call: MachineCall = { method: raw.method.split(':').slice(1).join(':'), requestId: raw.requestId, params: request.params,
                reply: async value => { acknowledge({ ok: true, result: await socketRpcCodec.encodeResponse(content, value, request.callId) }); },
                push: async value => {
                    const callId = globalThis.crypto.randomUUID().replaceAll('-', '');
                    const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, value, { method: raw.method, callId });
                    socket.emit(SOCKET_RPC_EVENTS.CONTINUATION, { requestId: raw.requestId, selectedSocketId: socket.id });
                    socket.emit(SOCKET_RPC_EVENTS.CONTINUATION, { requestId: raw.requestId, senderSocketId: socket.id, callId, params, notification: true });
                },
                refuse: errorCode => { acknowledge({ ok: false, error: 'RPC method not available', errorCode }); } };
            calls.push(call);
            await answer(call);
        });
    });
    try { await run({ serverId, serverUrl, socketServer: server, calls, cancellations, setAnswer: next => { answer = next; } }); }
    finally { await serverScopedRpcSocketPool.stopAll(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

it('reconciles a demanded install from its retained cursor when the focused Home socket is replaced', async () => {
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { ensureMachineAgentInstallJobs, readAgentInstallJob, subscribeAgentInstallJob } =
        await import('@/agents/machineAgents/installJobs/installJobStore');
    await withMachineHome(async home => {
        const target = { serverId: home.serverId, accountId: 'owner', machineId: 'shared-machine', agentId: 'codex' };
        const progress = (bytesDone: number) => ({ t: 'progress', stepId: 'cli', bytesDone, bytesTotal: 10 });
        const reads = () => home.calls.filter(call => call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_READ);
        const readCursors = () => reads().map(call => call.params);
        const published: number[] = [];
        const activeReadsAtDispatch: number[] = [];
        const observe = () => subscribeAgentInstallJob(target, () => {
            const bytesDone = readAgentInstallJob(target)?.steps[0]?.bytesDone;
            if (bytesDone != null) published.push(bytesDone);
        });
        let connected = false;
        const stopStatus = apiSocket.onStatusChange(status => { connected = status === 'connected'; });
        const token = createAccountTokenForTests(target.accountId, { currentAccount: true });
        const replaceHome = async () => {
            const before = new Set(home.socketServer.sockets.sockets.keys());
            apiSocket.initialize({ endpoint: home.serverUrl, serverId: home.serverId, token, request: homes.request }, null);
            await vi.waitFor(() => {
                expect(connected).toBe(true);
                expect([...home.socketServer.sockets.sockets.keys()].some(id => !before.has(id))).toBe(true);
            });
        };
        const idleMinute = async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
            try { await vi.advanceTimersByTimeAsync(60_000); }
            finally { vi.useRealTimers(); }
        };

        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_READ) {
                activeReadsAtDispatch.push(reads().filter(read => !home.cancellations.includes(read.requestId)).length);
            }
            if (call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST) await call.reply({ ok: true, jobs: [
                { agentId: 'codex', jobId: 'install-reconnect', intent: 'install', startedAt: 100,
                    steps: [{ stepId: 'cli', label: 'Agent CLI', state: 'running' }], progress: [], done: false, outcome: null },
            ] });
        });

        let release = observe();
        try {
            await replaceHome();
            await ensureMachineAgentInstallJobs(target);
            await vi.waitFor(() => expect(reads()).toHaveLength(1));
            await reads()[0].push({ events: [progress(3)], nextCursor: 1 });
            await vi.waitFor(() => expect(published).toEqual([3]));
            await idleMinute();
            expect(reads()).toHaveLength(1);

            // Replace Home while the scoped observation stays parked and has no terminal ACK.
            await replaceHome();
            await vi.waitFor(() => expect(reads(), 'cursor reads after one Home replacement').toHaveLength(2));
            expect(home.cancellations).toEqual([reads()[0].requestId]);
            await reads()[1].push({ events: [progress(2), progress(6)], nextCursor: 2 });
            await reads()[1].push({ events: [progress(6)], nextCursor: 2 });
            await reads()[1].push({ events: [progress(7)], nextCursor: 3 });
            await vi.waitFor(() => expect(published).toEqual([3, 6, 7]));
            expect(reads()).toHaveLength(2);

            // Keep the first replacement read parked when the next Home socket replaces it.
            await replaceHome();
            await vi.waitFor(() => expect(reads()).toHaveLength(3));
            await replaceHome();
            await vi.waitFor(() => expect(reads()).toHaveLength(4));
            expect(home.cancellations).toEqual(reads().slice(0, 3).map(call => call.requestId));
            await reads()[2].push({ events: [progress(9)], nextCursor: 4 });
            await reads()[3].push({ events: [progress(8)], nextCursor: 4 });
            await vi.waitFor(() => expect(published).toEqual([3, 6, 7, 8]));

            release();
            await vi.waitFor(() => expect(home.cancellations).toHaveLength(4));
            await replaceHome();
            await idleMinute();
            expect(reads()).toHaveLength(4);

            release = observe();
            await vi.waitFor(() => expect(readCursors()).toEqual([0, 1, 3, 3, 4].map(cursor =>
                ({ jobId: 'install-reconnect', cursor }))));
            expect(activeReadsAtDispatch).toEqual([1, 1, 1, 1, 1]);
            await reads()[4].reply({ ok: true, events: [progress(10)], nextCursor: 5, steps: [], progress: [],
                done: true, outcome: { kind: 'succeeded', version: '1.0' } });
            await vi.waitFor(() => expect(readAgentInstallJob(target)?.outcome).toEqual({ kind: 'succeeded', version: '1.0' }));
            expect(published).toEqual([3, 6, 7, 8, 10]);
        } finally {
            release();
            stopStatus();
            apiSocket.disconnect();
        }
    });
});

function vitals(sampledAt = Date.now()) {
    return MachineVitalsSnapshotV1Schema.parse({ state: 'reporting', sample: {
        v: 1, sampledAt, intervalMs: 15_000, cpu: { reported: true, busyPct: 20 },
        memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
        disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 },
    }, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
}

it('uses only fresh Pool member vitals held by the App at start', async () => {
    await withMachineHome(async home => {
        const { readMachinePoolBusyMachineIds } = await import('./readMachinePoolBusyMachineIds');
        const machineId = 'shared-machine';
        const poolId = '00000000-0000-4000-8000-000000000001';
        const key = { serverId: home.serverId, expectedAccountId: 'owner', machineId, view: 'summary' as const };
        let report = vitals();
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.MACHINES_VITALS_GET) await call.reply(report);
        });
        const reads = () => home.calls.filter(call => call.method === RPC_METHODS.MACHINES_VITALS_GET).length;
        const setPool = (maximumCpuBusyPercent: number | null, minimumFreeMemoryPercent: number | null, count = 2) => {
            storage.getState().beginMachinePoolAccountScope(home.serverId, 'owner');
            storage.getState().patchMachinePool({
                pool: { id: poolId, name: 'Builders', description: null, revision: 1, createdAt: 1, updatedAt: 1,
                    maximumCpuBusyPercent, minimumFreeMemoryPercent, members: [
                        { machineId, enabled: true, priorityTier: 0, state: 'connected' },
                        ...Array.from({ length: count - 1 }, (_, index) => ({
                            machineId: `offline-${index}`, enabled: true, priorityTier: 1, state: 'offline' as const,
                        })),
                    ] },
                availability: { state: 'known', connectedCount: 1, enabledCount: count },
            }, { sourceServerId: home.serverId, sourceAccountId: 'owner' });
        };
        const hint = () => readMachinePoolBusyMachineIds(home.serverId, 'owner', poolId);

        setPool(null, null);
        expect(hint()).toEqual([]);
        expect(reads()).toBe(0);
        await machineResourceStore.read(key);
        expect(reads()).toBe(1);

        setPool(19, null);
        expect(hint()).toEqual([machineId]);
        setPool(19, null, 20);
        expect(hint()).toEqual([machineId]);
        expect(reads()).toBe(1);
        setPool(20, 80);
        expect(hint()).toEqual([]);
        setPool(null, 81);
        expect(hint()).toEqual([machineId]);
        expect(readMachinePoolBusyMachineIds(home.serverId, 'other', poolId)).toEqual([]);

        machineResourceStore.reset();
        report = vitals(Date.now() - 31_000);
        await machineResourceStore.read(key);
        expect(hint()).toEqual([]);
        expect(reads()).toBe(2);

        machineResourceStore.reset();
        const pending = createDeferred<void>();
        home.setAnswer(async call => {
            if (call.method !== RPC_METHODS.MACHINES_VITALS_GET) return;
            await pending.promise;
            call.refuse(RPC_ERROR_CODES.METHOD_NOT_FOUND);
        });
        expect(hint()).toEqual([]);
        expect(hint()).toEqual([]);
        try {
            await vi.waitFor(() => expect(reads()).toBe(3));
        } finally {
            pending.resolve();
        }
        await vi.waitFor(() => expect(machineResourceStore.isRefreshing(key)).toBe(false));
        expect(machineResourceStore.getState(key).status).toBe('not_reported');
        expect(hint()).toEqual([]);
        expect(reads()).toBe(3);
    });
});

it.each([500, undefined])('keeps Storage scan consumers still while Vitals retains exact capacity with APFS estimate %s', async estimate => {
    await withMachineHome(async home => {
        const key = { serverId: home.serverId, expectedAccountId: 'owner', machineId: 'shared-machine' };
        const now = Date.now();
        const sample = (sampledAt: number, availableBytes: number, busyPct = 20) => ({
            ...vitals(sampledAt).sample!,
            cpu: { reported: true as const, busyPct },
            disk: { reported: true as const, volumes: [{ id: 'disk', label: 'System', mount: '/', totalBytes: 1000, availableBytes,
                ...(estimate === undefined ? {} : { availableIncludingPurgeableBytes: estimate }) }] },
        });
        const stored = HappierStorageSummaryV1Schema.parse({ revision: 1, sizedAt: now, categories: [], suggestionsTop: [],
            volumes: [{ volume: { volumeId: 'disk', label: 'System', mountPath: '/' }, totalBytes: 1000,
                freeBytes: 100, availableIncludingPurgeableBytes: 400, happierBytes: 100, pileBytes: 20, pileFreesBytes: 10, trashBytes: 0 },
            { volume: { volumeId: 'other', label: 'Other', mountPath: '/other' }, totalBytes: 1000,
                freeBytes: 100, happierBytes: 0, pileBytes: 0, pileFreesBytes: 0, trashBytes: 0 }],
            pile: { count: 1, freesBytes: 10, droppedSinceLastView: [] }, trash: { count: 0, allocatedBytes: 0 },
            wholeDisk: { enabled: false, scans: [] } });
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) await call.reply(stored);
            if (call.method === RPC_METHODS.MACHINES_VITALS_GET) await call.reply({ ...vitals(now), sample: sample(now, 200) });
        });
        const watches = () => home.calls.filter(call => call.method === RPC_METHODS.DAEMON_VITALS_WATCH);
        const reads = () => home.calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET || call.method === RPC_METHODS.MACHINES_VITALS_GET);
        const vitalsKey = { ...key, view: 'summary' as const };
        const vitalsProbe = await renderHook(() => useMachineResourceLiveDemand([key], { detail: 'summary' }));
        let renders = 0;
        const hook = await renderHook(() => { renders++; return useMachineStorageSummary(key); });
        const capacity = await renderScreen(React.createElement(StorageVolumeRow, {
            volume: stored.volumes[0]!, capacityKey: key, compact: true,
        }));
        const segments = () => capacity.findAllByType(CompositionStrip).find(node => node.props.variant === 'bar')!
            .props.segments as React.ComponentProps<typeof CompositionStrip>['segments'];
        try {
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(machineStorageStore.getState(key).summary?.volumes[0]?.freeBytes).toBe(100);
                expect(machineResourceStore.getState(vitalsKey).snapshot?.sample?.disk).toMatchObject({
                    reported: true, volumes: [{ id: 'disk', availableBytes: 200 }],
                });
                expect(watches()).toHaveLength(1);
                expect(segments()).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: 'free', value: 200 }),
                    expect.objectContaining({ id: 'purgeable', value: (estimate ?? 400) - 200 }),
                ]));
            });
            const retained = machineStorageStore.getState(key).summary;
            const readCount = reads().length;
            const renderCount = renders;
            await act(async () => { await watches()[0]!.reply({ changed: true, samples: [sample(now + 100, 300)] }); });
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(machineResourceStore.getState(vitalsKey).snapshot?.sample?.disk).toMatchObject({
                    reported: true,
                    volumes: [{ id: 'disk', totalBytes: 1000, availableBytes: 300,
                        ...(estimate === undefined ? {} : { availableIncludingPurgeableBytes: estimate }) }],
                });
                expect(watches()).toHaveLength(2);
                expect(segments()).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: 'free', value: 300 }),
                    expect.objectContaining({ id: 'purgeable', value: (estimate ?? 400) - 300 }),
                ]));
            });
            await act(async () => { await watches()[1]!.reply({ changed: true, samples: [sample(now + 200, 300, 70)] }); });
            await vi.waitFor(() => expect(watches()).toHaveLength(3));
            await flushHookEffects();
            expect(renders - renderCount).toBe(0);
            expect(hook.getCurrent().summary).toBe(retained);
            expect(hook.getCurrent().summary?.volumes[0]).toMatchObject({ freeBytes: 100, availableIncludingPurgeableBytes: 400, happierBytes: 100, pileFreesBytes: 10 });
            expect(hook.getCurrent().summary?.volumes[1]).toBe(retained?.volumes[1]);
            expect(hook.getCurrent().summary?.pile).toBe(retained?.pile);
            expect(machineStorageStore.getState(key).summary).toBe(retained);
            expect(reads()).toHaveLength(readCount);
            expect(home.calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_WATCH)).toHaveLength(1);
        } finally {
            await capacity.unmount();
            await hook.unmount();
            await vitalsProbe.unmount();
        }
    });
});

it('keeps SCM workspace observation parked, delivers changes and native failure reasons, and cancels all demand', async () => {
    const { watchMachineScmWorkspaceChanges } = await import('@/sync/ops/scm/machineScmWorkspaceWatch');
    await withMachineHome(async home => {
        const onReady = vi.fn();
        const onChange = vi.fn();
        const onUnavailable = vi.fn();
        const method = 'scm.workspace.watch.v1';
        home.setAnswer(async call => {
            const params = call.params as { observationOnly?: true; sinceRevision?: number };
            if (call.method === method && !params.observationOnly && params.sinceRevision === undefined) {
                await call.reply({ status: 'ready', revision: 1 });
            }
        });
        const watch = watchMachineScmWorkspaceChanges('shared-machine', { serverId: home.serverId, directory: '/workspace',
            onReady, onChange, onUnavailable });
        try {
            await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(3));
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            await vi.advanceTimersByTimeAsync(60_000);
            expect(home.calls.filter(call => call.method === method)).toHaveLength(3);
            vi.useRealTimers();
            const next = home.calls.find(call => (call.params as { sinceRevision?: number }).sinceRevision === 1)!;
            await next.reply({ status: 'changed', revision: 2 });
            await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(4));
            expect(onUnavailable).not.toHaveBeenCalled();
        } finally { watch.dispose(); }
        await vi.waitFor(() => expect(home.cancellations).toHaveLength(2));

        home.calls.length = 0;
        home.cancellations.length = 0;
        onUnavailable.mockClear();
        const unavailable = watchMachineScmWorkspaceChanges('shared-machine', { serverId: home.serverId, directory: '/workspace',
            onChange, onUnavailable });
        try {
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(3));
            const next = home.calls.find(call => (call.params as { sinceRevision?: number }).sinceRevision === 1)!;
            await next.reply({ status: 'unavailable', reason: { code: 'ENOSPC', message: 'Native watcher capacity exhausted' } });
            await vi.waitFor(() => expect(onUnavailable).toHaveBeenCalledExactlyOnceWith({ code: 'ENOSPC', message: 'Native watcher capacity exhausted' }));
            await vi.waitFor(() => expect(home.cancellations).toHaveLength(1));
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            await vi.advanceTimersByTimeAsync(60_000);
            expect(home.calls.filter(call => call.method === method)).toHaveLength(3);
            vi.useRealTimers();
        } finally { unavailable.dispose(); }

        home.calls.length = 0;
        onUnavailable.mockClear();
        home.setAnswer(async call => { if (call.method === method) call.refuse(RPC_ERROR_CODES.METHOD_NOT_FOUND); });
        const olderMachine = watchMachineScmWorkspaceChanges('shared-machine', { serverId: home.serverId, directory: '/workspace',
            onChange, onUnavailable });
        try {
            await vi.waitFor(() => expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: RPC_ERROR_CODES.METHOD_NOT_FOUND })));
        } finally { olderMachine.dispose(); }
    });
});

it('notifies open workspace bindings on Machine loss and lets both bindings stat on recovery', async () => {
    const { createWorkspaceFileOpenableContentBinding } = await import('@/components/plugins/surfaces/pluginSurfaceOpenableContent');
    await withMachineHome(async home => {
        const method = RPC_METHODS.SCM_WORKSPACE_WATCH;
        let online = true;
        const publish = async (active: boolean) => {
            online = active;
            const machine = createMachineFixture({
                id: 'shared-machine', active, activeAt: Date.now(), presenceProtocolVersion: 1, storageMode: 'plain',
            });
            const wire = createPlainMachineRowFixture({ id: machine.id, accountId: 'owner', machine });
            homes.answer(home.serverId, '/v1/machines/shared-machine', { body: { machine: wire } });
            await publishMachineInventoryForTest({ serverId: home.serverId, accountId: 'owner' }, [{ ...machine, access: wire.access }]);
        };
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.STAT_FILE) {
                if (!online) {
                    call.refuse('target_unavailable');
                    return;
                }
                await call.reply({ success: true, exists: true, kind: 'file', sizeBytes: 4, modifiedMs: 1, contentHash: 'ab'.repeat(32) });
            }
            if (call.method === method && !(call.params as { observationOnly?: boolean; sinceRevision?: number }).observationOnly
                && (call.params as { sinceRevision?: number }).sinceRevision === undefined) {
                await call.reply({ status: 'ready', revision: 1 });
            }
        });
        const bind = () => createWorkspaceFileOpenableContentBinding({
            target: { machineId: 'shared-machine', serverId: home.serverId, rootPath: '/workspace' },
            filePath: 'prices.xlsx',
            retainOpenedEdition: true,
        });
        const binding = bind();
        const onChange = vi.fn(() => binding.stat!());
        const stop = binding.watch!(onChange);
        let stopFresh: (() => void) | undefined;
        try {
            expect(await binding.stat!()).toMatchObject({ status: 'ready' });
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(3));

            await publish(false);
            await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
            expect(await onChange.mock.results[0]!.value).toMatchObject({ status: 'unavailable', errorCode: 'target_unavailable' });
            await publish(false);
            expect(onChange).toHaveBeenCalledTimes(1);

            const fresh = bind();
            expect(await fresh.stat!()).toMatchObject({ status: 'unavailable', errorCode: 'target_unavailable' });
            const onFreshChange = vi.fn(() => fresh.stat!());
            stopFresh = fresh.watch!(onFreshChange);
            await publish(true);
            await vi.waitFor(() => {
                expect(onChange).toHaveBeenCalledTimes(2);
                expect(onFreshChange).toHaveBeenCalledTimes(1);
            });
            expect(await onChange.mock.results[1]!.value).toMatchObject({ status: 'ready' });
            expect(await onFreshChange.mock.results[0]!.value).toMatchObject({ status: 'ready' });
        } finally { stopFresh?.(); stop(); }
    });
});

it('keeps following a workspace after its daemon was replaced and reports the change it may have missed', async () => {
    const { followMachineScmWorkspaceChanges } = await import('@/sync/ops/scm/machineScmWorkspaceWatch');
    await withMachineHome(async home => {
        const method = 'scm.workspace.watch.v1';
        const onChange = vi.fn();
        const ready = async (call: MachineCall) => {
            const params = call.params as { observationOnly?: true; sinceRevision?: number };
            if (call.method === method && !params.observationOnly && params.sinceRevision === undefined) await call.reply({ status: 'ready', revision: 1 });
        };
        let daemonStateVersion = 1;
        const publishDaemon = (runtimeId: string) => publishMachineInventoryForTest({ serverId: home.serverId, accountId: 'owner' }, [createMachineFixture({
            id: 'shared-machine', active: true, activeAt: Date.now(), storageMode: 'plain', daemonState: { status: 'running', runtimeId }, daemonStateVersion: ++daemonStateVersion,
        })]);
        await publishDaemon('daemon-one');
        home.setAnswer(ready);
        const stop = followMachineScmWorkspaceChanges('shared-machine', { serverId: home.serverId, directory: '/workspace', onChange });
        try {
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(3));
            expect(onChange).not.toHaveBeenCalled();

            home.setAnswer(async call => { if (call.method === method) call.refuse(RPC_ERROR_CODES.METHOD_NOT_FOUND); });
            home.calls.find(call => (call.params as { observationOnly?: true }).observationOnly)!.refuse(RPC_ERROR_CODES.METHOD_NOT_FOUND);
            await vi.waitFor(() => expect(home.cancellations).toHaveLength(1));
            home.calls.length = 0;
            home.setAnswer(ready);
            await publishDaemon('daemon-two');
            await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));

            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(3));
            await home.calls.find(call => (call.params as { sinceRevision?: number }).sinceRevision === 1)!.reply({ status: 'changed', revision: 2 });
            await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));

            // A second reconnect while the watch still stands replaces it: its two open requests end, one watch remains.
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(4));
            home.calls.length = 0;
            home.cancellations.length = 0;
            clearMachineRequestReachabilityForMachine({ serverId: home.serverId, accountId: 'owner' }, 'shared-machine');
            await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
            await vi.waitFor(() => expect(home.cancellations).toHaveLength(2));
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(3));
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            await vi.advanceTimersByTimeAsync(60_000);
            vi.useRealTimers();
            expect(home.calls.filter(call => call.method === method)).toHaveLength(3);
            expect(onChange).toHaveBeenCalledTimes(3);

            // A Home restarts, the daemon stays: the reconnect comes before its RPCs, and its next state says it is ready.
            home.setAnswer(async call => { if (call.method === method) call.refuse(RPC_ERROR_CODES.METHOD_NOT_AVAILABLE); });
            home.calls.length = 0;
            clearMachineRequestReachabilityForMachine({ serverId: home.serverId, accountId: 'owner' }, 'shared-machine');
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === method)).toHaveLength(2));
            await flushHookEffects();
            home.setAnswer(ready);
            await publishDaemon('daemon-two');
            await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(4));
        } finally { stop(); }
        home.calls.length = 0;
        await publishDaemon('daemon-three');
        await flushHookEffects();
        expect(home.calls.filter(call => call.method === method)).toHaveLength(0);
    });
});

it('scoped detail snapshots and parks through the bound Machine route', async () => {
    await withMachineHome(async home => {
        const key = { serverId: home.serverId, accountId: 'owner', machineId: 'shared-machine', scope: 'happier' as const, view: 'tree' as const };
        const detail = { kind: 'detail' as const, sessionId: 'selected-session' };
        const answer = { changed: true, cursor: 'selected-checkpoint', answer: { ...detail, state: 'empty', platform: 'linux', evidenceModel: 'fenced' } };
        const method = 'daemon.processes.watchScoped.v1';
        home.setAnswer(async call => { await call.reply(answer); });
        const scope = { ...key, selector: detail };
        const snapshot = await watchMachineProcessesViaMachineRpc(scope);
        expect(home.calls[0]).toMatchObject({ method, params: { machineId: key.machineId, ...detail } });
        expect(home.calls[0]?.params).not.toHaveProperty('scope');
        expect(snapshot).toEqual({ ok: true, value: answer });

        const controller = new AbortController();
        home.setAnswer(async () => {});
        const rearm = { ...scope, cursor: answer.cursor, signal: controller.signal };
        const pending = watchMachineProcessesViaMachineRpc(rearm);
        try {
            await vi.waitFor(() => expect(home.calls).toHaveLength(2));
            expect(home.calls[1]).toMatchObject({ method, params: { ...detail, cursor: answer.cursor } });
            expect(home.cancellations).toHaveLength(0);
        } finally {
            controller.abort();
            await pending;
        }
        await vi.waitFor(() => expect(home.cancellations).toHaveLength(1));
    });
});

it('opens a scoped read from a presented Session with a signed Home and its Machine target', async () => {
    const { useSessionMachineTarget } = await import('@/components/sessions/model/useSessionMachineTarget');
    const { SessionResourcesBody, SessionResourcesView } = await import('@/components/sessions/panes/resources/SessionResourcesView');
    const { PaneHeaderSlotProvider, PaneHeaderSlotScope } = await import('@/components/appShell/panes/paneHeaderSlot');
    const { RetainedPanelSurface } = await import('@/components/ui/panels/RetainedPanelSurface');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const serverIdentityId = 'srv_resource_session_home';
    await withMachineHome(async home => {
        const machineId = 'shared-machine';
        const address = { serverId: serverIdentityId, sessionId: 'scoped-session' };
        // The paired daemon publishes host facts before the browser opens Resources.
        await publishMachineInventoryForTest({ serverId: home.serverId, accountId: 'owner' }, [createMachineFixture({
            id: machineId, active: true, activeAt: Date.now(), storageMode: 'plain', daemonState: { resources: {
                v: 1, vitals: { state: 'reporting' }, attention: { level: 'calm', reasons: [] },
                host: { logicalCores: 4, memoryTotalBytes: 4096, bootedAt: 1 },
            } },
        })]);
        const session = createSessionFixture({ id: address.sessionId, serverId: address.serverId, active: true,
            metadata: { machineId, path: '/workspace' } });
        storage.setState({ sessions: { [session.id]: session }, sessionListRowsByServerId: {
            [address.serverId]: { [session.id]: buildSessionListRenderableFromSession(session) },
        } });
        const selector = { kind: 'detail' as const, sessionId: session.id };
        const reply = { changed: true, cursor: 'session-position',
            answer: { ...selector, state: 'empty', platform: 'linux', evidenceModel: 'fenced' } };
        const method = RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1;
        const reads = () => home.calls.filter(call => call.method === method);
        home.setAnswer(async call => { if (call.method === method && reads().length === 1) await call.reply(reply); });
        const navigation = { push() {}, replace() {}, back() {} };
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl);
        if (!credentials) throw new Error('Expected the signed Account for this Home');
        const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(InjectedAuthProvider, { credentials, children });

        function OpenSession({ open }: { open: boolean }) {
            const target = useSessionMachineTarget(address);
            return React.createElement(DestinationInstanceHost, { tabId: 'session-tab', pathname: '/session/scoped-session',
                ref: { kind: 'session', params: { id: address.sessionId, serverId: address.serverId } }, navigation, visible: true, focused: true,
                children: React.createElement(PaneHeaderSlotProvider, { children: React.createElement(PaneHeaderSlotScope, {
                    slotKey: 'resources', children: React.createElement(RetainedPanelSurface, {
                        isActive: open, hiddenMode: 'activity', mode: 'absolute-overlay',
                        children: target && React.createElement(React.Fragment, null,
                            React.createElement(ResourceProbeForSession, { machineId: target.machineId }),
                            React.createElement(SessionResourcesView, { ...address, machineId: target.machineId, active: open })),
                    }),
                }) }),
            });
        }
        function ResourceProbeForSession({ machineId: targetMachineId }: { machineId: string }) {
            const target = useMachineDaemonReadTarget({ serverId: address.serverId, machineId: targetMachineId });
            return React.createElement('session-resources-target', { target });
        }
        const view = await renderScreen(React.createElement(OpenSession, { open: false }), { wrapper });
        try {
            expect(reads()).toEqual([]);
            await view.update(React.createElement(OpenSession, { open: true }));
            await waitForHomeGovernance(() => expect(view.findByType('session-resources-target').props.target).toMatchObject({
                key: { machineId, expectedAccountId: 'owner' }, credentialResolution: 'bound', offline: false, enabled: true,
            }));
            await waitForHomeGovernance(() => expect(reads()[0]).toMatchObject({ params: { serverId: serverIdentityId, machineId, ...selector } }));
            await waitForHomeGovernance(() => expect(reads()[1]).toMatchObject({ params: { ...selector, cursor: reply.cursor } }));
            expect(reads()).toHaveLength(2);
            expect(view.findByType(SessionResourcesBody).props.detail).toEqual(reply.answer);
            await view.update(React.createElement(OpenSession, { open: false }));
            await vi.waitFor(() => expect(home.cancellations).toContain(reads()[1].requestId));
        } finally { await view.unmount(); scopedMachineProcessesStore.reset(); }
    }, { serverIdentityId });
});

it.each(['with', 'without'] as const)('opens the pinned Resources pane %s a locally observed Machine row', async observation => {
    const { useSessionMachineControlTargetState, useSessionMachineTarget } = await import('@/components/sessions/model/useSessionMachineTarget');
    const { SessionResourcesBody, SessionResourcesView } = await import('@/components/sessions/panes/resources/SessionResourcesView');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
    const { RIGHT_SIDEBAR_BUILTIN_TABS } = await import('@/components/appShell/rightSidebar/rightSidebarBuiltinTabs');
    const { SessionRightPanel, SessionActionRail, SessionRightSidebarProvider } = await import('@/components/sessions/panes/SessionRightPanel');
    const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { getActiveServerSnapshot, setActiveServer } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const serverIdentityId = 'srv_resource_session_home';
    const machineId = '4ff1ce70-af18-4cab-beb7-ab588f0d7b05';
    const coldMachine = observation === 'without';
    const keyPair = (await import('tweetnacl')).default.box.keyPair();
    const encryption = await Encryption.createFromContentKeyPair({ publicKey: keyPair.publicKey, machineKey: keyPair.secretKey });
    const machineDataKey = new Uint8Array(32).fill(17);
    await encryption.initializeMachines(new Map([[machineId, machineDataKey]]));
    const cipher = encryption.getMachineEncryption(machineId);
    if (!cipher) throw new Error('Expected the signed Machine key');
    const dataKeyCredentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), encryption: {
        publicKey: Buffer.from(keyPair.publicKey).toString('base64'), machineKey: Buffer.from(keyPair.secretKey).toString('base64'),
    } };
    const envelope = Buffer.from(await encryption.encryptEncryptionKey(machineDataKey, { suite: 'legacy', purpose: 'machine' })).toString('base64');
    await withMachineHome(async home => {
        const address = { serverId: serverIdentityId, sessionId: '2b101e0e-8ae4-43c0-aee9-87ddf22c2bd0' };
        const now = Date.now();
        await setActiveServer({ serverId: home.serverId, scope: 'tab' });
        const snapshot = getActiveServerSnapshot();
        publishAppliedActiveServerSnapshot(snapshot);
        // Home has an online Machine even when the browser has no local observation yet.
        const metadata = { host: 'runner', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/runner', happyHomeDir: '/home/runner/.happier' };
        const daemonState = { status: 'running', resources: {
            v: 1, vitals: { state: 'reporting' }, attention: { level: 'calm', reasons: [] },
            host: { logicalCores: 4, memoryTotalBytes: 4096, bootedAt: 1 },
        } };
        const machine = createMachineFixture({
            id: machineId, active: true, activeAt: now, presenceProtocolVersion: 1,
            metadata, daemonState, storageMode: 'e2ee', dataEncryptionKey: envelope,
        });
        const plainMachine = createPlainMachineRowFixture({ id: machineId, accountId: 'owner', machine });
        const wireMachine = { ...plainMachine, dataEncryptionKey: envelope,
            metadata: await cipher.encryptMetadata(metadata), daemonState: await cipher.encryptDaemonState(daemonState),
            access: { ...plainMachine.access, resourceMode: 'e2ee' as const },
        };
        homes.answer(home.serverId, `/v1/machines/${machineId}`, { body: { machine: wireMachine } });
        homes.answer(home.serverId, '/v1/machines', { body: [wireMachine] });
        homes.answer(home.serverId, 'POST /v1/machines/read-batch', { select: async body => ({ body:
            await createMachineReadBatchResponseFixture(body, id => id === machineId ? wireMachine : null).json() }) });
        await publishMachineInventoryForTest({ serverId: home.serverId, accountId: 'owner' },
            coldMachine ? [] : [{ ...machine, access: wireMachine.access }]);
        const ownerMetadata = { machineId, path: '/workspace/resources', homeDir: '/home/runner', host: 'runner', flavor: 'claude' };
        const session = createSessionFixture({ id: address.sessionId, serverId: address.serverId, active: true, activeAt: now,
            metadataLayoutVersion: 1, encryptionMode: 'e2ee',
            metadata: { flavor: ownerMetadata.flavor }, ownerMetadataView: ownerMetadata });
        storage.setState({ sessions: { [session.id]: session }, sessionListRowsByServerId: {
            [address.serverId]: { [session.id]: buildSessionListRenderableFromSession(session) },
        } });
        const selector = { kind: 'detail' as const, sessionId: session.id };
        const reply = { changed: true, cursor: 'session-position',
            answer: { ...selector, state: 'empty', platform: 'linux', evidenceModel: 'fenced' } };
        const method = RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1;
        const reads = () => home.calls.filter(call => call.method === method);
        home.setAnswer(async call => {
            if (call.method === method && typeof call.params === 'object' && call.params !== null && !('cursor' in call.params)) {
                await call.reply(reply);
            }
        });
        const navigation = { push() {}, replace() {}, back() {} };
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl);
        if (!credentials) throw new Error('Expected the signed Account for this Home');
        homes.answer(home.serverId, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
        });
        apiSocket.initialize({ endpoint: home.serverUrl, serverId: home.serverId, token: credentials.token,
            generation: snapshot.generation, credentials, request: homes.request }, encryption);
        expect(apiSocket.getMachineRequestScope()).toEqual({ serverId: serverIdentityId, accountId: 'owner' });
        const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(InjectedAuthProvider, { credentials, children });
        const scopeId = createSessionPaneScopeId(address.sessionId, address.serverId, 'session-tab');
        const sidebarProps = { scopeId, sessionId: address.sessionId };
        const rightSidebarAdapter = {
            render: () => React.createElement(SessionRightPanel, sidebarProps),
            renderActionRail: () => React.createElement(SessionActionRail),
        };
        const rightPaneBuiltinAdapter = {
            destinationIds: RIGHT_SIDEBAR_BUILTIN_TABS.filter(tab => tab.scopes.includes('session')).map(tab => tab.id),
            defaultDestinationId: 'files',
            render: rightSidebarAdapter.render,
        };
        const wrapScopeContent = (children: React.ReactElement) =>
            React.createElement(SessionRightSidebarProvider, { ...sidebarProps, children });

        function OpenSession() {
            const target = useSessionMachineTarget(address);
            const controlTarget = useSessionMachineControlTargetState(address.sessionId, address.serverId);
            const addressedMachineId = controlTarget.status === 'ready' ? controlTarget.machineId : null;
            return React.createElement(DestinationInstanceHost, { tabId: 'session-tab', pathname: `/session/${address.sessionId}`,
                ref: { kind: 'session', params: { id: address.sessionId, serverId: address.serverId } }, navigation, visible: true, focused: true,
                children: React.createElement(AppPaneProvider, {
                    children: React.createElement(AppPaneScopeHost, {
                        scopeId, arrangement: 'honour', wrapScopeContent, rightSidebarAdapter, rightPaneBuiltinAdapter,
                        main: addressedMachineId && React.createElement(ResourceProbeForSession, {
                            machineId: addressedMachineId, reachableMachineId: target?.machineId ?? null,
                        }),
                    }),
                }),
            });
        }
        function ResourceProbeForSession({ machineId: targetMachineId, reachableMachineId }: { machineId: string; reachableMachineId: string | null }) {
            const target = useMachineDaemonReadTarget({ serverId: address.serverId, machineId: targetMachineId });
            return React.createElement('session-resources-target', { target, reachableMachineId });
        }
        const view = await renderScreen(React.createElement(OpenSession), { wrapper });
        try {
            expect(reads()).toEqual([]);
            await vi.waitFor(() => expect(view.findByType('session-resources-target').props).toMatchObject({
                reachableMachineId: coldMachine ? null : machineId,
                target: { key: { machineId, expectedAccountId: 'owner' }, credentialResolution: 'bound', offline: false, enabled: !coldMachine },
            }), { timeout: 5000 });
            const pressResources = async () => {
                const button = view.findHostByTestId('session-action-rail:resources');
                if (!button) throw new Error('Expected the pinned Session Resources rail button');
                await act(async () => { void button.props.onPress(); });
            };
            await pressResources();
            await vi.waitFor(() => {
                expect(view.findAllByType(SessionResourcesView).map(pane => pane.props)).toContainEqual(
                    expect.objectContaining({ machineId, sessionId: session.id, active: true }));
                expect(view.findByType(SessionResourcesBody).props).toMatchObject({ active: true, binding: { accountId: 'owner' } });
            }, { timeout: 5000 });
            await vi.waitFor(() => expect(reads()[0]).toMatchObject({ params: { serverId: serverIdentityId, machineId, ...selector } }), { timeout: 5000 });
            const parked = () => reads().find(call => typeof call.params === 'object' && call.params !== null
                && 'cursor' in call.params && call.params.cursor === reply.cursor);
            await vi.waitFor(() => expect(parked()).toBeDefined(), { timeout: 5000 });
            expect(view.findByType(SessionResourcesBody).props.detail).toEqual(reply.answer);
            await pressResources();
            await vi.waitFor(() => expect(home.cancellations).toContain(parked()?.requestId));
        } finally {
            await view.unmount();
            scopedMachineProcessesStore.reset();
            apiSocket.disconnect();
        }
    }, { serverIdentityId, encrypted: { credentials: dataKeyCredentials, cipher } });
});

it('lets all parked machine watches follow the remote reply and caller cancellation beyond the former client deadline', async () => {
    await withMachineHome(async home => {
        home.setAnswer(async call => { await call.reply(vitals()); });
        const key = { serverId: home.serverId, machineId: 'shared-machine', expectedAccountId: 'owner' };
        // Warm the real connection before advancing the clock across the old operation cutoff.
        expect(await fetchMachineVitalsViaMachineRpc({ ...key, view: 'summary' })).toMatchObject({ ok: true });
        home.calls.length = 0;
        home.setAnswer(async () => {});
        let controller = new AbortController();
        const watches = [
            () => watchMachineVitalsViaMachineRpc({ ...key, view: 'summary', signal: controller.signal }),
            () => watchMachineProcessesViaMachineRpc({ ...key, accountId: 'owner', scope: 'happier', view: 'tree', signal: controller.signal }),
            () => watchMachineGuardViaMachineRpc({ ...key, signal: controller.signal }),
            () => watchMachineGuardActivityViaMachineRpc({ ...key, range: '7d', filter: 'all', signal: controller.signal }),
            () => watchMachineStorageViaMachineRpc({ ...key, signal: controller.signal }),
            () => watchLocalServiceInventorySnapshotViaMachineRpc({ ...key, accountId: 'owner', signal: controller.signal }),
            () => watchWorkspaceSyncStatuses({ serverId: home.serverId, controllerMachineId: key.machineId, signal: controller.signal })
                .then(value => ({ ok: true, value }), error => ({ ok: false, reason: 'request_failed', errorCode: readRpcErrorCode(error) })),
        ];
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            const settled: unknown[] = [];
            const pending = watches.map(watch => watch().then(result => { settled.push(result); return result; }));
            await vi.waitFor(() => expect(home.calls).toHaveLength(watches.length));
            // A delayed reply is still valid after the daemon's 25 s park and the former 10 s margin.
            await vi.advanceTimersByTimeAsync(36_000);
            expect(settled).toEqual([]);
            expect(home.calls).toHaveLength(watches.length);
            expect(home.cancellations).toEqual([]);
            for (const call of home.calls) await call.reply(call.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH
                ? { protocolVersion: 1, changed: false } : { changed: false });
            expect(await Promise.all(pending)).toEqual([
                { ok: true, value: { changed: false } },
                { ok: true, value: { changed: false } },
                { ok: true, value: { changed: false } },
                { ok: true, value: { changed: false } },
                { ok: true, value: { changed: false } },
                { ok: true, changed: false },
                { ok: true, value: { changed: false } },
            ]);
            const cancelled = watches.map(watch => watch());
            await vi.waitFor(() => expect(home.calls).toHaveLength(watches.length * 2));
            controller.abort();
            const cancellationResults = await Promise.all(cancelled);
            expect(cancellationResults).toMatchObject(watches.map(() => ({ ok: false, reason: 'request_failed' })));
            expect(cancellationResults[0]).toMatchObject({ errorCode: 'MACHINE_RPC_ABORTED' });
            await vi.waitFor(() => expect(home.cancellations).toHaveLength(watches.length));
            await vi.advanceTimersByTimeAsync(36_000);
            expect(home.calls).toHaveLength(watches.length * 2);
            // Engine.IO captured real timers before the fake clock started. Its
            // next real ping has not fired, although Date advanced 72 seconds.
            // Deliver that real protocol heartbeat before reusing the connection.
            await Promise.all([...home.socketServer.sockets.sockets.values()].map(socket => new Promise<void>(resolve => {
                const onPacket = (packet: { type: string }) => {
                    if (packet.type !== 'pong') return;
                    socket.conn.off('packet', onPacket);
                    resolve();
                };
                socket.conn.on('packet', onPacket);
                socket.conn.sendPacket('ping');
            })));
            controller = new AbortController();
            const disconnected = watches.map(watch => watch());
            await vi.waitFor(() => expect(home.calls).toHaveLength(watches.length * 3));
            for (const socket of home.socketServer.sockets.sockets.values()) socket.disconnect(true);
            const disconnectResults = await Promise.all(disconnected);
            expect(disconnectResults).toMatchObject(watches.map(() => ({ ok: false, reason: 'request_failed' })));
            expect(disconnectResults[0]).toMatchObject({ errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE });
            await vi.advanceTimersByTimeAsync(36_000);
            expect(home.calls).toHaveLength(watches.length * 3);
        } finally { controller.abort(); vi.useRealTimers(); }
    });
});

it('retires an engine-closed namespace dial and dispatches Vitals through the same scoped pool after network recovery', async () => {
    await withMachineHome(async home => {
        let snapshot = vitals();
        home.setAnswer(async call => { await call.reply(snapshot); });
        const request = { serverId: home.serverId, accountId: 'owner', machineId: 'shared-machine',
            method: RPC_METHODS.MACHINES_VITALS_GET, payload: { machineId: 'shared-machine', view: 'overview' },
            preferScoped: true, timeoutMs: 4_000 } as const;
        expect(MachineVitalsSnapshotV1Schema.parse(await machineRpcWithServerScope(request))).toEqual(snapshot);
        const token = homes.findByServerUrl(home.serverUrl)?.token;
        if (!token) throw new Error('Missing synthetic Home credential');
        const retained = await serverScopedRpcSocketPool.acquire({ serverUrl: home.serverUrl, token, timeoutMs: 4_000 });
        try {
            const disconnected = createDeferred<void>();
            const onDisconnect = () => { retained.off('disconnect', onDisconnect); disconnected.resolve(); };
            retained.on('disconnect', onDisconnect);
            for (const socket of home.socketServer.sockets.sockets.values()) socket.conn.close();
            await disconnected.promise;
            const interrupted = createDeferred<void>();
            let interrupt = true;
            home.socketServer.use((socket, next) => {
                if (!interrupt) { next(); return; }
                interrupt = false;
                // Engine.IO has opened, but the namespace has not connected yet.
                socket.conn.close();
                interrupted.resolve();
            });
            const failed = machineRpcWithServerScope({ ...request, timeoutMs: 1_000 }).catch((error: unknown) => error);
            await interrupted.promise;
            const error = await failed;
            expect(error).toMatchObject({ rpcErrorCode: 'MACHINE_RPC_UNREACHABLE' });
            expect(readRpcRequestDisposition(error)).toBe('notSent');
            expect(home.calls).toHaveLength(1);

            snapshot = vitals(snapshot.sample!.sampledAt + 2_000);
            expect(await fetchMachineVitalsViaMachineRpc({ serverId: home.serverId, expectedAccountId: 'owner',
                machineId: 'shared-machine', view: 'overview' })).toEqual({ ok: true, value: snapshot });
            expect(retained.connected).toBe(true);
            expect(home.calls).toHaveLength(2);
        } finally { retained.disconnect(); }
    });
});

function ResourceProbe({ serverId, overview, expectedAccountId }: { serverId: string; overview: boolean; expectedAccountId?: string }) {
    const key = { serverId, machineId: 'shared-machine', expectedAccountId };
    useMachineResourceLiveDemand([key], { detail: 'summary', enabled: !overview });
    const details = useMachineVitalsOverview({ ...key, range: '1h', enabled: overview });
    const summary = useMachineResourceSummary(key);
    const target = useMachineDaemonReadTarget(key);
    const targets = useMachineDaemonReadTargets({ serverId, machineIds: [key.machineId] });
    return React.createElement('ResourceProbe', { details, summary, target, targets });
}

function destination(serverId: string, visible: boolean, focused = visible, overview = true, expectedAccountId?: string) {
    return React.createElement(DestinationInstanceHost, {
        tabId: 'retained-machines', ref: { kind: 'settings', params: {} }, pathname: '/settings', visible, focused,
        children: React.createElement(ResourceProbe, { serverId, overview, expectedAccountId }),
    });
}

it('presents enrollment recovery before a Run, even with retained Vitals, and clears it on recovery', async () => {
    await withMachineHome(async home => {
        const snapshot = vitals();
        const watch = createDeferred<MachineCall>();
        let recovered = false;
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.MACHINES_VITALS_GET) await call.reply(snapshot);
            if (call.method === RPC_METHODS.DAEMON_VITALS_WATCH && !recovered) watch.resolve(call);
            if (call.method === RPC_METHODS.MACHINES_VITALS_HISTORY_GET) await call.reply({
                range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 },
            });
        });
        const screen = await renderScreen(destination(home.serverId, true));
        const probe = () => screen.findByType('ResourceProbe').props;
        try {
            const activeWatch = await watch.promise;
            expect(probe().summary).toMatchObject({ kind: 'reporting' });
            const recovery = { kind: 'needs_recovery', reason: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED,
                step: 'keep_encryption_keys_and_reconnect' };
            await act(async () => {
                activeWatch.refuse(ACCOUNT_MODE_DOWNGRADE_UNVERIFIED);
                await vi.waitFor(() => expect(probe().details.failure).toMatchObject({ recovery }));
            });
            expect(probe().details.snapshot).toEqual(snapshot);
            expect(probe().summary).toEqual(recovery);
            recovered = true;
            await act(async () => {
                clearMachineRequestReachabilityForMachine({ serverId: home.serverId, accountId: 'owner' }, 'shared-machine');
                await vi.waitFor(() => expect(probe().summary).toMatchObject({ kind: 'reporting' }));
            });
            expect(probe().details.failure).toBeUndefined();
        } finally { await screen.unmount(); }
    });
});

it('keeps pending Vitals admission through unchanged mounted destination renders and dispatches its original read', async () => {
    await withMachineHome(async home => {
        const rowStarted = createDeferred<void>();
        const releaseRow = createDeferred<void>();
        const snapshot = vitals();
        homes.answer(home.serverId, '/v1/machines/shared-machine', { select: () => {
            rowStarted.resolve();
            return { body: { machine: createPlainMachineRowFixture({ id: 'shared-machine', accountId: 'owner' }) },
                respondAfter: releaseRow.promise };
        } });
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.MACHINES_VITALS_GET) await call.reply(snapshot);
            if (call.method === RPC_METHODS.MACHINES_VITALS_HISTORY_GET) await call.reply({
                range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 },
            });
        });
        const screen = await renderScreen(destination(home.serverId, true));
        try {
            await rowStarted.promise;
            for (let render = 0; render < 20; render += 1) await screen.update(destination(home.serverId, true));
            expect(home.calls).toEqual([]);
            expect(home.cancellations).toEqual([]);
            await act(async () => {
                releaseRow.resolve();
                await waitForHomeGovernance(() => expect(machineResourceStore.getState({ serverId: home.serverId,
                    expectedAccountId: 'owner', machineId: 'shared-machine', view: 'overview' })).toMatchObject({ status: 'ready', snapshot }));
            });
            expect(home.calls.filter(call => call.method === RPC_METHODS.MACHINES_VITALS_GET)).toHaveLength(1);
            expect(home.cancellations).toEqual([]);
        } finally {
            releaseRow.resolve();
            await screen.unmount();
        }
    });
});

function OtherResourcesProbe({ serverId }: { serverId: string }) {
    const key = { serverId, machineId: 'shared-machine' };
    const storage = useMachineStorageSummary(key);
    const processes = useMachineProcesses({ ...key, scope: 'happier', view: 'tree' });
    const guard = useMachineGuardView(key);
    const activity = useMachineGuardActivity({ ...key, range: 'today', filter: 'all' });
    const fleetActivity = useMachinesGuardActivity({ serverId, machineIds: [key.machineId], range: 'today', filter: 'all' });
    return React.createElement('OtherResourcesProbe', { storage, processes, guard, activity, fleetActivity });
}

afterEach(async () => {
    resetLocalServiceInventoryStoreForTests();
    machineResourceStore.reset();
    machineStorageStore.reset(); machineProcessesStore.reset(); machineGuardStore.reset();
    await serverScopedRpcSocketPool.stopAll();
    resetScopedMachineTransportCacheForTests();
    storage.setState(beforeState);
    await homes.reset();
});

it('retains supported Vitals through unavailable transport and recovers on Retry without a daemon version change', async () => {
    await withMachineHome(async home => {
        const input = { machineId: 'shared-machine', serverId: home.serverId, expectedAccountId: 'owner', view: 'overview' as const };
        const initial = vitals();
        const fresh = { ...initial.sample!, sampledAt: initial.sample!.sampledAt + 2000 };
        let recovering = false;
        let recoveredWatch: MachineCall | undefined;
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.MACHINES_VITALS_GET) await call.reply(initial);
            if (call.method === RPC_METHODS.DAEMON_VITALS_WATCH) {
                if (recovering) recoveredWatch = call;
                else call.refuse(RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
            }
        });
        const release = machineResourceStore.demand(input);
        try {
            await vi.waitFor(() => expect(['error', 'not_reported']).toContain(machineResourceStore.getState(input).status));
            expect(machineResourceStore.getState(input)).toMatchObject({ status: 'error', snapshot: initial,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
            recovering = true;
            await machineResourceStore.retry(input);
            expect(machineResourceStore.getState(input).status).toBe('ready');
            await vi.waitFor(() => expect(recoveredWatch).toBeDefined());
            await recoveredWatch!.reply({ changed: true, samples: [fresh] });
            await vi.waitFor(() => expect(machineResourceStore.getState(input).snapshot?.sample?.sampledAt).toBe(fresh.sampledAt));
            expect(machineResourceStore.getState(input).status).toBe('ready');
        } finally { release(); }
    });
});

it('reads Vitals once from Overview Retry when the Home reports an online Machine it cannot reach', async () => {
    await withMachineHome(async home => {
        const machineId = 'shared-machine';
        const input = { serverId: home.serverId, expectedAccountId: 'owner', machineId, view: 'overview' as const };
        const machine = createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), storageMode: 'plain' });
        const { sync } = await import('@/sync/sync');
        const reads = () => home.calls.filter(call => call.method === RPC_METHODS.MACHINES_VITALS_GET);
        const watches = () => home.calls.filter(call => call.method === RPC_METHODS.DAEMON_VITALS_WATCH);
        const first = vitals();
        const fresh = { ...first, sample: { ...first.sample!, sampledAt: first.sample!.sampledAt + 2_000 } };
        let current = first;
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.MACHINES_VITALS_GET) await call.reply(current);
            else if (call.method === RPC_METHODS.MACHINES_VITALS_HISTORY_GET) await call.reply({
                range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 },
            });
        });

        let pageStatus: ReturnType<typeof useMachinePageStatus>;
        function Overview() {
            const online = useMachinePageOnline();
            pageStatus = useMachinePageStatus();
            const managedEnrolled = useManagedEnrolledMachine({ enrolledMachineId: machineId, serverId: home.serverId });
            return React.createElement(MachinePageStateContext.Provider, { value: {
                target: { machineId, requestedServerId: home.serverId, serverId: home.serverId, activeServerId: home.serverId,
                    machine, machineName: 'Test Machine', machineSentenceName: 'Test Machine', isServerSwitching: false,
                    isHydratingMachine: false, switchReady: true },
                managedEnrolled, refreshKey: 0,
                reload: () => sync.refreshMachines({ serverId: home.serverId, machineId }),
            } }, React.createElement(MachineOverview, { serverId: home.serverId, machineId, machineName: 'Test Machine',
                online, params: { id: 'overview' }, setParams: () => {} }));
        }
        const screen = await renderScreen(React.createElement(AuthProvider,
            { initialCredentials: { token: createAccountTokenForTests('owner', { currentAccount: true }) } },
            React.createElement(ModalProvider, null, React.createElement(MachineWorkingCountsProvider, null,
                React.createElement(MachinePagePresenceProvider, { serverId: home.serverId, machineId },
                    React.createElement(ItemList, null, React.createElement(Overview)))))));
        try {
            await vi.waitFor(() => {
                expect(screen.findByTestId('machine-vitals-live')).not.toBeNull();
                expect(watches()).toHaveLength(1);
            });
            await act(async () => { watches()[0]!.refuse('target_unavailable'); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-vitals-offline-retry')).not.toBeNull());
            expect(pageStatus!).toMatchObject({ reachability: 'unreachable', presenceOnline: true });
            const beforeRetry = reads().length;
            current = fresh;
            await screen.pressByTestIdAsync('machine-vitals-offline-retry');
            await vi.waitFor(() => expect(reads().length).toBeGreaterThan(beforeRetry));
            await vi.waitFor(() => expect(screen.findByTestId('machine-vitals-live')).not.toBeNull());
            expect(screen.findByTestId('machine-vitals-offline')).toBeNull();
            await vi.waitFor(() => expect(watches().length).toBeGreaterThan(1));
            const next = { ...fresh.sample!, sampledAt: fresh.sample!.sampledAt + 2_000 };
            await act(async () => { await watches().at(-1)!.reply({ changed: true, samples: [next] }); });
            await vi.waitFor(() => expect(machineResourceStore.getState(input).snapshot?.sample?.sampledAt).toBe(next.sampledAt));
            expect(reads()).toHaveLength(beforeRetry + 1);
        } finally { await screen.unmount(); }
    });
});

it.each(['snapshot', 'watch'] as const)('recovers a failed Vitals %s on authenticated Machine reconnect without navigation or daemon-state change', async failure => {
    await withMachineHome(async home => {
        const input = { machineId: 'shared-machine', serverId: home.serverId, expectedAccountId: 'owner', view: 'overview' as const };
        const initial = vitals();
        const fresh = vitals(initial.sample!.sampledAt + 2_000);
        let recovering = false;
        let recoveredWatch: MachineCall | undefined;
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.MACHINES_VITALS_GET) {
                if (!recovering && failure === 'snapshot') call.refuse(RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
                else await call.reply(recovering ? fresh : initial);
            }
            if (call.method === RPC_METHODS.DAEMON_VITALS_WATCH) {
                if (recovering) recoveredWatch = call;
                else call.refuse(RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
            }
        });
        const release = machineResourceStore.demand(input);
        try {
            await vi.waitFor(() => expect(machineResourceStore.getState(input)).toMatchObject({
                status: 'error', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
            }));
            const held = machineResourceStore.getState(input);
            expect(held.snapshot).toEqual(failure === 'snapshot' ? null : initial);
            recovering = true;
            // The existing reconnect producer is the boundary; scope matching and read/watch recovery stay real.
            clearMachineRequestReachabilityForMachine({ serverId: home.serverId, accountId: 'other-account' }, input.machineId);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(machineResourceStore.getState(input)).toBe(held);
            clearMachineRequestReachabilityForMachine({ serverId: home.serverId, accountId: 'owner' }, input.machineId);
            await vi.waitFor(() => expect(machineResourceStore.getState(input)).toMatchObject({ status: 'ready', snapshot: fresh }));
            await vi.waitFor(() => expect(recoveredWatch).toBeDefined());
            const next = { ...fresh.sample!, sampledAt: fresh.sample!.sampledAt + 2_000 };
            await recoveredWatch!.reply({ changed: true, samples: [next] });
            await vi.waitFor(() => expect(machineResourceStore.getState(input).snapshot?.sample?.sampledAt).toBe(next.sampledAt));
        } finally { release(); }
        const held = machineResourceStore.getState(input);
        clearMachineRequestReachabilityForMachine({ serverId: home.serverId, accountId: 'owner' }, input.machineId);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(machineResourceStore.getState(input)).toBe(held);
    });
});

it('cancels a parked inventory snapshot at last unsubscribe and loads again on new demand', async () => {
    await withMachineHome(async home => {
        const key = { machineId: 'shared-machine', serverId: home.serverId };
        const unsubscribe = subscribeLocalServiceInventoryStore(key, () => {});
        await vi.waitFor(() => expect(home.calls.some(call => call.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT)).toBe(true));
        const parked = home.calls.find(call => call.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT)!;
        unsubscribe();
        await vi.waitFor(() => expect(home.cancellations).toContain(parked.requestId));
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT) await call.reply({ protocolVersion: 1, snapshot: {
                v: 1, machineId: key.machineId, generatedAt: 1000, refreshState: 'idle', entries: [], diagnostics: [],
            } });
        });
        const stop = subscribeLocalServiceInventoryStore(key, () => {});
        try { await vi.waitFor(() => expect(getLocalServiceInventoryState(key).generatedAt).toBe(1000)); }
        finally { stop(); }
    });
});

it('releases a parked inventory read when its retained destination is hidden', async () => {
    await withMachineHome(async home => {
        function Probe() {
            useLocalServiceInventoryState({ machineId: 'shared-machine', serverId: home.serverId });
            return React.createElement('InventoryProbe');
        }
        const content = (visible: boolean) => React.createElement(DestinationInstanceHost, {
            tabId: 'retained-inventory', ref: { kind: 'settings', params: {} }, pathname: '/settings', visible, focused: visible,
            children: React.createElement(Probe),
        });
        const screen = await renderScreen(content(true));
        try {
            await vi.waitFor(() => expect(home.calls.some(call => call.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT)).toBe(true));
            const parked = home.calls.find(call => call.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT)!;
            await screen.update(content(false));
            await vi.waitFor(() => expect(home.cancellations).toContain(parked.requestId));
            await screen.update(content(true));
            await vi.waitFor(() => expect(home.calls.filter(call => call.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT)).toHaveLength(2));
        } finally { await screen.unmount(); }
    });
});

it('retires shared install-job discovery only after its last reader leaves and retries fresh', async () => {
    const { ensureMachineAgentInstallJobs } = await import('@/agents/machineAgents/installJobs/installJobStore');
    await withMachineHome(async home => {
        const target = { machineId: 'shared-machine', serverId: home.serverId, accountId: 'owner' };
        const firstController = new AbortController();
        const secondController = new AbortController();
        let firstState = 'pending';
        let secondState = 'pending';
        const first = ensureMachineAgentInstallJobs(target, { signal: firstController.signal }).then(() => { firstState = 'ready'; }, () => { firstState = 'cancelled'; });
        const second = ensureMachineAgentInstallJobs(target, { signal: secondController.signal }).then(() => { secondState = 'ready'; }, () => { secondState = 'cancelled'; });
        await vi.waitFor(() => expect(home.calls.some(call => call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST)).toBe(true));
        const parked = home.calls.find(call => call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST)!;
        expect(home.calls.filter(call => call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST)).toHaveLength(1);
        firstController.abort();
        await vi.waitFor(() => expect(firstState).toBe('cancelled'));
        expect(secondState).toBe('pending');
        expect(home.cancellations).not.toContain(parked.requestId);
        secondController.abort();
        await Promise.all([first, second]);
        await vi.waitFor(() => expect(home.cancellations).toContain(parked.requestId));
        home.setAnswer(async call => { if (call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST) await call.reply({ ok: true, jobs: [] }); });
        await ensureMachineAgentInstallJobs(target, { signal: new AbortController().signal });
        expect(home.calls.filter(call => call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST)).toHaveLength(2);
        expect(home.calls.some(call => call.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL)).toBe(false);
    });
});

it.each(['preview', 'publicPreview', 'diagnostics', 'simulator'] as const)('releases a parked %s snapshot when its effect signal retires', async family => {
    await withMachineHome(async home => {
        if (family === 'publicPreview') {
            const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
            primeServerFeaturesSnapshot({ serverId: home.serverId, snapshot: { status: 'ready',
                features: createRootLayoutFeaturesResponse({ features: { localServices: { publicPreview: { enabled: true } } } }),
            } });
        }
        const controller = new AbortController();
        const request = { machineId: 'shared-machine', serverId: home.serverId, signal: controller.signal };
        const call = family === 'preview'
            ? () => import('@/sync/domains/local/services/preview/machineRpc').then(module => module.fetchLocalServicePreviewSnapshotViaMachineRpc(request))
            : family === 'publicPreview'
                ? () => import('@/sync/domains/local/services/publicPreview/machineRpc').then(module => module.fetchLocalServicePublicPreviewStatusViaMachineRpc({ ...request, request: { machineId: request.machineId } }))
                : family === 'diagnostics'
                    ? () => import('@/sync/domains/browser/diagnostics/machineRpc').then(module => module.fetchBrowserDiagnosticsSnapshotViaMachineRpc(request))
                    : () => import('@/sync/domains/devices/simulator/machineRpc').then(module => module.fetchSimulatorPreviewSnapshotViaMachineRpc(request));
        const pending = call();
        await vi.waitFor(() => expect(home.calls).toHaveLength(1));
        controller.abort();
        await vi.waitFor(() => expect(home.cancellations).toContain(home.calls[0].requestId));
        expect(await pending).toMatchObject({ ok: false, reason: 'request_failed' });
    });
});

it('reports actual watch dispatch through the real scoped transport before its parked reply', async () => {
    await withMachineHome(async home => {
        const dispatched = createDeferred<void>();
        const issued = createDeferred<MachineCall>();
        home.setAnswer(async call => { issued.resolve(call); });
        let settled = false;
        const reply = watchMachineVitalsViaMachineRpc({ serverId: home.serverId, expectedAccountId: 'owner',
            machineId: 'shared-machine', view: 'overview', onDispatched: () => dispatched.resolve() });
        void reply.then(() => { settled = true; });
        await dispatched.promise;
        expect(settled).toBe(false);
        await (await issued.promise).reply({ changed: false });
        expect(await reply).toEqual({ ok: true, value: { changed: false } });
    });
});

it('preserves an HTTP Machine-row failure through the real RPC seam and recovers on the next read', async () => {
    await withMachineHome(async home => {
        homes.answer(home.serverId, '/v1/machines/shared-machine', { dispatchThenFail: true });
        const input = { serverId: home.serverId, accountId: 'owner', machineId: 'shared-machine',
            method: 'machines.vitals.get', payload: { machineId: 'shared-machine', view: 'summary' }, preferScoped: true } as const;
        await expect(machineRpcWithServerScope(input)).rejects.toThrow(/fetch failed|Failed to fetch/u);
        expect(home.calls).toHaveLength(0);
        homes.answer(home.serverId, '/v1/machines/shared-machine', { body: {
            machine: createPlainMachineRowFixture({ id: 'shared-machine', accountId: 'owner' }),
        } });
        const snapshot = vitals();
        home.setAnswer(async call => { await call.reply(snapshot); });
        expect(MachineVitalsSnapshotV1Schema.parse(await machineRpcWithServerScope(input))).toEqual(snapshot);
    });
});

it('suspends Storage, Processes, Guard and Activity through their retained destination and real Action doors', async () => {
    await withMachineHome(async home => {
        const storage = HappierStorageSummaryV1Schema.parse({ revision: 1, sizedAt: Date.now(), volumes: [], categories: [], suggestionsTop: [],
            pile: { count: 0, freesBytes: 0, droppedSinceLastView: [] }, trash: { count: 0, allocatedBytes: 0 }, wholeDisk: { enabled: false, scans: [] } });
        const processes = MachineProcessesAnswerV1Schema.parse({ v: 1, machineId: 'shared-machine', capturedAtMs: Date.now(), state: 'live',
            platform: 'linux', evidenceModel: 'fenced', owners: [], leftBehind: [],
            totals: { happier: { processCount: 0, memoryBytes: 0 }, leftBehind: { processCount: 0, memoryBytes: 0 } } });
        const activity = MachineGuardActivityListV1Schema.parse({ entries: [], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: Date.now() });
        // Demanded Guard and Activity views take their baseline and cursor from the watch (5859e39124f, 8416dee452e);
        // the watch that follows with a cursor stays parked.
        const baselines = new Set<MachineCall>();
        const baseline = async (call: MachineCall, answer: unknown) => {
            if ((call.params as { since?: number }).since !== undefined) return;
            baselines.add(call);
            await call.reply(answer);
        };
        const guard = MachineGuardViewV1Schema.parse(createMachineGuardViewFixture());
        home.setAnswer(async call => {
            if (call.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) await call.reply(storage);
            if (call.method === 'machines.processes.list') await call.reply(processes);
            if (call.method === 'machines.guard.get') await call.reply(guard);
            if (call.method === 'machines.guard.activity.list') await call.reply(activity);
            if (call.method === RPC_METHODS.DAEMON_GUARD_WATCH) await baseline(call, { changed: true, view: guard, since: 1 });
            if (call.method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH) await baseline(call, { changed: true, list: activity, since: 1 });
        });
        const parkedWatches = () => home.calls.filter(call => call.method.endsWith('.watch') && !baselines.has(call));
        const content = (visible: boolean) => React.createElement(DestinationInstanceHost, {
            tabId: 'retained-resources', ref: { kind: 'settings', params: {} }, pathname: '/settings', visible, focused: false,
            children: React.createElement(OtherResourcesProbe, { serverId: home.serverId }),
        });
        const screen = await renderScreen(content(true));
        const watchMethods = [RPC_METHODS.DAEMON_STORAGE_WATCH, RPC_METHODS.DAEMON_PROCESSES_WATCH,
            RPC_METHODS.DAEMON_GUARD_WATCH, RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH].sort();
        try {
            await act(async () => { await vi.waitFor(() => {
                const state = screen.findByType('OtherResourcesProbe').props;
                expect([state.storage.status, state.processes.status, state.guard.status, state.activity.status, state.fleetActivity[0].status])
                    .toEqual(['ready', 'ready', 'ready', 'ready', 'ready']);
                expect(parkedWatches().map(call => call.method).sort()).toEqual(watchMethods);
            }); });
            const watches = parkedWatches();
            await screen.update(content(false));
            await vi.waitFor(() => expect(watches.every(call => home.cancellations.includes(call.requestId))).toBe(true));
            const count = home.calls.length;
            await screen.update(content(false));
            expect(home.calls).toHaveLength(count);
            await screen.update(content(true));
            await act(async () => { await vi.waitFor(() => expect(parkedWatches()
                .map(call => call.method).sort()).toEqual([...watchMethods, ...watchMethods].sort())); });
        } finally { await screen.unmount(); }
    });
});

it.each([true, false])('releases retained destination demand when hidden and reacquires it when shown (overview=%s)', async overview => {
    await withMachineHome(async home => {
        home.setAnswer(async call => {
            if (call.method === 'machines.vitals.get') await call.reply(vitals());
            if (call.method === 'machines.vitals.history.get') await call.reply(MachineVitalsHistoryV1Schema.parse({
                range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 },
            }));
        });
        const screen = await renderScreen(destination(home.serverId, true, true, overview));
        const probe = () => screen.findByType('ResourceProbe').props;
        try {
            await act(async () => { await vi.waitFor(() => expect(home.calls.some(call => call.method === 'daemon.vitals.watch')).toBe(true)); });
            expect(probe().target.enabled).toBe(true);
            expect(probe().targets[0].enabled).toBe(true);
            const watch = home.calls.find(call => call.method === 'daemon.vitals.watch')!;
            await screen.update(destination(home.serverId, false, false, overview));
            expect(probe().target.enabled).toBe(false);
            expect(probe().targets[0].enabled).toBe(false);
            await vi.waitFor(() => expect(home.cancellations).toContain(watch.requestId));
            const count = home.calls.length;
            await screen.update(destination(home.serverId, false, false, overview));
            expect(home.calls).toHaveLength(count);
            // A visible second split pane still owns demand without keyboard focus.
            await screen.update(destination(home.serverId, true, false, overview));
            await act(async () => { await vi.waitFor(() => expect(home.calls.filter(call => call.method === 'daemon.vitals.watch')).toHaveLength(2)); });
            expect(probe().target.enabled).toBe(true);
            expect(probe().targets[0].enabled).toBe(true);
        } finally { await screen.unmount(); }
    });
});

it('accepts a Guard read after the generic UI response deadline through the real Action transport', async () => {
    await withMachineHome(async home => {
        const issued = createDeferred<MachineCall>();
        home.setAnswer(async call => { issued.resolve(call); });
        const pending = fetchMachineGuardViewViaAction({ serverId: home.serverId, machineId: 'shared-machine', expectedAccountId: 'owner' });
        const call = await issued.promise;
        expect(call.method).toBe('machines.guard.get');
        await new Promise(resolve => setTimeout(resolve, 31_000));
        const view = MachineGuardViewV1Schema.parse(createMachineGuardViewFixture());
        await call.reply(view);
        expect(await pending).toEqual({ ok: true, value: view });
    });
}, 60_000);

it('cancels an issued Guard read and rejects a late reply through the real UI Action transport', async () => {
    await withMachineHome(async home => {
        const issued = createDeferred<MachineCall>();
        home.setAnswer(async call => { issued.resolve(call); });
        const controller = new AbortController();
        const pending = fetchMachineGuardViewViaAction({ serverId: home.serverId, machineId: 'shared-machine', expectedAccountId: 'owner', signal: controller.signal });
        const call = await issued.promise;
        controller.abort();
        await call.reply(MachineGuardViewV1Schema.parse(createMachineGuardViewFixture()));
        expect(await pending).toEqual({ ok: false, reason: 'request_failed' });
        await vi.waitFor(() => expect(home.cancellations).toContain(call.requestId));
    });
});

it('does not disclose a Guard answer after its captured Account retires', async () => {
    await withMachineHome(async home => {
        const issued = createDeferred<MachineCall>();
        home.setAnswer(async call => { issued.resolve(call); });
        const pending = fetchMachineGuardViewViaAction({ serverId: home.serverId, machineId: 'shared-machine', expectedAccountId: 'owner' });
        const call = await issued.promise;
        await homes.switchAccount(home.serverId, 'next-owner', { currentAccount: true });
        await call.reply(MachineGuardViewV1Schema.parse(createMachineGuardViewFixture()));
        expect(await pending).toEqual({ ok: false, reason: 'request_failed', errorCode: 'action_account_scope_changed' });
    });
});

it('retires same-Home Account reads and never selects another Account’s retained Vitals', async () => {
    await withMachineHome(async home => {
        const first = vitals();
        let accountB = false;
        home.setAnswer(async call => {
            if (!accountB && call.method === 'machines.vitals.get') await call.reply(first);
            if (call.method === 'machines.vitals.history.get') await call.reply(MachineVitalsHistoryV1Schema.parse({
                range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 },
            }));
        });
        const screen = await renderScreen(destination(home.serverId, true));
        const dialog = await renderScreen(destination(home.serverId, true, true, true, 'owner'));
        const probe = () => screen.findByType('ResourceProbe').props;
        try {
            await act(async () => { await vi.waitFor(() => expect(probe().summary?.summary?.sampledAt).toBe(first.sample?.sampledAt)); });
            // The parked watch dispatches after transport preparation, which follows the first summary.
            const watch = await vi.waitFor(() => { const issued = home.calls.find(call => call.method === 'daemon.vitals.watch'); expect(issued).toBeDefined(); return issued!; });
            accountB = true;
            await act(async () => { await homes.switchAccount(home.serverId, 'next-owner', { currentAccount: true }); });
            await vi.waitFor(() => expect(home.cancellations).toContain(watch.requestId));
            expect(probe().summary?.summary ?? null).toBeNull();
            expect(probe().details.snapshot).toBeNull();
            expect(dialog.findByType('ResourceProbe').props.details.snapshot).toBeNull();
            expect(dialog.findByType('ResourceProbe').props.summary).toBeNull();
            await watch.reply({ changed: true, samples: [first.sample] });
            expect(probe().details.snapshot).toBeNull();
            await act(async () => { await vi.waitFor(() => expect(home.calls.filter(call => call.method === 'machines.vitals.get')).toHaveLength(2)); });
            const next = home.calls.filter(call => call.method === 'machines.vitals.get').at(-1)!;
            const second = vitals((first.sample?.sampledAt ?? 0) + 1);
            await act(async () => { await next.reply(second); });
            await act(async () => { await vi.waitFor(() => expect(probe().details.snapshot).toEqual(second)); });
            expect(probe().summary?.summary?.sampledAt).toBe(second.sample?.sampledAt);
            const count = home.calls.length;
            expect(await fetchMachineVitalsViaMachineRpc({ serverId: home.serverId, machineId: 'shared-machine', expectedAccountId: 'owner', view: 'summary' }))
                .toMatchObject({ ok: false, reason: 'request_failed' });
            expect(home.calls).toHaveLength(count);
        } finally { await screen.unmount(); await dialog.unmount(); }
        // The real Sync Account reset clears retained samples even when no surface is mounted.
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        getSyncSingleton().disconnectServer();
        for (const expectedAccountId of ['owner', 'next-owner']) {
            expect(machineResourceStore.getState({ serverId: home.serverId, machineId: 'shared-machine', expectedAccountId, view: 'overview' }).snapshot).toBeNull();
            expect(machineResourceStore.getHistory({ serverId: home.serverId, machineId: 'shared-machine', expectedAccountId, range: '1h' }).history).toBeNull();
        }
    });
});

it('reads a newly registered reachable machine through the Action and real Socket.IO route', async () => {
    await withMachineHome(async home => {
        const snapshot = MachineVitalsSnapshotV1Schema.parse({ state: 'reporting', sample: null,
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
        home.setAnswer(async call => { await call.reply(snapshot); });
        expect(await fetchMachineVitalsViaMachineRpc({ serverId: home.serverId, machineId: 'shared-machine', view: 'summary' }))
            .toEqual({ ok: true, value: snapshot });
        expect(home.calls.map(call => ({ method: call.method, input: MachineVitalsGetInputV1Schema.parse(call.params) })))
            .toEqual([{ method: 'machines.vitals.get', input: { serverId: home.serverId, machineId: 'shared-machine', view: 'summary' } }]);
    });
});
