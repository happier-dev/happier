import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { SessionFollowInputV1Schema, deriveSessionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { buildTrustedHostSessionInputAdmissionV1, SessionInputRequestV1Schema, withSessionInputRequestV1,
    SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { db, initDbPostgres } from '@/storage/db';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { blockPendingDelivery, enqueuePendingMessage, enqueuePendingMessageByAuthenticatedMachine, resolveAcceptedPendingDelivery } from './pendingMessageService';
import { freshHomeCloudPendingClaim, materializeNextPendingMessage } from './materializeNextPendingMessage';
import { homeCloudPendingRequester } from './homeCloudPendingRequester';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { hasCanonicalFollowProviderInputAcceptanceInTx } from '@/app/session/follow/providerInputAcceptance';
import { inTx } from '@/storage/inTx';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('retained Pending context (disposable PostgreSQL)', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable Docker PostgreSQL contract harness');
        }
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', 'srv_01234567890123456789012345678901');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS__ENABLED', 'true');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await db.$disconnect(); vi.unstubAllEnvs(); });

    it('blocks a conflicting Home rejoin and projects its custody without a fresh dispatch proof', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const activeAt = new Date();
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            active: true, lastActiveAt: activeAt, publisherGeneration: 1n, publisherGenerationLastActiveAt: activeAt,
        } });
        const homeId = await getOrCreateServerIdentityId();
        const placement = { kind: 'home', homeId, accountId: owner.id, sessionId: session.id } as const;
        await db.session.update({ where: { id: session.id }, data: { runtimeMachineTarget: placement } });
        const target = { actorUserId: owner.id, sessionId: session.id };
        const localId = randomUUID();
        const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Pending original' } } } as const;
        expect(await enqueuePendingMessage({ ...target, localId, content,
            authentication: createPresentUserSessionAccessAuthentication(),
            requestedAction: { v: 1, kind: 'send_now' },
        })).toMatchObject({ ok: true, didWrite: true });
        const followerIds = [randomUUID(), randomUUID(), randomUUID()];
        for (const followerId of followerIds) {
            await expect(enqueuePendingMessage({ ...target, localId: followerId, content,
                authentication: createPresentUserSessionAccessAuthentication(), requestedAction: { v: 1, kind: 'enqueue' },
            })).resolves.toMatchObject({ ok: true, didWrite: true });
        }
        const claim = () => materializeNextPendingMessage({
            ...target, publisherAuthority: { ...placement, publisherGeneration: 1n }, custodyLocalIds: [localId],
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
        });
        const receivedBodies: unknown[] = [];
        const receivedRequesters: unknown[] = [];
        const stop = observePrismaRequests(db, { after(request, result) {
            if (request.model !== 'SessionPendingMessage' || !request.action.startsWith('find')) return;
            for (const row of Array.isArray(result) ? result : [result]) {
                if (typeof row !== 'object' || row === null) continue;
                if ('content' in row) receivedBodies.push(row.content);
                if ('requesterBootstrap' in row) receivedRequesters.push(row.requesterBootstrap);
            }
        } });
        const first = await claim().finally(stop);
        expect.soft(receivedBodies).toHaveLength(1);
        expect.soft(receivedRequesters).toHaveLength(1);
        expect(first).toMatchObject({ ok: true, didMaterialize: true, message: { localId, content, providerAction: 'send' } });
        expect(first[freshHomeCloudPendingClaim]).toBe(true);
        expect(first[homeCloudPendingRequester]).toMatchObject({ accountId: owner.id });
        const rejoined = await claim();
        expect(rejoined).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
        expect(rejoined[homeCloudPendingRequester]).toEqual(first[homeCloudPendingRequester]);
        expect(rejoined[freshHomeCloudPendingClaim]).toBeUndefined();

        const existing = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Different original' } } } as const;
        await db.sessionMessage.create({ data: {
            sessionId: session.id, seq: 1, localId, messageRole: 'user', content: existing,
        } });
        const blocked = await claim();
        expect(blocked).toMatchObject({
            ok: true, didMaterialize: false, pendingCount: 1 + followerIds.length, pendingBlockedCount: 1,
            custodyDeliveryStatuses: [{ localId, deliveryStatus: { status: 'blocked', reason: 'unknown' } }],
        });
        expect(blocked[freshHomeCloudPendingClaim]).toBeUndefined();
        expect(await claim()).toMatchObject({ ok: true, didMaterialize: false,
            pendingVersion: blocked.ok ? blocked.pendingVersion : undefined });
        expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, select: { content: true } }))
            .toEqual([{ content: existing }]);
    });

    async function createPublisherFixture() {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: randomUUID() } });
        const presence = createSessionPublisherPresence();
        const binding = { accountId: account.id, sessionId: session.id, machineId: machine.id };
        const registration = await presence.registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registration.status !== 'registered') throw new Error(`Publisher fixture refused: ${registration.reason}`);
        const publisherAuthority = { ...binding, committedFence: registration.committedFence };
        return { account, machine, session, binding, publisherAuthority };
    }

    it('reads only a FIFO head and its body as the ordinary Pending backlog grows', async () => {
        async function claimFromQueue(count: number) {
            const { account, machine, session, publisherAuthority } = await createPublisherFixture();
            const content = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue' } } } as const;
            const requestedAction = { v: 1, kind: 'enqueue' } as const;
            const head = await enqueuePendingMessage({ actorUserId: account.id, sessionId: session.id,
                localId: 'fifo-head', content, requestedAction, targetMachineId: machine.id,
                authentication: createPresentUserSessionAccessAuthentication() });
            expect(head).toMatchObject({ ok: true, didWrite: true });
            if (count > 1) {
                await db.sessionPendingMessage.createMany({ data: Array.from({ length: count - 1 }, (_, index) => ({
                    sessionId: session.id, localId: `queued-${index}`, position: index + 10,
                    status: 'queued' as const, messageRole: 'user', authorAccountId: account.id, content, requestedAction,
                })) });
                await db.session.update({ where: { id: session.id }, data: { pendingCount: count } });
            }
            const reads: { rows: number; bodies: number }[] = [];
            const stop = observePrismaRequests(db, { after(request, result) {
                if (request.model !== 'SessionPendingMessage' || !request.action.startsWith('find')) return;
                const rows = Array.isArray(result) ? result : result ? [result] : [];
                reads.push({ rows: rows.length, bodies: rows.filter(row => row && 'content' in row).length });
            } });
            try {
                await expect(materializeNextPendingMessage({ actorUserId: account.id, sessionId: session.id, publisherAuthority,
                    deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).resolves
                    .toMatchObject({ ok: true, didMaterialize: true, message: { localId: 'fifo-head', providerAction: 'send' } });
                return reads;
            } finally { stop(); }
        }

        const small = await claimFromQueue(1);
        const large = await claimFromQueue(1_001);
        expect(large).toEqual(small);
        expect(large.reduce((total, read) => total + read.bodies, 0)).toBe(1);
        expect(large.every(read => read.rows <= 1)).toBe(true);
    });

    it('accepts fresh Run input while retaining an earlier unclaimed unavailable refusal', async () => {
        const { account, machine, session, binding, publisherAuthority } = await createPublisherFixture();
        const runId = randomUUID();
        const input = { actorUserId: account.id, sessionId: session.id, targetExecutionRunId: runId,
            authentication: createPresentUserSessionAccessAuthentication(), targetMachineId: machine.id,
            requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: {
                role: 'user', content: { type: 'text', text: 'Continue' },
                meta: { happier: { kind: 'participant_message.v1', payload: { recipient: { kind: 'execution_run', runId } } } },
            } } } as const;
        const blockedId = randomUUID();
        expect(await enqueuePendingMessage({ ...input, localId: blockedId })).toMatchObject({ ok: true, didWrite: true });
        expect(await blockPendingDelivery({ ...binding, actorUserId: account.id, targetExecutionRunId: runId,
            publisherAuthority, localId: blockedId, reason: 'session_input_target_unavailable' })).toMatchObject({ ok: true, didUpdate: true });
        const localId = randomUUID();
        expect(await enqueuePendingMessage({ ...input, localId })).toMatchObject({ ok: true, didWrite: true });
        expect(await materializeNextPendingMessage({ actorUserId: account.id, sessionId: session.id,
            publisherAuthority, targetExecutionRunId: runId, expectedSidechainId: runId,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
            .toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
        expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: session.id, localId,
            publisherAuthority, targetExecutionRunId: runId, expectedSidechainId: runId,
            acceptedTurn: { kind: 'followUp', turnId: randomUUID() } })).toMatchObject({ ok: true, didResolve: true });
        expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, select: { localId: true } })).toEqual([{ localId }]);
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: blockedId } } }))
            .toMatchObject({ status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable', providerAction: null });
    });

    it.each(['delivering', 'reconnect', 'ordinary-head', 'successor'] as const)(
        'accepts only the natural input while retaining omitted information (%s)', async scenario => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] }, sessionFollow: { contextV1: true } },
            operationProtocolCapabilitiesRevision: 1 } });
        const [session, source] = await Promise.all([0, 1].map(seq => db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq,
        } })));
        await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'key' } });
        const presence = createSessionPublisherPresence();
        const binding = { accountId: account.id, sessionId: session.id, machineId: machine.id };
        const socket = {};
        const registration = await presence.registerPublisher({ socket, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        expect(registration).toMatchObject({ status: 'registered' });
        if (registration.status !== 'registered') throw new Error('Publisher fixture refused');
        let publisherAuthority = { ...binding, committedFence: registration.committedFence };
        const materialize = (localIds?: string[]) => materializeNextPendingMessage({ actorUserId: account.id,
            sessionId: session.id, publisherAuthority, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready',
            foregroundState: 'ready', ...(localIds ? { retainedContext: { localIds } } : {}) });
        const ordinaryId = randomUUID();
        const humanId = randomUUID();
        const enqueue = (localId: string) => enqueuePendingMessage({ actorUserId: account.id,
            authentication: createPresentUserSessionAccessAuthentication(), sessionId: session.id, localId,
            targetMachineId: machine.id, requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue' } } } });
        const edge = await db.sessionFollowEdge.create({ data: { destinationSessionId: session.id, sourceSessionId: source.id,
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: source.id }),
            relation: 'manager', managerSourceSessionId: source.id, policyJson: JSON.stringify({ preset: 'important' }) } });
        const original = await db.sessionMessage.create({ data: { sessionId: source.id, seq: 1, localId: randomUUID(),
            messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Original result' } } } } });
        const delivery = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'next_turn', event: { kind: 'update_posted' },
            original: { sourceSessionId: source.id, sourceMessage: { localId: original.localId, seq: original.seq } } });
        const quietId = deriveSessionFollowInputLocalIdV1({ destinationSessionId: session.id, original: delivery.original });
        const host = buildTrustedHostSessionInputAdmissionV1('agent');
        const request = SessionInputRequestV1Schema.parse({ ...host.request, followDeliveryV1: delivery });
        expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: machine.id,
            targetMachineId: machine.id, sessionId: session.id, localId: quietId,
            requestedAction: { v: 1, kind: 'enqueue' }, followDeliveryV1: delivery,
            followRelations: [{ relation: 'manager', attachedAt: edge.attachedAt.getTime() }],
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: '' },
                meta: withSessionInputRequestV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: host.provenance }, request) } },
        })).toMatchObject({ status: 'accepted', localId: quietId });
        expect(await materialize()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: quietId } });

        if (scenario === 'reconnect' || scenario === 'successor') {
            const next = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 },
                ...(scenario === 'reconnect' ? { retainedContext: { localIds: [quietId] } } : {}),
            });
            if (next.status !== 'registered') throw new Error('Replacement publisher fixture refused');
            publisherAuthority = { ...binding, committedFence: next.committedFence };
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: session.id, localId: quietId } } })).toMatchObject(scenario === 'reconnect'
                ? { status: 'queued', deliveryState: 'delivering', deliveryBlockedReason: null }
                : { status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' });
        }
        if (scenario === 'ordinary-head') {
            expect(await enqueue(ordinaryId)).toMatchObject({ ok: true });
            expect(await materialize([quietId])).toMatchObject({ ok: true, didMaterialize: true, message: { localId: ordinaryId } });
            expect(await materialize([quietId, ordinaryId])).toMatchObject({ ok: false, error: 'invalid-params' });
        }
        expect(await enqueue(humanId)).toMatchObject({ ok: true });
        if (scenario === 'successor') {
            // A notice nobody can account for keeps its reason and never holds back a person's message.
            expect(await materialize()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: humanId } });
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: session.id, localId: quietId } } }))
                .toMatchObject({ status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' });
            expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);
            return;
        }
        if (scenario === 'ordinary-head') {
            expect(await materialize([quietId])).toMatchObject({ ok: true, didMaterialize: true, message: { localId: ordinaryId } });
            // Model a late provider result at the storage boundary. Even a claimed
            // later input cannot settle past ordinary unresolved FIFO custody.
            await db.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId: session.id, localId: humanId } },
                data: { deliveryState: 'delivering' } });
            expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: session.id,
                localId: humanId, publisherAuthority })).toMatchObject({ ok: false, error: 'blocked-by-earlier-pending' });
            expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);
            return;
        }
        expect(await materialize([quietId])).toMatchObject({ ok: true, didMaterialize: true, message: { localId: humanId } });
        const accepted = { actorUserId: account.id, sessionId: session.id, localId: humanId, publisherAuthority,
            acceptedTurn: { kind: 'newTurn' as const, turnId: randomUUID() } };
        expect(await resolveAcceptedPendingDelivery(accepted)).toEqual({ ok: false, error: 'turn-publication-pending' });
        expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);
        expect(await db.sessionPendingMessage.count({ where: { sessionId: session.id } })).toBe(2);
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: accepted.acceptedTurn.turnId,
            status: 'in_progress', startedAt: 1n, updatedAt: 1n } });
        expect(await resolveAcceptedPendingDelivery(accepted)).toMatchObject({ ok: true, didResolve: true });
        expect(await resolveAcceptedPendingDelivery(accepted)).toMatchObject({ ok: true, didResolve: false });
        expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, select: { localId: true } }))
            .toEqual([{ localId: humanId }]);
        expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id }, select: { localId: true, status: true } }))
            .toEqual([{ localId: quietId, status: 'queued' }]);
        expect(await inTx(tx => hasCanonicalFollowProviderInputAcceptanceInTx(tx, { destinationSessionId: session.id,
            localInputId: humanId, userMessageSeq: null, requireProviderAccepted: true }))).toBe(true);
        expect(await inTx(tx => hasCanonicalFollowProviderInputAcceptanceInTx(tx, { destinationSessionId: session.id,
            localInputId: quietId, userMessageSeq: null, requireProviderAccepted: true }))).toBe(false);
        expect((await db.sessionFollowEdge.findUniqueOrThrow({ where: { managerSourceSessionId: source.id } }))
            .deliveredTranscriptSeq).toBe(0);
    });
});
