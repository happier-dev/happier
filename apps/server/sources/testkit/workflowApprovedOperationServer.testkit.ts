import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { installationXWingPublicKeyFixture, machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import type { UpdatePayload } from '@/app/events/eventRouter';
import { getMachineSocketRoom } from '@/app/api/socketRooms';
import { buildMachineScopedSocketAuth } from '@happier-dev/protocol/machines/ownership/daemonOwnership';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilitySocketAuthV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { ExternalActionDaemonDispatchRequestSchema, type ExternalActionDaemonDispatchRequest } from '@happier-dev/protocol/actions/externalActionApi';
import { createExternalActionDaemonDispatcher, resolveCurrentSessionMachineFromServer, type ExternalActionForwardRpcCall } from '@/app/api/socket/externalActionDispatcher';
import { forwardRpcCall, type RpcForwardResult } from '@/app/api/socket/rpc/forwardRpcCall';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainArtifactStoredContent,
    decodePlainMachineStoredContent, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
    MachineSetupDesiredV1Schema, type MachineSetupDesiredV1 } from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1, SessionPendingAdmissionSettlementResponseV1Schema }
    from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { ACCEPTED_PENDING_SETTLEMENT_EVENT_V1, AcceptedPendingSettlementRequestV1Schema, AcceptedPendingSettlementResponseV1Schema }
    from '@happier-dev/protocol/sessions/pending/acceptedPendingSettlementV1';
import { SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 }
    from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSignInRoutes } from '@/app/api/routes/auth/registerAccountSignInRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { mutateProjectAccountRows } from '@/app/projects/projectAccountRowService';
