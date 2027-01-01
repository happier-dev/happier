import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { Console } from 'node:console';
import { createServer } from 'node:http';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { writeDaemonState } from '@/persistence';
import axios from 'axios';
import { decodeBase64, decrypt, encodeBase64, encrypt, encryptWithDataKey } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { machinePublication, machinePublicationWithNewField } from '@/testkit/http/machinePublication';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { requestSessionStop } from './requestSessionStop';
import { normalizeActionExecuteResult, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { cleanupForkChildBestEffort } from '@/session/actions/lifecycle/fork/forkChildSessionRecovery';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionMetadataTuplePatchV1Schema, StoredSessionSharedMetadataV1Schema,
  projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionExplicitStopV1FromMetadata, resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { createStopSession } from '@/daemon/sessions/stopSession';
import { createMachineSessionStopLifecycleActionExecutor } from '@/session/actions/sessionLifecycleActions';
import { accountSettingsParse } from '@happier-dev/protocol';
import { resolveCliAgentStartContextV1 } from '@/session/actions/resolveCliAgentStartContextV1';
import { logger } from '@/ui/logger';
import { configuration, reloadConfiguration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { recordSessionStopIntent, resolveSessionResumeControlIntent } from './sessionExplicitStopIntent';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { SessionStopResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createNativeSessionDeleteAction } from '@/daemon/sessions/sessionDeleteAction';
import { createDisconnectedTerminalHostResumeLifecycle } from '@/daemon/startup/disconnectedTerminalHostResumeLifecycle';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { ExternalActionRequestEnvelopeSchema, openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createProductionWorkflowSessionStepExecutor } from '@/daemon/workflows/sessionStepExecutor';
import { deliverSessionMessageReply } from '@/session/services/sessionMessageReply';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { persistAcceptedSpawnMarker } from '@/daemon/spawn/persistAcceptedSpawnMarker';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import type { RpcHandler } from '@/api/rpc/types';
import { MACHINE_SESSION_STOP_RPC_SCOPES } from '@/rpc/handlers/actionSpecRpcRegistration';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { handleActionsCommand } from '@/cli/commands/actions';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { isPidProvablyAbsent } from '@happier-dev/cli-common/process';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';

const boundary = vi.hoisted(() => ({
  socket: null as unknown, mode: 'timeout', connections: 0, stopAcknowledgement: undefined as unknown,
}));
vi.mock('socket.io-client', () => ({ io: () => { boundary.connections++; return boundary.socket; } }));

async function expectStoppedSessionDelivery(credentials: Parameters<typeof deliverSessionMessageReply>[0]['credentials'],
  sessionId: string, machineId: string, directory: string) {
  const senderSessionId = 'c223456789012345678901234';
  const machineAdmissionTransport = vi.fn<NonNullable<Parameters<typeof deliverSessionMessageReply>[0]['machineAdmissionTransport']>>(
    async input => ({ status: 'accepted', localId: input.localId }));
  const machineResumeTransport = vi.fn(async () => { throw new Error('Stopped Session reached the Machine resume boundary'); });
  const deps = createCliActionDeps({ token: credentials.token, credentials,
    sessionId: senderSessionId, mode: 'plain', ctx: null, getCurrentTurnWorkDepth: () => 0, getCurrentSessionWorkDepth: () => 0,
    sessionMessageReplyPublisher: { sessionId: senderSessionId, mutateSessionMessageReply: vi.fn(), publishSessionMessageReply: vi.fn() },
    machineAdmissionTransport, machineActionDirectTargetTransport: { machineId, invoke: machineResumeTransport },
  });
  const actionCaller = { kind: 'session', sessionId: senderSessionId, starterDepth: 0, turnDepth: 0 } as const;
  const held = { status: 'held', code: 'session_input_target_unavailable', failureCause: { errorCode: 'held_by_person' } };
  for (const reply of ['none', 'wait', 'return'] as const) {
    const localId = `agent-${reply}`;
    const result = await deps.sessionSendMessage({
      context: { authority: 'account_automation', actionCaller }, actionCaller, callerSurface: 'agent',
      sessionId, message: 'new input', localId, reply, requestedAction: { v: 1, kind: 'send_now' },
      sessionInputSource: { sourceSessionId: senderSessionId, sourceTurnId: 'source-turn', sourceInputId: 'source-input', via: 'action',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } },
    });
    expect.soft(result).toMatchObject({ ...held, localId });
  }

  const returned = await deliverSessionMessageReply({ credentials, sessionId, requestSessionId: senderSessionId,
    requestLocalId: 'original-ask', requestKind: 'session_input', acceptedTurnId: 'answer-turn',
    message: 'returned answer', outcome: 'answer', mode: 'wait', machineAdmissionTransport, machineResumeTransport });
  expect.soft(returned).toMatchObject({ ok: true, admissionResult: { status: 'accepted' },
    receiverDelivery: { disposition: 'hold', reason: 'explicit_stop' } });
  expect.soft(machineResumeTransport).not.toHaveBeenCalled();

  const onInputAccepted = vi.fn();
  const executeWorkflowStep = createProductionWorkflowSessionStepExecutor({ credentials, machineId, machineAdmissionTransport,
    createFreshConversation: async () => { throw new Error('Expected the existing Session'); },
    resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    resolveExistingSessionConversation: async () => ({ sessionId, machineId, directory }),
  });
  const workflow = await executeWorkflowStep({
    runId: 'workflow', step: { kind: 'step', id: 'send', result: { kind: 'text' },
      document: { text: 'Continue', references: [], attachments: [] }, input: [] },
    invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'send', scope: [] },
      attempt: '0', logicalInvocationRecordId: 'step' },
    input: { text: 'Continue', references: [], attachments: [], values: [] },
    execution: { conversation: { kind: 'existing_session', sessionId, machineId } }, executionTarget: { kind: 'session' },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    workspace: { machineId, directory, checkoutRootPath: directory },
    beforeInputAdmission: async () => {}, onInputAccepted,
  });
  expect.soft(workflow).toMatchObject({ kind: 'needs_attention', code: 'held_by_person' });
  expect.soft(onInputAccepted).toHaveBeenCalledOnce();
  const pending = machineAdmissionTransport.mock.calls.map(([request]) => request);
  expect.soft(pending.map(({ requestedAction }) => requestedAction.kind)).toEqual(Array(5).fill('enqueue'));
  expect.soft(new Set(pending.map(({ localId }) => localId)).size).toBe(5);
}

