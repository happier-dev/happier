import { expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { projectProtectedSessionRunSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createSessionRpcAuthorization } from '@/api/session/client/sessionRpcAuthorization';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { createCapabilitiesService } from '@/capabilities/service';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import * as processCustody from '@/subprocess/supervision/processCustody';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor, readReviewStartActionResultV1 } from '@happier-dev/protocol/actions';
import { createReviewRecordPortV1, type ReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { doesExternalActionConsumeRequesterAccountContentV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { PluginError } from '@happier-dev/plugin-sdk';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createOpenCodeAgentRuntime } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime.js';
import { createOpenCodeServerRuntimeAssembly } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.js';
import { createContextFixture, managedServiceHandle } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit.js';
import { createExecutionRunProviderRefusal } from './errors';
import { createNativeAgentSessionExecutionRunHostRuntime } from './nativeAgentExecutionRun';
import { createNativeSessionBoundary, createVoiceSessionContextLease } from './testkit/nativeSessionContext';
import { runRequesterAttributionCase, withAdmittedSessionRun, type AdmittedSessionRunFixture } from './testkit/admittedSessionRun.composed';

const parentResume = { nativeResumeIdentityV1: { v: 1 as const, vendorResumeId: 'parent-conversation' } };
const replay = { kind: 'side_question.v1', strategy: 'recent_messages', maxSeedChars: 4000, transcriptAccess: false } as const;
const guestAccountId = 'guest-account';
const guestToken = `header.${Buffer.from(JSON.stringify({ sub: guestAccountId })).toString('base64url')}.signature`;

it('preserves the native Session principal for a same-Account local-channel Run start with attribution only', async () => {
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const { sessionId } = fixture.session;
    const principal = fixture.requesterWorkAttributionV1;
    const bridge = fixture.bridge!;
    const context = { sessionId, cwd: fixture.directory, runtimeAccountId: principal.accountId, serverId: principal.serverId,
      serverUrl: fixture.serverHttpBaseUrl, machineId: principal.machineId,
      readRequesterWorkAttributionV1: async () => principal, readPromptCredentials: async () => fixture.credentials };
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: principal.machineId, encryptionMode: 'plain' });
    registerExecutionRunActionRpcHandlers(rpc, { defaultSessionId: sessionId, ...context,
      executor: createExecutionRunRpcActionExecutor({ manager: bridge, context,
        policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true }) });
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const method = SESSION_RPC_METHODS.EXECUTION_RUN_START;
    const result = await rpc.handleRequest({ method: `${sessionId}:${method}`,
      authorization: resolveSocketRpcSameAccountSessionAuthorizationV1(method, sessionId, { admittedAgentStart: true })!,
      callerAuthority: 'account_automation', params: { sessionId, intent: 'delegate', instructions: 'Answer the task.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, modelSelection: null, connectedServices: null },
    }, undefined, 'local_session_channel', { requesterWorkAttributionV1: principal });
    const parsed = ExecutionRunStartResponseSchema.parse(result);
    try {
      // Undefined leaves the Run on the incumbent native Session qualification path.
      expect(bridge.get(parsed.runId)?.nativeRequester).toBeUndefined();
      await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(parsed.runId)]);
      expect(native.opens).toHaveLength(1);
    } finally { await bridge.stop(parsed.runId); }
  } });
});

