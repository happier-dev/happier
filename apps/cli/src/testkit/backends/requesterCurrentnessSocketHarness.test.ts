import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import * as serverHttpBaseUrl from '@/api/client/serverHttpBaseUrl';
import { createUserScopedSocketConnection } from '@/api/session/sockets';
import { createRequesterCurrentnessSocketHarness } from './requesterCurrentnessSocketHarness';

afterEach(() => vi.restoreAllMocks());

it.each([
    { transports: ['polling'], settled: 'polling' },
    { transports: ['websocket'], settled: 'websocket' },
    { transports: ['polling', 'websocket'], settled: 'websocket' },
])('redirects scoped RPC by default and settles the genuine channel ($transports)', async ({ transports, settled }) => {
    const channel = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => channel.close());
    vi.spyOn(serverHttpBaseUrl, 'resolveServerSocketIoTransports').mockReturnValue(transports);
    const connection = createUserScopedSocketConnection({ token: 'fixture-token', clientPurpose: 'scoped-rpc' });
    await connection.transport.connect();
    await channel.settleTransport();
    const peer = connection.socket.id ? channel.server.sockets.sockets.get(connection.socket.id) : undefined;
    expect(connection.socket.io.engine.transport.name).toBe(settled);
    expect(peer?.conn.transport.name).toBe(settled);
    // A caller may reuse an already settled admitted channel.
    await channel.settleTransport();
});

it('rejects a prior native upgrade failure and settles a replacement connection', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => channel.close());
    channel.server.engine.once('connection', peer => {
        peer.once('upgrading', (transport: Readonly<{ close(): void }>) => transport.close());
    });
    vi.spyOn(serverHttpBaseUrl, 'resolveServerSocketIoTransports').mockReturnValue(['polling', 'websocket']);
    const connection = createUserScopedSocketConnection({ token: 'fixture-token' });
    // The sign-in is read before dialing, so the engine exists only once the connection opens.
    const nativeFailure = new Promise<void>(resolve => connection.socket.io.once('open', () => {
        const engine = connection.socket.io.engine;
        const finished = () => { engine.off('upgradeError', finished); engine.off('close', finished); resolve(); };
        engine.once('upgradeError', finished);
        engine.once('close', finished);
    }));
    const connecting = connection.transport.connect();
    await connecting;
    await nativeFailure;
    await expect(channel.settleTransport()).rejects.toThrow();
    await channel.disconnect();
    await channel.reconnect();
    await channel.settleTransport();
    expect(connection.socket.io.engine.transport.name).toBe('websocket');
});
