import { describe, expect, it, vi } from 'vitest';

import type { TransportDisconnectEvent } from '@happier-dev/connection-supervisor';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import axios, { AxiosHeaders, type AxiosResponse } from 'axios';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createAccountSessionClientTransport } from '@/api/client/createAccountSessionClientTransport';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getHttpsProxyAgent } from '@/utils/proxy/agents';
import { HttpStatusError } from '@/api/client/httpStatusError';
import { createDeferred } from '@/testkit/async/deferred';
import {
    bindApiSessionSocketMock,
    bindApiSessionSocketSequenceMock,
    createApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';

const { mockIo } = vi.hoisted(() => ({
    mockIo: vi.fn(),
}));

vi.mock('axios');

vi.mock('socket.io-client', () => ({
    io: mockIo,
}));

describe('createSessionSocketTransport', () => {
    it('uses the renewed bearer for AccessKey binding and a reconnected Session socket', async () => {
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { accessKey: { id: 'existing-key' } } } as never);
        let currentToken = 'rotated';
        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { transport } = createSessionSocketTransport({ token: 'first', sessionId: 'live', machineId: 'machine',
            serverUrl: 'http://127.0.0.1:4321', resolveToken: async () => currentToken });
        await transport.connect();
        await transport.disconnect({ intentional: true });
        currentToken = 'later';
        await transport.connect();
        expect(vi.mocked(axios.get).mock.calls.at(-1)?.[1]).toMatchObject({
            headers: { Authorization: 'Bearer rotated' },
        });
        expect((socket as typeof socket & { auth?: unknown }).auth).toMatchObject({ token: 'later' });
    });
    it('retains the Account transport Session proxy when a callback creates its socket outside scope', async () => {
        const sockets = [createApiSessionSocketStub(), createApiSessionSocketStub()] as const;
        bindApiSessionSocketSequenceMock(mockIo, sockets);
        const transports = await Promise.all(['http://proxy-a.test:8080', 'http://proxy-b.test:8080'].map((proxy, index) =>
            runInHostedSessionScope({ environment: { NODE_ENV: 'test', HTTPS_PROXY: proxy,
                HAPPIER_SESSION_SOCKET_CONNECT_TIMEOUT_MS: String(1200 + index),
                HAPPIER_SOCKET_FORCE_WEBSOCKET: index === 0 ? '1' : '0',
            } }, async () => {
                await Promise.resolve();
                return runWithServerHttpBaseUrl('https://home-transport.example.test', () => createAccountSessionClientTransport('token'));
            })));
        const connections = transports.map((transport, index) =>
            transport.createSessionSocketTransport({ sessionId: `s${index}` }).transport);
        try {
            await Promise.all(connections.map(connection => connection.connect()));
            expect(sockets.map(socket => socket.io.opts.agent)).toEqual([
                getHttpsProxyAgent('http://proxy-a.test:8080'), getHttpsProxyAgent('http://proxy-b.test:8080'),
            ]);
            expect(sockets.map(socket => socket.io.timeout())).toEqual([1200, 1201]);
            const options = mockIo.mock.calls.slice(-2).map(([, opts]) => opts as Record<string, unknown>);
            expect(options.map(opts => opts.transports)).toEqual([['websocket'], ['polling', 'websocket']]);
        } finally {
            await Promise.all(connections.map(connection => connection.destroy()));
        }
    });
    it('creates a non-reconnecting socket transport and reports manual disconnects as intentional', async () => {
        const socket = createApiSessionSocketStub({ disconnectReason: 'io client disconnect' });
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { accessKey: { id: 'existing-key' } } } as never);

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { socket: transportSocket, transport } = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-1',
            machineId: 'machine-1',
        });

        expect(transportSocket).toBe(socket);
        const opts = mockIo.mock.calls[0]?.[1] as Record<string, unknown>;
        expect(opts.reconnection).toBe(false);
        expect(opts.autoConnect).toBe(false);

        const connectedListener = vi.fn();
        const disconnectedListener = vi.fn<(event: TransportDisconnectEvent) => void>();
        transport.onConnected(connectedListener);
        transport.onDisconnected(disconnectedListener);

        await transport.connect();
        expect(connectedListener).toHaveBeenCalledTimes(1);

        await transport.disconnect({ intentional: true });
        expect(disconnectedListener).toHaveBeenCalledWith(
            expect.objectContaining({
                intentional: true,
                reason: 'io client disconnect',
            }),
        );
    });

    it('ensures a machine-bound session access key before connecting a session-scoped socket', async () => {
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { accessKey: null } } as never);
        vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { success: true } } as never);

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { transport } = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-1',
            machineId: 'machine-1',
            serverUrl: 'http://127.0.0.1:4321',
        });

        await transport.connect();

        expect(axios.get).toHaveBeenCalledWith(
            'http://127.0.0.1:4321/v1/access-keys/session-1/machine-1',
            expect.objectContaining({
                headers: expect.objectContaining({
                    Authorization: 'Bearer token-1',
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion),
                }),
            }),
        );
        expect(axios.post).toHaveBeenCalledWith(
            'http://127.0.0.1:4321/v1/access-keys/session-1/machine-1',
            expect.objectContaining({
                data: expect.any(String),
            }),
            expect.objectContaining({
                headers: expect.objectContaining({
                    Authorization: 'Bearer token-1',
                    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion),
                }),
            }),
        );
        expect(socket.connect).toHaveBeenCalledTimes(1);
    });

    it('uses a materializer-proven access key without invoking Account-wide key bootstrap', async () => {
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { transport } = createSessionSocketTransport({
            token: 'runner-token',
            sessionId: 'runner-session',
            machineId: 'runner-machine',
            serverUrl: 'http://127.0.0.1:4321',
            accessKeyBinding: 'preestablished',
        });

        await transport.connect();

        expect(axios.get).not.toHaveBeenCalled();
        expect(axios.post).not.toHaveBeenCalled();
        expect(socket.connect).toHaveBeenCalledTimes(1);
    });

    it('sends the installed proof on the exact Session socket without bootstrapping an Account AccessKey', async () => {
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        const proof = {
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'signed-root',
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'session-path-signature',
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'encoded-machine',
        } as const;
        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { transport } = createSessionSocketTransport({ token: 'installed-bearer', sessionId: 'placed',
            machineId: 'machine', serverUrl: 'http://127.0.0.1:4321', restrictedSessionExecution: proof,
        });

        await transport.connect();

        const options = mockIo.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        expect(options.auth).toMatchObject({ token: 'installed-bearer',
            clientType: 'session-scoped', sessionId: 'placed', machineId: 'machine', restrictedSessionExecution: proof,
        });
        expect(axios.get).not.toHaveBeenCalled();
        expect(axios.post).not.toHaveBeenCalled();
    });

    it('does not resolve connect until the session-scoped socket has actually connected', async () => {
        const socket = createApiSessionSocketStub();
        socket.connect.mockImplementation(() => socket);
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { accessKey: { id: 'existing-key' } } } as never);

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { transport } = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-1',
            machineId: 'machine-1',
            serverUrl: 'http://127.0.0.1:4321',
        });

        let resolved = false;
        const connectPromise = transport.connect().then(() => {
            resolved = true;
        });

        await vi.waitFor(() => expect(socket.connect).toHaveBeenCalledTimes(1));
        expect(resolved).toBe(false);

        socket.connected = true;
        socket.trigger('connect');
        await connectPromise;

        expect(resolved).toBe(true);
    });

    it('rejects connect when the session-scoped socket reports a connect error', async () => {
        const socket = createApiSessionSocketStub();
        socket.connect.mockImplementation(() => socket);
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { accessKey: { id: 'existing-key' } } } as never);

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { transport } = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-1',
            machineId: 'machine-1',
            serverUrl: 'http://127.0.0.1:4321',
        });

        const connectPromise = transport.connect();
        await vi.waitFor(() => expect(socket.connect).toHaveBeenCalledTimes(1));
        const error = new Error('socket auth failed');
        socket.trigger('connect_error', error);

        await expect(connectPromise).rejects.toThrow('socket auth failed');
    });

    it('preserves terminal auth failures from the access-key bootstrap request', async () => {
        const socket = createApiSessionSocketStub();
        bindApiSessionSocketMock(mockIo, socket);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(axios.get).mockResolvedValue({ status: 401, data: { error: 'Unauthorized' } } as never);

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const { transport } = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-auth-failure',
            machineId: 'machine-auth-failure',
            serverUrl: 'http://127.0.0.1:4321',
        });

        await expect(transport.connect()).rejects.toBeInstanceOf(HttpStatusError);
        expect(socket.connect).not.toHaveBeenCalled();
    });

    it('coalesces concurrent access-key bootstrap requests for the same machine-bound session', async () => {
        const socket1 = createApiSessionSocketStub({ id: 'socket-concurrent-1' });
        const socket2 = createApiSessionSocketStub({ id: 'socket-concurrent-2' });
        bindApiSessionSocketSequenceMock(mockIo, [socket1, socket2]);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();

        const accessKey = createDeferred<AxiosResponse<{ accessKey: { id: string } }>>();
        vi.mocked(axios.get).mockImplementation(async () => await accessKey.promise);

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const first = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-concurrent-bootstrap',
            machineId: 'machine-concurrent-bootstrap',
            serverUrl: 'http://127.0.0.1:4321',
        });
        const second = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-concurrent-bootstrap',
            machineId: 'machine-concurrent-bootstrap',
            serverUrl: 'http://127.0.0.1:4321',
        });

        const firstConnect = first.transport.connect();
        const secondConnect = second.transport.connect();
        try {
            await vi.waitFor(() => expect(axios.get).toHaveBeenCalledTimes(1));
        } finally {
            accessKey.resolve({ status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() },
                data: { accessKey: { id: 'existing-key' } } });
        }
        await Promise.all([firstConnect, secondConnect]);

        expect(axios.get).toHaveBeenCalledTimes(1);
        expect(axios.post).not.toHaveBeenCalled();
        expect(socket1.connect).toHaveBeenCalledTimes(1);
        expect(socket2.connect).toHaveBeenCalledTimes(1);
    });

    it('reuses a recent successful access-key bootstrap for the same machine-bound session', async () => {
        const socket1 = createApiSessionSocketStub({ id: 'socket-recent-1' });
        const socket2 = createApiSessionSocketStub({ id: 'socket-recent-2' });
        bindApiSessionSocketSequenceMock(mockIo, [socket1, socket2]);
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { accessKey: { id: 'existing-key' } } } as never);

        const { createSessionSocketTransport } = await import('./createSessionSocketTransport');
        const first = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-recent-bootstrap',
            machineId: 'machine-recent-bootstrap',
            serverUrl: 'http://127.0.0.1:4321',
        });
        const second = createSessionSocketTransport({
            token: 'token-1',
            sessionId: 'session-recent-bootstrap',
            machineId: 'machine-recent-bootstrap',
            serverUrl: 'http://127.0.0.1:4321',
        });

        await first.transport.connect();
        await second.transport.connect();

        expect(axios.get).toHaveBeenCalledTimes(1);
        expect(axios.post).not.toHaveBeenCalled();
        expect(socket1.connect).toHaveBeenCalledTimes(1);
        expect(socket2.connect).toHaveBeenCalledTimes(1);
    });
});