it('retains the authenticated local root when a child Run cannot reconstruct requester identity from its Session', { timeout: 75_000 }, async () => {
  await withAdmittedSessionRun({ directOwner: true, parentRuntime: true, parentActive: true,
    parentMetadata: { machineId: 'admitted-machine' }, run: async fixture => {
      const { sessionId } = fixture.session;
      const installation = fixture.requesterWorkAttributionV1;
      const serverIdentityId = fixture.session.getServerIdentityId()!;
      const target = { kind: 'machine' as const, machineId: installation.machineId };
      const context = { sessionId, cwd: fixture.directory, runtimeAccountId: installation.accountId,
        serverId: installation.serverId, serverUrl: fixture.serverHttpBaseUrl, machineId: installation.machineId,
        readHomeServerIdentityId: () => serverIdentityId,
        readRequesterWorkAttributionV1: async () => null, readPromptCredentials: async () => fixture.credentials };
      const bridge = fixture.bridge!;
      const receiver = createExecutionRunRpcActionExecutor({ manager: bridge, context,
        policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true });
      const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: installation.machineId,
        encryptionMode: 'plain' });
      registerExecutionRunActionRpcHandlers(rpc, { defaultSessionId: sessionId, ...context, executor: receiver });
      // Replace the OS observation only. The local socket, admission and both Action owners stay real.
      vi.spyOn(processCustody, 'resolveProcessCustodyPeerIdentityExecutable').mockReturnValue('fixture-peer-identity');
      vi.spyOn(processCustody, 'observeLocalIpcPeerIdentity').mockResolvedValue({ pid: process.pid, uid: process.getuid?.() ?? null });
      const birth = await captureProcessBirthWitness(process.pid);
      enableLocalSessionRpcCalls();
      const retire = await registerLocalSessionRpcTarget({ sessionId, credentialToken: fixture.credentials.token,
        handleRequest: (request, localActionContext) => rpc.handleRequest(request, undefined, 'local_session_channel', localActionContext),
        cancelRequest: requestId => rpc.cancelTransportRequest(requestId), readTrustedCaller: async () => birth });
      const controlToken = 'fixture-local-root-control';
      const capabilities = createCapabilitiesService({
        capabilities: [executionRunsCapability],
        checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
        buildContext: async () => { throw new Error('Effectful capability discovery is unavailable'); },
      });
      const executor = createCliActionExecutor({
        token: fixture.credentials.token, credentials: fixture.credentials, sessionId, mode: 'plain', ctx: null,
        serverId: installation.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
        machineActionDirectTargetTransport: { machineId: installation.machineId,
          invoke: async method => {
            if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
            throw new Error(`Attached Run called unexpected Machine method ${method}`);
          } },
      });
      const app = createDaemonControlApp({ machineId: installation.machineId, controlToken, getChildren: () => [],
        stopSession: async () => { throw new Error('Unexpected Session stop'); },
        spawnSession: async () => { throw new Error('Parent Session is already hosted'); },
        requestShutdown: () => {}, onHappySessionWebhook: () => {}, externalActionApi: {
          currentServerId: installation.serverId, currentAccountId: installation.accountId,
          currentServerHttpBaseUrl: fixture.serverHttpBaseUrl, executor,
          resolvePluginExecutionOriginContext: async () => ({ serverIdentityId, machineId: installation.machineId }),
          resolveInstallationId: () => installation.installationId, resolveTarget: async () => target,
          verifyPat: async () => { throw new Error('Local root does not use a PAT'); },
        } });
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      try {
        const response = await app.inject({ method: 'POST', url: '/actions/root/execute',
          headers: { 'x-happier-daemon-token': controlToken }, payload: { actionId: EXECUTION_RUN_START_ACTION_ID_V1, target,
            input: { sessionId, intent: 'delegate', instructions: 'Answer the task.', permissionMode: 'read_only',
              retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
              backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, modelSelection: null, connectedServices: null },
          } });
        expect(response.statusCode, response.body).toBe(200);
        const result = response.json();
        expect(result, JSON.stringify({ response: result, daemon: fixture.daemonObservations })).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
        const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
        try {
          expect(bridge.get(runId)?.nativeRequester).toMatchObject({ kind: 'isolated', separationRequired: false,
            requester: { ...installation, serverId: serverIdentityId } });
          await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(runId)]);
          expect(native.opens).toHaveLength(1);
        } finally { await bridge.stop(runId); }
      } finally {
        await app.close();
        await retire();
      }
    } });
});

