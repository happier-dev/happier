import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
    VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@happier-dev/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNT_VOICE_FOLLOW_ACKNOWLEDGE_EVENT_V1, ACCOUNT_VOICE_FOLLOW_OBSERVE_PENDING_EVENT_V1,
    AccountVoiceFollowObservePendingResponseV1Schema } from '@happier-dev/protocol/sessions/follow/accountVoiceFollowTransportV1';
import { SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { createAuthenticatedFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { eventRouter, type ClientConnection } from '@/app/events/eventRouter';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { canCallSessionScopedRpcMethod, canRegisterSessionScopedRpcMethod,
    confirmSessionScopedMachineAccess, resolveSessionScopedSocketBinding, watchSessionScopedMachineAccess } from './sessionScopedBinding';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { accessKeyHandler } from './accessKeyHandler';
import { sessionUpdateHandler } from './sessionUpdateHandler';

/**
 * Counts AccessKey reads at the Prisma boundary (root client and every
 * transaction client). All access, publisher and write owners stay real.
 */
function countAccessKeyReads(): Readonly<{ count: () => number; restore: () => void }> {
    let reads = 0;
    const isRead = (method: string) => /^(find|count|aggregate|groupBy)/.test(method);
    const countDelegate = <T extends object>(delegate: T): T => new Proxy(delegate, { get(model, method) {
        const execute: unknown = Reflect.get(model, method);
        if (typeof execute !== 'function' || typeof method !== 'string') return execute;
        return (...args: unknown[]) => { if (isRead(method)) reads += 1; return Reflect.apply(execute, model, args); };
    } });
    const countRaw = (query: unknown) => { if (typeof query === 'string' && /"AccessKey"/.test(query)) reads += 1; };
    const proxyClient = <T extends object>(client: T): T => new Proxy(client, { get(owner, property, receiver) {
        const value: unknown = Reflect.get(owner, property, receiver);
        if (property === 'accessKey' && value && typeof value === 'object') return countDelegate(value);
        if ((property === '$queryRawUnsafe' || property === '$executeRawUnsafe') && typeof value === 'function') {
            return (...args: unknown[]) => { countRaw(args[0]); return Reflect.apply(value, owner, args); };
        }
        return value;
    } });
    const originalTransaction = db.$transaction;
    db.$transaction = new Proxy(originalTransaction, { apply(target, receiver, args) {
        const operation: unknown = args[0];
        if (typeof operation !== 'function') return Reflect.apply(target, receiver, args);
        return Reflect.apply(target, receiver, [async (tx: Tx) => Reflect.apply(operation, undefined, [proxyClient(tx)]), ...args.slice(1)]);
    } });
    const accessKey = db.accessKey;
    const methods = ['findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'findMany', 'count'] as const;
    const originals = methods.map(method => [method, Reflect.get(accessKey, method)] as const);
    for (const [method, original] of originals) {
        Object.defineProperty(accessKey, method, { configurable: true, writable: true,
            value: (...args: unknown[]) => { reads += 1; return Reflect.apply(original as (...a: unknown[]) => unknown, accessKey, args); } });
    }
    return {
        count: () => reads,
        restore: () => {
            db.$transaction = originalTransaction;
            for (const [method, original] of originals) {
                Object.defineProperty(accessKey, method, { configurable: true, writable: true, value: original });
            }
        },
    };
}

describe('Admitted Session publisher after Machine grant withdrawal', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-publisher-admitted-work-', initAuth: true,
            initEncrypt: false, initFiles: false, env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_publisher-admitted-work',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true' } });
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    it('reads no Machine access per publisher event and keeps per-request admissions refused for the withdrawn guest', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            metadata: encodePlainMachineStoredContent({ host: 'admitted-work', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: randomUUID(), operationProtocolCapabilities: {
                requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2, 3] },
            }, operationProtocolCapabilitiesRevision: 1 } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: 'view' })))
            .toMatchObject({ kind: 'saved' });
        const session = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: false } });
        await db.accessKey.create({ data: { accountId: guest.id, machineId: machine.id,
            sessionId: session.id, data: 'guest-binding' } });
        const binding = { accountId: guest.id, machineId: machine.id, sessionId: session.id };
        const admitted = await resolveSessionScopedSocketBinding({ userId: guest.id, ...binding });
        if (!admitted.ok) throw new Error('Publisher admission failed');
        // Socket.IO is the transport boundary; the guest's UI socket stays connected throughout.
        const socket = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'session-scoped', userId: guest.id,
            authTokenKind: 'account',
            sessionScopedBinding: admitted.binding } }), { disconnect: () => { socket.connected = false; } });
        const connection: ClientConnection = { connectionType: 'session-scoped', userId: guest.id,
            machineId: machine.id, sessionId: session.id, socket: socket as unknown as Socket };
        const uiSocket = createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped' } });
        const uiConnection: ClientConnection = { connectionType: 'user-scoped', userId: guest.id,
            socket: uiSocket as unknown as Socket };
        const presence = createSessionPublisherPresence();
        sessionUpdateHandler(guest.id, connection.socket, connection, { presence, binding });
        accessKeyHandler(guest.id, connection.socket, connection);
        eventRouter.clearIo();
        eventRouter.addConnection(guest.id, connection);
        // The connect owner's push subscription and post-join confirmation (api/socket.ts).
        const releaseAccessWatch = watchSessionScopedMachineAccess({ socket: socket as unknown as Socket, accountId: guest.id,
            onMachineAccessLoss: listener => eventRouter.onMachineAccessLoss(listener) });
        await confirmSessionScopedMachineAccess({ socket: socket as unknown as Socket, accountId: guest.id });
        eventRouter.addConnection(guest.id, uiConnection);
        const emit = async (event: string, payload: unknown) => {
            const acks: unknown[] = [];
            await getSocketHandler(socket, event)(payload, (ack: unknown) => acks.push(ack));
            return acks;
        };
        const activity = (state: 'active' | 'idle') => emit('session-runtime-activity-snapshot', { sessionId: session.id,
            mutationId: randomUUID(), snapshot: { state, activeCount: state === 'active' ? 1 : 0 } });
        const reply = (localId: string, text: string) => emit(SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1, { v: 1,
            sessionId: session.id, localId, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text } } },
            createdAt: 1, updatedAt: 1, provenance: { kind: 'non_dependent', source: 'external' } });
        const observeFollow = () => emit(SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1, { v: 1, sessionId: session.id });
        try {
            expect(await emit('access-key-get', { sessionId: session.id, machineId: machine.id }))
                .toMatchObject([{ ok: true, accessKey: { data: 'guest-binding' } }]);
            expect(await activity('active')).toEqual([expect.objectContaining({ status: 'applied' })]);
            const counter = countAccessKeyReads();
            let publisherEventReads: number;
            try {
                for (let index = 0; index < 7; index += 1) {
                    expect.soft(await reply(`reply-${index}`, `chunk ${index}`)).toEqual([expect.objectContaining({ ok: true })]);
                    expect.soft(await observeFollow()).toEqual([expect.not.objectContaining({ error: 'forbidden' })]);
                    if (index < 6) expect.soft(await activity(index % 2 === 0 ? 'idle' : 'active')).toHaveLength(1);
                }
                publisherEventReads = counter.count();
            } finally { counter.restore(); }
            // 20 publisher events of the admitted Session: 7 transcript, 7 Follow observations, 6 activity snapshots.
            expect(publisherEventReads).toBe(0);

            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                machineId: machine.id, principal: { kind: 'account', accountId: guest.id } })))
                .toMatchObject({ kind: 'removed' });
            expect(uiSocket.connected).toBe(true);
            expect(socket.connected).toBe(true);
            // Per-request admissions of new work stay: Session-scoped RPC call and Session access-key read.
            // The withdrawal arrived as the access owner's push: refused without an AccessKey read.
            const refusalCounter = countAccessKeyReads();
            try {
                expect(await canCallSessionScopedRpcMethod({ socket: socket as unknown as Socket, accountId: guest.id,
                    method: `${session.id}:execution.run.start` })).toBe(false);
                expect(refusalCounter.count()).toBe(0);
            } finally { refusalCounter.restore(); }
            expect(await emit('access-key-get', { sessionId: session.id, machineId: machine.id }))
                .toEqual([{ ok: false, error: 'Forbidden' }]);
            // The admitted publisher's next events are accepted.
            expect(await reply('after-withdrawal', 'still finishing')).toEqual([expect.objectContaining({ ok: true })]);
            expect(await observeFollow()).toEqual([expect.not.objectContaining({ error: 'forbidden' })]);
            // Reconnect is a new admission and is refused.
            expect(await resolveSessionScopedSocketBinding({ userId: guest.id, ...binding })).toMatchObject({ ok: false });
        } finally {
            releaseAccessWatch();
            eventRouter.removeConnection(guest.id, connection);
            eventRouter.removeConnection(guest.id, uiConnection);
        }
    });

    it('takes the publisher generation of a Voice Follow observation and acknowledgment from the authority read', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'voice-follow', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: randomUUID(), operationProtocolCapabilities: {
                requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2, 3] },
                sessionFollow: { contextV1: true },
            }, operationProtocolCapabilitiesRevision: 1 } });
        const voiceSession = await db.session.create({ data: { accountId: owner.id, tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
            encryptionMode: 'plain', metadata: '{}', active: false } });
        const source = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', seq: 10 } });
        const followKey = { accountId: owner.id, sessionId: source.id };
        await db.accountSessionFollow.create({ data: { ...followKey, includeInVoice: true } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: voiceSession.id, data: 'owner-binding' } });
        const binding = { accountId: owner.id, machineId: machine.id, sessionId: voiceSession.id };
        const admitted = await resolveSessionScopedSocketBinding({ userId: owner.id, ...binding });
        if (!admitted.ok) throw new Error('Publisher admission failed');
        const socket = createAuthenticatedFakeSocket({ data: { clientType: 'session-scoped', userId: owner.id,
            sessionScopedBinding: admitted.binding } });
        const connection: ClientConnection = { connectionType: 'session-scoped', userId: owner.id,
            machineId: machine.id, sessionId: voiceSession.id, socket: socket as unknown as Socket };
        // The Run's currentness comes from the Machine's daemon over RPC.
        sessionUpdateHandler(owner.id, connection.socket, connection, { presence: createSessionPublisherPresence(), binding }, undefined, {
            resolveExecutionRunCurrentness: async () => ({ ok: true, parentSessionId: voiceSession.id,
                occurrenceId: 'voice-occurrence', intent: 'voice_agent', runtimeState: 'active_turn' }),
        });
        eventRouter.clearIo();
        eventRouter.addConnection(owner.id, connection);
        const emit = async (event: string, payload: unknown) => {
            const acks: unknown[] = [];
            await getSocketHandler(socket, event)(payload, (ack: unknown) => acks.push(ack));
            return acks[0];
        };
        let sessionReads = 0;
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model === 'Session' && request.action === 'findUnique') sessionReads += 1;
        } });
        const readsOf = async <T>(run: () => Promise<T>) => {
            sessionReads = 0;
            const response = await run();
            return { response, reads: sessionReads };
        };
        try {
            expect(await emit('session-runtime-activity-snapshot', { sessionId: voiceSession.id, mutationId: randomUUID(),
                snapshot: { state: 'active', activeCount: 1 } })).toMatchObject({ status: 'applied' });
            const observed = await readsOf(() => emit(ACCOUNT_VOICE_FOLLOW_OBSERVE_PENDING_EVENT_V1,
                { v: 1, voiceSessionId: voiceSession.id, executionRunId: 'voice-run' }));
            const { publisherGeneration } = await db.session.findUniqueOrThrow({ where: { id: voiceSession.id } });
            const pending = AccountVoiceFollowObservePendingResponseV1Schema.parse(observed.response);
            if (!pending.ok) throw new Error(pending.error);
            expect(pending).toMatchObject({ publisherGeneration: publisherGeneration.toString(),
                executionRunOccurrenceId: 'voice-occurrence', observations: [{ sourceSessionId: source.id, expected: null }] });
            await db.sessionMessage.create({ data: { sessionId: voiceSession.id, seq: 1, localId: 'accepted-voice', messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Voice turn' } } },
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: owner.id, sessionRelationship: 'owner' } } });
            const frontier = pending.observations[0]!.observed;
            const acknowledge = (expectedPublisherGeneration: string) => emit(ACCOUNT_VOICE_FOLLOW_ACKNOWLEDGE_EVENT_V1, {
                v: 1, voiceSessionId: voiceSession.id, executionRunId: 'voice-run', expectedExecutionRunOccurrenceId: 'voice-occurrence',
                sourceSessionId: source.id, expectedPublisherGeneration, expected: null, observed: frontier, consumed: frontier,
                acceptance: { localInputId: 'accepted-voice', userMessageSeq: 1 },
            });
            const storedFrontier = async () => (await db.accountSessionFollow.findUniqueOrThrow({
                where: { accountId_sessionId: followKey } })).voiceDeliveredFrontier;

            const stale = await readsOf(() => acknowledge((publisherGeneration + 1n).toString()));
            expect(stale.response).toMatchObject({ ok: false, error: 'stale_publisher_generation' });
            expect(await storedFrontier()).toBeNull();
            const accepted = await readsOf(() => acknowledge(publisherGeneration.toString()));
            expect(accepted.response).toMatchObject({ ok: true, delivered: frontier });
            expect(await storedFrontier()).not.toBeNull();
            // The stale answer needs the authority read alone; the others add the Follow owner's own Session reads.
            expect({ observe: observed.reads, stale: stale.reads, accepted: accepted.reads })
                .toEqual({ observe: 2, stale: 1, accepted: 4 });
        } finally {
            stopObserving();
            eventRouter.removeConnection(owner.id, connection);
        }
    });

    // OWNER-RULINGS 2026-11-16 "Remove overbuilt re-reads": a Follow observation's publisher authority is
    // read once in its own Serializable snapshot; the same row already carries the publisher generation.
    it('reads the publisher Session once per Follow observation (no authority or generation re-read)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'follow-observe', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: randomUUID(), operationProtocolCapabilities: {
                requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2, 3] },
                sessionFollow: { contextV1: true },
            }, operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: false } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'owner-binding' } });
        const binding = { accountId: owner.id, machineId: machine.id, sessionId: session.id };
        const admitted = await resolveSessionScopedSocketBinding({ userId: owner.id, ...binding });
        if (!admitted.ok) throw new Error('Publisher admission failed');
        const socket = createAuthenticatedFakeSocket({ data: { clientType: 'session-scoped', userId: owner.id,
            sessionScopedBinding: admitted.binding } });
        const connection: ClientConnection = { connectionType: 'session-scoped', userId: owner.id,
            machineId: machine.id, sessionId: session.id, socket: socket as unknown as Socket };
        sessionUpdateHandler(owner.id, connection.socket, connection, { presence: createSessionPublisherPresence(), binding });
        eventRouter.clearIo();
        eventRouter.addConnection(owner.id, connection);
        const emit = async (event: string, payload: unknown) => {
            const acks: unknown[] = [];
            await getSocketHandler(socket, event)(payload, (ack: unknown) => acks.push(ack));
            return acks;
        };
        try {
            expect(await emit('session-runtime-activity-snapshot', { sessionId: session.id, mutationId: randomUUID(),
                snapshot: { state: 'active', activeCount: 1 } })).toEqual([expect.objectContaining({ status: 'applied' })]);
            let sessionReads = 0;
            let homeSettingsReads = 0;
            const stopObserving = observeSqliteRequests({ before: request => {
                if (request.model === 'Session' && request.action === 'findUnique') sessionReads += 1;
                if (request.model === 'HomeSettings') homeSettingsReads += 1;
            } });
            try {
                for (let index = 0; index < 3; index += 1) {
                    // The publisher transaction admits the observation (the later Run relay needs a live io server).
                    expect(await emit(SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1, { v: 1, sessionId: session.id }))
                        .toEqual([expect.not.objectContaining({ error: 'forbidden' })]);
                }
            } finally { stopObserving(); }
            // 3 per observation: 1 publisher authority + the observation owner's own reads (was 5: 2 re-reads removed).
            expect(sessionReads).toBe(9);
            // One Home configuration read decides both Follow feature gates of an observation.
            expect(homeSettingsReads).toBe(3);
        } finally {
            eventRouter.removeConnection(owner.id, connection);
        }
    });

    // OWNER-RULINGS 2026-11-16 "Remove overbuilt re-reads" (P03 ORCH 14:10Z): connect admits the
    // Session-scoped Machine access once; the access owner's push withdraws it. RPC registration and
    // calls on an admitted socket read no AccessKey, and a deleted Session's bound socket is evicted.
    it('reads no AccessKey per Session-scoped RPC and evicts the bound socket when its Session is deleted', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            metadata: encodePlainMachineStoredContent({ host: 'rpc-access', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: randomUUID() } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: 'view' })))
            .toMatchObject({ kind: 'saved' });
        const session = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', active: false } });
        await db.accessKey.create({ data: { accountId: guest.id, machineId: machine.id,
            sessionId: session.id, data: 'guest-binding' } });
        const binding = { accountId: guest.id, machineId: machine.id, sessionId: session.id };
        const admitted = await resolveSessionScopedSocketBinding({ userId: guest.id, ...binding });
        if (!admitted.ok) throw new Error('Session-scoped admission failed');
        const socket = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'session-scoped', userId: guest.id,
            sessionScopedBinding: admitted.binding } }), { disconnect: () => { socket.connected = false; } });
        const connection: ClientConnection = { connectionType: 'session-scoped', userId: guest.id,
            machineId: machine.id, sessionId: session.id, socket: socket as unknown as Socket };
        eventRouter.clearIo();
        eventRouter.addConnection(guest.id, connection);
        // The connect owner's push subscription and post-join confirmation (api/socket.ts).
        const releaseAccessWatch = watchSessionScopedMachineAccess({ socket: socket as unknown as Socket, accountId: guest.id,
            onMachineAccessLoss: listener => eventRouter.onMachineAccessLoss(listener) });
        await confirmSessionScopedMachineAccess({ socket: socket as unknown as Socket, accountId: guest.id });
        const rpc = { socket: socket as unknown as Socket, accountId: guest.id };
        try {
            const counter = countAccessKeyReads();
            let rpcReads: number;
            try {
                for (const method of ['execution.run.start', 'session.status', 'session.abort', 'session.permission', 'session.read']) {
                    expect(await canRegisterSessionScopedRpcMethod({ ...rpc, method: `${session.id}:${method}` })).toBe(true);
                    expect(await canCallSessionScopedRpcMethod({ ...rpc, method: `${session.id}:${method}` })).toBe(true);
                }
                rpcReads = counter.count();
            } finally { counter.restore(); }
            // 10 RPC admissions (5 registrations, 5 calls) on the admitted socket.
            expect(rpcReads).toBe(0);
            // Another Session's method is still refused by the held binding.
            expect(await canCallSessionScopedRpcMethod({ ...rpc, method: `${randomUUID()}:session.status` })).toBe(false);

            expect(await deleteOwnedSession({ sessionId: session.id, reason: 'user_request', ownerAccountId: guest.id }))
                .toEqual({ ok: true });
            expect(socket.connected).toBe(false);
        } finally {
            releaseAccessWatch();
            eventRouter.removeConnection(guest.id, connection);
        }
    });
});
