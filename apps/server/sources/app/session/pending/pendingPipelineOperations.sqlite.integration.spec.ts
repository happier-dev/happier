import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { readSessionMemoryPushedFactsV1 } from '@happier-dev/protocol/changes';
import { db, getActivePrismaRuntime } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { eventRouter } from '@/app/events/eventRouter';
import { publishSessionTurnMutationUpdate } from '@/app/session/turns/publishSessionTurnMutationUpdate';
import { readSessionDetail } from '@/app/api/routes/session/registerSessionListingRoutes';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { parseAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { discardPendingMessage, enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from './pendingMessageService';

const SERVER_IDENTITY_ID = 'srv_01234567890123456789012345678901';
const authentication = createPresentUserSessionAccessAuthentication();

/** Prisma operations per hot-turn event on the shipped SQLite light server (real IO, observed at Prisma's request adapter). */
describe('pending pipeline operations per turn event (real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pending-pipeline-ops-', initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });
    afterEach(() => { harness.resetEnv(); });

    /** The turn harness shape: an owner's Session placed on the owner's own installed Machine. */
    async function placedSession() {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: true } });
        await db.accessKey.create({ data: { accountId: owner.id, sessionId: session.id, machineId: machine.id, data: 'private-key-ciphertext' } });
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: {
            homeId: SERVER_IDENTITY_ID, accountId: owner.id, sessionId: session.id, machineId: machine.id, installationId: machine.installationId,
        } } });
        return { owner, machine, session };
    }

    /** Operations caused by `run`, attributed by async context (as the live per-context counter does), so a prior event's after-commit work is excluded. */
    async function operations<T>(run: () => Promise<T>): Promise<{ result: T; operations: string[] }> {
        const observed: string[] = [];
        const context = new AsyncLocalStorage<true>();
        const stop = observeSqliteRequests({ before: request => {
            if (context.getStore()) observed.push(`${request.model ?? 'raw'}.${request.action}`);
        } });
        try {
            return { result: await context.run(true, run), operations: observed };
        } finally { stop(); }
    }

    function send(f: Awaited<ReturnType<typeof placedSession>>) {
        return enqueuePendingMessage({ actorUserId: f.owner.id, authentication, sessionId: f.session.id, localId: randomUUID(),
            requestedAction: { v: 1, kind: 'send_now' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } } });
    }

    const count = (operations: readonly string[], predicate: (operation: string) => boolean) => operations.filter(predicate).length;
    const placementRead = (operation: string) => /^(Machine|ManagedMachine|AccessKey)\./.test(operation);
    const sessionRead = (operation: string) => operation.startsWith('Session.find');

    it('sends one message deciding the Machine target once', async () => {
        const f = await placedSession();
        await send(f);
        const measured = await operations(() => send(f));
        expect(measured.result).toMatchObject({ ok: true, activationTarget: { machinePublication: { target: { machineId: f.machine.id } } } });
        console.info('PENDING_SEND_OPS', measured.operations.length, JSON.stringify(measured.operations));
        // The lock audience reads stored placement and its controllers once (single writer: nothing to re-check);
        // Machine admission runs once under the lock and arming reuses it. RED (HEAD 16752d681eb): 26 placement reads.
        expect(count(measured.operations, placementRead)).toBe(7);
        // One read of each retained row for the localId serves reply, suppression and idempotency checks. RED: 4 + 2.
        expect(count(measured.operations, operation => operation === 'SessionMessage.findUnique')).toBe(1);
        // Reservation reads the counter inside its update and arming uses the locked Session projection.
        expect(count(measured.operations, sessionRead)).toBe(6);
    });

    it('applies one turn status update from one Session read', async () => {
        const f = await placedSession();
        const turnId = `turn-${randomUUID()}`;
        const begun = await operations(() => applySessionTurnMutation({ actorUserId: f.owner.id, authentication, mutation: {
            v: 1, sessionId: f.session.id, mutationId: randomUUID(), action: 'begin', turnId, observedAt: Date.now() - 1_000 } }));
        expect(begun.result).toMatchObject({ ok: true, didApply: true });
        // The Turn's Team credential witness reads every delivery route's binding in one read. RED (HEAD 660e99616d9): 3.
        expect(count(begun.operations, operation => operation.startsWith('SessionTeamCredentialBinding.'))).toBe(1);
        const measured = await operations(() => applySessionTurnMutation({ actorUserId: f.owner.id, authentication, mutation: {
            v: 1, sessionId: f.session.id, mutationId: randomUUID(), action: 'complete', turnId, observedAt: Date.now() } }));
        expect(measured.result).toMatchObject({ ok: true, didApply: true, latestTurnStatus: 'completed' });
        if (!measured.result.ok) throw new Error('Expected the turn status update to apply');
        const appliedResult = measured.result;
        const published = await operations(() => publishSessionTurnMutationUpdate({ sessionId: f.session.id, actorUserId: f.owner.id,
            result: appliedResult }));
        console.info('TURN_STATUS_OPS', measured.operations.length, JSON.stringify(measured.operations), JSON.stringify(published.operations));
        // The after-commit push uses the committed update's own recipient projection. RED (HEAD 660e99616d9): 1 Session read.
        expect(count(published.operations, sessionRead)).toBe(0);
        // Context, storage authority and turn facts share one locked read; the update returns the publication
        // fields; notify-once acceptance stops at one witness read when nobody holds one. RED: 7 Session reads, 4 Account ops.
        // The change row links the Session the update just wrote without an existence read. RED (HEAD 660e99616d9): 2.
        expect(count(measured.operations, sessionRead)).toBe(1);
        expect(count(measured.operations, operation => operation.startsWith('Account.'))).toBe(2);
    });

    it('materializes, settles and accepts one Pending input reading its retained row once per decision', async () => {
        const f = await placedSession();
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } } as const;
        const localId = randomUUID();
        expect(await enqueuePendingMessage({ actorUserId: f.owner.id, authentication, sessionId: f.session.id, localId,
            requestedAction: { v: 1, kind: 'send_now' }, content })).toMatchObject({ ok: true });
        const binding = { accountId: f.owner.id, sessionId: f.session.id, machineId: f.machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const materialized = await operations(() => materializeNextPendingMessage({ actorUserId: f.owner.id, sessionId: f.session.id,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority }));
        expect(materialized.result).toMatchObject({ ok: true, didMaterialize: true });
        const settled = await operations(() => settlePendingInputAdmission({ actorUserId: f.owner.id, sessionId: f.session.id,
            localId, publisherAuthority, decision: { kind: 'admit', finalContent: content } }));
        expect(settled.result).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
        const accepted = await operations(() => resolveAcceptedPendingDelivery({ actorUserId: f.owner.id, sessionId: f.session.id,
            localId, publisherAuthority }));
        expect(accepted.result).toMatchObject({ ok: true, didResolve: true });
        console.info('MATERIALIZE_OPS', materialized.operations.length, JSON.stringify(materialized.operations));
        console.info('SETTLE_OPS', settled.operations.length, JSON.stringify(settled.operations));
        console.info('ACCEPTED_OPS', accepted.operations.length, JSON.stringify(accepted.operations));
        const pendingRowRead = (operation: string) => operation === 'SessionPendingMessage.findUnique';
        // One read of the fenced Session row serves admission, rejoin and the drain decision (the other three are the
        // publisher fence, the activation reconcile and the post-update publication read). RED (HEAD e4edd8f0a7d): 7.
        expect(count(materialized.operations, operation => /^Session\.findUnique(OrThrow)?$/.test(operation))).toBe(5);
        // The retained row: one read under the lock that also serves domain validation and the reply check, and
        // one custody carry onto the Message. SQLite's fence locks no rows, so it runs no lock-audience census
        // and reads no row before it. RED: 6, then 3 (HEAD 3ba6310f489).
        expect(count(settled.operations, pendingRowRead)).toBe(2);
        // The publisher-authority read carries the owner and encryption mode the settlement decides from (the
        // others: the mutation's own Session reads and two change-row links). RED (HEAD 3ba6310f489): 6.
        expect(count(settled.operations, operation => /^Session\.findUnique(OrThrow)?$/.test(operation))).toBe(5);
        // The resolved row and one custody carry. RED: 3.
        expect(count(accepted.operations, pendingRowRead)).toBe(2);
    });

    describe('a message still queued by 0.2, which has no admission receipt', () => {
        const prompt = (text: string) => ({ t: 'plain', v: { role: 'user', content: { type: 'text', text } } }) as const;

        /** The 0.2 row as the migration leaves it, a 0.3 message behind it, and the runner that claimed the first. */
        async function claimedReleasedInput() {
            const { owner, machine, session } = await placedSession();
            const context = { actorUserId: owner.id, sessionId: session.id };
            const released = { localId: 'automation:run:released', content: prompt('queued before the upgrade') };
            const later = { localId: randomUUID(), content: prompt('sent after the upgrade') };
            for (const input of [released, later]) {
                expect(await enqueuePendingMessage({ ...context, authentication, localId: input.localId,
                    requestedAction: { v: 1, kind: 'enqueue' }, content: input.content })).toMatchObject({ ok: true });
            }
            const where = { sessionId_localId: { sessionId: session.id, localId: released.localId } };
            await db.sessionPendingMessage.update({ where, data: { inputAdmissionReceipt: getActivePrismaRuntime().DbNull } });
            const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
            const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
                binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
            const publisherAuthority = { ...binding, committedFence: registered.committedFence };
            const claim = () => materializeNextPendingMessage({ ...context, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority });
            const settle = (localId: string, finalContent: ReturnType<typeof prompt>) => settlePendingInputAdmission({ ...context,
                localId, publisherAuthority, decision: { kind: 'admit', finalContent } });
            const expectLaterDelivered = async () => {
                expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: later.localId } });
                expect(await settle(later.localId, later.content)).toMatchObject({ ok: true, result: { status: 'accepted' } });
            };
            expect(await claim()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: released.localId } });
            return { context, owner, session, released, later, where, publisherAuthority, settle, expectLaterDelivered,
                readTranscript: async () => (await db.sessionMessage.findMany({ where: { sessionId: session.id },
                    orderBy: { seq: 'asc' }, select: { localId: true } })).map(row => row.localId) };
        }

        it('is delivered once, before the message behind it', async () => {
            const f = await claimedReleasedInput();
            const { released, later } = f;
            expect(await f.settle(released.localId, released.content)).toMatchObject({ ok: true, result: { status: 'accepted', localId: released.localId } });
            // The runner repeats a settlement whose answer was lost.
            expect(await f.settle(released.localId, released.content)).toMatchObject({ ok: true, result: { status: 'alreadyAccepted' } });
            expect(await resolveAcceptedPendingDelivery({ ...f.context, localId: released.localId, publisherAuthority: f.publisherAuthority }))
                .toMatchObject({ ok: true, didResolve: true });
            await f.expectLaterDelivered();
            expect(await f.readTranscript()).toEqual([released.localId, later.localId]);
        });

        it.each([
            ['changed content', {}, prompt('something else')],
            ['a receipt that is present but invalid', { inputAdmissionReceipt: { v: 1, issuer: 'unknown' } }, null],
            ['a detached Run as its target', { targetExecutionRunId: 'run-1' }, null],
        ] as const)('is refused with %s', async (_case, stored, finalContent) => {
            const f = await claimedReleasedInput();
            await db.sessionPendingMessage.update({ where: f.where, data: stored });
            expect(await f.settle(f.released.localId, finalContent ?? f.released.content)).toMatchObject({ ok: false });
            expect(await f.readTranscript()).toEqual([]);
        });

        it.each(['the runner', 'a person'] as const)('can be removed by %s without delivery', async (actor) => {
            const f = await claimedReleasedInput();
            expect(actor === 'a person'
                ? await discardPendingMessage({ ...f.context, authentication, localId: f.released.localId })
                : await settlePendingInputAdmission({ ...f.context, localId: f.released.localId, publisherAuthority: f.publisherAuthority,
                    decision: { kind: 'reject', code: 'session_input_cancelled' } })).toMatchObject({ ok: true });
            await f.expectLaterDelivered();
            expect(await f.readTranscript()).toEqual([f.later.localId]);
        });

        it('is shown as blocked when another person wrote it, and lets the message behind it through', async () => {
            const f = await claimedReleasedInput();
            const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            await db.sessionPendingMessage.update({ where: f.where, data: { authorAccountId: editor.id } });
            expect(await f.settle(f.released.localId, f.released.content)).toMatchObject({ ok: true, result: { status: 'held' } });
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: f.where, select: { status: true, deliveryState: true,
                deliveryBlockedReason: true, authorAccountId: true, inputAdmissionReceipt: true } })).toEqual({ status: 'queued', deliveryState: 'blocked',
                deliveryBlockedReason: 'session_input_target_unavailable', authorAccountId: editor.id, inputAdmissionReceipt: null });
            await f.expectLaterDelivered();
            expect(await f.readTranscript()).toEqual([f.later.localId]);
        });
    });

    it('publishes the locality and Session audience for Pending admission and terminal delivery', async () => {
        const { owner, machine, session } = await placedSession();
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prompt' } } } as const;
        const localId = randomUUID();
        const context = { actorUserId: owner.id, sessionId: session.id };
        expect(await enqueuePendingMessage({ ...context, authentication, localId,
            requestedAction: { v: 1, kind: 'send_now' }, content })).toMatchObject({ ok: true });
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the placed publisher to be admitted');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        expect(await materializeNextPendingMessage({ ...context, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready', publisherAuthority })).toMatchObject({ ok: true, didMaterialize: true });
        const readChange = () => db.accountChange.findUniqueOrThrow({ where: {
            accountId_kind_entityId: { accountId: owner.id, kind: 'session', entityId: session.id },
        } });
        const beforeSettlement = await readChange();
        const publish = vi.spyOn(eventRouter, 'emitUpdate');
        try {
            expect(await settlePendingInputAdmission({ ...context, localId, publisherAuthority,
                decision: { kind: 'admit', finalContent: content } })).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
            const settlement = await readChange();
            expect(await resolveAcceptedPendingDelivery({ ...context, localId, publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
            const delivered = await readChange();
            expect([
                readSessionMemoryPushedFactsV1(settlement, beforeSettlement.cursor),
                readSessionMemoryPushedFactsV1(delivered, settlement.cursor),
            ]).toMatchObject([
                { transcriptSeq: 1, localityUnchanged: true },
                { transcriptSeq: 1, localityUnchanged: true },
            ]);
            const wakes = publish.mock.calls.flatMap(([event]) => event.userId === owner.id && event.payload.body.t === 'account-change'
                && event.payload.body.entityIds?.includes(session.id) ? [event.payload.body] : []);
            expect(wakes).toMatchObject([
                { rowFactsPushedSessionId: session.id },
                { rowFactsPushedSessionId: session.id },
            ]);
        } finally {
            publish.mockRestore();
        }
    });

    it('reads the Session runner snapshot without viewer or launch facts', async () => {
        const f = await placedSession();
        const storedContentCompatibility = evaluateAccountStoredContentCompatibility(
            parseAccountStoredContentCompatibilityHttpHeadersV1(currentAccountStoredContentCompatibilityHeaders));
        const full = await operations(() => readSessionDetail({ userId: f.owner.id, sessionId: f.session.id, authentication, storedContentCompatibility }));
        const snapshot = await operations(() => readSessionDetail({ userId: f.owner.id, sessionId: f.session.id, authentication,
            storedContentCompatibility, runtimeSnapshot: true }));
        console.info('DRAIN_READ_OPS', full.operations.length, snapshot.operations.length, JSON.stringify(snapshot.operations));
        if (full.result.status !== 200 || snapshot.result.status !== 200) throw new Error('Expected both detail reads to succeed');
        const { viewer: _viewer, lastViewedSessionSeq: _seq, unreadSince: _unread, hasOtherNamedCollaborator: _named,
            acceptedTeamCredentialBinding: _binding, receivedRuleCount: _rules, ...shared } = full.result.body.session;
        // The runner's consumed state is identical; personal and launch facts are absent rather than defaulted.
        expect(snapshot.result.body.session).toEqual(shared);
        expect(snapshot.result.body.session).not.toHaveProperty('viewer');
        // RED (HEAD): the runner read loaded the viewer's rule KV, Discussions, failure sequence and named collaborators,
        // and the owner's launch bindings and activation (15 ops; GREEN 7).
        expect(snapshot.operations.filter(operation => /^(UserKVStore|Discussion|SessionTeamCredentialBinding|SessionGrant)\./.test(operation)))
            .toEqual([]);
        expect(snapshot.operations).toHaveLength(7);
    });
});
