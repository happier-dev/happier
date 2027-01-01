import type { AutomationWorkerPublisherDependencies } from '@/app/api/routes/automations/automationWorkerPublisher';
import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { serializePrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, type MachinePoolPressureReplyV1, type MachinePoolPressureWatchV1 } from '@happier-dev/protocol/machines/pools/v1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { startSocket } from '@/app/api/socket';
import { enrollMachineForSocket } from '@/app/api/testkit/machineSocketCredential.testkit';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { classifyMachineDaemonPresence, getMachineDaemonPresenceInventory, observeMachinePoolPressure } from '@/app/machines/machineDaemonPresence';
import { markSessionProjectionRecipientsChanged } from '@/app/session/changeTracking/markSessionProjectionRecipientsChanged';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { readSqlTelemetrySummary, withSqlTelemetryScope } from '@/utils/sqlTelemetry';

const countPlacementReads = () => readSqlTelemetrySummary()!.sqlFingerprints!
    .filter(statement => statement.verb === 'SELECT' && statement.table === 'Session')
    .reduce((count, statement) => count + statement.count, 0);

// This suite exercises the real socket and pool state after the publisher verifier boundary.
const publisher: AutomationWorkerPublisherDependencies = { verifyPublisher: async ({ expectedMachineId }) => {
    const machine = await db.machine.findUnique({ where: { id: expectedMachineId } });
    return machine?.installationId ? { machineId: machine.id, installationId: machine.installationId,
        requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) } : null;
} };

async function claimPoolPlacement(accountId: string) {
    const publisherMachineId = randomUUID();
    const installationId = randomUUID();
    await db.machine.create({ data: { id: publisherMachineId, installationId, accountId, metadata: '{}' } });
    const runId = randomUUID();
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
        ] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: publisherMachineId, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: publisherMachineId, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot,
    }));
    await admitWorkflowRun({ accountId, runId, origin: { kind: 'direct' }, machineId: publisherMachineId,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, acceptedEnvelope });
    await db.automationRun.update({ where: { id: runId }, data: {
        claimedByMachineId: publisherMachineId, leaseExpiresAt: new Date(Date.now() + 120_000),
    } });
    return { runId, publisherMachineId };
}