it('carries a protected encrypted requester from signed Start into the native child Run', { timeout: 75_000 }, async () => {
  await runRequesterAttributionCase('protected child', false, { directOwner: true, parentRuntime: true, run: async fixture => {
    const { sessionId } = fixture.session;
    const requester = fixture.requesterWorkAttributionV1;
    const installed = { ...requester, accountId: 'installed-account' };
    const { installationId, publicKey } = await readOrCreateInstallationIdentity();
    const home = 'srv_admitted_home';
    const method = SESSION_RPC_METHODS.EXECUTION_RUN_START;
    const start = { sessionId, intent: 'delegate', instructions: 'Answer the task.', permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, modelSelection: null, connectedServices: null };
    const sealStart = (requestId: string, params: Readonly<Record<string, unknown>>) => sealExternalActionRequesterAccountContextV1({
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
        accountId: requester.accountId, custodianAccountId: installed.accountId, admittedMachineRole: 'use',
        authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'e2ee',
        serverIdentityId: home, machineId: installed.machineId, installationId, actionId: EXECUTION_RUN_START_ACTION_ID_V1,
        requestId, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId },
      } }), credentials: {
        token: fixture.credentials.token, encryption: { publicKey: Buffer.alloc(32, 7).toString('base64'),
          machineKey: Buffer.alloc(32, 8).toString('base64') },
      }, purpose: { kind: 'machine_rpc', method, params },
      installationPublicKey: Buffer.from(publicKey, 'base64url'), randomBytes: nacl.randomBytes });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: installed.machineId,
      encryptionMode: 'plain', protectedSessionRequester: { accountId: requester.accountId, homeServerIdentityId: home },
      authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: installed.machineId,
        serverUrl: fixture.serverHttpBaseUrl, isClosed: () => false, readHomeServerIdentityId: () => home }),
      prepareRequesterAccountContext: async () => { throw new Error('The protected runner cannot read the requester’s Account credentials'); } });
    const bridge = fixture.bridge!;
    // Observe the actual Run owner while distinguishing transport from fixture preparation failures.
    const startBridge = bridge.start.bind(bridge);
    let startFailure: unknown;
    vi.spyOn(bridge, 'start').mockImplementation(async (...args) => {
      try { return await startBridge(...args); }
      catch (error) {
        startFailure = error instanceof Error ? { code: 'code' in error ? error.code : undefined,
          frames: error.stack?.split('\n').filter(line => /^ +at /.test(line)).slice(0, 7) } : null;
        throw error;
      }
    });
    // The Session access writer is a Home boundary; a refused requester must never reach it.
    const grantAttachedRunTeamVisibility = vi.fn(async () => ({ ok: true as const }));
    // The daemon answers the requester's Run settings and can withhold their Review settings.
    let settingsWithheld = false;
    const readProtectedRunSettings = vi.fn(async () => projectProtectedSessionRunSettings({
      settings: accountSettingsParse({}), ...(settingsWithheld ? { settingsWithheld } : {}) }));
    const context = { sessionId, cwd: fixture.directory, runtimeAccountId: requester.accountId,
      serverId: installed.serverId, serverUrl: fixture.serverHttpBaseUrl, machineId: installed.machineId,
      readHomeServerIdentityId: () => fixture.session.getServerIdentityId(), grantAttachedRunTeamVisibility, readProtectedRunSettings,
      readRequesterWorkAttributionV1: async () => null, readPromptCredentials: async () => fixture.credentials };
    const executor = createExecutionRunRpcActionExecutor({ manager: bridge, context,
      policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true });
    registerExecutionRunActionRpcHandlers(rpc, { defaultSessionId: sessionId, ...context, executor });
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const signedStart = (requestId: string, rpcRequestId: string, actorAccountId: string,
      params: Readonly<Record<string, unknown>> = start) => rpc.handleRequest({
      method: `${sessionId}:${method}`,
      authorization: resolveSocketRpcSameAccountSessionAuthorizationV1(method, sessionId, { admittedAgentStart: true })!,
      callerAuthority: 'present_user', callerInputAuthorization: sealStart(requestId, params), params,
      traceId: requestId, requestId: rpcRequestId,
      machineAdmission: { actorAccountId, custodianAccountId: installed.accountId,
        machineId: installed.machineId, installationId, role: 'use', encryptionMode: 'e2ee' },
    }, undefined, 'authenticated_home_socket');
    const started = await signedStart('signed-child-run', 'rpc_11111111-1111-4111-8111-111111111111', requester.accountId);
    expect(started, JSON.stringify({ started, startFailure, daemon: fixture.daemonObservations })).toMatchObject({ runId: expect.any(String) });
    const { runId } = ExecutionRunStartResponseSchema.parse(started);
    try {
      expect(bridge.get(runId)).toMatchObject({
        nativeRequester: { kind: 'isolated', separationRequired: true,
          requester: { serverId: home, accountId: requester.accountId, machineId: installed.machineId, installationId } },
      });
      await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(runId)]);
      expect(native.opens).toHaveLength(1);
    } finally {
      await bridge.stop(runId);
    }
    // Home admitted another person than the signed requester: refused before the
    // consented Team visibility grant and before a Run exists.
    const { modelSelection: _modelSelection, ...teamStart } = start;
    const teamModel = { kind: 'team_credential_provider_model' as const, resourceId: 'team-resource', teamId: 'team-1',
      expectedResourceRevision: 1, agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity }), modelId: 'team-model',
      deliveryMode: 'brokered' as const };
    await expect(signedStart('signed-other-person', 'rpc_22222222-2222-4222-8222-222222222222', 'other-person', {
      ...teamStart, modelId: teamModel.modelId, teamCredentialModel: teamModel,
      teamCredentialSessionBindingConsent: { v: 1, sessionId, teamId: teamModel.teamId, resourceId: teamModel.resourceId,
        expectedResourceRevision: teamModel.expectedResourceRevision },
    })).resolves.toMatchObject({ ok: false, errorCode: 'requester_authority_unavailable',
      details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    expect(grantAttachedRunTeamVisibility).not.toHaveBeenCalled();
    // A Review start must not answer with the settings refusal of a requester Home did not admit.
    settingsWithheld = true;
    await expect(signedStart('signed-other-reviewer', 'rpc_33333333-3333-4333-8333-333333333333', 'other-person',
      { ...start, intent: 'review' })).resolves.toMatchObject({ ok: false, errorCode: 'requester_authority_unavailable',
      details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    // Only the admitted Start read the requester's settings or created a Run.
    expect(readProtectedRunSettings).toHaveBeenCalledTimes(1);
    expect(bridge.start).toHaveBeenCalledTimes(1);
  } });
});

