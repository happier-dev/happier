import { createHash, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { MACHINE_PLAIN_DATA_KEY_MARKER, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineRequestV1Schema, SessionPendingEnqueueByMachineResponseV1Schema, encodePlainMachineStoredContent, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';

import {
    buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, SESSION_INPUT_REQUEST_META_KEY,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { deriveSessionFollowOriginalOccurrenceKeyV1, deriveStartedSessionTurnReturnLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import {
    SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2,
    SessionPendingExecutionRunEnqueueByMachineResponseV2Schema,
} from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';

import { readSessionInputRequest, withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { listPendingMessages } from '@/app/session/pending/pendingMessageService';
import { db } from '@/storage/db';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { projectSessionInputAdmissionReceipt, readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createFakeSocket, getSocketHandler } from '../testkit/socketHarness';
import { machineUpdateHandler } from './machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from './machineSocketInstallationProof';

const options = {
    operationSocketBatchLimits: {
        ok: true as const,
        limits: { maxItems: 200, maxSerializedBytes: 524_288 },
    },
};

describe('machine Session Pending enqueue through real admission owners', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-pending-handler-', initAuth: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function fixture(mode: 'plain' | 'e2ee' = 'plain') {
        const ownerKeys = mode === 'e2ee' ? tweetnacl.box.keyPair() : undefined;
        const account = await db.account.create({ data: {
            encryptionMode: mode, ...(ownerKeys ? createSignedAccountContentBinding(ownerKeys.publicKey) : {}),
        } });
        const createMachine = (host: string) => db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(),
            metadata: ownerKeys ? 'b3BhcXVl' : encodePlainMachineStoredContent({ host }),
            dataEncryptionKey: ownerKeys ? new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'machine', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes,
            })) : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            ...(host === 'source' ? {
                operationProtocolCapabilities: {
                    sessionInputAdmission: { protocolVersions: [1] },
                    sessionMessageReply: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            } : {}),
        } });
        const source = await createMachine('source');
        const target = await createMachine('target');
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: mode,
            active: true, lastActiveAt: new Date(1), publisherGeneration: 1n,
        } });
        await db.accessKey.create({ data: {
            accountId: account.id, machineId: source.id, sessionId: session.id, data: 'opaque',
        } });
        await db.session.update({ where: { id: session.id }, data: {
            runtimeMachineTarget: {
                homeId: await getOrCreateServerIdentityId(), accountId: account.id, sessionId: session.id,
                machineId: source.id, installationId: source.installationId!,
            },
        } });
        return { account, source, target, session };
    }

    function request(sessionId: string, targetMachineId: string, localId = `plugin-input-v1:${randomUUID()}`) {
        return SessionPendingEnqueueByMachineRequestV1Schema.parse({
            v: 1, sessionId, targetMachineId, localId,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
            requestedAction: { v: 1, kind: 'enqueue' },
        });
    }

    async function invoke(f: Awaited<ReturnType<typeof fixture>>, payload: unknown = request(f.session.id, f.source.id),
        run = false, verifiedInstallation = f.source.installationId) {
        const socket = createFakeSocket({
            data: {
                clientType: 'machine-scoped', machineId: f.source.id,
                authAuthority: 'present_user',
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: verifiedInstallation,
            },
        });
        machineUpdateHandler(f.account.id, socket as unknown as Socket, options);
        let response: unknown;
        const event = run ? SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2 : SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1;
        await getSocketHandler(socket, event)(payload, (value: unknown) => {
            response = value;
        });
        return (run ? SessionPendingExecutionRunEnqueueByMachineResponseV2Schema
            : SessionPendingEnqueueByMachineResponseV1Schema).parse(response).result;
    }

    it('admits the real source Machine and persists the pending message', async () => {
        const f = await fixture();
        const localId = `accepted-${randomUUID()}`;
        await expect(invoke(f, request(f.session.id, f.source.id, localId))).resolves.toEqual({ status: 'accepted', localId });
        await expect(db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId: f.session.id, localId } } }))
            .resolves.toMatchObject({ sessionId: f.session.id, localId, content: { t: 'plain' } });
    });

    it.each(['plain', 'e2ee'] as const)('keeps the %s collection mark and verified Account private to Home', async (mode) => {
        const f = await fixture(mode);
        const payload = request(f.session.id, f.source.id);
        const sourceSessionId = 'c222222222222222222222222';
        const content = mode === 'e2ee' ? { t: 'encrypted', c: 'aGVsbG8=' } : {
            t: 'plain',
            v: { role: 'user', content: { type: 'text', text: 'hello' }, meta: {
                [SESSION_INPUT_REQUEST_META_KEY]: { v: 1, producer: 'sessionAction',
                    sourceSession: { sourceSessionId, sourceTurnId: 'source-turn', via: 'action' }, permission: {} },
            } },
        };
        await expect(invoke(f, { ...payload, content, mayWait: true })).resolves.toEqual({
            status: 'accepted', localId: payload.localId,
        });
        const stored = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: f.session.id, localId: payload.localId } },
        });
        const receipt = readStoredSessionInputAdmissionReceipt(stored.inputAdmissionReceipt);
        expect(receipt).toMatchObject({ issuer: 'authenticatedMachine', mayWait: true, collectionAccountId: f.account.id });
        const oldReceipt = { v: 1, issuer: 'authenticatedMachine', admittedTarget: receipt?.admittedTarget };
        expect(projectSessionInputAdmissionReceipt(stored.inputAdmissionReceipt)).toEqual({ inputAdmissionReceipt: oldReceipt });
        expect(projectSessionInputAdmissionReceipt(stored.inputAdmissionReceipt, { nativeAdmission: true }))
            .toEqual({ inputAdmissionReceipt: oldReceipt });
    });

    it('ignores a forged collection mark on a question and rejects a body-supplied Account', async () => {
        const f = await fixture('e2ee');
        const payload = request(f.session.id, f.source.id);
        const question = { ...payload, content: { t: 'encrypted', c: 'cXVlc3Rpb24=' }, reply: { mode: 'wait' }, mayWait: true };
        await expect(invoke(f, { ...question, collectionAccountId: 'other-account' }))
            .resolves.toEqual({ status: 'rejected', code: 'session_input_invalid' });
        await expect(invoke(f, question)).resolves.toEqual({ status: 'accepted', localId: payload.localId });
        const stored = await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: f.session.id, localId: payload.localId } },
        });
        expect(readStoredSessionInputAdmissionReceipt(stored.inputAdmissionReceipt))
            .toMatchObject({ collectionAccountId: f.account.id });
        expect(readStoredSessionInputAdmissionReceipt(stored.inputAdmissionReceipt)).not.toHaveProperty('mayWait');
    });

    it('stores the signed Session caller Account across sharing and ignores the same mark on bearer input', async () => {
        const f = await fixture();
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sourceMachine = await db.machine.create({ data: {
            id: randomUUID(), accountId: guest.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'guest' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const source = await db.session.create({ data: {
            accountId: guest.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
        } });
        await db.sessionGrant.create({
            data: { principalKind: 'account', sessionId: f.session.id, createdByAccountId: f.account.id,
                accountId: guest.id, accessLevel: 'edit', canApprovePermissions: false },
        });

        await withAuthenticatedTestApp(app => {
            app.addHook('preHandler', async request => {
                if (request.headers['x-test-signed-session'] !== '1') return;
                // The network fixture supplies the facts stamped by external Action verification.
                request.externalActionExecutionAuthorized = true;
                request.externalActionInputConstraints = { models: null, permissionModes: null };
                request.externalActionExecutionAuthorizationBinding = {
                    accountId: guest.id,
                    sessionActionOrigin: { caller: { sessionId: source.id } },
                    sessionActionSource: { machineId: sourceMachine.id, installationId: sourceMachine.installationId },
                } as never;
            });
            sessionPendingRoutes(app);
        }, async app => {
            const content = { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
                text: 'shared message', admission: buildTrustedHostSessionInputAdmissionV1('agent'),
            }) };
            const enqueue = (localId: string, mode: 'terminal' | 'account', signed: boolean, mayWait?: true) => app.inject({
                method: 'POST', url: `/v2/sessions/${f.session.id}/pending`,
                headers: { 'x-test-user-id': guest.id, 'x-test-auth-token-kind': mode,
                    'x-happier-account-stored-content-protocol': '4', ...(signed ? { 'x-test-signed-session': '1' } : {}) },
                payload: { localId, content, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
                    ...(mayWait ? { mayWait } : {}), usageTimingV1: null },
            });
            for (const [mode, signed] of [['terminal', true], ['terminal', false], ['account', false]] as const) {
                const localId = randomUUID();
                const response = await enqueue(localId, mode, signed, true);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ didWrite: true, pending: { localId } });
                expect(response.body).not.toContain('mayWait');
                expect(response.body).not.toContain('collectionAccountId');
                const stored = await db.sessionPendingMessage.findUniqueOrThrow({
                    where: { sessionId_localId: { sessionId: f.session.id, localId } },
                });
                const receipt = readStoredSessionInputAdmissionReceipt(stored.inputAdmissionReceipt);
                expect(receipt).toMatchObject({ issuer: 'authenticatedAccount', actorAccountId: guest.id,
                    sessionRelationship: 'sharedEditor' });
                if (signed) expect(receipt).toMatchObject({ mayWait: true, collectionAccountId: guest.id });
                else {
                    expect(receipt).not.toHaveProperty('mayWait');
                    expect(receipt).not.toHaveProperty('collectionAccountId');
                }
            }

            // Steer now between Sessions is an ordinary enqueue without a waiting mark.
            const urgent = await enqueue(randomUUID(), 'terminal', true);
            expect(urgent.statusCode, urgent.body).toBe(200);
            expect(urgent.json()).toMatchObject({ didWrite: true });
            await db.session.update({ where: { id: f.session.id },
                data: { deliveryMutes: JSON.stringify([{ kind: 'sender_session', sessionId: source.id }]) } });
            const mutedLocalId = randomUUID();
            const muted = await enqueue(mutedLocalId, 'terminal', true);
            expect(muted.statusCode, muted.body).toBe(400);
            expect(muted.json()).toMatchObject({ code: 'session_input_muted' });
            await expect(db.sessionPendingMessage.count({ where: { sessionId: f.session.id, localId: mutedLocalId } }))
                .resolves.toBe(0);
        });
    });

    it('refuses an execution Run return without a Run recipient', async () => {
        const f = await fixture();
        const payload = request(f.session.id, f.source.id);
        await expect(invoke(f, { ...payload, startedWorkReturn: {
            kind: 'execution_run', sessionId: f.session.id, runId: 'reporting-child', localId: payload.localId,
        } })).resolves.toEqual({ status: 'rejected', code: 'session_input_invalid' });
        await expect(db.sessionPendingMessage.count({ where: { sessionId: f.session.id } })).resolves.toBe(0);
    });

    it('admits a committed child Session return once to its addressed Run', async () => {
        const f = await fixture();
        await db.machine.update({ where: { id: f.source.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            operationProtocolCapabilitiesRevision: 2,
        } });
        const original = {
            sourceSessionId: randomUUID(),
            sourceTurn: { id: 'child-turn', status: 'completed' as const },
        };
        const localId = `session-return:${deriveSessionFollowOriginalOccurrenceKeyV1(original)}`;
        const payload = {
            ...request(f.session.id, f.source.id, localId),
            v: 2,
            recipient: { kind: 'execution_run', runId: 'starter-run' },
            startedWorkReturn: { kind: 'session', sessionId: f.session.id, ...original, localId },
        };
        const otherLocalId = 'different-return-id';
        await expect(invoke(f, { ...payload, localId: otherLocalId,
            startedWorkReturn: { ...payload.startedWorkReturn, localId: otherLocalId } }, true))
            .resolves.toEqual({ status: 'rejected', code: 'session_input_invalid' });
        await expect(invoke(f, payload, true)).resolves.toEqual({ status: 'accepted', localId });
        await expect(invoke(f, payload, true)).resolves.toEqual({ status: 'alreadyAccepted', localId });
        await expect(db.sessionPendingMessage.findMany({ where: { sessionId: f.session.id } }))
            .resolves.toMatchObject([{ localId, targetExecutionRunId: 'starter-run',
                inputAdmissionReceipt: { startedWorkReturn: payload.startedWorkReturn } }]);
    });


    it('admits a child Session return once to the lead Session', async () => {
        const f = await fixture();
        const source = {
            sourceSessionId: randomUUID(),
            sourceTurn: { id: 'child-turn', status: 'completed' },
        } as const;
        const localId = deriveStartedSessionTurnReturnLocalIdV1(source);
        const startedWork = { kind: 'session', sessionId: f.session.id, ...source, localId } as const;
        const returnedAnswer = {
            startedWork,
            meantFor: { kind: 'execution_run', sessionId: f.session.id, runId: 'ended-starter' },
            outcome: 'answer',
            delivery: 'wake',
        } as const;
        const meta = withSessionInputRequestV1({}, {
            v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {}, returnedAnswer,
        });
        const payload = {
            ...request(f.session.id, f.source.id, localId),
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Child finished' }, meta } },
            startedWorkReturn: startedWork,
        };
        await expect(invoke(f, payload)).resolves.toEqual({ status: 'accepted', localId });
        await expect(invoke(f, payload)).resolves.toEqual({ status: 'alreadyAccepted', localId });
        const wrongLocalId = 'different-return-id';
        await expect(invoke(f, { ...payload, localId: wrongLocalId,
            startedWorkReturn: { ...startedWork, localId: wrongLocalId } }))
            .resolves.toEqual({ status: 'rejected', code: 'session_input_invalid' });
        await expect(db.sessionPendingMessage.findMany({ where: { sessionId: f.session.id } }))
            .resolves.toMatchObject([{ localId, targetExecutionRunId: null,
                inputAdmissionReceipt: { startedWorkReturn: startedWork } }]);
        const viewer = { actorUserId: f.account.id, sessionId: f.session.id,
            authentication: createPresentUserSessionAccessAuthentication() };
        const sessionQueue = await listPendingMessages(viewer);
        expect(sessionQueue).toMatchObject({ ok: true, pending: [{ localId }] });
        if (!sessionQueue.ok) throw new Error(sessionQueue.error);
        const row = sessionQueue.pending[0]!;
        expect(row).not.toHaveProperty('recipient');
        expect(row).not.toHaveProperty('startedWorkReturnAdmitted');
        const stored = row.content;
        if (!stored || typeof stored !== 'object' || !('t' in stored) || stored.t !== 'plain'
            || !('v' in stored) || !stored.v || typeof stored.v !== 'object' || !('meta' in stored.v)) {
            throw new Error('Pending return content is missing');
        }
        expect(readSessionInputRequest(stored.v.meta, 'stored')).toMatchObject({ returnedAnswer });
        await expect(listPendingMessages({ ...viewer, targetExecutionRunId: 'ended-starter' }))
            .resolves.toMatchObject({ ok: true, pending: [] });
    });

    it('attests the terminal Workflow only for its origin Session and deduplicates replay', async () => {
        const f = await fixture();
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: f.source.id }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            operationProtocolCapabilitiesRevision: 2,
        } });
        const workflowRunId = randomUUID();
        const starterRunId = 'starting-run';
        const now = new Date();
        const otherSession = await db.session.create({ data: {
            accountId: f.account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
        } });
        await db.automationRun.create({ data: {
            id: workflowRunId, accountId: f.account.id, originKind: 'direct', originSessionId: otherSession.id,
            state: 'succeeded', causeKind: null, scheduledAt: now, dueAt: now, finishedAt: now,
            workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: 'opaque',
        } });
        const localId = `workflow-return:${createHash('sha256').update(JSON.stringify([workflowRunId, starterRunId])).digest('base64url')}`;
        const fallback = { ...request(f.session.id, f.source.id, localId), startedWorkReturn: {
            kind: 'workflow_run' as const, sessionId: f.session.id, workflowRunId, starterRunId, localId,
        } };
        const payload = { ...fallback, v: 2, recipient: { kind: 'execution_run', runId: starterRunId } };
        const status = { v: 1, operation: 'check_workflow_return', sessionId: f.session.id,
            targetMachineId: f.source.id, localId, startedWorkReturn: fallback.startedWorkReturn };
        await expect(invoke(f, payload, true)).resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        await expect(invoke(f, status)).resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        await db.automationRun.update({ where: { id: workflowRunId }, data: { originSessionId: f.session.id, accountId: requester.id } });
        await expect(invoke(f, payload, true)).resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        await expect(invoke(f, status)).resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        await db.automationRun.update({ where: { id: workflowRunId }, data: { accountId: f.account.id } });
        await expect(invoke(f, payload, true, randomUUID()))
            .resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        await expect(invoke(f, { ...payload, localId: 'wrong-pending-id' }, true))
            .resolves.toEqual({ status: 'rejected', code: 'session_input_invalid' });
        await expect(db.sessionPendingMessage.count({ where: { sessionId: f.session.id } })).resolves.toBe(0);
        await expect(invoke(f, status)).resolves.toEqual({ status: 'rejected', code: 'session_input_workflow_return_not_accepted' });
        await expect(db.sessionPendingMessage.count({ where: { sessionId: f.session.id } })).resolves.toBe(0);
        await expect(invoke(f, payload, true)).resolves.toEqual({ status: 'accepted', localId });
        await expect(invoke(f, status)).resolves.toEqual({ status: 'alreadyAccepted', localId });
        await expect(invoke(f, status, false, randomUUID()))
            .resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        // A newly routed offer after lost acknowledgement must keep the original Run target and content.
        await expect(invoke(f, { ...fallback, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'rerouted' } } } }))
            .resolves.toEqual({ status: 'alreadyAccepted', localId });
        const rows = await db.sessionPendingMessage.findMany({ where: { sessionId: f.session.id, localId } });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ targetExecutionRunId: starterRunId, content: payload.content });
        expect(projectSessionInputAdmissionReceipt(rows[0]?.inputAdmissionReceipt).inputAdmissionReceipt)
            .not.toHaveProperty('startedWorkReturn');
        expect(projectSessionInputAdmissionReceipt(rows[0]?.inputAdmissionReceipt, { nativeAdmission: true }).inputAdmissionReceipt)
            .toHaveProperty('startedWorkReturn', payload.startedWorkReturn);
    });

    it('rejects a revoked source Machine before enqueue admission', async () => {
        const f = await fixture();
        await db.machine.update({ where: { id: f.source.id }, data: { revokedAt: new Date() } });
        await expect(invoke(f)).resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        await expect(db.sessionPendingMessage.count({ where: { sessionId: f.session.id } })).resolves.toBe(0);
    });

    it('rejects an unavailable source Machine before enqueue admission', async () => {
        const f = await fixture();
        await db.machine.update({ where: { id: f.source.id }, data: { replacedByMachineId: f.target.id } });
        await expect(invoke(f)).resolves.toEqual({ status: 'rejected', code: 'session_input_unauthorized' });
        await expect(db.sessionPendingMessage.count({ where: { sessionId: f.session.id } })).resolves.toBe(0);
    });
});
