import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, type MachinePoolPressureReplyV1, type MachinePoolPressureWatchV1 } from '@happier-dev/protocol/machines/pools/v1';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { startSocket } from '@/app/api/socket';
import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { getMachineDaemonPresenceInventory, observeMachinePoolPressure } from '@/app/machines/machineDaemonPresence';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { readSqlTelemetrySummary, withSqlTelemetryScope } from '@/utils/sqlTelemetry';

const countPlacementReads = () => readSqlTelemetrySummary()!.sqlFingerprints!
    .filter(statement => statement.verb === 'SELECT' && statement.table === 'Session')
    .reduce((count, statement) => count + statement.count, 0);

describe('Pool pressure on the current Machine daemon socket', () => {
    let sqlite: LightSqliteHarness;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-pool-pressure-',
            initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory',
                HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
        });
    }, 120_000);

    afterAll(async () => { await sqlite?.close(); });

    it('reuses full per Pool through reconnect and only wakes eligible observers on an explicit room verdict', () => withSqlTelemetryScope(async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Workflow Operators' } });
        await db.teamMembership.createMany({ data: [
            { accountId: owner.id, teamId: team.id, role: 'owner' },
            { accountId: requester.id, teamId: team.id, role: 'member' },
        ] });
        const machineId = randomUUID();
        const otherMachineId = randomUUID();
        const plainMachine = {
            metadata: encodePlainMachineStoredContent({ host: 'pressure-test', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/pressure', happyHomeDir: '/home/pressure/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        };
        await db.machine.createMany({ data: [
            { ...plainMachine, id: machineId, accountId: owner.id },
            { ...plainMachine, id: otherMachineId, accountId: outsider.id },
        ] });
        const accountToken = (accountId: string) =>
            createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const [ownerAuth, outsiderAuth, ownerToken, requesterToken, outsiderToken] = await Promise.all([
            enrollMachineForSocket(machineId), enrollMachineForSocket(otherMachineId),
            accountToken(owner.id), accountToken(requester.id), accountToken(outsider.id),
        ]);
        const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id, machineId, principal: { kind: 'account', accountId: requester.id }, level: 'admin',
        }));
        expect(grant, JSON.stringify(grant)).toMatchObject({ kind: 'saved' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const closeSockets = startSocket(app);
        registerMachinePoolRoutes(app, { io: app.machineDaemonPresence });
        const clients: Socket[] = [];
        const releases: (() => void)[] = [];

        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const client = (auth: Record<string, unknown>) => {
                const socket = io(origin, { path: '/v1/updates', transports: ['websocket'],
                    forceNew: true, reconnection: false, autoConnect: false, auth });
                clients.push(socket);
                return socket;
            };
            const flush = (socket: Socket) => socket.timeout(7_500).emitWithAck('ping');
            const connect = async (socket: Socket) => {
                await new Promise<void>((resolve, reject) => {
                    socket.once('connect', resolve);
                    socket.once('connect_error', reject);
                    socket.connect();
                });
                await flush(socket);
            };
            const installed = client(ownerAuth);
            const unrelated = client(outsiderAuth);
            await Promise.all([connect(installed), connect(unrelated)]);
            expect(await getMachineDaemonPresenceInventory({ io: app.machineDaemonPresence, accountId: owner.id, machineIds: [machineId] }))
                .toMatchObject({ state: 'known', machineIds: new Set([machineId]) });

            const tight = { poolId: randomUUID(), maximumCpuBusyPercent: 70 };
            const roomy = { poolId: randomUUID(), maximumCpuBusyPercent: 90 };
            const post = (path: 'create' | 'resolve', token: string, payload: Record<string, unknown>) =>
                app.inject({ method: 'POST', url: `/v1/machines/pools/${path}`,
                    headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' }, payload });
            for (const [name, policy] of [['Tight', tight], ['Roomy', roomy]] as const) {
                const created = await post('create', ownerToken, {
                    ...policy, name: plainPrivateLabel(name), audience: { kind: 'team', teamId: team.id },
                    members: [{ machineId, enabled: true, priorityTier: 0 }],
                });
                expect(created.statusCode, created.body).toBe(200);
            }
            const resolve = (poolId: string, startOrigin: 'automatic' | 'press', token = requesterToken) =>
                post('resolve', token, { poolId, purpose: 'workflow', requestKey: 'workflow-capacity', startOrigin });
            const watches: unknown[] = [];
            const unrelatedWatches: unknown[] = [];
            const wakes: string[] = [];
            const cancelledWakes: string[] = [];
            let reading: MachinePoolPressureReplyV1 = 'full';
            installed.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, (policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
                watches.push(policy);
                if (policy.poolId === tight.poolId && reading === 'full') {
                    installed.emit(MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, { ...tight, verdict: 'full' });
                }
                ack(policy.poolId === tight.poolId ? reading : 'room');
            });
            unrelated.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, policy => { unrelatedWatches.push(policy); });

            const refused = await resolve(tight.poolId, 'automatic', outsiderToken!);
            expect(refused.statusCode, refused.body).toBe(404);
            expect(watches).toEqual([]);
            const beforePlacement = countPlacementReads();
            const waiting = await resolve(tight.poolId, 'automatic');
            expect(waiting.statusCode, waiting.body).toBe(200);
            expect(waiting.json()).toMatchObject({ kind: 'waiting_for_capacity', blockers: [{ machineId, reason: 'machine_busy' }] });
            const pressed = await resolve(tight.poolId, 'press');
            expect(pressed.statusCode, pressed.body).toBe(200);
            expect(pressed.json()).toMatchObject({ kind: 'resolved', machineId, overfull: true });
            const roomyPlacement = await resolve(roomy.poolId, 'automatic');
            expect(roomyPlacement.statusCode, roomyPlacement.body).toBe(200);
            expect(roomyPlacement.json()).toMatchObject({ kind: 'resolved', machineId });
            const beforeQuiet = countPlacementReads();
            expect(beforeQuiet).toBeGreaterThan(beforePlacement);

            const observe = async (policy: typeof tight, onRoom?: (changedMachineId: string) => void) => {
                const result = await observeMachinePoolPressure({ io: app.machineDaemonPresence,
                    accountId: owner.id, machineIds: [machineId], policy, onRoom });
                releases.push(result.release);
                return result;
            };
            let retry: ReturnType<typeof resolve> | undefined;
            // Socket transport callbacks enter on a different async resource than the fixture's SQL scope.
            const first = await observe(tight, AsyncResource.bind(changedMachineId => {
                wakes.push(changedMachineId);
                retry = resolve(tight.poolId, 'automatic');
            }));
            expect(first.fullMachineIds).toEqual(new Set([machineId]));
            const cancelled = await observe(tight, changedMachineId => { cancelledWakes.push(changedMachineId); });
            expect(cancelled.fullMachineIds).toEqual(new Set([machineId]));
            cancelled.release();
            expect(watches).toEqual([tight, roomy]);
            expect(unrelatedWatches).toEqual([]);

            const publishRoom = async (socket: Socket, properties: Record<string, unknown> = {}) => {
                socket.emit(MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, { ...tight, verdict: 'room', ...properties });
                await flush(socket);
            };
            await publishRoom(unrelated);
            await publishRoom(installed, { cpuLoadPercent: 20 });
            await publishRoom(installed, { maximumCpuBusyPercent: 72 });
            expect((await observe(tight)).fullMachineIds).toEqual(new Set([machineId]));
            expect(wakes).toEqual([]);

            installed.disconnect();
            reading = null;
            const reconnectWatch = new Promise<unknown>(resolve => { installed.once(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, resolve); });
            await connect(installed);
            expect(await reconnectWatch).toEqual({ ...tight, reportRoom: true });
            expect((await observe(tight)).fullMachineIds).toEqual(new Set([machineId]));
            expect(watches).toEqual([tight, roomy, { ...tight, reportRoom: true }]);
            expect(wakes).toEqual([]);
            expect(countPlacementReads()).toBe(beforeQuiet);

            reading = 'room';
            await publishRoom(installed);
            await publishRoom(installed);
            await expect.poll(() => wakes).toEqual([machineId]);
            expect(cancelledWakes).toEqual([]);
            const resumed = await retry;
            expect(resumed?.statusCode, resumed?.body).toBe(200);
            expect(resumed?.json()).toMatchObject({ kind: 'resolved', machineId });
            expect(countPlacementReads() - beforeQuiet).toBe(1);
        } finally {
            for (const release of releases) release();
            for (const socket of clients) socket.disconnect();
            try { await closeSockets(); } finally { await app.close(); }
        }
    }));
});