it('issues one OpenCode server fork through the native Run adapter without preparing Replay', async () => {
  const controller = new AbortController();
  const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
    agent: { id: 'opencode' }, signal: controller.signal });
  const requests: string[] = [];
  const server = managedServiceHandle({ baseUrl: 'http://opencode.test',
    async request({ method = 'GET', pathAndQuery }) {
      const path = new URL(pathAndQuery, 'http://opencode.test').pathname;
      requests.push(`${method} ${path}`);
      const response = path === '/global/health' ? Response.json({ healthy: true, version: '1.18.25' })
        : method === 'POST' && path === '/session/ses-parent/fork' ? Response.json({ id: 'ses-child' })
          : method === 'PATCH' && path === '/session/ses-child' ? new Response(null, { status: 204 })
            : new Response(null, { status: 404 });
      return { ok: response.ok, status: response.status, statusText: response.statusText,
        headers: Object.fromEntries(response.headers), body: response.body };
    },
  });
  const opened = vi.fn();
  const prepareReplay = vi.fn<() => Promise<void>>();
  const host = createNativeAgentSessionExecutionRunHostRuntime({ runtime, supportsResume: true,
    generationSignal: controller.signal,
    lease: { pluginId: 'happier.agent.opencode', pluginVersion: '0.0.0', agentId: 'opencode', localAgentId: 'opencode',
      occurrenceId: 'opencode-fork-run', isCurrent: () => true },
    options: { cwd: '/repo', runId: 'opencode-fork-run', scope: 'session_owned', backendId: 'opencode', permissionMode: 'read_only',
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
      start: { intent: 'side_question', runClass: 'bounded', retentionPolicy: 'resumable', sideQuestionNativeFork: {
        source: { sessionId: 'parent-session', providerSessionId: 'ses-parent', cwd: '/repo' },
        runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: {
          backendMode: 'server', serverBaseUrl: 'http://opencode.test', serverBaseUrlExplicit: true,
        } },
        onOpened: opened, prepareReplay,
      } },
    },
    createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({
      services: { ...services, logger: { debug() {}, info() {}, warn() {}, error() {} },
        connectedAccounts: { ...services.connectedAccounts, async getBinding() { return null; },
          watch(_purpose, listen) { listen({ kind: 'resync', authorityChanged: false }); return { dispose() {} }; } },
        managedServices: { ...services.managedServices, supervise: async () => server } },
      signal, dispose: async () => undefined,
    }),
  });
  try {
    await host.provisionRuntime();
    expect(requests.filter(request => request.endsWith('/fork'))).toEqual(['POST /session/ses-parent/fork']);
    expect(requests).not.toContain('POST /session');
    expect(opened).toHaveBeenCalledOnce();
    expect(prepareReplay).not.toHaveBeenCalled();
  } finally {
    await host.dispose();
    controller.abort();
  }
});

async function admitGuest(fixture: AdmittedSessionRunFixture, caller?: 'agent-session') {
  const attribution = fixture.requesterWorkAttributionV1;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-side-question', binding: {
    accountId: guestAccountId, custodianAccountId: attribution.accountId, admittedMachineRole: caller === 'agent-session' ? 'manage' : 'use',
    authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
    serverIdentityId: 'fixture-home', machineId: attribution.machineId, installationId: attribution.installationId,
    actionId: 'execution.run.start', requestId: 'side-question', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: attribution.machineId },
    ...(caller === 'agent-session' ? {
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'asking-agent-session', starterDepth: 1, turnDepth: 2 },
        sourceTurnId: 'asking-turn', callerPermissionMode: 'read-only', workspaceWrites: 'deny', requestId: 'side-question' },
      sessionActionSource: { machineId: attribution.machineId, installationId: attribution.installationId },
    } : {}),
  } });
  const requester = await admitRequesterAccountActionContext({ authorization, credentials: { token: guestToken, encryption: null },
    serverId: attribution.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
    isCurrent: async () => true });
  if (!requester) throw new Error('Guest requester custody was refused');
  return requester;
}

