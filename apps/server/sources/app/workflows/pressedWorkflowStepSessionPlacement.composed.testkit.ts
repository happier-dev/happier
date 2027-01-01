import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { expect } from 'vitest';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import {
    bindRestrictedSessionSocketSigningPathV1,
    deriveRestrictedSpawnSessionCreationTagV1,
} from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { openWorkflowStepSessionOwnerFactsV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';
import { createSessionDataKeyCipher } from '../../../../cli/src/api/encryption';
import { openResourceDataKeyEnvelope } from '../../../../cli/src/api/encryption/resourceDataKey';
import { readRestrictedSessionBirthCarrier, readRestrictedSessionWorkflowStep } from '../../../../cli/src/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { callSocketRpc } from '@happier-dev/sync-client';

import { accessKeysRoutes } from '@/app/api/routes/accessKeys/accessKeysRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { startSocket } from '@/app/api/socket';
import { currentAccountStoredContentCompatibilityHeaders, currentAccountStoredContentCompatibilitySocketAuth } from '@/app/api/testkit/accountStoredContentCompatibility';
import type { Fastify } from '@/app/api/types';
import { db } from '@/storage/db';
import { ProviderEnforcedPermissionHandler } from '../../../../cli/src/agent/permissions/providerEnforced/handler';
import { createMutableApiSessionClientFixture } from '../../../../cli/src/testkit/backends/sessionFixtures';

export function registerPressedWorkflowStepSessionPlacementRoutes(app: Fastify): void {
    registerSessionCreateOrLoadRoute(app);
    registerSessionListingRoutes(app);
    accessKeysRoutes(app);
    sessionPendingRoutes(app);
    const closeSockets = startSocket(app);
    app.addHook('onClose', closeSockets);
}

export async function birthPressedWorkflowStepSession(input: Readonly<{
    observePublication?: (publish: () => Promise<void>) => Promise<void>;
    app: Fastify;
    child: ExternalActionExecutionAuthorizationV1;
    privateKey: Uint8Array;
    machineBearer: string;
    requesterBearer: string;
    requesterEncryption?: Readonly<{ recoverySecret: Uint8Array; runDataKey: Uint8Array }>;
}>) {
    const { app, child, privateKey, machineBearer, requesterBearer, requesterEncryption } = input;
    const { accountId, actionId, installationId, machineId, requestId, serverIdentityId, target, enrolledWorkflowRunStep } = child.binding;
    if (!enrolledWorkflowRunStep?.pressed) throw new Error('Expected the pressed Workflow step credential');
    const signed = (method: 'GET' | 'POST', path: string, body?: unknown) => ({
        ...currentAccountStoredContentCompatibilityHeaders,
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: child.token,
        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
            authorizationToken: child.token, effectActionId: actionId, installationId, requestId,
            method, path, body, target, privateKey,
        }),
    });
    const carrier = readRestrictedSessionBirthCarrier(child);
    if (requesterEncryption && !carrier) throw new Error('Expected the admitted Session birth');
    const openedKey = requesterEncryption && carrier && await openResourceDataKeyEnvelope({
        credentials: {
            encryption: { type: 'legacy', secret: requesterEncryption.recoverySecret },
        } satisfies Parameters<typeof openResourceDataKeyEnvelope>[0]['credentials'],
        dataEncryptionKey: carrier.birth.dataEncryptionKey, purpose: 'session',
    });
    if (requesterEncryption && !openedKey) throw new Error('The requester could not open the Session key');
    const cipher = openedKey ? createSessionDataKeyCipher(openedKey) : undefined;
    const encode = (value: unknown) => cipher ? cipher.seal(value) : JSON.stringify(value);
    const ownerMetadata = carrier?.birth.ownerMetadata ?? { t: 'plain', v: { v: 1 } } as const;
    const sharedMetadata = { ciphertext: await encode({ v: 1 }) };
    const birth = {
        tag: deriveRestrictedSpawnSessionCreationTagV1(child.binding),
        originKind: 'run_step', originRunId: enrolledWorkflowRunStep.runId,
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1, sharedMetadata, ownerMetadata,
        ...(carrier ? { preparedFinalSessionId: carrier.birth.sessionId,
            ownerRecipientContentPublicKeyFingerprint: carrier.workflowStep?.recipientFingerprint,
            dataEncryptionKey: carrier.birth.dataEncryptionKey, encryptionMode: 'e2ee' }
            : { dataEncryptionKey: null, encryptionMode: 'plain' }),
    };
    const born = await app.inject({ method: 'POST', url: '/v1/sessions', payload: birth,
        headers: { authorization: `Bearer ${machineBearer}`, ...signed('POST', '/v1/sessions', birth) } });
    expect(born.statusCode, born.body).toBe(200);
    const { session: { id: sessionId } } = born.json<{ session: { id: string } }>();
    const placement = { homeId: serverIdentityId, accountId, sessionId, machineId, installationId };
    expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { runtimeMachineTarget: true } }))
        .toEqual({ runtimeMachineTarget: placement });
    const requesterHeaders = { authorization: `Bearer ${requesterBearer}`, ...currentAccountStoredContentCompatibilityHeaders };
    if (carrier && requesterEncryption && openedKey) {
        expect(openWorkflowStepSessionOwnerFactsV1({ ...requesterEncryption, sessionId,
            sessionDataKey: openedKey, ownerMetadata })).toMatchObject({ sessionId });
    }
    const publish = async () => { await readRestrictedSessionWorkflowStep(child)?.publish?.(sessionId); };
    if (input.observePublication) await input.observePublication(publish);
    else await publish();

    const address = app.server.address();
    const serverUrl = address && typeof address === 'object'
        ? `http://127.0.0.1:${address.port}` : await app.listen({ host: '127.0.0.1', port: 0 });
    const detailUrl = `/v2/sessions/${sessionId}`;
    const readDetail = () => app.inject({ method: 'GET', url: detailUrl,
        headers: { authorization: `Bearer ${machineBearer}`, ...signed('GET', detailUrl) } });
    const connect = (authorization: Readonly<Record<string, unknown>>) => {
        const socket = connectSocket(serverUrl, { path: '/v1/updates', transports: ['websocket'], reconnection: false,
            auth: { ...currentAccountStoredContentCompatibilitySocketAuth, ...authorization } });
        return new Promise<Socket>((resolve, reject) => {
            socket.once('connect', () => resolve(socket));
            socket.once('connect_error', error => { socket.disconnect(); reject(error); });
        });
    };
    const connectSession = () => connect({ token: machineBearer, clientType: 'session-scoped', sessionId, machineId,
        restrictedSessionExecution: signed('GET', bindRestrictedSessionSocketSigningPathV1(sessionId)) });
    const questionId = randomUUID();
    const question = 'Continue the Workflow?';
    const worker = createMutableApiSessionClientFixture({ sessionId, agentState: { requests: { [questionId]: {
        kind: 'user_action', tool: 'AskUserQuestion', createdAt: Date.now(), arguments: { questions: [{ question }] },
        questionV1: { mode: 'wait', lasting: false },
    } } } });
    if (openedKey) worker.rpcHandlerManager.adoptEncryptionContext({
        encryptionMode: 'e2ee', encryptionKey: openedKey, encryptionVariant: 'dataKey',
    });
    new ProviderEnforcedPermissionHandler(worker, { logPrefix: '[Pressed Workflow Session]' });
    const publishAgentState = async (socket: Socket) => {
        const current = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: {
            metadataVersion: true, agentStateVersion: true,
        } });
        const result = await socket.emitWithAck('update-state', { sid: sessionId, patch: {
            mode: 'owner', metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            expectedOwnerMetadata: ownerMetadata, ownerMetadata,
            sharedMetadata: { ...sharedMetadata, expectedVersion: current.metadataVersion },
            agentState: { ciphertext: await encode(worker.getAgentStateSnapshot()), expectedVersion: current.agentStateVersion },
        } });
        expect(result).toMatchObject({ success: true });
    };
    return {
        sessionId,
        async whileActive(check: () => Promise<void>) {
            const socket = await connectSession();
            try {
                await expect.poll(async () => {
                    socket.emit('session-alive', { sid: sessionId, time: Date.now() });
                    return (await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true } })).active;
                }).toBe(true);
                await check();
            } finally {
                socket.disconnect();
            }
        },
        async reconnect() {
            const socket = await connectSession();
            socket.disconnect();
        },
        async openQuestion() {
            const socket = await connectSession();
            try {
                await publishAgentState(socket);
            } finally {
                socket.disconnect();
            }
            const detail = await readDetail();
            expect(detail.statusCode, detail.body).toBe(200);
            const storedAgentState = detail.json().session.agentState;
            if (cipher) expect(storedAgentState).not.toContain(question);
            const opened = cipher && await cipher.open(storedAgentState);
            expect(opened ? opened.status === 'authenticated' && opened.value : JSON.parse(storedAgentState))
                .toMatchObject({ requests: { [questionId]: { arguments: { questions: [{ question }] } } } });
        },
        async reconnectAndAnswer() {
            const socket = await connectSession();
            let requester: Socket | undefined;
            try {
                const method = RPC_METHODS.SESSION_USER_ACTION_ANSWER;
                const scopedMethod = `${sessionId}:${method}`;
                socket.on(SOCKET_RPC_EVENTS.REQUEST, (packet, respond) => {
                    void worker.rpcHandlerManager.handleRequest(packet, undefined, 'authenticated_home_socket').then(respond);
                });
                await new Promise<void>((resolve, reject) => {
                    socket.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve());
                    socket.once(SOCKET_RPC_EVENTS.ERROR, reject);
                    socket.emit(SOCKET_RPC_EVENTS.REGISTER, { method: scopedMethod });
                });
                requester = await connect({ token: requesterBearer, clientType: 'user-scoped' });
                await callSocketRpc({ socket: requester, target: { kind: 'session', id: sessionId },
                    method, content: cipher ? { mode: 'e2ee', cipher: { encryptRaw: cipher.seal, decryptRaw: async ciphertext => {
                        const opened = await cipher.open(ciphertext);
                        return opened.status === 'authenticated' ? opened.value : null;
                    } } } : { mode: 'plain' }, params: { id: questionId, approved: true, answers: { [question]: ['Yes'] } } });
                expect(worker.getAgentStateSnapshot()?.completedRequests?.[questionId]).toMatchObject({ status: 'approved' });
                await publishAgentState(socket);
            } finally {
                requester?.disconnect();
                socket.disconnect();
            }
        },
        async deliverFollowUp() {
            const localId = randomUUID();
            const message = { role: 'user', content: { type: 'text', text: 'Follow up on the Workflow.' } };
            const content = cipher ? { t: 'encrypted', c: await cipher.seal(message) } : { t: 'plain', v: message };
            const queued = await app.inject({ method: 'POST', url: `${detailUrl}/pending`, headers: requesterHeaders,
                payload: { localId, resumeWhenAvailable: !cipher, content } });
            expect(queued.statusCode, queued.body).toBe(200);
            if (!cipher) {
                const detail = await readDetail();
                expect(detail.statusCode, detail.body).toBe(200);
                expect(detail.json().session.pendingActivationAuthorization).toMatchObject({ requestId: localId, admittedTarget: placement });
            }
            const socket = await connectSession();
            try {
                const pending = await app.inject({ method: 'GET', url: `${detailUrl}/pending`,
                    headers: { authorization: `Bearer ${machineBearer}`, ...signed('GET', bindRestrictedSessionSocketSigningPathV1(sessionId)) } });
                expect(pending.statusCode, pending.body).toBe(200);
                expect(pending.json().pending).toContainEqual(expect.objectContaining({ localId, content }));
            } finally {
                socket.disconnect();
            }
        },
    };
}
