import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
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

describe('Machine socket ownership renewal', () => {
    let sqlite: LightSqliteHarness;
    let redisFixture: Awaited<ReturnType<typeof resolveRedisAdapterValidationRedisUrl>>;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'machine-socket-renewal-', initAuth: true });
        redisFixture = await resolveRedisAdapterValidationRedisUrl({ env: {} });
        vi.stubEnv('REDIS_URL', redisFixture.redisUrl);
        vi.stubEnv('HAPPIER_SOCKET_ADAPTER', 'redis-streams');
    }, 120_000);

    afterAll(async () => {
        try {
            if (redisFixture) {
                getRedisClient().disconnect();
                await redisFixture.redisMemory?.stop();
            }
        } finally {
            vi.unstubAllEnvs();
            await sqlite?.close();
        }
    });

    it.each([
        { label: 'one second', setting: '1', ttlMs: 1_000 },
        { label: 'two seconds', setting: '2', ttlMs: 2_000 },
        { label: 'default', setting: undefined, ttlMs: 120_000 },
    ])('keeps a connected machine owner with delayed Redis replies at the $label TTL', async ({ setting, ttlMs }) => {
        vi.stubEnv('HAPPIER_MACHINE_SOCKET_OWNER_TTL_SECONDS', setting);
        const account = await db.account.create({ data: {} });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: 'fixture' } });
        const auth = await enrollMachineForSocket(machineId);
        const ownerKey = `machine-owner:${account.id}:${machineId}`;
        const claimReceived = createDeferred<void>();
        const replyDelayMs = 100;
        let lease: { socketId: string; expiresAtMs: number } | undefined;
        const currentOwner = () => lease && lease.expiresAtMs > Date.now() ? lease.socketId : null;
        const sendCommand = Redis.prototype.sendCommand;
        // Expiry starts at command execution. Only the claim and renew replies incur latency.
        const redisBoundary = vi.spyOn(Redis.prototype, 'sendCommand').mockImplementation(function (this: Redis, command, stream) {
            const args = command.args;
            if (command.name === 'hmget' && args[0] === ownerKey) {
                return Promise.resolve(args.slice(1).map(field => field === 'socketId' ? currentOwner() : null));
            }
            if (command.name !== 'eval' || args[2] !== ownerKey) return sendCommand.call(this, command, stream);

            const socketId = String(args[3]);
            const ownerMatches = currentOwner() === socketId;
            if (args.length === 4) {
                if (ownerMatches) lease = undefined;
                return Promise.resolve(Number(ownerMatches));
            }
            const isClaim = args.length === 14;
            // The transport has already installed its real heartbeat timers by the time it claims ownership.
            if (isClaim) vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            if (isClaim || ownerMatches) {
                const ttlSeconds = Number(args.at(isClaim ? -2 : -1));
                lease = { socketId, expiresAtMs: Date.now() + ttlSeconds * 1_000 };
            }
            if (isClaim) claimReceived.resolve();
            return new Promise(resolve => setTimeout(() => resolve(isClaim ? 'granted' : Number(ownerMatches)), replyDelayMs));
        });

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const closeSockets = startSocket(app);
        let client: ReturnType<typeof io> | undefined;
        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            client = io(origin, {
                path: '/v1/updates', auth, transports: ['websocket'], autoConnect: false, reconnection: false, useNativeTimers: true,
            });
            const connected = new Promise<void>((resolve, reject) => {
                client!.once('connect', resolve);
                client!.once('connect_error', reject);
            });
            client.connect();
            await claimReceived.promise;
            await vi.advanceTimersByTimeAsync(replyDelayMs);
            await connected;
            const socketId = client.id;
            expect(currentOwner()).toBe(socketId);

            await vi.advanceTimersByTimeAsync(replyDelayMs * 2);
            for (let period = 0; period < 3; period += 1) {
                await vi.advanceTimersByTimeAsync(ttlMs);
                expect(client.connected).toBe(true);
                expect(currentOwner()).toBe(socketId);
            }
        } finally {
            vi.useRealTimers();
            client?.disconnect();
            try { await closeSockets(); }
            finally {
                redisBoundary.mockRestore();
                await app.close();
            }
        }
    });
});