it.each(['person', 'agent-session'] as const)('retains the admitted attached Run requester (%s) and refuses a different person stopping the Side Question', async caller => {
  const usagePosts: { guest: boolean; body: unknown }[] = [];
  const hostSessionReceipts: unknown[] = [];
  await withAdmittedSessionRun({
    fork: true, resume: true, directOwner: true, parentMetadata: parentResume,
    replayTranscript: { guestToken, rows: [], observeRead() {} },
    observeUsagePost: (authorization, body) => usagePosts.push({ guest: authorization === `Bearer ${guestToken}`, body }),
    observeSessionUsageEmit: body => hostSessionReceipts.push(body),
    run: async fixture => {
      const { sessionId } = fixture.session;
      const bridge = fixture.bridge!;
      const guest = await admitGuest(fixture, caller === 'agent-session' ? caller : undefined);
      try {
        const executor = createExecutionRunRpcActionExecutor({ manager: bridge,
          context: { sessionId, cwd: fixture.directory, runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
            serverId: fixture.requesterWorkAttributionV1.serverId, serverUrl: fixture.serverHttpBaseUrl,
            machineId: guest.authorization.binding.machineId, readHomeServerIdentityId: () => 'fixture-home',
            readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1,
            readPromptCredentials: async () => fixture.credentials },
          policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true,
        });
        const context = buildActionExecutorContextForRpc({ defaultSessionId: sessionId,
          serverId: fixture.requesterWorkAttributionV1.serverId, callerInputAuthorization: guest.authorization,
          machineAdmission: { actorAccountId: guestAccountId, custodianAccountId: fixture.requesterWorkAttributionV1.accountId,
            machineId: guest.authorization.binding.machineId, installationId: guest.authorization.binding.installationId,
            role: caller === 'agent-session' ? 'manage' : 'use', encryptionMode: 'plain' },
          verifyMachineAdmissionCurrent: async () => true,
          callerAuthority: 'account_automation' });
        const request = { sessionId, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
          ioMode: 'request_response', instructions: 'Reply with the current task.' } as const;
        const delegateNative = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(delegateNative.open);
        const delegate = await executor.execute('execution.run.start', { ...request, intent: 'delegate',
          backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, modelSelection: null, connectedServices: null }, context);
        expect(delegate.ok, JSON.stringify(delegate)).toBe(true);
        const { runId: delegateId } = ExecutionRunStartResponseSchema.parse(delegate.ok && delegate.result);
        expect(bridge.get(delegateId)).toMatchObject({ requesterWorkAttributionV1: { accountId: guestAccountId },
          nativeRequester: { kind: 'isolated', requester: { accountId: guestAccountId }, separationRequired: true },
          executionAuthorization: guest.authorization });
        await Promise.race([delegateNative.waitForInputs(1), bridge.waitForTerminal(delegateId)]);
        expect(delegateNative.opens).toHaveLength(1);
        delegateNative.complete(undefined, 'observed-model');
        await bridge.waitForTerminal(delegateId);
        expect(bridge.getPublic(delegateId)).toMatchObject({ status: 'succeeded' });

        const questionNative = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(questionNative.open);
        const questionInput = { ...request, intent: 'side_question', replay,
          backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
          retentionPolicy: 'resumable', ioMode: 'streaming',
          launchOrigin: { kind: 'session', sessionId } } as const;
        const signedContext = buildActionExecutorContextForRpc({ defaultSessionId: sessionId,
          serverId: fixture.requesterWorkAttributionV1.serverId, callerAuthority: 'account_automation',
          callerInputAuthorization: retainVerifiedExternalActionRequester({
            authorization: guest.authorization, isCurrent: guest.isCurrent,
          }) });
        const question = await executor.execute('execution.run.start', questionInput, signedContext);
        expect(question.ok, JSON.stringify(question)).toBe(true);
        const { runId: questionId } = ExecutionRunStartResponseSchema.parse(question.ok && question.result);
        await Promise.race([questionNative.waitForInputs(1), bridge.waitForTerminal(questionId)]);
        expect(bridge.getPublic(questionId)).toMatchObject({ status: 'running', sideQuestionContextMode: 'native_fork' });
        expect(bridge.get(questionId)).toMatchObject({
          nativeRequester: { kind: 'isolated', requester: { accountId: guestAccountId }, separationRequired: true },
        });
        await expect(executor.execute('execution.run.stop', { sessionId, runId: questionId, sideQuestion: true }, {
          defaultSessionId: sessionId, authority: 'present_user', surface: 'rpc',
          requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
        })).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
        questionNative.complete('The current task is to answer the question.');
        await bridge.waitForTerminal(questionId);
        expect(bridge.getPublic(questionId)).toMatchObject({ status: 'succeeded' });
        expect(await readRetainedExecutionRunRecord(questionId)).toMatchObject({ state: {
          nativeRequester: { kind: 'isolated', requester: { accountId: guestAccountId }, separationRequired: true },
        } });
        expect(doesExternalActionConsumeRequesterAccountContentV1({
          actionId: 'execution.run.start', input: questionInput, target: { kind: 'session', sessionId },
        })).toBe(true);
        await vi.waitFor(() => expect(usagePosts).toEqual([{ guest: true, body: expect.objectContaining({
          subject: { kind: 'account_runtime', v: 1 }, tokens: expect.objectContaining({ input: 8, output: 4 }),
        }) }]));
        expect(usagePosts[0]!.body).not.toHaveProperty('sessionId');
        expect(hostSessionReceipts).toEqual([]);
      } finally {
        await guest.dispose();
      }
    },
  });
});

it.each(['person', 'agent-session'] as const)('opens the admitted parent conversation once for a guest %s without reading Replay pages', async caller => {
  const replayPages: string[] = [];
  await withAdmittedSessionRun({
    fork: true, resume: true, directOwner: true,
    parentMetadata: { nativeResumeIdentityV1: { v: 1, vendorResumeId: 'parent-conversation' } },
    replayTranscript: { guestToken, rows: [], observeRead: path => {
      if (/\/messages\b/.test(path)) replayPages.push(path);
    } },
    run: async fixture => {
      const guest = await admitGuest(fixture, caller === 'agent-session' ? caller : undefined);
      try {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const started = await fixture.start({
          intent: 'side_question', instructions: 'What is the current task?', retentionPolicy: 'ephemeral',
          requesterExecutionAuthorization: guest.authorization,
          requesterWorkAttributionV1: { ...fixture.requesterWorkAttributionV1, accountId: guestAccountId },
          launchOrigin: { kind: 'session', sessionId: fixture.session.sessionId }, modelSelection: undefined, connectedServices: undefined,
          replay,
        });
        const bridge = fixture.bridge!;
        await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(started.runId)]);
        expect(bridge.getPublic(started.runId)?.error).toBeUndefined();
        expect(native.opens.map(({ kind, configuration, ...open }) => ({
          kind, model: configuration?.model.value, ...('source' in open ? { source: open.source } : {}),
        }))).toMatchObject([{ kind: 'fork', model: 'parent-applied-model', source: {
          sessionId: fixture.session.sessionId, providerSessionId: 'parent-conversation',
        } }]);
        expect(replayPages).toEqual([]);
        expect(bridge.getPublic(started.runId)).toMatchObject({ sideQuestionContextMode: 'native_fork' });
        native.complete('The current task is to answer this question.', 'provider-observed-model');
        await bridge.waitForTerminal(started.runId);
        expect(bridge.getPublic(started.runId)).toMatchObject({ sideQuestionEffectiveModelId: 'provider-observed-model' });
        expect(bridge.getStructuredMeta(started.runId)).toMatchObject({
          kind: 'side_question.v1', payload: { contextMode: 'native_fork', agentId: expect.any(String), modelId: 'provider-observed-model' },
        });
      } finally {
        await guest.dispose();
      }
    },
  });
});

