import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { mutateSessionMessageReplyInTx } from '@/app/session/messages/sessionMessageReply';
import { applySessionTurnMutation } from '@/app/session/sessionWriteService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    enqueuePendingMessage,
    enqueuePendingMessageByAuthenticatedMachine,
    materializeNextPendingMessage as claimPendingMessage,
    resolveAcceptedPendingDelivery,
    settlePendingInputAdmission,
} from './pendingMessageService';

describe('human Ask return and autonomous exchange (real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cross-account-return-',
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    const authentication = createPresentUserSessionAccessAuthentication();
    const createAccount = (name: string) => db.account.create({
        data: { publicKey: `pk-${name}-${randomUUID()}` }, select: { id: true },
    });
    const createSession = (accountId: string) => db.session.create({
        data: { accountId, tag: randomUUID(), metadata: '{}' }, select: { id: true },
    });
    const materializeNextPendingMessage = (params: Omit<Parameters<typeof claimPendingMessage>[0],
        'deliveryState' | 'deliveryTiming' | 'foregroundState'>) => claimPendingMessage({
        ...params, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
    });

    async function createCurrentPendingPublisher(accountId: string, sessionId: string, installationId: string) {
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId, installationId, metadata: '{}',
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] },
                sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        await db.accessKey.create({ data: { accountId, sessionId, machineId, data: 'encrypted' } });
        const binding = { accountId, sessionId, machineId };
        const registered = await createSessionPublisherPresence().registerPublisher({
            socket: {}, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 },
        });
        if (registered.status !== 'registered') throw new Error(`Publisher registration failed: ${registered.status}`);
        return { ...binding, committedFence: registered.committedFence };
    }

    it.each([
        { runId: 'background-run', ownRoot: false },
        { runId: null, ownRoot: false },
        { runId: null, ownRoot: true },
    ])('settles a send after a cross-Account human Ask return (Run $runId, own root $ownRoot)', async ({ runId, ownRoot }) => {
        const asker = await createAccount('human-ask');
        const responder = await createAccount('human-answer');
        const makeSide = async (accountId: string) => {
            const session = await createSession(accountId);
            const installationId = randomUUID();
            const publisherAuthority = await createCurrentPendingPublisher(accountId, session.id, installationId);
            return { actorUserId: accountId, sessionId: session.id, publisherAuthority };
        };
        const source = await makeSide(asker.id);
        const foreign = await makeSide(responder.id);
        const receiver = await makeSide(asker.id);
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreign.sessionId,
            createdByAccountId: responder.id, accountId: asker.id, accessLevel: 'edit' } });

        const encrypted = (c: string) => ({ t: 'encrypted' as const, c });
        const acceptSessionInput = async (side: typeof source, localId: string, turnId: string) => {
            expect(await applySessionTurnMutation({ actorUserId: side.actorUserId, authentication, mutation: {
                v: 1, sessionId: side.sessionId, turnId, action: 'begin', mutationId: randomUUID(),
                observedAt: Date.now(), startingInputId: localId,
            } })).toMatchObject({ ok: true, didApply: true });
            expect(await resolveAcceptedPendingDelivery({ ...side, localId, acceptedTurn: { kind: 'newTurn', turnId },
                acceptedDelivery: encrypted(localId) })).toMatchObject({ ok: true, didResolve: true });
        };
        const questionId = 'cross-account-question';
        const questionTurn = 'question-turn';
        const reply = { mode: 'return', humanOrigin: { sessionId: source.sessionId } } as const;
        expect(await enqueuePendingMessage({ actorUserId: asker.id, authentication, sessionId: foreign.sessionId, requestedAction: { v: 1, kind: 'enqueue' },
            targetMachineId: foreign.publisherAuthority.machineId, localId: questionId, content: encrypted(questionId), reply,
        })).toMatchObject({ ok: true });
        expect(await materializeNextPendingMessage(foreign)).toMatchObject({ ok: true, didMaterialize: true, message: { localId: questionId } });
        expect(await settlePendingInputAdmission({ ...foreign, localId: questionId,
            decision: { kind: 'admit', finalContent: encrypted(questionId), validation: { reply } },
        })).toMatchObject({ ok: true, result: { status: 'accepted' } });
        await acceptSessionInput(foreign, questionId, questionTurn);
        expect(await inTx(tx => mutateSessionMessageReplyInTx(tx, {
            accountId: responder.id, publisherAuthority: foreign.publisherAuthority, authentication,
            mutation: { v: 1, sessionId: foreign.sessionId, requestSessionId: foreign.sessionId, requestLocalId: questionId,
                operation: { kind: 'fulfill', turnId: questionTurn, outcome: { kind: 'pass' } } },
        }))).toMatchObject({ ok: true, progress: { humanOrigin: { sessionId: source.sessionId },
            acceptedTurnId: questionTurn, outcome: { kind: 'pass' }, disposition: 'return_pending' } });

        const returnedId = deriveSessionMessageReplyReturnLocalIdV1({
            sessionId: foreign.sessionId, localId: questionId, acceptedTurnId: questionTurn,
        });
        const enqueueMachineInput = async (side: typeof source, localId: string, targetExecutionRunId?: string) => {
            const machineId = side.publisherAuthority.machineId;
            expect(await enqueuePendingMessageByAuthenticatedMachine({
                accountId: side.actorUserId, sourceMachineId: machineId, targetMachineId: machineId,
                sessionId: side.sessionId, localId, targetExecutionRunId, content: encrypted(localId),
                requestedAction: { v: 1, kind: 'enqueue' },
                ...(targetExecutionRunId ? { requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) } } : {}),
            })).toMatchObject({ status: 'accepted' });
        };
        const readMessage = (sessionId: string, localId: string) =>
            db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
        await enqueueMachineInput(source, returnedId);
        expect(await materializeNextPendingMessage(source)).toMatchObject({ ok: true, didMaterialize: true, message: { localId: returnedId } });
        expect(await settlePendingInputAdmission({ ...source, localId: returnedId,
            decision: { kind: 'admit', finalContent: encrypted(returnedId), validation: { returnedAnswer: {
                requestSessionId: foreign.sessionId, requestLocalId: questionId, senderSessionId: foreign.sessionId,
                outcome: 'pass', delivery: 'wake',
            } } },
        })).toMatchObject({ ok: true, result: { status: 'accepted' } });
        const returnedTurn = 'returned-turn';
        await acceptSessionInput(source, returnedId, returnedTurn);
        expect(await readMessage(source.sessionId, returnedId)).toMatchObject({
            autonomousExchangeRootSessionId: foreign.sessionId, autonomousExchangeRootLocalId: questionId,
            autonomousExchangeCause: 'returned_answer',
        });
        const foreignBefore = await readMessage(foreign.sessionId, questionId);

        const ownRootId = 'own-root-at-check-in';
        if (ownRoot) {
            // Older accepted inputs can share the same turn without a start witness.
            const returned = await readMessage(source.sessionId, returnedId);
            await db.sessionMessage.update({ where: { id: returned.id }, data: { turnStartWitnessId: null } });
            await db.sessionMessage.create({ data: {
                sessionId: source.sessionId, localId: ownRootId, seq: returned.seq + 1, messageRole: 'user',
                content: encrypted(ownRootId), acceptedTurnId: returnedTurn, acceptedTurnKind: 'newTurn',
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: asker.id, sessionRelationship: 'owner' },
                autonomousExchangeState: { v: 1, afterTurns: 2, observedStarts: 2, pauseAtStarts: 2, stopped: false },
            } });
        }
        const outgoingId = 'from-returned-turn';
        const runTarget = runId === null ? {} : { targetExecutionRunId: runId, expectedSidechainId: 'sidechain-background' };
        await enqueueMachineInput(receiver, outgoingId, runTarget.targetExecutionRunId);
        expect(await materializeNextPendingMessage({ ...receiver, ...runTarget })).toMatchObject({
            ok: true, didMaterialize: true, message: { localId: outgoingId },
        });
        expect(await settlePendingInputAdmission({ ...receiver, localId: outgoingId, decision: {
            kind: 'admit', finalContent: encrypted(`settled-${outgoingId}`),
            ...(runId === null ? {} : { requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) } }),
            validation: { autonomousCheckIn: { afterTurns: 2 }, sourceSession: {
                sourceSessionId: source.sessionId, sourceTurnId: returnedTurn,
                ...(ownRoot ? {} : { sourceInputId: returnedId }), via: 'action',
            } },
        } })).toMatchObject({ ok: true, result: ownRoot
            ? { status: 'held', code: 'autonomous_check_in' }
            : { status: 'accepted' } });
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: receiver.sessionId, localId: outgoingId,
        } } })).toMatchObject({
            autonomousExchangeRootSessionId: ownRoot ? source.sessionId : receiver.sessionId,
            autonomousExchangeRootLocalId: ownRoot ? ownRootId : outgoingId,
        });
        if (!ownRoot) {
            if (runId === null) await acceptSessionInput(receiver, outgoingId, 'receiver-turn');
            else expect(await resolveAcceptedPendingDelivery({ ...receiver, ...runTarget, localId: outgoingId,
                acceptedTurn: { kind: 'newTurn', turnId: 'run-turn' }, acceptedDelivery: encrypted(outgoingId),
            })).toMatchObject({ ok: true, didResolve: true });
            expect(await readMessage(receiver.sessionId, outgoingId)).toMatchObject({
                autonomousExchangeState: { observedStarts: 1, afterTurns: 2 },
            });
        }
        expect(await readMessage(foreign.sessionId, questionId)).toEqual(foreignBefore);
    });
});
