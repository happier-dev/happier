import { createHash, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineRequestV1Schema, SessionPendingEnqueueByMachineResponseV1Schema, encodePlainMachineStoredContent } from '@happier-dev/protocol';

import { deriveSessionFollowOriginalOccurrenceKeyV1, deriveStartedSessionTurnReturnLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import {
    SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2,
    SessionPendingExecutionRunEnqueueByMachineResponseV2Schema,
} from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';

import { readSessionInputRequest, withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { listPendingMessages } from '@/app/session/pending/pendingMessageService';
import { db } from '@/storage/db';
import { projectSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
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

    async function fixture() {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'source' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const target = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'target' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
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
