import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import axios from 'axios';
import { BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { eventRouter } from '@/app/events/eventRouter';
import { buildNewMessageUpdate } from '@/app/events/eventPayloadBuilders';
import { serializePendingMaterializedMessage } from '@/app/session/pending/serializePendingMaterializedMessage';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { registerSessionTurnMutationRoute } from './registerSessionTurnMutationRoute';
import { registerSessionListingRoutes } from './registerSessionListingRoutes';
import { registerSessionFollowRoutes } from './registerSessionFollowRoutes';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { sessionPendingRoutes } from './pendingRoutes';
import { inTx } from '@/storage/inTx';
import { createSessionMessageFromPending } from '@/app/session/pending/pendingMessageTranscriptCommit';
import { applySessionTurnMutation, createSessionMessage, updateSessionAgentState } from '@/app/session/sessionWriteService';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { publishSessionOnline } from '@/app/presence/publishSessionPublisherReachability';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { createAuthenticatedFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1, SessionMessageReplyMutationResultV1Schema, type SessionMessageReplyMutationResultV1,
    bindPeerSessionReturn, PEER_SESSION_RETURN_BINDING_META_KEY, deriveSessionMessageReplyAnswerLocalIdV1, deriveSessionMessageReplyReturnLocalIdV1, SessionMessageReplyProgressV1Schema, SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { enqueuePendingMessageByAuthenticatedMachine, updatePendingMessage, sendPendingDeliveryAsNew, deletePendingMessage, enqueuePendingMessage, discardPendingMessage,
    materializeNextPendingMessage, settlePendingInputAdmission, resolveAcceptedPendingDelivery, blockPendingDelivery } from '@/app/session/pending/pendingMessageService';
import type { SessionInputSettlementValidationV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { buildTrustedHostSessionInputAdmissionV1, withSessionInputRequestV1, withSessionInputAuthorityV1, settleSessionInputRequestV1,
    withSessionInputRequest, withSessionInputAuthority, settleSessionInputRequestV2, deriveWorkflowSessionInputLocalIdV2,
    settleSessionMessageProvenanceV1, SESSION_MESSAGE_PROVENANCE_META_KEY,
    type SessionInputRequestV1, type SessionInputEnqueueResultV1, SessionInputEnqueueResultV1Schema,
    readSessionInputRequestV1, assertSessionInputAdmissionReceiptForAuthorityV1, SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1, SESSION_SHARED_METADATA_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineRequestV1Schema, SessionPendingMachineAdmissionRequestV1Schema, type SessionPendingMachineAdmissionRequestV1, type SessionPendingEnqueueByMachineRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';
import { machinesRoutes } from '../machines/machinesRoutes';
import { machineUpdateHandler, registerSessionPendingEnqueueHandler } from '@/app/api/socket/machineUpdateHandler';
import { admitMachineSocket } from '@/app/api/socket/machineSocketAdmission';
import { createMaterializedEphemeralRunnerFixture } from '@/app/ephemeralRunner/materializedRunner.testkit';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { auth } from '@/app/auth/auth';
import { SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/messages/sessionTranscriptPageLimits';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { bindSessionInputReplyAcceptedTurnInTx, createSessionInputReplyProgressInTx, isSessionInputSourceCurrentInTx, readSessionMessageReplyInTx,
    mutateSessionMessageReplyForMachineInTx, projectSessionInputRepliesFromTurnInTx } from '@/app/session/messages/sessionMessageReply';
import { createDiscussion, postDiscussionMessage } from '@/app/discussions/mutations';
import { inviteDiscussionParticipant } from '@/app/discussions/accessService';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { removeMachineAccessGrantInTx, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { changeDeliveryMute } from '@/app/session/follow/sessionDeliveryMuteService';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SessionInputResultGetResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputResultV1';
import { parseTranscriptLookupMessageFromUnknown, readSessionInputResult } from '@happier-dev/session-core/transcript';

const authentication = createPresentUserSessionAccessAuthentication();

describe('original Session input reply custody', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-n1-s3-reply-', initAuth: true, env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1',
        } });
        await getOrCreateServerIdentityId();
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each([
        { scenario: 'twice while running', encryptionMode: 'plain', nested: false },
        { scenario: 'source stopped', encryptionMode: 'plain', nested: false },
        { scenario: 'both stopped', encryptionMode: 'e2ee', nested: false },
        { scenario: 'ended starter', encryptionMode: 'plain', nested: true },
        { scenario: 'source exited', encryptionMode: 'plain', nested: false },
        { scenario: 'different key at choice', encryptionMode: 'e2ee', nested: false },
        { scenario: 'different key at delivery', encryptionMode: 'e2ee', nested: false },
        { scenario: 'readable successor', encryptionMode: 'e2ee', nested: false },
        { scenario: 'plain Account', encryptionMode: 'e2ee', nested: false },
        { scenario: 'shared Runner E2EE', encryptionMode: 'e2ee', nested: false },
        { scenario: 'shared Runner plain', encryptionMode: 'plain', nested: false },
        { scenario: 'scoped Runner plain', encryptionMode: 'plain', nested: false },
    ] as const)('returns a Run result through Home ($scenario)', async ({ scenario, encryptionMode, nested }) => {
        const { ExecutionRunHostBridge } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/ExecutionRunHostBridge');
        const { finishExecutionRun } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/finishExecutionRun');
        const { retainExecutionRunState, readPendingExecutionRunWorkerUpdates, readRetainedExecutionRunRecord,
            isExecutionRunTerminalDeliveredToParent } = await import('../../../../../../cli/src/daemon/executionRunRegistry');
        const cliConfiguration = await import('../../../../../../cli/src/configuration');
        const { encryptSessionPayload, openSessionStoredContent, sealSessionStoredContent } = await import('../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec');
        const keys = tweetnacl.box.keyPair();
        const sharedRunner = scenario === 'shared Runner E2EE' || scenario === 'shared Runner plain';
        const scopedRunner = scenario === 'scoped Runner plain';
        const twice = scenario === 'twice while running' || scenario === 'both stopped';
        const accountMode = scenario === 'plain Account' ? 'plain' : encryptionMode;
        const account = await db.account.create({ data: {
            encryptionMode: accountMode,
            ...createSignedAccountContentBinding(keys.publicKey),
        } });
        const outsider = await db.account.create({ data: { encryptionMode: accountMode } });
        const runner = scopedRunner ? await createMaterializedEphemeralRunnerFixture({ accountId: account.id }) : null;
        const [standardOriginMachine, successorMachine, foreignMachine] = await Promise.all([account.id, account.id, outsider.id].map(accountId =>
            db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId,
                metadata: accountMode === 'e2ee' ? 'encrypted-machine-metadata'
                    : encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                        homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                ...(accountMode === 'plain' ? { dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } : {}),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1 } })));
        const originMachine = runner ? await db.machine.update({ where: { id: runner.machineId }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } }) : standardOriginMachine;
        const envelope = (key: Uint8Array) => Buffer.from(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session', suite: 'legacy', dataKey: key, recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes,
        }));
        const makeSession = async (machine: typeof originMachine, mode: 'plain' | 'e2ee' = encryptionMode, existingSessionId?: string) => {
            const ctx = { encryptionKey: tweetnacl.randomBytes(32), encryptionVariant: 'dataKey' as const };
            const metadata = { machineId: machine.id, path: '/test' };
            const storedMetadata = mode === 'plain' ? JSON.stringify(metadata) : encryptSessionPayload({ ctx, payload: metadata });
            const session = existingSessionId
                ? await db.session.update({ where: { id: existingSessionId }, data: { encryptionMode: mode, metadata: storedMetadata } })
                : await db.session.create({ data: { accountId: machine.accountId, tag: randomUUID(), encryptionMode: mode, metadata: storedMetadata,
                // Run-step Sessions can retain their encrypted tuple after an Account switches mode.
                ...(scenario === 'plain Account' ? { originKind: 'run_step', originRunId: randomUUID() } : {}),
            } });
            if (mode === 'e2ee') {
                await db.sessionDataKeyEnvelope.create({ data: {
                    sessionId: session.id, recipientAccountId: machine.accountId, encryptedDataKey: envelope(ctx.encryptionKey),
                } });
                if (machine.accountId === account.id) {
                    await db.session.update({ where: { id: session.id }, data: {
                        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                        metadata: encryptSessionPayload({ ctx, payload: { v: SESSION_SHARED_METADATA_VERSION_V1 } }),
                        ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            material: { type: 'dataKey', machineKey: keys.secretKey },
                            ownerMetadata: { v: 1, workspace: { machineId: machine.id, path: '/test' }, ...nameSessionInOwnerMetadataV1(session.id, ctx.encryptionKey) },
                            randomBytes: tweetnacl.randomBytes,
                        })),
                    } });
                }
            }
            const binding = { accountId: machine.accountId, machineId: machine.id, sessionId: session.id };
            if (!existingSessionId) await db.accessKey.create({ data: { ...binding, data: 'fixture-key' } });
            const presence = createSessionPublisherPresence();
            const socket = {};
            const publisher = await presence.registerPublisher({ socket, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (publisher.status !== 'registered') throw new Error(JSON.stringify(publisher));
            return { session, publisherAuthority: { ...binding, committedFence: publisher.committedFence }, ctx,
                closePublisher: () => presence.closePublisher({ socket }) };
        };
        const [origin, successor, foreign] = await Promise.all([
            makeSession(originMachine, encryptionMode, runner?.sessionId),
            makeSession(sharedRunner ? originMachine : successorMachine, scenario === 'readable successor' ? 'plain' : encryptionMode),
            makeSession(foreignMachine),
        ]);
        const firstSuccessor = twice ? await makeSession(successorMachine) : null;
        const serveSuccessorKey = async (key: Uint8Array) => {
            await db.sessionDataKeyEnvelope.updateMany({
                where: { sessionId: successor.session.id, recipientAccountId: account.id }, data: { encryptedDataKey: envelope(key) },
            });
            await db.session.update({ where: { id: successor.session.id }, data: {
                metadata: encryptSessionPayload({ ctx: { ...successor.ctx, encryptionKey: key }, payload: { v: SESSION_SHARED_METADATA_VERSION_V1 } }),
            } });
        };
        const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const socketFor = async (machine: typeof originMachine, scoped = false) => {
            const credential = scoped && runner ? await auth.verifyToken(runner.token) : null;
            const principal = credential?.ephemeralSessionRunnerPrincipal;
            if (scoped && !principal) throw new Error('Missing verified scoped Runner credential');
            const machineToken = principal && runner ? runner.token : token;
            let installationId = machine.installationId;
            if (principal && runner && credential) {
                const authenticated = await admitMachineSocket({ accountId: account.id, credential, machineId: machine.id,
                    runner: principal, socketAuth: { installationId: runner.installationId, installationPublicKey: runner.installationPublicKey,
                        installationProof: runner.installationProof } });
                if (!authenticated.ok) throw new Error(JSON.stringify(authenticated));
                installationId = authenticated.installationId;
            }
            const socket = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped',
                machineId: machine.id, verifiedMachineInstallationId: installationId } }), { handshake: { auth: { token: machineToken } } });
            if (principal) registerSessionPendingEnqueueHandler(account.id, socket as never, 1, { runnerPrincipal: principal });
            else machineUpdateHandler(account.id, socket as never, {
                operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524288 } },
            });
            return (request: SessionPendingMachineAdmissionRequestV1) => new Promise<SessionInputEnqueueResultV1>((resolve, reject) => {
                Promise.resolve(getSocketHandler(socket, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1)(request, (response: { result: unknown }) =>
                    resolve(SessionInputEnqueueResultV1Schema.parse(response.result)))).catch(reject);
            });
        };
        const admit = await socketFor(originMachine, scopedRunner);
        const remoteAdmit = await socketFor(successorMachine);
        let home = cliConfiguration.configuration.happyHomeDir;
        const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
        const starter = { runId: randomUUID(), callId: randomUUID(), sidechainId: randomUUID(), sessionId: origin.session.id,
            depth: 0, intent: 'delegate', backendTarget, backendId: 'codex', instructions: 'Assess the proposed change.',
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
            notifyParentOnCompletion: false, launch: { launchOrigin: { kind: 'session', sessionId: origin.session.id } },
            admittedAccountId: account.id, status: 'running', startedAtMs: Date.now(),
        } as const;
        const run = { ...starter, runId: randomUUID(), callId: randomUUID(), sidechainId: randomUUID(), notifyParentOnCompletion: true,
            ...(nested ? { parentRunId: starter.runId, depth: 1 } : {}) };
        const answer = 'The migration tested successfully with the existing Account.';
        const observed: Array<{ request: SessionPendingEnqueueByMachineRequestV1; result: SessionInputEnqueueResultV1 }> = [];
        let online = true;
        const homeAdmission = async (raw: SessionPendingMachineAdmissionRequestV1) => {
            if (!online) throw new Error('Run host is offline');
            const request = SessionPendingMachineAdmissionRequestV1Schema.parse(raw);
            const result = await admit(request);
            if ('operation' in request) return result;
            observed.push({ request, result });
            if (observed.length === 1 && result.status === 'accepted') {
                online = false;
                return { status: 'outcomeUnknown' as const, localId: request.localId, code: 'session_input_outcome_unknown' };
            }
            return result;
        };
        const ownerCredentials = {
            token, encryption: encryptionMode === 'plain' ? null : { type: 'dataKey' as const, publicKey: keys.publicKey, machineKey: keys.secretKey },
            ...(scenario === 'plain Account' ? { accountE2eeCustody: 'historical' as const } : {}),
        };
        let machineAdmission = homeAdmission;
        const runnerRefusals: string[] = [];
        const bindRunner = async () => {
            const controlServer = await import('../../../../../../cli/src/daemon/controlServer');
            const { createInstalledProjectAgentDaemonFixture } = await import('../../../../../../cli/src/daemon/testkit/installedProjectAgentDaemonFixture');
            const { createRunnerAgentSessionRuntimeSource } = await import('../../../../../../cli/src/agent/runtime/session/process/runnerAgentSessionRuntimeSource');
            const { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } =
                await import('../../../../../../cli/src/daemon/agentRuntime/sessionBridgeAuthorization');
            const { AGENT_RUNTIME_DAEMON_SERVICES_PATH, AgentRuntimeDaemonServiceRequestV1Schema } =
                await import('../../../../../../cli/src/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol');
            const { hashProcessCommand, writeSessionMarker } = await import('../../../../../../cli/src/daemon/sessionRegistry');
            const processIdentity = await import('../../../../../../cli/src/daemon/processIdentity');
            const daemonHttp = await import('../../../../../../cli/src/daemon/controlHttp');
            let control: Parameters<typeof controlServer.startDaemonControlServer>[0] | null = null;
            const listener = vi.spyOn(controlServer, 'startDaemonControlServer').mockImplementation(async options => {
                control = options;
                return { port: 43129, stop: async () => {} };
            });
            onTestFinished(() => listener.mockRestore());
            let command = '';
            const processStartTimeMs = (await processIdentity.readProcessIdentityByPid(process.pid))?.processStartTimeMs;
            if (processStartTimeMs === undefined) throw new Error('Missing test process birth');
            const fixture = await createInstalledProjectAgentDaemonFixture(() => control, undefined, true, undefined, undefined, {
                ordinaryAccountSession: true, ordinaryAccountSessionId: origin.session.id,
                credentials: ownerCredentials, accountActionCredentials: ownerCredentials, externalActionAccountId: account.id,
                getApiMachineForSessions: () => ({
                    homeReadConnection: { read: () => ({ phase: 'online' }) },
                    enqueueSessionPendingByMachine: homeAdmission,
                    registerLocalServicesRoutes: () => {}, registerMachineAccessLossReceiver: () => () => {},
                }) as never,
                runnerIdentity: directory => {
                    command = `${process.execPath} ${join(directory, '.runner-snapshots', 'handover-runner', 'index.mjs')}`;
                    return { pid: process.pid, processStartTimeMs, processCommandHash: hashProcessCommand(command),
                        snapshotIdentity: 'snapshot:handover-runner' };
                },
            });
            const census = vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockResolvedValue({
                pid: process.pid, processStartTimeMs, command, executablePath: process.execPath,
            });
            onTestFinished(() => census.mockRestore());
            home = fixture.f.directory;
            const publicReleaseRing = cliConfiguration.configuration.publicReleaseRing;
            const happyHomeDir = fixture.f.directory;
            const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir, publicReleaseRing });
            await publishAgentRuntimeDaemonServiceAuthority({ happyHomeDir, publicReleaseRing, path, sessionId: origin.session.id,
                runner: fixture.runner, retainedAgent: fixture.retainedAgent, httpPort: 43129 });
            fixture.tracked.agentRuntimeDaemonServiceAuthorityFilePath = path;
            await writeSessionMarker({ trackingKey: fixture.tracked.trackingKey, pid: fixture.runner.pid, happySessionId: origin.session.id,
                startedBy: 'daemon', processStartTimeMs: fixture.runner.processStartTimeMs, processCommandHash: fixture.runner.processCommandHash,
                agentRuntimeDaemonServiceAuthorityFilePath: path });
            const readDaemon = daemonHttp.readDaemonControlHttpResponse;
            const transport = vi.spyOn(daemonHttp, 'readDaemonControlHttpResponse').mockImplementation(async input => {
                if (input.path !== AGENT_RUNTIME_DAEMON_SERVICES_PATH) return readDaemon(input);
                const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(input.body);
                expect(request.context.sessionId).toBe(origin.session.id);
                const response = await fixture.dispatch(request.operation, request.context.executionRunSnapshotId, input.signal);
                return { ok: true, status: 200, body: JSON.stringify(response) };
            });
            onTestFinished(() => transport.mockRestore());
            const runtime = await createRunnerAgentSessionRuntimeSource({ happyHomeDir, publicReleaseRing,
                authorityFilePath: path, expectedSessionId: origin.session.id });
            const admitFromRunner = runtime?.daemonTurnContributionsBridge?.admitSessionInput;
            if (!admitFromRunner) throw new Error('Missing admitted Runner source');
            onTestFinished(() => runtime?.retire?.());
            machineAdmission = async request => {
                const result = await admitFromRunner({ request });
                if (result.status === 'rejected' || result.status === 'outcomeUnknown') runnerRefusals.push(result.code);
                return result;
            };
        }
        const originStopped = scenario === 'source stopped' || scenario === 'both stopped' || scenario === 'ended starter';
        const bridge = () => new ExecutionRunHostBridge({
            parentProvider: 'codex', cwd: home, happyHomeDir: home, machineId: originMachine.id, runtimeAccountId: account.id,
            sendAcp: async () => {},
            sessionInteractionHost: {
                machineId: originMachine.id,
                readOwnerAccountCredentials: async () => ownerCredentials,
                permissionHandler: { handleToolCall: async () => { throw new Error('Returning a Run never grants tool permission'); } },
                session: {
                    sessionId: origin.session.id, getMetadataSnapshot: () => null, updateMetadata() {}, updateAgentState() {},
                    enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: false }),
                    getServerBinding: () => ({ serverId: 'handover-test', serverUrl: 'http://handover.test' }),
                    // Stopping the Session does not stop the nested Run that started the helper.
                    readWhetherPersonStoppedSinceInput: async (_signal, scope) => originStopped && !scope?.sidechainId,
                    getStoredContentEncryptionContext: () => encryptionMode === 'e2ee'
                        ? { mode: 'e2ee', ctx: origin.ctx } : { mode: 'plain', ctx: null },
                    getMachineAdmissionTransport: () => request => machineAdmission(SessionPendingMachineAdmissionRequestV1Schema.parse(request)),
                },
            },
        });
        await withAuthenticatedTestApp(app => {
            registerSessionListingRoutes(app);
            registerSessionMessageRoutes(app);
            registerAccountEncryptionRoutes(app);
            machinesRoutes(app);
            sessionPendingRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const readHome = async (url: string, config?: Parameters<typeof axios.get>[1]) => {
                const requestUrl = new URL(url);
                for (const [key, value] of Object.entries(config?.params ?? {})) requestUrl.searchParams.set(key, String(value));
                const version = axios.AxiosHeaders.from(config?.headers).get(ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER);
                const response = await app.inject({ method: 'GET', url: requestUrl.pathname + requestUrl.search,
                    headers: { ...headers, ...(typeof version === 'string' ? { [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: version } : {}) } });
                const result = { status: response.statusCode, data: response.json() };
                if (!(config?.validateStatus?.(response.statusCode) ?? response.statusCode < 400)) {
                    throw new axios.AxiosError('Home refused the read', undefined, undefined, undefined,
                        result as ConstructorParameters<typeof axios.AxiosError>[4]);
                }
                return result;
            };
            const http = vi.spyOn(axios, 'get').mockImplementation(readHome);
            onTestFinished(() => http.mockRestore());
            if (sharedRunner || scopedRunner) {
                await bindRunner();
                http.mockImplementation(readHome);
            }
            await retainExecutionRunState(run);
            const first = bridge();
            onTestFinished(() => first.dispose());
            // Provider startup is outside this test. Use the same Run in active host and retained custody.
            const running = Reflect.get(first, 'runs') as Map<string, typeof run>;
            running.set(run.runId, run);
            const agentRequester = materializeActionRequestAttributionV1({ requestRef: 'handover-agent-request',
                requester: { serverId: 'handover-test', accountId: account.id },
                persona: { serverId: 'handover-test', sessionId: origin.session.id }, origin: null });
            const choose = (host: InstanceType<typeof ExecutionRunHostBridge>, recipientSessionId: string, expectedRecipientSessionId = origin.session.id) =>
                host.applyAction(run.runId, { actionId: 'execution.run.handover', input: { recipientSessionId, expectedRecipientSessionId } },
                    { requestedBy: nested ? agentRequester : 'account_owner' });
            expect(await choose(first, foreign.session.id)).toMatchObject({ ok: false, errorCode: 'run_access_denied' });
            if (scenario === 'different key at choice') await serveSuccessorKey(tweetnacl.randomBytes(32));
            if (scenario === 'different key at choice' || scenario === 'readable successor') {
                expect(await choose(first, successor.session.id)).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
                expect((await readRetainedExecutionRunRecord(run.runId))?.resultRecipientSessionId).toBeUndefined();
                expect(observed).toEqual([]);
                running.delete(run.runId);
                return;
            }
            if (firstSuccessor) {
                expect(await choose(first, firstSuccessor.session.id)).toMatchObject({ ok: true });
                if (scenario === 'twice while running') {
                    expect(await choose(first, origin.session.id, firstSuccessor.session.id)).toMatchObject({ ok: true });
                    expect((await readRetainedExecutionRunRecord(run.runId))?.resultRecipientSessionId).toBeUndefined();
                    expect(await choose(first, firstSuccessor.session.id)).toMatchObject({ ok: true });
                }
            }
            if (!nested) {
                const expected = firstSuccessor?.session.id ?? origin.session.id;
                const selections = await Promise.all([choose(first, successor.session.id, expected), choose(first, successor.session.id, expected)]);
                expect(selections.filter(result => result.ok), JSON.stringify(selections)).toHaveLength(1);
                expect(selections.find(result => !result.ok)).toMatchObject({ errorCode: 'currentness_conflict' });
            }
            if (firstSuccessor) {
                expect(await firstSuccessor.closePublisher()).toMatchObject({ status: 'closed' });
                expect(await db.session.findUnique({ where: { id: firstSuccessor.session.id } })).toMatchObject({ active: false });
            }
            // The test replaces the host at the checkpoint with the same Run, without an explicit Stop.
            running.delete(run.runId);
            if (!sharedRunner && !scopedRunner) await first.dispose();
            expect(await readRetainedExecutionRunRecord(run.runId)).toMatchObject({
                ...(!nested && { resultRecipientSessionId: successor.session.id }), state: { status: 'running' },
            });
            const finish = async (resultRun: typeof run, output: string) => await finishExecutionRun({
                runId: resultRun.runId, runs: new Map([[resultRun.runId, resultRun]]), next: { status: 'succeeded', finishedAtMs: Date.now() },
                toolResult: { output }, controllers: new Map(), budgetRegistry: null, parentProvider: 'codex',
                sendAcp: async () => {}, enqueueMarkerWrite: async (_runId, write) => { await write(); }, terminalMarkerWritePromises: new Map(),
            });
            if (nested) await finish(starter, 'The starter ended before its helper.');
            await finish(run, answer);
            const reopened = sharedRunner || scopedRunner ? first : bridge();
            onTestFinished(() => reopened.dispose());
            const { logger } = await import('../../../../../../cli/src/ui/logger');
            const warnings = vi.spyOn(logger, 'warn');
            onTestFinished(() => warnings.mockRestore());
            const input = { signal: new AbortController().signal };
            if (nested) expect(await choose(reopened, successor.session.id)).toMatchObject({ ok: true });
            const { listExecutionRuns } = await import('../../../../../../cli/src/session/services/executionRuns');
            const readRuns = () => listExecutionRuns({
                token, sessionId: origin.session.id, requesterAccountId: account.id, request: {}, skipLiveRpc: true,
                ...(encryptionMode === 'e2ee' ? { mode: 'e2ee' as const, ctx: origin.ctx } : { mode: 'plain' as const, ctx: null }),
            });
            const work = await readRuns();
            expect(work).toMatchObject({ ok: true, data: { runs: expect.arrayContaining([
                expect.objectContaining({ runId: run.runId, resultRecipientSessionId: successor.session.id, resultOutstanding: true }),
            ]) } });
            if (scenario === 'different key at delivery') {
                await serveSuccessorKey(tweetnacl.randomBytes(32));
                expect(await reopened.prepareWorkerUpdates(origin.session.id, input)).toEqual([]);
                expect(observed).toEqual([]);
                expect((await readPendingExecutionRunWorkerUpdates()).filter(item => item.sessionId === origin.session.id)).toHaveLength(1);
                await serveSuccessorKey(successor.ctx.encryptionKey);
            }
            if (scenario === 'source exited') {
                const { createOnChildExited } = await import('../../../../../../cli/src/daemon/sessions/onChildExited');
                const { legacyPidSessionTrackingKey } = await import('../../../../../../cli/src/daemon/sessions/sessionTrackingKey');
                // The finished report is still local when the source host exits normally.
                expect(await db.sessionPendingMessage.count({ where: { sessionId: successor.session.id } })).toBe(0);
                const pid = 141;
                const trackingKey = legacyPidSessionTrackingKey(pid);
                const restart = vi.fn(async () => {
                    // Process launch is the boundary. The fresh host takes its real recovery/intake path.
                    expect(await reopened.prepareWorkerUpdates(origin.session.id, input)).toEqual([]);
                    expect(await reopened.takeWorkerUpdate(origin.session.id, input.signal)).toBeNull();
                });
                const onChildExited = createOnChildExited({
                    trackedSessionsByKey: new Map([[trackingKey, { trackingKey, pid, startedBy: 'daemon', happySessionId: origin.session.id }]]),
                    spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
                    getApiMachineForSessions: () => ({
                        enqueueDaemonTerminalExactTurnEnd: async () => undefined,
                        captureMachineSessionTerminal: async sessionId => ({ v: 1, status: 'already_inactive', sessionId }),
                        finalizeMachineSessionTerminal: async () => { throw new Error('Already inactive'); },
                    }),
                    onUnexpectedExit: restart,
                    removeSessionMarkerFn: async () => undefined,
                });
                await onChildExited(pid, { reason: 'process-exited', code: 0, signal: null });
                expect(restart).toHaveBeenCalledOnce();
            } else {
                expect(await reopened.prepareWorkerUpdates(origin.session.id, input)).toEqual([]);
            }
            expect(observed.map(item => item.result.status), JSON.stringify(runnerRefusals)).toEqual(['accepted']);
            expect(warnings).toHaveBeenCalledWith('[EXECUTION RUN] Could not return result to the successor Session',
                { runId: run.runId, code: 'session_input_outcome_unknown' });
            const request = observed[0]!.request;
            const pendingFromOrigin = async () => (await readPendingExecutionRunWorkerUpdates()).filter(item => item.sessionId === origin.session.id);
            expect(await pendingFromOrigin()).toHaveLength(1);
            expect(online).toBe(false);
            const pending = await readRuns();
            expect(pending).toMatchObject({ ok: true, data: { runs: expect.arrayContaining([
                expect.objectContaining({ runId: run.runId, resultOutstanding: true }),
            ]) } });
            expect(pending.ok && pending.data.runs.find(item => item.runId === run.runId)).not.toHaveProperty('resultReturnedAt');

            expect(await remoteAdmit(request)).toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });
            const { requestEqualityEvidenceV1: _e2eeEvidence, ...withoutEvidence } = request;
            expect(await admit({ ...withoutEvidence, content: encryptionMode === 'e2ee'
                ? { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'wrong mode for the Session' } } }
                : { t: 'encrypted', c: 'opaque' } }))
                .toMatchObject({ status: 'rejected', code: 'session_input_encryption_mode_mismatch' });
            expect(request.startedWorkReturn?.kind).toBe('execution_run_handover');
            if (request.startedWorkReturn?.kind !== 'execution_run_handover') throw new Error('Missing Run handover receipt');
            expect(await isExecutionRunTerminalDeliveredToParent({
                sessionId: origin.session.id, runId: run.runId, terminalEventId: request.startedWorkReturn.terminalEventId,
            })).toBe(true);
            expect(await admit({ ...request, startedWorkReturn: { ...request.startedWorkReturn, terminalEventId: 'different-end' } }))
                .toMatchObject({ status: 'rejected', code: 'session_input_invalid' });
            expect(await admit({ ...request, targetMachineId: foreignMachine.id, sessionId: foreign.session.id,
                startedWorkReturn: { ...request.startedWorkReturn, sessionId: foreign.session.id } }))
                .toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });

            expect(await db.sessionPendingMessage.count({ where: { sessionId: origin.session.id } })).toBe(0);
            if (firstSuccessor) {
                expect(await db.sessionPendingMessage.count({ where: { sessionId: firstSuccessor.session.id } })).toBe(0);
            }
            expect(await db.sessionPendingMessage.count({ where: { sessionId: successor.session.id } })).toBe(1);
            const retained = await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                sessionId_localId: { sessionId: successor.session.id, localId: request.localId },
            } });
            expect(retained.content).toMatchObject({ t: encryptionMode === 'e2ee' ? 'encrypted' : 'plain' });
            if (encryptionMode === 'e2ee') expect(JSON.stringify(retained.content)).not.toContain(answer);
            const delivery = { actorUserId: account.id, sessionId: successor.session.id, publisherAuthority: successor.publisherAuthority };
            expect(await materializeNextPendingMessage({ ...delivery, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready',
                foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true, message: { localId: request.localId } });
            const content = openSessionStoredContent({ content: retained.content, mode: encryptionMode, ctx: successor.ctx }) as {
                content: { text: string }; meta: Record<string, unknown>;
            };
            expect(content.content.text).toContain(answer);
            const inputRequest = readSessionInputRequestV1(content.meta);
            expect(inputRequest?.returnedAnswer).toMatchObject({ senderSessionId: origin.session.id,
                meantFor: { kind: 'execution_run', sessionId: origin.session.id, runId: run.runId } });
            if (!inputRequest) throw new Error('Missing protected input request');
            const authority = settleSessionInputRequestV1({ request: inputRequest, currentSessionPermissionCeiling: 'safe-yolo',
                inputAdmissionReceipt: retained.inputAdmissionReceipt });
            expect(authority).toMatchObject({ permission: { admittedPermissionCeiling: 'safe-yolo' } });
            const settled = { ...content, meta: { ...withSessionInputAuthorityV1(content.meta, authority),
                [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request: inputRequest, requestedProvenance: null,
                    inputAdmissionReceipt: retained.inputAdmissionReceipt }) } };
            expect(await settlePendingInputAdmission({ ...delivery, localId: request.localId,
                decision: { kind: 'admit', finalContent: sealSessionStoredContent({ mode: encryptionMode, ctx: successor.ctx, payload: settled }),
                    validation: { returnedAnswer: inputRequest.returnedAnswer } } }))
                .toMatchObject({ ok: true, result: { status: 'accepted', localId: request.localId } });
            if (scenario === 'both stopped') {
                const { decodeStoredSessionMessage } = await import('@/storage/sessionMessageContent');
                const { UserMessageSchema } = await import('../../../../../../cli/src/api/types');
                const { registerPermissionModeMessageQueueBinding } = await import('../../../../../../cli/src/agent/runtime/permissions/bindModeQueue');
                const { MessageQueue2 } = await import('../../../../../../cli/src/utils/MessageQueue2');
                const { appendNextTurnContextToQueuedPrompt, combinePermissionModeQueuedPrompts, isNextTurnContextQueuedPrompt } =
                    await import('../../../../../../cli/src/agent/runtime/permissions/queuedPrompt');
                type Prompt = import('../../../../../../cli/src/agent/runtime/permissions/queuedPrompt').PermissionModeQueuedPrompt;
                type Mode = import('../../../../../../cli/src/agent/runtime/permissions/queuedPrompt').PermissionModeQueuedPromptMode;
                const queue = new MessageQueue2<Mode, Prompt>(queuedMode => queuedMode.permissionMode, {
                    isContextOnly: isNextTurnContextQueuedPrompt, withContext: appendNextTurnContextToQueuedPrompt,
                    batcher: combinePermissionModeQueuedPrompts,
                });
                let receive!: Parameters<Parameters<typeof registerPermissionModeMessageQueueBinding>[0]['session']['onUserMessage']>[0];
                registerPermissionModeMessageQueueBinding({
                    session: { sessionId: successor.session.id, onUserMessage(handler) { receive = handler; }, updateMetadata() {} },
                    queue, getCurrentPermissionMode: () => 'safe-yolo', setCurrentPermissionMode() {}, holdReturnedAnswer: () => true,
                });
                const persisted = decodeStoredSessionMessage(await db.sessionMessage.findUniqueOrThrow({ where: {
                    sessionId_localId: { sessionId: successor.session.id, localId: request.localId },
                } }));
                const admitted = openSessionStoredContent({ content: persisted.content, mode: encryptionMode, ctx: successor.ctx });
                receive({ ...UserMessageSchema.parse({ ...(admitted as object), localId: request.localId,
                    inputAdmissionReceipt: persisted.inputAdmissionReceipt }), pendingRequestedAction: retained.requestedAction });
                expect(queue.size()).toBe(0);
                const personMessage = 'Please summarize the migration.';
                receive({ role: 'user', localId: randomUUID(), content: { type: 'text', text: personMessage } });
                expect(queue.size()).toBe(1);
                expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({
                    mode: { permissionMode: 'safe-yolo' },
                    message: { text: personMessage, returnedAnswerContext: [{ text: expect.stringContaining(answer) }] },
                });
            }
            if (scenario === 'source stopped') {
                const { readSessionWorkTimeline } = await import('./readSessionWorkTimeline');
                const timeline = await readSessionWorkTimeline({
                    accountId: account.id, authentication, leadId: successor.session.id, limit: 50,
                });
                expect(timeline).toMatchObject({ status: 200, body: { exchanges: [], personInputs: [] } });
            }
            online = true;
            if (sharedRunner || scopedRunner) {
                const { startedWorkReturn: _handover, ...ordinaryInput } = request;
                expect(await machineAdmission(ordinaryInput)).toEqual({ status: 'rejected', code: 'session_input_source_authority_mismatch' });
                expect(await machineAdmission({ ...request, startedWorkReturn: { ...request.startedWorkReturn, sourceSessionId: foreign.session.id } }))
                    .toEqual({ status: 'rejected', code: 'session_input_source_authority_mismatch' });
                expect(await machineAdmission({ v: 1, operation: 'check_run_handover_return', sessionId: request.sessionId,
                    localId: request.localId, startedWorkReturn: request.startedWorkReturn }))
                    .toEqual({ status: 'alreadyAccepted', localId: request.localId });
            }
            // The scoped Runner fixture exposes the successor through Account Session detail.
            const rejectedRecipient = scopedRunner ? successor.session.id : origin.session.id;
            expect(await choose(reopened, rejectedRecipient, successor.session.id)).toMatchObject({ ok: false, errorCode: 'ineligible_state' });
            expect(await reopened.prepareWorkerUpdates(origin.session.id, input)).toEqual([]);
            expect(observed.map(item => item.result.status)).toEqual(['accepted', 'alreadyAccepted']);
            expect(await pendingFromOrigin()).toEqual([]);
            const accepted = await readRuns();
            expect(accepted).toMatchObject({ ok: true, data: { runs: expect.arrayContaining([
                expect.objectContaining({ runId: run.runId, resultRecipientSessionId: successor.session.id,
                    resultOutstanding: false, resultReturnedAt: expect.any(Number) }),
            ]) } });
            expect(await reopened.prepareWorkerUpdates(origin.session.id, input)).toEqual([]);
            expect(await readRuns()).toEqual(accepted);
            expect(await choose(reopened, rejectedRecipient, successor.session.id)).toMatchObject({ ok: false, errorCode: 'ineligible_state' });
        });
    }, 120_000);

    it.each(['queued', 'retired before dispatch'] as const)('keeps the typed runtime configuration cause with the retryable Pending input (%s)', async (state) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const request = { actorUserId: account.id, sessionId: session.id, localId: 'native-config-refusal', authentication };
        expect(await enqueuePendingMessage({ ...request, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Read README.md' } } },
            requestedAction: { v: 1, kind: 'send_now' }, reply: { mode: 'wait' } })).toMatchObject({ ok: true });
        const runtimeIssue = {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
            code: 'kilo_launch_permission_intent_unverified', occurredAt: 2,
        } as const;
        await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
            const url = `/v2/sessions/${session.id}/pending`;
            const headers = { 'x-test-user-id': account.id };
            const postBlock = (payload: Record<string, unknown>) => app.inject({
                method: 'POST', url: `${url}/${request.localId}/delivery/block`, headers, payload,
            });
            const failure = { reason: state === 'retired before dispatch' ? BLOCK_UNDISPATCHED_PENDING_RUNTIME_CONFIG : 'runtime_config_blocked',
                runtimeIssueV1: { ...runtimeIssue, sanitizedPreview: 'Private native diagnostic' } };
            if (state === 'retired before dispatch') {
                const where = { sessionId_localId: { sessionId: session.id, localId: request.localId } };
                await db.sessionPendingMessage.update({ where, data: { deliveryState: 'delivering', providerAction: 'send' } });
                expect((await postBlock(failure)).statusCode).toBe(409);
                expect((await postBlock({ reason: 'host_retired_before_dispatch' })).statusCode).toBe(200);
            }
            const blocked = await postBlock(failure);
            expect(blocked.statusCode).toBe(200);
            const pending = await app.inject({ method: 'GET', url, headers });
            expect(pending.statusCode).toBe(200);
            expect(pending.json().pending[0].deliveryStatus).toEqual({ status: 'blocked', reason: 'runtime_config_blocked', runtimeIssueV1: runtimeIssue });
        });
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: request.localId } } });
        expect(row.replyProgress).toMatchObject({ mode: 'wait', disposition: 'observing' });
        expect(row.replyProgress).not.toHaveProperty('outcome');
    });

    it('reads the existing exact recovery refusal without accepting input or exposing a foreign Session', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const localId = 'unavailable-run-recovery';
        const pending = await db.sessionPendingMessage.create({ data: { sessionId: session.id, localId, position: 1,
            targetExecutionRunId: 'unavailable-run', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Recover' } } },
            requestedAction: { v: 2, kind: 'recover_execution_run' }, status: 'queued', deliveryState: 'blocked',
            deliveryBlockedReason: 'session_input_target_unavailable', providerAction: null } });
        await withAuthenticatedTestApp(app => registerSessionMessageRoutes(app), async app => {
            const read = (accountId: string) => app.inject({ method: 'GET',
                url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}`, headers: { 'x-test-user-id': accountId } });
            const result = await read(account.id);
            expect(result.statusCode).toBe(404);
            expect(result.json()).toEqual({ error: 'Message not found', inputDisposition: { localId,
                result: { status: 'rejected', code: 'session_input_target_unavailable' } } });
            expect((await read(foreign.id)).json()).not.toHaveProperty('inputDisposition');
            // Neither queued recovery nor an ordinary blocked input proves this refusal.
            await db.sessionPendingMessage.update({ where: { id: pending.id }, data: { deliveryState: null, deliveryBlockedReason: null } });
            expect((await read(account.id)).json()).not.toHaveProperty('inputDisposition');
            await db.sessionPendingMessage.update({ where: { id: pending.id }, data: { deliveryState: 'blocked',
                deliveryBlockedReason: 'session_input_target_unavailable', requestedAction: { v: 1, kind: 'enqueue' } } });
            expect((await read(account.id)).json()).not.toHaveProperty('inputDisposition');
        });
        expect(await db.sessionMessage.count({ where: { sessionId: session.id, localId } })).toBe(0);
        expect(await db.sessionPendingMessage.findUnique({ where: { id: pending.id } })).not.toBeNull();
    });

    it('reads the exact external input native-start witness and canonical waiting state without C2 counting', async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, localId: 'external-input', messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'External work' } } },
            acceptedTurnId: 'external-turn', acceptedTurnKind: 'newTurn', autonomousExchangeCause: 'person',
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } } });
        const begin = await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: {
            v: 1, sessionId: session.id, mutationId: 'external-begin', action: 'begin', turnId: 'external-turn',
            startingInputId: 'external-input', initiator: 'user', workDepth: 0, observedAt: 10,
        } });
        expect(begin).toMatchObject({ ok: true, didApply: true });
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: {
            v: 1, sessionId: session.id, mutationId: 'external-wait', action: 'wait', turnId: 'external-turn', observedAt: 20,
        } })).toMatchObject({ ok: true, didApply: true });
        await withAuthenticatedTestApp(app => registerSessionMessageRoutes(app), async app => {
            const result = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/messages/by-local-id/external-input`,
                headers: { 'x-test-user-id': account.id } });
            expect(result.statusCode).toBe(200);
            expect(result.json()).toMatchObject({ message: { localId: 'external-input', acceptedTurnId: 'external-turn',
                turnStartWitnessId: 'external-turn', turn: { turnId: 'external-turn', status: 'waiting', initiator: 'user' } } });
        });
        expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: 'external-input' } } }))
            .toMatchObject({ acceptedTurnCounted: false, autonomousExchangeState: null, autonomousExchangeRootSessionId: null, autonomousExchangeRootLocalId: null });
    });

    it('reads the exact Direct input Turn after erasing the encrypted input body', async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'e2ee', metadata: '{}', currentStorageState: 'machine_only' } });
        const localId = 'retired-direct-input';
        const turnId = 'direct-turn';
        await db.sessionPendingMessage.create({ data: { sessionId: session.id, localId, messageRole: 'user',
            authorAccountId: account.id, content: { t: 'encrypted', c: '' }, requestedAction: { v: 1, kind: 'enqueue' },
            status: 'discarded', position: 0, turnStartWitnessId: turnId } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId, status: 'completed',
            startedAt: 10, updatedAt: 20, terminalAt: 20, initiator: 'user' } });

        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const response = await app.inject({ method: 'GET', headers: { 'x-test-user-id': account.id },
                url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}?include=retainedInput` });
            expect(response.statusCode).toBe(200);
            expect(response.json().message).toMatchObject({ localId, turn: { turnId, status: 'completed' } });
            expect(response.json().message).not.toHaveProperty('content');
        });
    });

    it('shares a settled Run return without exposing the native admission marker', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', seq: 3 } });
        const localId = 'returned-run';
        const turnId = 'turn-after-return';
        const sidechainId = 'starter-history';
        const marker = { kind: 'execution_run', sessionId: session.id, runId: 'child-run', localId } as const;
        const shared = { v: 1, issuer: 'authenticatedMachine' } as const;
        const receipt = { ...shared, startedWorkReturn: marker };
        const authority = settleSessionInputRequestV1({
            request: { v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {},
                returnedAnswer: { outcome: 'answer', delivery: 'wake', startedWork: marker } },
            currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt,
        });
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Child finished' },
            meta: withSessionInputAuthorityV1({}, authority) } };
        const message = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, localId, messageRole: 'user',
            sidechainId, targetExecutionRunId: 'starter-run', content, inputAdmissionReceipt: receipt,
            acceptedTurnId: turnId, acceptedTurnKind: 'newTurn' } });
        const witness = { turnId, inputIds: [localId] };
        await db.sessionMessage.createMany({ data: [
            { sessionId: session.id, seq: 2, sidechainId, messageRole: 'agent', content: { t: 'plain', v: {
                role: 'agent', content: { type: 'acp', data: { type: 'message', message: 'The starter read the result', sidechainId } },
                meta: { runtimeEventKind: 'transcript-message-committed', happierExecutionRunInputTurnV1: { ...witness, state: 'active' } },
            } } },
            { sessionId: session.id, seq: 3, sidechainId, messageRole: 'event', content: { t: 'plain', v: {
                role: 'agent', content: { type: 'acp', data: { type: 'task_complete', sidechainId } },
                meta: { happierExecutionRunInputTurnV1: { ...witness, state: 'completed' } },
            } } },
        ] });

        const materialized = { ...message, localId, messageRole: 'user' as const, inputAdmissionReceipt: receipt };
        expect.soft(buildNewMessageUpdate(materialized, session.id, 1, 'update').body.message.inputAdmissionReceipt).toEqual(shared);
        expect.soft(serializePendingMaterializedMessage(materialized).inputAdmissionReceipt).toEqual(shared);
        expect(serializePendingMaterializedMessage(materialized, { nativeAdmission: true }).inputAdmissionReceipt).toEqual(receipt);

        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const readPage = async ({ afterSeq, limit }: { afterSeq: number; limit: number }) => {
                const page = await app.inject({ method: 'GET', headers,
                    url: `/v1/sessions/${session.id}/messages?scope=sidechain&sidechainId=${sidechainId}&afterSeq=${afterSeq}&limit=${limit}` });
                expect(page.statusCode).toBe(200);
                return page.json().messages;
            };
            const page = await readPage({ afterSeq: 0, limit: 10 });
            expect.soft(page.find((row: { localId?: string }) => row.localId === localId)?.inputAdmissionReceipt).toEqual(shared);
            const response = await app.inject({ method: 'GET', headers, url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}` });
            expect(response.statusCode).toBe(200);
            const found = parseTranscriptLookupMessageFromUnknown(response.json().message);
            if (!found) throw new Error('Expected the committed return');
            expect.soft(found.inputAdmissionReceipt).toEqual(shared);
            const result = await readSessionInputResult({ localId }, {
                resolveSession: async () => ({ ok: true, address: { serverId: 'home', sessionId: session.id }, transcript: {
                    openContent: entry => entry.t === 'plain' ? entry.v : null,
                    readPage,
                } }),
                readOriginal: async () => ({ type: 'found', message: found }),
                readReply: async () => { throw new Error('Unexpected discussion reply read'); },
            });
            expect.soft(result).toMatchObject({ ok: true, result: { kind: 'final_text', text: 'The starter read the result' } });
        });
        expect.soft(() => assertSessionInputAdmissionReceiptForAuthorityV1({ authority, inputAdmissionReceipt: shared })).not.toThrow();
        expect(() => assertSessionInputAdmissionReceiptForAuthorityV1({ authority,
            inputAdmissionReceipt: { ...receipt, startedWorkReturn: { ...marker, runId: 'other-child' } },
        })).toThrow(/does not match the authenticated occurrence/);
        const { returnedAnswer: _returnedAnswer, ...withoutClaim } = authority;
        expect(() => assertSessionInputAdmissionReceiptForAuthorityV1({ authority: withoutClaim, inputAdmissionReceipt: receipt }))
            .toThrow(/does not match the authenticated occurrence/);
    });

    it('joins a committed steer to the exact completed incumbent even after its final assistant row', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: '{}', seq: 4 } });
        const turnId = 'incumbent-turn';
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Steer this turn' } } };
        const turn = await db.sessionTurn.create({ data: { sessionId: session.id, turnId, status: 'completed',
            startedAt: 10n, terminalAt: 20n, updatedAt: 20n,
            transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 }) } });
        const answer = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 2, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'ohmypi',
                data: { type: 'text', text: 'Steer applied' } } } } } });
        const awaitingReply = { replyDisposition: 'observing', replyProgress: { v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: turnId } };
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 3, localId: 'steer-input', messageRole: 'user',
            content, acceptedTurnId: turnId, acceptedTurnKind: 'steer', ...awaitingReply } });
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 4, localId: 'follow-up-input', messageRole: 'user',
            content, acceptedTurnId: turnId, acceptedTurnKind: 'followUp', ...awaitingReply } });
        await inTx(tx => projectSessionInputRepliesFromTurnInTx(tx, turn, 'steer-input'));
        await inTx(tx => projectSessionInputRepliesFromTurnInTx(tx, turn, 'follow-up-input'));

        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const read = (localId: string, accountId = account.id) => app.inject({ method: 'GET',
                url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}`, headers: { 'x-test-user-id': accountId } });
            const steer = await read('steer-input');
            expect(steer.statusCode).toBe(200);
            expect(steer.json()).toMatchObject({ message: { localId: 'steer-input', acceptedTurnId: turnId,
                turn: { turnId, status: 'completed', transcriptAnchors: { finalAssistantMessageSeq: 2 } } } });
            expect.soft(steer.json().message).not.toHaveProperty('turnStartWitnessId');
            const result = await readSessionInputResult({ localId: 'steer-input' }, {
                resolveSession: async () => ({ ok: true, address: { serverId: 'home', sessionId: session.id }, transcript: {
                    openContent: entry => entry.t === 'plain' ? entry.v : null,
                    readPage: async ({ afterSeq, limit }) => {
                        const page = await app.inject({ method: 'GET', headers,
                            url: `/v1/sessions/${session.id}/messages?afterSeq=${afterSeq}&limit=${limit}` });
                        expect(page.statusCode).toBe(200);
                        return page.json().messages;
                    },
                } }),
                readOriginal: async (_sessionId, localId) => {
                    const response = await read(localId);
                    const message = parseTranscriptLookupMessageFromUnknown(response.json().message);
                    if (!message) throw new Error('Expected the committed original');
                    return { type: 'found', message };
                },
                readReply: async () => { throw new Error('Unexpected discussion reply read'); },
            });
            expect(SessionInputResultGetResultV1Schema.parse(result)).toEqual({
                ok: true, sessionId: session.id, localId: 'steer-input', acceptedTurnId: turnId, turnStatus: 'completed',
                result: { kind: 'final_text', text: 'Steer applied',
                    messageRef: { kind: 'session', session: { serverId: 'home', sessionId: session.id }, messageId: answer.id } },
            });
            const followUp = await read('follow-up-input');
            expect(followUp.statusCode).toBe(200);
            expect(followUp.json().message).not.toHaveProperty('turn');
            expect((await read('steer-input', foreign.id)).statusCode).toBe(404);

            const readReply = (localId: string) => app.inject({ method: 'GET', headers,
                url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}/reply` });
            const steerReply = await readReply('steer-input');
            expect(steerReply.statusCode).toBe(200);
            expect(steerReply.json()).toMatchObject({ status: 'available', progress: { acceptedTurnId: turnId,
                outcome: { kind: 'answer', result: { sessionId: session.id, messageId: answer.id } } } });
            const followUpReply = await readReply('follow-up-input');
            expect(followUpReply.statusCode).toBe(200);
            expect(followUpReply.json()).toMatchObject({ status: 'available', progress: { disposition: 'observing' } });
            expect(followUpReply.json().progress).not.toHaveProperty('outcome');
        });
    });

    it('reads one exact demand batch without substituting an unrelated original or disclosing a foreign Session', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const makeSession = (accountId: string) => db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const target = await makeSession(account.id);
        const hidden = await makeSession(foreign.id);
        for (const session of [target, hidden]) await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1,
            localId: 'original', messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Question' } } },
            replyProgress: { v: 1, mode: 'wait', disposition: 'inline', outcome: { kind: 'pass' } } } });
        await withAuthenticatedTestApp(app => registerSessionMessageRoutes(app), async app => {
            const response = await app.inject({ method: 'POST', url: '/v2/sessions/messages/replies/read-batch',
                headers: { 'x-test-user-id': account.id }, payload: { requests: [
                    { sessionId: target.id, localId: 'original' }, { sessionId: target.id, localId: 'not-admitted' },
                    { sessionId: hidden.id, localId: 'original' },
                ] } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ results: [
                { sessionId: target.id, localId: 'original', reply: { status: 'available', progress: { outcome: { kind: 'pass' } } } },
                { sessionId: target.id, localId: 'not-admitted', reply: { status: 'unavailable' } },
                { sessionId: hidden.id, localId: 'original', reply: { status: 'unavailable' } },
            ] });
            const restricted = await app.inject({ method: 'POST', url: '/v2/sessions/messages/replies/read-batch',
                headers: { 'x-test-user-id': account.id, 'x-test-auth-token-kind': 'api_token' },
                payload: { requests: [{ sessionId: target.id, localId: 'original' }] } });
            expect(restricted.statusCode).toBe(403);
        });
    });

    it('acquires a thousand demanded reply originals as sets across Sessions', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessions = await Promise.all(Array.from({ length: 3 }, () => db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } })));
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionMessage.create({ data: { sessionId: source.id, seq: 1, localId: 'source-input', messageRole: 'user',
            acceptedTurnId: 'source-turn', content: { t: 'plain', v: { text: 'Ask the workers' } } } });
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: {
            v: 1, sessionId: source.id, mutationId: 'source-begin', action: 'begin', turnId: 'source-turn',
            startingInputId: 'source-input', initiator: 'user', workDepth: 0, observedAt: 10,
        } })).toMatchObject({ ok: true });
        const sourceSession = { sourceSessionId: source.id, sourceTurnId: 'source-turn', sourceInputId: 'source-input', via: 'action' };
        const requests = Array.from({ length: 1000 }, (_, index) => ({ sessionId: sessions[index % sessions.length]!.id, localId: `ask-${index}` }));
        await db.sessionMessage.createMany({ data: requests.map((key, index) => ({ ...key, seq: index + 1, messageRole: 'user',
            content: { t: 'plain', v: { text: 'Question' } }, replyProgress: { v: 1, mode: 'wait', sourceSession, disposition: 'inline', outcome: { kind: 'pass' } },
        })) });
        const pending = await db.sessionPendingMessage.create({ data: { ...requests[0]!, position: 1,
            content: { t: 'plain', v: { text: 'Question' } }, requestedAction: { v: 1, kind: 'enqueue' },
            replyProgress: { v: 1, mode: 'wait', sourceSession, disposition: 'inline', outcome: { kind: 'failed' } },
        } });
        await withAuthenticatedTestApp(app => registerSessionMessageRoutes(app), async app => {
            const reads: string[] = [];
            const accessReads: string[] = [];
            const sourceReads: string[] = [];
            const restore = observeSqliteRequests({ before: request => {
                if (['SessionPendingMessage', 'SessionMessage'].includes(request.model ?? '') && request.action.startsWith('find'))
                    reads.push(`${request.model}.${request.action}`);
                if (request.model === 'Session' && request.action.startsWith('find')) accessReads.push(request.action);
                if (['SessionMessage', 'SessionTurn'].includes(request.model ?? '') && request.action === 'findUnique')
                    sourceReads.push(`${request.model}.${request.action}`);
            } });
            try {
                const response = await app.inject({ method: 'POST', url: '/v2/sessions/messages/replies/read-batch',
                    headers: { 'x-test-user-id': account.id }, payload: { requests } });
                expect(response.statusCode).toBe(200);
                expect(response.json().results).toHaveLength(requests.length);
                expect(response.json().results.every((row: { reply: { status: string } }) => row.reply.status === 'available')).toBe(true);
                expect(response.json().results[0].reply.progress.outcome).toEqual({ kind: 'failed' });
                // Physical persistent acquisitions, observed without replacing database IO.
                // Six original-set reads plus the shared exact-source witness/recipient reads.
                expect(reads.length).toBeLessThanOrEqual(9);
                expect(accessReads.length).toBeLessThanOrEqual(1);
                expect(sourceReads.length).toBeLessThanOrEqual(3);
            } finally { restore(); }
            await db.sessionPendingMessage.delete({ where: { id: pending.id } });
            const retired = await app.inject({ method: 'POST', url: '/v2/sessions/messages/replies/read-batch',
                headers: { 'x-test-user-id': account.id }, payload: { requests: [requests[0]!] } });
            expect(retired.json().results[0].reply.progress.outcome).toEqual({ kind: 'pass' });
            await db.session.update({ where: { id: source.id }, data: { archivedAt: new Date() } });
            const revoked = await app.inject({ method: 'POST', url: '/v2/sessions/messages/replies/read-batch',
                headers: { 'x-test-user-id': account.id }, payload: { requests: [requests[0]!] } });
            expect(revoked.json().results[0].reply.status).toBe('unavailable');
        });
    });

    it('keeps an idempotent composer source entry out of user input and turn admission even when targeting itself', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const { projectSessionMessageInvocationV1, deriveSessionMessageInvocationLocalIdV1 } = await import('@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1');
        const invocation = projectSessionMessageInvocationV1({ serverId: 'home', localId: 'self-input', requestLocalId: 'self-input',
            target: source.id, reply: 'return', result: { ok: true, result: { status: 'accepted', localId: 'self-input' } } });
        await db.sessionMessage.create({ data: { sessionId: source.id, localId: 'self-input', seq: 1, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Original admitted input' } } } } });
        await db.session.update({ where: { id: source.id }, data: { seq: 1 } });
        const body = { localId: deriveSessionMessageInvocationLocalIdV1(invocation.localId), messageRole: 'event',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'entry', data: {
                type: 'message', message: 'Question', sessionMessageInvocationV1: invocation,
            } } } } };
        await withAuthenticatedTestApp(app => registerSessionMessageRoutes(app), async app => {
            const write = () => app.inject({ method: 'POST', url: `/v2/sessions/${source.id}/messages`,
                headers: { 'x-test-user-id': account.id }, payload: body });
            expect((await write()).statusCode).toBe(200);
            expect((await write()).statusCode).toBe(200);
            invocation.targets[0]!.immediate.status = 'alreadyAccepted';
            const retryUpdate = await write();
            expect(retryUpdate.statusCode).toBe(200);
            expect(retryUpdate.json()).toMatchObject({ didWrite: false, didUpdate: true });
            const read = await app.inject({ method: 'GET', url: `/v2/sessions/${source.id}/messages/by-local-id/${encodeURIComponent(body.localId)}`,
                headers: { 'x-test-user-id': account.id } });
            expect(read.statusCode).toBe(200);
            expect(read.json()).toMatchObject({ message: { messageRole: 'event', content: body.content } });
            const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id, createdByAccountId: account.id,
                accountId: editor.id, accessLevel: 'edit', canApprovePermissions: false } });
            invocation.targets[0]!.target.sessionId = 'different-receiver';
            invocation.targets[0]!.immediate.status = 'rejected';
            const replaced = await app.inject({ method: 'POST', url: `/v2/sessions/${source.id}/messages`,
                headers: { 'x-test-user-id': editor.id }, payload: body });
            // Its author may edit this presentation, as above; another person may not.
            expect(replaced.statusCode, replaced.body).toBe(400);
            expect(replaced.json()).toMatchObject({ code: 'session_input_idempotency_conflict' });
        });
        expect(await db.sessionMessage.count({ where: { sessionId: source.id } })).toBe(2);
        expect((await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: source.id, localId: 'self-input' } } })).messageRole).toBe('user');
        expect(await db.sessionPendingMessage.count({ where: { sessionId: source.id } })).toBe(0);
        expect(await db.sessionTurn.count({ where: { sessionId: source.id } })).toBe(0);
    });

    it.each(['pass', 'answer', 'cancelled'] as const)('retains a Workflow V2 %s at the original input through retirement and final replay', async outcomeKind => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const workflow = { purpose: 'invocation', runId: 'workflow-run', invocationRecordId: randomUUID() } as const;
        const request = { v: 2, producer: 'workflow', caller: { kind: 'host' }, workflow, permission: {}, replyIntent: { mode: 'wait' } } as const;
        const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Review the proposal' },
            meta: withSessionInputRequest({}, request) } };
        const admission = { accountId: account.id, sourceMachineId: machine.id, targetMachineId: machine.id, sessionId: session.id,
            localId, content, reply: { mode: 'wait' as const }, requestedAction: { v: 1 as const, kind: 'enqueue' as const } };
        if (outcomeKind === 'pass') {
            await db.machine.update({ where: { id: machine.id }, data: {
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            } });
            expect(await enqueuePendingMessageByAuthenticatedMachine(admission)).toMatchObject({
                status: 'rejected', code: 'session_input_target_update_required',
            });
            expect(await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId: session.id, localId } } })).toBeNull();
            // Recover through the actual authenticated publication handler;
            // admission below must read its acknowledged durable projection.
            const machineSocket = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped',
                machineId: machine.id, verifiedMachineInstallationId: machine.installationId } }), {
                handshake: { auth: { token: await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' }) } },
            });
            machineUpdateHandler(account.id, machineSocket as never, {
                operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524288 } },
            });
            let publication: unknown;
            await getSocketHandler(machineSocket, MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1)({
                machineId: machine.id, capabilities: machine.operationProtocolCapabilities,
            }, (value: unknown) => { publication = value; });
            expect(publication).toMatchObject({ v: 1, result: 'success', revision: 2 });
        }
        expect(await enqueuePendingMessageByAuthenticatedMachine(admission)).toEqual({ status: 'accepted', localId });
        const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
        const authority = settleSessionInputRequestV2({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: pending.inputAdmissionReceipt });
        const input = await inTx(async tx => {
            const committed = await createSessionMessageFromPending(tx, { sessionId: session.id, sessionEncryptionMode: 'plain', storagePolicy: 'optional',
                localId, content: { ...content, v: { ...content.v, meta: withSessionInputAuthority({}, authority) } }, messageRole: 'user',
                requestContentForEquality: content, inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt),
                pendingRequestedAction: admission.requestedAction });
            if (!committed.ok) throw new Error('Workflow input materialization failed');
            await tx.sessionPendingMessage.delete({ where: { id: pending.id } });
            return committed.message;
        });
        const turnId = randomUUID();
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { v: 1, sessionId: session.id,
            turnId, mutationId: randomUUID(), action: 'begin', observedAt: Date.now(), transcriptAnchors: { userMessageSeqs: [input.seq] } } })).toMatchObject({ ok: true });
        // Explicit fulfillment uses the Session publisher; the Machine only recovers disposition.
        const socket = createAuthenticatedFakeSocket();
        sessionUpdateHandler(account.id, socket as never, { connectionType: 'session-scoped', socket, userId: account.id, sessionId: session.id } as never,
            { presence: createSessionPublisherPresence(), binding: { accountId: account.id, machineId: machine.id, sessionId: session.id } });
        await getSocketHandler(socket, 'session-runtime-activity-snapshot')({ sessionId: session.id, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 } }, () => {});
        if (outcomeKind === 'pass') {
            let response: unknown;
            await getSocketHandler(socket, SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1)({ v: 1, sessionId: session.id,
                requestSessionId: session.id, requestLocalId: localId, operation: { kind: 'fulfill', turnId, outcome: { kind: 'pass' } } },
            (value: unknown) => { response = value; });
            expect(response).toMatchObject({ ok: true, progress: { outcome: { kind: 'pass' } } });
        }
        const final = await db.sessionMessage.create({ data: { sessionId: session.id, seq: input.seq + 1, messageRole: 'agent',
            content: { t: 'plain', v: { text: 'Exact final answer' } } } });
        const terminal = { v: 1 as const, sessionId: session.id, turnId, mutationId: randomUUID(),
            action: outcomeKind === 'cancelled' ? 'cancel' as const : 'complete' as const, observedAt: Date.now() + 1,
            ...(outcomeKind === 'cancelled' ? {} : { transcriptAnchors: {
                startSeqInclusive: input.seq, endSeqInclusive: final.seq, finalAssistantMessageSeq: final.seq } }) };
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: terminal })).toMatchObject({ ok: true });
        // Cancel has no transcript payload; the durable final arrives through
        // the canonical late-anchor operation and enriches the same outcome.
        if (outcomeKind === 'cancelled') expect(await applySessionTurnMutation({ actorUserId: account.id, authentication,
            mutation: { v: 1, sessionId: session.id, turnId, mutationId: randomUUID(), action: 'append_transcript_anchors',
                observedAt: Date.now() + 2, transcriptAnchors: { startSeqInclusive: input.seq, endSeqInclusive: final.seq,
                    finalAssistantMessageSeq: final.seq } } })).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const url = `/v2/sessions/${session.id}/messages/by-local-id/${localId}/reply`;
            const headers = { 'x-test-user-id': account.id };
            const expected = outcomeKind === 'pass' ? { kind: 'pass' } : { kind: outcomeKind, result: { sessionId: session.id, messageId: final.id } };
            expect((await app.inject({ method: 'GET', url, headers })).json()).toMatchObject({ status: 'available', progress: { mode: 'wait', workflow, acceptedTurnId: turnId, outcome: expected } });
            expect((await app.inject({ method: 'POST', url, headers, payload: { kind: 'inline' } })).json()).toMatchObject({ ok: true, progress: { disposition: 'inline', outcome: expected } });
            expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: terminal })).toMatchObject({ ok: true });
            expect((await app.inject({ method: 'GET', url, headers })).json()).toMatchObject({ progress: { disposition: 'inline', outcome: expected } });
        });
    });

    it.each([
        { reason: 'provider_rejected_before_acceptance', settles: true },
        { reason: 'provider_unavailable_before_acceptance', settles: false },
        { reason: 'delivery_outcome_uncertain', settles: false },
    ] as const)('settles an ordinary reply wait only with definitive typed refusal ($reason)', async ({ reason, settles }) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain',
            metadata: '{}', active: true, lastActiveAt: new Date() } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const localId = 'ordinary-provider-refusal';
        const input = { actorUserId: account.id, sessionId: session.id, localId, authentication };
        expect(await enqueuePendingMessage({ ...input, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Start a task' } } },
            requestedAction: { v: 1, kind: 'enqueue' }, reply: { mode: 'wait' } })).toMatchObject({ ok: true });
        const publisherAuthority = { accountId: account.id, machineId: machine.id, sessionId: session.id, committedFence: session.lastActiveAt };
        expect(await materializeNextPendingMessage({ actorUserId: account.id, sessionId: session.id, publisherAuthority,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
            .toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
        const runtimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
            code: 'provider_request_rejected', occurredAt: Date.now(),
            failureCause: { phase: 'turn_start', failureReason: 'unclassified_provider_error', providerErrorCode: -32000 } };

        await withAuthenticatedTestApp(app => { registerSessionMessageRoutes(app); sessionPendingRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const block = () => app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending/${localId}/delivery/block`,
                headers, payload: { reason, runtimeIssueV1 } });
            const read = () => app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}/reply`, headers });
            expect((await block()).json()).toMatchObject({ ok: true });
            const first = await read();
            expect(first.statusCode).toBe(200);
            expect(first.json()).toMatchObject({ status: 'available', progress: { mode: 'wait' } });
            const progress = SessionMessageReplyProgressV1Schema.parse(first.json().progress);
            expect(progress.acceptedTurnId).toBeUndefined();
            expect(progress.outcome).toEqual(settles ? { kind: 'failed', runtimeIssueV1 } : undefined);
            expect((await block()).json()).toMatchObject({ ok: true });
            expect((await read()).json()).toEqual(first.json());
        });
        expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(0);
    });

    it.each([
        { reason: 'provider_rejected_before_acceptance', previouslyBlocked: false },
        { reason: 'provider_unavailable_before_acceptance', previouslyBlocked: false },
        { reason: 'provider_rejected_before_acceptance', previouslyBlocked: true },
        { reason: 'delivery_outcome_uncertain', previouslyBlocked: false },
    ] as const)('settles only a definitive exact Workflow refusal before provider acceptance ($reason, retained block=$previouslyBlocked)', async ({ reason, previouslyBlocked }) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const workflow = { purpose: 'invocation', runId: 'workflow-run', invocationRecordId: randomUUID() } as const;
        const request = { v: 2, producer: 'workflow', caller: { kind: 'host' }, workflow, permission: {}, replyIntent: { mode: 'wait' } } as const;
        const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Review the proposal' },
            meta: withSessionInputRequest({}, request) } };
        // The sidecar cannot redirect the protected original to a different invocation.
        expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id,
            sourceMachineId: machine.id, targetMachineId: machine.id, sessionId: session.id, localId, content,
            reply: { mode: 'wait', workflow: { ...workflow, invocationRecordId: randomUUID() } },
            requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ status: 'rejected', code: 'session_input_invalid' });
        expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id,
            sourceMachineId: machine.id, targetMachineId: machine.id, sessionId: session.id, localId,
            content,
            reply: { mode: 'wait' }, requestedAction: { v: 1, kind: 'enqueue' } })).toEqual({ status: 'accepted', localId });
        const unrelated = { actorUserId: account.id, sessionId: session.id, localId: 'unrelated-ask', authentication };
        expect(await enqueuePendingMessage({ ...unrelated, content: { t: 'plain', v: { text: 'Another input' } },
            requestedAction: { v: 1, kind: 'enqueue' }, reply: { mode: 'wait' } })).toMatchObject({ ok: true });
        if (previouslyBlocked) {
            // Retained rows from the missing-settlement producer already carry
            // the exact refusal, but have no C2 outcome to wake their observer.
            await db.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId: session.id, localId } },
                data: { deliveryState: 'blocked', deliveryBlockedReason: reason } });
            await db.session.update({ where: { id: session.id },
                data: { pendingBlockedCount: { increment: 1 }, pendingVersion: { increment: 1 } } });
        }
        const block = () => blockPendingDelivery({ actorUserId: account.id, sessionId: session.id, localId, reason, authentication,
            ...(reason === 'delivery_outcome_uncertain' ? { runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                occurredAt: Date.now(), code: 'cloud_initial_receipt_unknown',
            } } : {}),
        });
        expect(await block()).toMatchObject({ ok: true, didUpdate: !previouslyBlocked });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const read = () => app.inject({ method: 'GET',
                url: `/v2/sessions/${session.id}/messages/by-local-id/${encodeURIComponent(localId)}/reply`,
                headers: { 'x-test-user-id': account.id } });
            const response = await read();
            expect(response.statusCode).toBe(200);
            const progress = SessionMessageReplyProgressV1Schema.parse(response.json().progress);
            expect(progress.workflow).toEqual(workflow);
            expect(progress.acceptedTurnId).toBeUndefined();
            expect(progress.outcome).toEqual(reason === 'provider_rejected_before_acceptance' ? { kind: 'failed' } : undefined);
            expect(await block()).toMatchObject({ ok: true, didUpdate: false });
            expect((await read()).json().progress).toEqual(response.json().progress);
        });
        expect((await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: session.id, localId: unrelated.localId } },
        })).replyProgress).not.toHaveProperty('outcome');
        expect(await db.sessionTurn.count({ where: { sessionId: session.id } })).toBe(0);
    });

    it('projects when a Workflow owns recovery of a discarded input', async () => {
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), installationId: randomUUID(), accountId: guest.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const session = await db.session.create({ data: { accountId: guest.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: guest.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const workflow = { purpose: 'invocation', runId: randomUUID(), invocationRecordId: randomUUID() } as const;
        const request = { v: 2, producer: 'workflow', caller: { kind: 'host' }, workflow, permission: {}, replyIntent: { mode: 'wait' } } as const;
        const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Review the proposal' },
            meta: withSessionInputRequest({}, request) } };
        expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: guest.id, sourceMachineId: machine.id,
            targetMachineId: machine.id, sessionId: session.id, localId, content,
            reply: { mode: 'wait' }, requestedAction: { v: 1, kind: 'enqueue' } })).toEqual({ status: 'accepted', localId });
        await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
            const headers = { 'x-test-user-id': guest.id };
            const queue = `/v2/sessions/${session.id}/pending`;
            const input = `${queue}/${encodeURIComponent(localId)}`;
            const discard = await app.inject({ method: 'POST', url: `${input}/discard`, headers, payload: { reason: 'resume_failed' } });
            expect(discard.statusCode, discard.body).toBe(200);
            const restore = await app.inject({ method: 'POST', url: `${input}/restore`, headers });
            expect(restore.statusCode, restore.body).toBe(409);
            expect(restore.json()).toMatchObject({ error: 'delivery-settlement-conflict' });
            const read = await app.inject({ method: 'GET', url: `${queue}?includeDiscarded=true`, headers });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toMatchObject({ pending: [expect.objectContaining({ localId, status: 'discarded',
                recovery: { canSendAsNew: false, restoreBlocked: true } })] });
        });
    });

    it.each(['a native question answer', 'pass', 'a second question', 'Stop', 'failure', 'an unknown link', 'a foreign link', 'an ordinary message'] as const)('projects the original waiting reply after %s', async kind => {
        const keys = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'e2ee', metadata: '{}', active: true, lastActiveAt: new Date(),
        } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), installationId: randomUUID(), accountId: account.id, metadata: 'encrypted-metadata',
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes,
            })),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'encrypted' } });
        const publisherAuthority = { accountId: account.id, sessionId: session.id, machineId: machine.id, committedFence: session.lastActiveAt };
        const actor = { actorUserId: account.id, sessionId: session.id };
        const reply = { mode: 'wait' as const };
        const originalId = randomUUID();
        const askingTurn = randomUUID();
        const acceptingTurn = randomUUID();
        const questionId = randomUUID();
        const observedAt = Date.now();
        const content = (name: string) => ({ t: 'encrypted' as const, c: name });

        await withAuthenticatedTestApp(app => {
            registerSessionMessageRoutes(app);
            registerSessionTurnMutationRoute(app);
            sessionPendingRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            type TurnAction = Extract<SessionTurnMutationV1, { action: 'begin' | 'wait' | 'complete' | 'fail' | 'cancel' | 'append_transcript_anchors' }> extends infer M
                ? M extends SessionTurnMutationV1 ? Omit<M, 'v' | 'sessionId' | 'turnId' | 'mutationId' | 'observedAt'> : never : never;
            const mutate = async (turnId: string, mutation: TurnAction, elapsedMs: number) => {
                const response = await app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/turns/mutations`, headers,
                    payload: { v: 1, sessionId: session.id, turnId, mutationId: randomUUID(), observedAt: observedAt + elapsedMs, ...mutation } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ success: true, applied: true });
            };
            const admitPersonInput = async (localId: string, replyIntent?: typeof reply) => {
                const response = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`, headers,
                    payload: { localId, targetMachineId: machine.id, content: content(localId), ...(replyIntent ? { reply: replyIntent } : {}) } });
                expect(response.statusCode, response.body).toBe(200);
            };
            const admitToTurn = async (localId: string, turnId: string, validation: SessionInputSettlementValidationV1, elapsedMs: number, continuesTurnId?: string) => {
                const input = { ...actor, localId, publisherAuthority };
                expect(await materializeNextPendingMessage({ ...input, deliveryState: 'provider',
                    deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
                expect(await settlePendingInputAdmission({ ...input, decision: { kind: 'admit',
                    finalContent: content(`settled-${localId}`), validation } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
                const message = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
                await mutate(turnId, { action: 'begin', startingInputId: localId, transcriptAnchors: {
                    userMessageSeqs: [message.seq], ...(continuesTurnId ? { continuesTurnId } : {}),
                } }, elapsedMs);
                expect(await resolveAcceptedPendingDelivery({ ...input, acceptedDelivery: content('native-provider-input'),
                    acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ ok: true, didResolve: true });
                return message;
            };
            const readOriginal = async () => {
                const response = await app.inject({ method: 'GET', headers,
                    url: `/v2/sessions/${session.id}/messages/by-local-id/${originalId}/reply` });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };

            await admitPersonInput(originalId, reply);
            await admitToTurn(originalId, askingTurn, { reply }, 0);
            expect(await updateSessionAgentState({ ...actor, expectedVersion: session.agentStateVersion,
                agentStateCiphertext: 'opaque-agent-state-with-question', userActionRequiredOccurrences: [{
                    requestId: questionId, sourceTurnId: askingTurn, occurredAt: observedAt + 1, requestKind: 'user_action',
                }] })).toMatchObject({ ok: true });
            await mutate(askingTurn, { action: 'wait' }, 2);
            const waiting = { status: 'available', progress: { acceptedTurnId: askingTurn } };
            const beforeAnswer = await readOriginal();
            expect(beforeAnswer).toMatchObject(waiting);
            expect(beforeAnswer.progress).not.toHaveProperty('outcome');

            const settlesOriginal = kind !== 'an ordinary message' && kind !== 'an unknown link' && kind !== 'a foreign link';
            const namedTurn = settlesOriginal ? askingTurn : kind === 'an ordinary message' ? undefined : randomUUID();
            if (kind === 'a foreign link') {
                const foreign = await db.session.create({ data: {
                    accountId: account.id, tag: randomUUID(), encryptionMode: 'e2ee', metadata: '{}',
                } });
                await db.sessionTurn.create({ data: {
                    sessionId: foreign.id, turnId: namedTurn!, status: 'waiting', startedAt: 1, updatedAt: 2,
                    transcriptAnchorsJson: JSON.stringify({ continuesTurnId: askingTurn }),
                } });
            }
            const admitQuestionResponse = async (turnId: string, previous: string, requestId: string, at: number, pass = false) => {
                const address = createHash('sha256').update(JSON.stringify([
                    pass ? 'happier.question-deferred.v1' : 'happier.question-answer.v1', session.id, requestId, session.id,
                ])).digest('base64url');
                const localId = `question-reply-v1:${address}`;
                expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: machine.id,
                    targetMachineId: machine.id, sessionId: session.id, localId, content: content('opaque-question-response'),
                    requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ status: 'accepted' });
                return admitToTurn(localId, turnId, pass ? {} : { returnedAnswer: {
                    requestSessionId: session.id, requestLocalId: requestId, outcome: 'answer', delivery: 'wake',
                    answeredBy: { v: 1, kind: 'happierApp', actor: { kind: 'person', accountId: account.id } },
                } }, at, previous);
            };

            let input: Awaited<ReturnType<typeof admitToTurn>>;
            if (settlesOriginal && namedTurn) {
                input = await admitQuestionResponse(acceptingTurn, namedTurn, questionId, 3, kind === 'pass');
            } else {
                const localId = randomUUID();
                await admitPersonInput(localId);
                input = await admitToTurn(localId, acceptingTurn, {}, 3, namedTurn);
            }
            expect(await readOriginal()).toEqual(beforeAnswer);

            let finalTurn = acceptingTurn;
            let previousTurn = namedTurn;
            if (kind === 'a second question') {
                await mutate(acceptingTurn, { action: 'wait' }, 4);
                expect(await readOriginal()).toEqual(beforeAnswer);
                finalTurn = randomUUID();
                previousTurn = acceptingTurn;
                const secondInputId = randomUUID();
                await admitPersonInput(secondInputId);
                input = await admitToTurn(secondInputId, finalTurn, {}, 5, previousTurn);
            }
            const answer = await db.sessionMessage.create({ data: { sessionId: session.id, seq: input.seq + 1,
                localId: randomUUID(), messageRole: 'agent', content: content('opaque-final-response') } });
            const transcriptAnchors = { startSeqInclusive: input.seq, endSeqInclusive: answer.seq, finalAssistantMessageSeq: answer.seq };
            if (kind === 'Stop' || kind === 'failure') {
                await mutate(finalTurn, { action: 'append_transcript_anchors', transcriptAnchors }, 6);
            }
            if (kind === 'Stop') {
                await mutate(finalTurn, { action: 'cancel', reason: 'explicit_stop' }, 7);
            } else if (kind === 'failure') {
                await mutate(finalTurn, { action: 'fail', issue: { v: 1, scope: 'primary_session',
                    status: 'failed', code: 'native_task_failed', source: 'agent_session_error', occurredAt: observedAt + 7 },
                }, 7);
            } else {
                await mutate(finalTurn, { action: 'complete', transcriptAnchors }, 7);
            }
            const turnRow = await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: session.id, turnId: finalTurn } } });
            expect(JSON.parse(turnRow.transcriptAnchorsJson!)).toMatchObject({
                ...transcriptAnchors, ...(previousTurn ? { continuesTurnId: previousTurn } : {}),
            });

            const result = await readOriginal();
            if (settlesOriginal) {
                const outcome = kind === 'Stop' ? 'cancelled' : kind === 'failure' ? 'failed' : 'answer';
                expect(result).toMatchObject({ status: 'available', progress: { acceptedTurnId: finalTurn,
                    outcome: { kind: outcome, ...((outcome === 'answer' || outcome === 'cancelled')
                        ? { result: { sessionId: session.id, messageId: answer.id } } : {}) } } });
                expect(await readOriginal()).toEqual(result);
            } else {
                expect(result).toEqual(beforeAnswer);
            }
        });
    });

    it('keeps a sent unread return at its original lead after a move and preserves its Ask root', async () => {
        const keys = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        const [source, target, child] = await Promise.all([0, 1, 2].map(() => db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'e2ee', metadata: '{}', active: true, lastActiveAt: new Date() } })));
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: 'encrypted-metadata', dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes })),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] }, sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        for (const session of [source, target, child]) await db.accessKey.create({ data: {
            accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const publisher = (session: typeof source) => ({ accountId: account.id, sessionId: session.id,
            machineId: machine.id, committedFence: session.lastActiveAt });
        const settle = async (session: typeof source, localId: string, validation: SessionInputSettlementValidationV1) => {
            const input = { actorUserId: account.id, sessionId: session.id, localId, publisherAuthority: publisher(session) };
            expect(await materializeNextPendingMessage({ ...input, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
            expect(await settlePendingInputAdmission({ ...input, decision: { kind: 'admit',
                finalContent: { t: 'encrypted', c: 'settled-authority' }, validation } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
            return db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
        };
        const accept = async (session: typeof source, localId: string, turnId: string) => {
            const message = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
            expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: {
                v: 1, sessionId: session.id, turnId, mutationId: randomUUID(), action: 'begin', observedAt: Date.now(),
                startingInputId: localId, transcriptAnchors: { userMessageSeqs: [message.seq] } } })).toMatchObject({ ok: true });
            expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: session.id, localId,
                publisherAuthority: publisher(session), acceptedDelivery: { t: 'encrypted', c: 'accepted-native-input' },
                acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ ok: true, didResolve: true });
        };
        const reassign = (managerSessionId: string, expectedManagerSessionId: string | null) => setSessionManager({
            accountId: account.id, authentication, sessionId: target.id, managerSessionId, expectedManagerSessionId,
        });
        expect(await reassign(source.id, null)).toMatchObject({ ok: true });
        const askLocalId = randomUUID();
        const reply = { mode: 'return' as const, humanOrigin: { sessionId: source.id } };
        expect(await enqueuePendingMessage({ actorUserId: account.id, authentication, sessionId: target.id,
            localId: askLocalId, targetMachineId: machine.id, content: { t: 'encrypted', c: 'human-ask' },
            requestedAction: { v: 1, kind: 'enqueue' }, reply })).toMatchObject({ ok: true });
        await settle(target, askLocalId, { reply, autonomousCheckIn: { afterTurns: 5 } });
        const askTurnId = randomUUID();
        await accept(target, askLocalId, askTurnId);
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { v: 1,
            sessionId: target.id, turnId: askTurnId, mutationId: randomUUID(), action: 'complete', observedAt: Date.now() } })).toMatchObject({ ok: true });
        const returnLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId: askLocalId, acceptedTurnId: askTurnId });
        expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: machine.id,
            targetMachineId: machine.id, sessionId: source.id, localId: returnLocalId,
            content: { t: 'encrypted', c: 'returned-information' }, requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ status: 'accepted' });
        expect(await reassign(child.id, source.id)).toMatchObject({ ok: true });
        expect(await db.sessionPendingMessage.findUnique({
            where: { sessionId_localId: { sessionId: child.id, localId: returnLocalId } },
        })).toBeNull();
        expect(await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId: source.id, localId: returnLocalId } },
        })).toMatchObject({ content: { t: 'encrypted', c: 'returned-information' } });
        const returned = await settle(source, returnLocalId, { returnedAnswer: { requestSessionId: target.id, requestLocalId: askLocalId,
            senderSessionId: target.id, outcome: 'terminal_no_result', delivery: 'wake' } });
        expect(returned).toMatchObject({ autonomousExchangeRootSessionId: target.id,
            autonomousExchangeRootLocalId: askLocalId, autonomousExchangeCause: 'returned_answer' });
        const returnTurnId = randomUUID();
        await accept(source, returnLocalId, returnTurnId);
        expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId: askLocalId } } }))
            .toMatchObject({ autonomousExchangeState: { observedStarts: 0 } });
        const childLocalId = randomUUID();
        expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: machine.id,
            targetMachineId: machine.id, sessionId: child.id, localId: childLocalId,
            content: { t: 'encrypted', c: 'autonomous-child' }, requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ status: 'accepted' });
        expect(await settle(child, childLocalId, { sourceSession: { sourceSessionId: source.id,
            sourceTurnId: returnTurnId, sourceInputId: returnLocalId, via: 'action' }, autonomousCheckIn: { afterTurns: 5 } }))
            .toMatchObject({ autonomousExchangeRootSessionId: target.id, autonomousExchangeRootLocalId: askLocalId });
        await accept(child, childLocalId, randomUUID());
        expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId: askLocalId } } }))
            .toMatchObject({ autonomousExchangeState: { observedStarts: 1 } });
    });

    it.each(['plain', 'e2ee'] as const)('returns a cross-Account human Ask through requester custody across later access withdrawal (%s)', async encryptionMode => {
        const keys = [tweetnacl.box.keyPair(), tweetnacl.box.keyPair()];
        const [alice, bob] = await Promise.all(keys.map(key => db.account.create({ data: { encryptionMode,
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding(key.publicKey) : {}) } })));
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: bob.id, tag: randomUUID(), encryptionMode, metadata: '{}', active: true, lastActiveAt: new Date() } });
        const target = await db.session.create({ data: { accountId: alice.id, tag: randomUUID(), encryptionMode, metadata: '{}', active: true, lastActiveAt: new Date() } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: target.id, createdByAccountId: alice.id,
            accountId: bob.id, accessLevel: 'edit', canApprovePermissions: false } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: alice.id,
            metadata: encryptionMode === 'plain' ? encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }) : 'encrypted-metadata',
            dataEncryptionKey: encryptionMode === 'plain' ? decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32), recipientPublicKey: keys[0]!.publicKey, randomBytes: tweetnacl.randomBytes })),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: alice.id, machineId: machine.id, sessionId: target.id, data: 'encrypted' } });
        const returnMachine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: bob.id,
            metadata: machine.metadata, dataEncryptionKey: encryptionMode === 'plain' ? machine.dataEncryptionKey
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32), recipientPublicKey: keys[1]!.publicKey, randomBytes: tweetnacl.randomBytes })),
            operationProtocolCapabilities: machine.operationProtocolCapabilities, operationProtocolCapabilitiesRevision: 1 } });
        const sourceHost = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: bob.id,
            metadata: returnMachine.metadata, dataEncryptionKey: returnMachine.dataEncryptionKey,
            operationProtocolCapabilities: machine.operationProtocolCapabilities, operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: bob.id, machineId: sourceHost.id, sessionId: source.id, data: 'encrypted' } });
        const requesterSocket = createAuthenticatedFakeSocket({ id: randomUUID() });
        const requesterConnection = { connectionType: 'machine-scoped' as const, userId: bob.id, machineId: returnMachine.id,
            socket: requesterSocket as unknown as Socket };
        eventRouter.addConnection(bob.id, requesterConnection);
        onTestFinished(() => eventRouter.removeConnection(bob.id, requesterConnection));
        const sourceSocket = createAuthenticatedFakeSocket({ id: randomUUID() });
        const sourceConnection = { connectionType: 'session-scoped' as const, userId: bob.id, sessionId: source.id,
            socket: sourceSocket as unknown as Socket };
        eventRouter.addConnection(bob.id, sourceConnection);
        onTestFinished(() => eventRouter.removeConnection(bob.id, sourceConnection));
        const humanOrigin = { sessionId: source.id };
        const request: SessionInputRequestV1 = { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {},
            replyIntent: { mode: 'return', humanOrigin } };
        const plainContent = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'human question' },
            meta: withSessionInputRequestV1({}, request) } };
        const content = encryptionMode === 'plain' ? plainContent : { t: 'encrypted' as const, c: 'shared-human-ask' };
        const reply = { mode: 'return' as const, humanOrigin };
        await withAuthenticatedTestApp(app => {
            sessionPendingRoutes(app);
            registerSessionMessageRoutes(app);
            registerSessionListingRoutes(app);
            registerSessionFollowRoutes(app);
            registerAccountEncryptionRoutes(app);
            machinesRoutes(app);
        }, async app => {
            const url = `/v2/sessions/${target.id}/pending`;
            const headers = { 'x-test-user-id': bob.id };
            const localId = randomUUID();
            const sourceShare = { sessionId: source.id, createdByAccountId: bob.id, accountId: outsider.id, accessLevel: 'view' } as const;
            await db.sessionGrant.create({ data: { ...sourceShare, principalKind: 'account' } });
            const undisclosable = await app.inject({ method: 'POST', url, headers, payload: { localId, content,
                targetMachineId: machine.id, reply } });
            expect(undisclosable.statusCode).toBe(400);
            expect(await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId: target.id, localId } } })).toBeNull();
            await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: source.id } });
            const accepted = await app.inject({ method: 'POST', url, headers, payload: { localId, content,
                targetMachineId: machine.id, reply } });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const acceptAsk = async (receiver: typeof target, localId: string) => {
                const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: receiver.id, localId } } });
                expect(original.inputAdmissionReceipt).toMatchObject({ issuer: 'authenticatedAccount', actorAccountId: bob.id });
                const publisherAuthority = { accountId: alice.id, machineId: machine.id, sessionId: receiver.id, committedFence: receiver.lastActiveAt };
                const finalContent = encryptionMode === 'plain' ? { ...plainContent, v: { ...plainContent.v,
                    meta: { ...withSessionInputAuthorityV1(plainContent.v.meta, settleSessionInputRequestV1({ request,
                        currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: original.inputAdmissionReceipt })),
                        [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request, requestedProvenance: null,
                            inputAdmissionReceipt: original.inputAdmissionReceipt }) } } } : { t: 'encrypted' as const, c: 'settled-shared-human-ask' };
                expect(await materializeNextPendingMessage({ actorUserId: alice.id, sessionId: receiver.id, publisherAuthority,
                    deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
                expect(await settlePendingInputAdmission({ actorUserId: alice.id, sessionId: receiver.id, localId, publisherAuthority,
                    decision: { kind: 'admit', finalContent, validation: { reply } } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
                const committed = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: receiver.id, localId } } });
                const turnId = randomUUID();
                expect(await applySessionTurnMutation({ actorUserId: alice.id, authentication, mutation: { v: 1,
                    sessionId: receiver.id, turnId, mutationId: randomUUID(), action: 'begin', observedAt: Date.now(),
                    transcriptAnchors: { userMessageSeqs: [committed.seq] } } })).toMatchObject({ ok: true });
                expect(await resolveAcceptedPendingDelivery({ actorUserId: alice.id, sessionId: receiver.id, localId,
                    publisherAuthority, acceptedDelivery: encryptionMode === 'plain' ? { t: 'plain', v: { v: 1, acceptedAtMs: Date.now(), delivery: { kind: 'newTurn', turnId } } }
                        : { t: 'encrypted', c: 'accepted-human-question' }, acceptedTurn: { kind: 'newTurn', turnId } })).toMatchObject({ ok: true, didResolve: true });
                return { original, committed, turnId };
            };
            const { original, committed, turnId } = await acceptAsk(target, localId);
            // A held source row must learn that the original input entered a
            // real turn, even before a terminal answer/pass exists.
            await vi.waitFor(() => expect(sourceSocket.emit).toHaveBeenCalledWith('ephemeral', {
                type: 'session-message-reply-pending-v1', v: 1, sessionId: target.id, requestLocalId: localId,
            }));
            expect(await applySessionTurnMutation({ actorUserId: alice.id, authentication, mutation: { v: 1,
                sessionId: target.id, turnId, mutationId: randomUUID(), action: 'complete', observedAt: Date.now(),
                transcriptAnchors: { userMessageSeqs: [committed.seq] } } })).toMatchObject({ ok: true });
            expect(await db.sessionPendingMessage.findUnique({ where: { id: original.id } })).toBeNull();
            const read = () => app.inject({ method: 'GET', url: `/v2/sessions/${target.id}/messages/by-local-id/${localId}/reply`, headers });
            const inventory = () => app.inject({ method: 'GET', url: `/v2/machines/${returnMachine.id}/session-message-replies/pending`, headers });
            expect((await read()).json()).toMatchObject({ status: 'available', progress: { humanOrigin, outcome: { kind: 'terminal_no_result' } } });
            expect((await inventory()).json()).toMatchObject({ entries: [{ requestSessionId: target.id, requestLocalId: localId }] });
            await vi.waitFor(() => expect(requesterSocket.emit).toHaveBeenCalledWith('ephemeral', { type: 'session-message-reply-pending-v1',
                v: 1, sessionId: target.id, requestLocalId: localId }));
            await db.sessionGrant.create({ data: { ...sourceShare, principalKind: 'account' } });
            expect((await read()).json()).toMatchObject({ status: 'unavailable' });
            expect((await inventory()).json()).toMatchObject({ entries: [] });
            await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: source.id } });
            const returnedInputLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId, acceptedTurnId: turnId });
            const acknowledge = (accountId = bob.id, recoveryMachine = returnMachine) => inTx(tx => mutateSessionMessageReplyForMachineInTx(tx, {
                accountId, installationId: recoveryMachine.installationId!, authentication, mutation: { v: 1, machineId: recoveryMachine.id,
                    requestSessionId: target.id, requestLocalId: localId, operation: { kind: 'returned', returnedInputLocalId } } }));
            expect(await acknowledge()).toMatchObject({ ok: false, error: 'conflict' });
            expect(await acknowledge(alice.id, machine)).toMatchObject({ ok: false });
            const returnedAnswer = { requestSessionId: target.id, requestLocalId: localId,
                senderSessionId: target.id, outcome: 'terminal_no_result' as const, delivery: 'wake' as const };
            const returnedAdmission = buildTrustedHostSessionInputAdmissionV1('agent');
            const returnedRequest: SessionInputRequestV1 = { ...returnedAdmission.request, returnedAnswer };
            const returnedPlain = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'returned information' },
                meta: withSessionInputRequestV1({}, returnedRequest) } };
            expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: bob.id, sourceMachineId: returnMachine.id,
                targetMachineId: sourceHost.id, sessionId: source.id, localId: returnedInputLocalId,
                content: encryptionMode === 'plain' ? returnedPlain
                    : { t: 'encrypted', c: 'returned-information' }, requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ status: 'accepted' });
            const returnedOriginal = await db.sessionPendingMessage.findUniqueOrThrow({ where: {
                sessionId_localId: { sessionId: source.id, localId: returnedInputLocalId } } });
            const returnedFinal = encryptionMode === 'plain' ? { ...returnedPlain, v: { ...returnedPlain.v,
                meta: { ...withSessionInputAuthorityV1(returnedPlain.v.meta, settleSessionInputRequestV1({ request: returnedRequest,
                    currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: returnedOriginal.inputAdmissionReceipt })),
                    [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request: returnedRequest,
                        requestedProvenance: null, inputAdmissionReceipt: returnedOriginal.inputAdmissionReceipt }) } } }
                : { t: 'encrypted' as const, c: 'settled-returned-information' };
            const sourcePublisher = { accountId: bob.id, sessionId: source.id, machineId: sourceHost.id, committedFence: source.lastActiveAt };
            expect(await materializeNextPendingMessage({ actorUserId: bob.id, sessionId: source.id, publisherAuthority: sourcePublisher,
                deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
            await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: target.id, accountId: bob.id } });
            expect(await settlePendingInputAdmission({ actorUserId: bob.id, sessionId: source.id, localId: returnedInputLocalId,
                publisherAuthority: sourcePublisher, decision: { kind: 'admit', finalContent: returnedFinal,
                    validation: { returnedAnswer } } })).toMatchObject({ ok: true, result: { status: 'accepted' } });
            expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: source.id, localId: returnedInputLocalId } } }))
                .toMatchObject({ autonomousExchangeRootSessionId: target.id, autonomousExchangeRootLocalId: localId, autonomousExchangeCause: 'returned_answer' });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: target.id, createdByAccountId: alice.id,
                accountId: bob.id, accessLevel: 'edit', canApprovePermissions: false } });
            const returnedTurnId = randomUUID();
            expect(await applySessionTurnMutation({ actorUserId: bob.id, authentication, mutation: { v: 1,
                sessionId: source.id, turnId: returnedTurnId, mutationId: randomUUID(), action: 'begin',
                observedAt: Date.now(), startingInputId: returnedInputLocalId } })).toMatchObject({ ok: true });
            expect(await resolveAcceptedPendingDelivery({ actorUserId: bob.id, sessionId: source.id, localId: returnedInputLocalId,
                publisherAuthority: sourcePublisher, acceptedDelivery: encryptionMode === 'plain'
                    ? { t: 'plain', v: { v: 1, acceptedAtMs: Date.now(), delivery: { kind: 'newTurn', turnId: returnedTurnId } } }
                    : { t: 'encrypted', c: 'accepted-human-return' },
                acceptedTurn: { kind: 'newTurn', turnId: returnedTurnId } })).toMatchObject({ ok: true, didResolve: true });
            const returnCommitted = new Error('Return acknowledgement lost after commit');
            await expect((async () => {
                expect(await acknowledge()).toMatchObject({ ok: true, progress: { disposition: 'returned', humanOrigin, returnedInputLocalId } });
                throw returnCommitted;
            })()).rejects.toBe(returnCommitted);
            expect((await inventory()).json()).toMatchObject({ entries: [] });
            expect((await read()).json()).toMatchObject({ status: 'available', progress: {
                disposition: 'returned', returnedInputLocalId, outcome: { kind: 'terminal_no_result' },
            } });
            const { recoverSessionMessageRepliesForMachine } = await vi.importActual<{
                recoverSessionMessageRepliesForMachine(input: Readonly<{ machineId: string; serverId: string;
                    credentials: { token: string; encryption: null }; signal: AbortSignal; isCurrent: () => Promise<boolean>;
                    machineAdmissionTransport: () => Promise<never>; markReturned: () => Promise<never>;
                }>): Promise<void>;
            }>('../../../../../../cli/src/session/services/sessionMessageReply');
            const { runWithServerHttpBaseUrl } = await vi.importActual<{
                runWithServerHttpBaseUrl<T>(origin: string, run: () => Promise<T>): Promise<T>;
            }>('../../../../../../cli/src/api/client/serverHttpBaseUrl');
            const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
                const response = await app.inject({ method: 'GET', url: new URL(url).pathname, headers });
                expect(response.statusCode).toBe(200);
                return { status: response.statusCode, data: response.json() };
            });
            try {
                await runWithServerHttpBaseUrl('http://return-recovery.test', () => recoverSessionMessageRepliesForMachine({
                    machineId: returnMachine.id, serverId: 'return-recovery',
                    credentials: { token: 'fixture', encryption: null }, signal: new AbortController().signal, isCurrent: async () => true,
                    machineAdmissionTransport: async () => { throw new Error('Recovered a second native Return'); },
                    markReturned: async () => { throw new Error('Recovered a completed Return'); },
                }));
            } finally {
                get.mockRestore();
            }
            expect((await read()).json()).toMatchObject({ status: 'available', progress: {
                disposition: 'returned', returnedInputLocalId, outcome: { kind: 'terminal_no_result' },
            } });
            expect(await db.sessionMessage.findMany({ where: { sessionId: source.id },
                select: { localId: true, acceptedTurnId: true } }))
                .toEqual([{ localId: returnedInputLocalId, acceptedTurnId: returnedTurnId }]);
            expect(await acknowledge()).toMatchObject({ ok: true, progress: { disposition: 'returned', returnedInputLocalId } });

            if (encryptionMode === 'e2ee') {
                const { sealSessionStoredContent, openSessionStoredContent, encryptSessionPayload } =
                    await vi.importActual<typeof import('../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec')>(
                        '../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec');
                const { recoverSessionMessageRepliesForMachine: recoverWithdrawn } =
                    await vi.importActual<typeof import('../../../../../../cli/src/session/services/sessionMessageReply')>(
                        '../../../../../../cli/src/session/services/sessionMessageReply');
                const bobKeys = keys[1]!;
                const targetCtx = { encryptionKey: tweetnacl.randomBytes(32), encryptionVariant: 'dataKey' as const };
                const sourceCtx = { encryptionKey: tweetnacl.randomBytes(32), encryptionVariant: 'dataKey' as const };
                for (const [session, ctx] of [[target, targetCtx], [source, sourceCtx]] as const) {
                    const encryptedDataKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                        purpose: 'session', suite: 'legacy', dataKey: ctx.encryptionKey,
                        recipientPublicKey: bobKeys.publicKey, randomBytes: tweetnacl.randomBytes,
                    }));
                    const shared = session.id === target.id;
                    await db.session.update({ where: { id: session.id }, data: {
                        ...(shared ? {
                            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
                            ownerMetadata: JSON.stringify(sealSessionOwnerMetadataEnvelopeV1({
                                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                                material: { type: 'dataKey', machineKey: keys[0]!.secretKey },
                                ownerMetadata: { v: 1 }, randomBytes: tweetnacl.randomBytes,
                            })),
                        } : {}),
                        metadata: encryptSessionPayload({ ctx, payload: shared
                            ? { v: SESSION_SHARED_METADATA_VERSION_V1 }
                            : { machineId: sourceHost.id, path: '/test' } }),
                    } });
                    await db.sessionDataKeyEnvelope.create({ data: {
                        sessionId: session.id, recipientAccountId: bob.id, encryptedDataKey,
                    } });
                }
                // The second question carries no binding of the current key, as after a new recovery key.
                for (const confirmed of [true, false]) {
                const withdrawnId = randomUUID();
                const binding = confirmed ? bindPeerSessionReturn({ contentKey: bobKeys.secretKey }, target.id, withdrawnId,
                    { kind: 'human', address: humanOrigin }) : undefined;
                const originalContent = sealSessionStoredContent({ mode: 'e2ee', ctx: targetCtx, payload: { ...plainContent.v,
                    meta: { ...plainContent.v.meta, ...(binding ? { [PEER_SESSION_RETURN_BINDING_META_KEY]: binding } : {}) } } });
                const asked = await app.inject({ method: 'POST', url, headers, payload: {
                    localId: withdrawnId, content: originalContent, targetMachineId: machine.id, reply,
                } });
                expect(asked.statusCode, asked.body).toBe(200);
                const withdrawn = await app.inject({ method: 'POST', url: `${url}/${withdrawnId}/withdraw`, headers, payload: {} });
                expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                expect((await inventory()).json()).toMatchObject({ entries: [{ requestLocalId: withdrawnId,
                    progress: { disposition: 'return_pending', humanOrigin, outcome: { kind: 'cancelled' } } }] });

                const exactUrl = `/v2/sessions/${target.id}/messages/by-local-id/${withdrawnId}`;
                expect((await app.inject({ method: 'GET', url: exactUrl, headers })).statusCode).toBe(404);
                if (confirmed) await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: target.id, createdByAccountId: alice.id,
                    accountId: outsider.id, accessLevel: 'view' } });
                const unrelatedRead = await app.inject({ method: 'GET', url: `${exactUrl}?include=retainedInput`,
                    headers: { 'x-test-user-id': outsider.id } });
                expect(unrelatedRead.statusCode).toBe(404);

                const reads: Array<{ path: string; status: number }> = [];
                const transport = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
                    const requestUrl = new URL(url);
                    for (const [key, value] of Object.entries(config?.params ?? {})) requestUrl.searchParams.set(key, String(value));
                    const version = axios.AxiosHeaders.from(config?.headers).get(ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER);
                    const response = await app.inject({ method: 'GET', url: requestUrl.pathname + requestUrl.search,
                        headers: { ...headers, ...(typeof version === 'string'
                            ? { [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: version } : {}) } });
                    reads.push({ path: requestUrl.pathname, status: response.statusCode });
                    const result = { status: response.statusCode, data: response.json() };
                    if (response.statusCode >= 400) {
                        throw new axios.AxiosError('Home refused the read', undefined, undefined, undefined,
                            result as ConstructorParameters<typeof axios.AxiosError>[4]);
                    }
                    return result;
                });
                const cancelledReturnId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId: withdrawnId });
                try {
                    await runWithServerHttpBaseUrl('http://return-recovery.test', () => recoverWithdrawn({
                        machineId: returnMachine.id, serverId: 'return-recovery',
                        credentials: { token: 'fixture', encryption: { type: 'dataKey', publicKey: bobKeys.publicKey, machineKey: bobKeys.secretKey } },
                        signal: new AbortController().signal, isCurrent: async () => true,
                        machineAdmissionTransport: async delivery => SessionInputEnqueueResultV1Schema.parse(await enqueuePendingMessageByAuthenticatedMachine({
                            ...SessionPendingEnqueueByMachineRequestV1Schema.parse(delivery), accountId: bob.id, sourceMachineId: returnMachine.id,
                        })),
                        markReturned: receipt => inTx(tx => mutateSessionMessageReplyForMachineInTx(tx, {
                            accountId: bob.id, installationId: returnMachine.installationId!, authentication, mutation: {
                                v: 1, machineId: returnMachine.id, requestSessionId: receipt.requestSessionId,
                                requestLocalId: receipt.requestLocalId, operation: { kind: 'returned', returnedInputLocalId: receipt.returnedInputLocalId },
                            },
                        })),
                    }));
                } finally {
                    transport.mockRestore();
                }
                const returnedInput = await db.sessionPendingMessage.findUnique({
                    where: { sessionId_localId: { sessionId: source.id, localId: cancelledReturnId } },
                });
                expect(returnedInput, JSON.stringify(reads)).not.toBeNull();
                expect(openSessionStoredContent({ mode: 'e2ee', ctx: sourceCtx, content: returnedInput?.content })).toMatchObject({
                    meta: { happierInputRequestV1: { returnedAnswer: {
                        requestSessionId: target.id, requestLocalId: withdrawnId, outcome: confirmed ? 'cancelled' : 'failed',
                    } } },
                });
                expect((await inventory()).json()).toMatchObject({ entries: [] });
                const authoredRead = await app.inject({ method: 'GET', url: `${exactUrl}?include=retainedInput`, headers });
                expect(authoredRead.statusCode, authoredRead.body).toBe(200);
                expect(authoredRead.json()).toMatchObject({ message: { localId: withdrawnId, content: originalContent } });
                }
            }

            // The other members of the same requester fanout settle independently.
            // Use the native lifecycle and explicit Pass publisher for each member.
            const siblings = [];
            for (const kind of ['failed', 'cancelled', 'pass'] as const) {
                const receiver = await db.session.create({ data: { accountId: alice.id, tag: randomUUID(), encryptionMode,
                    metadata: '{}', active: true, lastActiveAt: new Date() } });
                await db.accessKey.create({ data: { accountId: alice.id, machineId: machine.id, sessionId: receiver.id, data: 'encrypted' } });
                await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: receiver.id, createdByAccountId: alice.id,
                    accountId: bob.id, accessLevel: 'edit', canApprovePermissions: false } });
                const siblingId = randomUUID();
                const accepted = await app.inject({ method: 'POST', url: `/v2/sessions/${receiver.id}/pending`, headers,
                    payload: { localId: siblingId, content, targetMachineId: machine.id, reply } });
                expect(accepted.statusCode, accepted.body).toBe(200);
                const { turnId } = await acceptAsk(receiver, siblingId);
                const observedAt = Date.now() + 1;
                if (kind === 'pass') {
                    const socket = createAuthenticatedFakeSocket();
                    sessionUpdateHandler(alice.id, socket as never, { connectionType: 'session-scoped', socket, userId: alice.id,
                        sessionId: receiver.id } as never, { presence: createSessionPublisherPresence(),
                        binding: { accountId: alice.id, machineId: machine.id, sessionId: receiver.id } });
                    await getSocketHandler(socket, 'session-runtime-activity-snapshot')({ sessionId: receiver.id, mutationId: randomUUID(),
                        snapshot: { state: 'idle', activeCount: 0 } }, () => {});
                    let response: unknown;
                    await getSocketHandler(socket, SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1)({ v: 1, sessionId: receiver.id,
                        requestSessionId: receiver.id, requestLocalId: siblingId, operation: { kind: 'fulfill', turnId, outcome: { kind: 'pass' } } },
                    (value: unknown) => { response = value; });
                    expect(response).toMatchObject({ ok: true });
                }
                expect(await applySessionTurnMutation({ actorUserId: alice.id, authentication, mutation: { v: 1,
                    sessionId: receiver.id, turnId, mutationId: randomUUID(), observedAt,
                    action: kind === 'failed' ? 'fail' : kind === 'cancelled' ? 'cancel' : 'complete',
                    ...(kind === 'failed' ? { issue: { v: 1, scope: 'primary_session', status: 'failed', code: 'native_task_failed',
                        source: 'agent_session_error', occurredAt: observedAt } } : {}),
                } })).toMatchObject({ ok: true });
                siblings.push({ sessionId: receiver.id, localId: siblingId, kind });
            }
            const members = [{ sessionId: target.id, localId, kind: 'terminal_no_result' }, ...siblings];
            const mixed = await app.inject({ method: 'POST', url: '/v2/sessions/messages/replies/read-batch', headers,
                payload: { requests: members.map(({ sessionId, localId }) => ({ sessionId, localId })) } });
            expect(mixed.statusCode).toBe(200);
            expect(mixed.json()).toMatchObject({ results: members.map(({ sessionId, localId, kind }) => ({
                sessionId, localId, reply: { status: 'available', progress: { humanOrigin, outcome: { kind } } },
            })) });
            await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: target.id, accountId: bob.id } });
            expect((await read()).json()).toMatchObject({ status: 'unavailable' });
            expect(await acknowledge()).toMatchObject({ ok: false });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: target.id, createdByAccountId: alice.id,
                accountId: bob.id, accessLevel: 'edit', canApprovePermissions: false } });
            await db.session.update({ where: { id: source.id }, data: { archivedAt: new Date() } });
            expect((await read()).json()).toMatchObject({ status: 'unavailable' });
            expect(await acknowledge()).toMatchObject({ ok: false });
        });
    });

    it.each(['plain', 'e2ee'] as const)('admits a human composer return only through its authenticated Account and retains exact recovery custody (%s)', async encryptionMode => {
        const keys = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: { encryptionMode,
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding(keys.publicKey) : {}) } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [source, target, foreign, archived] = await Promise.all([account.id, account.id, other.id, account.id].map(accountId =>
            db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode, metadata: '{}' } })));
        await db.session.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
        const operationProtocolCapabilities = { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } };
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encryptionMode === 'plain' ? encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }) : 'encrypted-metadata',
            dataEncryptionKey: encryptionMode === 'plain' ? decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32), recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes })),
            operationProtocolCapabilities,
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: target.id, data: 'encrypted' } });
        const localId = 'compact-command';
        const humanOrigin = { sessionId: source.id };
        const request: SessionInputRequestV1 = { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {},
            replyIntent: { mode: 'return', humanOrigin } };
        const plainContent = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: '/compact' },
            meta: withSessionInputRequestV1({}, request) } };
        // Encryption is the host boundary: this server never opens the protected envelope.
        const content = encryptionMode === 'plain' ? plainContent : { t: 'encrypted' as const, c: 'encrypted-human-request' };
        await withAuthenticatedTestApp(app => {
            registerSessionMessageRoutes(app);
            sessionPendingRoutes(app);
            machinesRoutes(app);
            registerSessionListingRoutes(app);
            registerSessionFollowRoutes(app);
            registerAccountEncryptionRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const payload = { localId, content, targetMachineId: machine.id, reply: { mode: 'return', humanOrigin } };
            const url = `/v2/sessions/${target.id}/pending`;
            const accepted = await app.inject({ method: 'POST', url, headers, payload });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId } } });
            expect(original.inputAdmissionReceipt).toMatchObject({ issuer: 'authenticatedAccount', actorAccountId: account.id });
            expect(original.replyProgress).toEqual({ v: 1, mode: 'return', humanOrigin, disposition: 'return_pending' });
            expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(200);
            for (const destination of [foreign.id, archived.id]) {
                expect((await app.inject({ method: 'POST', url, headers, payload: { ...payload, localId: randomUUID(),
                    reply: { mode: 'return', humanOrigin: { sessionId: destination } } } })).statusCode).toBe(400);
            }
            expect((await app.inject({ method: 'POST', url, headers: { ...headers, 'x-test-auth-token-kind': 'terminal',
                'x-test-auth-machine-id': machine.id }, payload: { ...payload, localId: randomUUID() } })).statusCode).toBe(400);
            expect((await app.inject({ method: 'POST', url, headers, payload: { ...payload,
                reply: { mode: 'return', humanOrigin: { sessionId: target.id } } } })).statusCode).toBe(400);
            const unboundLocalId = randomUUID();
            const unbound = await app.inject({ method: 'POST', url, headers, payload: {
                localId: unboundLocalId, content, reply: { mode: 'return', humanOrigin } } });
            expect(unbound.statusCode).toBe(400);
            expect(unbound.json()).toMatchObject({ code: 'session_input_target_unavailable' });
            expect(await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: {
                sessionId: target.id, localId: unboundLocalId } } })).toBeNull();
            expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: machine.id,
                targetMachineId: machine.id, sessionId: target.id, localId: randomUUID(), content,
                requestedAction: { v: 1, kind: 'enqueue' }, reply: { mode: 'return', humanOrigin } })).toMatchObject({ status: 'rejected' });
            await db.machine.update({ where: { id: machine.id }, data: {
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } } } });
            const unsupported = await app.inject({ method: 'POST', url, headers, payload: { ...payload, localId: randomUUID() } });
            expect(unsupported.statusCode).toBe(400);
            expect(unsupported.json()).toMatchObject({ code: 'session_input_target_update_required' });
            await db.machine.update({ where: { id: machine.id }, data: { operationProtocolCapabilities } });
            const active = await db.session.update({ where: { id: target.id }, data: { active: true, lastActiveAt: new Date() } });
            const publisherAuthority = { accountId: account.id, machineId: machine.id, sessionId: target.id, committedFence: active.lastActiveAt };
            const claim = await materializeNextPendingMessage({ actorUserId: account.id, sessionId: target.id, publisherAuthority,
                deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
            expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
            const finalContent = encryptionMode === 'plain' ? { ...plainContent, v: { ...plainContent.v,
                meta: { ...withSessionInputAuthorityV1(plainContent.v.meta, settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default',
                    inputAdmissionReceipt: original.inputAdmissionReceipt })),
                    [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request, requestedProvenance: null,
                        inputAdmissionReceipt: original.inputAdmissionReceipt }) } } } : { t: 'encrypted' as const, c: 'settled-human-authority' };
            const settlement = { actorUserId: account.id, sessionId: target.id, localId, publisherAuthority,
                decision: { kind: 'admit' as const, finalContent, validation: { reply: { mode: 'return' as const, humanOrigin } } } };
            expect(await settlePendingInputAdmission({ ...settlement, decision: { ...settlement.decision,
                validation: { reply: { mode: 'return', humanOrigin: { sessionId: target.id } } } } })).toMatchObject({ ok: false, error: 'conflict' });
            expect(await settlePendingInputAdmission(settlement)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
            const acceptedTurnId = encryptionMode === 'e2ee' ? 'human-answer-turn' : undefined;
            if (acceptedTurnId) {
                const committed = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId } } });
                for (const action of ['begin', 'complete'] as const) expect(await applySessionTurnMutation({ actorUserId: account.id,
                    authentication, mutation: { v: 1, sessionId: target.id, turnId: acceptedTurnId, mutationId: randomUUID(), action,
                        observedAt: Date.now(), transcriptAnchors: { userMessageSeqs: [committed.seq] } } })).toMatchObject({ ok: true });
                await db.sessionPendingMessage.delete({ where: { id: original.id } });
            } else {
                expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: target.id, localId,
                    publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
            }
            expect(await settlePendingInputAdmission({ ...settlement, decision: { ...settlement.decision,
                validation: { reply: { mode: 'return', humanOrigin: { sessionId: target.id } } } } })).toMatchObject({ ok: false, error: 'conflict' });
            expect(await db.sessionMessage.count({ where: { sessionId: source.id } })).toBe(0);
            const recover = () => app.inject({ method: 'GET', url: `/v2/machines/${machine.id}/session-message-replies/pending`, headers });
            expect((await recover()).json()).toMatchObject({ entries: [{ requestSessionId: target.id, requestLocalId: localId,
                progress: { humanOrigin, outcome: { kind: 'terminal_no_result' } } }] });
            expect((await app.inject({ method: 'POST', url: `/v2/sessions/${target.id}/messages/by-local-id/${localId}/reply`, headers,
                payload: { kind: 'release' } })).json()).toMatchObject({ ok: true, progress: { disposition: 'return_pending' } });
            const returnedInputLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId, acceptedTurnId });
            const acknowledge = (receipt = { requestSessionId: target.id, requestLocalId: localId, returnedInputLocalId }) =>
                inTx(tx => mutateSessionMessageReplyForMachineInTx(tx, { accountId: account.id,
                installationId: machine.installationId!, authentication, mutation: { v: 1, machineId: machine.id,
                    requestSessionId: receipt.requestSessionId, requestLocalId: receipt.requestLocalId,
                    operation: { kind: 'returned', returnedInputLocalId: receipt.returnedInputLocalId } } }));
            expect(await acknowledge()).toMatchObject({ ok: false, error: 'conflict' });
            await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: source.id, data: 'encrypted' } });
            if (encryptionMode === 'plain') {
                await db.session.update({ where: { id: source.id }, data: { active: true,
                    lastActiveAt: new Date(), metadata: JSON.stringify({ machineId: machine.id }) } });
                const laterLocalId = 'later-request';
                expect((await app.inject({ method: 'POST', url, headers, payload: { ...payload, localId: laterLocalId,
                    content: { t: 'plain', v: { ...plainContent.v, content: { type: 'text', text: 'Start a task' } } } } })).statusCode).toBe(200);
                expect(await materializeNextPendingMessage({ actorUserId: account.id, sessionId: target.id, publisherAuthority,
                    deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
                    .toMatchObject({ didMaterialize: true, message: { localId: laterLocalId } });
                expect((await app.inject({ method: 'POST', url: `${url}/${laterLocalId}/delivery/block`, headers, payload: {
                    reason: 'provider_rejected_before_acceptance',
                    runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                        code: 'provider_request_rejected', occurredAt: Date.now(),
                        failureCause: { phase: 'turn_start', failureReason: 'unclassified_provider_error', providerErrorCode: -32000 } },
                } })).json()).toMatchObject({ ok: true });
                expect((await recover()).json()).toMatchObject({ entries: [
                    { requestLocalId: localId, progress: { outcome: { kind: 'terminal_no_result' } } },
                    { requestLocalId: laterLocalId, progress: { outcome: { kind: 'failed' } } },
                ] });

                const { recoverSessionMessageRepliesForMachine } = await vi.importActual<{
                    recoverSessionMessageRepliesForMachine(input: Readonly<{ machineId: string; serverId: string;
                        credentials: { token: string; encryption: null }; signal: AbortSignal; isCurrent: () => Promise<boolean>;
                        machineAdmissionTransport: (request: unknown) => Promise<SessionInputEnqueueResultV1>;
                        markReturned: (receipt: Parameters<typeof acknowledge>[0]) => Promise<SessionMessageReplyMutationResultV1>;
                    }>): Promise<void>;
                }>('../../../../../../cli/src/session/services/sessionMessageReply');
                const { runWithServerHttpBaseUrl } = await vi.importActual<{
                    runWithServerHttpBaseUrl<T>(origin: string, run: () => Promise<T>): Promise<T>;
                }>('../../../../../../cli/src/api/client/serverHttpBaseUrl');
                const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
                    const { pathname, search } = new URL(url);
                    const response = await app.inject({ method: 'GET', url: pathname + search, headers });
                    expect(response.statusCode, response.body).toBe(200);
                    return { status: response.statusCode, data: response.json() };
                });
                try {
                    const drain = () => runWithServerHttpBaseUrl('http://return-recovery.test', () => recoverSessionMessageRepliesForMachine({
                        machineId: machine.id, serverId: 'return-recovery', credentials: { token: 'fixture', encryption: null },
                        signal: new AbortController().signal, isCurrent: async () => true,
                        machineAdmissionTransport: async request => SessionInputEnqueueResultV1Schema.parse(await enqueuePendingMessageByAuthenticatedMachine({
                            ...SessionPendingEnqueueByMachineRequestV1Schema.parse(request), accountId: account.id, sourceMachineId: machine.id,
                        })),
                        markReturned: acknowledge,
                    }));
                    await drain();
                    await drain();
                } finally {
                    get.mockRestore();
                }
                expect(await db.sessionPendingMessage.findMany({ where: { sessionId: source.id }, select: { localId: true },
                    orderBy: { localId: 'asc' } })).toEqual([
                    returnedInputLocalId, deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId: laterLocalId }),
                ].sort().map(id => ({ localId: id })));
            } else {
                const deliverReturn = () => enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id,
                    sourceMachineId: machine.id, targetMachineId: machine.id, sessionId: source.id, localId: returnedInputLocalId,
                    content: { t: 'encrypted', c: 'returned-information' }, requestedAction: { v: 1, kind: 'enqueue' } });
                expect(await deliverReturn()).toMatchObject({ status: 'accepted' });
                expect(await acknowledge()).toMatchObject({ ok: true });
                expect(await deliverReturn()).toMatchObject({ status: 'alreadyAccepted' });
            }
            expect(await acknowledge()).toMatchObject({ ok: true, progress: { disposition: 'returned', humanOrigin, returnedInputLocalId } });
            expect((await recover()).json()).toMatchObject({ entries: [] });
            await db.session.update({ where: { id: source.id }, data: { archivedAt: new Date() } });
            expect((await app.inject({ method: 'GET', url: `/v2/sessions/${target.id}/messages/by-local-id/${localId}/reply`, headers })).json())
                .toMatchObject({ status: 'unavailable' });
            expect(await settlePendingInputAdmission(settlement)).toMatchObject({ ok: true,
                result: { status: 'alreadyAccepted', localId } });
        });
    });

    it.each(['plain', 'e2ee'] as const)('returns a shared Session answer to the authenticated Agent source (%s)', async encryptionMode => {
        const { openSessionStoredContent, sealSessionStoredContent } = await import('../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec');
        const [requester, colleague] = await Promise.all([0, 1].map(async () => {
            const keys = tweetnacl.box.keyPair();
            return db.account.create({ data: { ...createSignedAccountContentBinding(keys.publicKey),
                encryptionMode, machineDriveReach: { kind: 'any' } } });
        }));
        const makeSession = async (accountId: string) => {
            const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId,
                kind: 'persistent', driveReach: { kind: 'any' }, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] },
                    sessionMessageReply: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
                metadata: encryptionMode === 'plain' ? encodePlainMachineStoredContent({ host: 'host', platform: 'linux',
                    happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }) : 'encrypted',
                ...(encryptionMode === 'plain' ? { dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } : {}),
            } });
            const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode, metadata: '{}', active: true, lastActiveAt: new Date() } });
            await db.accessKey.create({ data: { accountId, machineId: machine.id, sessionId: session.id, data: 'fixture' } });
            const codec = encryptionMode === 'plain' ? { mode: 'plain' as const }
                : { mode: 'e2ee' as const, ctx: { encryptionKey: tweetnacl.randomBytes(32), encryptionVariant: 'dataKey' as const } };
            return { machine, session, codec };
        };
        const { session: source, machine: sourceMachine, codec: sourceCodec } = await makeSession(requester.id);
        const { session: target, machine: targetMachine, codec: targetCodec } = await makeSession(colleague.id);
        const grantData = { principalKind: 'account', sessionId: target.id,
            createdByAccountId: colleague.id, accountId: requester.id, accessLevel: 'edit' } as const;
        const grant = await db.sessionGrant.create({ data: grantData });
        const sourceTurn = randomUUID();
        expect(await applySessionTurnMutation({ actorUserId: requester.id, authentication, mutation: { v: 1,
            sessionId: source.id, turnId: sourceTurn, mutationId: randomUUID(), action: 'begin', observedAt: Date.now() } })).toMatchObject({ ok: true });
        const reply = { mode: 'return' as const, sourceSession: { sourceSessionId: source.id, sourceTurnId: sourceTurn, via: 'action' as const } };
        const request = buildTrustedHostSessionInputAdmissionV1('agent').request;
        const plainQuestion = { t: 'plain' as const, v: { role: 'user',
            content: { type: 'text', text: 'What did you find?' }, meta: withSessionInputRequestV1({}, request) } };
        const content = sealSessionStoredContent({ ...targetCodec, payload: plainQuestion.v });
        const localId = randomUUID();
        await withAuthenticatedTestApp(app => {
            app.addHook('preHandler', async req => {
                if (req.headers['x-test-agent-action'] !== 'true') return;
                // This boundary supplies the same verified origin as Action authorization.
                req.externalActionExecutionAuthorized = true;
                req.externalActionInputConstraints = { models: null, permissionModes: null };
                req.externalActionExecutionAuthorizationBinding = { accountId: requester.id,
                    sessionActionOrigin: { caller: { sessionId: source.id } },
                    sessionActionSource: { machineId: sourceMachine.id, installationId: sourceMachine.installationId },
                } as never;
            });
            sessionPendingRoutes(app);
            registerSessionMessageRoutes(app);
            machinesRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': requester.id };
            const agentHeaders = { ...headers, 'x-test-auth-token-kind': 'terminal', 'x-test-agent-action': 'true' };
            const submit = (body: { localId: string; reply?: typeof reply }, authHeaders = agentHeaders) => app.inject({
                method: 'POST', url: `/v2/sessions/${target.id}/pending`, headers: authHeaders,
                payload: { content, requestedAction: { v: 1, kind: 'enqueue' }, ...body },
            });
            const forged = await submit({ localId: randomUUID(), reply: { ...reply,
                sourceSession: { ...reply.sourceSession, sourceSessionId: target.id } } });
            expect(forged.statusCode).toBe(400);
            const readOnly = await db.sessionGrant.update({ where: { id: grant.id }, data: { accessLevel: 'view' } });
            expect((await submit({ localId: randomUUID(), reply })).statusCode).toBe(404);
            await db.sessionGrant.update({ where: { id: readOnly.id }, data: { accessLevel: 'edit' } });
            const accepted = await submit({ localId, reply });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.body).not.toContain(source.id);
            const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId } } });
            expect(pending).toMatchObject({ authorAccountId: requester.id,
                inputAdmissionReceipt: { issuer: 'authenticatedAccount', actorAccountId: requester.id },
                replyProgress: { ...reply, disposition: 'observing' } });
            const mutateSource = (turnId: string, mutation: { action: 'wait' | 'complete' } |
                { action: 'begin'; transcriptAnchors: { continuesTurnId: string } }) =>
                applySessionTurnMutation({ actorUserId: requester.id, authentication, mutation: {
                    v: 1, sessionId: source.id, turnId, mutationId: randomUUID(), observedAt: Date.now(), ...mutation,
                } });
            expect(await mutateSource(sourceTurn, { action: 'wait' })).toMatchObject({ ok: true });
            const readPendingReply = () => db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: target.id, localId } },
            });
            expect(await readPendingReply()).toMatchObject({ replyProgress: { disposition: 'observing' } });
            const continuation = randomUUID();
            expect(await mutateSource(continuation, { action: 'begin',
                transcriptAnchors: { continuesTurnId: sourceTurn } })).toMatchObject({ ok: true });
            expect(await readPendingReply()).toMatchObject({ replyProgress: { disposition: 'observing' } });
            expect(await mutateSource(continuation, { action: 'complete' })).toMatchObject({ ok: true });
            expect(await readPendingReply()).toMatchObject({ replyProgress: { disposition: 'return_pending' } });
            const settledContent = sealSessionStoredContent({ ...targetCodec, payload: { ...plainQuestion.v, meta: {
                ...withSessionInputAuthorityV1(plainQuestion.v.meta,
                    settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: pending.inputAdmissionReceipt })),
                [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({
                    request, requestedProvenance: null, inputAdmissionReceipt: pending.inputAdmissionReceipt }),
            } } });
            const targetPublisher = { accountId: colleague.id, machineId: targetMachine.id, sessionId: target.id, committedFence: target.lastActiveAt };
            const delivery = { actorUserId: colleague.id, sessionId: target.id, publisherAuthority: targetPublisher };
            const claim = await materializeNextPendingMessage({ ...delivery, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
            expect(claim, JSON.stringify({ claim, pending: { status: pending.status, deliveryState: pending.deliveryState,
                providerAction: pending.providerAction, requestedAction: pending.requestedAction } })).toMatchObject({
                ok: true, didMaterialize: true, message: { localId } });
            expect(await settlePendingInputAdmission({ ...delivery, localId, decision: { kind: 'admit',
                finalContent: settledContent } }))
                .toMatchObject({ ok: true, result: { status: 'accepted', localId } });
            const committed = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId } } });
            const targetTurn = randomUUID();
            expect(await applySessionTurnMutation({ actorUserId: colleague.id, authentication, mutation: { v: 1,
                sessionId: target.id, turnId: targetTurn, mutationId: randomUUID(), action: 'begin', observedAt: Date.now(),
                transcriptAnchors: { userMessageSeqs: [committed.seq] } } })).toMatchObject({ ok: true });
            expect(await resolveAcceptedPendingDelivery({ ...delivery, localId, acceptedTurn: { kind: 'newTurn', turnId: targetTurn },
                acceptedDelivery: encryptionMode === 'plain' ? { t: 'plain', v: { v: 1, acceptedAtMs: Date.now(),
                    delivery: { kind: 'newTurn', turnId: targetTurn } } } : { t: 'encrypted', c: 'accepted-question' } }))
                .toMatchObject({ ok: true, didResolve: true });

            const read = (accountId: string) => app.inject({ method: 'GET', url: `/v2/sessions/${target.id}/messages/by-local-id/${localId}/reply`,
                headers: { 'x-test-user-id': accountId } });
            const inventory = (accountId: string, machineId: string) => app.inject({ method: 'GET',
                url: `/v2/machines/${machineId}/session-message-replies/pending`, headers: { 'x-test-user-id': accountId } });
            await db.sessionGrant.delete({ where: { id: grant.id } });
            expect([403, 404]).toContain((await submit({ localId: randomUUID(), reply })).statusCode);
            expect((await read(requester.id)).body).not.toContain(source.id);

            const answeringView = (await read(colleague.id)).json();
            expect(answeringView).toMatchObject({ status: 'available', progress: { acceptedTurnId: targetTurn } });
            expect(JSON.stringify(answeringView)).not.toContain(source.id);
            const socket = createAuthenticatedFakeSocket();
            sessionUpdateHandler(colleague.id, socket as never, { connectionType: 'session-scoped', socket, userId: colleague.id, sessionId: target.id } as never,
                { presence: createSessionPublisherPresence(), binding: { accountId: colleague.id, machineId: targetMachine.id, sessionId: target.id } });
            const answerText = 'The integration is ready.';
            const answerWrite = await createSessionMessage({ inputAdmission: 'transcriptOnly', actorUserId: colleague.id,
                sessionId: target.id, publisherAuthority: targetPublisher, messageRole: 'agent',
                localId: deriveSessionMessageReplyAnswerLocalIdV1({ sessionId: target.id, localId, acceptedTurnId: targetTurn }),
                content: sealSessionStoredContent({ ...targetCodec, payload: { role: 'agent', content: { type: 'text', text: answerText } } }) });
            if (!answerWrite.ok) throw new Error(`The target publisher could not write its answer: ${answerWrite.error}`);
            const answer = answerWrite.message;
            const answerPayload = { role: 'agent', content: { type: 'text', text: answerText } };
            await getSocketHandler(socket, 'session-runtime-activity-snapshot')({ sessionId: target.id, mutationId: randomUUID(),
                snapshot: { state: 'idle', activeCount: 0 } }, () => {});
            let acknowledgement: unknown;
            await getSocketHandler(socket, SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1)({ v: 1, sessionId: target.id,
                requestSessionId: target.id, requestLocalId: localId, operation: { kind: 'fulfill', turnId: targetTurn,
                    outcome: { kind: 'answer', result: { sessionId: target.id, messageId: answer.id } } } },
                (value: unknown) => { acknowledgement = value; });
            expect(acknowledgement).toMatchObject({ ok: true });
            expect(JSON.stringify(acknowledgement)).not.toContain(source.id);
            const answeredView = (await read(colleague.id)).json();
            expect(answeredView).toMatchObject({ status: 'available', progress: { outcome: { kind: 'answer' } } });
            expect(JSON.stringify(answeredView)).not.toContain(source.id);
            expect((await inventory(colleague.id, targetMachine.id)).json()).toMatchObject({ entries: [] });
            expect((await inventory(requester.id, sourceMachine.id)).json()).toMatchObject({ entries: [] });

            await db.sessionGrant.create({ data: grantData });
            const entries = (await inventory(requester.id, sourceMachine.id)).json().entries;
            expect(entries).toEqual([expect.objectContaining({ requestSessionId: target.id, requestLocalId: localId,
                progress: expect.objectContaining({ sourceSession: reply.sourceSession, acceptedTurnId: targetTurn,
                    disposition: 'return_pending', outcome: { kind: 'answer', result: { sessionId: target.id, messageId: answer.id } } }) })]);
            const entry = entries[0]!;
            const { requestSessionId, requestLocalId, progress } = entry;
            const returnedLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: requestSessionId,
                localId: requestLocalId, acceptedTurnId: progress.acceptedTurnId });
            const returnedAnswer = { requestSessionId, requestLocalId, senderSessionId: progress.outcome.result.sessionId,
                outcome: progress.outcome.kind, delivery: 'next_turn' as const };
            const returnedRequest = { ...buildTrustedHostSessionInputAdmissionV1('agent').request, returnedAnswer };
            const originalAnswer = openSessionStoredContent({ ...targetCodec, content: answer.content });
            expect(originalAnswer).toMatchObject(answerPayload);
            const returnPayload = { ...plainQuestion.v, content: answerPayload.content,
                meta: withSessionInputRequestV1({}, returnedRequest) };
            const sealedReturn = sealSessionStoredContent({ ...sourceCodec, payload: returnPayload });
            const destination = progress.sourceSession.sourceSessionId;
            expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: requester.id, sourceMachineId: sourceMachine.id,
                targetMachineId: sourceMachine.id, sessionId: destination, localId: returnedLocalId,
                content: sealedReturn,
                requestedAction: { v: 1, kind: 'enqueue' } })).toMatchObject({ status: 'accepted' });
            expect(await inTx(tx => mutateSessionMessageReplyForMachineInTx(tx, { accountId: requester.id,
                installationId: sourceMachine.installationId!, authentication, mutation: { v: 1, machineId: sourceMachine.id,
                    requestSessionId, requestLocalId, operation: { kind: 'returned', returnedInputLocalId: returnedLocalId } } })))
                .toMatchObject({ ok: true, progress: { disposition: 'returned' } });
            const sourceRead = (accountId: string) => app.inject({ method: 'GET', url: `/v2/sessions/${source.id}/pending`,
                headers: { 'x-test-user-id': accountId } });
            const ownPending = await sourceRead(requester.id);
            expect(ownPending.statusCode, ownPending.body).toBe(200);
            const pendingInputs = ownPending.json().pending;
            expect(pendingInputs).toEqual([expect.objectContaining({ localId: returnedLocalId, status: 'queued', content: sealedReturn })]);
            expect(openSessionStoredContent({ ...sourceCodec, content: pendingInputs[0].content })).toMatchObject(returnPayload);
            expect((await sourceRead(colleague.id)).statusCode).toBe(404);
            const sourceTurns = await db.sessionTurn.findMany({ where: { sessionId: source.id }, select: { turnId: true } });
            expect(sourceTurns.map(row => row.turnId).sort()).toEqual([sourceTurn, continuation].sort());
            expect((await inventory(requester.id, sourceMachine.id)).json()).toMatchObject({ entries: [] });
        });
    });

    it('admits a human Ask for the requester’s Session on a restricted Machine and gives recovery to the requester', async () => {
        const [requester, custodian] = await Promise.all(['requester', 'custodian'].map(() =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const [source, target] = await Promise.all(['source', 'target'].map(() =>
            db.session.create({ data: { accountId: requester.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } })));
        const [restrictedMachine, requesterMachine] = await Promise.all([custodian.id, requester.id].map(accountId =>
            db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId, kind: 'persistent',
                accessClass: accountId === custodian.id ? 'restricted' : 'full',
                metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1 } })));
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: restrictedMachine.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
        await db.accessKey.create({ data: { accountId: requester.id, machineId: restrictedMachine.id, sessionId: target.id, data: 'fixture-key' } });
        const binding = { accountId: requester.id, machineId: restrictedMachine.id, sessionId: target.id };
        expect(await inTx(tx => resolveMachineAdmissionInTx(tx, { actorAccountId: requester.id, machineId: restrictedMachine.id })))
            .toMatchObject({ kind: 'admitted', custodianAccountId: custodian.id, role: 'use' });
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error(`Restricted publisher did not register: ${JSON.stringify(registered)}`);
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };

        const humanOrigin = { sessionId: source.id };
        const reply = { mode: 'return' as const, humanOrigin };
        const request: SessionInputRequestV1 = { ...buildTrustedHostSessionInputAdmissionV1('ui').request, replyIntent: reply };
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'What did you find?' },
            meta: withSessionInputRequestV1({}, request) } };
        const localId = randomUUID();
        await withAuthenticatedTestApp(app => { sessionPendingRoutes(app); machinesRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': requester.id };
            const accepted = await app.inject({ method: 'POST', url: `/v2/sessions/${target.id}/pending`, headers,
                payload: { localId, content, requestedAction: { v: 1, kind: 'send_now' }, reply } });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId } } });
            expect(original.inputAdmissionReceipt).toMatchObject({ issuer: 'authenticatedAccount', actorAccountId: requester.id,
                admittedTarget: { ...binding, installationId: restrictedMachine.installationId } });
            const delivery = { actorUserId: requester.id, sessionId: target.id, publisherAuthority };
            expect(await materializeNextPendingMessage({ ...delivery, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready',
                foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
            const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default',
                inputAdmissionReceipt: original.inputAdmissionReceipt });
            const finalContent = { ...content, v: { ...content.v, meta: { ...withSessionInputAuthorityV1(content.v.meta, authority),
                [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request, requestedProvenance: null,
                    inputAdmissionReceipt: original.inputAdmissionReceipt }) } } };
            expect(await settlePendingInputAdmission({ ...delivery, localId, decision: { kind: 'admit', finalContent,
                validation: { reply } } })).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
            expect(await resolveAcceptedPendingDelivery({ ...delivery, localId })).toMatchObject({ ok: true, didResolve: true });

            const pendingReplies = (machineId: string, accountId: string) => app.inject({ method: 'GET',
                url: `/v2/machines/${machineId}/session-message-replies/pending`, headers: { 'x-test-user-id': accountId } });
            expect((await pendingReplies(requesterMachine.id, requester.id)).json()).toMatchObject({ entries: [{
                requestSessionId: target.id, requestLocalId: localId, progress: { humanOrigin, outcome: { kind: 'terminal_no_result' } },
            }] });
            expect((await pendingReplies(restrictedMachine.id, custodian.id)).json()).toMatchObject({ entries: [] });
        });
    });

    it('binds an asserted primary causal input to its real turn user-message anchors', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        for (const seq of [1, 2, 3]) await db.sessionMessage.create({ data: { sessionId: session.id, localId: `causal-${seq}`, seq,
            messageRole: 'user', content: { t: 'plain', v: {} } } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: 'primary-cause', status: 'in_progress',
            startedAt: BigInt(Date.now()), updatedAt: BigInt(Date.now()),
            transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, userMessageSeqs: [1, 2] }) } });
        const source = { sourceSessionId: session.id, sourceTurnId: 'primary-cause', via: 'action' as const };
        const current = (sourceInputId?: string) => inTx(tx => isSessionInputSourceCurrentInTx(tx, account.id,
            { ...source, ...(sourceInputId ? { sourceInputId } : {}) }));
        expect(await current('causal-1')).toBe(true);
        expect(await current('causal-2')).toBe(true);
        expect(await current('causal-3')).toBe(false);
        expect(await current('missing-input')).toBe(false);
        expect(await current()).toBe(true);
    });

    it.each(['audience', 'mute', 'local command'] as const)('finishes an admitted Discussion original (%s)', async change => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const target = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'discussion-host' }), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] }, sessionMessageReply: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: target.id, data: 'fixture-key' } });
        const binding = { accountId: account.id, machineId: machine.id, sessionId: target.id };
        const registered = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registered.status !== 'registered') throw new Error('Expected the Discussion receiver publisher to register');
        const publisherAuthority = { ...binding, committedFence: registered.committedFence };
        const document = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Original question' }] };
        const created = await createDiscussion({ authentication, actorAccountId: account.id, request: buildDiscussionMutationRequestBodyV1({
            kind: 'create', creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Admitted Discussion' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: document }, authoredContent: document, mentionedAccountIds: [] },
        }) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: account.id, discussionId,
            request: { participant: { kind: 'session', sessionId: target.id } } })).toMatchObject({ ok: true });
        const question = async () => {
            const posted = await postDiscussionMessage({ authentication, actorAccountId: account.id, discussionId, request: {
                localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant: { kind: 'session', sessionId: target.id } }] } },
                mentionedAccountIds: [], mentionedSessionIds: [target.id],
            } });
            if (!posted.ok) throw new Error(posted.error);
            return posted.value.message;
        };
        const inputFor = (message: { id: string; seq: number }) => {
            const discussion = { discussionId, messageId: message.id, throughSeq: message.seq, participantSessionId: target.id };
            const reply = { mode: 'return' as const, discussion };
            const request: SessionInputRequestV1 = { ...buildTrustedHostSessionInputAdmissionV1('agent').request,
                discussionAddressing: discussion, replyIntent: { mode: 'return' } };
            const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text',
                text: change === 'local command' ? '/compact' : 'Discuss the question' },
                meta: withSessionInputRequestV1({}, request) } };
            return { request, input: { accountId: account.id, sourceMachineId: machine.id, targetMachineId: machine.id,
                sessionId: target.id, localId: deriveDiscussionFollowInputLocalIdV1(discussion),
                requestedAction: { v: 1 as const, kind: 'enqueue' as const }, content, reply } };
        };
        const { request, input } = inputFor(await question());
        expect(await enqueuePendingMessageByAuthenticatedMachine(input)).toMatchObject({ status: 'accepted' });
        const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: target.id, localId: input.localId } } });
        const finalContent = { ...input.content, v: { ...input.content.v, meta: {
            ...withSessionInputAuthorityV1(input.content.v.meta, settleSessionInputRequestV1({ request,
                currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: original.inputAdmissionReceipt })),
            [SESSION_MESSAGE_PROVENANCE_META_KEY]: settleSessionMessageProvenanceV1({ request,
                requestedProvenance: null, inputAdmissionReceipt: original.inputAdmissionReceipt }),
        } } };
        expect(await materializeNextPendingMessage({ actorUserId: account.id, sessionId: target.id, publisherAuthority,
            deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({ ok: true, didMaterialize: true });
        const settlement = { actorUserId: account.id, sessionId: target.id, localId: input.localId, publisherAuthority,
            decision: { kind: 'admit' as const, finalContent, validation: { reply: input.reply } } };
        expect(await settlePendingInputAdmission({ ...settlement, decision: { ...settlement.decision,
            validation: { reply: { ...input.reply, discussion: { ...input.reply.discussion, messageId: randomUUID() } } } } }))
            .toMatchObject({ ok: false, error: 'conflict' });
        const next = inputFor(await question());
        if (change === 'audience') {
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: target.id, createdByAccountId: account.id,
                accountId: outsider.id, accessLevel: 'view' } });
        } else if (change === 'mute') {
            expect(await changeDeliveryMute({ accountId: account.id, receiver: { kind: 'session', sessionId: target.id },
                scope: { kind: 'source', source: { kind: 'discussion', discussionId } }, operation: 'set', authentication }))
                .toMatchObject({ ok: true });
        }
        expect(await settlePendingInputAdmission(settlement)).toMatchObject({ ok: true, result: { status: 'accepted', localId: input.localId } });
        expect(await db.sessionMessage.count({ where: { sessionId: target.id, localId: input.localId } })).toBe(1);
        if (change === 'local command') {
            expect(await resolveAcceptedPendingDelivery({ actorUserId: account.id, sessionId: target.id, localId: input.localId,
                publisherAuthority })).toMatchObject({ ok: true, didResolve: true });
            const localId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId: input.localId });
            const publishReturn = () => postDiscussionMessage({ authentication, actorAccountId: account.id, discussionId,
                producer: { v: 1, kind: 'agent', sessionId: target.id },
                replyReturn: { serverId: 'home', requestLocalId: input.localId }, terminalReturn: true,
                request: { localId, content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'No result' }] } },
                    mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: input.reply.discussion.messageId } },
            });
            expect(await publishReturn()).toMatchObject({ ok: true, value: { message: { producerV1: {
                replyReturn: { outcome: 'terminal_no_result' },
            } } } });
            expect((await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: {
                sessionId: target.id, localId: input.localId,
            } } })).replyProgress).toMatchObject({ disposition: 'returned', returnedInputLocalId: localId });
        } else {
            expect(await enqueuePendingMessageByAuthenticatedMachine(next.input)).toMatchObject({ status: 'rejected' });
        }
    });

    it('advertises the registered operation and treats an old input as having no reply obligation', async () => {
        const account = await db.account.create({ data: { publicKey: 'reply-route-owner', encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'reply-route-session', encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionMessage.create({ data: { sessionId: session.id, localId: 'old-input', seq: 1,
            messageRole: 'user', content: { t: 'plain', v: { text: 'old input' } } } });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const capability = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/messages/reply-capability`, headers });
            expect(capability.statusCode).toBe(200);
            expect(capability.json()).toEqual({ v: 1, protocolVersions: [1] });
            const result = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/messages/by-local-id/old-input/reply`, headers });
            expect(result.statusCode).toBe(200);
            expect(result.json()).toEqual({ v: 1, status: 'none' });
        });
    });

    it.each(['plain', 'e2ee'] as const)('wakes only the original reply Machine when its Session opens (%s)', async encryptionMode => {
        const keys = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode, metadata: '{}' } });
        const receiver = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const sockets = await Promise.all([0, 1].map(async () => {
            const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
                metadata: 'encrypted-metadata', dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes,
                })) } });
            const socket = createAuthenticatedFakeSocket({ id: randomUUID() });
            const connection = { connectionType: 'machine-scoped' as const, userId: account.id, machineId: machine.id,
                socket: socket as unknown as Socket };
            eventRouter.addConnection(account.id, connection);
            onTestFinished(() => eventRouter.removeConnection(account.id, connection));
            return { machine, socket };
        }));
        const [original, other] = sockets;
        expect(await inTx(tx => resolveMachineAdmissionInTx(tx, { actorAccountId: account.id, machineId: original!.machine.id })))
            .toMatchObject({ kind: 'admitted' });
        const requestLocalId = 'original-ask';
        const sourceSession = { sourceSessionId: source.id, sourceTurnId: 'original-ask-turn', via: 'action' } as const;
        const receipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedMachine',
            admittedTarget: { homeId: await getOrCreateServerIdentityId(), accountId: account.id, sessionId: receiver.id,
                machineId: original!.machine.id, installationId: original!.machine.installationId! } });
        await db.sessionMessage.create({ data: {
            sessionId: receiver.id, localId: requestLocalId, seq: 1, messageRole: 'user', content: { t: 'plain', v: {} },
            authorAccountId: account.id, inputAdmissionReceipt: receipt, replyTargetMachineId: original!.machine.id,
            replySourceSessionId: source.id, replySourceTurnId: sourceSession.sourceTurnId, replyDisposition: 'return_pending',
            replyProgress: SessionMessageReplyProgressV1Schema.parse({ v: 1, mode: 'return', disposition: 'return_pending',
                sourceSession, acceptedTurnId: 'reply-turn', outcome: { kind: 'pass' } }),
        } });
        await publishSessionOnline({ sessionId: source.id, accountId: account.id, activeAt: Date.now() });
        const hint = { type: 'session-message-reply-pending-v1', v: 1, sessionId: receiver.id, requestLocalId };
        if (encryptionMode === 'plain') expect(original!.socket.emit).toHaveBeenCalledWith('ephemeral', hint);
        else expect(original!.socket.emit).not.toHaveBeenCalledWith('ephemeral', hint);
        expect(other!.socket.emit).not.toHaveBeenCalledWith('ephemeral', hint);
    });

    it('exposes only the owning Machine original-custody recovery page', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const url = `/v2/machines/${machine.id}/session-message-replies/pending`;
            const result = await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': account.id } });
            expect(result.statusCode).toBe(200);
            expect(result.json()).toEqual({ v: 1, entries: [], nextAfter: null });
            expect((await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': other.id } })).statusCode).toBe(404);
        });
    });

    it('recovers only the requester Account originals on an admitted shared Machine and retains them after grant removal', async () => {
        const [alice, bob] = await Promise.all([0, 1].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: alice.id, kind: 'persistent',
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } });
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: alice.id, machineId: machine.id,
            principal: { kind: 'account', accountId: bob.id }, level: 'view' }));
        expect(await inTx(tx => resolveMachineAdmissionInTx(tx, { actorAccountId: bob.id, machineId: machine.id })))
            .toMatchObject({ kind: 'admitted', actorAccountId: bob.id, custodianAccountId: alice.id, role: 'use' });
        const session = await db.session.create({ data: { accountId: bob.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const created = await createDiscussion({ authentication, actorAccountId: bob.id, request: buildDiscussionMutationRequestBodyV1({
            kind: 'create', creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Bob question' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Start' }] } },
                authoredContent: { v: 1, parts: [{ t: 'text', text: 'Start' }] }, mentionedAccountIds: [] },
        }) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: bob.id, discussionId,
            request: { participant: { kind: 'session', sessionId: session.id } } })).toMatchObject({ ok: true });
        const question = await postDiscussionMessage({ authentication, actorAccountId: bob.id, discussionId,
            request: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant: { kind: 'session', sessionId: session.id } }] } },
                mentionedAccountIds: [], mentionedSessionIds: [session.id] } });
        if (!question.ok) throw new Error(question.error);
        const progress = await inTx(tx => createSessionInputReplyProgressInTx(tx, { accountId: bob.id, reply: { mode: 'return',
            discussion: { discussionId, messageId: question.value.message.id, throughSeq: question.value.message.seq, participantSessionId: session.id } } }));
        if (!progress) throw new Error('Missing original Discussion obligation');
        const localId = randomUUID();
        const receipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedMachine',
            admittedTarget: { homeId: await getOrCreateServerIdentityId(), accountId: bob.id, sessionId: session.id,
                machineId: machine.id, installationId: machine.installationId! } });
        await db.sessionMessage.create({ data: { sessionId: session.id, localId, seq: 1, messageRole: 'user', content: { t: 'plain', v: {} },
            inputAdmissionReceipt: receipt, replyTargetMachineId: machine.id,
            replyDisposition: 'return_pending', replyProgress: { ...progress, acceptedTurnId: 'bob-turn' } } });
        const machineSocket = createAuthenticatedFakeSocket({ id: randomUUID() });
        // Socket.IO is the network boundary; the real router must select the custodian's room.
        const connection = { connectionType: 'machine-scoped' as const, userId: alice.id, machineId: machine.id,
            socket: machineSocket as unknown as Socket };
        eventRouter.addConnection(alice.id, connection);
        onTestFinished(() => eventRouter.removeConnection(alice.id, connection));
        await inTx(tx => projectSessionInputRepliesFromTurnInTx(tx, { sessionId: session.id, turnId: 'bob-turn', status: 'cancelled',
            transcriptAnchorsJson: JSON.stringify({ userMessageSeqs: [1] }) }));
        await vi.waitFor(() => expect(machineSocket.emit).toHaveBeenCalledWith('ephemeral', { type: 'session-message-reply-pending-v1', v: 1,
            sessionId: session.id, requestLocalId: localId }));
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const url = `/v2/machines/${machine.id}/session-message-replies/pending`;
            const own = await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': bob.id } });
            expect(own.statusCode).toBe(200);
            expect(own.json()).toMatchObject({ entries: [{ requestSessionId: session.id, requestLocalId: localId, progress: { outcome: { kind: 'cancelled' } } }] });
            expect((await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': alice.id } })).json()).toMatchObject({ entries: [] });
            expect(await inTx(tx => mutateSessionMessageReplyForMachineInTx(tx, { accountId: alice.id,
                installationId: machine.installationId!, authentication,
                mutation: { v: 1, machineId: machine.id, requestSessionId: session.id, requestLocalId: localId,
                    operation: { kind: 'returned', returnedInputLocalId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId: session.id, localId, acceptedTurnId: 'bob-turn' }) } } })))
                .toMatchObject({ ok: false, error: 'forbidden' });
            await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: alice.id, machineId: machine.id,
                principal: { kind: 'account', accountId: bob.id } }));
            expect((await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': bob.id } })).statusCode).toBe(404);
        });
        expect((await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } })).replyProgress)
            .toMatchObject({ disposition: 'return_pending', outcome: { kind: 'cancelled' } });
    });

    it('pages opaque original local ids in database order without losing a boundary input', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const target = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionTurn.create({ data: { sessionId: source.id, turnId: 'page-source', status: 'in_progress', startedAt: BigInt(Date.now()), updatedAt: BigInt(Date.now()) } });
        const ids = [...Array.from({ length: SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 - 1 }, (_, index) => `a-${String(index).padStart(4, '0')}`), '\uE000', '\u{10000}'];
        await db.sessionPendingMessage.createMany({ data: ids.map((localId, position) => ({ sessionId: target.id, localId, position,
            content: { t: 'plain', v: {} }, requestedAction: { v: 1, kind: 'enqueue' }, replyDisposition: 'return_pending',
            replyProgress: { v: 1, mode: 'return', disposition: 'return_pending', sourceSession: { sourceSessionId: source.id, sourceTurnId: 'page-source', via: 'action' } } })) });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const url = `/v2/sessions/${target.id}/messages/replies/pending`;
            const headers = { 'x-test-user-id': account.id };
            const first = (await app.inject({ method: 'GET', url, headers })).json();
            expect(first.entries).toHaveLength(SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1);
            const second = (await app.inject({ method: 'GET', url: `${url}?afterLocalId=${encodeURIComponent(first.nextAfterLocalId)}`, headers })).json();
            expect([...first.entries, ...second.entries].map((entry: { requestLocalId: string }) => entry.requestLocalId).sort()).toEqual([...ids].sort());
            expect(second.nextAfterLocalId).toBeNull();
        });
    });

    it('retains the admitted original through retirement and source end; explicit pass wins, retries rejoin, revocation refuses', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, sessionMessageReply: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const target = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        for (const session of [source, target]) await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        const begin = async (sessionId: string, turnId: string, userMessageSeqs?: number[]) => expect(await applySessionTurnMutation({
            actorUserId: account.id, authentication, mutation: { v: 1, sessionId, turnId, mutationId: randomUUID(), action: 'begin', observedAt: Date.now(),
                ...(userMessageSeqs ? { transcriptAnchors: { userMessageSeqs } } : {}) },
        })).toMatchObject({ ok: true, didApply: true });
        await begin(source.id, 'source-turn');
        const actionRequestAttributionV1 = materializeActionRequestAttributionV1({ requestRef: 'bob-original-input',
            requester: { serverId: 'home', accountId: 'bob' }, persona: { serverId: 'home', sessionId: target.id }, origin: null });
        const reply = { mode: 'return' as const, sourceSession: { sourceSessionId: source.id, sourceTurnId: 'source-turn', via: 'action' as const },
            actionRequestAttributionV1 };
        const protectedRequest: SessionInputRequestV1 = { v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {},
            sourceSession: reply.sourceSession, replyIntent: { mode: 'return' }, actionRequestAttributionV1 };
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'the assignment' }, meta: withSessionInputRequestV1({}, protectedRequest) } };
        const admission = { accountId: account.id, sourceMachineId: machine.id, targetMachineId: machine.id,
            sessionId: target.id, localId: 'original-ask', content, reply, requestedAction: { v: 1 as const, kind: 'enqueue' as const } };
        expect(await enqueuePendingMessageByAuthenticatedMachine(admission)).toEqual({ status: 'accepted', localId: admission.localId });
        expect(await enqueuePendingMessageByAuthenticatedMachine(admission)).toEqual({ status: 'alreadyAccepted', localId: admission.localId });
        const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: target.id, localId: admission.localId } } });
        expect(pending.replyProgress).toMatchObject({ mode: 'return', disposition: 'observing', sourceSession: reply.sourceSession,
            actionRequestAttributionV1 });
        const settledContent = { ...content, v: { ...content.v, meta: withSessionInputAuthorityV1({}, settleSessionInputRequestV1({
            request: protectedRequest, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: pending.inputAdmissionReceipt,
        })) } };
        const materialized = await inTx(async tx => {
            const result = await createSessionMessageFromPending(tx, { sessionId: target.id, sessionEncryptionMode: 'plain', storagePolicy: 'optional',
                localId: admission.localId, content: settledContent, messageRole: 'user', requestContentForEquality: content,
                inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt), pendingRequestedAction: admission.requestedAction });
            expect(result.ok).toBe(true);
            await tx.sessionPendingMessage.delete({ where: { id: pending.id } });
            return result;
        });
        expect(materialized.ok).toBe(true);
        if (!materialized.ok) throw new Error('materialization failed');
        await begin(target.id, 'target-turn', [materialized.message.seq]);
        // This target's committed input is not the original bob-original-input cause.
        expect.soft((await db.sessionMessage.findUniqueOrThrow({ where: { id: materialized.message.id } })).replyProgress)
            .toMatchObject({ actionRequestAttributionV1 });
        expect(materialized.message.id).not.toBe(admission.localId);
        const socket = createAuthenticatedFakeSocket();
        sessionUpdateHandler(account.id, socket as never, { connectionType: 'session-scoped', socket, userId: account.id, sessionId: target.id } as never,
            { presence: createSessionPublisherPresence(), binding: { accountId: account.id, machineId: machine.id, sessionId: target.id } });
        await getSocketHandler(socket, 'session-runtime-activity-snapshot')({ sessionId: target.id, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 } }, () => {});
        const mutate = async (operation: unknown) => {
            let response: unknown;
            await getSocketHandler(socket, SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1)({ v: 1, sessionId: target.id,
                requestSessionId: target.id, requestLocalId: admission.localId, operation }, (value: unknown) => { response = value; });
            return SessionMessageReplyMutationResultV1Schema.parse(response);
        };
        expect(await mutate({ kind: 'fulfill', turnId: 'unrelated-turn', outcome: { kind: 'pass' } })).toMatchObject({ ok: false, error: 'conflict' });
        const unrelated = await db.sessionMessage.create({ data: { sessionId: target.id, localId: 'unrelated-agent-post', seq: materialized.message.seq + 1,
            messageRole: 'agent', content: { t: 'plain', v: { text: 'a different turn or publication' } } } });
        expect.soft(await mutate({ kind: 'fulfill', turnId: 'target-turn', outcome: { kind: 'answer', result: { sessionId: target.id, messageId: unrelated.id } } }))
            .toMatchObject({ ok: false, error: 'conflict' });
        expect(await mutate({ kind: 'fulfill', turnId: 'target-turn', outcome: { kind: 'pass' } })).toMatchObject({ ok: true, progress: { outcome: { kind: 'pass' } } });
        expect(await mutate({ kind: 'fulfill', turnId: 'target-turn', outcome: { kind: 'pass' } })).toMatchObject({ ok: true });
        const final = await db.sessionMessage.create({ data: { sessionId: target.id, seq: materialized.message.seq + 2, messageRole: 'agent', content: { t: 'plain', v: { text: 'later final' } } } });
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { v: 1, sessionId: target.id,
            turnId: 'target-turn', mutationId: randomUUID(), action: 'complete', observedAt: Date.now() + 1,
            transcriptAnchors: { startSeqInclusive: materialized.message.seq, endSeqInclusive: final.seq, finalAssistantMessageSeq: final.seq } } })).toMatchObject({ ok: true });
        expect.soft((await db.sessionMessage.findUniqueOrThrow({ where: { id: materialized.message.id } })).replyProgress).toMatchObject({ outcome: { kind: 'pass' }, disposition: 'observing',
            actionRequestAttributionV1 });
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { v: 1, sessionId: source.id,
            turnId: 'source-turn', mutationId: randomUUID(), action: 'complete', observedAt: Date.now() + 2 } })).toMatchObject({ ok: true });
        expect((await db.sessionMessage.findUniqueOrThrow({ where: { id: materialized.message.id } })).replyProgress).toMatchObject({ disposition: 'return_pending' });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const page = await app.inject({ method: 'GET', url: `/v2/machines/${machine.id}/session-message-replies/pending`, headers: { 'x-test-user-id': account.id } });
            expect(page.statusCode).toBe(200);
            expect(page.json()).toMatchObject({ entries: [{ requestSessionId: target.id, requestLocalId: admission.localId, progress: { outcome: { kind: 'pass' } } }], nextAfter: null });
        });
        const returnedInputLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId: admission.localId, acceptedTurnId: 'target-turn' });
        expect(await mutate({ kind: 'returned', returnedInputLocalId })).toMatchObject({ ok: false, error: 'conflict' });
        await db.sessionPendingMessage.create({ data: { sessionId: source.id, localId: returnedInputLocalId, content: { t: 'plain', v: { text: 'passed' } },
            requestedAction: { v: 1, kind: 'enqueue' }, position: 0, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } } });
        const machineSocket = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'machine-scoped', machineId: machine.id,
            verifiedMachineInstallationId: 'superseded-installation' } }), { handshake: { auth: { token: await auth.createToken(account.id, undefined,
                { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' }) } } });
        machineUpdateHandler(account.id, machineSocket as never, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524288 } } });
        const machineMutate = async (operation: unknown, requestLocalId = admission.localId) => {
            let response: unknown;
            await getSocketHandler(machineSocket, SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1)({ v: 1, machineId: machine.id,
                requestSessionId: target.id, requestLocalId, operation }, (value: unknown) => { response = value; });
            return SessionMessageReplyMutationResultV1Schema.parse(response);
        };
        expect(await machineMutate({ kind: 'returned', returnedInputLocalId })).toMatchObject({ ok: false, error: 'forbidden' });
        machineSocket.data!.verifiedMachineInstallationId = machine.installationId;
        expect(await machineMutate({ kind: 'fulfill', turnId: 'target-turn', outcome: { kind: 'pass' } })).toMatchObject({ ok: false, error: 'invalid_request' });
        expect(await machineMutate({ kind: 'returned', returnedInputLocalId })).toMatchObject({ ok: true, progress: { disposition: 'returned' } });
        expect(await machineMutate({ kind: 'returned', returnedInputLocalId })).toMatchObject({ ok: true });
        expect(await mutate({ kind: 'returned', returnedInputLocalId })).toMatchObject({ ok: true, progress: { disposition: 'returned', returnedInputLocalId } });
        expect(await mutate({ kind: 'returned', returnedInputLocalId })).toMatchObject({ ok: true });
        expect.soft((await db.sessionMessage.findUniqueOrThrow({ where: { id: materialized.message.id } })).replyProgress)
            .toMatchObject({ actionRequestAttributionV1 });
        await db.session.update({ where: { id: source.id }, data: { archivedAt: new Date() } });
        expect(await machineMutate({ kind: 'returned', returnedInputLocalId })).toMatchObject({ ok: false, error: 'unavailable' });
        await db.session.update({ where: { id: source.id }, data: { archivedAt: null } });
        // A Run-native source routes back to its admitted Run, never the idle parent Session.
        await db.sessionMessage.create({ data: { sessionId: source.id, localId: 'source-run-input', seq: 1, messageRole: 'user',
            targetExecutionRunId: 'source-run', acceptedTurnId: 'source-run-turn', acceptedTurnKind: 'newTurn', content: { t: 'plain', v: { text: 'native question source' } } } });
        const runReply = { ...reply, sourceSession: { sourceSessionId: source.id, sourceTurnId: 'source-run-turn', sourceInputId: 'source-run-input', via: 'action' as const } };
        const runRequest = { ...protectedRequest, sourceSession: runReply.sourceSession };
        const runAdmission = { ...admission, localId: 'run-source-ask', reply: runReply,
            content: { ...content, v: { ...content.v, meta: withSessionInputRequestV1({}, runRequest) } } };
        expect(await enqueuePendingMessageByAuthenticatedMachine(runAdmission)).toMatchObject({ status: 'accepted' });
        const sourceSocket = createAuthenticatedFakeSocket({ id: 'source-publisher' });
        sessionUpdateHandler(account.id, sourceSocket as never, { connectionType: 'session-scoped', socket: sourceSocket, userId: account.id, sessionId: source.id } as never,
            { presence: createSessionPublisherPresence(), binding: { accountId: account.id, machineId: machine.id, sessionId: source.id } });
        await getSocketHandler(sourceSocket, 'session-runtime-activity-snapshot')({ sessionId: source.id, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 } }, () => {});
        let released: unknown;
        await getSocketHandler(sourceSocket, SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1)({ v: 1, sessionId: source.id,
            sourceTurnId: 'source-run-turn', sourceInputId: 'source-run-input' }, (response: unknown) => { released = response; });
        expect(released).toEqual({ v: 1, ok: true });
        expect(await discardPendingMessage({ actorUserId: account.id, sessionId: target.id, localId: runAdmission.localId, authentication })).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const original = await app.inject({ method: 'GET', url: `/v2/sessions/${target.id}/messages/by-local-id/${runAdmission.localId}/reply`, headers: { 'x-test-user-id': account.id } });
            expect(original.json()).toMatchObject({ status: 'available', returnRecipient: { kind: 'execution_run', runId: 'source-run' },
                progress: { outcome: { kind: 'cancelled' }, disposition: 'return_pending' } });
        });
        const cancelledReturnId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: target.id, localId: runAdmission.localId });
        const returnedRunInput = await db.sessionPendingMessage.create({ data: { sessionId: source.id, localId: cancelledReturnId, position: 1,
            content: { t: 'plain', v: { text: 'cancelled before native acceptance' } }, requestedAction: { v: 1, kind: 'enqueue' }, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } } });
        expect(await machineMutate({ kind: 'returned', returnedInputLocalId: cancelledReturnId }, runAdmission.localId)).toMatchObject({ ok: false, error: 'conflict' });
        await db.sessionPendingMessage.update({ where: { id: returnedRunInput.id }, data: { targetExecutionRunId: 'source-run' } });
        expect(await machineMutate({ kind: 'returned', returnedInputLocalId: cancelledReturnId }, runAdmission.localId)).toMatchObject({ ok: true, progress: { disposition: 'returned' } });
        await db.accessKey.delete({ where: { accountId_machineId_sessionId: { accountId: account.id, machineId: machine.id, sessionId: target.id } } });
        // The turn was admitted before the Machine lost its key for this Session, so it still reports its end.
        expect(await mutate({ kind: 'fulfill', turnId: 'target-turn', outcome: { kind: 'pass' } })).toMatchObject({ ok: true });
    });

    it('retains admitted attribution for a no-source wait without inventing an origin', async () => {
        const actionRequestAttributionV1 = materializeActionRequestAttributionV1({ requestRef: 'original-input', requester: null,
            persona: { serverId: 'home', sessionId: 'bot' }, origin: null });
        expect(await inTx(tx => createSessionInputReplyProgressInTx(tx, { accountId: 'unused-account',
            reply: { mode: 'wait', actionRequestAttributionV1 } }))).toEqual({ v: 1, mode: 'wait', disposition: 'observing',
            actionRequestAttributionV1 });
    });

    it('projects a committed original after Pending-only acceptance without rewriting an existing causal origin', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        for (const existingOrigin of [null, { kind: 'session' as const, session: { serverId: 'source-home', sessionId: 'source-session' }, messageId: 'source-message' }]) {
            const localId = randomUUID();
            const actionRequestAttributionV1 = materializeActionRequestAttributionV1({ requestRef: 'bob-original-input',
                requester: { serverId: 'home', accountId: 'bob' }, persona: { serverId: 'home', sessionId: session.id }, origin: existingOrigin });
            const progress = { v: 1, mode: 'wait', disposition: 'observing', actionRequestAttributionV1 };
            const pending = await db.sessionPendingMessage.create({ data: { sessionId: session.id, localId, position: existingOrigin ? 1 : 0,
                requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: { text: 'original' } }, replyProgress: progress, replyDisposition: 'observing' } });
            expect(await inTx(tx => bindSessionInputReplyAcceptedTurnInTx(tx, { sessionId: session.id, localId, acceptedTurnId: 'run-turn' }))).toBe(true);
            const read = () => inTx(tx => readSessionMessageReplyInTx(tx, { accountId: account.id, sessionId: session.id, localId, authentication }));
            expect(await read()).toMatchObject({ status: 'available', progress: { actionRequestAttributionV1 } });
            const accepted = await db.sessionPendingMessage.findUniqueOrThrow({ where: { id: pending.id } });
            const message = await db.sessionMessage.create({ data: { sessionId: session.id, localId, seq: existingOrigin ? 2 : 1,
                messageRole: 'user', content: pending.content, replyProgress: accepted.replyProgress, replyDisposition: 'observing' } });
            expect(await read()).toMatchObject({ status: 'available', progress: { actionRequestAttributionV1 } });
            expect(await inTx(tx => bindSessionInputReplyAcceptedTurnInTx(tx, { sessionId: session.id, localId, acceptedTurnId: 'run-turn' }))).toBe(true);
            expect((await db.sessionPendingMessage.findUniqueOrThrow({ where: { id: pending.id } })).replyProgress)
                .toMatchObject({ actionRequestAttributionV1 });
            expect((await db.sessionMessage.findUniqueOrThrow({ where: { id: message.id } })).replyProgress)
                .toMatchObject({ actionRequestAttributionV1 });
        }
    });

    it.each([{ decision: 'reject', native: 'answer' }, { decision: 'cancel', native: 'none' },
        { decision: 'reject', native: 'failed' }] as const)('settles a private Discussion review $decision ($native) on the exact original without publication or a late return', async ({ decision, native }) => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: account.id,
            accountId: outsider.id, accessLevel: 'edit' } });
        await db.userRelationship.create({ data: { fromUserId: account.id, toUserId: outsider.id, status: 'friend' } });
        const body = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Start' }] };
        const created = await createDiscussion({ authentication, actorAccountId: account.id, request: buildDiscussionMutationRequestBodyV1({
            kind: 'create', creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Private review' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: body }, authoredContent: body, mentionedAccountIds: [] },
        }) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: account.id, discussionId,
            request: { participant: { kind: 'account', accountId: outsider.id } } })).toMatchObject({ ok: true });
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: account.id, discussionId,
            request: { participant: { kind: 'session', sessionId: session.id }, answerPolicy: 'drafts_for_approval' } })).toMatchObject({ ok: true });
        const question = await postDiscussionMessage({ authentication, actorAccountId: account.id, discussionId, request: {
            localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant: { kind: 'session', sessionId: session.id } }] } },
            mentionedSessionIds: [session.id], mentionedAccountIds: [],
        } });
        if (!question.ok) throw new Error(question.error);
        const discussion = { discussionId, messageId: question.value.message.id, throughSeq: question.value.message.seq, participantSessionId: session.id };
        const admitted = await inTx(tx => createSessionInputReplyProgressInTx(tx, { accountId: account.id, reply: { mode: 'return', discussion } }));
        if (!admitted) throw new Error('Missing original Discussion review');
        const localId = randomUUID(), acceptedTurnId = native !== 'none' ? randomUUID() : undefined;
        const finalMessage = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 2, messageRole: 'agent', content: { t: 'plain', v: {} } } });
        const progress = SessionMessageReplyProgressV1Schema.parse({ ...admitted, ...(acceptedTurnId ? { acceptedTurnId,
            outcome: native === 'failed' ? { kind: 'failed' } : { kind: 'answer', result: { sessionId: session.id, messageId: finalMessage.id } } } : {}) });
        await db.sessionMessage.create({ data: { sessionId: session.id, localId, seq: 1, messageRole: 'user', content: { t: 'plain', v: {} },
            replyDisposition: 'return_pending', replyProgress: progress } });
        await db.sessionPendingMessage.create({ data: { sessionId: session.id, localId, position: 0, content: { t: 'plain', v: {} },
            requestedAction: { v: 1, kind: 'enqueue' }, replyDisposition: 'return_pending', replyProgress: progress } });
        const payload = { kind: 'discussion_review', discussionId, messageId: question.value.message.id, ...(acceptedTurnId ? { acceptedTurnId } : {}), decision };
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const url = `/v2/sessions/${session.id}/messages/by-local-id/${localId}/reply`, headers = { 'x-test-user-id': account.id };
            for (const mismatch of [{ messageId: 'another-question' }, { discussionId: 'another-discussion' }, { acceptedTurnId: 'another-turn' }]) {
                expect((await app.inject({ method: 'POST', url, headers, payload: { ...payload, ...mismatch } })).json()).toMatchObject({ ok: false, error: 'conflict' });
            }
            expect((await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': outsider.id }, payload })).json()).toMatchObject({ ok: false, error: 'forbidden' });
            const automated = await app.inject({ method: 'POST', url, headers: { ...headers, 'x-test-auth-token-kind': 'api_token',
                'x-test-api-token-account-id': account.id, 'x-test-api-token-principal-id': 'automation', 'x-test-api-token-credential-id': 'credential' }, payload });
            expect(automated.statusCode === 403 || automated.json().ok === false).toBe(true);
            expect((await app.inject({ method: 'POST', url, headers, payload: { ...payload, senderAccountId: account.id } })).statusCode).toBe(400);
            expect((await app.inject({ method: 'POST', url, headers, payload })).json()).toMatchObject({ ok: true,
                progress: { discussion, disposition: 'released', outcome: { kind: 'declined' } } });
            expect((await app.inject({ method: 'POST', url, headers, payload })).json()).toMatchObject({ ok: true,
                progress: { disposition: 'released', outcome: { kind: 'declined' } } });
            if (acceptedTurnId) await inTx(tx => projectSessionInputRepliesFromTurnInTx(tx, { sessionId: session.id, turnId: acceptedTurnId,
                status: 'completed', transcriptAnchorsJson: JSON.stringify({ userMessageSeqs: [1], finalAssistantMessageSeq: 2 }) }));
            expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } }))
                .toMatchObject({ replyDisposition: 'released', replyProgress: { disposition: 'released', outcome: { kind: 'declined' } } });
            expect(await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } }))
                .toMatchObject({ replyDisposition: 'released', replyProgress: { disposition: 'released', outcome: { kind: 'declined' } } });
            const published = { ...progress, disposition: 'returned' as const, outcome: { kind: 'answer' as const,
                publicationRef: { kind: 'discussion' as const, discussion: { serverId: 'home', discussionId }, messageId: question.value.message.id } } };
            await db.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId: session.id, localId } }, data: { replyProgress: published, replyDisposition: 'returned' } });
            expect((await app.inject({ method: 'POST', url, headers, payload })).json()).toMatchObject({ ok: false, error: 'conflict' });
        });
        expect(await db.discussionMessage.count({ where: { discussionId } })).toBe(2);
        expect(await db.sessionMessage.count({ where: { sessionId: session.id, replyDisposition: 'return_pending' } })).toBe(0);
    });

    it('allows only the original Account to consume a no-source wait and never schedules its late return', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await withAuthenticatedTestApp(app => { registerSessionMessageRoutes(app); sessionPendingRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const forged = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`, headers,
                payload: { localId: 'forged-wait-input', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'question' } } },
                    reply: { mode: 'wait', actionRequestAttributionV1: { requestRef: 'someone-elses-input',
                        requester: { serverId: 'home', accountId: 'bob' }, persona: { serverId: 'home', sessionId: session.id }, origin: null } } } });
            expect(forged.statusCode).toBe(400);
            expect(await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId: session.id, localId: 'forged-wait-input' } } })).toBeNull();
            const enqueue = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/pending`, headers,
                payload: { localId: 'wait-input', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'question' } } }, reply: { mode: 'wait' } } });
            expect(enqueue.statusCode).toBe(200);
            const release = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/messages/by-local-id/wait-input/reply`, headers, payload: { kind: 'release' } });
            expect(release.json()).toMatchObject({ ok: true, progress: { mode: 'wait', disposition: 'released' } });
            const inline = await app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/messages/by-local-id/wait-input/reply`, headers, payload: { kind: 'inline' } });
            expect(inline.json()).toMatchObject({ ok: false, error: 'conflict' });
        });
    });

    it('binds automatic completion to the accepted input and exact final, not an unrelated later post', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: account.id,
            accountId: editor.id, accessLevel: 'edit', canApprovePermissions: false } });
        const editorSocket = createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped', authAuthority: 'account_automation' } });
        const editorConnection = { connectionType: 'user-scoped' as const, userId: editor.id, socket: editorSocket as unknown as Socket };
        eventRouter.addConnection(editor.id, editorConnection);
        onTestFinished(() => eventRouter.removeConnection(editor.id, editorConnection));
        const localId = 'automatic-original';
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'answer exactly this' } } };
        const materialize = async (requestLocalId: string) => {
            expect(await enqueuePendingMessage({ actorUserId: editor.id, sessionId: session.id, localId: requestLocalId, content,
                requestedAction: { v: 1, kind: 'enqueue' }, reply: { mode: 'wait' }, authentication })).toMatchObject({ ok: true });
            const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: requestLocalId } } });
            return inTx(async tx => {
                const result = await createSessionMessageFromPending(tx, { sessionId: session.id, sessionEncryptionMode: 'plain', storagePolicy: 'optional',
                    localId: requestLocalId, content, messageRole: 'user', requestContentForEquality: content,
                    inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt), pendingRequestedAction: { v: 1, kind: 'enqueue' } });
                if (!result.ok) throw new Error('materialization failed');
                await tx.sessionPendingMessage.delete({ where: { id: pending.id } });
                return result.message;
            });
        };
        const input = await materialize(localId);
        const batched = await materialize('automatic-batched');
        expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { v: 1, sessionId: session.id,
            turnId: 'automatic-turn', mutationId: randomUUID(), action: 'begin', observedAt: Date.now(), transcriptAnchors: { userMessageSeqs: [input.seq, batched.seq] } } })).toMatchObject({ ok: true });
        const final = await db.sessionMessage.create({ data: { sessionId: session.id, seq: batched.seq + 1, messageRole: 'agent', content: { t: 'plain', v: { text: 'exact answer' } } } });
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: batched.seq + 2, messageRole: 'agent', content: { t: 'plain', v: { text: 'unrelated latest post' } } } });
        const mutation = { v: 1 as const, sessionId: session.id, turnId: 'automatic-turn', mutationId: randomUUID(), action: 'complete' as const,
            observedAt: Date.now() + 1, transcriptAnchors: { startSeqInclusive: input.seq, endSeqInclusive: batched.seq + 2, finalAssistantMessageSeq: final.seq } };
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const url = `/v2/sessions/${session.id}/messages/by-local-id/${localId}/reply`;
            const headers = { 'x-test-user-id': editor.id };
            const [terminal, release] = await Promise.all([applySessionTurnMutation({ actorUserId: account.id, authentication, mutation }),
                app.inject({ method: 'POST', url: `/v2/sessions/${session.id}/messages/by-local-id/automatic-batched/reply`, headers, payload: { kind: 'release' } })]);
            expect(terminal).toMatchObject({ ok: true });
            expect(release.json()).toMatchObject({ ok: true });
            await vi.waitFor(() => expect(editorSocket.emit).toHaveBeenCalledWith('ephemeral', {
                type: 'session-message-reply-pending-v1', v: 1, sessionId: session.id, requestLocalId: localId,
            }));
            expect((await db.sessionMessage.findUniqueOrThrow({ where: { id: batched.id } })).replyProgress).toMatchObject({
                acceptedTurnId: 'automatic-turn', disposition: 'released', outcome: { kind: 'answer', result: { messageId: final.id } } });
            expect((await app.inject({ method: 'GET', url, headers })).json()).toMatchObject({ status: 'available', progress: {
                acceptedTurnId: 'automatic-turn', outcome: { kind: 'answer', result: { sessionId: session.id, messageId: final.id } }, disposition: 'observing' } });
            const raced = await Promise.all(['inline', 'release'].map(kind => app.inject({ method: 'POST', url, headers, payload: { kind } })));
            expect(raced.every(result => result.statusCode === 200)).toBe(true);
            const row = await db.sessionMessage.findUniqueOrThrow({ where: { id: input.id } });
            expect(row.replyProgress).toMatchObject({ outcome: { kind: 'answer', result: { messageId: final.id } } });
            expect(SessionMessageReplyProgressV1Schema.parse(row.replyProgress).disposition).toMatch(/^(inline|released)$/);
            expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation })).toMatchObject({ ok: true });
            expect((await db.sessionMessage.findUniqueOrThrow({ where: { id: input.id } })).replyProgress).toEqual(row.replyProgress);
        });
    });

    it('preserves original queued reply custody against replacement and settles explicit pre-provider cancellation', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const request = { actorUserId: account.id, sessionId: session.id, localId: 'queued-ask', requestedAction: { v: 1 as const, kind: 'enqueue' as const }, authentication };
        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'original question' } } };
        expect(await enqueuePendingMessage({ ...request, content, reply: { mode: 'wait' } })).toMatchObject({ ok: true });
        const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: request.localId } } });
        expect.soft(await updatePendingMessage({ ...request, content: { t: 'plain', v: { text: 'changed question' } } })).toMatchObject({ ok: false, error: 'delivery-settlement-conflict' });
        expect.soft((await db.sessionPendingMessage.findUniqueOrThrow({ where: { id: original.id } })).content).toEqual(original.content);
        await db.sessionPendingMessage.update({ where: { id: original.id }, data: { deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' } });
        expect.soft(await sendPendingDeliveryAsNew(request)).toMatchObject({ ok: false, error: 'delivery-settlement-conflict' });
        await db.sessionPendingMessage.update({ where: { id: original.id }, data: { status: 'queued', deliveryState: null, deliveryBlockedReason: null } });
        expect(await deletePendingMessage({ ...request, withdraw: true })).toMatchObject({ ok: true, outcome: 'removed' });
        expect.soft(await db.sessionPendingMessage.findUnique({ where: { id: original.id } })).toMatchObject({ status: 'discarded', replyProgress: { outcome: { kind: 'cancelled' } } });
        const ordinary = { ...request, localId: 'ordinary-edit' };
        expect(await enqueuePendingMessage({ ...ordinary, content })).toMatchObject({ ok: true });
        expect(await updatePendingMessage({ ...ordinary, content: { t: 'plain', v: { text: 'ordinary change' } } })).toMatchObject({ ok: true });
    });

    it.each([
        { errorDetail: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', childExit: { code: 1, signal: null } }, issue: { code: 'CHILD_EXITED_BEFORE_WEBHOOK' } },
        // The ended runner's own refusal says more than that it ended.
        { errorDetail: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', failureCause: { phase: 'client_start', failureReason: 'unknown', code: 'agent_cli_missing' } },
            issue: { code: 'agent_cli_missing', failureCause: { phase: 'client_start' } } },
        { errorDetail: undefined, issue: undefined },
    ] as const)('tells the asker why the asked Session could not start ($issue.code)', async ({ errorDetail, issue }) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const request = { actorUserId: account.id, sessionId: session.id, localId: 'refused-start', authentication };
        expect(await enqueuePendingMessage({ ...request, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'question' } } },
            requestedAction: { v: 1, kind: 'enqueue' }, reply: { mode: 'wait' } })).toMatchObject({ ok: true });
        expect(await discardPendingMessage({ ...request, reason: 'resume_failed', ...(errorDetail ? { errorDetail } : {}) })).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const reply = (await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/messages/by-local-id/refused-start/reply`, headers: { 'x-test-user-id': account.id } })).json();
            expect(reply).toMatchObject({ status: 'available', progress: { outcome: { kind: 'failed', ...(issue ? { runtimeIssueV1: issue } : {}) } } });
            if (!issue) expect(reply.progress.outcome).toEqual({ kind: 'failed' });
        });
    });

    it('retains actual failed, cancelled and terminal-no-result outcomes without inventing answers', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sender = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: account.id,
            accountId: sender.id, accessLevel: 'edit' } });
        let observedAt = Date.now();
        for (const [action, kind] of [['fail', 'failed'], ['cancel', 'cancelled'], ['complete', 'terminal_no_result']] as const) {
            const localId = `terminal-${action}`;
            const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'one exact input' } } };
            expect(await enqueuePendingMessage({ actorUserId: sender.id, sessionId: session.id, localId, content,
                requestedAction: { v: 1, kind: 'enqueue' }, reply: { mode: 'wait' }, authentication })).toMatchObject({ ok: true });
            const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
            const input = await inTx(async tx => {
                const result = await createSessionMessageFromPending(tx, { sessionId: session.id, sessionEncryptionMode: 'plain', storagePolicy: 'optional',
                    localId, content, messageRole: 'user', requestContentForEquality: content,
                    inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt), pendingRequestedAction: { v: 1, kind: 'enqueue' } });
                if (!result.ok) throw new Error('materialization failed');
                await tx.sessionPendingMessage.delete({ where: { id: pending.id } });
                return result.message;
            });
            expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { v: 1, sessionId: session.id,
                turnId: localId, mutationId: randomUUID(), action: 'begin', observedAt: ++observedAt, transcriptAnchors: { userMessageSeqs: [input.seq] } } })).toMatchObject({ ok: true });
            const failureAt = ++observedAt;
            const resetAtMs = failureAt + 60_000;
            const serviceId = 'happier.agents/openai-codex';
            const profileId = 'private-profile';
            const groupId = 'private-pool';
            expect(await applySessionTurnMutation({ actorUserId: account.id, authentication, mutation: { v: 1, sessionId: session.id,
                turnId: localId, mutationId: randomUUID(), action, observedAt: failureAt,
                ...(action === 'fail' ? { issue: { v: 1, scope: 'primary_session', status: 'failed', code: 'native_task_failed',
                    source: 'usage_limit', occurredAt: failureAt, sanitizedPreview: 'Private native diagnostic',
                    usageLimit: {
                        v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait', planType: null,
                        connectedService: { serviceId, profileId, groupId },
                        quotaSnapshotRef: { serviceId, profileId, groupId, fetchedAtMs: failureAt },
                        action: { kind: 'open_url', url: 'https://owner.example.test/private-profile' },
                    } } } : {}) } })).toMatchObject({ ok: true });
            const { replyProgress } = await db.sessionMessage.findUniqueOrThrow({ where: { id: input.id } });
            expect(replyProgress).toMatchObject({ acceptedTurnId: localId, outcome: { kind } });
            if (kind === 'failed') {
                const expected = { kind: 'failed', runtimeIssueV1: { code: 'native_task_failed', usageLimit: { resetAtMs } } };
                expect(replyProgress).toMatchObject({ outcome: expected });
                await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                    const response = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}/messages/by-local-id/${localId}/reply`,
                        headers: { 'x-test-user-id': sender.id } });
                    expect(response.json()).toMatchObject({ status: 'available', progress: { outcome: expected } });
                    const returned = response.json().progress.outcome.runtimeIssueV1.usageLimit;
                    expect(returned).not.toHaveProperty('connectedService');
                    expect(returned).not.toHaveProperty('quotaSnapshotRef');
                    expect(returned).not.toHaveProperty('action');
                });
            }
            expect(JSON.stringify(replyProgress)).not.toContain('Private native diagnostic');
        }
    });

    it('allows the current owner to release a plugin wait without granting shared readers its disposition', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const collaborator = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), installationId: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] }, sessionMessageReply: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: 'encrypted' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: account.id, accountId: collaborator.id, accessLevel: 'edit' } });
        const request: SessionInputRequestV1 = { v: 1, producer: 'pluginSession', caller: { kind: 'plugin', pluginId: 'acme.agent', contributionLocalId: 'assistant' }, permission: {}, replyIntent: { mode: 'wait' } };
        expect(await enqueuePendingMessageByAuthenticatedMachine({ accountId: account.id, sourceMachineId: machine.id, targetMachineId: machine.id,
            sessionId: session.id, localId: 'plugin-wait', requestedAction: { v: 1, kind: 'enqueue' }, reply: { mode: 'wait' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'plugin question' }, meta: withSessionInputRequestV1({}, request) } } })).toMatchObject({ status: 'accepted' });
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const url = `/v2/sessions/${session.id}/messages/by-local-id/plugin-wait/reply`;
            expect((await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': collaborator.id } })).json()).toMatchObject({ status: 'available' });
            expect((await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': collaborator.id }, payload: { kind: 'release' } })).json()).toMatchObject({ ok: false });
            expect((await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': account.id }, payload: { kind: 'release' } })).json()).toMatchObject({ ok: true, progress: { mode: 'wait', disposition: 'released' } });
        });
    });
});
