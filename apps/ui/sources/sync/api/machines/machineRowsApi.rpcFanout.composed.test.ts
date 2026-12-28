import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { useMachinePresenceSummary } = await import('@/sync/domains/machines/reachability/useMachinePresenceSummary');
const { resolveSessionContinuationDaemonGeneration } = await import('@/components/sessions/agentPicker/resolveSessionAgentContinuationEligibility');
const { useSessionContinuationInspections } = await import('@/components/sessions/agentPicker/useSessionContinuationInspections');
const { recordCachedMachineRpcDirectRouteViable } = await import('@/sync/domains/transfers/runtime/transferRouteCache');
const { storage } = await import('@/sync/domains/state/storage');
const { useSession, useMachine } = await import('@/sync/store/hooks');
const { sync } = await import('@/sync/sync');

afterEach(async () => {
    standardCleanup();
    await serverScopedRpcSocketPool.stopAll();
    resetScopedMachineTransportCacheForTests();
    installDisconnectedServerSocketBoundary();
});

it('refreshes one continuation Action batch when the admitted Machine daemon restarts', async () => {
    const serverUrl = 'https://fanout.example.test';
    const serverIdentityId = 'srv_fanout';
    const inspect = vi.fn((input: unknown) => ({
        status: 'batch',
        inspections: (input as { selections: readonly unknown[] }).selections.map(() => ({
            status: 'answered',
            inspection: { type: 'available', protocolVersion: 1, sameSessionTransition: true },
        })),
    }));
    const action = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
        accountId: 'fanout-account', machineId: 'fanout-machine', actionId: SESSION_CONTINUATION_INSPECT_ACTION_ID_V1,
        tokenEpoch: 0, execute: inspect });
    let row = action.machine;
    const methods: string[] = [];
    const sockets: Parameters<typeof configureConnectedServerSocketBoundary>[0][] = [];
    let describeAvailable = true;
    installDisconnectedServerSocketBoundary(socket => {
        sockets.push(socket);
        configureConnectedServerSocketBoundary(socket);
        vi.spyOn(socket, 'timeout').mockReturnValue(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, packet) => {
            if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
            if (!packet || typeof packet !== 'object' || !('method' in packet) || typeof packet.method !== 'string') {
                throw new Error('Malformed Machine RPC');
            }
            const method = packet.method.slice(packet.method.indexOf(':') + 1);
            methods.push(method);
            return method === RPC_METHODS.CAPABILITIES_DESCRIBE && describeAvailable
                ? { ok: true, result: {} }
                : { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
        });
    });
    const batches: string[][] = [];
    let revision = 0;
    let pickerSession: ReturnType<typeof createSessionFixture> | undefined;
    const sessionHttp = createSessionMetadataHttpBoundary(() => pickerSession ? { [pickerSession.id]: pickerSession } : {});
    const sessionReads = createSessionReadBatchHttpBoundary(request => sessionHttp.handle(request.url) ?? undefined);
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, agentSwitching: { enabled: true } } } });
    const home = await serveAccountHomes({ homes: [{ key: 'resource', serverUrl, serverIdentityId,
        accountId: 'fanout-account', currentAccount: true }], route: async request => {
        if (request.path.startsWith('/v1/actions/') || request.path.startsWith(`/v1/machines/${row.id}`)) {
            return await action.handle(request.url, { method: request.method, headers: request.headers,
                ...(request.method === 'POST' ? { body: JSON.stringify(request.body) } : {}) }) ?? undefined;
        }
        if (request.path === '/v2/cursor') return Response.json({ cursor: revision, changesFloor: 0 });
        if (request.path === '/v2/changes') return Response.json({ changes: Number(request.url.searchParams.get('after')) < revision
            ? [{ cursor: revision, kind: 'machine', entityId: row.id, changedAt: revision, hint: null }] : [], nextCursor: revision });
        if (request.path === '/v1/machines') return Response.json([row]);
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features);
        if (request.path !== '/v1/machines/read-batch') return await sessionReads.handle(request)
            ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
        batches.push((request.body as { machineIds: string[] }).machineIds);
        return createMachineReadBatchResponseFixture(request.body, id => id === row.id ? row : null);
    } });
    try {
        const serverId = home.homes.resource!.id;
        storage.getState().applyMachines([createMachineFixture({ id: row.id, storageMode: 'plain',
            dataEncryptionKey: row.dataEncryptionKey, access: row.access })], false,
        { sourceServerId: serverId, sourceAccountId: 'fanout-account' });
        await home.restoreActiveConnection();
        await sync.awaitBootstrapForegroundAcquisition();
        await sync.refreshMachines();
        await sync.resumeSync('socket-reconnect');
        const activeSocket = sockets.at(-1)!;
        expect(activeSocket.listenersAny().length).toBeGreaterThan(0);
        batches.length = 0;
        methods.length = 0;
        const selections = Array.from({ length: 18 }, (_, index) => ({ v: 1 as const, agentId: `agent-${index}` }));
        const probeDescribe = (machineId: string) => machineRpcWithServerScope<unknown, Record<string, never>>({
            machineId,
            serverId,
            method: RPC_METHODS.CAPABILITIES_DESCRIBE,
            payload: {},
            timeoutMs: 2_500,
        }).then(() => 'reachable' as const, () => 'unavailable' as const);
        await expect(probeDescribe(row.id)).resolves.toBe('reachable');
        expect(methods).toEqual([RPC_METHODS.CAPABILITIES_DESCRIBE]);
        expect(batches).toEqual([]);
        describeAvailable = false;
        await expect(probeDescribe(row.id)).resolves.toBe('unavailable');
        expect(methods.filter(method => method === RPC_METHODS.CAPABILITIES_DESCRIBE)).toHaveLength(3);
        expect(batches).toEqual([]);
        describeAvailable = true;
        const runtimeState = { status: 'running', runtimeId: 'fanout-runtime-one', startedAt: 100, pid: 42 };
        storage.getState().applyMachines([createMachineFixture({ id: row.id, storageMode: 'plain',
            dataEncryptionKey: row.dataEncryptionKey, access: row.access, daemonState: runtimeState })], false,
        { sourceServerId: serverId, sourceAccountId: 'fanout-account' });

        const session = createSessionFixture({ id: 'fanout-session', serverId,
            metadata: { path: '/repo', host: 'test', machineId: row.id } });
        pickerSession = session;
        storage.getState().applySessions([session, ...Array.from({ length: 999 }, (_, index) => createSessionFixture({
            id: `unrelated-${index}`, serverId }))]);
        storage.getState().applyMachines(Array.from({ length: 136 }, (_, index) => createMachineFixture({
            id: `unrelated-machine-${index}`, storageMode: 'plain' })), false, { sourceServerId: serverId });
        recordCachedMachineRpcDirectRouteViable({ serverId, remoteMachineId: row.id });
        const hook = await renderHook(() => {
            const source = useSession(session.id, serverId);
            const machine = useMachine(row.id);
            const availability = useMachinePresenceSummary(serverId, source?.metadata?.machineId ?? null);
            const continuation = useSessionContinuationInspections({ sessionId: session.id, demanded: true,
                accountScope: { serverId, accountId: 'fanout-account' },
                machinePresence: 'online', machine: { machineId: row.id, serverId, connectionGeneration: 1,
                    daemonGeneration: resolveSessionContinuationDaemonGeneration(machine) }, targetSelections: selections });
            return { availability, inspection: continuation.read(selections[0]!), seq: source?.seq };
        });
        await vi.waitFor(() => expect(hook.getCurrent().inspection).toMatchObject({ status: 'answered' }));
        expect(inspect).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id, selections }, expect.anything());
        inspect.mockClear();
        methods.length = 0;
        batches.length = 0;
        await act(async () => storage.getState().applySessions([{ ...session, seq: session.seq + 1,
            updatedAt: session.updatedAt + 1 }]));
        expect(hook.getCurrent().seq).toBe(session.seq + 1);
        expect(methods).toEqual([]);
        expect(batches).toEqual([]);

        // The actual SDK catch-all delivers the record before its same-Machine
        // feed wake. Both mounted RPC consumers see the real daemon version.
        revision = 1;
        const daemonState = encodePlainMachineStoredContent({ ...runtimeState, startedAt: 200, pid: 43 });
        row = { ...row, daemonState, daemonStateVersion: (row.daemonStateVersion ?? 0) + 1 };
        const deliver = (body: unknown) => {
            const update = UpdateContainerSchema.parse({ id: `fanout-${revision}`, seq: revision, createdAt: revision, body });
            for (const listener of activeSocket.listenersAny()) listener('update', update);
        };
        for (let index = 0; index < 32; index++) {
            await act(async () => {
                storage.getState().setSocketStatus('connected');
                deliver({ t: 'update-machine', machineId: row.id,
                    daemonState: { value: encodePlainMachineStoredContent({ ...runtimeState,
                        contributionRegistryProjectionRevision: index }), version: index + 2 } });
            });
        }
        expect(storage.getState().machines[row.id]?.daemonStateVersion).toBe(33);
        expect(inspect).not.toHaveBeenCalled();
        row = { ...row, daemonStateVersion: 34 };
        await act(async () => deliver({ t: 'update-machine', machineId: row.id,
            daemonState: { value: daemonState, version: row.daemonStateVersion },
            keyBasis: { dataEncryptionKey: row.dataEncryptionKey, metadataVersion: row.metadataVersion,
                daemonStateVersion: row.daemonStateVersion } }));
        await vi.waitFor(() => expect(storage.getState().machines[row.id]).toMatchObject({
            daemonStateVersion: row.daemonStateVersion, daemonState: { startedAt: 200, pid: 43 },
        }));
        await act(async () => deliver({ t: 'account-change', changeKinds: ['machine'], entityIds: [row.id] }));
        await sync.resumeSync('changes-catch-up');
        await vi.waitFor(() => {
            expect(hook.getCurrent().availability.reachability).toBe('reachable');
            expect(hook.getCurrent().inspection.status).toBe('answered');
            expect(inspect).toHaveBeenCalledTimes(1);
        });
        expect(inspect).toHaveBeenCalledWith({ sessionId: session.id, selections }, expect.anything());
        expect(storage.getState().machines[row.id]?.daemonStateVersion).toBe(row.daemonStateVersion);
        await hook.unmount();
    } finally { await home.dispose(); }
});
