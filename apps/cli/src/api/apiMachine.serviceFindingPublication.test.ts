import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { expect, it } from 'vitest';
import { createManagedConnectionSupervisor, DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { SERVICE_DATABASE_FINDING_SOCKET_EVENT, type CapturedDatabaseFindingV1,
    type OpenServiceDatabaseFindingPublication } from '@happier-dev/database-protocol';
import { createHappierSocket } from '@happier-dev/sync-client';
import { ApiMachineClient } from './apiMachine';

it('reports a live borrowed Service finding through the replacement Home socket', async () => {
    const http = createServer();
    const home = new Server(http, { path: '/v1/updates/' });
    const commands: Array<{ connection: number; kind: string; id?: string }> = [];
    let connection = 0;
    home.on('connection', socket => {
        const generation = ++connection;
        socket.on(SERVICE_DATABASE_FINDING_SOCKET_EVENT, (command, acknowledge) => {
            commands.push({ connection: generation, kind: command.kind, ...(command.id && { id: command.id }) });
            if (command.kind === 'open') acknowledge({ kind: 'opened', id: `publication-${generation}` });
            else if (command.id === `publication-${generation}`) acknowledge({ kind: 'reported' });
            else acknowledge({ kind: 'rejected' });
        });
    });
    const client: ApiMachineClient = Object.assign(Object.create(ApiMachineClient.prototype), {
        socket: null, connectionStateListeners: new Set(),
    });
    const transports: ReturnType<typeof createHappierSocket>[] = [];
    const supervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY,
        probeReadiness: async () => ({ status: 'ready' }),
        createTransport: () => {
            const address = http.address();
            if (!address || typeof address === 'string') throw new Error('Missing loopback Home address');
            const transport = createHappierSocket({ endpoint: `http://127.0.0.1:${address.port}`,
                token: 'test-token', clientType: 'machine-scoped', machineId: 'test-machine' });
            Reflect.set(client, 'socket', transport.socket);
            transports.push(transport);
            return transport.transport;
        },
        onStateChange(state) {
            Reflect.set(client, 'currentConnectionState', state);
            const listeners: Set<(value: typeof state) => void> = Reflect.get(client, 'connectionStateListeners');
            for (const listener of listeners) listener(state);
        },
    });
    const service = new AbortController();
    try {
        await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
        await supervisor.start();
        await expect.poll(() => supervisor.getState().phase).toBe('online');
        // Home's authorization and finding content are outside this transport test.
        const request = { kind: 'open' } as OpenServiceDatabaseFindingPublication;
        const finding = { observation: { evidenceIdentity: 'finding-1' } } as CapturedDatabaseFindingV1;
        const report = await client.openServiceDatabaseFindingPublication(request, service.signal);
        expect(report).toBeDefined();
        await expect(report!(finding)).resolves.toEqual({ kind: 'reported' });

        const oldSocket = home.sockets.sockets.values().next().value;
        if (!oldSocket) throw new Error('Missing first Home socket');
        oldSocket.conn.close();
        await expect.poll(() => transports.length).toBe(2);
        await expect.poll(() => supervisor.getState().phase).toBe('online');
        await expect.poll(() => commands.filter(command => command.kind === 'open')).toEqual([
            { connection: 1, kind: 'open' }, { connection: 2, kind: 'open' },
        ]);
        await expect.poll(() => report!(finding)).toEqual({ kind: 'reported' });
        expect(commands.filter(command => command.kind === 'report')).toEqual([
            { connection: 1, kind: 'report', id: 'publication-1' },
            { connection: 2, kind: 'report', id: 'publication-2' },
        ]);
    } finally {
        service.abort();
        await supervisor.stop();
        await home.close();
    }
});
