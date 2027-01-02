import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { MachinePoolResolveResultV1Schema } from '@happier-dev/protocol/machines/pools/v1';

import { registerMachinePresetRoutes } from '@/app/api/routes/machines/managed/registerMachinePresetRoutes';
import { registerMachinePoolRoutes } from '@/app/api/routes/machines/pools/registerMachinePoolRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { submitHomeManagedStopInTx } from '@/app/machines/managed/managedMutations';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'e'.repeat(32)}`;
const QUIET_MS = 60_000;

/** Real routes, storage and sweep. The provider that turns a computer off is the boundary. */
describe('a Machine Pool that keeps computers ready', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let owner: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-keep-ready-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
        app = createAuthenticatedTestApp();
        registerMachinePresetRoutes(app);
        registerManagedMachineRoutes(app);
        registerMachinePoolRoutes(app, { io: { in: () => ({ fetchSockets: async () => [] }) } });
        await app.ready();
    }, 120_000);
    afterAll(async () => { await app?.close(); await harness?.close(); });
    beforeEach(async () => {
        await db.managedMachine.deleteMany();
        owner = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    });

    const post = async (path: string, payload: object) => {
        const reply = await app.inject({ method: 'POST', url: path, headers: { 'x-test-user-id': owner }, payload });
        return { status: reply.statusCode, body: reply.json() };
    };
    const member = (presetId: string, keepReadyMachines?: number) => ({ presetId, priorityTier: 0, enabled: true,
        sessionsPerMachine: 1, maximumMachines: 3, ...(keepReadyMachines === undefined ? {} : { keepReadyMachines }) });

    /** A Pool with three computers from one setup, all on and quiet for longer than the setup allows. */
    async function quietPool(keepReadyMachines?: number) {
        const presetId = randomUUID();
        const saved = await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: owner },
            contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: QUIET_MS, effect: 'stop' }, wakeOnAcceptedMessage: true,
            recipients: [], content: { t: 'plain', v: { v: 1, name: 'Cloud', launch: {
                provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' }, schemaVersion: 1, name: 'Cloud', choices: {} } } } });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const poolId = randomUUID();
        const pool = await post('/v1/machines/pools/create', { poolId, name: plainPrivateLabel('Builders'),
            members: [member(presetId, keepReadyMachines)] });
        expect(pool.status, JSON.stringify(pool.body)).toBe(200);
        const placement = MachinePoolResolveResultV1Schema.parse((await post('/v1/machines/pools/resolve', { poolId, requestKey: 'one' })).body);
        if (placement.kind !== 'start_preset') throw new Error('Expected a new computer');
        const ids: string[] = [];
        for (let index = 0; index < 3; index += 1) {
            const started = await post('/v1/machines/managed/controller/admit', { requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
                continuationPresent: false, input: { selection: { kind: 'preset', ...placement.preset, poolId } } });
            expect(started.status, JSON.stringify(started.body)).toBe(200);
            const quietSince = new Date(Date.now() - 5 * QUIET_MS);
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner, installationId: randomUUID(),
                active: true, lastActiveAt: new Date(), managedActivityKind: 'idle', managedActivityIdleSince: quietSince,
                installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
                metadata: encodePlainMachineStoredContent({ host: 'cloud', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/cloud', happyHomeDir: '/home/cloud/.happier' }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
            await db.managedMachine.update({ where: { id: started.body.machine.id }, data: { enrolledMachineId: machine.id,
                creationState: 'active', allocation: 'bound', createdAt: quietSince,
                observation: { observedAt: quietSince.getTime(), availability: 'present', power: 'running', storage: 'retained' } } });
            ids.push(started.body.machine.id);
        }
        return { poolId, presetId, ids };
    }

    /** One pass of the Home over its computers; the ids it turned off. */
    async function sweep(): Promise<string[]> {
        const stopped: string[] = [];
        const onError = vi.fn();
        const worker = startHostedPresetWorker({ redisEnabled: false, onError,
            stopHostedMachine: async ({ managedId }) => { stopped.push(managedId); } });
        try { await worker.settled(); } finally { await worker.stop(); }
        expect(onError.mock.calls).toEqual([]);
        return stopped;
    }

    it('leaves as many quiet computers on as asked, until the number goes back to none', async () => {
        const { poolId, presetId, ids } = await quietPool(1);
        const stopped = await sweep();
        expect(stopped).toHaveLength(2);
        expect(await sweep()).toEqual([]);

        const { body: { pool } } = await post('/v1/machines/pools/get', { poolId });
        expect(pool.members[0]).toMatchObject({ keepReadyMachines: 1 });
        const changed = await post('/v1/machines/pools/update', { poolId, expectedRevision: pool.revision,
            name: plainPrivateLabel('Builders'), members: [member(presetId)] });
        expect(changed.status, JSON.stringify(changed.body)).toBe(200);
        expect(await sweep()).toEqual(ids.filter(id => !stopped.includes(id)));
    });

    it('keeps the same computer ready after a person wakes it and it goes quiet again', async () => {
        const { poolId, presetId, ids: [managedId, ...others] } = await quietPool();
        await db.managedMachine.deleteMany({ where: { id: { in: others } } });
        const { enrolledMachineId } = await db.managedMachine.update({ where: { id: managedId! },
            data: { bootstrapCredentialRef: { kind: 'shared_resource', resourceId: randomUUID(), resourceRevision: 1 } } });
        expect(await sweep()).toEqual([managedId]);
        const stopped = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId! } });
        expect(stopped.observation).toMatchObject({ power: 'stopped' });

        const changeFloor = async (keepReadyMachines?: number) => {
            const { body: { pool } } = await post('/v1/machines/pools/get', { poolId });
            const saved = await post('/v1/machines/pools/update', { poolId, expectedRevision: pool.revision,
                name: plainPrivateLabel('Builders'), members: [member(presetId, keepReadyMachines)] });
            expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        };
        await changeFloor(1);
        const action = { action: 'machines.managed.power.set', requestId: randomUUID(),
            input: { homeId, managedId, intent: 'start', when: 'now', expectedRevision: stopped.intentRevision } };
        const press = (requestId = action.requestId) => post('/v1/machines/managed/controller/admit-control', { ...action, requestId });
        const accepted = await press();
        expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
        expect(accepted.body).toMatchObject({ replayed: false, machine: { id: managedId, enrolledMachineId, desired: 'start' } });

        const onError = vi.fn();
        const wakeStoppedMachine = vi.fn(async () => {
            const replay = await press();
            expect(replay.status, JSON.stringify(replay.body)).toBe(200);
            expect(replay.body).toMatchObject({ replayed: true });
            const pressedAgain = await press(randomUUID());
            expect(pressedAgain.status, JSON.stringify(pressedAgain.body)).toBe(200);
            expect(pressedAgain.body).toMatchObject({ replayed: false, machine: { id: managedId, intentRevision: stopped.intentRevision + 2 } });
        });
        const worker = startHostedPresetWorker({ redisEnabled: false, onError, wakeStoppedMachine });
        try { await worker.settled(); } finally { await worker.stop(); }
        expect(onError.mock.calls).toEqual([]);
        expect(wakeStoppedMachine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ managedId, enrolledMachineId }));
        expect(await db.managedMachine.count({ where: { machinePoolId: poolId } })).toBe(1);

        const running = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId! } });
        expect(running.observation).toMatchObject({ power: 'running' });
        const wokeAt = (running.observation as { observedAt: number }).observedAt;
        const now = wokeAt + 2 * QUIET_MS;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            await db.machine.update({ where: { id: enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(now),
                managedActivityKind: 'idle', managedActivityIdleSince: new Date(wokeAt) } });
            expect(await sweep()).toEqual([]);
            expect(await db.managedMachine.findUnique({ where: { id: managedId! }, select: { desired: true } })).toEqual({ desired: 'start' });

            await changeFloor();
            expect(await sweep()).toEqual([managedId]);
        } finally {
            clock.mockRestore();
        }
    });

    it('does not keep a restricted computer ready, which no later work can use', async () => {
        const { ids: [first, second, usable] } = await quietPool(1);
        for (const id of [first!, second!]) {
            const { enrolledMachineId } = await db.managedMachine.findUniqueOrThrow({ where: { id } });
            await db.machine.update({ where: { id: enrolledMachineId! }, data: { accessClass: 'restricted' } });
        }
        expect((await sweep()).sort()).toEqual([first!, second!].sort());
        expect(await db.managedMachine.findUnique({ where: { id: usable! }, select: { desired: true } })).toEqual({ desired: 'start' });
    });

    it('stops all of them when nothing is kept ready', async () => {
        const { ids } = await quietPool();
        expect((await sweep()).sort()).toEqual([...ids].sort());
    });

    it('keeps nothing on for a preset that was archived', async () => {
        const { presetId, ids } = await quietPool(1);
        await db.managedMachinePreset.update({ where: { id: presetId }, data: { archivedAt: new Date() } });
        expect((await sweep()).sort()).toEqual([...ids].sort());
    });

    it('finishes a stop that was cut off instead of keeping that computer', async () => {
        const { ids: [first, second, third] } = await quietPool(1);
        await db.managedMachine.delete({ where: { id: third! } });
        const cutOff = [first!, second!].sort()[0]!;
        const { intentRevision } = await db.managedMachine.findUniqueOrThrow({ where: { id: cutOff } });
        expect(await inTx(tx => submitHomeManagedStopInTx(tx, cutOff, intentRevision))).toBe(true);
        expect(await sweep()).toEqual([cutOff]);
        expect(await sweep()).toEqual([]);
    });

    it('lets a person turn off the one that is kept ready', async () => {
        const { ids } = await quietPool(3);
        expect(await sweep()).toEqual([]);
        await db.managedMachine.update({ where: { id: ids[0]! }, data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 } } });
        expect(await sweep()).toEqual([ids[0]]);
        expect(await sweep()).toEqual([]);
    });
});
