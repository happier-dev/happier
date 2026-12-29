import { createHash, randomUUID } from 'node:crypto';
import { Server, type Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64,
    buildAccountStoredContentCompatibilityHttpHeadersV1, buildAccountStoredContentCompatibilitySocketAuthV1,
    createPlainSessionOwnerMetadataEnvelopeV1, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { publicShareRoutes } from '@/app/api/routes/share/publicShareRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAuthenticatedFakeSocket, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { resolveSessionScopedSocketBinding } from '../sessionScopedBinding';
import { registerSocketRpcHandlers } from './registerSocketRpcHandlers';
import { buildRpcMethodRoom } from './rpcMethodRoom';

const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
    buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
).evaluation;

describe('Session work admission after Machine grant withdrawal', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-work-admission-', initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_session-work-admission', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('requires edit access for demand observation on a stopped Home-hosted Session', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = randomUUID();
        await db.session.create({ data: {
            id: sessionId, accountId: owner.id, tag: randomUUID(), active: false, encryptionMode: 'plain', metadata: '{}',
            runtimeMachineTarget: { kind: 'home', homeId: 'srv_session-work-admission', accountId: owner.id, sessionId },
        } });
        await db.sessionGrant.createMany({ data: [
            { principalKind: 'account', sessionId, createdByAccountId: owner.id, accountId: editor.id, accessLevel: 'edit' },
            { principalKind: 'account', sessionId, createdByAccountId: owner.id, accountId: viewer.id, accessLevel: 'view' },
        ] });
        const io = new Server();
        const presence = createSessionPublisherPresence();
        const refresh = async (accountId: string) => {
            const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
            const caller = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                clientType: 'user-scoped', accountStoredContentCompatibility,
            } }), { handshake: { auth: { token } } });
            registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
                method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`, params: {},
            }, callback);
            expect(callback).toHaveBeenCalledOnce();
            return callback.mock.calls[0]![0];
        };
        try {
            expect(await refresh(viewer.id)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(await refresh(editor.id)).toMatchObject({
                ok: true, result: { status: 'unavailable', code: 'target_unavailable' },
            });
        } finally { io.sockets.sockets.clear(); }
    });

    // Attachments require Use; headerless filesystem transfers require Manage.
    // Both enter the real protected receiver guard after Session admission.
    it.each([['attachment', 'plain', 'ordinary'], ['raw', 'plain', 'ordinary'], ['raw', 'e2ee', 'ordinary'], ['raw', 'plain', 'Workflow step']] as const)('refuses new work on the retained publisher while preserving Stop, cancel and reads (%s, %s owner, %s Session)', async (transferCarrier, ownerEncryptionMode, sessionKind) => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: ownerEncryptionMode } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: 'work-admission', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2, 3] } }, operationProtocolCapabilitiesRevision: 1 } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: transferCarrier === 'raw' ? 'admin' : 'view' })))
            .toMatchObject({ kind: 'saved' });
        const session = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(),
            encryptionMode: ownerEncryptionMode, metadata: '{}' } });
        if (sessionKind === 'Workflow step') {
            const at = new Date();
            const run = await db.automationRun.create({ data: { accountId: guest.id, originKind: 'direct', causeKind: null,
                state: 'running', scheduledAt: at, dueAt: at, workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: 'accepted-by-workflow-owner', assignments: { create: { machineId: machine.id,
                    admittedMachineInstallationId: machine.installationId, admittedMachineRole: 'use' } } } });
            await db.session.update({ where: { id: session.id }, data: { originKind: 'run_step', originRunId: run.id } });
        }
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: guest.id,
            machineId: machine.id, sessionId: session.id, data: 'opaque-session-key' }))).toMatchObject({ ok: true });
        const admitted = await resolveSessionScopedSocketBinding({ userId: guest.id, machineId: machine.id, sessionId: session.id });
        expect(admitted.ok).toBe(true);
        if (!admitted.ok) throw new Error('Publisher admission failed');

        // Only Socket.IO delivery is substituted: real tokens, grants, binding,
        // database and registered RPC admission/forwarding remain in the path.
        const emitWithAck = vi.fn(async (_event: string, _request: unknown) => ({ delivered: true }));
        const target = createAuthenticatedFakeSocket({ id: randomUUID(), data: { clientType: 'session-scoped',
            userId: guest.id, accountStoredContentCompatibility, sessionScopedBinding: admitted.binding },
            timeout: () => ({ emitWithAck }) });
        const io = new Server();
        io.sockets.sockets.set(target.id, target as unknown as Socket);
        io.sockets.adapter.rooms.set(getAccountSessionSocketRoom(guest.id, session.id), new Set([target.id]));
        const presence = createSessionPublisherPresence();
        expect(await presence.registerPublisher({ socket: target,
            binding: { accountId: guest.id, machineId: machine.id, sessionId: session.id },
            completeActivitySnapshot: { state: 'unknown', activeCount: 0 } })).toMatchObject({ status: 'registered' });
        const token = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user' });
        const caller = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
            clientType: 'user-scoped', accountStoredContentCompatibility,
        } }), { handshake: { auth: { token } } });
        registerSocketRpcHandlers({ userId: guest.id, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
        // The computer that runs the Session: what its Agent asks for itself arrives here.
        const hostToken = await createAccountTokenForTests(custodian.id, { kind: 'terminal', authority: 'account_automation' });
        const hostDaemon = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
            clientType: 'machine-scoped', machineId: machine.id, authTokenKind: 'terminal', authAuthority: 'account_automation',
            verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility,
        } }), { handshake: { auth: { token: hostToken } } });
        registerSocketRpcHandlers({ userId: custodian.id, socket: hostDaemon as unknown as Socket, io, sessionPublisherPresence: presence });
        const call = async (rpcMethod: string, requestingSocket = caller) => {
            const method = `${session.id}:${rpcMethod}`;
            io.sockets.adapter.rooms.set(buildRpcMethodRoom({ userId: guest.id, method }), new Set([target.id]));
            const callback = vi.fn();
            emitWithAck.mockClear();
            await triggerSocketHandler(requestingSocket, SOCKET_RPC_EVENTS.CALL, { method, params: 'sealed-work-request',
                ...(transferCarrier === 'attachment' && rpcMethod === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT ? { transferRouting: {
                    t: 'session_attachment_upload_v1', sessionId: session.id, method: rpcMethod,
                } } : {}),
                ...(requestingSocket === hostDaemon ? { authorization: { kind: 'session.action', sessionId: session.id, origin: {
                    v: 1, caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 1 },
                    sourceTurnId: 'admitted-turn', requestId: randomUUID(), callerPermissionMode: 'default',
                } } } : {}),
            }, callback);
            expect(callback).toHaveBeenCalledOnce();
            return callback.mock.calls[0]![0];
        };
        const workMethods = [RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, SESSION_RPC_METHODS.EXECUTION_RUN_START, SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START,
            SESSION_RPC_METHODS.EXECUTION_RUN_SEND, SESSION_RPC_METHODS.SESSION_REVIEW_START_INLINE,
            SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START, SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
            SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1, SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START,
            SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2, SESSION_RPC_METHODS.EXECUTION_RUN_ACTION,
            SESSION_RPC_METHODS.SESSION_COMPACT, SESSION_RPC_METHODS.SESSION_GOAL_SET,
            SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW,
            SESSION_RPC_METHODS.SESSION_ROLLBACK, SESSION_RPC_METHODS.SESSION_CHECKPOINT_CODE_ROLLBACK];
        try {
            const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
            const editorGrant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
                createdByAccountId: guest.id, accountId: editor.id, accessLevel: 'edit' } });
            const editorToken = await createAccountTokenForTests(editor.id, { kind: 'account', authority: 'present_user' });
            const editorSocket = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                clientType: 'user-scoped', accountStoredContentCompatibility,
            } }), { handshake: { auth: { token: editorToken } } });
            registerSocketRpcHandlers({ userId: editor.id, socket: editorSocket as unknown as Socket, io,
                sessionPublisherPresence: presence });
            expect(await call(SESSION_RPC_METHODS.SESSION_GOAL_SET, editorSocket)).toMatchObject({ ok: true, result: { delivered: true } });
            // A share editor's ordinary input and Resume carry no owner proof.
            expect(emitWithAck.mock.calls[0]?.[1]).not.toHaveProperty('authorization.authority');
            expect(await call(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, editorSocket)).toMatchObject({ ok: true, result: { delivered: true } });
            expect(emitWithAck.mock.calls[0]?.[1]).toHaveProperty('authorization', { kind: 'session.write', sessionId: session.id });
            expect.soft(await call(SESSION_RPC_METHODS.EXECUTION_RUN_START, editorSocket)).toMatchObject({
                ok: true, result: { delivered: true },
            });
            expect.soft(emitWithAck.mock.calls[0]?.[1]).toMatchObject({
                authorization: { kind: 'session.write', sessionId: session.id },
                actingAccountId: editor.id,
                machineAdmission: { actorAccountId: guest.id, machineId: machine.id, installationId: machine.installationId },
            });
            expect.soft(emitWithAck.mock.calls[0]?.[1]).not.toHaveProperty('authorization.authority');
            if (transferCarrier === 'attachment') {
                // A still-authenticated predecessor installation can have placement and an access key.
                // Its machine registration has no requester execution capability answer.
                await db.machine.update({ where: { id: machine.id }, data: { operationProtocolCapabilities: {},
                    operationProtocolCapabilitiesRevision: 0 } });
                try {
                    const refusal = await call(SESSION_RPC_METHODS.EXECUTION_RUN_START, editorSocket);
                    expect(refusal).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
                        error: expect.stringMatching(/computer.*update/i), effectAttempted: false });
                    expect(emitWithAck).not.toHaveBeenCalled();
                } finally {
                    await db.machine.update({ where: { id: machine.id }, data: {
                        operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] },
                            sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
                        operationProtocolCapabilitiesRevision: 1 } });
                }
            }
            const runControls = [SESSION_RPC_METHODS.EXECUTION_RUN_STOP, SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1];
            for (const method of runControls) {
                expect.soft(await call(method, editorSocket), method).toMatchObject({ ok: true, result: { delivered: true } });
                expect.soft(emitWithAck.mock.calls[0]?.[1], method).toMatchObject({
                    method: `${session.id}:${method}`, authorization: { kind: 'session.write', sessionId: session.id },
                });
                expect.soft(emitWithAck.mock.calls[0]?.[1], method).not.toHaveProperty('authorization.authority');
            }
            expect(await call(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, editorSocket)).toMatchObject({
                ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
            });
            expect(emitWithAck).not.toHaveBeenCalled();
            for (const method of runControls) {
                expect(await call(method), method).toMatchObject({ ok: true, result: { delivered: true } });
                expect.soft(emitWithAck.mock.calls[0]?.[1], method).toMatchObject({
                    authorization: { kind: 'session.write', sessionId: session.id, authority: 'sessionOwner' },
                });
            }
            const cancelWait = SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL;
            expect(await call(cancelWait, editorSocket)).toEqual({ ok: true, result: { delivered: true } });
            expect(emitWithAck.mock.calls[0]?.[1]).toMatchObject({
                method: `${session.id}:${cancelWait}`, params: 'sealed-work-request',
                authorization: { kind: 'session.write', sessionId: session.id },
            });
            const childControl = SESSION_RPC_METHODS.SESSION_NATIVE_SUBAGENT_CONTROL;
            expect(await call(childControl, editorSocket)).toEqual({ ok: true, result: { delivered: true } });
            expect(emitWithAck.mock.calls[0]?.[1]).toMatchObject({
                method: `${session.id}:${childControl}`,
                params: 'sealed-work-request',
                authorization: { kind: 'session.write', sessionId: session.id },
            });
            expect(emitWithAck.mock.calls[0]?.[1]).not.toHaveProperty('authorization.authority');
            // The Session's owner asks for the list of Runs as its owner. Another person in the Session doesn't.
            const listRuns = SESSION_RPC_METHODS.EXECUTION_RUN_LIST;
            expect(await call(listRuns)).toMatchObject({ ok: true, result: { delivered: true } });
            expect(emitWithAck.mock.calls[0]?.[1]).toMatchObject({
                authorization: { kind: 'session.write', sessionId: session.id, authority: 'sessionOwner' } });
            expect(await call(listRuns, editorSocket)).toMatchObject({ ok: true, result: { delivered: true } });
            expect(emitWithAck.mock.calls[0]?.[1]).toMatchObject({ authorization: { kind: 'session.write', sessionId: session.id } });
            expect(emitWithAck.mock.calls[0]?.[1]).not.toHaveProperty('authorization.authority');
            // The computer's owner has no part in the guest's Session.
            const custodianToken = await createAccountTokenForTests(custodian.id, { kind: 'account', authority: 'present_user' });
            const custodianSocket = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                clientType: 'user-scoped', accountStoredContentCompatibility,
            } }), { handshake: { auth: { token: custodianToken } } });
            registerSocketRpcHandlers({ userId: custodian.id, socket: custodianSocket as unknown as Socket, io,
                sessionPublisherPresence: presence });
            expect(await call(listRuns, custodianSocket)).toMatchObject({ ok: false });
            expect(emitWithAck).not.toHaveBeenCalled();
            await db.sessionGrant.update({ where: { id: editorGrant.id }, data: { accessLevel: 'view' } });
            expect(await call(listRuns, editorSocket)).toMatchObject({ ok: true, result: { delivered: true } });
            const runMutations = [
                SESSION_RPC_METHODS.EXECUTION_RUN_START,
                SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
                SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
                SESSION_RPC_METHODS.EXECUTION_RUN_SEND,
                SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
                SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START,
                SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1,
                SESSION_RPC_METHODS.EXECUTION_RUN_ACTION,
                SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START,
                SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2,
                SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL,
                SESSION_RPC_METHODS.EXECUTION_RUN_USER_TRANSCRIPT_COMMIT_V1,
                RPC_METHODS.SESSION_PERMISSION_RESPOND,
                RPC_METHODS.SESSION_USER_ACTION_ANSWER,
                SESSION_RPC_METHODS.SESSION_STRUCTURED_QUESTION_RESPOND_V1,
            ];
            for (const method of runMutations) {
                const refusal = await call(method, editorSocket);
                expect.soft(refusal, method).toMatchObject({
                    ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: expect.stringMatching(/\S/),
                });
                if (method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND || method === RPC_METHODS.SESSION_PERMISSION_RESPOND) {
                    expect.soft(refusal, method).toMatchObject({
                        failureCause: { errorCode: method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND
                            ? 'session_input_not_allowed' : 'session_approval_not_allowed' },
                        effectAttempted: false,
                    });
                }
                expect.soft(emitWithAck, method).not.toHaveBeenCalled();
            }
            expect(await call(cancelWait, editorSocket)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(emitWithAck).not.toHaveBeenCalled();
            expect(await call(childControl, editorSocket)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(emitWithAck).not.toHaveBeenCalled();
            await db.sessionGrant.delete({ where: { id: editorGrant.id } });
            for (const method of [SESSION_RPC_METHODS.EXECUTION_RUN_START, SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
                SESSION_RPC_METHODS.EXECUTION_RUN_SEND]) {
                expect(await call(method, editorSocket), method).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
                expect(emitWithAck).not.toHaveBeenCalled();
            }
            for (const method of runControls) {
                expect(await call(method, editorSocket), method).toMatchObject({ ok: false });
                expect(emitWithAck).not.toHaveBeenCalled();
            }
            if (transferCarrier === 'raw' && ownerEncryptionMode === 'plain' && sessionKind === 'ordinary') {
                await db.session.update({ where: { id: session.id }, data: {
                    metadata: JSON.stringify({ v: 1 }), metadataLayoutVersion: 1,
                    ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })),
                } });
                const linkToken = randomUUID();
                await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: guest.id,
                    tokenHash: createHash('sha256').update(linkToken).digest(), isConsentRequired: false } });
                await withAuthenticatedTestApp(publicShareRoutes, async app => {
                    const read = await app.inject({ url: `/v1/public-share/${linkToken}`, headers: {
                        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                        authorization: `Bearer ${editorToken}`,
                    } });
                    expect(read.statusCode, read.body).toBe(200);
                }, { authentication: 'real' });
                for (const method of runControls) {
                    expect(await call(method, editorSocket), method).toMatchObject({ ok: false });
                    expect(emitWithAck).not.toHaveBeenCalled();
                }
            }
            // Home admits a fresh Run start only for the Session's own Account and forwards that proof.
            expect(await call(SESSION_RPC_METHODS.EXECUTION_RUN_START)).toMatchObject({ ok: true, result: { delivered: true } });
            expect(emitWithAck.mock.calls[0]?.[1]).toMatchObject({
                authorization: { kind: 'session.write', sessionId: session.id, authority: 'sessionOwner' },
                machineAdmission: { actorAccountId: guest.id, custodianAccountId: custodian.id,
                    machineId: machine.id, installationId: machine.installationId },
            });

            for (const method of workMethods) {
                expect(await call(method), method).toMatchObject({ ok: true, result: { delivered: true } });
            }
            expect(await call(SESSION_RPC_METHODS.SESSION_GOAL_SET, hostDaemon)).toMatchObject({ ok: true, result: { delivered: true } });
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                machineId: machine.id, principal: { kind: 'account', accountId: guest.id } })))
                .toMatchObject({ kind: 'removed' });
            expect(target.connected).toBe(true);
            for (const method of workMethods) {
                expect.soft(await call(method), method).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
                expect.soft(emitWithAck, method).not.toHaveBeenCalled();
            }
            // An accepted Run goes on: its own Agent on its own computer keeps what it may ask for itself.
            expect.soft(await call(SESSION_RPC_METHODS.SESSION_GOAL_SET, hostDaemon), 'own computer').toMatchObject(
                sessionKind === 'Workflow step' ? { ok: true, result: { delivered: true } } : { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
            for (const method of [SESSION_RPC_METHODS.EXECUTION_RUN_STOP, SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
                SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL, SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1,
                SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, SESSION_RPC_METHODS.SESSION_GOAL_CLEAR,
                SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_STOP, SESSION_RPC_METHODS.EXECUTION_RUN_GET]) {
                expect(await call(method), method).toMatchObject({ ok: true, result: { delivered: true } });
            }
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: transferCarrier === 'raw' ? 'admin' : 'view' })))
                .toMatchObject({ kind: 'saved' });
            for (const method of workMethods) {
                expect(await call(method), method).toMatchObject({ ok: true, result: { delivered: true } });
            }
        } finally { io.sockets.sockets.clear(); }
    });

    it.each(['active Session', 'inactive Machine'] as const)('admits native reset credit only for the Machine custodian through the %s carrier', async carrier => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: 'native-credit', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
            machineId: machine.id, principal: { kind: 'account', accountId: guest.id }, level: 'view' })))
            .toMatchObject({ kind: 'saved' });

        const io = new Server();
        const presence = createSessionPublisherPresence();
        const emitWithAck = vi.fn(async (_event: string, _request: unknown) => ({ delivered: true }));
        const call = async (accountId: string, origin: 'person' | 'scoped' | 'terminal_agent' | 'editor' = 'person') => {
            const active = carrier === 'active Session';
            const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
            const callerAccountId = origin === 'editor' ? guest.id : accountId;
            if (origin === 'editor') await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
                createdByAccountId: accountId, accountId: callerAccountId, accessLevel: 'edit' } });
            let target = createAuthenticatedFakeSocket({ id: randomUUID(), data: { clientType: 'machine-scoped',
                userId: owner.id, machineId: machine.id, verifiedMachineInstallationId: machine.installationId,
                accountStoredContentCompatibility }, timeout: () => ({ emitWithAck }) });
            if (active) {
                expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId,
                    machineId: machine.id, sessionId: session.id, data: 'opaque-session-key' }))).toMatchObject({ ok: true });
                const admitted = await resolveSessionScopedSocketBinding({ userId: accountId, machineId: machine.id, sessionId: session.id });
                if (!admitted.ok) throw new Error('Publisher admission failed');
                target = createAuthenticatedFakeSocket({ id: randomUUID(), data: { clientType: 'session-scoped',
                    userId: accountId, accountStoredContentCompatibility, sessionScopedBinding: admitted.binding },
                    timeout: () => ({ emitWithAck }) });
                io.sockets.sockets.set(target.id, target as unknown as Socket);
                io.sockets.adapter.rooms.set(getAccountSessionSocketRoom(accountId, session.id), new Set([target.id]));
                expect(await presence.registerPublisher({ socket: target,
                    binding: { accountId, machineId: machine.id, sessionId: session.id },
                    completeActivitySnapshot: { state: 'unknown', activeCount: 0 } })).toMatchObject({ status: 'registered' });
            }
            const method = active ? `${session.id}:${SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT}`
                : `${machine.id}:${RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT}`;
            io.sockets.sockets.set(target.id, target as unknown as Socket);
            io.sockets.adapter.rooms.set(buildRpcMethodRoom({ userId: active ? accountId : owner.id, method }), new Set([target.id]));
            const credential = origin === 'terminal_agent' ? { kind: 'terminal', authority: 'account_automation' } as const
                : { kind: 'account', authority: 'present_user' } as const;
            const token = await createAccountTokenForTests(callerAccountId, credential);
            const caller = origin === 'scoped' ? Object.assign(target, { handshake: { auth: { token } } })
                : Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                    clientType: 'user-scoped', authTokenKind: credential.kind, authAuthority: credential.authority,
                    accountStoredContentCompatibility,
                } }), { handshake: { auth: { token } } });
            registerSocketRpcHandlers({ userId: callerAccountId, socket: caller as unknown as Socket, io, sessionPublisherPresence: presence });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method,
                params: { sessionId: session.id, issueFingerprint: 'usage-limit:codex:turn:1000:no-reset' } }, callback);
            expect(callback).toHaveBeenCalledOnce();
            return callback.mock.calls[0]![0];
        };
        try {
            expect(await call(owner.id)).toMatchObject({ ok: true, result: { delivered: true } });
            expect(emitWithAck).toHaveBeenCalledOnce();
            emitWithAck.mockClear();
            expect.soft(await call(guest.id)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
                effectAttempted: false, failureCause: { errorCode: 'custodian_only' } });
            expect.soft(emitWithAck).not.toHaveBeenCalled();
            emitWithAck.mockClear();
            expect(await call(owner.id, 'scoped')).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(emitWithAck).not.toHaveBeenCalled();
            expect(await call(owner.id, 'terminal_agent')).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
                effectAttempted: false, failureCause: { errorCode: 'action_interactive_review_required' } });
            expect(emitWithAck).not.toHaveBeenCalled();
            if (carrier === 'active Session') {
                expect(await call(owner.id, 'editor')).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
                expect(emitWithAck).not.toHaveBeenCalled();
            }
        } finally { io.sockets.sockets.clear(); }
    });
});