import { ProjectAccountRowMutationRequestV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { DeploymentPrepareInputV1 } from '@happier-dev/protocol';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { startSocket } from '@/app/api/socket';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { getOrCreateServerIdentityId, readCachedServerIdentityIdForHotPath } from '@/app/serverIdentity/serverIdentity';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import { createSignedPluginInstallationPublisherHeader } from './pluginInstallationPublisherTestkit';
import { createLightSqliteHarness } from './lightSqliteHarness';
import { claimAutomationRun, toAutomationV3WorkerClaimResponse } from '@/app/automations/automationClaimService';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { authRoutes } from '@/app/api/routes/auth/authRoutes';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { accessKeysRoutes } from '@/app/api/routes/accessKeys/accessKeysRoutes';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { buildRpcMethodRoom } from '@/app/api/socket/rpc/rpcMethodRoom';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol';
import { removeMachineAccessGrantInTx, setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, sealResourceRecipientEnvelopeFixture } from './accountEncryption';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { registerPromptLibraryRoutes } from '@/app/account/prompts/registerPromptLibraryRoutes';
import { registerAccountPublicProfileRoutes } from '@/app/api/routes/account/registerAccountPublicProfileRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerPluginAvailabilityRoutes } from '@/app/plugins/availability/routes';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { homeGovernanceRoutes } from '@/app/api/routes/home/homeGovernanceRoutes';
import { pluginDataRoutes } from '@/app/api/routes/plugins/data/pluginDataRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';

type WorkflowApprovedOperationReceiverTransport = Readonly<{
    request: Parameters<ExternalActionForwardRpcCall>[0];
    /** Use the actual registered Home socket, including its exact-target guard. */
    forward: () => Promise<RpcForwardResult>;
}>;
type WorkflowApprovedOperationReceiver = (request: ExternalActionDaemonDispatchRequest, signal?: AbortSignal,
    transport?: WorkflowApprovedOperationReceiverTransport) => Promise<unknown>;

/** Real HTTP/storage/auth boundary for cross-app Workflow admission tests. */
export async function startWorkflowApprovedOperationServer(input: Readonly<{
    /** Cross-owner Session-step tests retain the ordinary HTTP Session owners. */
    workflowSessions?: boolean;
    workflowsEnabled?: boolean;
    remoteMcp?: boolean;
    observeSessionPendingDelivery?: boolean;
    /** Change a serialized HTTP answer after the real route has handled it. */
    rewriteHttpAnswer?: (route: Readonly<{ method: string; path: string; status: number }>, payload: string) => string;
    /** Substitute the daemon socket boundary, including managed controller RPCs. */
    forwardRpc?: ExternalActionForwardRpcCall;
    sessionPublisherDiscovery?: Pick<Parameters<typeof createExternalActionDaemonDispatcher>[0], 'io' | 'sessionPublisherPresence'>;
    /** Full daemon journeys use actual sockets and the ordinary Home owners. */
    installedMachine?: Readonly<{ machineId: string; installation: MachineInstallationIdentityV1; happyHomeDir: string }>;
    deploymentTeamOwned?: boolean;
    requireE2ee?: boolean;
    secondMachineOwner?: 'e2ee' | 'plain';
    readInstallationXWingPublicKey?(keys: tweetnacl.SignKeyPair): Promise<Uint8Array>;
    /** The owning client supplies codecs; Home stores only opaque Machine content. */
    e2ee?: Readonly<({ contentPublicKey: Uint8Array; accountScopedWriteV2At?: Date; settingsCiphertext?: string }
        | { readInstallationXWingPublicKey(keys: tweetnacl.SignKeyPair): Promise<Uint8Array> }) & {
        encodeMachine(key: Uint8Array, value: unknown): string;
        decodeMachine(key: Uint8Array, value: string): unknown }>;
}> = {}) {
    // These isolated databases share a process with the real Home identity
    // owner. A later fixture must retain its already initialized identity.
    const homeIdentityId = readCachedServerIdentityIdForHotPath() ?? `srv_${randomUUID().replaceAll('-', '')}`;
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'workflow-approved-operation-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SERVER_IDENTITY_ID: homeIdentityId,
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: input.workflowsEnabled === false ? '0' : '1',
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: input.requireE2ee ? 'required_e2ee' : 'optional' } });
    const app = Fastify({ logger: false, bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 }).withTypeProvider<ZodTypeProvider>();
    // Observe the real HTTP/authentication owners without substituting their decisions.
    let costPhase = 'fixture';
    const requestCosts: Array<{ phase: string; method: string; route: string; admissions: number; status: number | null }> = [];
    const requestCostById = new Map<string, (typeof requestCosts)[number]>();
    app.addHook('onRequest', async request => {
        const cost = { phase: costPhase, method: request.method, route: request.routeOptions.url ?? 'unmatched', admissions: 0, status: null as number | null };
        requestCosts.push(cost);
        requestCostById.set(request.id, cost);
    });
    if (input.rewriteHttpAnswer) {
        const rewrite = input.rewriteHttpAnswer;
        app.addHook('onSend', async (request, reply, payload: unknown) => typeof payload === 'string'
            && String(reply.getHeader('content-type')).includes('application/json')
            ? rewrite({ method: request.method, path: request.url.split('?', 1)[0], status: reply.statusCode }, payload)
            : payload);
    }
    app.addHook('onResponse', async (request, reply) => {
        const cost = requestCostById.get(request.id);
        if (cost) cost.status = reply.statusCode;
        requestCostById.delete(request.id);
    });
    const receivers = new Map<string, WorkflowApprovedOperationReceiver>();
    const close = async () => {
        try {
            // startSocket publishes this fixture's mounted Socket.IO owner here.
            // Its process-shutdown hook is not invoked by Fastify.close().
            const io = app.machineDaemonPresence;
            if (io instanceof Server) {
                await io.close();
            }
        } finally {
            try {
                await app.close();
            } finally {
                await harness.close();
            }
        }
    };
    try {
        enableSchemaValidation(app);
        enableErrorHandlers(app);
        enableAuthentication(app);
        const authenticate = app.authenticate;
        app.authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
            const cost = requestCostById.get(request.id);
            if (cost) cost.admissions++;
            return authenticate.call(app, request, reply);
        };
        if (input.installedMachine || input.workflowSessions) {
            authRoutes(app);
            accountRoutes(app);
            automationRoutes(app);
            sessionRoutes(app);
            sessionPendingRoutes(app);
            accessKeysRoutes(app);
            changesRoutes(app);
            registerAccountPublicProfileRoutes(app);
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
            registerPluginAvailabilityRoutes(app);
            registerTeamCredentialResourceRoutes(app);
            homeGovernanceRoutes(app);
            pluginDataRoutes(app);
            kvRoutes(app);
        } else {
            registerAutomationActionIndexRoutes(app);
            registerWorkflowRunStorageRoutes(app);
            registerAccountEncryptionRoutes(app);
            registerAccountProfileRoute(app);
            registerAccountSignInRoutes(app);
            registerAccountSettingsRoutes(app);
            registerProjectAccountRowRoutes(app);
            registerPromptLibraryRoutes(app);
        }
        machinesRoutes(app);
        registerDeploymentRoutes(app);
        projectSourceRoutes(app);
        artifactsRoutes(app);
        featuresRoutes(app);
        // Requester currentness is maintained by the real admitted user socket.
        // HTTP alone cannot establish the observer's connected authority.
        startSocket(app);
        // Only socket delivery is substituted. Home placement/mint/currentness
        // and each registered daemon's production RPC admission remain real.
        const machinePresence = app.machineDaemonPresence;
        if (!(machinePresence instanceof Server)) throw new Error('machine_daemon_presence_unavailable');
        const sessionDisconnects = new Map<string, Array<{ reason: string; observedAt: number }>>();
        const pendingDeliveryTrace = new Map<string, Array<Readonly<Record<string, string | number | boolean | null>>>>();
        const tracePendingDelivery = (sessionId: string, entry: Readonly<Record<string, string | number | boolean | null>>) => {
            const entries = pendingDeliveryTrace.get(sessionId);
            const observation = { observedAt: Date.now(), ...entry };
            if (entries) entries.push(observation);
            else pendingDeliveryTrace.set(sessionId, [observation]);
        };
        if (input.observeSessionPendingDelivery) {
            machinePresence.on('connection', socket => {
                const sessionId: unknown = socket.handshake.auth.sessionId;
                if (typeof sessionId === 'string') {
                    socket.on('disconnect', reason => {
                        const event = { reason, observedAt: Date.now() };
                        const disconnects = sessionDisconnects.get(sessionId);
                        if (disconnects) disconnects.push(event);
                        else sessionDisconnects.set(sessionId, [event]);
                    });
                }
                socket.use((packet, next) => {
                    const [event, body, ack] = packet;
                    if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1 && typeof ack === 'function' && typeof sessionId === 'string') {
                        packet[2] = (response: unknown) => {
                            const answer = SessionPendingAdmissionSettlementResponseV1Schema.safeParse(response);
                            const outcome = answer.success ? answer.data.result : null;
                            const entry = { status: outcome?.status ?? 'malformed_ack',
                                ...(outcome && 'code' in outcome && typeof outcome.code === 'string' ? { code: outcome.code } : {}) };
                            tracePendingDelivery(sessionId, { action: 'admission_settlement_ack',
                                localId: outcome && 'localId' in outcome && typeof outcome.localId === 'string'
                                    ? outcome.localId : null, ...entry });
                            ack(response);
                        };
                    }
                    if (event === ACCEPTED_PENDING_SETTLEMENT_EVENT_V1 && typeof sessionId === 'string' && typeof ack === 'function') {
                        const request = AcceptedPendingSettlementRequestV1Schema.safeParse(body);
                        if (request.success && request.data.sessionId === sessionId) {
                            const { localId, acceptedTurn } = request.data;
                            const details = { localId, turnId: acceptedTurn?.turnId ?? null, deliveryKind: acceptedTurn?.kind ?? null };
                            tracePendingDelivery(sessionId, { action: 'accepted_delivery_requested', ...details });
                            packet[2] = (response: unknown) => {
                                const answer = AcceptedPendingSettlementResponseV1Schema.safeParse(response);
                                tracePendingDelivery(sessionId, { action: 'accepted_delivery_ack', ...details,
                                    result: !answer.success ? 'malformed_ack' : answer.data.ok ? 'ok' : answer.data.error,
                                    didResolve: answer.success && answer.data.ok && answer.data.didResolve === true,
                                });
                                ack(response);
                            };
                        }
                    }
                    if (event === 'session-turn-mutation' && typeof sessionId === 'string' && typeof ack === 'function') {
                        const request = SessionTurnMutationV1Schema.safeParse(body);
                        if (request.success && request.data.sessionId === sessionId && request.data.action === 'begin') {
                            const { turnId } = request.data;
                            tracePendingDelivery(sessionId, { action: 'turn_begin_received', turnId });
                            packet[2] = (response: unknown) => {
                                const reply = response && typeof response === 'object' ? response : {};
                                tracePendingDelivery(sessionId, { action: 'turn_begin_ack', turnId,
                                    result: 'result' in reply && typeof reply.result === 'string' ? reply.result : 'malformed_ack',
                                    applied: 'applied' in reply && reply.applied === true,
                                    code: 'code' in reply && typeof reply.code === 'string' ? reply.code : null,
                                    reason: 'reason' in reply && typeof reply.reason === 'string' ? reply.reason : null,
                                });
                                ack(response);
                            };
                        }
                    }
                    if (event === 'pending-materialize-next' && body && typeof body === 'object'
                        && 'sid' in body && body.sid === sessionId && 'deliveryTiming' in body
                        && typeof body.deliveryTiming === 'string' && typeof ack === 'function' && typeof sessionId === 'string') {
                        const { deliveryTiming } = body;
                        packet[2] = (response: unknown) => {
                            if (response && typeof response === 'object') {
                                const claim = {
                                    deliveryTiming,
                                    ok: 'ok' in response && response.ok === true,
                                    didMaterialize: 'didMaterialize' in response && response.didMaterialize === true,
                                    ...('deferredReason' in response && typeof response.deferredReason === 'string'
                                        ? { deferredReason: response.deferredReason } : {}),
                                    ...('error' in response && typeof response.error === 'string' ? { error: response.error } : {}),
                                };
                                tracePendingDelivery(sessionId, { action: 'claim_ack', ...claim });
                            }
                            ack(response);
                        };
                    }
                    next();
                });
            });
        }
        // A stopped compute fixture has no network. Hold only that installed
        // daemon's transport; actual authentication, disconnect presence and
        // the daemon's reconnect/registration lifecycle remain unchanged.
        let installedMachineNetworkPaused = false;
        const heldInstalledMachineConnections: Array<() => void> = [];
        machinePresence.use((socket, next) => {
            if (installedMachineNetworkPaused && socket.handshake.auth.machineId === input.installedMachine?.machineId) {
                heldInstalledMachineConnections.push(next);
            } else next();
        });
        const actionRoutes = input.installedMachine && !input.forwardRpc ? undefined
            : { dispatch: createExternalActionDaemonDispatcher({ io: machinePresence,
            ...input.sessionPublisherDiscovery,
            forwardRpc: input.forwardRpc ?? (async request => {
                const packet = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
                const receive = receivers.get(packet.placement.machineId);
                if (!receive) return { ok: false, error: 'target_unavailable' };
                try {
                    const delivery: { forwarded?: RpcForwardResult } = {};
                    const result = await receive(packet, request.cancellation?.signal, { request, forward: async () => {
                        const forwarded = await forwardRpcCall(request);
                        delivery.forwarded = forwarded;
                        return forwarded;
                    } });
                    return delivery.forwarded?.ok === false ? delivery.forwarded : { ok: true, result };
                } catch (error) {
                    // Delivery happened, but its acknowledgement did not. Match
                    // the real socket boundary's submitted-unknown contract.
                    request.onSubmittedUnknown?.();
                    throw error;
                }
            }) }) };
        if (input.sessionPublisherDiscovery) {
            const { io, sessionPublisherPresence: presence } = input.sessionPublisherDiscovery;
            app.resolveCurrentSessionMachine = address => resolveCurrentSessionMachineFromServer({
                io, ...(presence ? { presence } : {}), ...address,
            });
        }
        registerExternalActionRoutes(app, actionRoutes);
        if (input.remoteMcp) registerRemoteMcpRoutes(app, actionRoutes);
        const enrolled = input.e2ee && 'readInstallationXWingPublicKey' in input.e2ee
            ? await createEnrolledE2eeFixtureAccount() : null;
        const legacy = input.e2ee && 'contentPublicKey' in input.e2ee ? input.e2ee : undefined;
        const contentPublicKey = enrolled?.content.publicKey ?? legacy?.contentPublicKey;
        const account = enrolled ? await db.account.findUniqueOrThrow({ where: { id: enrolled.id },
                select: { id: true, tokenEpoch: true } })
            : await db.account.create({ data: legacy
            ? { ...createSignedAccountContentBinding(legacy.contentPublicKey), encryptionMode: 'e2ee',
                ...(legacy.accountScopedWriteV2At ? { accountScopedWriteV2At: legacy.accountScopedWriteV2At } : {}),
                ...(legacy.settingsCiphertext ? { settings: legacy.settingsCiphertext, settingsVersion: 1 } : {}) }
            : { publicKey: null, encryptionMode: 'plain' } });
        const deploymentTeam = input.deploymentTeamOwned
            ? await db.team.create({ data: { name: 'Publish deployment admission' } }) : null;
        if (deploymentTeam) await db.teamMembership.create({ data: {
            teamId: deploymentTeam.id, accountId: account.id, role: 'owner',
        } });
        const createFixtureMachine = async (name: string, accountId: string,
            installed?: typeof input.installedMachine, e2ee?: typeof input.e2ee, ownerEnrollment = enrolled) => {
            const ownerContentPublicKey = ownerEnrollment?.content.publicKey ?? contentPublicKey;
            const machineToken = await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
            const signInId = (await auth.verifyToken(machineToken))?.signIn?.id;
            if (!signInId) throw new Error('Workflow Machine fixture requires a Sign-in');
            const keys = installed ? { publicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installed.installation.privateKey, 'base64url')),
                secretKey: decodeBase64(installed.installation.privateKey, 'base64url') } : installationKeyPairFixture();
            const contentKey = e2ee ? tweetnacl.randomBytes(32) : null;
            const metadata = { host: name, platform: 'linux', happyCliVersion: 'test',
                    homeDir: installed?.happyHomeDir ?? '/users/worker', happyHomeDir: installed?.happyHomeDir ?? '/users/worker/.happier',
                    ...(installed ? { agentIsolation: { enabled: false } } : {}),
                    ...(input.requireE2ee || enrolled ? { ...machineMetadataKeysFixture(Buffer.from(keys.publicKey).toString('base64url')) } : {}) };
            const machineId = installed?.machineId ?? randomUUID();
            const installationId = installed?.installation.installationId ?? randomUUID();
            const installationMlDsa65PublicKey = Uint8Array.from(keys.publicKey);
            const readInstallationXWingPublicKey = e2ee && 'readInstallationXWingPublicKey' in e2ee
                ? e2ee.readInstallationXWingPublicKey : input.readInstallationXWingPublicKey;
            const installationXWingPublicKey = await readInstallationXWingPublicKey?.(keys)
                // A real installed daemon registers its own X-Wing key when it starts.
                ?? (installed ? undefined : installationXWingPublicKeyFixture(keys.publicKey));
            const machine = await db.machine.create({ data: { id: machineId, accountId,
                metadata: contentKey && e2ee ? e2ee.encodeMachine(contentKey, metadata) : encodePlainMachineStoredContent(metadata),
                dataEncryptionKey: contentKey && ownerContentPublicKey ? Uint8Array.from(sealEncryptedDataKeyEnvelopeV1({
                    purpose: ownerEnrollment ? 'machine' : 'workflow-run', suite: 'legacy', dataKey: contentKey,
                    recipientPublicKey: ownerContentPublicKey, randomBytes: tweetnacl.randomBytes }))
                    : Uint8Array.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)), active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
                installationId, installationMlDsa65PublicKey,
                ...(installationXWingPublicKey ? { installationXWingPublicKey: Uint8Array.from(installationXWingPublicKey) } : {}),
                ...(ownerEnrollment && installationXWingPublicKey ? {
                    installationKeySelfBindingV1: Uint8Array.from(decodeBase64(sealMachineInstallationKeySelfBindingV1({
                        contentRoot: ownerEnrollment.cliEncryption.contentRoot, randomBytes: tweetnacl.randomBytes,
                        target: { homeId: ownerEnrollment.homeId, accountId, machineId, installationId,
                            installationMlDsa65PublicKey, installationXWingPublicKey },
                    }))),
                } : {}),
                signInId } });
            return { id: machine.id, accountId, installationId: machine.installationId!, keys, contentKey, token: machineToken };
        };
        const secondOwner = input.secondMachineOwner === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : null;
        const secondOwnerId = secondOwner?.id ?? (input.secondMachineOwner === 'plain'
            ? (await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } })).id : null);
        const machines = await Promise.all((input.installedMachine ? ['installed'] : ['parent', 'first', 'second'])
            .map((name, index) => secondOwnerId && index === 1
                ? createFixtureMachine(name, secondOwnerId, undefined, input.e2ee, secondOwner)
                : createFixtureMachine(name, account.id, input.installedMachine, input.e2ee)));
        const installedToken = input.installedMachine ? (machines[0]?.token ?? null) : null;
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        if (deploymentTeam) await db.machineGrant.createMany({ data: machines.map(machine => ({ principalKind: 'team',
            machineId: machine.id, teamId: deploymentTeam.id, accessLevel: 'view' as const, createdByAccountId: account.id,
        })) });
        const currentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({
            where: { id: account.id }, select: automationAccountCurrentnessSelect }));
        const homeId = await getOrCreateServerIdentityId();
        const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const createDeploymentProjectSource = async () => {
            const result = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                serverId: homeId, requestKey: randomUUID(), name: 'Publish host defaults', audience: [],
                ...(deploymentTeam ? { owner: { kind: 'team' as const, teamId: deploymentTeam.id } } : {}),
                repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'acme/publish-host', cloneUrl: 'https://github.com/acme/publish-host.git' }, protocol: 'https' },
            }));
            if (!result.ok) throw new Error(result.error);
            return result.source;
        };
        const createDeploymentArtifact = async (artifact: Readonly<{ header: Readonly<Record<string, unknown>>; body: string; storedKind?: string }>) => {
            const encryption = input.requireE2ee ? input.e2ee : undefined;
            const dataKey = encryption ? tweetnacl.randomBytes(32) : undefined;
            const recipient = enrolled && dataKey ? await sealResourceRecipientEnvelopeFixture(account.id, 'artifact', dataKey) : null;
            const encode = (value: unknown) => decodeBase64(encryption && dataKey
                ? encryption.encodeMachine(dataKey, value) : encodePlainArtifactStoredContent(value));
            const created = await createArtifact({ actorUserId: account.id, artifactId: randomUUID(), kind: artifact.storedKind,
                header: encode(artifact.header),
                body: encode({ body: artifact.body }),
                ...(recipient ? { expectedOwnerContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint } : {}),
                dataEncryptionKey: recipient ? decodeBase64(recipient.encryptedDataKey)
                  : encryption && dataKey && contentPublicKey ? Uint8Array.from(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'workflow-run',
                    suite: 'legacy',
                    dataKey, recipientPublicKey: contentPublicKey, randomBytes: tweetnacl.randomBytes,
                })) : decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!created.ok) throw new Error(created.error);
            if (deploymentTeam) await db.artifactGrant.create({ data: { principalKind: 'team',
                artifactId: created.artifact.id, teamId: deploymentTeam.id, accessLevel: 'admin', createdByAccountId: account.id,
            } });
            return { contentArtifactId: created.artifact.id, contentHeaderVersion: created.artifact.headerVersion,
                contentBodyVersion: created.artifact.bodyVersion };
        };
        return {
            accountId: account.id, tokenEpoch: account.tokenEpoch, token, installedToken, homeId, baseUrl, currentness, machines,
            cliEncryption: enrolled?.cliEncryption ?? null,
            sealSavedSecretRecipient: (dataKey: Uint8Array) => sealResourceRecipientEnvelopeFixture(account.id, 'saved-secret', dataKey),
            createTerminalCredential: () => auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' }),
            setCostPhase: (phase: string) => { costPhase = phase; },
            readRequestCosts: () => requestCosts.map(cost => ({ ...cost })),
            observeWorkflowWake: async (machineId: string, onUpdate?: (update: unknown) => void) => {
                const updates: Array<{ runId: string; targetMachineId?: string; state: string }> = [];
                const machine = machines.find(machine => machine.id === machineId);
                const server = app.machineDaemonPresence;
                if (!machine || !(server instanceof Server)) throw new Error('Workflow Machine socket unavailable');
                const socket = io(baseUrl, { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false,
                    auth: { ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                        ...buildMachineScopedSocketAuth({ token: machine.token, machineId, installationId: machine.installationId,
                            installationProof: signMachineInstallationProof({ privateKey: machine.keys.secretKey,
                                payload: { version: 1, installationId: machine.installationId, machineId, accountId: account.id } }) }) } });
                socket.on('update', (payload: UpdatePayload) => {
                    if (payload.body.t === 'automation-run-updated') {
                        updates.push({ runId: payload.body.runId, targetMachineId: payload.body.targetMachineId,
                            state: payload.body.state });
                        onUpdate?.(payload);
                    }
                });
                const room = getMachineSocketRoom(account.id, machineId);
                await new Promise<void>((resolve, reject) => {
                    let connected = false;
                    let joined = false;
                    const cleanup = () => { server.sockets.adapter.off('join-room', onJoin); socket.off('connect_error', onError); };
                    const complete = () => { if (connected && joined) { cleanup(); resolve(); } };
                    const onJoin = (joinedRoom: string) => { if (joinedRoom === room) { joined = true; complete(); } };
                    const onError = (error: Error) => { cleanup(); socket.disconnect(); reject(error); };
                    server.sockets.adapter.on('join-room', onJoin);
                    socket.once('connect_error', onError);
                    socket.once('connect', () => { connected = true; complete(); });
                    socket.connect();
                });
                return { updates, close: async () => { socket.disconnect(); } };
            },
            readPendingDeliveryTrace: (sessionId: string) => [...pendingDeliveryTrace.get(sessionId) ?? []],
            readSessionDisconnects: (sessionId: string) => [...sessionDisconnects.get(sessionId) ?? []],
            pauseInstalledMachineNetwork: async () => {
                if (!input.installedMachine) throw new Error('Installed Machine required for network fixture');
                installedMachineNetworkPaused = true;
                for (const socket of machinePresence.sockets.sockets.values()) {
                    if (socket.handshake.auth.machineId === input.installedMachine.machineId) socket.conn.close();
                }
                return async () => {
                    installedMachineNetworkPaused = false;
                    for (const resume of heldInstalledMachineConnections.splice(0)) resume();
                };
            },
            waitForMachineRpc: async (machineId: string, method: string, signal?: AbortSignal) => {
                const io = app.machineDaemonPresence;
                if (!(io instanceof Server)) throw new Error('Workflow Home socket owner unavailable');
                const room = buildRpcMethodRoom({ userId: account.id, method: `${machineId}:${method}` });
                const adapter = io.sockets.adapter;
                if (adapter.rooms.get(room)?.size) return;
                await new Promise<void>((resolve, reject) => {
                    const cleanup = () => { adapter.off('join-room', joined); signal?.removeEventListener('abort', aborted); };
                    const joined = (value: string) => { if (value === room) { cleanup(); resolve(); } };
                    const aborted = () => { cleanup(); reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')); };
                    adapter.on('join-room', joined);
                    signal?.addEventListener('abort', aborted, { once: true });
                    if (signal?.aborted) aborted();
                    else if (adapter.rooms.get(room)?.size) { cleanup(); resolve(); }
                });
            },
            createMachineMember: async (accessLevel: 'view' | 'admin', credentialKind: 'account' | 'terminal' = 'account') => {
                const member = await db.account.create({ data: { encryptionMode: 'plain' } });
                const machine = input.installedMachine;
                if (!machine) throw new Error('Installed Machine required for Workflow member');
                await makeShareEligibleForTest(account.id, member.id);
                const grant = await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: account.id,
                    machineId: machine.machineId, principal: { kind: 'account', accountId: member.id }, level: accessLevel }));
                if (grant.kind !== 'saved') throw new Error('Workflow member grant unavailable');
                // Terminal reach derives from its own paired Machine, including when it calls another Account's Machine.
                const token = credentialKind === 'terminal'
                    ? (await createFixtureMachine('workflow-requester', member.id)).token
                    : await auth.createToken(member.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
                return {
                    accountId: member.id,
                    token,
                    withdrawAccess: () => inTx(tx => removeMachineAccessGrantInTx(tx, {
                        actorAccountId: account.id, machineId: machine.machineId, principal: { kind: 'account', accountId: member.id },
                    })),
                };
            },
            createForeignAccount: async () => {
                const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
                return { accountId: foreign.id,
                    token: await auth.createToken(foreign.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' }) };
            },
            readWorkflowSessionEffects: async (forAccountId = account.id) => ({
                sessions: await db.session.findMany({ where: { accountId: forAccountId },
                    select: { id: true, metadata: true, pendingCount: true, pendingBlockedCount: true } }),
                messages: await db.sessionMessage.findMany({ where: { session: { accountId: forAccountId } },
                    orderBy: [{ sessionId: 'asc' }, { seq: 'asc' }], select: { id: true, sessionId: true, localId: true, seq: true, messageRole: true, content: true } }),
                pending: await db.sessionPendingMessage.findMany({ where: { session: { accountId: forAccountId } },
                    select: { sessionId: true, localId: true } }),
                turns: await db.sessionTurn.findMany({ where: { session: { accountId: forAccountId } },
                    select: { sessionId: true, turnId: true, status: true, transcriptAnchorsJson: true, lastRuntimeIssueJson: true } }),
                runs: await db.automationRun.findMany({ select: { id: true, accountId: true, state: true } }),
            }),
            createPrepareWorkspace: async (input: Readonly<{ rootPath: string; machineId: string; baseCommit: string }>):
                Promise<Pick<DeploymentPrepareInputV1, 'projectSourceId' | 'sourceRevision' | 'repository' | 'baseCommit' | 'workspace'>> => {
                const source = await inTx(tx => createProjectSourceInTx(tx, account.id, {
                    serverId: homeId, requestKey: randomUUID(), name: 'Prepare workspace', audience: [],
                    repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                        repository: { nameWithOwner: 'prepare/app', cloneUrl: 'https://github.com/prepare/app.git' }, protocol: 'https' },
                }));
                if (!source.ok) throw new Error(source.error);
                const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'prepare/app' };
                const key = { kind: 'workspace-ref' as const, serverId: homeId, id: randomUUID() };
                const graphKey = { kind: 'relationship-graph' as const };
                const result = await mutateProjectAccountRows({ accountId: account.id,
                    request: ProjectAccountRowMutationRequestV1Schema.parse({ topologyChange: true, expectedRefs: [], mutations: [
                        { key, expectedRevision: 'absent', content: { t: 'plain', v: { key, value: {
                            id: key.id, serverId: homeId, machineId: input.machineId, rootPath: input.rootPath, createdAtMs: 1,
                            source: { sourceId: source.source.id, revision: source.source.revision }, repositoryIdentity: repository,
                        } } } },
                        { key: graphKey, expectedRevision: 'absent', content: { t: 'plain', v: { key: graphKey, value: { relationships: [] } } } },
                    ] }) });
                if (result.status !== 'updated') throw new Error(`prepare_workspace_${result.status}`);
                return { projectSourceId: source.source.id, sourceRevision: source.source.revision,
                    repository, baseCommit: input.baseCommit, workspace: key };
            },
            createDeploymentArtifact,
            createDeploymentProject: async () => {
                const source = await createDeploymentProjectSource();
                const environmentContent = DeploymentEnvironmentContentV1Schema.parse({
                    name: 'Staging', retainPreviousDeployments: 1, bindings: [],
                    definition: { kind: 'repository', ref: 'main' },
                });
                return { projectSourceId: source.id, audience: source.audience,
                    environmentContent: await createDeploymentArtifact({
                        storedKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environmentContent.name },
                        body: JSON.stringify(environmentContent),
                    }),
                    runtimeContent: await createDeploymentArtifact({
                        storedKind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
                        header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Runtime' },
                        body: '{}',
                    }) };
            },
            createDeploymentProjectSource: async () => {
                const source = await createDeploymentProjectSource();
                return { projectSourceId: source.id, audience: source.audience };
            },
            setReceiver: (machineId: string, receive: WorkflowApprovedOperationReceiver) => {
                receivers.set(machineId, receive);
            },
            demoteDeploymentCaller: async () => {
                if (!deploymentTeam) throw new Error('team_deployment_fixture_required');
                const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
                await db.teamMembership.create({ data: { teamId: deploymentTeam.id, accountId: owner.id, role: 'owner' } });
                await db.teamMembership.update({ where: { teamId_accountId: {
                    teamId: deploymentTeam.id, accountId: account.id,
                } }, data: { role: 'member' } });
            },
            readDeploymentEffects: (environmentId: string) => db.deployment.findMany({
                where: { environmentId }, orderBy: { id: 'asc' },
                select: { id: true, requestedByAccountId: true, state: true, contentArtifactId: true },
            }),
            publisherHeader: (input: { machineId: string; path: string; body: unknown }) => {
                const machine = machines.find(item => item.id === input.machineId);
                if (!machine) throw new Error('unknown_test_publisher');
                return createSignedPluginInstallationPublisherHeader({ keyPair: machine.keys, machineId: machine.id,
                    installationId: machine.installationId, path: input.path, body: input.body, nonce: randomUUID() });
            },
            claim: async (machineId: string) => {
                const result = await claimAutomationRun({ accountId: account.id, machineId, leaseDurationMs: 30_000, scope: 'workflow' });
                if (!result.run) throw new Error('workflow_test_claim_unavailable');
                const claimed = toAutomationV3WorkerClaimResponse(result).run;
                return { runId: result.run.id, attempt: result.run.attempt, revision: result.run.revision,
                    ...(claimed?.workflowResumeRequestedRevision === undefined ? {}
                        : { workflowResumeRequestedRevision: claimed.workflowResumeRequestedRevision }) };
            },
            revokeAccount: async () => { await db.account.update({ where: { id: account.id }, data: { tokenEpoch: { increment: 1 } } }); },
            setMachineOnline: async (machineId: string, active: boolean) => { await db.machine.update({ where: { id: machineId }, data: { active } }); },
            seedMachineSetupDesired: async (machineId: string, desired: MachineSetupDesiredV1) => {
                const machine = machines.find(machine => machine.id === machineId);
                if (!machine) throw new Error('unknown_fixture_machine');
                const setup = MachineSetupDesiredV1Schema.parse(desired);
                const row = await db.machine.findFirstOrThrow({ where: { id: machineId, accountId: account.id }, select: { metadata: true } });
                const metadata = machine.contentKey && input.e2ee ? input.e2ee.decodeMachine(machine.contentKey, row.metadata)
                    : decodePlainMachineStoredContent(row.metadata);
                if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('fixture_machine_metadata_invalid');
                await db.machine.update({ where: { id: machineId }, data: {
                    metadata: machine.contentKey && input.e2ee ? input.e2ee.encodeMachine(machine.contentKey, { ...metadata, setup })
                        : encodePlainMachineStoredContent({ ...metadata, setup }), metadataVersion: { increment: 1 },
                } });
            },
            readMachines: async () => (await db.machine.findMany({ where: { id: { in: machines.map(machine => machine.id) } },
                select: { id: true, active: true } })).map(machine => ({ machineId: machine.id, online: machine.active })),
            close,
        };
    } catch (error) {
        await close();
        throw error;
    }
}