it.each(['model_not_granted', 'provider_endpoint_auth_required'] as const)(
  'does not dispatch Replay after the typed native-open refusal %s', async (code) => {
  await withAdmittedSessionRun({
    fork: true, directOwner: true,
    parentMetadata: { nativeResumeIdentityV1: { v: 1, vendorResumeId: 'parent-conversation' } },
    run: async fixture => {
      const refusal = createProviderErrorV1(code, { requestId: 'provider-refusal-test' });
      fixture.nativeOpen.mockRejectedValueOnce(createExecutionRunProviderRefusal(refusal));
      const started = await fixture.start({
        intent: 'side_question', modelSelection: undefined, connectedServices: undefined,
        replay: { kind: 'side_question.v1', strategy: 'recent_messages', maxSeedChars: 12000, transcriptAccess: false },
      });
      const bridge = fixture.bridge!;
      await bridge.waitForTerminal(started.runId);
      expect(bridge.getPublic(started.runId)).toMatchObject({
        status: 'failed', error: { code, providerError: refusal },
      });
      expect(fixture.nativeOpen.mock.calls.map(([open]) => open.kind)).toEqual(['fork']);
      expect(fixture.readHomeBoundary().filter(({ operation }) => /^GET .*\/messages\b/.test(operation))).toEqual([]);
    },
  });
});

it('does not dispatch Replay if the Run stops while the native fork is opening', async () => {
  const opening = Promise.withResolvers<void>();
  const pendingFork = Promise.withResolvers<never>();
  await withAdmittedSessionRun({
    fork: true, directOwner: true, parentMetadata: parentResume,
    run: async fixture => {
      fixture.nativeOpen.mockImplementationOnce(() => {
        opening.resolve();
        return pendingFork.promise;
      });
      const started = await fixture.start({ intent: 'side_question', modelSelection: undefined, connectedServices: undefined, replay });
      const bridge = fixture.bridge!;
      try {
        await opening.promise;
        const stopping = bridge.stop(started.runId);
        await bridge.waitForTerminal(started.runId);
        pendingFork.reject(Object.assign(new Error('Native fork is unavailable'), { code: 'agent_session_fork_unavailable' }));
        await stopping;
        expect(bridge.getPublic(started.runId)).toMatchObject({ status: 'cancelled' });
        expect(fixture.nativeOpen.mock.calls.map(([open]) => open.kind)).toEqual(['fork']);
        expect(fixture.readHomeBoundary().filter(({ operation }) => /^GET .*\/messages\b/.test(operation))).toEqual([]);
      } finally {
        pendingFork.reject(new Error('Test disposed'));
      }
    },
  });
});