describe('requestSessionStop machine transport', () => {
  const sessionId = 'cmuo0nwxt11bptmszygswp8g3';
  const secret = new Uint8Array(32).fill(1);
  const credentials = { token: 'test-token', encryption: { type: 'legacy' as const, secret } };
  const content: SocketRpcContent = { mode: 'e2ee', cipher: {
    encryptRaw: async (value) => encodeBase64(encrypt(secret, 'legacy', value)),
    decryptRaw: async (value) => decrypt(secret, 'legacy', decodeBase64(value)),
  } };
  let calls: string[];
  let events: EventEmitter;
  let forwardedTimeout: unknown;
  let issuedMethods: string[];
  let issuedRequestIds: string[];
  let receivedStops: unknown[];
  let active = false;
  let sessionMetadata: Record<string, unknown>;
  let metadataVersion: number;
  let afterPhysicalStop: (() => void) | undefined;
  /** Another person's Machine, answering with its own content key and its real Stop admission. */
  let receiveOnMachine: ((method: string, params: unknown) => Promise<unknown>) | undefined;

  function createDeleteExecutor() {
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null });
    return createActionExecutor({ ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({ token: credentials.token, credentials,
      serverId: configuration.activeServerId, serverHttpBaseUrl: 'https://delete.test' }),
    sessionStop: deps.sessionStop });
  }

  function deleteContext(confirmed = true): ActionExecutorContext {
    return { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'delete-owner', actionRequestId: 'delete-request', serverId: configuration.activeServerId,
      externalActionTarget: { kind: 'session', sessionId }, actionsSettings: normalizeActionsSettingsV1({ v: 1 }),
      ...(confirmed ? { presentUserConfirmation: { actionId: 'session.delete' as const,
        accountId: 'delete-owner', requestId: 'delete-request', serverId: configuration.activeServerId,
        target: { kind: 'session' as const, sessionId },
        inputDigest: computeActionInputApprovalDigestV1('session.delete', { sessionId }) } } : {}),
    };
  }

  function mockDeleteHttp() {
    return vi.spyOn(axios, 'request').mockImplementation(async request => {
      // 8727ea15d419 + 72aafe1653c6: real Action admission reads its Account index before review.
      if (request.method === 'GET' && String(request.url).endsWith('/v1/automations/actions/index')) {
        return { status: 200, data: { v: 1, rows: [] } };
      }
      expect(request.method).toBe('DELETE');
      expect(request.url).toBe(`https://delete.test/v1/sessions/${sessionId}`);
      calls.push('delete');
      return active ? { status: 409, data: { error: 'Session is active' } }
        : { status: 200, data: { success: true } };
    });
  }

  function readPersistedStop() {
    if (sessionMetadata.metadataLayoutVersion === 1) {
      const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee',
        material: { type: 'legacy', secret }, envelope: sessionMetadata.ownerMetadata });
      if (!opened.ok) throw new Error(`Fixture owner metadata unavailable: ${opened.reason}`);
      if (typeof sessionMetadata.metadata !== 'string') throw new Error('Fixture shared metadata unavailable');
      const sharedMetadata = sessionMetadata.encryptionMode === 'e2ee'
        ? decrypt(secret, 'legacy', decodeBase64(sessionMetadata.metadata))
        : JSON.parse(sessionMetadata.metadata);
      return readSessionExplicitStopV1FromMetadata(projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: StoredSessionSharedMetadataV1Schema.parse(sharedMetadata),
        ownerMetadata: opened.ownerMetadata,
      }));
    }
    if (typeof sessionMetadata.metadata !== 'string') throw new Error('Fixture metadata unavailable');
    return readSessionExplicitStopV1FromMetadata(decrypt(secret, 'legacy', decodeBase64(sessionMetadata.metadata)));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    boundary.connections = 0;
    boundary.stopAcknowledgement = undefined;
    calls = [];
    active = false;
    forwardedTimeout = undefined;
    issuedMethods = [];
    issuedRequestIds = [];
    receivedStops = [];
    metadataVersion = 0;
    afterPhysicalStop = undefined;
    receiveOnMachine = undefined;
    sessionMetadata = {
      encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), share: null,
      ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret },
        ownerMetadata: { v: 1, workspace: { machineId: 'owning-machine' } },
        randomBytes: length => new Uint8Array(length).fill(17),
      }),
      machineId: 'owning-machine',
    };
    // Only the network adapters are replaced; resolution, encryption, request disposition,
    // and Stop outcome classification all execute through their production owners.
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
      } };
      if (String(url).includes('/v1/machines/')) return { status: 200, data: { machine: {
        id: 'owning-machine', storageMode: 'e2ee', dataEncryptionKey: null,
      } } };
      return { status: 200, data: { session: {
        id: sessionId, seq: 0, createdAt: 0, updatedAt: 0, active, activeAt: 0,
        metadataVersion, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
        ...sessionMetadata,
      } } };
    });
    vi.spyOn(axios, 'patch').mockImplementation(async (url, body: unknown) => {
      expect(String(url)).toMatch(new RegExp(`/v2/sessions/${sessionId}$`));
      if (body && typeof body === 'object' && 'mode' in body) {
        const patch = SessionMetadataTuplePatchV1Schema.parse(body);
        if (patch.mode !== 'owner') throw new Error(`Unexpected fixture tuple mode: ${patch.mode}`);
        expect(patch.sharedMetadata.expectedVersion).toBe(metadataVersion);
        sessionMetadata = { ...sessionMetadata, metadata: patch.sharedMetadata.ciphertext,
          ownerMetadata: patch.ownerMetadata, metadataLayoutVersion: patch.metadataLayoutVersion };
        metadataVersion++;
        return { status: 200, data: { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: metadataVersion }, agentState: { version: 1 } } };
      }
      if (!body || typeof body !== 'object' || !('metadata' in body)
        || !body.metadata || typeof body.metadata !== 'object'
        || !('ciphertext' in body.metadata) || typeof body.metadata.ciphertext !== 'string'
        || !('expectedVersion' in body.metadata)) throw new Error('Unexpected fixture metadata patch');
      expect(body.metadata.expectedVersion).toBe(metadataVersion);
      sessionMetadata = { ...sessionMetadata, metadata: body.metadata.ciphertext };
      metadataVersion++;
      return { status: 200, data: { success: true, metadata: { version: metadataVersion } } };
    });
    events = new EventEmitter();
    const pendingAcks = new Set<(error: Error) => void>();
    events.on('disconnect', () => {
      for (const reject of pendingAcks) reject(new Error('socket has been disconnected'));
      pendingAcks.clear();
    });
    const emit = async (event: string, payload: unknown, callback?: (response: unknown) => void) => {
      calls.push(event);
      if (event !== SOCKET_RPC_EVENTS.CALL) return;
      forwardedTimeout = (payload as { timeoutMs?: unknown }).timeoutMs;
      const request = payload as { method: string; params: unknown };
      if (payload && typeof payload === 'object' && 'requestId' in payload && typeof payload.requestId === 'string') {
        issuedRequestIds.push(payload.requestId);
      }
      issuedMethods.push(request.method);
      if (receiveOnMachine) {
        callback?.(await receiveOnMachine(request.method, request.params));
        return;
      }
      if (boundary.stopAcknowledgement !== undefined) {
        callback?.(boundary.stopAcknowledgement);
        return;
      }
      const decoded = await socketRpcCodec.decodeRequestParams(content, request.params, request.method);
      if (request.method === 'owning-machine:stop-session') receivedStops.push(decoded.params);
      if (boundary.mode === 'no_runtime') {
        const executor = createMachineSessionStopLifecycleActionExecutor({ stopSession: createStopSession({
          trackedSessionsByKey: new Map(),
          readHostAttachmentState: async () => ({ status: 'absent' }),
          readTerminalAttachmentInfo: async () => null,
        }) });
        const outcome = await executor.execute('session.stop', decoded.params);
        if (!outcome.ok) throw new Error(outcome.errorCode);
        afterPhysicalStop?.();
        callback?.({ ok: true, result: await socketRpcCodec.encodeResponse(content, outcome.result, decoded.callId) });
        return;
      }
      const stopped = { ok: true, result: await socketRpcCodec.encodeResponse(content, { status: 'stopped' }, decoded.callId) };
      if (boundary.mode === 'delete_stopped') { active = false; afterPhysicalStop?.(); callback?.(stopped); }
      if (boundary.mode === 'slow_stop') setTimeout(() => callback?.(stopped), 22_410);
      // Mirror the relay's existing finite forwarding deadline, not a caller-owned timer.
      if (boundary.mode === 'timeout') setTimeout(() => callback?.({ ok: false, error: 'RPC call timeout' }), 30_000);
      if (boundary.mode === 'stopped') callback?.(stopped);
      if (boundary.mode === 'signal_incomplete') callback?.({ ok: true, result: await socketRpcCodec.encodeResponse(content,
        { status: 'incomplete', reason: 'runner_signal_incomplete', effectAttempted: true }, decoded.callId) });
      if (boundary.mode === 'retirement_failed') callback?.({ ok: true, result: await socketRpcCodec.encodeResponse(content,
        { status: 'incomplete', reason: 'terminal_control_serviceability_retirement_failed', effectAttempted: true,
          failureCause: { phase: 'stop.plain_control_serviceability_retirement', errorClass: 'Error', errorCode: null, httpStatus: 503 } }, decoded.callId) });
      if (boundary.mode === 'action_refused') callback?.({ ok: true, result: await socketRpcCodec.encodeResponse(content,
        { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.stop',
          details: { cause: 'target_outside_led_subtree' } }, decoded.callId) });
      if (boundary.mode === 'action_unknown') callback?.({ ok: true, result: await socketRpcCodec.encodeResponse(content,
        { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { kind: 'outcomeUnknown' } }, decoded.callId) });
      if (boundary.mode === 'requester_foreign' || boundary.mode === 'requester_unconfirmed' || boundary.mode === 'requester_cleanup') {
        const result = SessionStopResultSchema.parse(boundary.mode === 'requester_foreign'
          ? { sessionId: 'another-session', stopped: true }
          : boundary.mode === 'requester_cleanup' ? { sessionId, stopped: false,
            stopOutcome: { status: 'stopped_cleanup_incomplete', reason: 'terminal_attachment_descriptor_retirement_failed' } }
          : { sessionId, stopped: false, stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'transport_ambiguous' } });
        callback?.({ ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) });
      }
      if (boundary.mode === 'disconnect') events.emit('disconnect', 'transport close');
      if (boundary.mode === 'forbidden') callback?.({ ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' });
      if (boundary.mode === 'unavailable') callback?.({ ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' });
    };
    boundary.socket = {
      io: { opts: {}, timeout: () => {}, on: () => {}, off: () => {} },
      on: events.on.bind(events), off: events.off.bind(events),
      connect: () => boundary.mode === 'connect_error'
        ? events.emit('connect_error', new Error('Connection refused'))
        : events.emit('connect'),
      disconnect: () => undefined, close: () => undefined,
      emit,
      // Socket.IO promise acknowledgements reject on disconnect even without an ack timer.
      emitWithAck: (event: string, payload: unknown) => new Promise((resolve, reject) => {
        pendingAcks.add(reject);
        void emit(event, payload, (response) => { pendingAcks.delete(reject); resolve(response); }).catch(reject);
      }),
    };
  });

  afterEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('stops an encrypted Session for a limited API token, whose call has no Account keys', async () => {
    active = true;
    boundary.mode = 'delete_stopped';
    const tokenId = '11111111-1111-4111-8111-111111111111';
    const authorization = { ...ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-execution', binding: {
      serverIdentityId: 'srv_stop_home', accountId: 'stop-owner', principalId: 'stop-owner', credentialId: tokenId,
      grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.stop'] } },
      accountEncryptionMode: 'e2ee', machineId: 'owning-machine', installationId: 'installation-a', custodianAccountId: 'stop-owner',
      actionId: 'session.stop', requestId: 'limited-stop', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'session', sessionId },
    } }), requesterHttpProjection: {
      accountId: 'stop-owner', serverId: 'srv_stop_home', serverIdentityId: 'srv_stop_home', serverHttpBaseUrl: 'https://stop.test',
      accountEncryptionMode: 'e2ee' as const, isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': 'signed' }),
    } };
    const publicKey = encodeBase64(new Uint8Array(32).fill(5));
    const release = retainApiTokenDeploymentContentAccess(authorization, {
      contentPublicKey: publicKey, wrappingSecret: encodeBase64(new Uint8Array(32).fill(3), 'base64url') });
    // The sealed-call admission already proved this token and this exact Session.
    const admitted = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true,
      limitedToken: { request: { input: { sessionId } }, invocationKey: new Uint8Array(32),
        recipientTokenId: tokenId, recipientPublicKey: publicKey,
        sessionDataKey: new Uint8Array(32).fill(4), keylessSessionStatusTarget: undefined } });
    try {
      expect(admitted).not.toBeNull();
      const deps = createCliActionDeps({ token: credentials.token, sessionId: '', mode: 'plain', ctx: null,
        credentials: { token: credentials.token, encryption: null,
          encryptionUnavailable: { ok: false, error: 'client_required', errorCode: 'client_required' } },
        serverIdentityId: 'srv_stop_home', installedCredentials: credentials, externalActionMachineInstallationId: 'installation-a',
        externalActionMachineRequestPrivateKey: encodeBase64(new Uint8Array(64).fill(7), 'base64url') });
      await expect(deps.sessionStop!({ sessionId, stopIntent: 'explicit_stop', context: {
        surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' }, runtimeAccountId: 'stop-owner',
        actionRequestId: 'limited-stop', serverId: configuration.activeServerId, externalActionTarget: { kind: 'session', sessionId },
        actionsSettings: normalizeActionsSettingsV1({ v: 1 }), externalActionExecutionAuthorization: authorization,
      } })).resolves.toMatchObject({ ok: true, sessionId, stopped: true });
      expect(issuedMethods).toEqual([`owning-machine:${RPC_METHODS.STOP_SESSION}`]);
    } finally { admitted?.dispose(); release(); }
  });

  it('records a person Stop from a paired CLI with a fixed Home and an explicit remote Machine', async () => {
    active = true;
    boundary.mode = 'delete_stopped';
    const serverIdentityId = 'srv_stop_home';
    const machineId = 'owning-machine';
    const accountId = 'stop-owner';
    const authentication = { kind: 'terminal' as const, tokenEpoch: 4 };
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: authentication.tokenEpoch,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const pairedCredentials = { ...credentials, token, credentialProvenance: 'stored_session' as const };
    const crypto = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: pairedCredentials.encryption,
    });
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(crypto.contentPublicKeyFingerprint);
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      credentials: pairedCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
      encryptionVariant: 'legacy', encryptionKey: secret, preparedFinalSessionId: sessionId,
      metadata: { machineId, path: '/repo', lifecycleState: 'running',
        claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } },
      agentState: null,
    });
    sessionMetadata = { ...sessionMetadata, encryptionMode: 'e2ee',
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata };
    const actionsSettings = normalizeActionsSettingsV1({ v: 1 });
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      if (String(args[0]).endsWith('/v1/account/encryption/currentness')) return {
        status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint },
      };
      if (String(args[0]).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (String(args[0]).endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
      if (String(args[0]).endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
      if (String(args[0]).endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: {
        id: machineId, active: true, kind: 'persistent', storageMode: 'e2ee', dataEncryptionKey: null,
        revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
        access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
      } } };
      return await get(...args);
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId } } }));
    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
      expect(String(url)).toMatch(/\/v1\/automations\/actions\/index$/);
      return { status: 200, data: { v: 1, rows: [] } };
    });
    const actionId = 'session.stop';
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(String(url)).toBe(`https://stop.test/v1/actions/${actionId}`);
      const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
      if (envelope.v !== 2) throw new Error('Expected the Home relay to carry encrypted Action input');
      const binding = { serverIdentityId, accountId, actionId, requestId: envelope.requestId, authentication,
        target: { kind: 'machine' as const, machineId } };
      const material = { type: 'dataKey' as const, machineKey: resolveAccountContentSecretKey(pairedCredentials.encryption) };
      const opened = openExternalActionRequestV2({ envelope, binding, material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
      if (!opened) throw new Error('Could not open the relayed Action input');
      // The paired HTTP relay authenticates as terminal automation. Exercise the
      // actual receiving Action and Stop effect behind that transport boundary.
      const receiving = createActionExecutor(createCliActionDeps({ token, credentials: pairedCredentials,
        sessionId, mode: 'plain', ctx: null }));
      const execution = await receiving.execute(actionId, opened.input, { surface: 'cli', authority: 'account_automation', actionsSettings });
      return { status: 200, data: prepareExternalActionResponseV2({ request: envelope, binding, material,
        executedMachineId: machineId, randomBytes: length => new Uint8Array(length).fill(6), execution }).response };
    });
    const caller = createCliActionExecutorFromCredentials({ credentials: pairedCredentials,
      serverId: serverIdentityId, serverIdentityId, serverApiUrl: 'https://stop.test', machineId,
      actionsSettingsProvider: { getActionsSettings: () => actionsSettings } });
    const stopped = await caller.execute(actionId, { sessionId },
      { surface: 'cli', authority: 'present_user', serverId: serverIdentityId, serverIdentityId });
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: { stopped: true } });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    expect(readPersistedStop()).toMatchObject({ v: 1, cause: 'explicit_stop', requestId: issuedRequestIds[0] });
    await expectStoppedSessionDelivery(pairedCredentials, sessionId, machineId, '/repo');
  });

  it('uses the admitted Stop route when the lending computer cannot open the guest owner record', async () => {
    active = true;
    const sessionStopAdmission = { sessionId, accountId: 'guest', homeId: 'srv_stop_home',
      machineId: 'lending-machine', installationId: 'lending-installation' };
    const externalActionExecutionAuthorization = { binding: {
      actionId: 'session.archive', accountId: 'guest', serverIdentityId: sessionStopAdmission.homeId,
      sessionStopAdmission,
    } } as unknown as NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;
    const invokeMachineRpc: typeof callMachineRpc = async request => {
      expect(request).toMatchObject({ machineId: sessionStopAdmission.machineId,
        method: RPC_METHODS.STOP_SESSION, request: { sessionId } });
      active = false;
      return { status: 'stopped' };
    };
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
      externalActionExecutionAuthorization };
    const result = await requestSessionStop({ credentials: { token: credentials.token, encryption: null },
      idOrPrefix: sessionId, actionContext: context, stopIntent: 'lifecycle_control', invokeMachineRpc,
      externalAction: { context, effectActionId: 'session.stop',
        privateKey: secret, installationId: 'asking-installation' } });
    expect(result).toMatchObject({ ok: true, sessionId, stopped: true });
  });

  describe.each(['plain', 'e2ee'] as const)('a person signed in on this computer (%s Account)', mode => {
    const home = 'https://stop.test';
    const serverIdentityId = 'srv_stop_home';
    const machineId = 'owning-machine';
    const installationId = 'owner-installation';

    /** Two people: `guest` runs this CLI, `custodian` owns the Machine, `startedBy` is in its process record. */
    async function openHome(options: Readonly<{ custodian: 'guest' | 'owner'; startedBy?: 'guest' | 'another-guest'; online?: boolean;
      signIn?: 'account' | 'terminal' }>) {
      active = true;
      const signIn = options.signIn ?? 'account';
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 4, provenance: { v: 1, kind: signIn,
        authority: signIn === 'account' ? 'present_user' : 'account_automation' } })).toString('base64url')}.signature`;
      const guest = { token, encryption: mode === 'e2ee' ? credentials.encryption : null, credentialProvenance: 'stored_session' as const };
      const contentKeyFingerprint = mode === 'plain' ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: credentials.encryption }).contentPublicKeyFingerprint);
      const fields = buildSessionMetadataEnvelopeFields({
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), credentials: guest,
        accountEncryptionMode: mode,
        ...(mode === 'e2ee' ? { storedContentMode: mode, encryptionVariant: 'legacy' as const, encryptionKey: secret } : { storedContentMode: mode }),
        metadata: { machineId, path: '/repo', lifecycleState: 'running' }, agentState: null,
      });
      sessionMetadata = { ...sessionMetadata, encryptionMode: mode, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata };
      const machineKey = mode === 'e2ee'
        ? await createResourceDataKey({ suite: 'legacy', purpose: 'machine', credentials, mode: 'e2ee' }) : null;
      const sharedKey = machineKey?.mode === 'e2ee' ? machineKey : null;
      const approvals: Record<string, unknown>[] = [];
      const get = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (...args) => {
        const path = new URL(String(args[0]), home).pathname;
        if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(args[0]), []) };
        if (path.startsWith('/v1/artifacts/')) {
          const row = approvals.find(created => created.id === path.split('/').at(-1));
          return row ? { status: 200, data: { ...row, ownerAccountId: 'guest', access: 'owner', encryptionMode: mode,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } } : { status: 404, data: { error: 'Artifact not found' } };
        }
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
        if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: {
          id: machineId, active: options.online !== false, kind: 'persistent', storageMode: mode, revokedAt: null, replacedByMachineId: null,
          managedMachineRef: null, installationId, installationPublicKey: encodeBase64(new Uint8Array(32).fill(9)), accessClass: 'full',
          dataEncryptionKey: sharedKey?.dataEncryptionKey ?? null,
          access: { custodian: { accountId: options.custodian, displayName: 'Custodian' }, resourceMode: mode, accessState: 'ready',
            // The Home's answer for a Machine that runs this person's Sessions without their sign-in.
            ...(options.custodian === 'owner' ? { role: 'use', sessionStart: 'scoped' } : { role: 'manage' }) },
        } } };
        return await get(...args);
      });
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ features: {},
        capabilities: { serverIdentity: { serverIdentityId } } }));
      vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { v: 1, rows: [] } });
      const signedActions: string[] = [];
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        const path = new URL(String(url), home).pathname;
        if (path === '/v1/artifacts/read') return artifactReadResponse(body, () => null);
        if (path === '/v1/artifacts') {
          approvals.push({ ...Object(body) });
          return { status: 200, data: { id: Reflect.get(Object(body), 'id'), headerVersion: 1, bodyVersion: 1 } };
        }
        signedActions.push(path);
        return { status: 409, data: { ok: false, errorCode: 'project_transport_unavailable', error: 'project_transport_unavailable' } };
      });

      const handlers = new Map<string, RpcHandler>();
      const stoppedSessions: string[] = [];
      const received: unknown[] = [];
      registerSessionLifecycleRpcHandlers({ rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
        scopes: MACHINE_SESSION_STOP_RPC_SCOPES,
        // Ending the Session's process is the OS boundary; the Machine's admission and Stop owner stay real.
        actionExecutor: createMachineSessionStopLifecycleActionExecutor({ stopSession: async id => {
          stoppedSessions.push(id);
          active = false;
          return { status: 'stopped' };
        } }),
        requesterSessionRuntime: { serverId: serverIdentityId, resolve: async () => null, release: async () => {},
          readSessionRequester: () => options.startedBy
            ? { accountId: options.startedBy, serverId: serverIdentityId, machineId, installationId } : undefined },
      });
      const machineCodec = sharedKey ? createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: sharedKey.dataKey, encryptionVariant: 'dataKey' }) : null;
      const machineContent: SocketRpcContent = machineCodec?.mode === 'e2ee' ? { mode: 'e2ee', cipher: {
        encryptRaw: async value => machineCodec.encodeRpc(value), decryptRaw: async value => machineCodec.decodeRpc(value) } } : { mode: 'plain' };
      receiveOnMachine = async (method, params) => {
        const decoded = await socketRpcCodec.decodeRequestParams(machineContent, params, method);
        received.push(decoded.params);
        const result = await handlers.get(RPC_METHODS.STOP_SESSION)!(decoded.params, { signal: new AbortController().signal,
          callerAuthority: 'present_user', verifyMachineAdmissionCurrent: async () => true,
          machineAdmission: { actorAccountId: 'guest', custodianAccountId: options.custodian, machineId, installationId,
            role: 'use', encryptionMode: mode } });
        return { ok: true, result: await socketRpcCodec.encodeResponse(machineContent, result, decoded.callId) };
      };
      const stop = async (authority?: 'present_user' | 'account_automation',
        actionsSettings = normalizeActionsSettingsV1({ v: 1 })) => await createCliActionExecutorFromCredentials({ credentials: guest,
        serverId: serverIdentityId, serverIdentityId, serverApiUrl: home,
        actionsSettingsProvider: { getActionsSettings: () => actionsSettings,
          getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: actionsSettings }) },
      }).execute('session.stop', { sessionId }, { surface: 'cli', ...(authority ? { authority } : {}), serverId: serverIdentityId, serverIdentityId });
      return { stop, signedActions, approvals, received, stoppedSessions };
    }

    it.each([
      { signIn: 'account' }, { signIn: 'account', authority: 'present_user' },
      { signIn: 'terminal' }, { signIn: 'terminal', authority: 'account_automation' },
    ] as const)('stops the Session they started on someone else’s Machine and keeps their sign-in at home ($signIn, $authority)', async row => {
      const shared = await openHome({ custodian: 'owner', startedBy: 'guest', signIn: row.signIn });
      const result = await shared.stop('authority' in row ? row.authority : undefined);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sessionId, stopped: true } });
      expect(shared.stoppedSessions).toEqual([sessionId]);
      // Only a person's Stop says that it is one.
      expect(shared.received).toEqual([{ sessionId, ...('authority' in row && row.authority === 'account_automation' ? {} : { stopIntent: 'explicit_stop' }) }]);
      expect(shared.signedActions).toEqual([]);
    });

    it.each([['another guest', 'another-guest'], ['nobody the Machine knows', undefined]] as const)(
      'is refused by the Machine for a Session started by %s', async (_label, startedBy) => {
        const shared = await openHome({ custodian: 'owner', startedBy });
        const result = await shared.stop();
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
          failureCause: { phase: 'session.lifecycle.requester_runtime' } });
        expect(shared.stoppedSessions).toEqual([]);
        const failure = normalizeActionExecuteResult(result);
        if (failure.ok) throw new Error('Expected the Machine to refuse');
        expect(projectCliActionFailure(failure).message ?? '').not.toMatch(/has stopped|start a new Session/i);
      });

    // Approval is decided before the route, so one Account mode covers it.
    it.runIf(mode === 'plain')('asks first when an Agent’s Stop needs approval', async () => {
      const shared = await openHome({ custodian: 'owner', startedBy: 'guest', signIn: 'terminal' });
      const result = await shared.stop('account_automation', normalizeActionsSettingsV1({ v: 1,
        actions: { 'session.stop': { approvalRequiredSurfaces: ['cli'] } } }));
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(shared.approvals).toHaveLength(1);
      expect(shared.received).toEqual([]);
      expect(shared.stoppedSessions).toEqual([]);
    });

    it('says the Stop is unconfirmed when the other person’s Machine is offline', async () => {
      const shared = await openHome({ custodian: 'owner', startedBy: 'guest', online: false });
      receiveOnMachine = async () => ({ ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' });
      const result = await shared.stop();
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { stopped: false,
        stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' } } });
      expect(shared.stoppedSessions).toEqual([]);
    });

    // 4f265f343b5: this computer's Account sign-in stops like a paired terminal, straight at the person's own Machine.
    it.each(['account', 'terminal'] as const)('stops the Session on their own Machine, and the Machine confirms it (%s)', async signIn => {
      const own = await openHome({ custodian: 'guest', signIn });
      const result = await own.stop();
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sessionId, stopped: true } });
      expect(own.stoppedSessions).toEqual([sessionId]);
      expect(own.received).toEqual([{ sessionId, stopIntent: 'explicit_stop' }]);
    });

    it('says the Stop is unconfirmed when their own Machine is offline', async () => {
      const own = await openHome({ custodian: 'guest', online: false });
      receiveOnMachine = async () => ({ ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' });
      const result = await own.stop();
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { stopped: false,
        stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' } } });
      expect(own.stoppedSessions).toEqual([]);
    });
  });

  it.each(['confirmed', 'unconfirmed', 'inactive-offline'] as const)(
    'composes confirmed Delete through real Home refusal and Stop transport (%s)', async outcome => {
      active = outcome !== 'inactive-offline';
      boundary.mode = outcome === 'confirmed' ? 'delete_stopped' : outcome === 'unconfirmed' ? 'requester_unconfirmed' : 'unavailable';
      const http = mockDeleteHttp();
      const result = createDeleteExecutor().execute('session.delete', { sessionId }, deleteContext());
      await vi.advanceTimersByTimeAsync(0);
      expect(await result).toMatchObject(outcome === 'unconfirmed'
        ? { ok: false, errorCode: 'session_stop_unconfirmed' } : { ok: true, result: { success: true } });
      expect(http).toHaveBeenCalledTimes(outcome === 'confirmed' ? 2 : 1);
      expect(issuedMethods).toEqual(outcome === 'inactive-offline' ? [] : ['owning-machine:stop-session']);
      if (outcome === 'inactive-offline') expect(axios.get).not.toHaveBeenCalled();
      expect(calls.filter(event => event === 'delete' || event === SOCKET_RPC_EVENTS.CALL))
        .toEqual(outcome === 'confirmed' ? ['delete', SOCKET_RPC_EVENTS.CALL, 'delete']
          : outcome === 'unconfirmed' ? ['delete', SOCKET_RPC_EVENTS.CALL] : ['delete']);
      if (outcome === 'confirmed') expect(readPersistedStop()).toMatchObject({ cause: 'explicit_stop' });
    },
  );

  it.each(['agent', 'stop-require', 'startup-retiring'] as const)('keeps one real Delete review for %s before Delete or Stop', async variant => {
    active = variant !== 'startup-retiring';
    boundary.mode = 'delete_stopped';
    const startupRetirement = createDisconnectedTerminalHostResumeLifecycle({
      unresolvedTerminalHostSessionIds: new Set(),
      clearUnresolvedTerminalHostSession: () => {},
      findDisconnectedCandidate: () => null,
      resolveResumeGateForCandidate: async () => { throw new Error('No disconnected candidate'); },
      retireCandidate: () => {},
    });
    let finishCleanup!: () => void;
    let reachedDeletionBoundary!: () => void;
    const enteredDeletionBoundary = new Promise<void>(resolve => { reachedDeletionBoundary = resolve; });
    let cleanupFinished = false;
    let inspectedBeforeCleanup = false;
    const cleanup = new Promise<void>(resolve => { finishCleanup = resolve; });
    const stopping = variant === 'startup-retiring' ? startupRetirement.runStop(sessionId, async () => {
      await cleanup;
      cleanupFinished = true;
      return { stopResult: { status: 'stopped' } };
    }) : undefined;
    const http = mockDeleteHttp();
    let reviews = 0;
    const rows = new Map<string, Record<string, unknown>>();
    // Replace Artifact HTTP storage, preserving the real store, encryption,
    // versioned writes, review transitions and fresh origin admission.
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'delete-owner', session: 'delete-signin' })).toString('base64url')}.signature`;
    const currentness = await createAccountSealCurrentnessFixture({ ...credentials, token }, 'srv_delete_home');
    const get = vi.mocked(axios.get).getMockImplementation();
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (String(args[0]).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (String(args[0]).includes('/v1/artifacts/')) {
        const row = rows.get(String(args[0]).split('/').at(-1)!);
        return { status: row ? 200 : 404, data: row };
      }
      if (!get) throw new Error('Missing HTTP boundary');
      return await get(...args);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid Artifact HTTP body');
      const value = body as Record<string, unknown>;
      if (String(url).endsWith('/v1/artifacts/read')) {
        return artifactReadResponse(body, id => { const row = rows.get(id); return row ? { id, ...row } : null; });
      }
      if (String(url).endsWith('/v1/artifacts')) {
        reviews++;
        const id = String(value.id);
        rows.set(id, { ...value, ownerAccountId: 'delete-owner', access: 'owner', encryptionMode: 'e2ee',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
      }
      const id = String(url).split('/').at(-1)!;
      const current = rows.get(id);
      if (!current) throw new Error('Missing Artifact row');
      if (value.expectedHeaderVersion !== undefined) expect(value.expectedHeaderVersion).toBe(current.headerVersion);
      if (value.body !== undefined) expect(value.expectedBodyVersion).toBe(current.bodyVersion);
      const headerVersion = Number(current.headerVersion) + (value.header === undefined ? 0 : 1);
      const bodyVersion = Number(current.bodyVersion) + (value.body === undefined ? 0 : 1);
      rows.set(id, { ...current, ...(value.header === undefined ? {} : { header: value.header }),
        ...(value.body === undefined ? {} : { body: value.body }), headerVersion, bodyVersion });
      return { status: 200, data: { success: true, headerVersion, bodyVersion } };
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'srv_delete_home' } } }));
    const requiringStop = normalizeActionsSettingsV1({ v: 1, actions: { 'session.stop': { approvalRequiredSurfaces: ['ui'] } },
      approvalWaivedSurfaces: { 'session.delete': ['ui'] } });
    const settings = variant === 'stop-require' ? requiringStop : normalizeActionsSettingsV1({ v: 1 });
    const operations = createHostActionOperationRuntime({ machineId: 'owning-machine',
      resolveAccountId: async () => 'delete-owner' });
    const nativeDelete = createNativeSessionDeleteAction({ machineId: 'owning-machine', ingress: { signal: new AbortController().signal },
      // This Session has no managed directory or member process to retire.
      resolveRuntime: async () => { throw new Error('Unexpected Project runtime for an unmanaged Session'); },
      waitForSessionStop: (id: string) => {
        reachedDeletionBoundary();
        return startupRetirement.waitForStop(id);
      },
      isSessionActive: async () => {
        if (stopping && !cleanupFinished) inspectedBeforeCleanup = true;
        reachedDeletionBoundary();
        return active;
      },
      retireRequesterCustody: async () => true,
      nativeOperationRuntime: { readMemberFolderOwner: async () => null,
        prepareNativeOperation: async () => { throw new Error('Unexpected member process for an unmanaged Session'); } },
    });
    const executor = createCliActionExecutorFromCredentials({ credentials: { ...credentials, token, credentialProvenance: 'stored_session' },
      serverId: configuration.activeServerId, serverApiUrl: 'https://delete.test', serverIdentityId: 'srv_delete_home',
      pluginActionExecutionOwner: 'current_process',
      // 041b59b1086d: Delete runs at its exact native Machine, under its real operation owner.
      machineActionDirectTargetTransport: { machineId: 'owning-machine',
        sessionDelete: request => operations.runActionOperation({ actionId: 'session.delete', input: request.input,
          context: request.context, execute: (context: ActionExecutorContext) => nativeDelete({ ...request, context }) }),
        invoke: (method, request, options) => callMachineRpc({ credentials, machineId: 'owning-machine',
          serverUrl: 'https://delete.test', method, request, timeoutMs: null,
          ...(options?.signal ? { signal: options.signal } : {}),
        }),
      },
      actionsSettingsProvider: { getActionsSettings: () => settings,
        getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: settings }) },
    });
    const requested = variant === 'agent'
      ? { ...deleteContext(false), surface: 'agent' as const, authority: 'account_automation' as const }
      : { ...deleteContext(false), actionsSettings: requiringStop };
    const pending = await executor.execute('session.delete', { sessionId }, requested);
    expect(pending, pending.ok ? 'review created' : `${pending.errorCode}: ${pending.error}`)
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (!pending.ok || !pending.result || typeof pending.result !== 'object' || !('artifactId' in pending.result)
      || typeof pending.result.artifactId !== 'string') throw new Error('Missing Delete review');
    expect(http.mock.calls.filter(([request]) => request.method === 'DELETE')).toEqual([]);
    expect(issuedMethods).toEqual([]);
    const deciding = { ...deleteContext(false), surface: 'cli' as const,
      ...(variant === 'stop-require' ? { actionsSettings: requiringStop } : {}) };
    const decision = executor.execute('approval.request.decide', { artifactId: pending.result.artifactId, decision: 'approve' }, deciding);
    try {
      await vi.advanceTimersByTimeAsync(0);
      if (stopping) await enteredDeletionBoundary;
    } finally {
      finishCleanup();
      await stopping;
    }
    await vi.advanceTimersByTimeAsync(0);
    const settled = await decision;
    expect(inspectedBeforeCleanup).toBe(false);
    expect(settled, JSON.stringify({ settled, issuedMethods, calls }))
      .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(reviews).toBe(1);
    // The native owner observes the active runner before Home deletion, so Stop precedes the sole DELETE.
    expect(http.mock.calls.filter(([request]) => request.method === 'DELETE')).toHaveLength(1);
    expect(issuedMethods).toEqual(stopping ? [] : ['owning-machine:stop-session']);
    expect(calls.filter(event => event === 'delete' || event === SOCKET_RPC_EVENTS.CALL))
      .toEqual(stopping ? ['delete'] : [SOCKET_RPC_EVENTS.CALL, 'delete']);
    if (!stopping) expect(readPersistedStop()).toMatchObject({ cause: 'explicit_stop' });
  });

  it.each([
    { mode: 'forbidden', code: 'RPC_FORBIDDEN' },
    { mode: 'requester_foreign', code: 'session_stop_unconfirmed' },
    { mode: 'requester_cleanup', code: 'session_stop_unconfirmed' },
    { mode: 'hold-refused', code: 'metadata_tuple_conflict' },
    { mode: 'cancelled', code: 'cancelled' },
  ])('does not retry Home Delete after real Stop $mode', async ({ mode, code }) => {
    active = true;
    boundary.mode = mode === 'hold-refused' || mode === 'cancelled' ? 'delete_stopped' : mode;
    const lifetime = new AbortController();
    if (mode === 'cancelled') afterPhysicalStop = () => lifetime.abort();
    if (mode === 'hold-refused') vi.mocked(axios.patch).mockRejectedValue(new axios.AxiosError('Fixture metadata refusal', 'metadata_tuple_conflict'));
    const http = mockDeleteHttp();
    const result = createDeleteExecutor().execute('session.delete', { sessionId }, { ...deleteContext(), signal: lifetime.signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toMatchObject({ ok: false, errorCode: code });
    expect(http).toHaveBeenCalledTimes(1);
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
  });

  it('retries after the real empty runtime owner confirms the Session became inactive', async () => {
    active = true;
    boundary.mode = 'no_runtime';
    let attempts = 0;
    vi.spyOn(axios, 'request').mockImplementation(async () => {
      if (attempts++ === 0) { active = false; return { status: 409, data: { error: 'Session is active' } }; }
      return { status: 200, data: { success: true } };
    });
    const result = createDeleteExecutor().execute('session.delete', { sessionId }, deleteContext());
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toMatchObject({ ok: true, result: { success: true } });
    expect(attempts).toBe(2);
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
  });

  it.each([
    // 89042c7fb8f: deleting a Session that is already gone succeeds.
    { status: 404, error: 'Session not found or not owned by user', expected: { ok: true, result: { success: true } } },
    { status: 409, error: 'Session delete condition was lost',
      expected: { ok: false, errorCode: 'session_delete_conflict', details: { error: 'Session delete condition was lost' } } },
  ])('settles the Home answer "$error" without invoking Stop', async ({ status, error, expected }) => {
    const http = mockDeleteHttp().mockResolvedValue({ status, data: { error } });
    expect(await createDeleteExecutor().execute('session.delete', { sessionId }, deleteContext())).toMatchObject(expected);
    expect(http).toHaveBeenCalledTimes(1);
    expect(issuedMethods).toEqual([]);
  });

  it('returns an active refusal after the one permitted Stop and Delete retry', async () => {
    active = true;
    boundary.mode = 'delete_stopped';
    const http = mockDeleteHttp().mockResolvedValue({ status: 409, data: { error: 'Session is active' } });
    const result = createDeleteExecutor().execute('session.delete', { sessionId }, deleteContext());
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toMatchObject({ ok: false, errorCode: 'session_active', details: { error: 'Session is active' } });
    expect(http).toHaveBeenCalledTimes(2);
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
  });

  it.each(['input', 'account', 'home', 'target', 'agent'] as const)('does not borrow a native Delete confirmation for another %s', async variant => {
    const http = mockDeleteHttp();
    const original = deleteContext();
    const context = variant === 'account' ? { ...original, runtimeAccountId: 'another-owner' }
      : variant === 'home' ? { ...original, serverId: 'another-home' }
      : variant === 'target' ? { ...original, externalActionTarget: { kind: 'session' as const, sessionId: 'another-session' } }
      : variant === 'agent' ? { ...original, surface: 'agent' as const, authority: 'account_automation' as const } : original;
    expect(await createDeleteExecutor().execute('session.delete', { sessionId: variant === 'input' ? 'another-session' : sessionId }, context))
      // 02102e614e18: own UI product review cannot become an agent approval Artifact.
      .toMatchObject({ ok: false, errorCode: variant === 'agent' ? 'approvals_not_supported' : 'action_interactive_review_required' });
    expect(http).not.toHaveBeenCalled();
    expect(issuedMethods).toEqual([]);
  });

  it.each(['owning-machine', 'another-machine'])('uses only the installed exact-Machine Stop receiver (%s)', async installedMachineId => {
    active = true;
    boundary.mode = 'unavailable';
    const stoppedSessions: string[] = [];
    const receiver = createMachineSessionStopLifecycleActionExecutor({ stopSession: async target => {
      // Physical process Stop is the OS boundary. Metadata intent, locality,
      // Action transport selection and the actual lifecycle receiver stay real.
      expect(readPersistedStop()).toMatchObject({ cause: 'explicit_stop' });
      stoppedSessions.push(target); active = false; return { status: 'stopped' };
    } });
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: installedMachineId, invoke: async (method, request) => {
        expect(method).toBe('stop-session');
        const result = await receiver.execute('session.stop', request);
        if (!result.ok) throw new Error(result.errorCode);
        return result.result;
      } },
    });
    const result = await deps.sessionStop!({ sessionId, stopIntent: 'explicit_stop', context: { surface: 'cli', authority: 'present_user' } });
    expect(result).toMatchObject(installedMachineId === 'owning-machine'
      ? { ok: true, sessionId, stopped: true }
      : { ok: true, sessionId, stopped: false, stopOutcome: { reason: 'target_daemon_unavailable' } });
    expect(stoppedSessions).toEqual(installedMachineId === 'owning-machine' ? [sessionId] : []);
    expect(issuedMethods).toEqual(installedMachineId === 'owning-machine' ? [] : ['owning-machine:stop-session']);
  });

  it.each([
    { agentId: 'codex', agent: { backendMode: 'appServer', appServerTransport: 'cloud' } },
    ...['cursor', 'droid', 'devin'].map(agentId => ({ agentId, agent: { source: 'cloud' } })),
  ])('refuses remote Cloud Stop while preserving authorized observer cleanup ($agentId)', async ({ agentId, agent }) => {
    boundary.mode = 'stopped';
    sessionMetadata.ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'legacy', secret },
      ownerMetadata: { v: 1, workspace: { machineId: 'owning-machine' }, nativeSession: {
        runtimeDescriptorV1: { v: 1, agentId, agent },
      } },
      randomBytes: length => new Uint8Array(length).fill(17),
    });
    const context = { surface: 'cli', authority: 'present_user' } as const;
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null });
    await expect(deps.sessionStop!({ sessionId, stopIntent: 'explicit_stop', context })).resolves.toMatchObject({
      ok: false, errorCode: 'unsupported_action',
    });
    expect(issuedMethods).toEqual([]);
    expect(readPersistedStop()).toBeNull();

    await expect(deps.sessionStop!({ sessionId, stopIntent: 'lifecycle_control', context })).resolves.toMatchObject({
      ok: true, stopped: true,
    });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    expect(readPersistedStop()).toBeNull();
  });

  it('retains owning-machine retirement diagnostics through the encrypted Stop transport', async () => {
    boundary.mode = 'retirement_failed';
    const result = requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId });
    await vi.advanceTimersByTimeAsync(0);
    await expect(result).resolves.toMatchObject({ ok: true, sessionId, stopped: false, effectAttempted: true,
      failureCause: { phase: 'stop.plain_control_serviceability_retirement', errorClass: 'Error', errorCode: null, httpStatus: 503 },
      stopOutcome: { status: 'stopped_cleanup_incomplete', reason: 'terminal_control_serviceability_retirement_failed' } });
  });

  it('exits 1 with the Machine Stop reason when the runner signal is incomplete', async () => {
    boundary.mode = 'signal_incomplete';
    const output = captureStdoutJsonOutput<unknown>();
    const executor = createDeleteExecutor();
    const priorExitCode = process.exitCode;
    try {
      const command = handleActionsCommand(['invoke', 'session.stop', '--input-json', JSON.stringify({ sessionId }), '--yes', '--json'], {
        readCredentialsFn: async () => ({ ...credentials, credentialProvenance: 'stored_session' }),
        createExecutorFn: () => ({ ...executor, resolveSessionTarget: async id => ({ ok: true, sessionId: id }) }),
      });
      await vi.advanceTimersByTimeAsync(0);
      await command;
      expect(output.json(), output.chunks.join('')).toMatchObject({ ok: false, kind: 'actions_invoke', error: {
        code: 'session_stop_unconfirmed', effectAttempted: true,
        details: { sessionId, stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'runner_signal_incomplete' } },
      } });
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = priorExitCode;
    }
  });

  it.each(['owner_rpc', 'read_account_currentness'] as const)(
    'retains a native %s failure through the public Stop result', async phase => {
      const error = Object.assign(new Error('private transport details'), { code: 'EACCES' });
      const get = vi.mocked(axios.get).getMockImplementation()!;
      if (phase === 'read_account_currentness') vi.mocked(axios.get).mockImplementation(async (...args) => {
        if (String(args[0]).endsWith('/v1/account/encryption/currentness')) throw error;
        return await get(...args);
      });
      const invokeMachineRpc = vi.fn(async () => { throw error; });
      const result = await requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId, invokeMachineRpc });
      // 9d190d48557e (SEC-ODEPLOY-178): preserve the injected closed transport cause, not an undeclared wrapper code.
      // This EACCES is thrown by the HTTP fixture above; no filesystem operation produces it.
      if (phase === 'read_account_currentness') expect(invokeMachineRpc).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: true, stopped: false,
        failureCause: { phase: `stop.${phase}`, errorClass: 'Error',
          errorCode: 'EACCES', httpStatus: null },
        stopOutcome: { status: 'physical_stop_unconfirmed', reason: phase === 'owner_rpc' ? 'target_daemon_unavailable' : 'unexpected_error' },
      });
    });

  it.each([
    { error: Object.assign(new Error('private-read-details'), { code: 'EACCES' }), code: 'EACCES', status: null },
    { error: Object.assign(new TypeError('private-read-details'), { response: { status: 429 } }), code: null, status: 429 },
    { error: Object.assign(new Error('private-read-details'), { code: 'private-error-code' }), code: null, status: null },
  ])('logs the sanitized cause of an optional inactivity read ($code/$status)', async ({ error, code, status }) => {
    boundary.mode = 'no_runtime';
    const get = vi.mocked(axios.get).getMockImplementation()!;
    afterPhysicalStop = () => vi.mocked(axios.get).mockImplementation(async (...args) => {
      if (String(args[0]).includes(`/v2/sessions/${sessionId}`)) throw error;
      return await get(...args);
    });
    const diagnostic = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const result = await requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId });
    expect(result).toMatchObject({ ok: true, stopped: false, stopOutcome: { reason: 'target_session_not_found' } });
    expect(diagnostic).toHaveBeenCalledWith('[SESSION STOP] Could not read Session inactivity', {
      failureCause: { phase: 'stop.session_inactivity_read', errorClass: error.name, errorCode: code, httpStatus: status },
    });
    const record = diagnostic.mock.calls.find(([message]) => message === '[SESSION STOP] Could not read Session inactivity');
    expect(JSON.stringify(record)).not.toContain('private-');
  });

  it('routes layout-one Stop through the Account-owned locality instead of caller-local control', async () => {
    boundary.mode = 'stopped';
    vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
    // Observe the real file logger; only HTTP and Socket.IO are replaced above.
    const diagnostic = vi.spyOn(logger, 'debugLocalFile');
    const actionRequestId = 'f2e910c0-0bdd-4f80-ad96-31dc574c701c';
    const result = requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId,
      actionContext: { surface: 'cli', authority: 'present_user', actionRequestId } });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toContain(SOCKET_RPC_EVENTS.CALL);
      expect(issuedMethods).toEqual(['owning-machine:stop-session']);
      await expect(result).resolves.toEqual({
        ok: true, sessionId, stopped: true,
      });
      expect(calls.filter(event => event === SOCKET_RPC_EVENTS.CALL)).toHaveLength(1);
      expect(readPersistedStop()).toMatchObject({ v: 1, cause: 'explicit_stop' });
      expect(axios.get).toHaveBeenCalledWith(expect.stringContaining(`/v2/sessions/${sessionId}`),
        expect.objectContaining({ headers: expect.objectContaining({
          'X-Happier-Request-Purpose': 'session-detail:session-control',
        }) }));
      expect(issuedRequestIds).toHaveLength(1);
      expect(readPersistedStop()).toMatchObject({ requestId: issuedRequestIds[0] });
      expect(issuedRequestIds[0]).not.toBe(actionRequestId);
      for (const phase of ['stop.resolve_session', 'stop.owner_rpc', 'stop.inactive_projection']) {
        expect(diagnostic.mock.calls).toEqual(expect.arrayContaining([
          ['[external-action-stage]', expect.objectContaining({ actionId: 'session.stop',
            rootRequestId: actionRequestId, stage: `${phase}.begin` })],
          ['[external-action-stage]', expect.objectContaining({ actionId: 'session.stop',
            rootRequestId: actionRequestId, stage: `${phase}.end` })],
        ]));
      }
    } finally { vi.unstubAllEnvs(); }
  });

  it('completes explicit Stop after a real metadata PATCH outlives the generic HTTP cutoff', async () => {
    vi.useRealTimers();
    boundary.mode = 'stopped';
    active = false;
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const patch = vi.mocked(axios.patch).getMockImplementation()!;
    vi.mocked(axios.get).mockRestore();
    vi.mocked(axios.patch).mockRestore();
    const previousTimeout = process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS;
    process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS = '1000';
    reloadConfiguration();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const url = `http://fixture${request.url}`;
      const result = request.method === 'PATCH'
        ? await new Promise<Awaited<ReturnType<typeof patch>>>((resolve, reject) => {
            const timer = setTimeout(() => {
              timers.delete(timer);
              const body = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
              if (body.mode === 'owner' && body.sharedMetadata.expectedVersion !== metadataVersion) {
                resolve({ status: 409, data: { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
                  sharedMetadata: { version: metadataVersion }, agentState: { version: 1 } } });
                return;
              }
              void patch(url, body).then(resolve, reject);
            }, 1500);
            timers.add(timer);
          })
        : await get(url);
      if (!result || typeof result !== 'object' || !('status' in result) || typeof result.status !== 'number'
        || !('data' in result)) throw new Error('Stop fixture HTTP response is invalid');
      response.writeHead(result.status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(result.data));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Stop fixture address');
    try {
      await expect(runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () =>
        requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId }))).resolves.toMatchObject({
        ok: true, sessionId, stopped: true,
      });
      expect(readPersistedStop()).toMatchObject({ cause: 'explicit_stop' });
      expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    } finally {
      for (const timer of timers) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      if (previousTimeout === undefined) delete process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS;
      else process.env.HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS = previousTimeout;
      reloadConfiguration();
    }
  });

  it('retains the persisted person Stop across a fresh automatic-admission read after an ambiguous acknowledgement', async () => {
    boundary.mode = 'disconnect';
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toMatchObject({
      ok: true, stopped: false, stopOutcome: { reason: 'transport_ambiguous' },
    });
    const stop = readPersistedStop();
    expect(stop).toMatchObject({ v: 1, cause: 'explicit_stop', requestId: expect.any(String) });
    expect(resolveSessionAutoResumeAdmissionV1({ metadata: { sessionExplicitStopV1: stop },
      archivedAt: null, machineAvailable: true, authorityAvailable: true })).toBe('held_by_person');
  });

  it('ends the issued physical Stop wait when the ordinary caller lifetime is cancelled', async () => {
    boundary.mode = 'slow_stop';
    const controller = new AbortController();
    const result = requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId, ...{ signal: controller.signal } });
    await vi.advanceTimersByTimeAsync(0);
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    // Cancellation after emission cannot prove whether the receiver stopped.
    const observed: unknown[] = [];
    void result.then(value => observed.push(value));
    await vi.advanceTimersByTimeAsync(0);
    expect(observed).toMatchObject([{
      ok: true, stopped: false, stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'transport_ambiguous' },
    }]);
  });

  it.each([{ path: 'control', data: machinePublication }, ...machinePublicationWithNewField])(
    'stops through the owning daemon with a Home Machine publication at $path', async ({ data }) => {
      active = true;
      boundary.mode = 'delete_stopped';
      const get = vi.mocked(axios.get);
      const readOtherRows = get.getMockImplementation()!;
      get.mockImplementation((url, config) =>
        String(url).endsWith('/v1/machines/owning-machine')
          ? Promise.resolve({ status: 200, data })
          : readOtherRows(url, config));
      const token = `fixture.${Buffer.from(JSON.stringify({ sub: machinePublication.machine.access.custodian.accountId })).toString('base64url')}.fixture`;
      const stopped = await requestSessionStop({ credentials: { ...credentials, token }, idOrPrefix: sessionId,
        stopIntent: 'lifecycle_control' });
      expect.soft(stopped).toMatchObject({ ok: true, stopped: true });
      expect.soft(issuedMethods).toContain(`owning-machine:${RPC_METHODS.STOP_SESSION}`);
      expect(active).toBe(false);
    },
  );

  it('keeps incidental lifecycle cleanup outside the persisted person Stop contract', async () => {
    boundary.mode = 'stopped';
    await expect(requestSessionStop({ credentials, idOrPrefix: sessionId, stopIntent: 'lifecycle_control' }))
      .resolves.toMatchObject({ ok: true, stopped: true });
    expect(readPersistedStop()).toBeNull();
    expect(vi.mocked(axios.patch)).not.toHaveBeenCalled();
  });

  it('settles an admitted local lifecycle Stop without relaying an explicit daemon Stop', async () => {
    boundary.mode = 'delete_stopped';
    active = true;
    const stop = vi.fn(async () => {
      active = false;
      return { status: 'stopped' as const };
    });
    await expect(requestSessionStop({ credentials, idOrPrefix: sessionId, stopIntent: 'lifecycle_control',
      localOwningMachineStop: { machineId: 'owning-machine', stop },
    })).resolves.toMatchObject({ ok: true, stopped: true });
    expect(issuedMethods).toEqual([]);
    expect(stop).toHaveBeenCalledWith(sessionId);
    expect(readPersistedStop()).toBeNull();
  });

  it.each(['explicit_stop', 'lifecycle_control'] as const)('classifies the session.stop front door before persisting its %s intent', async stopIntent => {
    boundary.mode = 'stopped';
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"session.stop": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps });
    const result = await executor.execute('session.stop', { sessionId, stopIntent },
      { surface: 'ui', authority: 'present_user' });
    expect(result).toMatchObject({ ok: true, result: { ok: true, stopped: true } });
    const metadata = { ...(readPersistedStop() ? { sessionExplicitStopV1: readPersistedStop() } : {}) };
    expect(resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true }))
      .toBe(stopIntent === 'explicit_stop' ? 'held_by_person' : 'eligible');
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    if (stopIntent === 'lifecycle_control') expect(vi.mocked(axios.patch)).not.toHaveBeenCalled();
  });

  it.each(['automatic', 'own-child', 'grandchild', 'foreign-child', 'misbound-child', 'mismatched-child', 'self'] as const)(
    'retains physical cleanup but authors durable Stop only for an admitted lead on its own child (%s)', async caller => {
      const refused = caller === 'foreign-child' || caller === 'misbound-child' || caller === 'mismatched-child' || caller === 'self';
      boundary.mode = refused ? 'action_refused' : 'stopped';
      sessionMetadata.manager = { sessionId: caller === 'grandchild' ? 'intermediate-session' : 'lead-session' };
      const callerId = caller === 'self' ? sessionId : caller === 'foreign-child' ? 'foreign-session' : 'lead-session';
      const agentStartContext = resolveCliAgentStartContextV1({
        sessionId: caller === 'mismatched-child' ? 'different-caller' : callerId, machineId: 'owning-machine', directory: '/repo',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        metadata: {}, starterDepth: 0, turnDepth: 1, callerPermissionMode: 'default', settings: accountSettingsParse({}), roles: {},
      });
      if (!agentStartContext || 'ok' in agentStartContext) throw new Error('Expected admitted caller context');
      const actionContext = {
        surface: 'agent' as const, authority: 'account_automation' as const,
        defaultSessionId: callerId, sessionListAccess: 'led_subtree' as const, callerPermissionMode: 'default' as const,
        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'session.stop': { disabledSurfaces: [] } } }),
        actionCaller: caller === 'automatic' ? { kind: 'host' as const }
          : { kind: 'session' as const, sessionId: callerId, starterDepth: 0, turnDepth: 1 },
        ...(caller !== 'automatic' && caller !== 'misbound-child' ? { agentStartContext } : {}),
      };
      // The caller has its own Session identity and an encrypted profile Artifact.
      // Only Account preferences are held; the real catalog opens the profile over HTTP.
      setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
        settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [] });
      const profileId = 'stop-lead-profile';
      const profile = ApprovalProfileArtifactV1Schema.parse({ kind: 'approval-profile.v1',
        profile: { name: 'Lead Session cleanup', approvalWaivedSurfaces: { 'session.stop': ['agent'] } } });
      const key = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
      if (key.mode !== 'e2ee') throw new Error('Expected encrypted profile fixture');
      const profileRow = { id: profileId, ownerAccountId: 'stop-owner', access: 'owner', encryptionMode: 'e2ee',
        header: encodeBase64(encryptWithDataKey(buildApprovalProfileArtifactHeaderV1(profile), key.dataKey)),
        body: encodeBase64(encryptWithDataKey({ body: JSON.stringify(profile) }, key.dataKey)),
        dataEncryptionKey: key.dataEncryptionKey, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      const get = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (...args) => {
        const url = String(args[0]);
        const path = new URL(url, 'http://stop.test').pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [{ ...profileRow, body: undefined }]) };
        if (path === `/v1/artifacts/${profileId}`) return { status: 200, data: profileRow };
        if (callerId !== sessionId && path.endsWith(`/sessions/${callerId}`)) return { status: 200, data: { session: {
          id: callerId, seq: 0, createdAt: 0, updatedAt: 0, active: true, activeAt: 0,
          metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
          encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), share: null,
          machineId: 'owning-machine', ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret }, ownerMetadata: { v: 1,
              workspace: { machineId: 'owning-machine' }, runtime: { approvalProfileId: profileId } },
            randomBytes: length => new Uint8Array(length).fill(19),
          }),
        } } };
        return get(...args);
      });
      // Home membership, metadata HTTP and Socket.IO are the boundaries. The real
      // Action scope guard, profile catalog, Stop service and physical port run.
      vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        if (new URL(String(url), 'http://stop.test').pathname === '/v1/artifacts/read') {
          return artifactReadResponse(body, id => id === profileId ? profileRow : null);
        }
        expect(String(url)).toContain('/v2/sessions/read-batch');
        if (!body || typeof body !== 'object' || !('underSessionId' in body)
          || !('sessionIds' in body) || !Array.isArray(body.sessionIds)
          || !body.sessionIds.every(id => typeof id === 'string')) throw new Error('Expected exact membership read');
        const session = (await axios.get(`/v2/sessions/${sessionId}`)).data.session;
        return { status: 200, data: { results: body.sessionIds.map(id => ({ sessionId: id,
          detail: body.underSessionId === 'lead-session' && id === sessionId
            ? { status: 200, body: { session } } : { status: 404, body: { error: 'not_found' } },
        })) } };
      });
      const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null });
      const executor = createActionExecutor(deps);
      const result = caller === 'automatic' ? await requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId, actionContext })
        : await executor.execute('session.stop', { sessionId }, actionContext);
      expect(result, JSON.stringify(result)).toMatchObject(refused ? { ok: false } : caller === 'automatic'
        ? { ok: true, stopped: true } : { ok: true, result: { ok: true, stopped: true } });
      if (caller === 'self') expect(result).toMatchObject({ errorCode: 'unsupported_action', error: 'self_stop_forbidden' });
      if (caller === 'own-child' || caller === 'grandchild') expect(readPersistedStop()).toMatchObject({ cause: 'explicit_stop', managerSessionId: 'lead-session' });
      else {
        expect(readPersistedStop()).toBeNull();
        expect(vi.mocked(axios.patch)).not.toHaveBeenCalled();
      }
      expect(issuedMethods).toEqual(refused ? [] : ['owning-machine:stop-session']);
      if (caller === 'own-child' || caller === 'grandchild') {
        expect(receivedStops).toEqual([{ sessionId }]);
        const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token, sessionId });
        expect(rawSession).not.toBeNull();
        if (!rawSession) throw new Error('Expected the exact stopped Session');
        const stop = readPersistedStop();
        expect(resolveSessionResumeControlIntent({ rawSession, actionContext, metadata: { sessionExplicitStopV1: stop } }))
          .toBe('manager');
        if (stop && !('status' in stop)) {
          const { managerSessionId: _manager, ...personStop } = stop;
          expect(resolveSessionResumeControlIntent({ rawSession, actionContext, metadata: { sessionExplicitStopV1: personStop } }))
            .toBe('held_by_person');
        }
      }
    });

  it("keeps a person's Stop hold when the Session's lead Stops it again, so only a person resumes it", async () => {
    sessionMetadata.manager = { sessionId: 'lead-session' };
    const agentStartContext = resolveCliAgentStartContextV1({
      sessionId: 'lead-session', machineId: 'owning-machine', directory: '/repo',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      metadata: {}, starterDepth: 0, turnDepth: 1, callerPermissionMode: 'default', settings: accountSettingsParse({}), roles: {},
    });
    if (!agentStartContext || 'ok' in agentStartContext) throw new Error('Expected admitted caller context');
    const leadContext = { surface: 'agent' as const, authority: 'account_automation' as const, agentStartContext,
      actionCaller: { kind: 'session' as const, sessionId: 'lead-session', starterDepth: 0, turnDepth: 1 } };
    const readSession = async () => {
      const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token, sessionId });
      if (!rawSession) throw new Error('Expected the exact Session');
      return rawSession;
    };
    // Metadata HTTP is the boundary: each Stop reads and writes the hold Home holds.
    await recordSessionStopIntent({ credentials, rawSession: await readSession(), sessionId, stopIntent: 'explicit_stop' });
    const personHold = readPersistedStop();
    expect(personHold).toMatchObject({ cause: 'explicit_stop' });
    expect(personHold).not.toHaveProperty('managerSessionId');
    await recordSessionStopIntent({ credentials, rawSession: await readSession(), sessionId, stopIntent: 'explicit_stop',
      actionContext: leadContext });
    expect(readPersistedStop()).toEqual(personHold);
    // The Session's Machine admits Resume from that hold: the lead stays refused; a person's Resume or send resumes.
    const metadata = { sessionExplicitStopV1: readPersistedStop() };
    const rawSession = await readSession();
    expect(resolveSessionResumeControlIntent({ rawSession, actionContext: leadContext, metadata })).toBe('held_by_person');
    expect(resolveSessionResumeControlIntent({ rawSession, executionAuthority: 'present_user', metadata })).toBe('person');
  });

  it.each([
    { mode: 'stopped', failureCode: 'metadata_tuple_conflict', expectedCode: 'metadata_tuple_conflict' },
    { mode: 'stopped', failureCode: 'private-stop-error-payload', expectedCode: 'session_metadata_update_failed' },
  ])('still attempts physical Stop when hold persistence fails ($mode / $expectedCode)', async ({ mode, failureCode, expectedCode }) => {
    boundary.mode = mode;
    const diagnostic = vi.spyOn(logger, 'infoFile');
    const privatePayload = 'private-stop-error-payload';
    vi.mocked(axios.patch).mockRejectedValue(new axios.AxiosError(privatePayload, failureCode, {
      headers: new axios.AxiosHeaders({ Authorization: `Bearer ${privatePayload}` }),
      data: privatePayload,
    }));
    const result = await requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId });
    expect(result).toMatchObject({ ok: false, errorCode: expectedCode, code: expectedCode,
      sessionId, stopped: mode === 'stopped',
      holdRecorded: false, holdFailure: expectedCode,
      ...(mode === 'unavailable' ? { stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' } } : {}),
    });
    expect(SessionStopResultSchema.parse(result)).toMatchObject({ holdRecorded: false, holdFailure: expectedCode });
    expect(result).toMatchObject({ details: { sessionId, stopped: mode === 'stopped',
      holdRecorded: false, holdFailure: expectedCode } });
    expect(readPersistedStop()).toBeNull();
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    expect(axios.patch).toHaveBeenCalledTimes(1);
    expect(diagnostic).toHaveBeenCalledWith('[SESSION STOP] Stop hold not recorded', {
      sessionId, phase: 'write_stop_intent', code: expectedCode, classification: { kind: 'protocol_error', retryable: false },
    });
    expect(diagnostic).toHaveBeenCalledWith('[API] session_metadata_update_failed', expect.objectContaining({ code: expectedCode }));
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain(privatePayload);
    expect(JSON.stringify(result)).not.toContain(privatePayload);
    expect(SessionStopResultSchema.safeParse({ sessionId, stopped: true,
      holdRecorded: false, holdFailure: privatePayload }).success).toBe(false);
  });

  it('keeps the unconfirmed physical Stop result beside a failed hold write', async () => {
    boundary.mode = 'unavailable';
    const savingPatch = vi.mocked(axios.patch).getMockImplementation()!;
    vi.mocked(axios.patch).mockRejectedValue(new axios.AxiosError('Fixture metadata refusal', 'metadata_tuple_conflict'));
    const result = await requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId });
    // The same Stop without a hold failure answers exactly this; the failed hold only rides beside it.
    vi.mocked(axios.patch).mockImplementation(savingPatch);
    const withoutHoldFailure = await requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId });
    expect(withoutHoldFailure).toMatchObject({ ok: true, sessionId, stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' } });
    expect(withoutHoldFailure).not.toHaveProperty('holdFailure');
    expect(result).toMatchObject({ ok: true, sessionId, stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' },
      holdRecorded: false, holdFailure: 'metadata_tuple_conflict' });
    expect(result).not.toHaveProperty('code');
    expect(SessionStopResultSchema.parse(result)).toMatchObject({ holdRecorded: false, holdFailure: 'metadata_tuple_conflict' });
  });

  it.each([
    { mode: 'forbidden', code: 'RPC_FORBIDDEN', message: 'RPC_FORBIDDEN', priorDetails: {} },
    { mode: 'action_refused', code: 'unsupported_action', message: 'unsupported_action:session.stop',
      priorDetails: { cause: 'target_outside_led_subtree' } },
  ])('carries a failed hold through the typed Stop refusal ($mode)', async ({ mode, code, message, priorDetails }) => {
    boundary.mode = mode;
    vi.mocked(axios.patch).mockRejectedValue(new axios.AxiosError('Fixture metadata refusal', 'metadata_tuple_conflict'));
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null });
    const result = await createActionExecutor(deps).execute('session.stop', { sessionId, stopIntent: 'explicit_stop' },
      { surface: 'cli', authority: 'present_user' });
    expect(result).toMatchObject({ ok: false, errorCode: code, error: message });
    if (mode === 'forbidden') expect(result).toMatchObject({ failureCause: { phase: 'stop.owner_rpc', errorCode: code } });
    const failure = normalizeActionExecuteResult(result);
    if (failure.ok) throw new Error('Expected a typed Stop refusal');
    expect(projectCliActionFailure(failure)).toMatchObject({ code, message,
      details: { ...priorDetails, holdRecorded: false, holdFailure: 'metadata_tuple_conflict' } });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    expect(readPersistedStop()).toBeNull();
  });

  it('carries a failed hold and confirmed physical Stop through the public Action failure', async () => {
    boundary.mode = 'stopped';
    vi.mocked(axios.patch).mockRejectedValue(new axios.AxiosError('Fixture metadata transport failure', 'metadata_tuple_conflict'));
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null });
    const executor = createActionExecutor({ ...deps });
    const result = await executor.execute('session.stop', { sessionId, stopIntent: 'explicit_stop' },
      { surface: 'cli', authority: 'present_user' });
    expect(result).toMatchObject({ ok: false, errorCode: 'metadata_tuple_conflict',
      details: { sessionId, stopped: true, holdRecorded: false, holdFailure: 'metadata_tuple_conflict' } });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    expect(readPersistedStop()).toBeNull();
  });

  it.each(['active', 'unreadable', 'inactive'] as const)(
    'settles a proven Stop after one Home projection read (%s)',
    async (projection) => {
      boundary.mode = 'stopped';
      active = projection !== 'inactive';
      const get = vi.mocked(axios.get).getMockImplementation()!;
      let projectionReads = 0;
      vi.mocked(axios.get).mockImplementation(async (...args) => {
        if (String(args[0]).endsWith(`/v2/sessions/${sessionId}`) && issuedMethods.length > 0) {
          projectionReads++;
          if (projection === 'unreadable') throw new axios.AxiosError('Home unavailable', 'EHOSTUNREACH');
        }
        return await get(...args);
      });
      const cleanup = new AbortController();
      const observed: unknown[] = [];
      const operation = requestSessionStop({
        stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId, signal: cleanup.signal,
      }).then(result => { observed.push(result); });
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(issuedMethods).toEqual(['owning-machine:stop-session']);
        expect(observed).toEqual([projection === 'inactive'
          ? { ok: true, sessionId, stopped: true }
          : { ok: true, sessionId, stopped: false, stopOutcome: {
              status: 'stopped_projection_unconfirmed', reason: 'relay_inactive_not_observed',
            } }]);
        expect(projectionReads).toBe(1);
        expect(boundary.connections).toBe(1);
      } finally {
        cleanup.abort();
        await vi.advanceTimersByTimeAsync(0);
        await operation;
      }
    },
  );

  it('accepts the Home’s terminal removal outcome with no daemon to signal', async () => {
    boundary.mode = 'unavailable';
    sessionMetadata.lifecycleStateReason = 'machine_deleted';
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toEqual({
      ok: true, sessionId, stopped: false, stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' },
    });
    expect(boundary.connections).toBe(0);
  });

  it.each([false, true])('classifies a real empty Stop owner with session active=%s after decoding its acknowledgement', async (sessionActive) => {
    boundary.mode = 'no_runtime';
    active = sessionActive;
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toEqual({
      ok: true, sessionId, stopped: false,
      stopOutcome: sessionActive
        ? { status: 'physical_stop_unconfirmed', reason: 'target_session_not_found' }
        : { status: 'already_stopped', reason: 'no_runtime_session_inactive' },
    });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
  });

  it.each(['timeout', 'disconnect'])('preserves ambiguous %s after emission even when session metadata is inactive', async (mode) => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    // Vitest buffers console.log; route it through the real Node console to observe
    // the stdout boundary without replacing the production logger.
    const nodeConsole = new Console(process.stdout, process.stderr);
    vi.spyOn(console, 'log').mockImplementation(nodeConsole.log.bind(nodeConsole));
    boundary.mode = mode;
    const result = requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId });
    await vi.advanceTimersByTimeAsync(30_001);
    await expect(result).resolves.toEqual({
      ok: true, sessionId, stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'transport_ambiguous' },
      failureCause: { phase: 'stop.owner_rpc', errorClass: mode === 'disconnect' ? 'RpcError' : 'Error',
        errorCode: mode === 'disconnect' ? 'RPC_OUTCOME_UNKNOWN' : null, httpStatus: null },
    });
    expect(calls.filter((event) => event === SOCKET_RPC_EVENTS.CALL)).toHaveLength(1);
    expect(stdout).not.toHaveBeenCalled();
  });

  it.each(['public', 'fork_cleanup'])('accepts a bounded %s Stop acknowledgement after the generic caller cutoff', async (entrypoint) => {
    boundary.mode = 'slow_stop';
    let settled = false;
    let fallbackUsed = false;
    const operation = entrypoint === 'public'
      ? requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })
      : cleanupForkChildBestEffort({ credentials, sessionId, fallbackStopSession: async () => {
        fallbackUsed = true;
        return true;
      } });
    const result = operation.then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(20_001);
    expect(settled).toBe(false);
    expect(calls).not.toContain(SOCKET_RPC_EVENTS.CANCEL);
    expect(forwardedTimeout).toBeNull();
    await vi.advanceTimersByTimeAsync(2_410);
    if (entrypoint === 'public') await expect(result).resolves.toMatchObject({ ok: true, sessionId, stopped: true });
    else await expect(result).resolves.toEqual({ status: 'stopped' });
    expect(fallbackUsed).toBe(false);
    expect(calls.filter((event) => event === SOCKET_RPC_EVENTS.CALL)).toHaveLength(1);
  });

  it('retains a definitive authorization refusal', async () => {
    boundary.mode = 'forbidden';
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toMatchObject({
      ok: false, errorCode: 'RPC_FORBIDDEN',
    });
  });

  it.each(['plain', 'e2ee'] as const)('reports a daemon Session origin refusal from the %s Stop transport', async mode => {
    const refusal = {
      error: 'Invalid Session Action origin', errorCode: 'RPC_FORBIDDEN', effectAttempted: false,
      failureCause: { phase: 'rpc.admission.session_action_origin', errorClass: 'UnknownThrownValue',
        errorCode: 'RPC_FORBIDDEN', httpStatus: null },
    };
    boundary.stopAcknowledgement = { ok: true, result: refusal };
    await expect(requestSessionStop({
      stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId,
      // The plaintext decoder returns the nested acknowledgement unchanged.
      ...(mode === 'plain' ? { invokeMachineRpc: async () => refusal } : {}),
    })).resolves.toMatchObject({ ok: false, ...refusal });
  });

  const offlineDiagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
  const offlineAtAdmission = {
    ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN', effectAttempted: false,
    failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 },
    machineAvailabilityDiagnostic: offlineDiagnostic,
  };
  const socketVanished = {
    ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable',
    machineAvailabilityDiagnostic: offlineDiagnostic,
  };
  it.each(['person', 'manager', 'automatic'] as const)(
    'preserves the %s Stop authority through the online local HTTP fallback', async caller => {
      vi.useRealTimers();
      const homeDirectory = await createTempDir('happier-stop-online-');
      vi.stubEnv('HAPPIER_HOME_DIR', homeDirectory);
      reloadConfiguration();
      const physicalStops: string[] = [];
      const app = createDaemonControlApp({
        getChildren: () => [], machineId: 'owning-machine', controlToken: 'test-token',
        spawnSession: async () => ({ type: 'success', sessionId }),
        onHappySessionWebhook: () => {}, requestShutdown: () => {},
        stopSession: async (target, intent) => {
          expect(target).toBe(sessionId);
          physicalStops.push(intent);
          active = false;
          return { status: 'stopped' };
        },
      });
      try {
        await app.listen({ host: '127.0.0.1', port: 0 });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Expected HTTP address');
        writeDaemonState({ pid: process.pid, httpPort: address.port,
          startedAt: Date.now(), startedWithCliVersion: 'test', controlToken: 'test-token' });
        await updateMachineRegistration(() => ({ machineId: 'owning-machine' }));
        boundary.stopAcknowledgement = offlineAtAdmission;
        active = true;
        sessionMetadata.manager = { sessionId: 'lead-session' };
        const agentStartContext = resolveCliAgentStartContextV1({
          sessionId: 'lead-session', machineId: 'owning-machine', directory: '/repo',
          backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
          metadata: {}, starterDepth: 0, turnDepth: 1, callerPermissionMode: 'default',
          settings: accountSettingsParse({}), roles: {},
        });
        if (!agentStartContext || 'ok' in agentStartContext) throw new Error('Expected admitted caller context');
        await expect(requestSessionStop({ credentials, idOrPrefix: sessionId, stopIntent: 'explicit_stop',
          actionContext: caller === 'person' ? { surface: 'ui', authority: 'present_user' } : {
            surface: 'agent', authority: 'account_automation',
            ...(caller === 'manager' ? { agentStartContext,
              actionCaller: { kind: 'session', sessionId: 'lead-session', starterDepth: 0, turnDepth: 1 },
            } : {}),
          },
        })).resolves.toMatchObject({ ok: true, stopped: true });
        expect(physicalStops).toEqual([caller === 'person' ? 'explicit_stop' : 'lifecycle_control']);
        if (caller === 'automatic') expect(readPersistedStop()).toBeNull();
        else if (caller === 'manager') expect(readPersistedStop()).toMatchObject({ managerSessionId: 'lead-session' });
        else {
          expect(readPersistedStop()).toMatchObject({ cause: 'explicit_stop' });
          expect(readPersistedStop()).not.toHaveProperty('managerSessionId');
        }
      } finally {
        await app.close();
        vi.unstubAllEnvs();
        reloadConfiguration();
        await removeTempDir(homeDirectory);
      }
    },
  );

  it.each([
    { name: 'Home refused admission', acknowledgement: offlineAtAdmission, local: true, stopped: true },
    { name: 'Home found the socket gone', acknowledgement: socketVanished, local: true, stopped: true },
    { name: 'Home found the owning Machine offline', acknowledgement: offlineAtAdmission,
      local: false, stopped: false, unavailable: true },
    { name: 'Home issued a plain denial', acknowledgement: { ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' },
      local: true, stopped: false, forbidden: true },
    { name: 'the Machine answered', acknowledgement: { ok: true, result: {
      error: socketVanished.error, errorCode: socketVanished.errorCode, machineAvailabilityDiagnostic: offlineDiagnostic,
    } }, local: true, stopped: false },
  ])('stops only a local runner after a proven Home refusal ($name)', async ({ acknowledgement, local, stopped, forbidden, unavailable }) => {
    vi.useRealTimers();
    const homeDirectory = await createTempDir('happier-stop-home-refusal-');
    vi.stubEnv('HAPPIER_HOME_DIR', homeDirectory);
    reloadConfiguration();
    const runner = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const exited = once(runner, 'exit');
    try {
      await once(runner, 'message');
      const pid = runner.pid;
      if (pid === undefined) throw new Error('Runner PID unavailable');
      const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: configuration.deviceLocalSecretKeyFile });
      await persistAcceptedSpawnMarker({ deviceLocalSecretStorage, trackedSession: {
        pid, trackingKey: legacyPidSessionTrackingKey(pid), happySessionId: sessionId, startedBy: 'daemon',
        spawnOptions: { directory: homeDirectory, terminal: { mode: 'plain' },
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
      } });
      await updateMachineRegistration(() => ({ machineId: local ? 'owning-machine' : 'different-machine' }));
      boundary.stopAcknowledgement = acknowledgement;
      active = true;
      // Home sees the runner's connection end with its process, not when this parent handles the exit event.
      const get = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (...args) => {
        active = !isPidProvablyAbsent(pid);
        return await get(...args);
      });
      const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null });
      const result = await createActionExecutor(deps).execute('session.stop', { sessionId, stopIntent: 'explicit_stop' },
        { surface: 'cli', authority: 'present_user' });
      expect(result, JSON.stringify(result)).toMatchObject(forbidden
        ? { ok: false, errorCode: 'RPC_FORBIDDEN' }
        : { ok: true, result: { sessionId, stopped } });
      if (unavailable) expect(result).toMatchObject({ ok: true, result: {
        effectAttempted: false, failureCause: offlineAtAdmission.failureCause,
        stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' },
      } });
      expect(issuedMethods).toEqual(['owning-machine:stop-session']);
      if (stopped) await exited;
      else {
        expect(runner.exitCode).toBeNull();
        expect(runner.signalCode).toBeNull();
      }
    } finally {
      if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
      await exited;
      vi.unstubAllEnvs();
      reloadConfiguration();
      await removeTempDir(homeDirectory);
    }
  });

  it('preserves a typed receiver Action refusal instead of reporting daemon unavailability', async () => {
    boundary.mode = 'action_refused';
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toMatchObject({
      ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.stop',
      details: { cause: 'target_outside_led_subtree' },
    });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
  });

  it('retains a definitive unavailable-target response', async () => {
    boundary.mode = 'unavailable';
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toMatchObject({
      stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' },
    });
  });

  it.each(['requester_foreign', 'requester_unconfirmed'])('does not confirm a %s public Stop receipt', async mode => {
    boundary.mode = mode;
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toEqual({
      ok: true, sessionId, stopped: false, stopOutcome: { status: 'physical_stop_unconfirmed',
        reason: mode === 'requester_foreign' ? 'target_daemon_unavailable' : 'transport_ambiguous' },
    });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
  });

  it('keeps a receiver Action outcome-unknown response ambiguous even with an inactive row', async () => {
    boundary.mode = 'action_unknown';
    const diagnostic = vi.spyOn(logger, 'infoFile');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toMatchObject({
      ok: true, stopped: false, stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'transport_ambiguous' },
    });
    expect(issuedMethods).toEqual(['owning-machine:stop-session']);
    expect(diagnostic).toHaveBeenCalledWith('[SESSION STOP] Owning-machine acknowledgement failed', {
      sessionId, machineId: 'owning-machine', disposition: 'outcomeUnknown', source: 'receiver_action',
    });
  });

  it('reports unavailable before emission without issuing Stop', async () => {
    boundary.mode = 'connect_error';
    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toMatchObject({
      stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' },
    });
    expect(calls).toEqual([]);
  });
});
