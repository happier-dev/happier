import type { Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emitWithAckCancellable } from '@happier-dev/sync-client';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createEphemeralServerSocketClient } from './createEphemeralServerSocketClient';
import { serverScopedRpcSocketPool } from './serverScopedRpcSocketPool';

// The connection owner, the applied sign-in and the scoped pool are real; only the
// Socket.IO SDK and HTTP bytes are replaced.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const sockets: Socket[] = [];
const emitted: Array<readonly [string, unknown]> = [];
installDisconnectedServerSocketBoundary(socket => {
    sockets.push(socket);
    configureConnectedServerSocketBoundary(socket);
    socket.emitWithAck = async (event: string, payload: unknown) => {
        emitted.push([event, payload]);
        return event === 'update-read-cursor' ? { result: 'success', lastViewedSessionSeq: 4 } : { v: 1, ok: true, admittedSessionIds: [] };
    };
});
await loadSyncSingletonForTests();

const serverUrl = 'https://server.example.test';
let homes: Awaited<ReturnType<typeof serveAccountHomes>>;
let token: string;

describe('createEphemeralServerSocketClient', () => {
    beforeEach(async () => {
        // A background read can outlive its case. With no Home open it gets a refusal and never the real network.
        vi.stubGlobal('fetch', async () => Response.json({ error: 'not_found' }, { status: 404 }));
        homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl, accountId: 'self' }], route: () => undefined });
        token = (await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: homes.homes.home!.id }))!.token;
        await vi.waitFor(() => expect(sockets.some(socket => socket.connected)).toBe(true));
        expect(sockets).toHaveLength(1);
    });

    afterEach(async () => {
        await serverScopedRpcSocketPool.stopAll();
        await homes.dispose();
        sockets.length = 0;
        emitted.length = 0;
    });

    it('rides the connected Account socket for the same Home and bearer instead of opening a second one', async () => {
        const client = await createEphemeralServerSocketClient({ serverUrl, token, timeoutMs: 1_000 });
        const payload = { sid: 's', lastViewedSessionSeq: 4 };
        const ack = await emitWithAckCancellable({ socket: client, event: 'update-read-cursor', payload, timeoutMs: null });
        client.disconnect();

        expect(ack).toEqual({ result: 'success', lastViewedSessionSeq: 4 });
        expect(emitted).toContainEqual(['update-read-cursor', payload]);
        expect(sockets).toHaveLength(1);
        // Returning the lent client leaves the Account's own connection up.
        expect(sockets[0]!.connected).toBe(true);
    });

    it('stops serving a lent client once the Account socket is reconfigured, so the pin cannot move', async () => {
        const client = await createEphemeralServerSocketClient({ serverUrl: `${serverUrl}/`, token, timeoutMs: 1_000 });
        expect(client.connected).toBe(true);

        apiSocket.updateToken(createAccountTokenForTests('other'));

        expect(client.connected).toBe(false);
        expect(client.getSocketId()).toBe('');
        await expect(emitWithAckCancellable({ socket: client, event: 'update-read-cursor', payload: {}, timeoutMs: null }))
            .rejects.toMatchObject({ rpcErrorCode: 'RPC_TRANSPORT_UNAVAILABLE' });
        expect(emitted.map(([event]) => event)).not.toContain('update-read-cursor');
        client.disconnect();
    });

    it('keeps a separate pooled socket for another Account bearer', async () => {
        const client = await createEphemeralServerSocketClient({ serverUrl, token: createAccountTokenForTests('another'), timeoutMs: 1_000 });
        expect(sockets).toHaveLength(2);
        expect(sockets.map(socket => typeof socket.auth === 'object' && socket.auth.token))
            .toEqual([token, createAccountTokenForTests('another')]);
        client.disconnect();
    });
});
