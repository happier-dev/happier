import { describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import {
    bindApiSessionSocketMock,
    bindApiSessionSocketPairMock,
    bindApiSessionSocketSequenceMock,
    createApiSessionSocketStub,
    respondToExactMachineSessionSpawnRpc,
} from './apiSessionSocketHarness';

describe('apiSessionSocketHarness', () => {
    it.each([
        RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE,
        RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
    ])('answers %s with the current prepared-directory contract', method => {
        const callback = vi.fn();
        expect(respondToExactMachineSessionSpawnRpc({
            event: SOCKET_RPC_EVENTS.CALL,
            args: [{ method: `test-machine:${method}`, params: { directory: { kind: 'path', path: '/project' } } }, callback],
            machineId: 'test-machine', sessionId: 'test-session',
        })).toBe(true);
        expect(callback).toHaveBeenCalledWith({ ok: true, result: {
            ok: true, directory: '/project', directoryKind: 'path', directoryCreationRequired: false, checkout: null,
        } });
    });

    it('triggers connect listeners and runs onConnect hooks', () => {
        const onConnect = vi.fn();
        const socket = createApiSessionSocketStub({ onConnect });
        const handler = vi.fn();

        socket.on('connect', handler);
        socket.connect();

        expect(socket.connected).toBe(true);
        expect(onConnect).toHaveBeenCalledWith(socket);
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('routes custom emit behavior through the socket stub', () => {
        const emit = vi.fn((_event: string, args: unknown[]) => {
            const [, callback] = args;
            if (typeof callback === 'function') {
                callback({ ok: true });
            }
            return 'custom-result';
        });
        const socket = createApiSessionSocketStub({ emit });
        const callback = vi.fn();

        const result = socket.emit('message', { id: 'm1' }, callback);

        expect(result).toBe('custom-result');
        expect(emit).toHaveBeenCalledWith('message', [{ id: 'm1' }, callback], socket);
        expect(callback).toHaveBeenCalledWith({ ok: true });
    });

    it('can emit a disconnect event when the stub disconnects', () => {
        const socket = createApiSessionSocketStub({ disconnectReason: 'io client disconnect' });
        const handler = vi.fn();

        socket.on('disconnect', handler);
        socket.disconnect();

        expect(socket.connected).toBe(false);
        expect(handler).toHaveBeenCalledWith('io client disconnect');
    });

    it('can emit a disconnect event when the stub closes', () => {
        const socket = createApiSessionSocketStub({ disconnectReason: 'transport closed' });
        const handler = vi.fn();

        socket.on('disconnect', handler);
        socket.close();

        expect(socket.connected).toBe(false);
        expect(handler).toHaveBeenCalledWith('transport closed');
    });

    it('binds a single socket for every mockIo call when requested', () => {
        const mockIo = vi.fn();
        const socket = createApiSessionSocketStub({ id: 'single-socket' });

        bindApiSessionSocketMock(mockIo, socket);

        expect(mockIo()).toBe(socket);
        expect(mockIo()).toBe(socket);
    });

    it('binds Session and Account sockets by their authenticated scope', () => {
        const mockIo = vi.fn();
        const userSocket = createApiSessionSocketStub({ id: 'user-socket' });
        const sessionSocket = createApiSessionSocketStub({ id: 'session-socket' });
        const fallbackSocket = createApiSessionSocketStub({ id: 'fallback-socket' });

        bindApiSessionSocketPairMock(mockIo, { userSocket, sessionSocket, fallbackSocket });

        const session = { auth: { clientType: 'session-scoped' } };
        const account = { auth: { clientType: 'user-scoped' } };
        expect(mockIo('http://home.test', session)).toBe(sessionSocket);
        expect(mockIo('http://home.test', account)).toBe(userSocket);
        expect(mockIo('http://home.test', account)).toBe(userSocket);
        expect(mockIo('http://home.test', session)).toBe(fallbackSocket);
    });

    it('binds a staged socket sequence and reuses the final fallback socket', () => {
        const mockIo = vi.fn();
        const firstSocket = createApiSessionSocketStub({ id: 'first-socket' });
        const secondSocket = createApiSessionSocketStub({ id: 'second-socket' });

        bindApiSessionSocketSequenceMock(mockIo, [firstSocket, secondSocket]);

        expect(mockIo()).toBe(firstSocket);
        expect(mockIo()).toBe(secondSocket);
        expect(mockIo()).toBe(secondSocket);
    });
});
