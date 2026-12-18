import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { SESSION_INPUT_RESULT_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { bindExternalActionExecutionAuthorizationHttpPathV1, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionDaemonDispatchRequestSchema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MCP_PROTOCOL_VERSION_2025_11_25 } from '@happier-dev/protocol/mcp/protocol2026V1';

import { auth } from '@/app/auth/auth';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { createSessionInputReplyProgressInTx } from '@/app/session/messages/sessionMessageReply';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';

import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import type { RpcHandler } from '../../../../../../cli/src/api/rpc/types';
import { configuration } from '../../../../../../cli/src/configuration';
import { createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { readRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext';
import { prepareInstalledRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { admitRequesterSessionBootstrap, resolveRequesterSessionBootstrapFromCustody } from '../../../../../../cli/src/daemon/sessionEncryption/requesterSessionCredentials';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { encodeRequesterCredentials, type StoredCredentials } from '../../../../../../cli/src/persistence';
import { registerExternalActionRpcHandler } from '../../../../../../cli/src/rpc/handlers/externalAction';
import { buildSessionMetadataEnvelopeFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { fetchServerFeaturesSnapshot } from '../../../../../../cli/src/features/serverFeaturesClient';

const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
const actionPath = '/v1/actions/' + actionId;

it('uses the exact retained Plain Session for guest token Send and reply-result reads without lending its sign-in', async () => {
    const mode = 'plain';
    const receivers = new Map<string, RpcHandler>();
    const sessionPublisherPresence = createSessionPublisherPresence();
    const publisherSockets = new Map<string, { data: Record<string, unknown> }>();
    const server = await startWorkflowApprovedOperationServer({
        workflowSessions: true,
        remoteMcp: true,
        sessionPublisherDiscovery: {
            io: createSocketRoomDiscoveryHarness(async room => {
                const publisher = publisherSockets.get(room);
                return publisher ? [publisher] : [];
            }),
            sessionPublisherPresence,
        },
        forwardRpc: async request => {
            const packet = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
            const handler = receivers.get(packet.placement.machineId);
            if (!handler) throw new Error('No matching installed daemon');
            return { ok: true, result: await handler(request.callParams, { authorization: ACTION_API_SERVER_ORIGIN,
                ...(request.machineAdmission ? { machineAdmission: request.machineAdmission } : {}),
                signal: request.cancellation?.signal ?? new AbortController().signal }) };
        },
    });
    try {
        const [shared, own] = server.machines;
        if (!shared || !own) throw new Error('Both Machine fixtures are required');
        await withConfiguredDaemonTestHome({ prefix: 'guest-token-send-', machineId: shared.id }, async ({ homeDir }) => {
            const install = (machine: typeof shared) => writeFile(configuration.installationIdentityFile, JSON.stringify({
                version: 1, installationId: machine.installationId, createdAt: Date.now(),
                publicKey: encodeBase64(machine.keys.publicKey, 'base64url'), privateKey: encodeBase64(machine.keys.secretKey, 'base64url'),
            }), { mode: 0o600 });
            await install(shared);
            const guest = await db.account.create({ data: { encryptionMode: mode } });
            const credentials = { token: await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }),
                encryption: null } satisfies StoredCredentials;
            const stranger = await server.createForeignAccount();
            const ownToken = await auth.createToken(guest.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const signInId = (await auth.verifyToken(ownToken))?.signIn?.id;
            if (!signInId) throw new Error('Missing fixture terminal sign-in');
            const capabilities = {
                externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] },
            };
            await db.machine.updateMany({ where: { id: { in: [own.id, shared.id] } }, data: {
                lastActiveAt: new Date(), operationProtocolCapabilities: capabilities,
            } });
            await db.machine.update({ where: { id: own.id }, data: { accountId: guest.id, signInId } });
            const access = { actorAccountId: server.accountId, machineId: shared.id,
                principal: { kind: 'account' as const, accountId: guest.id } };
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...access, level: 'view' }))).toMatchObject({ kind: 'saved' });
            const createSession = async ({ id: machineId, installationId }: typeof shared) => {
                const sessionId = randomUUID();
                const stored = buildSessionMetadataEnvelopeFields({
                    credentials, accountEncryptionMode: mode, storedContentMode: mode,
                    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
                    metadata: { machineId, path: '/workspace' }, agentState: null,
                });
                await db.session.create({ data: { id: sessionId, accountId: guest.id, tag: sessionId, active: false,
                    runtimeMachineTarget: { homeId: server.homeId, accountId: guest.id, sessionId, machineId, installationId },
                    encryptionMode: mode, metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
                    ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState } });
                await db.accessKey.create({ data: { accountId: guest.id, sessionId, machineId, data: 'plain-fixture' } });
                return sessionId;
            };
            const sharedSession = await createSession(shared);
            const ownSession = await createSession(own);
            const wrongSession = await createSession(shared);
            const mintToken = async (accountId: string, sessions: string[], allowedAction: NonNullable<ApiTokenGrantV1['actions']>['ids'][number]) => {
                const tokenId = randomUUID();
                const label = await preparePlainAccountApiTokenLabel(accountId, 'Session testing');
                return await auth.createApiToken({ accountId, tokenId, label, grant: { ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [allowedAction] }, targets: { sessions, machines: [] } } });
            };
            const token = await mintToken(guest.id, [ownSession, sharedSession], actionId);
            const wrongScope = await mintToken(guest.id, [wrongSession], actionId);
            const noSend = await mintToken(guest.id, [sharedSession], SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1);
            const unrelated = await mintToken(stranger.accountId, [sharedSession], actionId);
            const envelope = (sessionId: string, localId: string) => ({ v: 1 as const, requestId: randomUUID(),
                target: { kind: 'session' as const, sessionId }, input: { sessionId, localId, message: 'Keep my work moving', requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' } });
            const post = (path: string, bearer: string, body: unknown) => fetch(server.baseUrl + path, { method: 'POST',
                headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' }, body: JSON.stringify(body) });
            const verify = (machine: typeof shared) =>
                (request: Omit<Parameters<typeof verifyExternalActionExecutionAuthorizationCurrent>[0], 'privateKey' | 'installationId' | 'serverHttpBaseUrl'>) =>
                    verifyExternalActionExecutionAuthorizationCurrent({ ...request, privateKey: machine.keys.secretKey,
                        installationId: machine.installationId, serverHttpBaseUrl: server.baseUrl });
            const setupEnvelope = envelope(sharedSession, 'bootstrap');
            const setup = await post(bindExternalActionExecutionAuthorizationHttpPathV1(actionId), credentials.token,
                { v: 1, machineId: shared.id, envelope: setupEnvelope });
            const issued = await setup.json();
            expect(setup.status, JSON.stringify(issued)).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued);
            const bootstrap = await admitRequesterSessionBootstrap({
                bootstrap: { v: 1, disposition: 'ordinary_requester', credentials: encodeRequesterCredentials(credentials) },
                boundary: { serverId: server.homeId, serverHttpBaseUrl: server.baseUrl, happyHomeDir: homeDir },
                existingSessionId: sharedSession,
                context: { signal: new AbortController().signal, callerInputAuthorization: authorization,
                    machineAdmission: { actorAccountId: guest.id, custodianAccountId: server.accountId, machineId: shared.id,
                        installationId: shared.installationId, role: 'use', encryptionMode: mode },
                    verifyMachineAdmissionCurrent: () => verify(shared)({ authorization, effectActionId: actionId, target: setupEnvelope.target }) },
            });
            if (!bootstrap) throw new Error('Guest Session bootstrap was refused');
            try {
                expect(await bootstrap.admitted.bindExistingSession(sharedSession)).toBeTruthy();
                await bootstrap.admitted.dispose();
                const accepted: string[] = [];
                const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: server.baseUrl, token: credentials.token });
                for (const [machine, installed, accountId] of [
                    [shared, { token: server.token, encryption: null } satisfies StoredCredentials, server.accountId],
                    [own, { token: ownToken, encryption: null } satisfies StoredCredentials, guest.id],
                ] as const) {
                    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials: installed, serverApiUrl: server.baseUrl });
                    const createExecutor = (selected: StoredCredentials) => createCliActionExecutorFromCredentials({
                        credentials: selected, serverId: server.homeId, serverIdentityId: server.homeId, serverApiUrl: server.baseUrl,
                        machineId: machine.id, externalActionMachineInstallationId: machine.installationId,
                        externalActionMachineRequestPrivateKey: machine.keys.secretKey, resolveServerFeaturesSnapshot: () => snapshot,
                        // The Session publisher transport is the observation boundary. Routing, grant checks,
                        // requester custody and Session encryption are performed by the installed code.
                        machineAdmissionTransport: async (request, options) => {
                            const authorization = options?.callerInputAuthorization;
                            expect(authorization?.binding).toMatchObject({ accountId: guest.id,
                                credentialId: token.tokenId });
                            expect(readRequesterAccountActionContext(authorization)).toBeNull();
                            expect(request.content.t).toBe('plain');
                            accepted.push(request.localId);
                            return { status: 'accepted', localId: request.localId };
                        },
                    });
                    registerExternalActionRpcHandler({ registerHandler: (method, handler) => {
                        if (method === EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1) receivers.set(machine.id, handler);
                    } }, { machineId: machine.id, currentServerId: server.homeId, currentServerHttpBaseUrl: server.baseUrl,
                        resolveAccountId: async () => accountId, resolveInstallationId: () => machine.installationId,
                        externalActionMachineRequestPrivateKey: machine.keys.secretKey, verifyExecutionAuthorization: verify(machine),
                        executor: createExecutor(installed), resolveTarget,
                        prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
                            purpose: { kind: 'external_action' }, machineId: machine.id, serverId: server.homeId,
                            serverHttpBaseUrl: server.baseUrl, ownCredentials: installed,
                            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId: server.homeId }),
                            resolveRequesterSessionBootstrap: async (sessionId, attribution) => {
                                const recovered = await resolveRequesterSessionBootstrapFromCustody({
                                    happyHomeDir: homeDir, serverId: server.homeId, serverHttpBaseUrl: server.baseUrl,
                                    sessionId, expectedAttribution: attribution,
                                    machineAdmissionBoundary: { machineId: machine.id, daemonToken: machine.token,
                                        readInstallation: () => ({ installationId: machine.installationId, privateKey: machine.keys.secretKey }),
                                        isHomeCurrent: () => true, getObservedServerIdentityId: () => server.homeId },
                                });
                                return recovered ? { ...recovered, release: recovered.dispose } : null;
                            },
                            createApiTokenSessionExecutor: createExecutor,
                            createExecutor: () => { throw new Error('Scoped Session operation opened an Account sign-in'); } }),
                    });
                }
                const send = async (bearer: string, sessionId: string, localId: string) => await runWithServerHttpBaseUrl(server.baseUrl,
                    async () => {
                        const response = await post(actionPath, bearer, envelope(sessionId, localId));
                        return { status: response.status, body: await response.json() };
                    });
                for (const [bearer, localId] of [[unrelated.token, 'unrelated'], [wrongScope.token, 'wrong-scope'], [noSend.token, 'missing-grant']] as const) {
                    const denied = await send(bearer, sharedSession, localId);
                    expect(denied.status >= 400 || denied.body.execution?.ok === false).toBe(true);
                }
                await install(own);
                try {
                    const wrongInstallation = await send(token.token, sharedSession, 'wrong-installation');
                    expect(wrongInstallation.status >= 400 || wrongInstallation.body.execution?.ok === false).toBe(true);
                } finally {
                    await install(shared);
                }
                expect(accepted).toEqual([]);

                const ownResult = await send(token.token, ownSession, 'own');
                const sharedResult = await send(token.token, sharedSession, 'shared');
                const expected = { ok: true, result: { status: 'accepted' } };
                expect.soft(ownResult.body, JSON.stringify(ownResult)).toMatchObject({ execution: expected });
                expect.soft(sharedResult.body, JSON.stringify(sharedResult)).toMatchObject({ execution: expected });

                for (const [sessionId, localId] of [[ownSession, 'own-mcp'], [sharedSession, 'shared-mcp']] as const) {
                    const response = await runWithServerHttpBaseUrl(server.baseUrl, () => fetch(server.baseUrl + '/mcp', {
                        method: 'POST', headers: { authorization: 'Bearer ' + token.token, 'content-type': 'application/json',
                            accept: 'application/json, text/event-stream', 'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_11_25 },
                        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                            name: 'action_execute', arguments: { actionId, input: envelope(sessionId, localId).input },
                        } }),
                    }));
                    expect(response.status).toBe(200);
                    const raw = await response.text();
                    const data = response.headers.get('content-type')?.startsWith('text/event-stream')
                        ? raw.split(/\r?\n/u).find(line => line.startsWith('data: '))?.slice(6) : raw;
                    const message = JSON.parse(data ?? 'null');
                    expect.soft(message).toMatchObject({ result: { content: [{ type: 'text', text: expect.any(String) }] } });
                    const reply = JSON.parse(message?.result?.content?.[0]?.text ?? 'null');
                    expect.soft(reply).toMatchObject({ status: 'accepted' });
                }

                const replyAction = SESSION_INPUT_RESULT_GET_ACTION_ID_V1;
                const replyToken = await mintToken(guest.id, [ownSession, sharedSession], replyAction);
                for (const [sessionId, machineId] of [[ownSession, own.id], [sharedSession, shared.id]] as const) {
                    const publisher = { data: {} };
                    expect(await sessionPublisherPresence.registerPublisher({ socket: publisher,
                        binding: { accountId: guest.id, machineId, sessionId },
                        completeActivitySnapshot: { state: 'active', activeCount: 1 },
                    })).toMatchObject({ status: 'registered' });
                    publisherSockets.set(getAccountSessionSocketRoom(guest.id, sessionId), publisher);
                    const localId = sessionId === ownSession ? 'own-ask' : 'shared-ask';
                    const progress = await inTx(tx => createSessionInputReplyProgressInTx(tx, {
                        accountId: guest.id, requestSessionId: sessionId, reply: { mode: 'wait' },
                    }));
                    if (!progress) throw new Error('Missing fixture reply admission');
                    await db.sessionMessage.create({ data: {
                        sessionId, localId, seq: 1, messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep my work moving' } } },
                        replyProgress: progress, replyDisposition: progress.disposition,
                    } });
                    const request = { v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId },
                        input: { sessionId, localId, projection: 'reply' } };
                    const response = await runWithServerHttpBaseUrl(server.baseUrl, () =>
                        post('/v1/actions/' + replyAction, replyToken.token, request));
                    const result = await response.json();
                    expect.soft(result, JSON.stringify(result)).toMatchObject({ execution: { ok: true,
                        result: { ok: true, sessionId, localId, reply: { status: 'available', progress } } } });
                }

                const wrongOriginal = { v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId: sharedSession },
                    input: { sessionId: sharedSession, localId: 'own-ask', projection: 'reply' } };
                const wrongOriginalResponse = await runWithServerHttpBaseUrl(server.baseUrl, () =>
                    post('/v1/actions/' + replyAction, replyToken.token, wrongOriginal));
                expect.soft(await wrongOriginalResponse.json()).toMatchObject({ execution: { ok: true,
                    result: { ok: true, sessionId: sharedSession, localId: 'own-ask', reply: { status: 'unavailable' } } } });

                const ownReplyToken = await mintToken(guest.id, [ownSession], replyAction);
                const outOfGrantReply = { v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId: sharedSession },
                    input: { sessionId: sharedSession, localId: 'shared-ask', projection: 'reply' } };
                const deniedRead = await runWithServerHttpBaseUrl(server.baseUrl, () =>
                    post('/v1/actions/' + replyAction, ownReplyToken.token, outOfGrantReply));
                const deniedResult = await deniedRead.json();
                expect.soft(deniedRead.status, JSON.stringify(deniedResult)).toBe(403);
                expect.soft(deniedResult).toMatchObject({ error: 'credential_scope_denied', requestId: outOfGrantReply.requestId,
                    diagnostic: { admissionStage: 'execution_authorization', grantReason: 'target_not_granted' } });

                await inTx(tx => removeMachineAccessGrantInTx(tx, access));
                const withdrawn = await send(token.token, sharedSession, 'withdrawn');
                expect(withdrawn.status >= 400 || withdrawn.body.execution?.ok === false).toBe(true);
                expect(accepted).toEqual(['own', 'shared', 'own-mcp', 'shared-mcp']);
            } finally { await bootstrap.cleanupOnFailure(); }
        });
    } finally { await server.close(); }
}, 300_000);
