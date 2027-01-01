import { randomUUID } from 'node:crypto';
import { ClusterAdapter, MessageType, type ClusterResponse } from 'socket.io-adapter';
import { io as connect } from 'socket.io-client';
import { expect, it, vi } from 'vitest';

import {
    MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1,
    MACHINE_POOL_PRESSURE_WATCH_EVENT_V1,
    machinePoolPressurePolicyKeyV1,
    type MachinePoolPressureReplyV1,
    type MachinePoolPressureWatchV1,
} from '@happier-dev/protocol/machines/pools/v1';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { createMachineSocketOwnershipRegistry } from '@/app/api/socket/machineSocketOwnershipRegistry';
import { getMachineSocketRoom } from '@/app/api/socketRooms';
import { observeMachinePoolPressure } from '@/app/machines/machineDaemonPresence';
import { registerMachinePoolPressurePresence } from '@/app/machines/machinePoolPressurePresence';
import { startRedisAdapterRecoveryCluster } from '@/testkit/redisAdapterRecoveryCluster';

it('keeps a room edge delivered before the matching remote full census finishes', async () => {
    const cluster = await startRedisAdapterRecoveryCluster();
    const [remote, host] = cluster.nodes;
    const address = { accountId: randomUUID(), machineId: randomUUID() };
    const room = getMachineSocketRoom(address.accountId, address.machineId);
    const policy = { poolId: randomUUID(), minimumFreeMemoryPercent: 20 };
    const makeOwners = ({ io, redis, port }: typeof host) => createMachineSocketOwnershipRegistry({
        io, redis, config: { enabled: true, instanceId: String(port) },
    });
    const hostOwners = makeOwners(host);
    const remoteOwners = makeOwners(remote);
    const hostPressure = registerMachinePoolPressurePresence(host.io, hostOwners.readOwner);
    registerMachinePoolPressurePresence(remote.io, remoteOwners.readOwner);
    const client = connect(`http://127.0.0.1:${host.port}`, {
        path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false,
    });
    const releases: (() => void)[] = [];
    let socketId: string | undefined;

    try {
        const joined = new Promise<string>(resolve => host.io.once('connection', socket => {
            // This transport harness supplies the post-handshake identity. The SQLite
            // socket case exercises the real Account and installation proof boundary.
            socket.data = { clientType: 'machine-scoped', userId: address.accountId, machineId: address.machineId,
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: 'pressure-fixture' };
            hostPressure.registerDaemon(socket, address, () => hostOwners.isOwner({ ...address, socketId: socket.id }));
            void Promise.resolve(socket.join(room)).then(() => resolve(socket.id));
        }));
        let reportFull = true;
        const watched = vi.fn((_policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
            if (reportFull) client.emit(MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, { ...policy, verdict: 'full' });
            ack(reportFull ? 'full' : null);
        });
        client.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, watched);
        client.connect();
        socketId = await joined;
        expect(await hostOwners.claimOwner({ ...address, socketId, owner: {} })).toEqual({ result: 'granted' });

        const observe = async (io: typeof host.io, onRoom?: (changedMachineId: string) => void) => {
            const result = await observeMachinePoolPressure({ io, ...address, machineIds: [address.machineId], policy, onRoom });
            releases.push(result.release);
            return result.fullMachineIds;
        };
        let localRoom!: (changedMachineId: string) => void;
        const hostRoom = new Promise<string>(resolve => { localRoom = resolve; });
        expect(await observe(host.io, localRoom)).toEqual(new Set([address.machineId]));
        const fullPolicies = { [machinePoolPressurePolicyKeyV1(policy)]: true };
        await expect.poll(() => host.io.sockets.sockets.get(socketId!)?.data.machinePoolFullPolicies).toEqual(fullPolicies);

        const adapter = remote.io.sockets.adapter;
        if (!(adapter instanceof ClusterAdapter)) throw new Error('Expected the Redis Streams ClusterAdapter');
        const receiver = adapter as unknown as { onResponse(response: ClusterResponse): void };
        const receive = receiver.onResponse.bind(receiver);
        let captured!: (response: ClusterResponse) => void;
        const delayed = new Promise<ClusterResponse>(resolve => { captured = resolve; });
        const heldResponse = vi.spyOn(receiver, 'onResponse').mockImplementation(response => {
            if (response.type === MessageType.FETCH_SOCKETS_RESPONSE) captured(response);
            else receive(response);
        });
        const freshRemoteObservation = observe(remote.io);
        const fullSnapshot = await delayed;
        if (fullSnapshot.type !== MessageType.FETCH_SOCKETS_RESPONSE) throw new Error('Expected the held socket census');
        expect(fullSnapshot.data.sockets).toContainEqual(expect.objectContaining({
            id: socketId, data: expect.objectContaining({ machinePoolFullPolicies: fullPolicies }),
        }));

        reportFull = false;
        client.emit(MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, { ...policy, verdict: 'room' });
        expect(await hostRoom).toBe(address.machineId);
        const delivered = new Promise<void>(resolve => remote.io.once('pressure-fixture:after-room', resolve));
        host.io.serverSideEmit('pressure-fixture:after-room');
        await delivered;

        heldResponse.mockRestore();
        receive(fullSnapshot);
        expect(await freshRemoteObservation).toEqual(new Set());
        expect(watched).toHaveBeenCalledTimes(1);
    } finally {
        vi.restoreAllMocks();
        for (const release of releases) release();
        if (socketId) await hostOwners.releaseOwner({ ...address, socketId });
        client.disconnect();
        await cluster.close();
    }
}, 60_000);
