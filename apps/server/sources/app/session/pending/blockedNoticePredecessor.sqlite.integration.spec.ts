import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { deriveSessionFollowInputLocalIdV1, SessionFollowInputV1Schema, type SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { materializeNextPendingMessage } from './materializeNextPendingMessage';
import { blockPendingDelivery, deletePendingMessage, enqueuePendingMessage, resolveAcceptedPendingDelivery, updatePendingRequestedAction } from './pendingMessageService';

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

describe('a blocked Pending input and the messages behind it', () => {
    let harness: LightSqliteHarness;
    let observeStatement: ((sql: string) => void) | undefined;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-blocked-notice-', initAuth: true, initEncrypt: true,
            onSqliteStatementAttempt: sql => observeStatement?.(sql),
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture(encryptionMode: 'plain' | 'e2ee') {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode } });
        const createSession = () => db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode } });
        const member = await createSession();
        const lead = await createSession();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(),
            ...(encryptionMode === 'plain' ? { metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } : { metadata: '{}' }),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: lead.id,
            data: encryptionMode === 'plain' ? MACHINE_PLAIN_DATA_KEY_MARKER : 'encrypted' } });
        await db.session.update({ where: { id: lead.id }, data: { runtimeMachineTarget: { homeId: await getOrCreateServerIdentityId(),
            accountId: account.id, sessionId: lead.id, machineId: machine.id, installationId: machine.installationId! } } });
        const attach = (sessionId: string) => setSessionManager({ accountId: account.id, sessionId, managerSessionId: lead.id,
            expectedManagerSessionId: null, authentication,
            policy: { preset: 'custom', events: { finished: { delivery: 'interrupt' }, failed_or_stopped: { delivery: 'interrupt' },
                update_posted: { delivery: 'quiet' } } } });
        expect(await attach(member.id)).toMatchObject({ ok: true });
        const addMember = async () => {
            const added = await createSession();
            expect(await attach(added.id)).toMatchObject({ ok: true });
            return added.id;
        };
        const binding = { accountId: account.id, machineId: machine.id, sessionId: lead.id };
        const open = async () => {
            const publisher = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (publisher.status !== 'registered') throw new Error(`Fixture publisher: ${publisher.reason}`);
            return { ...binding, committedFence: publisher.committedFence };
        };
        let publisherAuthority = await open();
        const actor = { actorUserId: account.id, sessionId: lead.id };
        const content = (text: string) => encryptionMode === 'plain'
            ? { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text } } } : { t: 'encrypted' as const, c: text };
        const enqueueFollow = async (sourceSessionId: string, followDeliveryV1: SessionFollowInputV1) => {
            const manager = await db.sessionFollowEdge.findUniqueOrThrow({ where: { managerSourceSessionId: sourceSessionId } });
            const localId = deriveSessionFollowInputLocalIdV1({ destinationSessionId: lead.id, original: followDeliveryV1.original });
            expect(await enqueuePendingMessage({ ...actor, authentication, targetMachineId: machine.id, localId, content: content('Followed source changed.'),
                requestedAction: { v: 1, kind: 'enqueue' }, followDeliveryV1,
                followRelations: [{ relation: 'manager', attachedAt: manager.attachedAt.getTime() }] })).toMatchObject({ ok: true });
            return localId;
        };
        return {
            reopen: async () => { publisherAuthority = await open(); },
            addMember,
            claimNext: (foregroundState: 'ready' | 'active_steerable' = 'ready', collectAfterMinutes?: number,
                retainedContext?: Parameters<typeof materializeNextPendingMessage>[0]['retainedContext']) => materializeNextPendingMessage({
                ...actor, publisherAuthority, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState,
                collectAfterMinutes, retainedContext,
            }),
            block: async (localId: string, runtimeIssueV1?: SessionRuntimeIssueV1) => expect(await blockPendingDelivery({ ...actor, publisherAuthority, localId,
                reason: 'provider_unavailable_before_acceptance', runtimeIssueV1 })).toMatchObject({ ok: true }),
            sendAgain: async (localId: string) => expect(await updatePendingRequestedAction({ ...actor, authentication, localId,
                requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: false })).toMatchObject({ ok: true }),
            remove: async (localId: string) => expect(await deletePendingMessage({ ...actor, authentication, localId, withdraw: true }))
                .toMatchObject({ ok: true, outcome: 'removed' }),
            answer: async (localId: string) => {
                const turnId = randomUUID();
                await db.sessionTurn.create({ data: { sessionId: lead.id, turnId, status: 'completed', startedAt: 1n, updatedAt: 2n, terminalAt: 2n } });
                expect(await resolveAcceptedPendingDelivery({ ...actor, publisherAuthority, localId,
                    acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ ok: true, didResolve: true });
            },
            settleWithoutTurn: async (localId: string) => expect(await resolveAcceptedPendingDelivery({ ...actor, publisherAuthority, localId }))
                .toMatchObject({ ok: true, didResolve: true }),
            replyOf: async (localId: string) => (await db.sessionMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: lead.id, localId } }, select: { replyProgress: true } })).replyProgress,
            write: async (text: string, reply?: { mode: 'wait' }, kind: 'enqueue' | 'steer_if_active' = 'enqueue', verified = false) => {
                const localId = randomUUID();
                expect(await enqueuePendingMessage({ ...actor,
                    authentication: verified ? { ...authentication, verifiedPresentAccountCredential: true } : authentication,
                    targetMachineId: machine.id, localId, content: content(text),
                    ...(verified ? { messageRole: 'user' } : {}),
                    requestedAction: { v: 1, kind }, ...(reply ? { reply } : {}) })).toMatchObject({ ok: true });
                return localId;
            },
            memberEnds: async (sourceSessionId = member.id, status: 'failed' | 'completed' = 'failed') => {
                const terminalAt = BigInt(Date.now());
                const sourceTurn = { id: randomUUID(), status };
                await db.sessionTurn.create({ data: { sessionId: sourceSessionId, turnId: sourceTurn.id, status,
                    startedAt: terminalAt, updatedAt: terminalAt, terminalAt, initiator: 'host' } });
                await db.session.update({ where: { id: sourceSessionId }, data: { latestTurnId: sourceTurn.id, latestTurnStatus: status } });
                const followDeliveryV1 = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake',
                    original: { sourceSessionId, sourceTurn }, event: { kind: status === 'completed' ? 'finished' : 'failed_or_stopped' } });
                return enqueueFollow(sourceSessionId, followDeliveryV1);
            },
            memberReports: async () => {
                const sourceMessage = { localId: randomUUID(), seq: 1 };
                await db.session.update({ where: { id: member.id }, data: { seq: sourceMessage.seq } });
                await db.sessionMessage.create({ data: { sessionId: member.id, ...sourceMessage, messageRole: 'agent',
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'Progress update' } } } } } });
                return enqueueFollow(member.id, SessionFollowInputV1Schema.parse({ v: 1, delivery: 'next_turn',
                    original: { sourceSessionId: member.id, sourceMessage }, event: { kind: 'update_posted' } }));
            },
            row: (localId: string) => db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId: lead.id, localId } } }),
        };
    }

    it.each([
        { encryptionMode: 'plain', collectAfterMinutes: undefined },
        { encryptionMode: 'e2ee', collectAfterMinutes: undefined },
        { encryptionMode: 'plain', collectAfterMinutes: 0 },
        { encryptionMode: 'e2ee', collectAfterMinutes: 0 },
    ] as const)('sends a person input before two earlier helper finishes ($encryptionMode, collect: $collectAfterMinutes)', async ({
        encryptionMode, collectAfterMinutes,
    }) => {
        const f = await fixture(encryptionMode);
        const first = await f.memberEnds(undefined, 'completed');
        const second = await f.memberEnds(await f.addMember(), 'completed');
        const person = await f.write('Please verify the orange card.', undefined, 'enqueue', true);
        expect(await f.row(first)).toMatchObject({ inputAdmissionReceipt: { followDeliveryV1: { event: { kind: 'finished' } } } });
        expect(await f.row(second)).toMatchObject({ inputAdmissionReceipt: { followDeliveryV1: { event: { kind: 'finished' } } } });
        expect(await f.row(person)).toMatchObject({ messageRole: 'user', inputAdmissionReceipt: { verifiedPresentUser: true } });

        for (const localId of [person, first, second]) {
            expect(await f.claimNext('ready', collectAfterMinutes)).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
            await f.answer(localId);
        }
        expect(await f.claimNext('ready', collectAfterMinutes)).toMatchObject({ ok: true, didMaterialize: false });
    });

    it('sends the person first while the host holds already-claimed quiet Follow context', async () => {
        const f = await fixture('plain');
        const quiet = await f.memberReports();
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: quiet } });
        const report = await f.memberEnds(await f.addMember(), 'completed');
        const person = await f.write('Please verify the orange card.', undefined, 'enqueue', true);

        expect(await f.claimNext('ready', 0, { localIds: [quiet], quietReportLocalIds: [quiet] }))
            .toMatchObject({ ok: true, didMaterialize: true, message: { localId: person } });
        await f.settleWithoutTurn(quiet);
        await f.answer(person);
        expect(await f.claimNext('ready', 0)).toMatchObject({ ok: true, didMaterialize: true, message: { localId: report } });
        await f.answer(report);
        expect(await f.claimNext('ready', 0)).toMatchObject({ ok: true, didMaterialize: false });
    });

    it('reads report successors in one additional SQL select for two or twenty reports', async () => {
        async function countClaimReads(reportCount: number) {
            const f = await fixture('plain');
            for (let index = 0; index < reportCount; index++) await f.memberEnds(undefined, 'completed');
            const person = await f.write('Please verify the orange card.', undefined, 'enqueue', true);
            const statements: string[] = [];
            observeStatement = sql => statements.push(sql);
            try {
                expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: person } });
            } finally {
                observeStatement = undefined;
            }
            return statements.filter(sql => /^SELECT\b/i.test(sql.trimStart())).length;
        }
        const baseline = await countClaimReads(0);
        const twoReports = await countClaimReads(2);
        const twentyReports = await countClaimReads(20);
        expect(baseline).toBeGreaterThan(0);
        expect({ twoReports, twentyReports }).toEqual({ twoReports: baseline + 1, twentyReports: baseline + 1 });
    });

    it.each([
        { encryptionMode: 'plain', reopened: false }, { encryptionMode: 'plain', reopened: true },
        { encryptionMode: 'e2ee', reopened: true },
    ] as const)('answers what the person writes after a failed Follow notice ($encryptionMode, reopened: $reopened)', async ({ encryptionMode, reopened }) => {
        const f = await fixture(encryptionMode);
        const notice = await f.memberEnds();
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: notice } });
        await f.block(notice);
        const first = await f.write('first');
        const second = await f.write('second');
        if (reopened) await f.reopen();
        for (const localId of [first, second]) {
            expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
            await f.answer(localId);
        }
        // The failed notice keeps its reason and isn't offered again.
        expect(await f.row(notice)).toMatchObject({ status: 'queued', deliveryState: 'blocked',
            deliveryBlockedReason: 'provider_unavailable_before_acceptance' });
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: false });
    });

    it('drains earlier input past a failed Follow notice before honoring a blocked predecessor', async () => {
        const f = await fixture('plain');
        const notice = await f.memberEnds();
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: notice } });
        await f.block(notice);

        const earlier = await f.write('first');
        const blocked = await f.write('send this now');
        const steered = await f.write('steer if available', undefined, 'steer_if_active');
        expect(await f.claimNext('active_steerable')).toMatchObject({ ok: true, didMaterialize: false });

        const beforePromotion = await f.row(blocked);
        await f.sendAgain(blocked);
        expect(await f.row(blocked)).toMatchObject({ position: beforePromotion?.position, requestedAction: { kind: 'send_now' } });
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: blocked } });
        await f.block(blocked);

        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: earlier } });
        await f.answer(earlier);
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_predecessor' });
        await f.remove(blocked);
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: steered } });
    });

    it.each(['plain', 'e2ee'] as const)('ends the reply wait of a command that starts no turn, and delivers what comes next (%s)', async encryptionMode => {
        const f = await fixture(encryptionMode);
        const command = await f.write('/compact', { mode: 'wait' });
        const next = await f.write('go on');
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: command } });
        await f.settleWithoutTurn(command);
        expect(await f.replyOf(command)).toMatchObject({ outcome: { kind: 'terminal_no_result' } });
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: next } });
    });

    it('holds later messages after daemon authority is lost until the person sends again or removes the blocked message', async () => {
        const f = await fixture('plain');
        const code = 'native_agent_privileged_effect_authority_unavailable';
        for (const recovery of ['sendAgain', 'remove'] as const) {
            const blocked = await f.write('could not be delivered');
            expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: blocked } });
            await f.block(blocked, { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                occurredAt: Date.now(), code });
            const later = await f.write('later message');
            await f.reopen();
            expect(await f.row(blocked)).toMatchObject({ status: 'queued', deliveryState: 'blocked',
                deliveryBlockedReason: 'provider_unavailable_before_acceptance', deliveryFailure: { code } });
            expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_predecessor' });

            await f[recovery](blocked);
            if (recovery === 'sendAgain') {
                expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: blocked } });
                await f.answer(blocked);
            }
            expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: later } });
            await f.answer(later);
        }
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: false });
    });

    it("keeps the order of the person's own messages when one of them is blocked", async () => {
        const f = await fixture('plain');
        const first = await f.write('first');
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: first } });
        await f.block(first);
        await f.write('second');
        expect(await f.claimNext()).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_predecessor' });
    });
});
