import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { randomBytes, randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { expect, vi } from 'vitest';
import { FeaturesResponseSchema,
    SESSION_INPUT_REQUEST_META_KEY, SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema,
    EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, projectExternalActionResponseEnvelopeV1,
    readExternalActionResponseExecutionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectSessionSpawnNewApiRequest } from '@happier-dev/protocol/actions/actionSpecs';
import { io } from 'socket.io-client';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { buildExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { buildHostCallerSessionInputAdmissionV1 } from '@/session/services/sessionInputAdmissionIdentity';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { enqueueSessionPendingByMachineOnSocket } from '@/api/machine/enqueueSessionPendingByMachine';
import { logger } from '@/ui/logger';
import { materializeNextPendingQueueV2Message } from '@/api/session/pendingQueueV2Transport';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { decryptResult } from '@/api/encryption';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import type { Metadata, SessionCreateOrLoadResult } from '@/api/types';
import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { sealSessionMessageContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from './apiSessionSocketHarness';
import { createPlainSessionFixture, createSessionRecordFixture } from './sessionFixtures';
import { createTestMetadata } from './sessionMetadata';
import { installEmptyProjectAccountRowsHttpBoundary } from '../http/projectAccountRows';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import { injectJson } from '../../../../server/sources/testkit/injectJson';
import { auth } from '../../../../server/sources/app/auth/auth';
import { startSocket } from '../../../../server/sources/app/api/socket';
import { getMachineSocketRoom } from '../../../../server/sources/app/api/socketRooms';
import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { evaluateAccountStoredContentSocketCompatibility } from '../../../../server/sources/app/clientCompatibility/accountStoredContentCompatibility';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { registerSocketRpcHandlers } from '../../../../server/sources/app/api/socket/rpc/registerSocketRpcHandlers';
import { eventRouter } from '../../../../server/sources/app/events/eventRouter';
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../server/sources/storage/db';
import { decodeStoredSessionMessages } from '../../../../server/sources/storage/sessionMessageContent';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { enqueuePendingMessage } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { createSessionPublisherPresence } from '../../../../server/sources/app/presence/sessionPublisherPresence';
import { createAuthenticatedFakeSocket, createFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '../../../../server/sources/app/api/testkit/socketHarness';
import { sessionUpdateHandler } from '../../../../server/sources/app/api/socket/sessionUpdateHandler';
import { machineUpdateHandler } from '../../../../server/sources/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '../../../../server/sources/app/api/socket/machineSocketInstallationProof';
import { createExternalActionDaemonDispatcher, type ExternalActionForwardRpcCall } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import type { ExecuteExternalActionResult } from '@/daemon/externalActions/executeExternalAction';
import { projectUsageSessionMessageTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { buildPendingChangedUpdate } from '../../../../server/sources/app/events/eventPayloadBuilders';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { registerSessionTurnMutationRoute } from '../../../../server/sources/app/api/routes/session/registerSessionTurnMutationRoute';
import { registerSessionMessageRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionMessageRoutes';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAuthPingRoute } from '../../../../server/sources/app/api/routes/auth/registerAuthPingRoute';
import { artifactsRoutes } from '../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { registerSessionPatchRoute } from '../../../../server/sources/app/api/routes/session/registerSessionPatchRoute';
import { registerSessionCreateOrLoadRoute } from '../../../../server/sources/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerSessionLookupByTagsRoute } from '../../../../server/sources/app/api/routes/session/registerSessionLookupByTagsRoute';
import { enableApiRateLimits } from '../../../../server/sources/app/api/utils/apiRateLimitPolicy';
import { registerSessionListingRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionOrganizationRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionOrganizationRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { accessKeysRoutes } from '../../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes';
import { homeGovernanceRoutes } from '../../../../server/sources/app/api/routes/home/homeGovernanceRoutes';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';

type SessionSocketReply = Readonly<{ event: string; request: unknown; response: unknown }>;

type SignedStartReceiver = (request: ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>,
    relay: Pick<Parameters<ExternalActionForwardRpcCall>[0], 'machineAdmission' | 'cancellation'>) => Promise<ExecuteExternalActionResult>;

type ProtectedSessionStart = (input: Readonly<{
    accountId: string;
    machineId: string;
    serverIdentityId: string;
    serverHttpBaseUrl: string;
    otherMachineId?: string;
    credentials: StoredCredentials;
    machineCredentials: StoredCredentials;
    bindMachineSocket(installation: Readonly<{ installationId: string; publicKey: string; privateKey: string }>): Promise<ReturnType<typeof createApiSessionSocketStub>>;
    registerStartedPublisher(sessionId: string): Promise<void>;
    invokeSignedStart(input: unknown, receive: SignedStartReceiver):
        Promise<ReturnType<typeof readExternalActionResponseExecutionV1>>;
}>) => Promise<Readonly<{ session: SessionCreateOrLoadResult; initialInputLocalId: string }>>;

/** Real Home storage and Session socket handlers, with a loopback Home for signed Start. */
export async function createProtectedFirstInputHomeHarness({ artifactPublication = false }: Readonly<{ artifactPublication?: boolean }> = {}) {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-protected-first-input-', initAuth: true, initEncrypt: artifactPublication,
    });
    let detailHome: ReturnType<typeof createAuthenticatedTestApp> | undefined;
    return {
        async close() { await detailHome?.close(); await harness.close(); },
        async createSession(text: string, options: Readonly<{
            enqueueImmediately?: boolean;
            enqueueViaAccountHttp?: boolean;
            pairedTerminal?: boolean;
            executionRunPending?: boolean;
            hostReturnedAnswers?: boolean;
            transformSessionInputBeforeCommit?: import('@/api/session/sessionClient').ApiSessionClientOptions['transformSessionInputBeforeCommit'];
            dropSocketRequest?: (event: string) => boolean;
            beforeSocketRequest?: (event: string, request: unknown) => void | Promise<void>;
            deliverSocketReply?: (packet: SessionSocketReply) => unknown | Promise<unknown>;
            sealedStart?: true | 'terminal';
            encrypted?: boolean;
            advertiseHomeIdentity?: boolean;
            loopbackHomeUrl?: string;
            metadata?: Partial<Metadata>;
            detailRateLimit?: Readonly<{ max: number; window: string }>;
            samePlainHome?: Readonly<{ accountId: string; machineId: string }>;
            start?: ProtectedSessionStart;
        }> = {}) {
            harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
            if (options.sealedStart && (!options.start || !options.pairedTerminal)) {
                throw new Error('A sealed Start needs the paired Machine and signed Start');
            }
            const encryption = options.sealedStart || options.encrypted ? { type: 'legacy' as const, secret: randomBytes(32) } : null;
            const enrollment = encryption ? createSignedAccountContentBinding(
                tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(encryption.secret)).publicKey,
                tweetnacl.sign.keyPair.fromSeed(encryption.secret),
            ) : createSignedAccountContentBinding();
            if (options.samePlainHome && (encryption || options.pairedTerminal || options.start)) {
                throw new Error('A shared fixture identity needs a plain Account and ordinary Machine');
            }
            const account = options.samePlainHome
                ? { id: options.samePlainHome.accountId }
                : await db.account.create({ data: { ...enrollment, encryptionMode: encryption ? 'e2ee' : 'plain' } });
            const machineId = options.samePlainHome?.machineId ?? randomUUID();
            let token = `header.${Buffer.from(JSON.stringify({ sub: account.id })).toString('base64url')}.signature`;
            let terminalBinding: { signInId: string; installationId: string; homeId: string } | undefined;
            if (options.pairedTerminal) {
                // A fixture auth header cannot prove the Machine bound at terminal sign-in.
                await initializeServerIdentityCache();
                token = await auth.createToken(account.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
                const signInId = (await auth.verifyToken(token))?.signIn?.id;
                if (!signInId) throw new Error('Expected a signed-in terminal token');
                terminalBinding = { signInId, installationId: `inst-${machineId}`, homeId: await getOrCreateServerIdentityId() };
            } else if (options.encrypted || options.detailRateLimit) {
                token = await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
            }
            const machineCredentials: StoredCredentials = { token, encryption, credentialProvenance: 'stored_session' };
            const machineCodec = encryption ? createMachineContentCodec({ encryptionMode: 'e2ee',
                encryptionKey: encryption.secret, encryptionVariant: 'legacy' }) : null;
            if (!options.samePlainHome) await db.machine.create({ data: { id: machineId, accountId: account.id,
                metadata: machineCodec?.encodeStored({}) ?? (terminalBinding ? encodePlainMachineStoredContent({}) : '{}'),
                ...(terminalBinding ? { signInId: terminalBinding.signInId, installationId: terminalBinding.installationId,
                    installationPublicKey: randomBytes(32), dataEncryptionKey: encryption ? null : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                    driveReach: { kind: 'own_machine' } } : {}),
                ...(options.start || options.pairedTerminal ? { active: true, lastActiveAt: new Date() } : {}),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: options.executionRunPending ? [1, 2, 3] : [1] },
                    ...(options.start ? { externalActionExecutionAuthorization: { protocolVersions: [1] } } : {}) },
                operationProtocolCapabilitiesRevision: 1 } });
            const otherMachineId = options.sealedStart ? randomUUID() : undefined;
            if (otherMachineId) {
                await db.machine.create({ data: {
                    id: otherMachineId, accountId: account.id, active: true, lastActiveAt: new Date(),
                    metadata: machineCodec?.encodeStored({}) ?? '{}', driveReach: { kind: 'own_machine' },
                    installationId: `inst-${otherMachineId}`, installationPublicKey: randomBytes(32),
                } });
            }
            let sessionId: string;
            let metadata: Metadata;
            let initialInputLocalId: string | undefined;
            let birthSession: SessionCreateOrLoadResult | undefined;
            const presence = createSessionPublisherPresence();
            function bindPublisherSocket(sessionId: string, homePresence = presence) {
                const binding = { accountId: account.id, sessionId, machineId };
                const serverSocket = createAuthenticatedFakeSocket({ id: randomUUID(),
                    nsp: { server: createSocketRoomDiscoveryHarness(async () => []), sockets: new Map<string, never>() } });
                sessionUpdateHandler(account.id, serverSocket as unknown as Parameters<typeof sessionUpdateHandler>[1], {
                    connectionType: 'session-scoped', socket: serverSocket, userId: account.id, sessionId,
                } as unknown as Parameters<typeof sessionUpdateHandler>[2], { presence: homePresence, binding });
                return serverSocket;
            }
            async function registerPublisher(sessionId: string) {
                const serverSocket = bindPublisherSocket(sessionId);
                const publisher = await presence.registerPublisher({ socket: serverSocket,
                    binding: { accountId: account.id, sessionId, machineId },
                    completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
                expect(publisher).toMatchObject({ status: 'registered' });
                return serverSocket;
            }
            let startedPublisher: Awaited<ReturnType<typeof registerPublisher>> | undefined;
            if (options.start) {
                if (!terminalBinding) throw new Error('The composed Start needs a paired Machine terminal');
                const pairedMachine = terminalBinding;
                if (options.metadata) throw new Error('A composed Start obtains its metadata from Home');
                const presentToken = await auth.createToken(account.id, undefined,
                    { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                const credentials: StoredCredentials = { ...machineCredentials, token: presentToken };
                const start = options.start;
                const app = createAuthenticatedTestApp({ authentication: 'real' });
                const closeHomeSocket = startSocket(app);
                let receive: SignedStartReceiver | undefined;
                const routes: Array<{ method: string; path: string; status: number; code?: string }> = [];
                const requesterRefusals: Array<{ phase: string; errorClass: unknown; stackFrames: unknown }> = [];
                const writeWarning = logger.warnLocalFile.bind(logger);
                const warning = vi.spyOn(logger, 'warnLocalFile').mockImplementation((message, ...args) => {
                    const diagnostic = args[0];
                    if (message === '[external-action-phase]' && diagnostic !== null && typeof diagnostic === 'object'
                        && 'phase' in diagnostic && typeof diagnostic.phase === 'string'
                        && diagnostic.phase.startsWith('requester_')) {
                        requesterRefusals.push({
                            phase: diagnostic.phase,
                            errorClass: 'errorClass' in diagnostic ? diagnostic.errorClass : undefined,
                            stackFrames: 'stackFrames' in diagnostic ? diagnostic.stackFrames : undefined,
                        });
                    }
                    writeWarning(message, ...args);
                });
                app.addHook('onResponse', async (request, reply) => {
                    const route = request.routeOptions.url;
                    routes.push({ method: request.method, path: route ?? 'unregistered', status: reply.statusCode });
                });
                try {
                    const io = app.machineDaemonPresence;
                    if (!(io instanceof Server)) throw new Error('Expected the Home Socket.IO server');
                    const dispatch = createExternalActionDaemonDispatcher({ io, forwardRpc: async call => {
                        if (!receive) throw new Error('The receiving Start transport was not installed');
                        const outcome = await receive(ExternalActionDaemonDispatchRequestSchema.parse(call.callParams), call)
                            .catch(error => {
                                const name = error instanceof Error ? error.name : 'NonError';
                                const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
                                const frame = error instanceof Error ? error.stack?.split('\n').slice(1, 4) : undefined;
                                console.error('Signed Start receiver exception', { name, code, frame });
                                throw error;
                            });
                        if (outcome.kind !== 'response') console.error('Signed Start receiver disposition', {
                            kind: outcome.kind, code: 'errorCode' in outcome ? outcome.errorCode : undefined,
                        });
                        return { ok: true, result: outcome.kind === 'response'
                            ? createExternalActionDaemonDispatchResponse(outcome.prepared) : outcome };
                    } });
                    registerSessionCreateOrLoadRoute(app);
                    registerSessionLookupByTagsRoute(app);
                    registerSessionListingRoutes(app);
                    if (options.sealedStart) registerSessionMessageRoutes(app);
                    registerSessionOrganizationRoutes(app);
                    sessionPendingRoutes(app);
                    accountRoutes(app);
                    machinesRoutes(app);
                    registerAutomationActionIndexRoutes(app);
                    accessKeysRoutes(app);
                    homeGovernanceRoutes(app);
                    registerExternalActionRoutes(app, { dispatch });
                    featuresRoutes(app, { resolveHomeHostFact: async () => ({ kind: 'unknown' }) });
                    const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
                    ({ session: birthSession, initialInputLocalId } = await start({ accountId: account.id, machineId,
                        serverIdentityId: pairedMachine.homeId, credentials, machineCredentials, serverHttpBaseUrl,
                        ...(otherMachineId ? { otherMachineId } : {}),
                        async bindMachineSocket(installation) {
                            pairedMachine.installationId = installation.installationId;
                            // As the daemon registers it: its own X-Wing key, signed by its installation key.
                            const { installationXWing } = await readOwnInstallationRecipient(installation);
                            await db.machine.update({ where: { id: machineId }, data: { installationId: installation.installationId,
                                installationPublicKey: decodeBase64(installation.publicKey, 'base64url'), installationMlDsa65PublicKey: decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url'), installationXWingPublicKey: Uint8Array.from(installationXWing.publicKey),
                                ...(machineCodec ? { metadata: machineCodec.encodeStored(MachinePublishedMetadataV1Schema.parse({
                                    host: 'cloud-start-fixture', platform: process.platform, happyCliVersion: '0.3.0',
                                    homeDir: '/fixture', happyHomeDir: '/fixture/.happier', installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url')),
                                    installationXWingKeyFingerprint: computeMachineInstallationKeyFingerprintV1(installationXWing.publicKey),
                                })) } : {}),
                            } });
                            // Socket.IO authentication is the transport boundary. Home still
                            // verifies the signed Action and admits the actual Pending row.
                            const receiver = createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped', machineId,
                                userId: account.id, authAuthority: 'account_automation',
                                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installation.installationId },
                                nsp: { server: createSocketRoomDiscoveryHarness(async () => []), sockets: new Map<string, never>() } });
                            machineUpdateHandler(account.id, receiver as unknown as Parameters<typeof machineUpdateHandler>[1], {
                                operationSocketBatchLimits: { ok: false, errorCode: 'socket_capacity_insufficient' },
                            });
                            return createApiSessionSocketStub({ connected: true, async emitWithAck(event, request) {
                                let reply: unknown;
                                await getSocketHandler(receiver, event)(request, (value: unknown) => { reply = value; });
                                return reply;
                            } });
                        },
                        async registerStartedPublisher(startedSessionId) {
                            startedPublisher = await registerPublisher(startedSessionId);
                        },
                        async invokeSignedStart(input, receiveStart) {
                            receive = receiveStart;
                            const request = projectSessionSpawnNewApiRequest(input);
                            if (options.sealedStart) {
                                const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
                                const invocation = options.sealedStart === 'terminal' ? projectExternalActionRequesterInvocationV1({
                                    actionId, context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } },
                                    account: { accountId: account.id, serverId: pairedMachine.homeId, serverIdentityId: pairedMachine.homeId },
                                    target: request.target, authentication: { kind: 'terminal' },
                                }) : undefined;
                                if (options.sealedStart === 'terminal' && !invocation) throw new Error('Expected the signed CLI Start invocation');
                                return await dispatchOriginalAccountAction({
                                    actionId, requestId: randomUUID(), ...request,
                                    credentials: invocation ? machineCredentials : credentials, serverHttpBaseUrl,
                                    serverIdentityId: pairedMachine.homeId, authority: 'present_user',
                                    ...(invocation ? { invocation } : {}),
                                });
                            }
                            const response = await injectJson(app, { method: 'POST', url: `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${SESSION_SPAWN_NEW_ACTION_ID_V1}`,
                                headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${presentToken}` },
                                payload: { v: 1, requestId: randomUUID(), ...request } });
                            if (response.statusCode !== 200) {
                                const { error, code, phase, failureCause } = response.json();
                                const cause = failureCause ? {
                                    phase: failureCause.phase, code: failureCause.errorCode ?? failureCause.code,
                                    status: failureCause.httpStatus, nativeErrorReason: failureCause.nativeErrorReason,
                                } : undefined;
                                throw new Error(JSON.stringify({
                                    status: response.statusCode, error, code, phase, cause,
                                    routes, requesterRefusals,
                                }));
                            }
                            const envelope = projectExternalActionResponseEnvelopeV1(response.json());
                            if (!envelope) throw new Error('The signed Start returned no Action result');
                            return readExternalActionResponseExecutionV1(envelope);
                        },
                    }));
                } finally {
                    warning.mockRestore();
                    try { await closeHomeSocket(); } finally {
                        eventRouter.clearIo();
                        await app.close();
                    }
                }
                if (!startedPublisher) throw new Error('The Start process did not register the Session publisher');
                if (!birthSession?.metadata) throw new Error('The Start returned no committed Session metadata');
                sessionId = birthSession.id;
                metadata = birthSession.metadata;
                await db.session.findUniqueOrThrow({ where: { id: sessionId, accountId: account.id } });
            } else {
                sessionId = randomUUID();
                metadata = createTestMetadata({ machineId, permissionMode: 'default', ...options.metadata });
                const plainSession = createPlainSessionFixture({ id: sessionId, metadata });
                birthSession = encryption ? { ...plainSession, encryptionMode: 'e2ee', encryptionKey: encryption.secret,
                    encryptionVariant: 'legacy' } : plainSession;
                const mode = birthSession.encryptionMode;
                const fields = buildSessionMetadataEnvelopeFields({
                    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), credentials: machineCredentials,
                    accountEncryptionMode: mode, metadata, agentState: null,
                    ...(birthSession.encryptionMode === 'e2ee' ? { storedContentMode: 'e2ee' as const, preparedFinalSessionId: sessionId,
                        encryptionKey: birthSession.encryptionKey, encryptionVariant: birthSession.encryptionVariant } : { storedContentMode: 'plain' as const }),
                });
                await db.session.create({ data: { id: sessionId, accountId: account.id, tag: randomUUID(), encryptionMode: mode,
                    metadata: fields.sharedMetadata.ciphertext, metadataLayoutVersion: 1,
                    ownerMetadata: JSON.stringify(fields.ownerMetadata), metadataVersion: 0, agentState: null, agentStateVersion: 0,
                    ...(terminalBinding ? { runtimeMachineTarget: { homeId: terminalBinding.homeId, accountId: account.id,
                        sessionId, machineId, installationId: terminalBinding.installationId } } : {}) } });
                await db.accessKey.create({ data: { accountId: account.id, machineId, sessionId, data: 'encrypted' } });
            }
            const localId = initialInputLocalId ?? randomUUID();
            const serverSocket = startedPublisher ?? await registerPublisher(sessionId);
            const admission = buildHostCallerSessionInputAdmissionV1({ surface: 'ui', authority: 'present_user', descendant: false });
            const enqueueViaAccountHttp = options.enqueueViaAccountHttp === true;
            const enqueue = async (inputId = localId, inputText = text, options?: {
                actorAccountId?: string;
                narrower?: 'read-only';
                automation?: true;
                apiToken?: string;
                textOnly?: boolean;
                messageMeta?: Record<string, unknown>;
                requestedAction?: PendingRequestedActionV1;
                runId?: string;
            }) => {
                const actorUserId = options?.actorAccountId ?? account.id;
                const requestedAction = options?.requestedAction ?? { v: 1, kind: 'enqueue' };
                const prompt = { role: 'user', content: { type: 'text', text: inputText } } as const;
                const payload = options?.textOnly ? prompt : { ...prompt, meta: {
                    ...options?.messageMeta, sentFrom: 'ui', [SESSION_INPUT_REQUEST_META_KEY]: options?.narrower
                        ? { ...admission.request, permission: { requestedPermissionCeiling: options.narrower } } : admission.request,
                    [SESSION_MESSAGE_PROVENANCE_META_KEY]: admission.provenance,
                } } as const;
                const content = birthSession?.encryptionMode === 'e2ee'
                    ? sealSessionMessageContent({ mode: 'e2ee', ctx: { encryptionKey: birthSession.encryptionKey,
                        encryptionVariant: birthSession.encryptionVariant }, payload })
                    : { t: 'plain' as const, v: payload };
                if (enqueueViaAccountHttp || options?.runId) {
                    // A paired terminal has Machine reach to enqueue its automation input.
                    const enqueueToken = options?.apiToken ?? (options?.automation && terminalBinding && actorUserId === account.id
                        ? token
                        : await auth.createToken(actorUserId, undefined,
                            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' }));
                    await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
                        const url = options?.runId
                            ? `/v2/sessions/${sessionId}/execution-runs/${options.runId}/pending`
                            : `/v2/sessions/${sessionId}/pending`;
                        const response = await injectJson(app, { method: 'POST', url,
                            headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${enqueueToken}`,
                                ...(options?.automation ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}) },
                            payload: { localId: inputId, ...(!options?.apiToken ? { targetMachineId: machineId } : {}),
                                messageRole: 'user', requestedAction, content,
                                ...(options?.runId ? { v: 1, usageTimingV1: projectUsageSessionMessageTimingV1({
                                    sessionId, message: { id: inputId, localId: inputId, content: payload },
                                }) } : {}) },
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.json()).toMatchObject({ didWrite: true, pending: { localId: inputId } });
                    }, { authentication: 'real' });
                    return;
                }
                expect(await enqueuePendingMessage({ actorUserId, sessionId, localId: inputId,
                    authentication: options?.automation
                        ? { env: process.env, authority: 'account_automation', authenticationEvidence: undefined }
                        : createPresentUserSessionAccessAuthentication(),
                    requestedAction, content,
                })).toMatchObject({ ok: true, didWrite: true });
            };
            const enqueueImmediately = options.enqueueImmediately !== false;
            if (initialInputLocalId) {
                const pending = await db.sessionPendingMessage.findMany({ where: { sessionId } });
                expect(pending).toEqual([expect.objectContaining({ localId: initialInputLocalId })]);
                if (options.sealedStart) {
                    expect(SessionStoredMessageContentSchema.parse(pending[0]?.content).t).toBe('encrypted');
                    expect(await db.sessionPendingMessage.count({ where: { session: { accountId: account.id } } })).toBe(1);
                }
            } else if (enqueueImmediately) {
                await enqueue();
            }
            const packets: SessionSocketReply[] = [];
            function connectSocket(publisher: typeof serverSocket, socketReplies?: SessionSocketReply[]) {
                return createApiSessionSocketStub({ connected: true,
                    emit(event, args) {
                        if (event === 'ping' && typeof args[0] === 'function') args[0]();
                        else if (publisher.handlers.has(event)) void getSocketHandler(publisher, event)(...args);
                    }, emitWithAck: async (event, request) => {
                    if (options.dropSocketRequest?.(event)) throw new Error('Socket request lost before reaching Home');
                    if (options.beforeSocketRequest) await options.beforeSocketRequest(event, request);
                    if (!publisher.handlers.has(event)) return resolveApiSessionSocketDefaultAck(event, request);
                    let response: unknown;
                    await getSocketHandler(publisher, event)(request, (value: unknown) => { response = value; });
                    const packet = { event, request, response };
                    packets.push(packet);
                    socketReplies?.push(packet);
                    return options.deliverSocketReply ? options.deliverSocketReply(packet) : response;
                } });
            }
            let socket = connectSocket(serverSocket);
            const publishPendingChanged = async () => {
                const state = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
                socket.trigger('update', buildPendingChangedUpdate({ sessionId, pendingVersion: state.pendingVersion,
                    pendingCount: state.pendingCount, pendingBlockedCount: state.pendingBlockedCount }, state.seq, randomUUID()));
            };
            const loopbackGet = axios.get;
            const restoreHttp = options.samePlainHome ? () => {} : installEmptyProjectAccountRowsHttpBoundary();
            const realAuthentication = Boolean(terminalBinding || options.encrypted);
            if (options.detailRateLimit && !detailHome) {
                vi.stubEnv('HAPPIER_API_RATE_LIMITS_ENABLED', 'true');
                vi.stubEnv('HAPPIER_SESSION_DETAIL_RATE_LIMIT_MAX', String(options.detailRateLimit.max));
                vi.stubEnv('HAPPIER_SESSION_DETAIL_RATE_LIMIT_WINDOW', options.detailRateLimit.window);
                detailHome = createAuthenticatedTestApp({ authentication: 'real' });
                await enableApiRateLimits(detailHome, process.env);
                registerSessionListingRoutes(detailHome);
                await detailHome.ready();
            }
            const pendingApp = createAuthenticatedTestApp(realAuthentication ? { authentication: 'real' } : {});
            const authHeaders = realAuthentication ? { authorization: `Bearer ${token}` } : { 'x-test-user-id': account.id };
            sessionPendingRoutes(pendingApp);
            registerAuthPingRoute(pendingApp);
            registerSessionMessageRoutes(pendingApp);
            registerSessionTurnMutationRoute(pendingApp);
            registerAccountEncryptionRoutes(pendingApp);
            if (artifactPublication) artifactsRoutes(pendingApp);
            registerSessionPatchRoute(pendingApp);
            if (encryption) registerSessionListingRoutes(pendingApp);
            await pendingApp.ready();
            const isRunPendingPath = (path: string) => path.startsWith(`/v2/sessions/${sessionId}/execution-runs/`) && path.endsWith('/pending');
            const priorPatch = vi.isMockFunction(axios.patch) ? vi.mocked(axios.patch).getMockImplementation()! : axios.patch;
            const patch = vi.spyOn(axios, 'patch').mockImplementation(async (url, payload, ...args) => {
                const pathname = new URL(String(url)).pathname;
                if (pathname === `/v2/sessions/${sessionId}`) {
                    const response = await injectJson(pendingApp, { method: 'PATCH', url: pathname,
                        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders }, payload });
                    if (response.statusCode !== 200 && !args[0]?.validateStatus?.(response.statusCode)) throw Object.assign(new Error(`Session PATCH failed: ${response.statusCode} ${response.body}`), {
                        isAxiosError: true, response: { status: response.statusCode, data: response.json() },
                    });
                    return { status: response.statusCode, data: response.json() };
                }
                return await priorPatch(url, payload, ...args);
            });
            // Capture the implementation because spyOn reuses the existing spy object.
            const priorPost = vi.mocked(axios.post).getMockImplementation();
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, payload, ...args) => {
                const pathname = new URL(String(url)).pathname;
                if (pathname === `/v2/sessions/${sessionId}/pending` || pathname.startsWith(`/v2/sessions/${sessionId}/pending/`) || isRunPendingPath(pathname)) {
                    const response = await injectJson(pendingApp, { method: 'POST', url: pathname,
                        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders }, payload });
                    if (response.statusCode !== 200) throw new Error(`Pending HTTP ${pathname} failed: ${response.statusCode} ${response.body}`);
                    await publishPendingChanged();
                    return { status: response.statusCode, data: response.json() };
                }
                if (pathname === `/v1/sessions/${sessionId}/turns/mutations`) {
                    const response = await injectJson(pendingApp, { method: 'POST', url: pathname,
                        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders }, payload });
                    if (response.statusCode !== 200) throw Object.assign(new Error(`Turn HTTP ${pathname} failed: ${response.statusCode}`), {
                        isAxiosError: true, response: { status: response.statusCode, data: response.json() },
                    });
                    return { status: response.statusCode, data: response.json() };
                }
                if (pathname === `/v1/sessions/${sessionId}/end`) {
                    // Current Home has no broad HTTP end route. Deliver the legacy fallback to the bound socket.
                    const response = await injectJson(pendingApp, { method: 'POST', url: pathname, headers: authHeaders, payload });
                    throw Object.assign(new Error(`Session end HTTP ${response.statusCode}`), {
                        isAxiosError: true, response: { status: response.statusCode },
                    });
                }
                if (artifactPublication && pathname === '/v1/artifacts') {
                    const response = await injectJson(pendingApp, { method: 'POST', url: pathname,
                        headers: { authorization: String(args[0]?.headers?.Authorization) }, payload });
                    return { status: response.statusCode, data: response.json() };
                }
                if (!priorPost) throw new Error(`Unexpected Pending POST ${pathname}`);
                return await priorPost(url, payload, ...args);
            });
            const priorGet = vi.mocked(axios.get).getMockImplementation();
            const get = vi.spyOn(axios, 'get').mockImplementation(async (url, ...args) => {
                const { origin, pathname, search } = new URL(String(url));
                if (origin === options.loopbackHomeUrl) return await loopbackGet(url, ...args);
                if (pathname === '/v1/auth/ping') {
                    const response = await injectJson(pendingApp, { method: 'GET', url: pathname, headers: authHeaders });
                    return { status: response.statusCode, data: response.json(), headers: response.headers };
                }
                if (pathname === `/v2/sessions/${sessionId}/pending` || isRunPendingPath(pathname)) {
                    const response = await injectJson(pendingApp, { method: 'GET', url: pathname + search,
                        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders } });
                    expect(response.statusCode, response.body).toBe(200);
                    return { status: response.statusCode, data: response.json() };
                }
                if (options.detailRateLimit && pathname === `/v2/sessions/${sessionId}`) {
                    const response = await detailHome!.inject({ method: 'GET', url: pathname + search, headers: {
                        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                        authorization: String(args[0]?.headers?.Authorization),
                    } });
                    return { status: response.statusCode, data: response.json(), headers: response.headers };
                }
                if (encryption && pathname === `/v2/sessions/${sessionId}`) {
                    const response = await pendingApp.inject({ method: 'GET', url: pathname,
                        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders } });
                    if (response.statusCode !== 200) throw new Error(`The E2EE Session read returned HTTP ${response.statusCode}`);
                    return { status: 200, data: response.json() };
                }
                if (pathname === `/v2/sessions/${sessionId}`) {
                    const row = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
                    return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
                        active: row.active, activeAt: row.lastActiveAt.getTime(),
                        metadataLayoutVersion: 1, metadata: row.metadata, metadataVersion: row.metadataVersion,
                        ownerMetadata: row.ownerMetadata === null ? null : SessionOwnerMetadataEnvelopeV1Schema.parse(JSON.parse(row.ownerMetadata)),
                        agentState: row.agentState, agentStateVersion: row.agentStateVersion, share: null, seq: row.seq,
                        pendingCount: row.pendingCount, pendingBlockedCount: row.pendingBlockedCount, pendingVersion: row.pendingVersion }) } };
                }
                if (pathname === `/v1/sessions/${sessionId}/turns`) {
                    const response = await pendingApp.inject({ method: 'GET', url: pathname,
                        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders } });
                    return { status: response.statusCode, data: response.json() };
                }
                if (pathname.startsWith('/v1/account/encryption') || pathname === `/v1/sessions/${sessionId}/messages` || pathname.startsWith(`/v2/sessions/${sessionId}/messages/`)) {
                    const sidechain = pathname === `/v1/sessions/${sessionId}/messages`
                        && new URLSearchParams(search).get('scope') === 'sidechain';
                    const response = await pendingApp.inject({ method: 'GET', url: sidechain ? pathname + search : pathname,
                        headers: sidechain ? { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders } : authHeaders });
                    if (response.statusCode !== 200) throw Object.assign(new Error(`Transcript HTTP ${pathname} failed: ${response.statusCode}`), {
                        isAxiosError: true, response: { status: response.statusCode, data: response.json() },
                    });
                    return { status: response.statusCode, data: response.json() };
                }
                if (artifactPublication && pathname.startsWith('/v1/artifacts/')) {
                    const { pathname, search } = new URL(String(url));
                    const response = await pendingApp.inject({ method: 'GET', url: pathname + search,
                        headers: { authorization: String(args[0]?.headers?.Authorization) } });
                    return { status: response.statusCode, data: response.json() };
                }
                if (!priorGet) throw new Error(`Unexpected Pending GET ${pathname}`);
                return await priorGet(url, ...args);
            });
            const advertisedHomeId = options.advertiseHomeIdentity
                ? await getOrCreateServerIdentityId()
                : artifactPublication ? terminalBinding?.homeId : undefined;
            vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({
                features: { sharing: { pendingQueueV2: { enabled: true } },
                    ...(artifactPublication ? { sessions: { enabled: true } } : {}) }, capabilities: {
                    ...(advertisedHomeId ? { serverIdentity: { serverIdentityId: advertisedHomeId } } : {}),
                    session: { pendingInput: { protocolVersion: 5 }, runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 } },
                },
            })));
            const machineAdmissionTransport = options.hostReturnedAnswers && terminalBinding ? (() => {
                // The socket stands in for authenticated transport only. Home verifies and commits the real admission.
                const receiver = createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped', machineId,
                    userId: account.id, authAuthority: 'account_automation',
                    [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: terminalBinding.installationId },
                    nsp: { server: createSocketRoomDiscoveryHarness(async () => []), sockets: new Map<string, never>() } });
                machineUpdateHandler(account.id, receiver as unknown as Parameters<typeof machineUpdateHandler>[1], {
                    operationSocketBatchLimits: { ok: false, errorCode: 'socket_capacity_insufficient' },
                });
                const boundary = createApiSessionSocketStub({ connected: true, async emitWithAck(event, request) {
                    let reply: unknown;
                    await getSocketHandler(receiver, event)(request, (value: unknown) => { reply = value; });
                    return reply;
                } });
                const machineSocket = Object.defineProperties(io({ autoConnect: false }), {
                    ...Object.getOwnPropertyDescriptors(boundary), connected: { get: () => boundary.connected },
                });
                return (request: Parameters<typeof enqueueSessionPendingByMachineOnSocket>[0]['request'],
                    options: Parameters<typeof enqueueSessionPendingByMachineOnSocket>[0]['options']) =>
                    enqueueSessionPendingByMachineOnSocket({ socket: machineSocket, machineId,
                        readInstallation: () => null, request, ...(options ? { options } : {}) });
            })() : undefined;
            async function connectClient(initialSocket: typeof socket, readPendingRunTargets = false) {
                const row = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
                let pendingExecutionRunIds: readonly string[] | undefined;
                if (readPendingRunTargets) {
                    const rawSession = await fetchSessionById({ token, sessionId, reason: 'manual-recovery' });
                    if (!rawSession || birthSession?.encryptionMode !== 'e2ee') throw new Error('Expected an encrypted Session for attach');
                    const attach = await buildExistingSessionAttachContext({
                        rawSession, credentials: null, restrictedRuntimeAdmission: true,
                        sessionCrypto: { encryptionKey: birthSession.encryptionKey, encryptionVariant: birthSession.encryptionVariant },
                    });
                    if (!attach.ok) throw new Error(`Session attach refused: ${attach.reason}`);
                    pendingExecutionRunIds = attach.attachPayload.snapshot?.pendingExecutionRunIds;
                }
                let reconnectSocket: typeof initialSocket | undefined;
                const client = new ApiSessionClient(token, { ...(birthSession ?? createPlainSessionFixture({ id: sessionId, metadata })),
                    pendingCount: row.pendingCount, pendingBlockedCount: row.pendingBlockedCount, pendingVersion: row.pendingVersion,
                    ...(pendingExecutionRunIds ? { pendingExecutionRunIds } : {}) }, {
                    localMachineId: machineId, durableMutationDeliveryInitiallyActive: false,
                    transformSessionInputBeforeCommit: options.transformSessionInputBeforeCommit,
                    metadataAuthority: { kind: 'owner', credentials: machineCredentials },
                    ...(machineAdmissionTransport ? { machineAdmissionTransport } : {}),
                    initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId, agentRuntimeApplicability: 'supported' })],
                    transport: { serverId: 'protected-first-input-home', serverUrl: 'https://first-input.example.test',
                        createAccountUpdatesSocket: () => createApiSessionSocketStub({ connected: true }),
                        createSessionSocketTransport: () => {
                            const transportSocket = reconnectSocket ?? initialSocket;
                            return {
                                socket: Object.defineProperties(io({ autoConnect: false }), {
                                    ...Object.getOwnPropertyDescriptors(transportSocket),
                                    connected: { get: () => transportSocket.connected },
                                }),
                                transport: createSocketTransportAdapter(transportSocket),
                            };
                        } },
                });
                await vi.waitFor(() => expect(initialSocket.getHandler('session')).toBeTypeOf('function'));
                await client.claimCurrentSessionPublisherAuthorityForStartup();
                await client.activateDurableMutationDelivery();
                return { client, reconnectWith(nextSocket: typeof initialSocket) {
                    const previousSocket = reconnectSocket ?? initialSocket;
                    reconnectSocket = nextSocket;
                    previousSocket.disconnect();
                    previousSocket.trigger('disconnect', 'transport close');
                } };
            }
            let connection = await connectClient(socket);
            async function setRequestedAction(inputId: string, kind: PendingRequestedActionV1['kind']) {
                const response = await injectJson(pendingApp, { method: 'PATCH',
                    url: `/v2/sessions/${sessionId}/pending/${inputId}/action`,
                    headers: authHeaders, payload: { requestedAction: { v: 1, kind } } });
                expect(response.statusCode, response.body).toBe(200);
            }
            return { get client() { return connection.client; }, accountId: account.id, sessionId, machineId, localId, token, credentials: machineCredentials, metadata, packets,
                subscribeToHomeSessionUpdates() {
                    // The Home decides what to emit to this authenticated runner. Only the wire is in-process.
                    const recipient = createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                        userId: account.id, sessionId, clientType: 'session-scoped', authTokenAuthenticationEvidence: [],
                        accountStoredContentCompatibility: evaluateAccountStoredContentSocketCompatibility(
                            buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                        ).evaluation,
                    }, emit: vi.fn((event: string, payload: unknown) => socket.trigger(event, payload)) });
                    type Connection = Parameters<typeof eventRouter.addConnection>[1];
                    const connection = { connectionType: 'session-scoped', sessionId, userId: account.id,
                        socket: recipient as unknown as Connection['socket'] } satisfies Connection;
                    eventRouter.addConnection(account.id, connection);
                    return () => eventRouter.removeConnection(account.id, connection);
                },
                deliverSessionUpdate(update: ReturnType<typeof buildPendingChangedUpdate>) {
                    socket.trigger('update', update);
                },
                materializeWithoutLocalDelivery() {
                    return materializeNextPendingQueueV2Message({ token, sessionId,
                        socket: socket as unknown as Parameters<typeof materializeNextPendingQueueV2Message>[0]['socket'],
                        deliveryStateOptIn: true, deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
                },
                async restartPublisher({ retireBeforeDispatch, lostConnection, readPendingRunTargets, beforeReplacement }: {
                    retireBeforeDispatch: boolean;
                    lostConnection?: boolean;
                    readPendingRunTargets?: boolean;
                    beforeReplacement?: () => Promise<void>;
                }) {
                    const priorClient = connection.client;
                    // A lost process cannot send Home the clean-close mutation.
                    if (lostConnection) socket.disconnect();
                    if (retireBeforeDispatch) await priorClient.close();
                    await beforeReplacement?.();
                    socket = connectSocket(await registerPublisher(sessionId));
                    connection = await connectClient(socket, readPendingRunTargets);
                    if (!retireBeforeDispatch) await priorClient.close();
                },
                async reconnectPublisherWithMissedInput(inputText: string, messageMeta: Record<string, unknown>) {
                    const localId = randomUUID();
                    await enqueue(localId, inputText, { messageMeta });
                    // The new Home has the stored queue and no live registration. No Pending push reaches either socket.
                    const reconnectReplies: SessionSocketReply[] = [];
                    socket = connectSocket(bindPublisherSocket(sessionId, createSessionPublisherPresence()), reconnectReplies);
                    connection.reconnectWith(socket);
                    return { localId, replies: reconnectReplies };
                },
                async requestCloudObservationWithoutRunner() {
                    const presentToken = await auth.createToken(account.id, undefined,
                        { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                    const caller = Object.assign(createAuthenticatedFakeSocket({ id: randomUUID(), data: {
                        clientType: 'user-scoped', accountStoredContentCompatibility: evaluateAccountStoredContentSocketCompatibility(
                            buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                        ).evaluation,
                    } }), { handshake: { auth: { token: presentToken } } });
                    const daemon = createFakeSocket({ id: randomUUID(), data: { clientType: 'machine-scoped', machineId } });
                    const io = createSocketRoomDiscoveryHarness(async room => room === getMachineSocketRoom(account.id, machineId) ? [daemon] : []);
                    registerSocketRpcHandlers({ userId: account.id, socket: caller as unknown as Parameters<typeof registerSocketRpcHandlers>[0]['socket'],
                        io, sessionPublisherPresence: presence });
                    const reply = vi.fn();
                    await getSocketHandler(caller, SOCKET_RPC_EVENTS.CALL)({
                        method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1}`,
                        params: {},
                    }, reply);
                    expect(reply).toHaveBeenCalledOnce();
                    return reply.mock.calls[0]?.[0];
                },
                async stopMachinePublisher() {
                    const captured = await presence.captureExplicitMachineStop({
                        binding: { accountId: account.id, sessionId, machineId }, ownedStopBound: true,
                    });
                    expect(captured.status).toBe('captured');
                    if (captured.status !== 'captured') throw new Error('Expected the current Stop target');
                    expect(await presence.finalizeExplicitMachineStop({ target: captured.target })).toMatchObject({ status: 'closed' });
                },
                async withdrawFirstInput(reason?: import('@happier-dev/protocol/sessions/control/pendingWithdrawV1').SessionPendingWithdrawReasonV1) {
                    const response = await injectJson(pendingApp, { method: 'POST',
                        url: `/v2/sessions/${sessionId}/pending/${localId}/withdraw`, headers: authHeaders, payload: { reason } });
                    expect(response.statusCode, response.body).toBe(200);
                    await publishPendingChanged();
                    return response.json();
                },
                async retryFirstInput() {
                    await setRequestedAction(localId, 'enqueue');
                    await publishPendingChanged();
                },
                async enqueueFirstInput() {
                    await enqueue();
                    await publishPendingChanged();
                },
                async enqueueOwnerInput(inputText: string, narrower?: 'read-only', messageMeta?: Record<string, unknown>,
                    requestedAction?: PendingRequestedActionV1, run?: { runId: string; localId: string }) {
                    const inputId = run?.localId ?? randomUUID();
                    await enqueue(inputId, inputText, { narrower, messageMeta, requestedAction, runId: run?.runId });
                    await publishPendingChanged();
                    return inputId;
                },
                async sendOwnerInputNow(inputId: string) {
                    await setRequestedAction(inputId, 'steer_now');
                    await publishPendingChanged();
                },
                async stopAndSendOwnerInput(inputId: string) {
                    await setRequestedAction(inputId, 'send_now');
                    await publishPendingChanged();
                },
                async enqueueApiTokenInput(inputText: string, apiToken: string, requestedAction?: PendingRequestedActionV1, textOnly?: boolean) {
                    if (!enqueueViaAccountHttp) throw new Error('API token input requires HTTP authentication');
                    const inputId = randomUUID();
                    await enqueue(inputId, inputText, { apiToken, requestedAction, textOnly });
                    const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: inputId } } });
                    await publishPendingChanged();
                    return row.inputAdmissionReceipt;
                },
                async enqueueOwnerAutomationInput(inputText: string, run?: { runId: string; messageMeta: Record<string, unknown> }) {
                    const inputId = randomUUID();
                    await enqueue(inputId, inputText, { automation: true, runId: run?.runId, messageMeta: run?.messageMeta });
                    await publishPendingChanged();
                    return inputId;
                },
                async enqueueSharedInput(inputText: string, run?: { runId: string; localId: string }) {
                    const inputId = run?.localId ?? randomUUID();
                    const editor = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } });
                    await db.sessionGrant.create({ data: { sessionId, principalKind: 'account', accountId: editor.id,
                        accessLevel: 'edit', createdByAccountId: account.id } });
                    await enqueue(inputId, inputText, { actorAccountId: editor.id, ...(run ? { runId: run.runId } : {}) });
                    await publishPendingChanged();
                    return inputId;
                },
                async readTranscriptPage(query = new URLSearchParams()) {
                    const response = await pendingApp.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/messages?${query}`,
                        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authHeaders } });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                },
                readTranscript: async () => decodeStoredSessionMessages(await db.sessionMessage.findMany({ where: { sessionId }, orderBy: { seq: 'asc' } })),
                openTranscriptContent(content: unknown): unknown {
                    if (birthSession?.encryptionMode !== 'e2ee') return content;
                    const stored = SessionStoredMessageContentSchema.parse(content);
                    if (stored.t !== 'encrypted') throw new Error('The E2EE Session persisted plaintext');
                    const opened = decryptResult(birthSession.encryptionKey, birthSession.encryptionVariant, decodeBase64(stored.c));
                    if (opened.status !== 'authenticated') throw new Error('Could not open the persisted E2EE message');
                    return opened.value;
                },
                readPending: () => db.sessionPendingMessage.findMany({ where: { sessionId } }),
                async close() { await connection.client.close(); await pendingApp.close(); patch.mockRestore(); post.mockRestore(); get.mockRestore(); restoreHttp(); vi.unstubAllGlobals(); },
            };
        },
    };
}
