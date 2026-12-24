import axios, { AxiosHeaders } from 'axios';
import Fastify from 'fastify';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import nacl from 'tweetnacl';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { expect, it, onTestFinished, vi } from 'vitest';
import { setActionAudiencePolicy } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  ExternalActionRequestEnvelopeSchema, projectExternalActionApprovalDecisionAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { openExternalActionRequesterAccountContextV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1,
  MachineSessionTerminalCaptureRequestV1Schema, MachineSessionTerminalFinalizeRequestV1Schema } from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { resolveExternalActionRootInvocationAuthority } from '@/api/externalActionExecutionAuthorization';
import { configuration, reloadConfiguration } from '@/configuration';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { releaseUnretainedRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { encodeRequesterCredentials, updateSettings } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { logger } from '@/ui/logger';
import { executeExternalAction } from './executeExternalAction';
import * as machineRpcTransport from '@/session/transport/rpc/machineRpc';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { seedTestServerProfile } from '@/testkit/serverProfiles';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Replace only the private listener and Home's network peers. The Session
// dispatch, artifact owner, approval RPC, and installed Stop remain real.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));

function accountCredentials(accountId: string, person = false) {
  const credential = { sub: accountId, tokenEpoch: 0, provenance: person
    ? { v: 1, kind: 'account', authority: 'present_user' }
    : { v: 1, kind: 'terminal', authority: 'account_automation' } };
  return { token: `e30.${Buffer.from(JSON.stringify(credential)).toString('base64url')}.signature`,
    encryption: null, credentialProvenance: 'stored_session' as const };
}

it.each([
  { actionId: 'session.stop', asked: 'by calling it', placement: 'another Account’s Machine', custodianId: 'custodian' },
  { actionId: 'session.archive', asked: 'by calling it', placement: 'another Account’s Machine', custodianId: 'custodian' },
  { actionId: 'session.stop', asked: 'by calling it', placement: 'the person’s own Machine', custodianId: 'requester' },
  { actionId: 'session.stop', asked: 'with its own approval request', placement: 'another Account’s Machine', custodianId: 'custodian' },
  { actionId: 'session.stop', asked: 'with its own approval request', placement: 'the person’s own Machine', custodianId: 'requester' },
] as const)('replays approved Agent $actionId, asked $asked, on $placement', async ({ actionId, asked, custodianId }) => {
  const deliversToAnotherPerson = asked !== 'by calling it' && custodianId !== 'requester';
  const askedActionId = asked === 'by calling it' ? actionId : 'approval.request.create';
  onTestFinished(() => {
    vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; resetServerFeaturesClientForTests();
  });
  const homeId = 'srv_session_lifecycle';
  const url = 'https://session-home.test';
  const requester = accountCredentials('requester');
  const person = accountCredentials('requester', true);
  const custodian = accountCredentials(custodianId);
  const foreign = accountCredentials('stranger', true);
  const role = 'manage' as const;
  const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    credentials: custodian, requesterCredentials: requester, accountActionCredentials: custodian, externalActionAccountId: custodianId,
    homeServerIdentityId: homeId, machineAccess: { admitted: true, custodianAccountId: custodianId, role },
    accountSettings: { actionsSettingsV1: setActionAudiencePolicy(normalizeActionsSettingsV1({ v: 1, actions: {} }),
      actionId, 'agent', 'ask_first') },
    machineRpcMethods: [RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, RPC_METHODS.STOP_SESSION],
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  const owner = h.daemon.externalActionIngressOwner;
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!owner || !(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine receiver');
  Reflect.set(h.machine, 'token', custodian.token);
  Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event === MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1) {
      const { sessionId } = MachineSessionTerminalCaptureRequestV1Schema.parse(payload);
      return { v: 1, status: 'captured', sessionId, authority: { kind: 'generation', publisherGeneration: '1' } };
    }
    if (event === MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1) {
      const { sessionId } = MachineSessionTerminalFinalizeRequestV1Schema.parse(payload);
      return { v: 1, status: 'closed', sessionId };
    }
    return resolveApiSessionSocketDefaultAck(event, payload);
  } }));
  const serverId = h.f.bootstrap.attribution.serverId;
  h.machine.setRPCHandlers({ spawnSession: h.daemon.spawnSession, stopSession: h.daemon.stopSession, requestShutdown() {} }, {
    externalActionIngressOwner: owner,
    requesterSessionRuntime: { serverId, resolve: h.resolveRequesterRuntime,
      release: runtime => releaseUnretainedRequesterSessionRuntimeContext(runtime,
        [...h.trackedSessionsByKey.values()].map(session => session.requesterSessionRuntimeContext)) },
  });

  const authority = { happyHomeDir: h.f.directory, publicReleaseRing: configuration.publicReleaseRing };
  const bridge = await publishAgentRuntimeDaemonServiceAuthority({ ...authority,
    path: await createAgentRuntimeDaemonServiceAuthorityPath(authority), sessionId: h.sessionId,
    runner: h.runner, retainedAgent: h.retainedAgent, httpPort: 43129, capability: 'a'.repeat(43) });
  h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = bridge.path;
  h.tracked.agentRuntimeDaemonServiceCapabilityHash = bridge.capabilityDigest;
  await seedTestServerProfile({ id: serverId, homeId, serverUrl: url });
  await updateSettings(settings => ({ ...settings, activeServerId: serverId }));
  await updateMachineRegistration(registration => ({ ...registration, accountId: custodianId, machineId: 'machine' }), serverId);
  reloadConfiguration();

  const targetId = 'cmxuzbzzz05v1jpmbd42blf72';
  const runner = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exit = once(runner, 'exit');
  const active = () => runner.exitCode === null && runner.signalCode === null;
  onTestFinished(async () => { if (active()) runner.kill('SIGKILL'); await exit; });
  await once(runner, 'message');
  const pid = runner.pid!;
  const identity = await readProcessIdentityByPid(pid);
  if (!identity) throw new Error('Missing owned target runner identity');
  const target = { ...h.tracked, trackingKey: legacyPidSessionTrackingKey(pid), happySessionId: targetId,
    requesterWorkAttributionV1: undefined, pid, sessionRunnerPid: pid, childProcess: runner,
    processStartTimeMs: identity.processStartTimeMs, processCommandHash: hashProcessCommand(identity.command) };
  h.trackedSessionsByKey.set(target.trackingKey, target);
  let archivedAt: number | null = null;
  const fields = buildSessionMetadataEnvelopeFields({
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials: requester, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    metadata: { machineId: 'machine', path: h.cwd, hostPid: pid, hostProcessStartTimeMs: identity.processStartTimeMs },
    agentState: null,
  });
  const session = createSessionRecordFixture({ id: targetId, encryptionMode: 'plain', machineId: 'machine',
    metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    agentState: fields.agentState, ownerAccountId: 'requester', share: null });
  const stopWrites: Array<{ root: unknown; effect: unknown }> = [];
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body, options) => {
    expect(new URL(String(url)).pathname).toBe(`/v2/sessions/${targetId}`);
    const headers = AxiosHeaders.from(options?.headers);
    const root = headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER);
    const effect = headers.get(EXTERNAL_ACTION_EFFECT_ACTION_HEADER);
    stopWrites.push({ root, effect });
    // What an Agent proposes reaches Home as the asking Account's automation, never as the person who allowed it.
    const admitted = asked === 'by calling it' ? root === `${actionId}-root` && effect === 'session.stop'
      : ownsArtifact(headers.get('Authorization')) && headers.get(AUTHORITY_CEILING_HEADER_V1) === 'account_automation';
    if (!admitted) return { status: 403, data: { error: 'access_denied' } };
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (patch.mode !== 'owner') throw new Error('Expected owner metadata');
    session.metadata = patch.sharedMetadata.ciphertext;
    session.ownerMetadata = patch.ownerMetadata;
    session.agentState = patch.agentState.ciphertext;
    session.metadataVersion = patch.sharedMetadata.expectedVersion + 1;
    session.agentStateVersion = patch.agentState.expectedVersion + 1;
    return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: session.metadataVersion }, agentState: { version: session.agentStateVersion } }) };
  });
  const homeRead = vi.mocked(axios.get).getMockImplementation()!;
  const homeWrite = vi.mocked(axios.post).getMockImplementation()!;
  const accountForBearer = (bearer: unknown) => bearer === `Bearer ${custodian.token}` ? custodianId
    : bearer === `Bearer ${foreign.token}` ? 'stranger' : 'requester';
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname;
    if (path === '/v1/account/profile') return Response.json({ id:
      accountForBearer(new Headers(args[1]?.headers ?? (input instanceof Request ? input.headers : undefined)).get('Authorization')) });
    if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
      return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
    return await homeFetch(...args);
  });
  const artifactHome = Fastify();
  registerPlainArtifactRoutes(artifactHome, 'requester');
  onTestFinished(() => artifactHome.close());
  let artifactId: string | undefined;
  const rootActions: Array<{ actionId: string; accountId: string }> = [];
  const delivered: Array<{ method: string; result: unknown }> = [];
  const phaseLog = vi.spyOn(logger, 'warnLocalFile');
  let personDecisionRoot: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
  let personDecisionDelivery: typeof personDecisionRoot;
  const archiveAttempts: boolean[] = [];
  // On another person's Machine the requester's sign-in is one limited to that Machine.
  const ownsArtifact = (authorization: unknown) => typeof authorization === 'string'
    && readAccountIdFromToken(authorization.slice('Bearer '.length)) === 'requester';
  const forwardArtifact = async (method: 'GET' | 'POST', url: string, authorization: unknown, body?: unknown) => {
    const { pathname, search } = new URL(url);
    if (!ownsArtifact(authorization)) {
      if (pathname === '/v1/artifacts/read') return artifactReadResponse(body, () => null);
      return { status: 404, data: { error: 'not_found' } };
    }
    const result = await artifactHome.inject({ method, url: pathname + search, payload: JSON.stringify(body),
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' } }) });
    const data = result.json();
    if (method === 'POST' && pathname === '/v1/artifacts' && result.statusCode === 200) artifactId = data.id;
    return { status: result.statusCode, data };
  };
  const installationPublicKey = Buffer.from(h.f.installation.publicKey, 'base64url').toString('base64');
  const getMachine = async (options: Parameters<typeof axios.get>[1]) => {
    const response = await homeRead(`${url}/v1/machines/machine`, options);
    return { ...response.data.machine, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
      installationPublicKey };
  };
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === `/v2/sessions/${targetId}`) return { status: 200, data: { session: { ...session, active: active(), archivedAt } } };
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: { v: 1, rows: [] } };
    if (path === '/v1/machines') return { status: 200, data: [await getMachine(args[1])] };
    if (path === '/v1/machines/machine') return { status: 200, data: { machine: await getMachine(args[1]) } };
    if (path === '/v1/account/profile') return { status: 200, data: { id: accountForBearer(args[1]?.headers?.Authorization) } };
    if (path.startsWith('/v1/artifacts/')) return forwardArtifact('GET', String(args[0]), args[1]?.headers?.Authorization);
    const response = await homeRead(...args);
    if (path === `/v2/sessions/${h.sessionId}`) return { ...response, data: { session: { ...response.data.session,
      metadata: JSON.stringify({ ...JSON.parse(response.data.session.metadata), permissionMode: 'default' }) } } };
    return response;
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === '/v1/artifacts' || path.startsWith('/v1/artifacts/'))
      return forwardArtifact('POST', String(args[0]), args[2]?.headers?.Authorization, args[1]);
    if (path === `/v2/sessions/${h.sessionId}/pending`) return { status: 200, data: { didWrite: true,
      message: { localId: args[1] && typeof args[1] === 'object' ? Reflect.get(args[1], 'localId') : undefined } } };
    if (path.startsWith(`/v2/sessions/${h.sessionId}/pending/`) && path.endsWith('/delivery/block'))
      return { status: 200, data: { ok: true } };
    if (path === `/v2/sessions/${targetId}/archive`) {
      archiveAttempts.push(active());
      if (active()) return { status: 409, data: { error: 'session_active' } };
      archivedAt = 1234;
      return { status: 200, data: { success: true, archivedAt } };
    }
    if (path.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
    if (path === '/v1/actions/approval.request.decide') {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(JSON.stringify(args[1])));
      if (request.executionAuthorization?.binding.accountId === 'requester') {
        personDecisionDelivery = request.executionAuthorization;
        // Another person's Machine records the requester's Allow itself, so this one arrives.
        if (deliversToAnotherPerson) {
          const answered = await executeExternalAction({ ...owner, actionId: 'approval.request.decide', envelope: request.envelope,
            executionAuthorization: request.executionAuthorization,
            principal: { accountId: 'requester', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
            currentMachineId: 'machine', currentAccountId: custodianId, currentInstallationId: h.f.installation.installationId,
            verifyExecutionAuthorization: async () => true, signal: h.signal });
          if (answered.kind !== 'response') throw new Error(`The Machine refused the Allow: ${JSON.stringify(answered)}`);
          return { status: 200, data: answered.response };
        }
      }
      // The requester has recorded consent. Interrupt its delivery so the
      // real installed recovery RPC consumes that exact approved Artifact.
      return { status: 503, data: { error: 'temporarily_unavailable' } };
    }
    const match = path.match(/^\/v1\/actions\/([^/]+)\/execution-authorization$/u);
    if (!match) return await homeWrite(...args);
    const requestedAction = decodeURIComponent(match[1]!);
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
    const decision = requestedAction === 'approval.request.decide';
    const accountId = accountForBearer(args[2]?.headers?.Authorization);
    rootActions.push({ actionId: requestedAction, accountId });
    const minted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `${requestedAction}-root`, binding: {
      accountId, custodianAccountId: custodianId, serverIdentityId: homeId,
      authentication: { kind: decision ? 'account' : 'terminal', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      machineId: 'machine', installationId: h.f.installation.installationId, admittedMachineRole: role,
      actionId: requestedAction, requestId: request.envelope.requestId, target: request.envelope.target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
      ...(request.sessionActionOrigin ? { sessionActionOrigin: request.sessionActionOrigin } : {}),
      ...(request.sessionActionSource ? { sessionActionSource: request.sessionActionSource } : {}),
      ...(decision && request.envelope.v === 1 ? { approvalDecisionAdmission: projectExternalActionApprovalDecisionAdmissionV1(request.envelope.input) } : {}),
    } });
    if (decision && accountId === 'requester') personDecisionRoot = minted;
    return { status: 200, data: minted };
  });

  // Home is a transport boundary in this fixture. Deliver the raw child to
  // the real installed admission and let it decide whether the Agent origin
  // authorizes this RPC. A successful replay does not issue this raw child.
  vi.spyOn(machineRpcTransport, 'callMachineRpc').mockImplementation(async request => {
    const authorization = request.externalAction?.context.externalActionExecutionAuthorization;
    if (request.method !== RPC_METHODS.STOP_SESSION || !authorization?.binding.sessionActionOrigin) {
      throw new Error(`Unexpected Home Machine RPC: ${request.method}`);
    }
    const originalActionEnvelope = request.externalAction?.context.originalActionEnvelope;
    const result = await manager.handleRequest({
      method: `${request.machineId}:${request.method}`, params: JSON.stringify(request.request),
      callerAuthority: resolveExternalActionRootInvocationAuthority(authorization),
      sessionActionOrigin: authorization.binding.sessionActionOrigin,
      ...(originalActionEnvelope ? { originalActionEnvelope: ExternalActionRequestEnvelopeSchema.parse(originalActionEnvelope) } : {}),
    }, undefined, 'authenticated_home_socket');
    const reply = typeof result === 'string' ? JSON.parse(result) : result;
    delivered.push({ method: request.method, result: reply });
    if (reply && typeof reply === 'object' && typeof reply.error === 'string' && typeof reply.errorCode === 'string') {
      throw new RpcError(reply.error, reply.errorCode);
    }
    return reply;
  });

  const callExactMachineRpc = machineRpcTransport.callExactMachineRpc;
  vi.spyOn(machineRpcTransport, 'callExactMachineRpc').mockImplementation(async request => {
    if (request.method === RPC_METHODS.APPROVAL_REQUEST_DECIDE
      || request.method === RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED) {
      return { ok: false, errorCode: 'outcome_unknown', error: 'Outcome unknown' };
    }
    return await callExactMachineRpc(request);
  });

  const proposal = await h.dispatch({ kind: 'action.execute', surface: 'agent', actionId: askedActionId,
    requestId: h.operationBase().requestId, toolCallId: 'tool-lifecycle',
    input: asked === 'by calling it' ? { sessionId: targetId } : { actionId, actionArgs: { sessionId: targetId },
      summary: 'Stop this Session', createdBy: { surface: 'session_agent', sessionId: h.sessionId } },
    witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' } });
  expect(proposal, JSON.stringify({ proposal, rootActions })).toMatchObject({
    ok: true, result: { outcome: { ok: true, ...(asked === 'by calling it' ? { result: { kind: 'approval_request_created' } } : {}) } },
  });
  if (!artifactId) throw new Error('Agent request did not persist an approval');
  const admittedApprovalId = artifactId;
  const store = createCliApprovalsArtifactStore({ credentials: requester, serverHttpBaseUrl: url });
  const readApproval = async () => ApprovalRequestV2Schema.parse(await store.approvalsGet({ artifactId: admittedApprovalId }));
  expect(await readApproval()).toMatchObject({ status: 'open', executionOriginV1: { externalActionExecutionAuthorization: {
    binding: { actionId: askedActionId, accountId: 'requester', custodianAccountId: custodianId,
      sessionActionOrigin: { caller: { kind: 'session', sessionId: h.sessionId } } },
  } } });
  const decide = (credentials: typeof person) => createCliActionExecutorFromCredentials({ credentials, serverId,
    serverApiUrl: url, machineId: 'machine', externalActionClient: true, readCredentials: async () => credentials,
  }).execute('approval.request.decide', { artifactId: admittedApprovalId, decision: 'approve', serverIdentityId: homeId },
    { surface: 'cli', authority: 'present_user' });
  const refused = await decide(foreign);
  expect(refused).toMatchObject({ ok: false });
  expect(await readApproval()).toMatchObject({ status: 'open' });
  expect(active()).toBe(true);
  expect(delivered).toEqual([]);

  const decided = await decide(person);
  const consent = await readApproval();
  expect(consent.decision?.kind, JSON.stringify({ decided, rootActions })).toBe('approve');
  if (deliversToAnotherPerson) {
    expect({ status: consent.status, execution: consent.execution }, JSON.stringify({ decided, rootActions, stopWrites }))
      .toMatchObject({ status: 'executed', execution: { ok: true } });
    await exit;
    expect(active()).toBe(false);
    expect(stopWrites.length).toBeGreaterThan(0);
    return;
  }
  // Model delivery of already recorded consent when its first response did
  // not reach the caller. Home supplies an admission and the same receiver
  // opens private custody from the original Agent Session authorization.
  const replay = (accountId: string, callerInputAuthorization?: RpcHandlerContext['callerInputAuthorization']) =>
    manager.invokeLocal(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, { artifactId: admittedApprovalId }, {
      signal: h.signal,
      rpcContext: { callerAuthority: 'present_user', callerInputAuthorization,
        machineAdmission: { actorAccountId: accountId, custodianAccountId: custodianId,
          machineId: 'machine', installationId: h.f.installation.installationId, role, encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => !h.signal.aborted },
    });
  expect(consent.status, JSON.stringify({ decided, rootActions })).toBe('approved');
  expect(await replay('stranger')).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
  expect((await readApproval()).status).toBe('approved');
  expect(active()).toBe(true);
  const preparePersonAuthorization = async () => {
    if (!personDecisionRoot) throw new Error('Home did not mint human Decision admission');
    const purpose = { kind: 'external_action' as const };
    const decidingAuthorization = personDecisionDelivery?.requesterAccountContext ? personDecisionDelivery
      : sealExternalActionRequesterAccountContextV1({
      authorization: personDecisionRoot, purpose,
      invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
      credentials: await encodeRequesterCredentials(person), accountProofKeys: resolveAccountProofKeys(person),
      installationPublicKey: decodeBase64(h.f.installation.publicKey, 'base64url'), randomBytes: nacl.randomBytes,
    });
    const open = openExternalActionRequesterAccountContextV1({ authorization: decidingAuthorization, purpose,
      machineId: 'machine', installationId: h.f.installation.installationId, serverIdentityId: homeId,
      installationPrivateKey: decodeBase64(h.f.installation.privateKey, 'base64url'), includeInvocation: true });
    expect(Boolean(open), 'The Home wire root must round-trip with the installed fixture key').toBe(true);
    const start = phaseLog.mock.calls.length;
    const prepared = await owner.prepareRequesterAccountContext?.({ authorization: decidingAuthorization, signal: h.signal });
    if (!prepared) {
      const refusals = phaseLog.mock.calls.slice(start).flatMap(([message, witness]) =>
        message === '[external-action-phase]' && witness && typeof witness === 'object'
          ? [{ phase: Reflect.get(witness, 'phase'), branch: Reflect.get(witness, 'refusalBranch'),
            stack: Reflect.get(witness, 'stackFrames'), code: Reflect.get(witness, 'errorCode') }] : []);
      throw new Error(`The deciding person’s custody was unavailable ${JSON.stringify({ refusals })}`);
    }
    onTestFinished(async () => { await prepared.dispose?.(); });
    return prepared.authorization;
  };
  const localStop = vi.spyOn(h.machine, 'invokeLocalMachineAction');
  const personAuthorization = custodianId === 'requester' ? undefined : await preparePersonAuthorization();
  const result = await replay('requester', personAuthorization);
  delivered.push({ method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, result });
  const { status, execution } = await readApproval();
  expect({ status, execution }, JSON.stringify({ decided, delivered, rootActions, archiveAttempts, stopWrites }))
    .toMatchObject({ status: 'executed', execution: { ok: true } });
  expect(delivered.map(entry => entry.method)).not.toContain(RPC_METHODS.STOP_SESSION);
  expect(localStop.mock.calls.map(([method]) => method)).not.toContain(RPC_METHODS.STOP_SESSION);
  expect(stopWrites.length).toBeGreaterThan(0);
  await exit;
  expect(active()).toBe(false);
  const hold = readSessionExplicitStopV1FromMetadata(tryDecryptSessionOwnerMetadataView({
    rawSession: session, credentials: requester, accountEncryptionMode: 'plain',
  }));
  if (actionId === 'session.stop') expect(hold).toMatchObject({ requestId: (await readApproval()).executionOriginV1
    ?.externalActionExecutionAuthorization?.binding.requestId });
  else expect(hold).toBeNull();
  expect(rootActions.filter(root => root.actionId === askedActionId)).toEqual([{ actionId: askedActionId, accountId: 'requester' }]);
  expect(archiveAttempts).toEqual(actionId === 'session.archive' ? [true, false] : []);
  expect(archivedAt).toBe(actionId === 'session.archive' ? 1234 : null);
});
