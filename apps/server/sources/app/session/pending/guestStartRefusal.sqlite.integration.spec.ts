import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { SessionPendingRequesterBootstrapResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { eventRouter } from '@/app/events/eventRouter';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { mapPendingActivationFailureDetails } from './pendingActivationAuthorization';
import { enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from './pendingMessageService';

describe('a computer says that it cannot start a guest Session', () => {
    const homeId = 'srv_01234567890123456789012345678901';
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-guest-start-refusal-', initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

    async function computer(ownerId: string, guestId?: string) {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: ownerId, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        if (guestId) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: ownerId, machineId: machine.id,
            principal: { kind: 'account', accountId: guestId }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        return { id: machine.id, installationId: machine.installationId! };
    }

    /** A stopped Session that ran on this computer before. */
    async function stoppedSession(personId: string, place: Readonly<{ id: string; installationId: string }>, ran = true) {
        const session = await db.session.create({ data: { accountId: personId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: personId, sessionId: session.id,
            machineId: place.id, data: 'private-key-ciphertext' }))).toMatchObject({ ok: true });
        if (ran) await recordComputer(session.id, personId, place, 1n);
        return session.id;
    }

    /** What the Home records of a Session's computer: named at a signed birth, counted up by each runner that connects. */
    const recordComputer = (sessionId: string, personId: string, place: Readonly<{ id: string; installationId: string }>, runners: bigint) =>
        db.session.update({ where: { id: sessionId }, data: { publisherGeneration: runners, runtimeMachineTarget: { homeId, accountId: personId,
            sessionId, machineId: place.id, installationId: place.installationId } } });

    async function send(personId: string, sessionId: string, machineId: string) {
        const requestId = randomUUID();
        expect(await enqueuePendingMessage({ actorUserId: personId, authentication: createPresentUserSessionAccessAuthentication(), sessionId,
            localId: requestId, targetMachineId: machineId, requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'private-prompt' } } } })).toMatchObject({ ok: true });
        const { pendingActivationRequestedAt } = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
        return { sessionId, requestId, requestedAt: pendingActivationRequestedAt!.getTime() };
    }

    async function ask(ownerId: string, place: Readonly<{ id: string; installationId: string }>, request: object) {
        const socket = createFakeSocket({
            data: { clientType: 'machine-scoped', machineId: place.id, authAuthority: 'present_user',
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: place.installationId } });
        // The proven socket is the system boundary; admission and storage remain real.
        machineUpdateHandler(ownerId, socket as unknown as Socket, {
            operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        let answer: unknown;
        await getSocketHandler(socket, 'session-pending-requester-bootstrap-v1')({ v: 1, ...request }, (value: unknown) => { answer = value; });
        return answer;
    }
    const waiting = { operation: 'list_waiting_starts' };
    const refuse = (start: object) => ({ operation: 'refuse_start', ...start });
    const refused = { v: 1, ok: false };

    async function state({ sessionId, requestId }: Readonly<{ sessionId: string; requestId: string }>) {
        const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
        const message = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: requestId } } });
        return { start: session.pendingActivationStatus, message: message.status, delivery: message.deliveryState, reason: message.deliveryBlockedReason };
    }
    const stillWaiting = { start: 'waiting', message: 'queued', delivery: null, reason: null };
    async function changeAccess(ownerId: string, guestId: string, machineId: string, accessClass: 'full' | 'restricted') {
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: ownerId, machineId,
            principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass }))).toMatchObject({ kind: 'saved' });
    }

    it.each([
        { before: 'restricted', after: 'full' },
        { before: 'full', after: 'restricted' },
    ] as const)('offers the same waiting input to the last computer after $before becomes $after', async ({ before, after }) => {
        const [owner, guest] = [await account(), await account()];
        const place = await computer(owner.id, guest.id);
        const otherPlace = await computer(owner.id, guest.id);
        await changeAccess(owner.id, guest.id, place.id, before);
        const sessionId = await stoppedSession(guest.id, place);
        const first = await send(guest.id, sessionId, place.id);
        const second = await send(guest.id, sessionId, place.id);
        const other = await send(guest.id, await stoppedSession(guest.id, otherPlace), otherPlace.id);
        const starts = SessionPendingRequesterBootstrapResponseV1Schema.parse(await ask(owner.id, place, waiting));
        if (!('waitingStarts' in starts) || starts.waitingStarts.length !== 1) throw new Error('Expected one waiting start');
        const [start] = starts.waitingStarts;
        const emit = vi.spyOn(eventRouter, 'emitEphemeral');
        try {
            await changeAccess(owner.id, guest.id, place.id, after);
            await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({
                userId: owner.id,
                recipientFilter: { type: 'machine-only', machineId: place.id },
                payload: { type: 'pending-activation-requested', requestId: start!.requestId, requestedAt: start!.requestedAt,
                    pendingVersion: expect.any(Number), target: { accountId: guest.id, homeId, sessionId,
                        machineId: place.id, installationId: place.installationId } },
            }));
            const offers = emit.mock.calls.map(([event]) => event.payload).filter(payload => payload.type === 'pending-activation-requested');
            expect(offers).toEqual([expect.objectContaining({ requestId: start!.requestId })]);
        } finally {
            emit.mockRestore();
        }
        const rows = await db.sessionPendingMessage.findMany({ where: { sessionId }, orderBy: { position: 'asc' } });
        expect(rows.map(row => row.localId)).toEqual([first.requestId, second.requestId]);
        expect(rows.every(row => row.status === 'queued' && row.deliveryState === null)).toBe(true);
        expect(await state(other)).toEqual(stillWaiting);
    });

    it('explains why two inputs still cannot start after Full returns and this computer keeps nothing', async () => {
        const [owner, guest] = [await account(), await account()];
        const place = await computer(owner.id, guest.id);
        const sessionId = await stoppedSession(guest.id, place);
        await changeAccess(owner.id, guest.id, place.id, 'restricted');
        const first = await send(guest.id, sessionId, place.id);
        const second = await send(guest.id, sessionId, place.id);
        await changeAccess(owner.id, guest.id, place.id, 'full');
        const starts = SessionPendingRequesterBootstrapResponseV1Schema.parse(await ask(owner.id, place, waiting));
        if (!('waitingStarts' in starts) || !starts.waitingStarts[0]) throw new Error('Expected a waiting start');
        const { accountId: _accountId, ...start } = starts.waitingStarts[0];
        expect(await ask(owner.id, place, refuse(start))).toEqual({ v: 1, ok: true });
        const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
        expect(mapPendingActivationFailureDetails(session)).toEqual({ reason: 'identity-unavailable' });
        const rows = await db.sessionPendingMessage.findMany({ where: { sessionId }, orderBy: { position: 'asc' } });
        expect(rows.map(row => row.localId)).toEqual([first.requestId, second.requestId]);
        for (const row of rows) expect(row).toMatchObject({
            status: 'queued', deliveryState: null,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'private-prompt' } } },
        });

        // The guest starts on the same computer. Its publisher must take the original queue, without resending either input.
        const binding = { accountId: guest.id, sessionId, machineId: place.id };
        const registered = await createSessionPublisherPresence().registerPublisher({
            socket: {}, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 },
        });
        if (registered.status !== 'registered') throw new Error('Expected the original computer to publish');
        const publisher = { actorUserId: guest.id, sessionId,
            publisherAuthority: { ...binding, committedFence: registered.committedFence } };
        const take = () => materializeNextPendingMessage({ ...publisher, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
        for (const localId of [first.requestId, second.requestId]) {
            const claim = await take();
            expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
            if (!claim.ok || !claim.didMaterialize) throw new Error('Expected the next input');
            expect(await settlePendingInputAdmission({ ...publisher, localId,
                decision: { kind: 'admit', finalContent: claim.message.content } }))
                .toMatchObject({ ok: true, result: { status: 'accepted', localId } });
            expect(await resolveAcceptedPendingDelivery({ ...publisher, localId })).toMatchObject({ ok: true, didResolve: true });
        }
        expect(await take()).toMatchObject({ ok: true, didMaterialize: false, pendingCount: 0 });
        const transcript = await db.sessionMessage.findMany({ where: { sessionId }, orderBy: { seq: 'asc' }, select: { localId: true } });
        expect(transcript.map(row => row.localId)).toEqual([first.requestId, second.requestId]);
    });
    it('only accepts the current waiting start for a stopped Session', async () => {
        const [owner, guest] = [await account(), await account()];
        const place = await computer(owner.id, guest.id);
        const sessionId = await stoppedSession(guest.id, place);
        const first = await send(guest.id, sessionId, place.id);
        const list = await ask(owner.id, place, waiting);
        expect(list).toEqual({ v: 1, ok: true, waitingStarts: [{ ...first, accountId: guest.id }] });
        expect(await ask(owner.id, place, refuse({ ...first, requestId: randomUUID() }))).toEqual(refused);
        expect(await ask(owner.id, place, refuse({ ...first, requestedAt: first.requestedAt - 1 }))).toEqual(refused);
        expect(await state(first)).toEqual(stillWaiting);
    });

    it('neither names nor ends a start that is not meant for exactly this computer', async () => {
        const [owner, guest] = [await account(), await account()];
        const [place, other] = [await computer(owner.id, guest.id), await computer(owner.id, guest.id)];
        const start = await send(guest.id, await stoppedSession(guest.id, place), place.id);
        for (const asking of [other, { ...place, installationId: randomUUID() }, { ...other, installationId: place.installationId }]) {
            expect(await ask(owner.id, asking, waiting)).not.toMatchObject({ waitingStarts: [expect.anything()] });
            expect(await ask(owner.id, asking, refuse(start))).toEqual(refused);
        }
        expect(await ask(owner.id, other, refuse({ ...start, machineId: place.id }))).toEqual(refused);
        expect(await state(start)).toEqual(stillWaiting);
    });

    it.each(['restricted', 'full'] as const)('reports missing local start with %s access without affecting another requester', async accessClass => {
        const [owner, guest, otherGuest] = await Promise.all([account(), account(), account()]);
        const place = await computer(owner.id, guest.id);
        const sessionId = await stoppedSession(guest.id, place);
        await changeAccess(owner.id, otherGuest.id, place.id, accessClass);
        const otherSessionId = await stoppedSession(otherGuest.id, place);
        await changeAccess(owner.id, guest.id, place.id, accessClass);
        await changeAccess(owner.id, otherGuest.id, place.id, 'full');
        await send(guest.id, sessionId, place.id);
        const second = await send(guest.id, sessionId, place.id);
        const other = await send(otherGuest.id, otherSessionId, place.id);
        const reported = SessionPendingRequesterBootstrapResponseV1Schema.parse(await ask(owner.id, place, waiting));
        const current = 'waitingStarts' in reported && reported.waitingStarts.find(start => start.sessionId === sessionId);
        if (!current) throw new Error('Expected the waiting start for the stopped Session');
        const { requestId, requestedAt } = current;
        expect(await ask(owner.id, place, refuse({ requestId, requestedAt, sessionId: otherSessionId }))).toEqual(refused);
        expect(await state(other)).toEqual(stillWaiting);
        const reportedMissing = await ask(owner.id, place, refuse({ requestId, requestedAt, sessionId }));
        expect(reportedMissing).toEqual({ v: 1, ok: true });
        expect(await state(other)).toEqual(stillWaiting);
        expect(await state(current)).toEqual({
            start: 'failed',
            message: 'queued',
            delivery: 'blocked',
            reason: 'session_input_target_unavailable',
        });
        expect(await state(second)).toMatchObject({ start: 'failed', message: 'queued' });
        const projection = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
        expect(mapPendingActivationFailureDetails(projection)).toEqual({ reason: 'identity-unavailable' });
        const retained = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: requestId } } });
        expect(retained.content).toEqual({ t: 'plain', v: { role: 'user', content: { type: 'text', text: 'private-prompt' } } });
        await db.session.update({ where: { id: sessionId }, data: { active: true, publisherGeneration: { increment: 1 } } });
        const retry = await send(guest.id, sessionId, place.id);
        expect(await ask(owner.id, place, refuse(current))).toEqual(refused);
        expect(await state(retry)).toMatchObject({ message: 'queued', delivery: null, reason: null });
    });

    it('leaves a first start that is still on its way, and a moved Session that has not started here yet, alone', async () => {
        const [owner, guest] = [await account(), await account()];
        const [place, former] = [await computer(owner.id, guest.id), await computer(owner.id, guest.id)];
        const born = await send(guest.id, await stoppedSession(guest.id, place, false), place.id);
        await recordComputer(born.sessionId, guest.id, place, 0n);
        const moved = await send(guest.id, await stoppedSession(guest.id, place, false), place.id);
        await recordComputer(moved.sessionId, guest.id, former, 1n);
        expect(await ask(owner.id, place, waiting)).toEqual({ v: 1, ok: true, waitingStarts: [] });
        for (const start of [born, moved]) {
            expect(await ask(owner.id, place, refuse(start))).toEqual(refused);
            expect(await state(start)).toEqual(stillWaiting);
        }
    });

    it("leaves the owner's own Session, a running one and one that never ran here alone", async () => {
        const [owner, guest] = [await account(), await account()];
        const place = await computer(owner.id, guest.id);
        const own = await send(owner.id, await stoppedSession(owner.id, place), place.id);
        const unborn = await send(guest.id, await stoppedSession(guest.id, place, false), place.id);
        const running = await send(guest.id, await stoppedSession(guest.id, place), place.id);
        await db.session.update({ where: { id: running.sessionId }, data: { active: true } });
        expect(await ask(owner.id, place, waiting)).toEqual({ v: 1, ok: true, waitingStarts: [] });
        for (const start of [own, unborn, running]) {
            expect(await ask(owner.id, place, refuse(start))).toEqual(refused);
            expect(await state(start)).toEqual(stillWaiting);
        }
    });
});
