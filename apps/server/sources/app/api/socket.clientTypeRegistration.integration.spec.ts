import Fastify from 'fastify';
import { enrollMachineForSocket } from './testkit/machineSocketCredential.testkit';
import { Server, type Socket } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { MACHINE_LIVE_STREAM_SOCKET_EVENT } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1 } from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import { startSocket } from './socket';
import type { Fastify as AppFastify } from './types';
import { admitLiveSessionDelivery, retireSessionConsumptionAfterAccessChange } from './socket/sessionConsumption';
import { auth } from '@/app/auth/auth';
import { eventRouter } from '@/app/events/eventRouter';
import { stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { db } from '@/storage/db';
import * as sqliteStorage from '@/storage/prisma';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

describe('Socket listener registration and Session consumption retention', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-socket-registration-',
            initAuth: true,
            initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory' },
        });
    }, 120_000);
    afterAll(async () => {
        await stopLocalMachinePresenceTimeout();
        await harness?.close();
    });

    async function withSockets(run: (input: Readonly<{
        accountId: string;
        open: (scope: { clientType: 'user-scoped' | 'session-scoped' | 'machine-scoped'; sessionId?: string; machineId?: string }) =>
            Promise<{ client: ClientSocket; server: Socket }>;
    }>) => Promise<void>) {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, {
            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        const close = startSocket(app);
        const io = app.machineDaemonPresence;
        if (!(io instanceof Server)) throw new Error('Socket.IO server not started');
        const clients: ClientSocket[] = [];
        try {
            const url = await app.listen({ port: 0, host: '127.0.0.1' });
            const open = async (scope: { clientType: 'user-scoped' | 'session-scoped' | 'machine-scoped'; sessionId?: string; machineId?: string }) => {
                const machineAuth = scope.machineId ? await enrollMachineForSocket(scope.machineId) : {};
                const client = connect(url, {
                    path: '/v1/updates', transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false,
                    auth: { token, ...scope, ...machineAuth, ...(scope.clientType === 'user-scoped' && { clientPurpose: 'sync' }) },
                });
                clients.push(client);
                await new Promise<void>((resolve, reject) => {
                    client.once('connect', resolve);
                    client.once('connect_error', reject);
                    client.connect();
                });
                await client.timeout(30_000).emitWithAck('ping');
                const server = client.id ? io.sockets.sockets.get(client.id) : undefined;
                if (!server) throw new Error('Missing admitted server socket');
                return { client, server };
            };
            await run({ accountId: account.id, open });
        } finally {
            clients.forEach(client => client.disconnect());
            await close();
            eventRouter.clearIo();
            await app.close();
        }
    }

    async function createMachines(accountId: string, count: number) {
        const machines = Array.from({ length: count }, () => ({
            id: crypto.randomUUID(), accountId, active: true, lastActiveAt: new Date(),
            metadata: encodePlainMachineStoredContent({ host: 'socket-fleet' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        }));
        await db.machine.createMany({ data: machines });
        return machines;
    }

    it('registers each ingress only on roles that can use it while preserving shared and released owners', async () => {
        await withSockets(async ({ accountId, open }) => {
            const [machine] = await createMachines(accountId, 1);
            const session = await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
            const machineSocket = await open({ clientType: 'machine-scoped', machineId: machine.id });
            const userSocket = await open({ clientType: 'user-scoped' });
            const sessionSocket = await open({ clientType: 'session-scoped', sessionId: session.id });
            for (const { server } of [machineSocket, userSocket, sessionSocket]) {
                expect(server.listenerCount('ping')).toBe(1);
                expect(server.listenerCount('access-key-get')).toBe(1);
                expect(server.listenerCount('artifact-read')).toBe(1);
                expect(server.listenerCount('transfer.relay.v2')).toBe(0);
            }

            expect(machineSocket.server.listenerCount('machine-alive')).toBe(1);
            expect(userSocket.server.listenerCount('machine-alive')).toBe(0);
            expect(sessionSocket.server.listenerCount('machine-alive')).toBe(0);
            expect(machineSocket.server.listenerCount(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE)).toBe(1);
            expect(userSocket.server.listenerCount(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE)).toBe(0);
            expect(sessionSocket.server.listenerCount(SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE)).toBe(0);
            expect(userSocket.server.listenerCount('machine-update-metadata')).toBe(1);
            expect(machineSocket.server.listenerCount('machine-update-metadata')).toBe(1);
            expect(sessionSocket.server.listenerCount('machine-update-metadata')).toBe(0);
            for (const event of [MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1]) {
                expect(machineSocket.server.listenerCount(event)).toBe(1);
                expect(userSocket.server.listenerCount(event)).toBe(0);
                expect(sessionSocket.server.listenerCount(event)).toBe(0);
            }

            for (const event of ['session-alive', 'transcript-stream-segment', 'transcript-stream-segment-delta']) {
                expect(machineSocket.server.listenerCount(event)).toBe(0);
                expect(userSocket.server.listenerCount(event)).toBe(0);
                expect(sessionSocket.server.listenerCount(event)).toBe(1);
            }
            expect(machineSocket.server.listenerCount('execution-run-updated')).toBe(1);
            expect(sessionSocket.server.listenerCount('execution-run-updated')).toBe(1);
            expect(userSocket.server.listenerCount('execution-run-updated')).toBe(0);
            expect(userSocket.server.listenerCount('message')).toBe(1);
            expect(sessionSocket.server.listenerCount('message')).toBe(1);
            expect(machineSocket.server.listenerCount('message')).toBe(0);
            expect(machineSocket.server.listenerCount(MACHINE_LIVE_STREAM_SOCKET_EVENT)).toBe(1);
            expect(userSocket.server.listenerCount(MACHINE_LIVE_STREAM_SOCKET_EVENT)).toBe(1);
            expect(sessionSocket.server.listenerCount(MACHINE_LIVE_STREAM_SOCKET_EVENT)).toBe(0);
            expect(await userSocket.client.timeout(1000).emitWithAck('session-consumption-replace', {
                v: 1, liveSessionIds: [session.id], durableSessionIds: [],
            })).toMatchObject({ ok: true, liveSessionIds: [session.id] });
        });
    });

    it('reuses a live Session admission and releases it across view close and broad audience churn', async () => {
        await withSockets(async ({ accountId, open }) => {
            const ids = Array.from({ length: 1000 }, () => crypto.randomUUID());
            await db.session.createMany({
                data: ids.map(id => ({ id, accountId, tag: id, metadata: '{}', encryptionMode: 'plain' })),
            });
            const { client, server } = await open({ clientType: 'user-scoped' });
            const [first, ...rest] = ids;
            const replace = (liveSessionIds: string[]) => client.timeout(7500).emitWithAck('session-consumption-replace', {
                v: 1, liveSessionIds, durableSessionIds: [],
            });
            await replace([first]);
            let reads = 0;
            const stop = observeSqliteRequests({
                before: request => { if (request.model === 'Session' && request.action === 'findUnique') reads++; },
            });
            const admit = (id: string) => admitLiveSessionDelivery(server, accountId, id, 'execution-run');
            try {
                expect(await Promise.all([admit(first), admit(first)])).toEqual([true, true]);
                expect(reads).toBe(1);
                await replace([]);
                await replace([first]);
                const beforeReopen = reads;
                expect(await admit(first)).toBe(true);
                expect(reads - beforeReopen).toBe(1);
                await replace([]);
                for (const id of rest) {
                    await replace([id]);
                    expect(await admit(id)).toBe(true);
                    await replace([]);
                }
                const afterViewChurn = reads;
                expect(await admit(rest[0])).toBe(true);
                expect(reads - afterViewChurn).toBe(1);
                for (const id of rest.slice(1)) expect(await admit(id)).toBe(true);
                const afterBroadChurn = reads;
                expect(await admit(rest[0])).toBe(true);
                expect(reads - afterBroadChurn).toBe(1);
            } finally {
                stop();
            }
        });
    }, 120_000);

    it.each([
        { ending: 'access retirement', allowed: false },
        { ending: 'view close', allowed: true },
    ] as const)('handles a pending live delivery at $ending', async ({ ending, allowed }) => {
        await withSockets(async ({ accountId, open }) => {
            const session = await db.session.create({ data: {
                accountId, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain',
            } });
            const { client, server } = await open({ clientType: 'user-scoped' });
            const replace = (liveSessionIds: string[]) => client.timeout(7500).emitWithAck('session-consumption-replace', {
                v: 1, liveSessionIds, durableSessionIds: [],
            });
            if (ending === 'view close') await replace([session.id]);
            let signalObserved!: () => void;
            let signalResume!: () => void;
            const observed = new Promise<void>(resolve => { signalObserved = resolve; });
            const resume = new Promise<void>(resolve => { signalResume = resolve; });
            const readSnapshot = sqliteStorage.withSqliteReadSnapshot;
            const boundary = vi.spyOn(sqliteStorage, 'withSqliteReadSnapshot').mockImplementationOnce(
                async (read, options) => {
                    const captured = await readSnapshot(read, options);
                    signalObserved();
                    await resume;
                    return captured;
                },
            );
            const admission = admitLiveSessionDelivery(server, accountId, session.id, 'execution-run');
            try {
                await observed;
                if (ending === 'access retirement') retireSessionConsumptionAfterAccessChange([server], session.id);
                else await replace([]);
                signalResume();
                expect(await admission).toBe(allowed);
            } finally {
                signalResume();
                await admission;
                boundary.mockRestore();
            }
            expect(await admitLiveSessionDelivery(server, accountId, session.id, 'execution-run')).toBe(true);
        });
    });

    it.runIf(process.env.HAPPIER_SOCKET_FLEET_BENCH === '1')('measures 668 Machine plus 20 User sockets', async () => {
        await withSockets(async ({ accountId, open }) => {
            const machines = await createMachines(accountId, 668);
            setFlagsFromString('--expose_gc');
            const gc: () => void = runInNewContext('gc');
            const readHeap = async () => {
                for (let pass = 0; pass < 3; pass++) {
                    await new Promise<void>(resolve => setImmediate(resolve));
                    gc();
                }
                return process.memoryUsage().heapUsed;
            };
            const before = await readHeap();
            const started = performance.now();
            const sockets: Socket[] = [];
            for (let index = 0; index < machines.length; index += 16) {
                const opened = await Promise.all(machines.slice(index, index + 16).map(machine =>
                    open({ clientType: 'machine-scoped', machineId: machine.id })));
                sockets.push(...opened.map(pair => pair.server));
            }
            const users = await Promise.all(Array.from({ length: 20 }, () => open({ clientType: 'user-scoped' })));
            sockets.push(...users.map(pair => pair.server));
            const elapsedMs = Math.round(performance.now() - started);
            const heapBytes = await readHeap() - before;
            const count = (group: Socket[]) => group.reduce((sum, socket) =>
                sum + socket.eventNames().reduce((total, event) => total + socket.listenerCount(event), 0), 0);
            expect(sockets).toHaveLength(688);
            expect(sockets.every(socket => socket.connected)).toBe(true);
            console.info('SOCKET_FLEET_CENSUS', JSON.stringify({
                machine: { sockets: 668, listeners: count(sockets.slice(0, 668)) },
                user: { sockets: 20, listeners: count(sockets.slice(668)) },
                elapsedMs, heapBytes, heapBytesPerSocket: Math.round(heapBytes / sockets.length),
            }));
        });
    }, 240_000);
});