it('publishes the child OpenCode managed service refusal while the parent service is still running', async () => {
  const failureCause = {
    phase: 'managed_service.establishment', errorClass: 'Error',
    errorCode: 'plugin_managed_server_launch_denied', httpStatus: null,
  } as const;
  await withAdmittedSessionRun({
    fork: true, directOwner: true, parentMetadata: parentResume,
    run: async fixture => {
      const sessionId = fixture.session.sessionId;
      const releaseParentService = vi.fn();
      const parentContext = createContextFixture({
        managedServerBaseUrl: 'http://127.0.0.1:49213',
        onManagedServerDispose: releaseParentService,
      });
      const parent = await createOpenCodeServerRuntimeAssembly({
        ctx: parentContext, directory: '/repo', endpoint: { mode: 'managed-spawn' }, happierSessionId: sessionId,
        request: { kind: 'create', sessionId, cwd: '/repo' },
      });
      try {
        const childContext = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49214' });
        vi.mocked(childContext.managedServices.supervise).mockRejectedValueOnce(new PluginError({
          code: 'plugin_managed_service_establishment_failed', failureCause,
        }));
        fixture.nativeOpen.mockImplementationOnce(async () => {
          expect(releaseParentService).not.toHaveBeenCalled();
          const child = await createOpenCodeServerRuntimeAssembly({
            ctx: childContext, directory: '/repo', endpoint: { mode: 'managed-spawn' }, executionRunId: 'native-child',
            request: { kind: 'create', runId: 'native-child', cwd: '/repo', input: { text: 'Read parent context' },
              profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
          });
          await child.dispose();
          throw new Error('The child service should have been refused');
        });
        const started = await fixture.start({ intent: 'side_question', modelSelection: undefined, connectedServices: undefined, replay });
        const bridge = fixture.bridge!;
        await bridge.waitForTerminal(started.runId);
        expect(childContext.managedServices.supervise).toHaveBeenCalledOnce();
        expect(releaseParentService).not.toHaveBeenCalled();
        expect(bridge.getPublic(started.runId)).toMatchObject({
          status: 'failed', error: { code: 'plugin_managed_service_establishment_failed', failureCause },
        });
      } finally {
        await parent.dispose();
      }
    },
  });
});

it('reopens the attached Review after managed-service refusal and preserves its admitted terminal state', async () => {
  const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: null } as const;
  const managerMachineId = 'admitted-machine';
  let records: ReviewRecordPortV1;
  let refuseUpdatesFor: string | undefined;
  const refusedUpdates: string[] = [];
  await withAdmittedSessionRun({
    directOwner: true, fork: true, prepareAccountRoleOverrides: true,
    runtimePluginIds: ['happier.scm.backend.git'],
    registerArtifactHome(home, owner) {
      home.addHook('onRequest', async (request, reply) => {
        if (refuseUpdatesFor && request.method === 'POST' && request.url === `/v1/artifacts/${refuseUpdatesFor}`) {
          refusedUpdates.push(refuseUpdatesFor);
          return reply.code(403).send({ error: 'access_denied' });
        }
      });
      registerPlainArtifactRoutes(home, owner.accountId);
    },
    reviewComments: createReviewRunCommentService({ cwd: '/repo', scope: { workspace: { machineId: managerMachineId, path: '/repo' } },
      reviewRecords: { start: input => records.start(input), settle: input => records.settle(input) },
      execute: async () => { throw new Error('A Review refused before input must not publish findings'); },
    }),
    async run(fixture) {
      const { sessionId } = fixture.session;
      const owner = fixture.requesterWorkAttributionV1;
      expect(owner.machineId).toBe(managerMachineId);
      runGit(fixture.directory, ['init', '--initial-branch=main']);
      const bridge = fixture.bridge!;
      const openRecords = () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
        createCredentialedAccountArtifactStore(fixture.credentials),
      ));
      await runWithServerHttpBaseUrl(fixture.serverHttpBaseUrl, async () => {
        records = openRecords();
        const { executionRunStart } = createExecutionRunRpcActionDeps({ manager: bridge,
          context: { sessionId, cwd: fixture.directory, runtimeAccountId: owner.accountId,
            serverId: owner.serverId, serverUrl: fixture.serverHttpBaseUrl, machineId: owner.machineId,
            readPromptCredentials: async () => fixture.credentials },
          policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true,
        });
        const engineId = `${fixture.agentIdentity.pluginId}/${fixture.agentIdentity.localId}`;
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
          reviewRecords: () => records,
          reviewEnginesList: async () => ({ items: [{ value: engineId, label: 'Fixture Agent' }] }),
          executionRunStart,
        });
        const input = ReviewStartInputSchema.parse({ sessionId, scope: 'repository', instructions: 'Review the code.',
          reviewers: [{ kind: 'engine', engineId }],
        });
        for (const priorState of ['running', 'completed', 'write refused'] as const) {
          const refused = Promise.withResolvers<void>();
          const serviceRequested = Promise.withResolvers<void>();
          const native = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49214' });
          vi.mocked(native.managedServices.supervise).mockImplementationOnce(async () => {
            serviceRequested.resolve();
            await refused.promise;
            throw new PluginError({ code: 'plugin_managed_service_establishment_failed', failureCause });
          });
          fixture.nativeOpen.mockImplementationOnce(async () => {
            const service = await createOpenCodeServerRuntimeAssembly({ ctx: native, directory: fixture.directory,
              endpoint: { mode: 'managed-spawn' }, executionRunId: 'native-review',
              request: { kind: 'create', runId: 'native-review', cwd: fixture.directory, input: { text: 'Review the code.' },
                profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
            });
            await service.dispose();
            throw new Error('The review service should have been refused');
          });
          const start = await executor.execute('review.start', input, { surface: 'cli', authority: 'present_user',
            defaultSessionId: sessionId, serverId: owner.serverId, runtimeAccountId: owner.accountId,
          });
          const receipt = readReviewStartActionResultV1(start, input);
          expect(receipt, JSON.stringify(start)).toMatchObject({ kind: 'native', runs: [expect.anything()],
            reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 },
          });
          if (receipt.kind !== 'native' || !receipt.reviewRound || !receipt.runs[0]) throw new Error('Missing attached Review admission');
          const { reviewRound } = receipt;
          const { runId } = receipt.runs[0];
          const reread = async () => (await openRecords().read(reviewRound.reviewId))?.rounds[0];
          try {
            await Promise.race([serviceRequested.promise, bridge.waitForTerminal(runId)]);
            expect(bridge.getPublic(runId)).toMatchObject({ status: 'running' });
            expect(await reread()).toMatchObject({ state: 'running' });
            let prior: Awaited<ReturnType<typeof reread>>;
            if (priorState === 'completed') {
              await records.settle({ ...reviewRound, outcome: 'completed', finishedAt: Date.now(), runs: [],
                reviewerOutcomes: [{ key: (await reread())!.reviewerIds[0]!, outcome: 'completed',
                  reviewOutcome: 'complete', materialization: { kind: 'complete' } }],
              });
              prior = await reread();
              expect(prior).toMatchObject({ state: 'completed' });
            }
            if (priorState === 'write refused') refuseUpdatesFor = reviewRound.reviewId;
            refused.resolve();
            await bridge.waitForTerminal(runId);
            expect(bridge.getPublic(runId)).toMatchObject({ status: 'failed',
              error: { code: 'plugin_managed_service_establishment_failed', failureCause },
            });
            if (priorState === 'completed') expect(await reread()).toEqual(prior);
            else if (priorState === 'write refused') {
              expect(refusedUpdates).toContain(reviewRound.reviewId);
              expect(await reread()).toMatchObject({ state: 'running' });
            } else expect(await reread()).toMatchObject({ state: 'failed',
              runs: [{ kind: 'execution', runId, sessionId, machineId: owner.machineId }],
              reviewerOutcomes: [{ outcome: 'failed', runId, reason: {
                errorCode: 'plugin_managed_service_establishment_failed', failureCause,
              } }],
            });
          } finally {
            refused.resolve();
            await bridge.stop(runId);
          }
        }
      });
    },
  });
});

