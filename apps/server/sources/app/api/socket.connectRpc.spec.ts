import Fastify from 'fastify';
import { Server } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpc';

import { auth } from '@/app/auth/auth';
import { setAccountStatusInTx } from '@/app/home/governance/accountLifecycle';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { startSocket } from './socket';
import type { Fastify as AppFastify } from './types';

describe('connect-time RPC delivery', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-connect-rpc-', initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('refuses an unregistered acknowledged event while keeping registered events usable', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: '127.0.0.1' });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Expected bound server');
        const caller = ioClient(`http://127.0.0.1:${address.port}`, {
            path: '/v1/updates/', transports: ['websocket'], autoConnect: false, reconnection: false,
            auth: { token, clientType: 'user-scoped', clientPurpose: 'scoped-rpc' },
        });
        try {
            await new Promise<void>((resolve, reject) => {
                caller.once('connect', resolve);
                caller.once('connect_error', reject);
                caller.connect();
            });
            // Test-only deadline detects a lost ACK; production adds no deadline.
            await expect(caller.timeout(1_000).emitWithAck('missing-machine-method', { v: 1 }))
                .resolves.toEqual({ ok: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
                    errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, method: 'missing-machine-method' });
            expect(caller.connected).toBe(true);
            await expect(caller.timeout(1_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, { method: 'neutral.missing', params: {} }))
                .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
        } finally {
            caller.close();
            await app.close();
        }
    });

    it.each(['admitted', 'revoked', 'disconnected'] as const)('settles a connect-time scoped RPC after delayed admission (%s)', async (outcome) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        const server = app.machineDaemonPresence;
        if (!(server instanceof Server)) throw new Error('Expected live Socket.IO server');
        let releaseAdmission!: () => void;
        const pendingAdmission = new Promise<void>(resolve => { releaseAdmission = resolve; });
        let packetArrived!: () => void;
        const receivedPacket = new Promise<void>(resolve => { packetArrived = resolve; });
        let postConnect = false;
        let disconnected!: () => void;
        const serverDisconnected = new Promise<void>(resolve => { disconnected = resolve; });
        server.once('connection', socket => {
            postConnect = true;
            socket.onAny(event => { if (event === SOCKET_RPC_EVENTS.CALL) packetArrived(); });
            socket.once('disconnect', disconnected);
        });
        // Delay the real Socket.IO adapter's room join, which admission awaits before it confirms the Account.
        const adapter = server.of('/').adapter;
        const addAll = adapter.addAll.bind(adapter);
        vi.spyOn(adapter, 'addAll').mockImplementation((...args) => postConnect
            ? pendingAdmission.then(() => addAll(...args)) : addAll(...args));
        await app.listen({ port: 0, host: '127.0.0.1' });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Expected bound server');
        const caller = ioClient(`http://127.0.0.1:${address.port}`, {
            path: '/v1/updates/', transports: ['websocket'], autoConnect: false, reconnection: false,
            auth: { token, clientType: 'user-scoped', clientPurpose: 'scoped-rpc' },
        });
        try {
            const response = new Promise<unknown>((resolve, reject) => {
                caller.once('connect_error', reject);
                caller.once('connect', () => {
                    void caller.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, {
                        method: 'neutral.missing', params: {},
                    }).then(resolve, reject);
                });
            }).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
            caller.connect();
            await receivedPacket;
            if (outcome === 'revoked') {
                expect(await inTx(tx => setAccountStatusInTx(tx, { actorAccountId: account.id, targetAccountId: account.id,
                    status: 'suspended', authority: 'account_erasure' }))).toEqual({ status: 'applied' });
            }
            if (outcome === 'disconnected') {
                caller.close();
                await serverDisconnected;
            }
            releaseAdmission();
            const result = await response;
            if (outcome === 'admitted') {
                expect(result).toMatchObject({ ok: true, value: { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE } });
            } else {
                expect(result).toMatchObject({ ok: false, error: expect.any(Error) });
                await serverDisconnected;
            }
        } finally {
            releaseAdmission();
            caller.close();
            await app.close();
        }
    });
});
