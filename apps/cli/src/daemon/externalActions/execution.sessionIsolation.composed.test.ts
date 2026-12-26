import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { configuration } from '@/configuration';
import { encodeStoredCredentials, readStoredCredentialsForServerId, updateSettings } from '@/persistence';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { executeExternalAction } from './executeExternalAction';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { accountSettingsParse, deriveSessionCreationTagV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The listener and Home HTTP/socket are boundaries; installed factory,
// requester custody, Session policy and the managed adapter stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));

// This daemon fixture stops at managed admission. The Home HTTP scenario
// exercises resource allocation and settlement with the signed member root.
it.each([
  { accountId: 'requester', role: 'manage', start: 'folder', expectedCause: 'preset_not_found' },
  { accountId: 'member', role: 'use', start: 'folder', expectedCause: 'admission_unavailable' },
  // These starts run the Agent on this Machine itself, whatever sandbox its policy names.
  { accountId: 'requester', role: 'manage', start: 'controller', expectedCause: 'machine_isolation_agent_on_machine_refused' },
  { accountId: 'member', role: 'use', start: 'controller', expectedCause: 'machine_isolation_agent_on_machine_refused' },
  { accountId: 'member', role: 'use', start: 'native resume', expectedCause: 'machine_isolation_agent_on_machine_refused' },
] as const)('keeps a $start start with $role access inside the Session policy before host launch', async ({ accountId, role, start, expectedCause }) => {
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });
  const homeId = 'srv_installed_session_isolation';
  const serverUrl = 'https://session-home.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null };
  const requesterCredentials = accountId === 'requester' ? credentials : {
    ...credentials,
    token: `e30.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
  };
  const presetId = role === 'use' ? 'custodian-preset' : 'removed-preset';
  let machine: ApiMachineClient | undefined;
  let launches = 0;
  const transport = createMachineSessionDirectTargetTransport({ machineId: 'machine',
    readMachineMetadataSnapshot: () => {
      if (!machine) throw new Error('Missing installed Machine');
      return machine.getMachineMetadataSnapshot();
    },
    spawnLifecycleHandler: createSpawnNewSessionLifecycleActionHandler({ serverId: 'session-home',
      awaitAgentSessionOpen: async () => { throw new Error('No Agent may open'); },
      stopSession: async () => { throw new Error('No Session may need a stop'); },
      spawnSession: async () => {
        launches++;
        throw new Error('Host process launch must not precede preset admission');
      } }),
  });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    requesterCredentials: credentials,
    externalActionAccountId: 'requester', ordinaryAccountSession: true, homeServerIdentityId: homeId,
    machineRpcMethods: [RPC_METHODS.CAPABILITIES_DETECT, RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT],
    agentIsolationEnabled: false, machineAccess: { custodianAccountId: 'requester', role: 'manage' },
    resolveSessionSpawnDirectTargetTransport: () => transport,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  machine = h.machine;
  const serverId = configuration.activeServerId;
  const installedCredentials = await readStoredCredentialsForServerId(serverId);
  if (!installedCredentials) throw new Error('Missing installed Machine credentials');
  await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [serverId]: {
    ...settings.servers?.[serverId], id: serverId, name: 'Session Home', serverUrl, webappUrl: serverUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }] },
  } } }));
  Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event !== 'machine-update-metadata' || !payload || typeof payload !== 'object'
      || !('metadata' in payload) || !('expectedVersion' in payload) || typeof payload.expectedVersion !== 'number')
      throw new Error(`Unexpected Machine publication ${event}`);
    return { result: 'success', metadata: payload.metadata, version: payload.expectedVersion + 1 };
  } }));
  await h.machine.updateMachineMetadata(metadata => {
    if (!metadata) throw new Error('Missing installed Machine metadata');
    return MachinePublishedMetadataV1Schema.parse({ ...metadata, isolationPolicyV1: { agentNativeSandboxEnabled: false,
      configuredSandboxes: { local: { provisioner: { pluginId: 'acme.compute', localId: 'vm' }, presetId } },
      workKinds: { sessions: { kind: 'sandbox', configuredSandboxId: 'local', lifecycle: 'fresh' },
        botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } } });
  });
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action ingress');
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine RPC receiver');
  registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager: manager });
  // Route the Home socket back to the actual native receiver. Directory
  // preflight still runs its real filesystem owner before Session admission.
  const admission = { actorAccountId: accountId, custodianAccountId: 'requester',
    machineId: 'machine', installationId: h.f.installation.installationId, role, encryptionMode: 'plain' as const };
  const rpcMethods: string[] = [];
  const invokeNative = (request: Parameters<typeof machineRpc.callExactMachineRpc>[0]) => {
    rpcMethods.push(request.method);
    // The real receiver delegates installed capability discovery to the member
    // OS context. Model its completed response at the transport boundary.
    if (request.method === RPC_METHODS.CAPABILITIES_DETECT && role === 'use') {
      return Promise.resolve({ protocolVersion: 1, results: { 'cli.acme.project-launch/agent': {
        ok: false, checkedAt: 1, error: { code: 'unknown-capability', message: 'Capability is not registered' },
      } } });
    }
    if (request.method === RPC_METHODS.CAPABILITIES_DETECT) {
      return Promise.resolve({ protocolVersion: 1, results: { 'cli.acme.project-launch/agent': {
        ok: true, checkedAt: 1, data: {
          installed: true, version: '1.0', latestVersion: null, update: { supported: false, command: null },
          signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
        },
      } } });
    }
    return manager.invokeLocal(
    request.method, request.prepareRequest ? request.prepareRequest() : request.request, { signal: request.signal,
      verifiedPeerAuthority: 'present_user', rpcContext: { machineAdmission: admission,
        verifyMachineAdmissionCurrent: async () => h.f.isHomeCurrent() } });
  };
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(invokeNative);
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(invokeNative);
  const workspace = { v: 2 as const, kind: 'managed' as const, serverId, workspaceId: 'accepted-folder', managedId: 'attached-workspace',
    controller: { machineId: 'machine', installationId: h.f.installation.installationId }, rootPath: '/only-in-guest/work' };
  const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'installed-isolation',
    executionTarget: { serverId, machineId: 'machine' }, directory: { kind: 'path', path: h.cwd },
    ...(start === 'controller' ? { sessionPlacement: { kind: 'in_place', workspace, agent: 'controller' } } : {}),
    agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } }, memoryEnabled: false,
    configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
      permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
      ...(start === 'native resume' ? { providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-thread' } } : {}) } });
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'installed-isolation', target, input });
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-session-root', binding: {
    serverIdentityId: homeId, accountId, custodianAccountId: 'requester', admittedMachineRole: role, authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: envelope.requestId,
    machineId: 'machine', installationId: h.f.installation.installationId, target,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, credentials: encodeStoredCredentials(requesterCredentials),
    purpose: { kind: 'external_action' }, ...await readOwnInstallationRecipient(h.f.installation), randomBytes: nacl.randomBytes,
    invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, presentUserConfirmation: {
      actionId: 'session.spawn_new', requestId: envelope.requestId, accountId, serverId: homeId, target,
      inputDigest: computeActionInputApprovalDigestV1('session.spawn_new', input),
    } } });
  const post = vi.mocked(axios.post).getMockImplementation();
  if (!post) throw new Error('Missing Home boundary');
  const get = vi.mocked(axios.get).getMockImplementation();
  if (!get) throw new Error('Missing Home read boundary');
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    if (new URL(String(args[0])).pathname === '/v1/account/profile'
      && args[1]?.headers?.Authorization === `Bearer ${requesterCredentials.token}`) return { status: 200, data: { id: accountId } };
    return get(...args);
  });
  const selectedPresets: unknown[] = [];
  const sessionLookupAccounts: string[] = [];
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('session.spawn_new')) return { status: 200, data: { ok: true } };
    if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
    if (path === '/v2/sessions/lookup-by-tags') {
      sessionLookupAccounts.push(args[2]?.headers?.Authorization === `Bearer ${requesterCredentials.token}` ? accountId : 'unexpected');
      return { status: 200, data: { sessions: [] } };
    }
    if (start === 'controller' && path === '/v1/account/project-rows/read') {
      const key = { kind: 'workspace-ref' as const, serverId, id: workspace.workspaceId };
      const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: nacl.randomBytes });
      return { status: 200, data: { status: 'present', row: { key, revision: 1, content: cipher.seal({ key, value: {
        v: 2, kind: 'managed', id: workspace.workspaceId, serverId, managedId: workspace.managedId,
        controller: workspace.controller, rootPath: workspace.rootPath, createdAtMs: 1 } }) } } };
    }
    if (path === '/v1/machines/presets/get') {
      const asCustodian = args[2]?.headers?.Authorization === `Bearer ${installedCredentials.token}`;
      selectedPresets.push({ input: args[1], asCustodian });
      if (!asCustodian || role === 'manage') {
        return { status: 404, data: { kind: 'refused', code: 'preset_not_found' } };
      }
      const launch = { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Fixture sandbox', choices: {} };
      return { status: 200, data: { kind: 'found', preset: { id: presetId, homeId, revision: 1,
        owner: { kind: 'account', accountId: 'requester' }, controller: { machineId: 'machine', installationId: h.f.installation.installationId },
        contentEncryptionMode: 'plain', ...sealManagedMachinePresetContentV1({ presetId, mode: 'plain', content: { v: 1, name: launch.name, launch } }) } } };
    }
    return post(...args);
  });
  const result = await executeExternalAction({ ...owner, actionId: 'session.spawn_new', envelope, executionAuthorization: authorization,
    principal: { accountId, authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
    currentMachineId: 'machine', currentAccountId: 'requester', currentInstallationId: h.f.installation.installationId,
    verifyExecutionAuthorization: async () => true, machineAdmission: admission, signal: h.signal });
  if (start !== 'folder') {
    expect(launches, JSON.stringify(result)).toBe(0);
    expect(selectedPresets).toEqual([]);
    expect(JSON.stringify(result)).toContain(expectedCause);
    return;
  }
  expect(new Set(selectedPresets.map(preset => JSON.stringify(preset))), JSON.stringify({ result, rpcMethods }))
    .toEqual(new Set([JSON.stringify({ input: { homeId, id: presetId }, asCustodian: true })]));
  expect(sessionLookupAccounts).toContain(accountId);
  expect(h.nativeEffects()).toBe(0);
  expect(launches).toBe(0);
  expect(h.trackedSessionsByKey.size).toBe(1);
  if (result.kind !== 'response') throw new Error(JSON.stringify(result));
  const execution = result.response.execution;
  const outcome = execution.ok ? execution.result : execution.details ?? execution;
  expect(outcome).toMatchObject(execution.ok || execution.details
    ? { launchError: { code: expectedCause } } : { errorCode: expectedCause });
  if (role === 'use') return;
  // An older host can omit the installed acquisition port. Admit directory
  // preflight and run real readiness before testing that unavailable port.
  const depsWithoutAcquisition = createCliActionDeps({ token: credentials.token, credentials,
    sessionId: '', serverId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl, mode: 'plain', ctx: null,
    sessionSpawnDirectTargetTransport: transport, isCredentialCurrent: async () => h.f.isHomeCurrent(),
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ memoryUpkeepInNewBots: false }) }),
  });
  const unavailable = await depsWithoutAcquisition.sessionSpawnNew!({ ...input,
    admittedInput: input, actionCaller: { kind: 'host' }, callerSurface: 'cli',
    context: { surface: 'cli', authority: 'present_user', serverId, expectedAccountId: 'requester' },
    sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: input.creationKey }),
    invokeAgentReadinessAction: (actionId, readinessInput) => createActionExecutor(depsWithoutAcquisition).execute(
      actionId, readinessInput, { surface: 'cli', authority: 'present_user', serverId }),
    executeSessionIsolationAcquire: async () => { throw new Error('An absent acquisition port must not admit a preset'); },
  });
  expect(unavailable, JSON.stringify(unavailable)).toMatchObject({ type: 'error', code: 'target_unavailable', retryable: false,
    failureCause: { phase: 'session.spawn_new' } });
  expect(selectedPresets).toHaveLength(1);
  expect(launches).toBe(0);
}, 120_000);
