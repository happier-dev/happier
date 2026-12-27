import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import Redis from 'ioredis';
import type { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startSocket } from '@/app/api/socket';
import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { getRedisClient } from '@/storage/redis/redis';
import { createDeferred } from '@/testkit/createDeferred';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { resolveRedisAdapterValidationRedisUrl } from '../../../../scripts/resolveRedisAdapterValidationRedisUrl';

describe('Machine ownership during a socket handshake', () => {
    let sqlite: LightSqliteHarness;
    let redisFixture: Awaited<ReturnType<typeof resolveRedisAdapterValidationRedisUrl>>;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'machine-socket-handshake-', initAuth: true });
        redisFixture = await resolveRedisAdapterValidationRedisUrl({ env: {} });
    }, 120_000);

    afterAll(async () => {
        if (redisFixture) {
            getRedisClient().disconnect();
            await redisFixture.redisMemory?.stop();
            vi.unstubAllEnvs();
        }
        await sqlite?.close();
    });

    it.each(['after claim', 'while claim is pending'])('releases ownership when the transport closes %s', async (phase) => {
        vi.stubEnv('REDIS_URL', redisFixture.redisUrl);
        vi.stubEnv('HAPPIER_SOCKET_ADAPTER', 'redis-streams');
        vi.stubEnv('HAPPIER_MACHINE_SOCKET_OWNER_TTL_SECONDS', '6');
        const account = await db.account.create({ data: {} });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: 'fixture' } });
        const daemonAuth = await enrollMachineForSocket(machineId);
        const ownerKey = `machine-owner:${account.id}:${machineId}`;
        const redis = getRedisClient();
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const closeSockets = startSocket(app);
        const server = app.machineDaemonPresence as Server;
        const held = createDeferred<void>();
        const resume = createDeferred<void>();
        const sendCommand = Redis.prototype.sendCommand;
        const evals: unknown[][] = [];
        const holdCommand = phase === 'after claim' ? 'hmget' : 'eval';
        let didHold = false;
        // Hold one Redis reply while the real Engine.IO transport closes.
        const redisBoundary = vi.spyOn(Redis.prototype, 'sendCommand').mockImplementation(function (this: Redis, command, stream) {
            const response = sendCommand.call(this, command, stream);
            if (command.name === 'eval' && command.args[2] === ownerKey) evals.push([...command.args]);
            const keyIndex = holdCommand === 'eval' ? 2 : 0;
            if (didHold || command.name !== holdCommand || command.args[keyIndex] !== ownerKey) return response;
            didHold = true;
            return Promise.resolve(response).then(async value => {
                held.resolve();
                await resume.promise;
                return value;
            });
        });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });

        const clients: ReturnType<typeof io>[] = [];
        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const newDaemon = () => {
                const client = io(origin, { path: '/v1/updates', transports: ['websocket'],
                    auth: daemonAuth, forceNew: true, reconnection: false, autoConnect: false });
                clients.push(client);
                return client;
            };

            const opening = once(server.engine, 'connection');
            const abandoned = newDaemon();
            abandoned.connect();
            const [transport] = await opening;
            await held.promise;
            const abandonedSocketId = await redis.hget(ownerKey, 'socketId');
            expect(abandonedSocketId).toBeTruthy();
            const closed = once(transport, 'close');
            abandoned.disconnect();
            await closed;
            if (phase === 'while claim is pending') resume.resolve();

            // Advance the existing renewal clock once, before another handshake can prune the old owner.
            await vi.advanceTimersByTimeAsync(3_000);
            const abandonedRenewals = evals.filter(([, , , socketId, , , ttl, takeover]) =>
                socketId === abandonedSocketId && ttl === '6' && takeover === undefined);
            expect.soft(abandonedRenewals).toHaveLength(0);

            resume.resolve();
            const replacement = newDaemon();
            const connected = new Promise<void>((resolve, reject) => {
                replacement.once('connect', resolve);
                replacement.once('connect_error', reject);
            });
            replacement.connect();
            await connected;
            expect(await redis.hget(ownerKey, 'socketId')).toBe(replacement.id);
        } finally {
            resume.resolve();
            vi.useRealTimers();
            for (const client of clients) client.disconnect();
            try { await closeSockets(); }
            finally {
                redisBoundary.mockRestore();
                await app.close();
            }
        }
    });
});