describe('Pool pressure on the current Machine daemon socket', () => {
    let sqlite: LightSqliteHarness;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-pool-pressure-',
            initAuth: true,
            initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory',
                HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
        });
    }, 120_000);

    afterAll(async () => { await sqlite?.close(); });

    it('settles selection and committed capacity holds on orderly Home shutdown', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const poolId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: '{}' } });
        await db.machinePool.create({ data: { id: poolId, accountId: owner.id,
            name: serializePrivateLabelStoredV1(plainPrivateLabel('Shutdown pool')),
            members: { create: { machineId, priorityTier: 0, enabled: true } } } });
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const worker = await claimPoolPlacement(owner.id);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        let observations = 0;
        registerMachinePoolRoutes(app, { publisher, io: { in: () => ({ fetchSockets: async () => { observations++; return []; } }) } });
        const left = new AbortController();
        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const waitInput = { operation: 'wait', ...worker, poolId, blockers: [{ machineId, reason: 'machine_busy' }] };
            const held = [waitInput, { ...waitInput, allowedMachineIds: [machineId], committed: true }].map(body =>
                fetch(`${origin}/v1/machines/pools/workflow-placement`, {
                    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', connection: 'close' },
                    signal: left.signal, body: JSON.stringify(body),
                }).then(async reply => ({ status: reply.status, body: await reply.json() })).catch(() => undefined));
            await expect.poll(() => observations).toBe(2);
            const closing = app.close();
            try {
                await expect.poll(async () => Promise.race([
                    Promise.all(held), new Promise(resolve => setTimeout(() => resolve('held'), 100)),
                ])).toEqual([
                    { status: 200, body: { kind: 'server_shutdown' } },
                    { status: 200, body: { kind: 'server_shutdown' } },
                ]);
            } finally {
                left.abort();
                await closing;
            }
        } finally {
            left.abort();
            await app.close();
        }
    });

    it('refuses a committed capacity wait when its computer is removed from the Pool', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const poolId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: '{}' } });
        const pool = await db.machinePool.create({ data: { id: poolId, accountId: owner.id,
            name: serializePrivateLabelStoredV1(plainPrivateLabel('Give up computer')),
            members: { create: { machineId, priorityTier: 0, enabled: true } } } });
        const worker = await claimPoolPlacement(owner.id);
        const app = createAuthenticatedTestApp();
        let observations = 0;
        registerMachinePoolRoutes(app, { publisher, io: { in: () => ({ fetchSockets: async () => { observations++; return []; } }) } });
        const left = new AbortController();
        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const held = fetch(`${origin}/v1/machines/pools/workflow-placement`, {
                method: 'POST', headers: { 'x-test-user-id': owner.id, 'content-type': 'application/json' },
                signal: left.signal, body: JSON.stringify({ operation: 'wait', ...worker, poolId, allowedMachineIds: [machineId], committed: true,
                    blockers: [{ machineId, reason: 'machine_busy' }] }),
            }).then(async reply => ({ status: reply.status, body: await reply.json() })).catch(() => undefined);
            await expect.poll(() => observations).toBe(1);
            const edited = await app.inject({ method: 'POST', url: '/v1/machines/pools/update',
                headers: { 'x-test-user-id': owner.id },
                payload: { poolId, expectedRevision: pool.revision, name: plainPrivateLabel('Give up computer'), members: [] } });
            expect(edited.statusCode, edited.body).toBe(200);
            await expect.poll(async () => Promise.race([
                held, new Promise(resolve => setTimeout(() => resolve('held'), 100)),
            ])).toEqual({ status: 400, body: { code: 'member_machine_not_eligible', machineIds: [machineId] } });
        } finally {
            left.abort();
            await app.close();
        }
    });

    it('reopens a single-computer hold on a cold Home and still permits a computer that does not report pressure', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const poolId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'pressure-test', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/pressure', happyHomeDir: '/home/pressure/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        } });
        const auth = await enrollMachineForSocket(machineId);
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const worker = await claimPoolPlacement(owner.id);
        const policy = { poolId, maximumCpuBusyPercent: 70 };
        let reading: MachinePoolPressureReplyV1 = 'full';
        const startHome = async () => {
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            const closeSockets = startSocket(app);
            registerMachinePoolRoutes(app, { publisher, io: app.machineDaemonPresence });
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const socket = io(origin, { path: '/v1/updates', transports: ['websocket'],
                forceNew: true, reconnection: false, autoConnect: false, auth });
            const watched = Promise.withResolvers<void>();
            socket.on(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, (_policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => {
                ack(reading);
                watched.resolve();
            });
            await new Promise<void>((resolve, reject) => {
                socket.once('connect', resolve);
                socket.once('connect_error', reject);
                socket.connect();
            });
            await socket.timeout(7_500).emitWithAck('ping');
            const post = (path: 'create' | 'workflow-placement', payload: Record<string, unknown>) =>
                app.inject({ method: 'POST', url: `/v1/machines/pools/${path}`,
                    headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' }, payload });
            return { socket, watched: watched.promise, post, async close() {
                socket.disconnect();
                await closeSockets();
                await app.close();
            } };
        };
        const selection = { operation: 'select', ...worker, poolId, requestKeys: ['workflow-capacity'] };
        const first = await startHome();
        let blockers: unknown;
        try {
            const created = await first.post('create', {
                ...policy, name: plainPrivateLabel('Single computer'),
                members: [{ machineId, enabled: true, priorityTier: 0 }],
            });
            expect(created.statusCode, created.body).toBe(200);
            const selected = await first.post('workflow-placement', selection);
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json()).toMatchObject({ kind: 'selected',
                results: [{ kind: 'waiting_for_capacity', blockers: [{ machineId, reason: 'machine_busy' }] }] });
            blockers = selected.json().results[0].blockers;
        } finally {
            await first.close();
        }
        const wait = { operation: 'wait', ...worker, poolId, blockers };
        const restarted = await startHome();
        try {
            const held = restarted.post('workflow-placement', wait);
            await Promise.race([restarted.watched, held.then(reply => {
                throw new Error(`Cold Home released the hold without a reading: ${reply.body}`);
            })]);
            const stillFull = await restarted.post('workflow-placement', selection);
            expect(stillFull.json()).toMatchObject({ kind: 'selected',
                results: [{ kind: 'waiting_for_capacity', blockers }] });
            expect(await Promise.race([held.then(() => 'released'), restarted.socket.timeout(7_500).emitWithAck('ping').then(() => 'held')]))
                .toBe('held');
            reading = 'room';
            restarted.socket.emit(MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, { ...policy, verdict: 'room' });
            const released = await held;
            expect(released.statusCode, released.body).toBe(200);
            expect(released.json()).toEqual({ kind: 'changed' });
            expect((await restarted.post('workflow-placement', selection)).json()).toMatchObject({
                kind: 'selected', results: [{ kind: 'resolved', machineId }],
            });
        } finally {
            await restarted.close();
        }
        reading = null;
        const unreported = await startHome();
        try {
            const released = await unreported.post('workflow-placement', wait);
            expect(released.statusCode, released.body).toBe(200);
            expect(released.json()).toEqual({ kind: 'changed' });
            expect((await unreported.post('workflow-placement', selection)).json()).toMatchObject({
                kind: 'selected', results: [{ kind: 'resolved', machineId }],
            });
        } finally {
            await unreported.close();
        }
    });

    it('reuses full per Pool through reconnect and holds for an absent receiver and wakes when it rejoins', () => withSqlTelemetryScope(async () => {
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
        const joiningMachineId = randomUUID();
        const plainMachine = {
            metadata: encodePlainMachineStoredContent({ host: 'pressure-test', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/pressure', happyHomeDir: '/home/pressure/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        };
        await db.machine.createMany({ data: [
            { ...plainMachine, id: machineId, accountId: owner.id },
            { ...plainMachine, id: otherMachineId, accountId: outsider.id },
            { ...plainMachine, id: joiningMachineId, accountId: owner.id },
        ] });
        const [ownerWorker, requesterWorker, outsiderWorker] = await Promise.all([
            claimPoolPlacement(owner.id), claimPoolPlacement(requester.id), claimPoolPlacement(outsider.id),
        ]);
        const accountToken = (accountId: string) =>
            createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const [ownerAuth, outsiderAuth, joiningAuth, ownerToken, requesterToken, outsiderToken] = await Promise.all([
            enrollMachineForSocket(machineId), enrollMachineForSocket(otherMachineId), enrollMachineForSocket(joiningMachineId),
            accountToken(owner.id), accountToken(requester.id), accountToken(outsider.id),
        ]);
        const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: owner.id, machineId, principal: { kind: 'account', accountId: requester.id }, level: 'admin',
        }));
        expect(grant, JSON.stringify(grant)).toMatchObject({ kind: 'saved' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const closeSockets = startSocket(app);
        registerMachinePoolRoutes(app, { publisher, io: app.machineDaemonPresence });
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
            const deniedBatch = await app.inject({ method: 'POST', url: '/v1/machines/pools/workflow-placement',
                headers: { authorization: `Bearer ${outsiderToken}` },
                payload: { operation: 'select', ...outsiderWorker, poolId: tight.poolId, requestKeys: ['outsider'] } });
            expect(deniedBatch.statusCode).toBe(404);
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
            const scoped = await post('resolve', requesterToken!, {
                poolId: tight.poolId, purpose: 'workflow', requestKey: 'scoped-workflow', startOrigin: 'automatic',
                allowedMachineIds: [machineId, otherMachineId],
            });
            expect(scoped.statusCode, scoped.body).toBe(200);
            expect(scoped.json()).toMatchObject({
                kind: 'waiting_for_capacity', blockers: [{ machineId, reason: 'machine_busy' }],
            });
            const waitInput = { operation: 'wait', ...requesterWorker, poolId: tight.poolId,
                blockers: [{ machineId, reason: 'machine_busy' }] };
            const resumeWait = app.inject({ method: 'POST', url: '/v1/machines/pools/workflow-placement',
                headers: { authorization: `Bearer ${requesterToken}` }, payload: waitInput });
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

            // The join wakes placement, but a reconnect without a verdict does not clear retained pressure.
            const wake = await resumeWait;
            expect(wake.statusCode, wake.body).toBe(200);
            expect(wake.json()).toEqual({ kind: 'changed' });
            reading = 'room';
            await publishRoom(installed);
            await publishRoom(installed);
            await expect.poll(() => wakes).toEqual([machineId]);
            expect(cancelledWakes).toEqual([]);
            const resumed = await retry;
            expect(resumed?.statusCode, resumed?.body).toBe(200);
            expect(resumed?.json()).toMatchObject({ kind: 'resolved', machineId });
            expect(countPlacementReads() - beforeQuiet).toBe(1);
            // Reopen a committed receiver's capacity wait after the HTTP connection was cut.
            reading = 'full';
            installed.emit(MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, { ...tight, verdict: 'full' });
            await flush(installed);
            const heldWait = (signal: AbortSignal) => fetch(`${origin}/v1/machines/pools/workflow-placement`, {
                method: 'POST',
                headers: { authorization: `Bearer ${requesterToken}`, 'content-type': 'application/json' },
                signal, body: JSON.stringify({ ...waitInput, allowedMachineIds: [machineId] }),
            });
            const cut = new AbortController();
            const cutWait = heldWait(cut.signal).catch(() => undefined);
            await expect.poll(async () => (await observe(tight)).fullMachineIds.has(machineId)).toBe(true);
            cut.abort();
            await cutWait;

            installed.disconnect();
            await expect.poll(async () => classifyMachineDaemonPresence(await getMachineDaemonPresenceInventory({
                io: app.machineDaemonPresence, accountId: owner.id, machineIds: [machineId],
            }), machineId)).toBe('disconnected');
            const reopened = new AbortController();
            const reopenedWait = heldWait(reopened.signal).catch(() => undefined);
            try {
                const stayedHeld = await Promise.race([
                    reopenedWait.then(() => false),
                    new Promise<boolean>(resolve => setTimeout(() => resolve(true), 250)),
                ]);
                expect(stayedHeld, 'An absent receiver does not have room').toBe(true);
                reading = 'room';
                await connect(installed);
                await expect((await reopenedWait)?.json()).resolves.toEqual({ kind: 'changed' });
                expect((await resolve(tight.poolId, 'automatic')).json()).toMatchObject({
                    kind: 'resolved', machineId,
                });
            } finally {
                reopened.abort();
                await reopenedWait;
            }
            for (const count of [2, 20]) {
                const before = countPlacementReads();
                const batch = await app.inject({ method: 'POST', url: '/v1/machines/pools/workflow-placement',
                    headers: { authorization: `Bearer ${requesterToken}` },
                    payload: { operation: 'select', ...requesterWorker, poolId: roomy.poolId, requestKeys: Array.from({ length: count }, (_, n) => `item-${n}`) } });
                expect(batch.statusCode, batch.body).toBe(200);
                expect(batch.json()).toMatchObject({ kind: 'selected',
                    results: Array.from({ length: count }, () => ({ kind: 'resolved', machineId })) });
                expect(countPlacementReads() - before).toBe(1);
            }
            const rentalPoolId = randomUUID();
            const preset = await db.managedMachinePreset.create({ data: {
                homeId: 'home', custodianAccountId: owner.id, name: 'Rental',
            } });
            await db.machinePool.create({ data: {
                id: rentalPoolId, accountId: owner.id, name: serializePrivateLabelStoredV1(plainPrivateLabel('Rental pool')),
                presetMembers: { create: { presetId: preset.id, priorityTier: 0, sessionsPerMachine: 1, maximumMachines: 1 } },
            } });
            await db.managedMachine.create({ data: {
                homeId: 'home', custodianAccountId: owner.id, admittedActionRequestId: 'rental-placement',
                admittedInput: {}, launch: {}, retention: {}, wakeOnAcceptedMessage: false,
                machinePoolId: rentalPoolId, presetId: preset.id, enrolledMachineId: machineId, allocation: 'bound',
            } });
            const sessionId = randomUUID();
            await db.session.create({ data: { id: sessionId, tag: sessionId, accountId: owner.id, metadata: '{}',
                active: true, runtimeMachineTarget: { homeId: `srv_${'c'.repeat(32)}`, accountId: owner.id,
                    sessionId, machineId, installationId: randomUUID() } } });
            const rentalPlacement = await post('resolve', ownerToken!, {
                poolId: rentalPoolId, purpose: 'workflow', requestKey: 'rental-worker', startOrigin: 'automatic',
            });
            expect(rentalPlacement.json()).toMatchObject({
                kind: 'waiting_for_capacity', blockers: [{ machineId, reason: 'session_target_reached' }],
            });
            const beforeRentalWait = countPlacementReads();
            let rentalWoke = false;
            const rentalWake = app.inject({ method: 'POST', url: '/v1/machines/pools/workflow-placement',
                headers: { authorization: `Bearer ${ownerToken}` },
                payload: { operation: 'wait', ...ownerWorker, poolId: rentalPoolId, blockers: rentalPlacement.json().blockers },
            }).then(reply => { rentalWoke = true; return reply; });
            await expect.poll(countPlacementReads).toBe(beforeRentalWait + 1);
            expect(rentalWoke).toBe(false);
            await inTx(async tx => {
                await tx.session.update({ where: { id: sessionId }, data: { active: false } });
                await markSessionProjectionRecipientsChanged({ tx, sessionId, usageAccountingChanged: false,
                    followReceiverAvailabilityChanged: true });
            });
            expect((await rentalWake).json()).toEqual({ kind: 'changed' });
            const nextRental = await post('resolve', ownerToken!, {
                poolId: rentalPoolId, purpose: 'workflow', requestKey: 'rental-worker', startOrigin: 'automatic',
            });
            expect(nextRental.json()).toMatchObject({ kind: 'resolved', machineId });

            // Only the rental is online when Home measures the Session target.
            // A second eligible computer can make progress while that target stays full.
            await db.machinePoolMember.create({ data: {
                poolId: rentalPoolId, machineId: joiningMachineId, enabled: true, priorityTier: 0,
            } });
            await db.session.update({ where: { id: sessionId }, data: { active: true } });
            const select = () => app.inject({ method: 'POST', url: '/v1/machines/pools/workflow-placement',
                headers: { authorization: `Bearer ${ownerToken}` },
                payload: { operation: 'select', ...ownerWorker, poolId: rentalPoolId, requestKeys: ['joining-computer'] },
            });
            const beforeJoin = await select();
            const blockers = [{ machineId, reason: 'session_target_reached' }, { machineId: joiningMachineId, reason: 'machine_busy' }];
            expect(beforeJoin.json()).toMatchObject({
                kind: 'selected', results: [{ kind: 'waiting_for_capacity', blockers: expect.arrayContaining(blockers) }],
            });
            const beforeJoinWait = countPlacementReads();
            const controller = new AbortController();
            let joinWoke = false;
            const joinWake = app.inject({ method: 'POST', url: '/v1/machines/pools/workflow-placement',
                headers: { authorization: `Bearer ${ownerToken}` }, signal: controller.signal,
                payload: { operation: 'wait', ...ownerWorker, poolId: rentalPoolId, blockers },
            }).then(reply => { joinWoke = true; return reply; }).catch(() => undefined);
            try {
                await expect.poll(countPlacementReads).toBe(beforeJoinWait + 1);
                expect(joinWoke).toBe(false);
                await connect(client(joiningAuth));
                await expect.poll(() => joinWoke).toBe(true);
                expect((await joinWake)?.json()).toEqual({ kind: 'changed' });
                expect((await select()).json()).toMatchObject({
                    kind: 'selected', results: [{ kind: 'resolved', machineId: joiningMachineId }],
                });
            } finally {
                controller.abort();
            }
        } finally {
            for (const release of releases) release();
            for (const socket of clients) socket.disconnect();
            try { await closeSockets(); } finally { await app.close(); }
        }
    }));
});
