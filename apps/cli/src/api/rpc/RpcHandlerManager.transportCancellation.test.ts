import { createServer } from 'node:http';

import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { callSocketRpc } from '@happier-dev/sync-client';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { expect, it, vi } from 'vitest';

import { RpcHandlerManager } from './RpcHandlerManager';

it.each([
    { scenario: 'rejects with its signal reason', errorKind: 'reason', lifetime: 'caller', outcome: 'SOCKET_RPC_ABORTED', cause: 'SOCKET_RPC_ABORTED', wireCode: 'SOCKET_RPC_ABORTED', cancelled: true },
    { scenario: 'rejects with a boundary AbortError', errorKind: 'boundary', lifetime: 'caller', outcome: 'SOCKET_RPC_ABORTED', cause: 'SOCKET_RPC_ABORTED', wireCode: 'SOCKET_RPC_ABORTED', cancelled: true },
    { scenario: 'fails independently after the cancel arrives', errorKind: 'coded', lifetime: 'caller', outcome: 'EACCES', cause: 'EACCES', cancelled: false },
    { scenario: 'rejects with an uncoded wrapper after the manager deadline', errorKind: 'uncoded', lifetime: 'deadline', outcome: 'unclassified_error', cause: null, cancelled: false },
    { scenario: 'fails with a coded error after the manager deadline', errorKind: 'coded', lifetime: 'deadline', outcome: 'EACCES', cause: 'EACCES', cancelled: false },
])('settles the issued socket request when the handler $scenario', async ({ errorKind, lifetime, outcome, cause, wireCode, cancelled }) => {
    const http = createServer();
    const relay = new Server(http);
    const logger = vi.fn();
    const manager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger });
    const entered = Promise.withResolvers<void>();
    manager.registerHandler('demo.wait', async (_input, context) => {
        if (!context) throw new Error('Missing handler context');
        await new Promise<void>(resolve => {
            context.signal.addEventListener('abort', () => resolve(), { once: true });
            entered.resolve();
        });
        if (errorKind === 'coded') throw Object.assign(new Error('private-failure-detail'), { code: 'EACCES' });
        if (errorKind === 'uncoded') throw new Error('Wrapper dropped the original cause');
        if (errorKind === 'boundary') throw new DOMException('Boundary aborted', 'AbortError');
        context.signal.throwIfAborted();
    });

    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing relay address');
    const url = `http://127.0.0.1:${address.port}`;
    const options = { autoConnect: false, transports: ['websocket'], reconnection: false, forceNew: true };
    const daemon = io(url, { ...options, query: { role: 'daemon' } });
    const caller = io(url, options);
    // The test relay supplies only the network boundary. The receiver and caller own settlement and decoding.
    let daemonSocketId: string;
    relay.on('connection', socket => {
        if (socket.handshake.query.role === 'daemon') {
            daemonSocketId = socket.id;
            return;
        }
        socket.on(SOCKET_RPC_EVENTS.CALL, (packet: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
            const forwarded = lifetime === 'deadline' ? { ...packet, timeoutMs: 100 } : packet;
            relay.sockets.sockets.get(daemonSocketId)?.emit(SOCKET_RPC_EVENTS.REQUEST, forwarded, (result: unknown) => {
                ack({ ok: true, result });
            });
        });
        socket.on(SOCKET_RPC_EVENTS.CANCEL, packet => relay.to(daemonSocketId).emit(SOCKET_RPC_EVENTS.CANCEL, packet));
    });
    daemon.on(SOCKET_RPC_EVENTS.REQUEST, (packet: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
        void manager.handleRequest(packet, ack, 'authenticated_home_socket');
    });

    try {
        await Promise.all([daemon, caller].map(socket => new Promise<void>((resolve, reject) => {
            socket.once('connect', resolve);
            socket.once('connect_error', reject);
            socket.connect();
        })));
        manager.onSocketConnect(daemon);
        const abort = new AbortController();
        const result = callSocketRpc({ socket: caller, target: { kind: 'machine', id: 'machine' }, method: 'demo.wait',
            params: {}, content: { mode: 'plain' }, signal: abort.signal, timeoutMs: 2000, waitForResultOnCancel: true });
        await Promise.race([entered.promise, result]);
        if (lifetime === 'caller') abort.abort();

        const reply = await result;
        expect(reply).toMatchObject({ failureCause: { errorCode: cause } });
        if (wireCode) expect(reply).toHaveProperty('errorCode', wireCode);
        else expect(reply).not.toHaveProperty('errorCode');
        expect(logger).toHaveBeenCalledWith('[RPC] Request completed', expect.objectContaining({ outcomeCode: outcome, cancelled }));
        expect(JSON.stringify(logger.mock.calls)).not.toContain('private-failure-detail');
    } finally {
        caller.disconnect();
        daemon.disconnect();
        await relay.close();
    }
});
