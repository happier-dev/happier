import { createServer as createHttpServer } from 'node:http';
import { connect as connectTcp, createServer as createTcpServer, type AddressInfo, type Socket as TcpSocket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketServer } from 'socket.io';
import type { Socket } from 'socket.io-client';
import type { ManagedConnectionTransport } from '@happier-dev/connection-supervisor';

import axios from '@/api/client/credentialAxios';
import { ApiMachineClient } from '@/api/apiMachine';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { prepareDaemonHomeIrohTransport } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { getDirectHttpAgents } from '@/utils/proxy/agents';
import type { ClientToServerEvents, ServerToClientEvents } from '@/api/types';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ApiSessionClient } from './sessionClient';

/** A Home behind a network that can forget the connections of a computer that was paused. */
async function createHomeBehindNetwork(closeFeaturesConnection: boolean, serveMachineSocket = false) {
    let signedFeatureReads = 0;
    const home = createHttpServer({ keepAliveTimeout: 72_000 }, (request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/v1/features' && request.headers.authorization) signedFeatureReads += 1;
        if (closeFeaturesConnection && request.url?.startsWith('/v1/features')) {
            response.setHeader('connection', 'close');
        }
        response.end(request.url?.startsWith('/v1/features') ? JSON.stringify({ features: {}, capabilities: { session: {
            runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 1 }, publisherAuthority: { protocolVersion: 1 },
        } } }) : '{}');
    });
    const io = serveMachineSocket
        ? new SocketServer(home, { path: '/v1/updates', pingInterval: 150, pingTimeout: 1_000 })
        : undefined;
    io?.on('connection', socket => socket.onAny((_event, ...args: unknown[]) => {
        const acknowledge = args.at(-1);
        if (typeof acknowledge === 'function') acknowledge({ v: 1, result: 'success', version: 1, revision: 1 });
    }));
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const connections = new Set<{ guest: TcpSocket; home: TcpSocket; forgotten: boolean }>();
    const forgottenRequests: string[] = [];
    const network = createTcpServer({ allowHalfOpen: true }, guest => {
        const connection = { guest, home: connectTcp((home.address() as AddressInfo).port, '127.0.0.1'), forgotten: false };
        connections.add(connection);
        // The computer's own writes are taken, and nothing ever comes back: no data, no close, no reset.
        guest.on('data', data => {
            if (!connection.forgotten) {
                connection.home.write(data);
                return;
            }
            const path = /^GET ([^ ]+) HTTP\/1\.1\r\n/u.exec(data.toString('latin1'))?.[1];
            if (path) forgottenRequests.push(path);
        });
        connection.home.on('data', data => { if (!connection.forgotten) guest.write(data); });
        guest.on('close', () => { connections.delete(connection); connection.home.destroy(); });
        connection.home.on('close', () => { if (!connection.forgotten) guest.destroy(); });
        guest.on('error', () => {});
        connection.home.on('error', () => {});
    });
    await new Promise<void>(resolve => network.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${(network.address() as AddressInfo).port}`,
        forgottenRequests,
        signedFeatureReads: () => signedFeatureReads,
        lose: (how: 'the computer hears it' | 'the computer hears nothing') => {
            for (const connection of connections) {
                if (how === 'the computer hears it') connection.guest.destroy();
                else { connection.forgotten = true; connection.home.destroy(); }
            }
        },
        close: async () => {
            for (const connection of connections) { connection.guest.destroy(); connection.home.destroy(); }
            await Promise.all([
                new Promise(resolve => network.close(resolve)),
                io ? io.close() : new Promise(resolve => home.close(resolve)),
            ]);
        },
    };
}

/** Ensure both clients can select an idle socket from before the simulated pause. */
async function warmHomePools(url: string) {
    await (await fetch(`${url}/v1/features`)).json();
    await axios.get(`${url}/v1/auth/ping`, { headers: { Authorization: 'Bearer test-token' } });
    const agent = getDirectHttpAgents().httpAgent;
    const { hostname, port } = new URL(url);
    const poolKey = agent.getName({ host: hostname, port });
    await vi.waitFor(() => expect(agent.freeSockets[poolKey]?.length).toBeGreaterThan(0));
}

describe('a computer that comes back from a pause', () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

    it.each([
        { how: 'the computer hears it', closeFeaturesConnection: false },
        { how: 'the computer hears nothing', closeFeaturesConnection: false },
        { how: 'the computer hears nothing', closeFeaturesConnection: true },
    ] as const)('reconnects a Session when $how (Home closes features connections: $closeFeaturesConnection)', async ({ how, closeFeaturesConnection }) => {
        const network = await createHomeBehindNetwork(closeFeaturesConnection);
        cleanups.push(network.close);
        let connects = 0;
        let onDisconnected: Parameters<ManagedConnectionTransport['onDisconnected']>[0] | undefined;
        const activityHome = createSessionRuntimeActivityHomeStub({ machineId: 'machine-1' });
        const socket = createApiSessionSocketStub({
            connected: false,
            emitWithAck: (event, payload) => activityHome.answer(event, payload) ?? resolveApiSessionSocketDefaultAck(event, payload),
        });
        const client = new ApiSessionClient('test-token', createPlainSessionFixture({
            id: `paused-computer-${how.length}`, metadata: createTestMetadata({ machineId: 'machine-1' }),
        }), {
            transport: {
                serverId: 'paused-computer',
                serverUrl: network.url,
                createSessionSocketTransport: () => ({
                    // The canonical testkit stands in for Socket.IO; every HTTP request is real.
                    socket: socket as unknown as Socket<ServerToClientEvents, ClientToServerEvents>,
                    transport: {
                        connect: async () => { connects += 1; socket.connected = true; },
                        disconnect: async () => { socket.connected = false; },
                        destroy: async () => {},
                        isConnected: () => socket.connected,
                        onConnected: () => () => {},
                        onDisconnected: listener => { onDisconnected = listener; return () => { onDisconnected = undefined; }; },
                        onError: () => () => {},
                    },
                }),
            },
            metadataAuthority: { kind: 'owner', credentials: { token: 'test-token', encryption: null } },
            durableMutationDeliveryInitiallyActive: false,
        });
        cleanups.unshift(() => client.close());
        await vi.waitFor(() => expect(connects).toBe(1), { timeout: 20_000 });
        await vi.waitFor(() => expect(network.signedFeatureReads()).toBe(1));
        await warmHomePools(network.url);

        network.lose(how);
        socket.connected = false;
        onDisconnected?.({ reason: 'ping timeout' });

        await vi.waitFor(() => expect(connects, `Requests on discarded connections: ${JSON.stringify(network.forgottenRequests)}`).toBe(2), { timeout: 15_000, interval: 100 });
        await vi.waitFor(() => expect(network.signedFeatureReads()).toBe(2));
        expect(network.forgottenRequests).toEqual([]);
    }, 60_000);

    it('reconnects the daemon Machine after a silent loss on a real WebSocket', async () => {
        const network = await createHomeBehindNetwork(false, true);
        cleanups.push(network.close);
        await runWithServerHttpBaseUrl(network.url, async () => {
            const token = 'test-token';
            const home = await prepareDaemonHomeIrohTransport({ runtime: null, profile: { serverUrl: network.url }, token });
            cleanups.unshift(() => home.release());
            const client = new ApiMachineClient(token, {
                id: 'machine-1', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            }, {
                runtimeId: 'runtime', cliVersion: '0.0.0-test', publicReleaseChannel: 'dev', startupSource: 'manual', serviceManaged: false,
            });
            cleanups.unshift(() => client.shutdown());
            let connects = 0;
            client.connect({
                prepareServerTransportForReconnect: () => home.reacquire(),
                onConnect: () => { connects += 1; },
            });
            await vi.waitFor(() => expect(connects).toBe(1), { timeout: 15_000 });
            await warmHomePools(network.url);
            network.lose('the computer hears nothing');

            await vi.waitFor(() => expect(connects, `Requests on discarded connections: ${JSON.stringify(network.forgottenRequests)}`)
                .toBe(2), { timeout: 15_000, interval: 100 });
            expect(network.forgottenRequests).toEqual([]);
        });
    }, 60_000);
});