it('opens one fresh conversation when native reports that it could not create a child', async () => {
  await withAdmittedSessionRun({
    fork: true, directOwner: true,
    parentMetadata: { nativeResumeIdentityV1: { v: 1, vendorResumeId: 'parent-conversation' } },
    run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open).mockRejectedValueOnce(
        Object.assign(new Error('Native fork is unavailable'), { code: 'agent_session_fork_unavailable' }),
      );
      const started = await fixture.start({ intent: 'side_question', modelSelection: undefined, connectedServices: undefined });
      const bridge = fixture.bridge!;
      await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(started.runId)]);
      expect(bridge.getPublic(started.runId)?.error).toBeUndefined();
      expect(fixture.nativeOpen.mock.calls.map(([open]) => open.kind)).toEqual(['fork', 'create']);
      expect(native.inputs).toHaveLength(1);
      expect(bridge.getPublic(started.runId)).toMatchObject({ sideQuestionContextMode: 'none' });
      native.complete('I answered with the information available.');
      await bridge.waitForTerminal(started.runId);
      expect(bridge.getStructuredMeta(started.runId)).toMatchObject({
        kind: 'side_question.v1', payload: { contextMode: 'none' },
      });
    },
  });
});

it.each(['provider-bound parent', 'ACP-only parent', 'changed account route'] as const)('uses the asking Account to Replay a %s', async reason => {
  const reads: Array<{ path: string; authorization: string | undefined }> = [];
  await withAdmittedSessionRun({
    directOwner: true, fork: true,
    ...(reason === 'changed account route' ? { parentConnectedServices: { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'parent-account' },
    } } } : {}),
    parentMetadata: {
      ...parentResume,
      ...(reason === 'ACP-only parent' ? { agentRuntimeCapabilitiesV1: {
        sessionCapabilities: { sessionListing: 'unsupported', sessionRollback: { conversation: 'unsupported' },
          sessionFork: { conversation: 'supported', fromMessage: 'unsupported', protocol: 'acp' } },
      } } : {}),
      ...(reason === 'provider-bound parent' ? { modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: {
        agentTargetKey: 'agent:test.c42.attribution/agent', providerConnectionId: 'parent-provider', modelId: 'parent-applied-model',
      } } } : {}),
    },
    replayTranscript: { guestToken, rows: [{ id: 'parent-message', seq: 1, createdAt: 1, sidechainId: null,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'This is parent conversation context.' } } } }],
      observeRead: (path, authorization) => reads.push({ path, authorization }) },
    run: async fixture => {
      const guest = await admitGuest(fixture);
      try {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const started = await fixture.start({ intent: 'side_question', requesterExecutionAuthorization: guest.authorization, replay });
        const bridge = fixture.bridge!;
        await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(started.runId)]);
        expect(bridge.getPublic(started.runId)?.error).toBeUndefined();
        expect(native.opens.map(({ kind }) => kind)).toEqual(['create']);
        expect(JSON.stringify(native.inputs[0])).toContain('This is parent conversation context.');
        expect(reads.filter(({ path }) => /\/messages\b/.test(path))).toEqual([
          { path: expect.any(String), authorization: `Bearer ${guestToken}` },
        ]);
        expect(bridge.getPublic(started.runId)).toMatchObject({ sideQuestionContextMode: 'replay' });
        native.complete('I answered with Replay.');
        await bridge.waitForTerminal(started.runId);
        expect(bridge.getStructuredMeta(started.runId)).toMatchObject({ kind: 'side_question.v1', payload: { contextMode: 'replay' } });
      } finally {
        await guest.dispose();
      }
    },
  });
});
