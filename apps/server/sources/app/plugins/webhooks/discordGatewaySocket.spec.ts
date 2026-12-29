import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { expect, it } from 'vitest';

import { openServerPluginWebSocket as openDiscordGatewaySocket } from '@/app/net/openServerPluginWebSocket';

it('ends a pending receive and closes the native socket on worker shutdown', async () => {
    const server = createServer();
    const peer = new Server(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test listener');
    const disconnected = new Promise<void>((resolve) => peer.engine.once('connection', (connection) => {
        connection.once('close', () => resolve());
    }));
    const controller = new AbortController();
    try {
        const connection = await openDiscordGatewaySocket({
            url: `ws://127.0.0.1:${address.port}/socket.io/?EIO=4&transport=websocket`,
        }, { signal: controller.signal });
        await expect(connection.receive({ signal: controller.signal })).resolves.toMatchObject({
            kind: 'text', text: expect.stringContaining('"sid"'),
        });
        const pending = connection.receive({ signal: controller.signal });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        await connection.dispose();
        await expect(connection.closed).resolves.toMatchObject({ kind: 'aborted' });
        await disconnected;
    } finally {
        controller.abort();
        await peer.close();
    }
});

it.each(['opening', 'established'] as const)('ends an unresponsive %s native connection on worker shutdown', async (phase) => {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test listener');
    const upgraded = once(server, 'upgrade');
    const disconnected = upgraded.then(([, socket]) => once(socket, 'end'));
    server.on('upgrade', (request, socket) => {
        socket.on('end', () => socket.end());
        socket.resume();
        if (phase === 'established') {
            const accept = createHash('sha1')
                .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
            socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        }
    });
    const controller = new AbortController();
    try {
        const opening = openDiscordGatewaySocket({ url: `ws://127.0.0.1:${address.port}/` }, { signal: controller.signal });
        if (phase === 'opening') {
            await Promise.race([upgraded, opening]);
            controller.abort();
            await expect(opening).rejects.toBeInstanceOf(Error);
        } else {
            const connection = await opening;
            controller.abort();
            await connection.dispose();
            await expect(connection.closed).resolves.toMatchObject({ kind: 'aborted' });
        }
        await disconnected;
    } finally {
        controller.abort();
        server.close();
    }
});
