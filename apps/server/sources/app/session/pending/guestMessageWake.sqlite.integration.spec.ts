import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';

describe('a message from a person who may steer a stopped Session', () => {
    const homeId = 'srv_01234567890123456789012345678901';
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-guest-message-wake-', initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

    /** The owner's stopped Session on a computer, and a person they shared it with. */
    async function shared(input: Readonly<{ level?: 'edit' | 'view'; online?: boolean; running?: boolean;
        computerOf?: 'owner' | 'somebody else'; cloud?: Readonly<{ wakes: boolean }> }> = {}) {
        const [owner, guest] = [await account(), await account()];
        const custodian = input.computerOf === 'somebody else' ? await account() : owner;
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id, installationId: randomUUID(),
            active: input.online ?? true, lastActiveAt: new Date(),
            metadata: encodePlainMachineStoredContent({ host: 'studio', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        if (custodian !== owner) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account', accountId: owner.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        if (input.cloud) await db.managedMachine.create({ data: { homeId, custodianAccountId: owner.id, admittedActionRequestId: randomUUID(), admittedInput: {},
            allocation: 'bound', enrolledMachineId: machine.id, launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Studio', choices: {} },
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} }, desired: 'start',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: input.cloud.wakes,
            observation: { observedAt: Date.now(), availability: 'present', power: 'running', storage: 'retained' } } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            active: input.running ?? false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: owner.id, sessionId: session.id,
            machineId: machine.id, data: 'opaque' }))).toMatchObject({ ok: true });
        await db.session.update({ where: { id: session.id }, data: { publisherGeneration: 1n, runtimeMachineTarget: { homeId, accountId: owner.id,
            sessionId: session.id, machineId: machine.id, installationId: machine.installationId! } } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
            accountId: guest.id, accessLevel: input.level ?? 'edit', canApprovePermissions: false } });
        const request = async (personId: string, method: 'POST' | 'PATCH' | 'GET', path: string, payload?: object) => {
            let answer = { status: 0, body: '' };
            await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                const response = await app.inject({ method, url: `/v2/sessions/${session.id}/pending${path}`,
                    headers: { 'x-test-user-id': personId }, ...(payload ? { payload } : {}) });
                answer = { status: response.statusCode, body: response.body };
            });
            return answer;
        };
        const send = async (personId: string, ask: Readonly<{ resumeWhenAvailable?: boolean }> = { resumeWhenAvailable: true }) => {
            const localId = randomUUID();
            const answer = await request(personId, 'POST', '', { localId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' }, ...ask,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Go on' } } } });
            return { localId, ...answer };
        };
        const start = async () => {
            const row = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            return row.pendingActivationStatus ? { status: row.pendingActivationStatus, message: row.pendingActivationRequestId } : null;
        };
        return { owner, guest, session, request, send, start };
    }

    it('asks the owner\'s own computer for the start, for this person', async () => {
        const chat = await shared();
        const sent = await chat.send(chat.guest.id);
        expect(sent.status, sent.body).toBe(200);
        expect(await chat.start()).toEqual({ status: 'waiting', message: sent.localId });
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: chat.session.id, localId: sent.localId } } });
        expect(row.authorAccountId).toBe(chat.guest.id);
        expect(row.inputAdmissionReceipt).toMatchObject({ actorAccountId: chat.guest.id, sessionRelationship: 'sharedEditor' });
    });

    it.each([
        { given: 'their computer is off', chat: { online: false } },
        { given: 'it runs on somebody else\'s computer', chat: { computerOf: 'somebody else' } },
        { given: 'its cloud computer doesn\'t start for messages', chat: { cloud: { wakes: false } } },
        { given: 'it still runs', chat: { running: true } },
    ] as const)('keeps the message and asks for nothing while $given', async ({ chat: input }) => {
        const chat = await shared(input);
        const sent = await chat.send(chat.guest.id);
        expect(sent.status, sent.body).toBe(200);
        expect(await chat.start()).toBeNull();
    });

    it('asks a running cloud computer that starts for messages', async () => {
        const chat = await shared({ cloud: { wakes: true } });
        const sent = await chat.send(chat.guest.id);
        expect(await chat.start(), sent.body).toEqual({ status: 'waiting', message: sent.localId });
    });

    it('only asks when the sender wants it', async () => {
        const chat = await shared();
        for (const ask of [{}, { resumeWhenAvailable: false }]) expect((await chat.send(chat.guest.id, ask)).status).toBe(200);
        expect(await chat.start()).toBeNull();
    });

    it('takes no message from a person who may only read', async () => {
        const chat = await shared({ level: 'view' });
        expect((await chat.send(chat.guest.id)).status).toBeGreaterThanOrEqual(400);
        expect(await chat.start()).toBeNull();
    });

    it('tells the computer when its owner asks for a guest\'s message, until the guest asks again', async () => {
        const chat = await shared({ online: false });
        const { localId } = await chat.send(chat.guest.id);
        const press = (personId: string) => chat.request(personId, 'PATCH', `/${localId}/action`,
            { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
        const askedByOwner = async () => JSON.parse((await chat.request(chat.owner.id, 'GET', '')).body).pending
            .find((row: { localId: string }) => row.localId === localId).startAskedByOwner;
        expect(await askedByOwner()).toBeUndefined();
        await press(chat.owner.id);
        expect(await chat.start()).toEqual({ status: 'waiting', message: localId });
        expect(await askedByOwner()).toBe(true);
        await db.machine.updateMany({ where: { accountId: chat.owner.id }, data: { active: true, lastActiveAt: new Date() } });
        await press(chat.guest.id);
        expect(await chat.start()).toEqual({ status: 'waiting', message: localId });
        expect(await askedByOwner()).toBeUndefined();
    });

    it('starts nothing for somebody else\'s message, and leaves a start that is on its way', async () => {
        const chat = await shared();
        const waits = await chat.send(chat.owner.id, { resumeWhenAvailable: false });
        const pressed = await chat.request(chat.guest.id, 'PATCH', `/${waits.localId}/action`,
            { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
        expect(await chat.start(), pressed.body).toBeNull();
        const owners = await chat.send(chat.owner.id);
        expect((await chat.send(chat.guest.id)).status).toBe(200);
        expect(await chat.start()).toEqual({ status: 'waiting', message: owners.localId });
    });
});
