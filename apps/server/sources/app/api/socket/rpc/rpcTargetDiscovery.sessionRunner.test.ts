import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import Fastify from 'fastify';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { startSocket } from '@/app/api/socket';
import type { Fastify as AppFastify } from '@/app/api/types';
import { auth } from '@/app/auth/auth';
import { eventRouter } from '@/app/events/eventRouter';
import { stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { forwardRpcCall } from './forwardRpcCall';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-session-runner-readiness-',
        initAuth: true,
        initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory' },
    });
}, 120_000);
afterAll(async () => {
    await stopLocalMachinePresenceTimeout();
    await harness?.close();
});

// Both sockets are admitted by Home's real Socket.IO startup, so the Session
// room census and the runner's method inventory come from their real owners.
it('names a Session without a runner as the cause, and keeps a missing method bare while its runner is connected', async () => {
    const account = await db.account.create({ data: { publicKey: `pk-runner-${randomUUID()}` }, select: { id: true } });
    const sessionId = randomUUID();
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: 'metadata', metadataVersion: 1,
        daemonState: null, daemonStateVersion: 0, active: false } });
    await db.session.create({ data: { id: sessionId, tag: `t-${sessionId}`, accountId: account.id, encryptionMode: 'e2ee', metadata: '{}' } });
    await db.accessKey.create({ data: { accountId: account.id, machineId, sessionId, data: 'envelope' } });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });

    const app = Fastify({ logger: false }) as unknown as AppFastify;
    const closeSocket = startSocket(app);
    const io = app.machineDaemonPresence;
    if (!(io instanceof Server)) throw new Error('Real Home Socket.IO server unavailable');
    const clients: ClientSocket[] = [];
    const call = (method: string) => forwardRpcCall({ scope: 'session', io, targetUserId: account.id, method: `${sessionId}:${method}`, callParams: {} });
    const bare = { ok: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
    const noRunner = { ...bare, effectAttempted: false,
        failureCause: { phase: 'rpc.session_runner', errorClass: 'RpcError', errorCode: 'session_runner_unavailable', httpStatus: null } };
    try {
        const url = await app.listen({ port: 0, host: '127.0.0.1' });
        const open = async (scope: Readonly<{ machineId?: string }>) => {
            const client = connect(url, { path: '/v1/updates', transports: ['websocket'], forceNew: true,
                reconnection: false, autoConnect: false, auth: { token, clientType: 'session-scoped', sessionId, ...scope } });
            clients.push(client);
            await new Promise<void>((resolve, reject) => {
                client.once('connect', resolve);
                client.once('connect_error', reject);
                client.connect();
            });
            // An acknowledged packet passes the connect admission hold, after the protected Session rooms are joined.
            await client.timeout(10_000).emitWithAck('ping');
            const server = client.id ? io.sockets.sockets.get(client.id) : undefined;
            if (!server) throw new Error('Missing admitted server socket');
            return { client, server };
        };

        // A connected reader of the Session serves nothing, so it is not its runner.
        await open({});
        const runner = await open({ machineId });
        const goalMethod = `${sessionId}:${SESSION_RPC_METHODS.SESSION_GOAL_GET}`;
        await new Promise<void>((resolve, reject) => {
            runner.client.on(SOCKET_RPC_EVENTS.REGISTERED, (payload: { method?: unknown }) => {
                if (payload?.method === goalMethod) resolve();
            });
            runner.client.once(SOCKET_RPC_EVENTS.ERROR, (payload: unknown) => reject(new Error(`Registration refused: ${JSON.stringify(payload)}`)));
            runner.client.emit(SOCKET_RPC_EVENTS.REGISTER, { method: goalMethod });
        });
        expect(await call(SESSION_RPC_METHODS.SESSION_ROLLBACK)).toEqual(bare);

        const left = once(runner.server, 'disconnect');
        runner.client.disconnect();
        await left;
        // A name outside the Session contract has no runner to wait for.
        expect(await call('no.such.method')).toEqual(bare);
        expect(await Promise.all([call(SESSION_RPC_METHODS.SESSION_ROLLBACK), call(SESSION_RPC_METHODS.SESSION_GOAL_GET)]))
            .toEqual([noRunner, noRunner]);
    } finally {
        for (const client of clients) client.disconnect();
        await closeSocket();
        eventRouter.clearIo();
        await app.close();
    }
}, 30_000);
