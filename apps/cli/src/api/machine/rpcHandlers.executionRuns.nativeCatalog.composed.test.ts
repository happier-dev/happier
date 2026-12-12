import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { FeaturesResponseSchema, QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonExecutionRunBrokerAuthorityResponseV1Schema } from '@happier-dev/protocol/daemon/executionRuns';
import { ApiClient } from '@/api/api';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createInstalledProjectAgentLaunchFixture } from '@/daemon/testkit/installedProjectAgentLaunchFixture';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { withAgentPreflightCatalog } from '@/capabilities/probes/withAgentPreflightCatalog';
import { readNativeExecutionRunOfferedModel } from '@/agent/runtime/bridges/executionRun/structuredOutputAdmission';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { writeDaemonState } from '@/persistence';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { AccountSettingsSnapshotResolver } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { EXECUTION_RUN_KIND_BY_INTENT } from '@happier-dev/protocol/execution/runs/startRequest';
import { decodeBase64 } from '@/api/encryption';
import { prepareRequesterAccountActionContext, readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createDetachedRunTeamCredentialProviderBindingPreparer } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { removeTempDir } from '@/testkit/fs/tempDir';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { registerMachineRpcHandlers, type MachineRpcHandlerDeps } from './rpcHandlers';

async function startRunAdmissionServer() {
  const daemonHttp = createServer((request, response) => {
    if (request.url !== '/execution-run/admission') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ admitted: true }));
  });
  await new Promise<void>(resolve => daemonHttp.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => daemonHttp.close(error => error ? reject(error) : resolve())));
  const address = daemonHttp.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture daemon endpoint');
  writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(),
    startedWithCliVersion: 'fixture', controlToken: 'fixture-control-token' });
}

it.each([
  { custodianAccountId: 'requester', role: 'manage', refusal: 'provider_model_not_found' },
  { custodianAccountId: 'other-account', role: 'use', refusal: 'provider_endpoint_unavailable' },
] as const)('checks the selected personal Connected Account catalog only for its custodian ($role)', async ({ custodianAccountId, role, refusal }) => {
  onTestFinished(() => vi.restoreAllMocks());
  const installed = await createInstalledProjectAgentLaunchFixture({ prepareProject: false, machineAccess: { custodianAccountId, role } });
  const h = installed.f;
  const fixture = await createManagedRunLaunchFixture({ directory: join(h.directory, 'provider'), happyHomeDir: h.directory,
    controller: pluginReloadController, physicalGateway: true,
    connectedAccountModels: [{ id: 'example', name: 'Example' }] });
  onTestFinished(() => fixture.cleanup());
  await startRunAdmissionServer();

  const purposeOwner = fixture.gateway!.purposeBindingOwner;
  const readSnapshot = () => {
    const snapshot = h.bootstrap.savedSecretOperationContext.readSnapshot();
    if (!snapshot) throw new Error('Requester Account lifetime retired');
    return snapshot;
  };
  const actionsSettingsProvider = createActionSettingsProvider({ getAccountSettings: () => readSnapshot().settings,
    scopeKey: readSnapshot().scopeKey, allowEnvironmentOverride: false });
  const features = FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } });
  const deps = {
    currentMachineId: 'machine', currentServerId: 'session-home', workingDirectory: h.directory,
    executionRunRuntimeAccountId: custodianAccountId, actionsSettingsProvider,
    executionRunAccountSettings: { serverUrl: 'https://session-home.test',
      resolveAccountSettings: () => readSnapshot().settings, resolveAccountSettingsSnapshot: readSnapshot, actionsSettingsProvider },
    getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    actionOperations: createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => custodianAccountId,
      custodyBinding: { serverId: 'session-home', installationId: h.installation.installationId } }),
    createProjectFiniteRuntime: installed.finite,
    resolveManagedPurposeBindingIntentSelection: purposeOwner.resolveBindingIntentSelection,
  } satisfies MachineRpcHandlerDeps;
  const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
  const registration = registerMachineRpcHandlers({ rpcHandlerManager: rpc, deps,
    handlers: { spawnSession: async () => { throw new Error('No Session expected'); }, stopSession: async () => true, requestShutdown() {} } });
  onTestFinished(() => registration.dispose());

  const context = { signal: h.signal, rpcContext: { callerAuthority: 'present_user' as const, requesterSessionBootstrap: h.bootstrap,
    machineAdmission: { actorAccountId: 'requester', custodianAccountId, machineId: 'machine',
      installationId: h.installation.installationId, role, encryptionMode: 'plain' as const },
    verifyMachineAdmissionCurrent: h.bootstrap.isCurrent } };
  const started = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
    sessionId: null, intent: 'agent', instructions: 'Use the selected model.', cwd: h.directory,
    backendTarget: { kind: 'backend', backendId: fixture.agentId }, permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    modelSelection: { source: 'connected_account', purpose: fixture.gateway!.purposeBindings.bindings[0]!.purpose,
      endpointTemplateId: 'api', agentTargetKey: fixture.agentTargetKey, modelId: 'missing' },
    connectedServices: { v: 2, bindingsByServiceId: {
      'acme.shared-registry/accounts': { source: 'connected', selection: 'profile', profileId: 'upstream-account' },
    } },
  }, context);
  expect(started, JSON.stringify(started)).toMatchObject({ runId: expect.any(String) });
  const runId = (started as { runId: string }).runId;
  const waited = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId, timeoutSeconds: 10 }, context);
  expect(waited, JSON.stringify(waited)).toMatchObject({ ok: true, status: 'failed', result: { run: { error: { code: refusal } } } });
});

it('uses admitted requester credentials and purpose ports for detached native structured model admission', async () => {
  onTestFinished(() => vi.restoreAllMocks());
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
    ref: { service, accountId: 'workflow-account' }, authenticationModeId: 'oauth', status: 'connected',
    revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    configurationReady: true, configurationRevision: null, scopes: [],
  }] });
  const qualifiedAccountAuthorizations: unknown[] = [];
  const installed = await createInstalledProjectAgentLaunchFixture({ prepareProject: false,
    readAdditionalHttpResponse: async (url, options) => {
      if (new URL(url).pathname !== '/v4/connect/qualified/accounts') return undefined;
      qualifiedAccountAuthorizations.push(options?.headers?.Authorization);
      return { status: 200, data: accounts };
    } });
  const h = installed.f;
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'detached-native-catalog-' });
  onTestFinished(() => removeTempDir(repository.rootPath));
  const pluginId = 'test.detached-native-catalog';
  const agentId = `${pluginId}/agent`;
  const plugin = definePlugin({ id: pluginId, version: '0.0.0', displayName: 'Native catalog fixture',
    entrypoints: { daemon: './daemon.mjs' }, agents: { agent: {
      declaration: { title: 'Native catalog Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        connectedAccounts: [{ purpose: 'primary', service }], capabilities: { sessions: {
          open: ['create'], delivery: ['newTurn'], cancel: false } } },
      factory: () => ({ sessions: { async open() { throw new Error('No native send before admission'); } } }),
      preflightSessionControls: { probeModels: () => [{ id: 'native-model', name: 'Native model', capabilities: { structuredOutput: 'unsupported' } }] },
      sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
    } } });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: h.directory, controller: pluginReloadController,
    plugins: [{ manifest: plugin.manifest, files: {
      'agent.mjs': `export function createRuntime() { return { sessions: { async open() { throw new Error('No native send before admission'); } } }; }`,
      'daemon.mjs': `import { createRuntime } from './agent.mjs'; export function activate(api) {
        api.agents.register('agent', createRuntime, { sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
          preflightSessionControls: { probeModels: () => [{ id: 'native-model', name: 'Native model', capabilities: { structuredOutput: 'unsupported' } }] } }); }`,
    } }] });
  onTestFinished(() => fixture.dispose());
  const purpose = createForegroundPurposeOwnerFixture({ consumer: { pluginId, localId: 'agent' }, service, accountId: 'workflow-account',
    materializeAccount: async () => { throw new Error('This catalog needs no launch material'); } });
  const api = await ApiClient.create(h.bootstrap.credentials);
  const readRequesterNativeOfferedModel = async (bootstrap: AdmittedRequesterSessionBootstrap,
    request: Parameters<typeof readNativeExecutionRunOfferedModel>[0], signal?: AbortSignal) =>
    await withAgentPreflightCatalog({ agentId, signal }, catalog => readNativeExecutionRunOfferedModel({ ...request, ...catalog, signal,
      promptCredentials: bootstrap.credentials, accountSettings: bootstrap.savedSecretOperationContext.readSnapshot()?.settings,
      preflightDependencies: { createApiClient: async () => api, activatePurposeBindings: purpose.owner.activatePurposeBindings,
        connectedAccountsOwner: purpose.owner } }));
  const request = { backendTarget: { kind: 'builtInAgent' as const, agentId }, modelId: 'native-model', cwd: repository.rootPath,
    connectedServices: { v: 2, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
      source: 'connected', selection: 'profile', profileId: 'workflow-account' } } } };
  // Control: the selected Account and native catalog are available.
  await expect(readRequesterNativeOfferedModel(h.bootstrap, request)).resolves.toMatchObject({ id: 'native-model' });
  qualifiedAccountAuthorizations.length = 0;
  // Substitute only the loopback daemon's HTTP boundary; keep its admission
  // client and response parser, as in the existing detached Run composition.
  const daemonHttp = createServer((request, response) => {
    if (request.url !== '/execution-run/admission') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ admitted: true }));
  });
  await new Promise<void>(resolve => daemonHttp.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => daemonHttp.close(error => error ? reject(error) : resolve())));
  const daemonAddress = daemonHttp.address();
  if (!daemonAddress || typeof daemonAddress === 'string') throw new Error('Missing fixture daemon endpoint');
  writeDaemonState({ pid: process.pid, httpPort: daemonAddress.port, startedAt: Date.now(),
    startedWithCliVersion: 'fixture', controlToken: 'fixture-control-token' });
  const readSnapshot = () => {
    const snapshot = h.bootstrap.savedSecretOperationContext.readSnapshot();
    if (!snapshot) throw new Error('Requester Account lifetime retired');
    return snapshot;
  };
  const actionsSettingsProvider = createActionSettingsProvider({ getAccountSettings: () => readSnapshot().settings,
    scopeKey: readSnapshot().scopeKey, allowEnvironmentOverride: false });
  // Consume the installed ApiMachine resolver, including its requester role
  // context, rather than supplying only the saved-secret settings projection.
  const readRunSnapshot = Reflect.get(installed.machine, 'executionRunAccountSnapshots') as AccountSettingsSnapshotResolver | undefined;
  if (typeof readRunSnapshot !== 'function') throw new Error('Missing installed Machine Account snapshot owner');
  const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
  const registration = registerMachineRpcHandlers({ rpcHandlerManager: rpc,
    handlers: { spawnSession: async () => { throw new Error('No Session expected'); }, stopSession: async () => true, requestShutdown() {} },
    deps: { currentMachineId: 'machine', currentServerId: 'session-home', workingDirectory: h.directory,
      executionRunRuntimeAccountId: 'requester', actionsSettingsProvider,
      executionRunAccountSettings: { serverUrl: 'https://session-home.test',
        resolveAccountSettings: () => readSnapshot().settings, resolveAccountSettingsSnapshot: readRunSnapshot,
        actionsSettingsProvider },
      actionOperations: createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'requester',
        custodyBinding: { serverId: 'session-home', installationId: h.installation.installationId } }),
      createProjectFiniteRuntime: installed.finite,
      readRequesterNativeOfferedModel } });
  onTestFinished(() => registration.dispose());
  const response = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
    ...request, sessionId: null, intent: 'scm_diff_summary', kind: EXECUTION_RUN_KIND_BY_INTENT.scm_diff_summary,
    permissionMode: 'read_only',
    intentInput: { cwd: repository.rootPath, source: { kind: 'workingTree' }, outputs: ['summary'] },
    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
  }, { signal: h.signal, rpcContext: { callerAuthority: 'present_user', requesterSessionBootstrap: h.bootstrap,
    machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'machine',
      installationId: h.installation.installationId, role: 'manage', encryptionMode: 'plain' },
    verifyMachineAdmissionCurrent: h.bootstrap.isCurrent } });
  expect(response, JSON.stringify(response)).toMatchObject({ ok: false, errorCode: 'model_structured_output_unsupported',
    details: { executionRunStart: { runCreation: 'noRunCreated' } } });
  expect(new Set(qualifiedAccountAuthorizations)).toEqual(new Set([`Bearer ${h.bootstrap.credentials.token}`]));
});

it.each(['person', 'agent Session'] as const)('dispatches a signed brokered detached Project Run for the Machine Use requester (%s)', async (requesterKind) => {
  onTestFinished(() => vi.restoreAllMocks());
  const projectSourceRef = { serverId: 'srv_session_home', sourceId: 'team-project' };
  const sessionActionOrigin = requesterKind === 'agent Session' ? { v: 1 as const,
    caller: { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
    sourceTurnId: 'start-turn', callerPermissionMode: 'default' as const, requestId: 'brokered-start' } : undefined;
  const { f, finite, machine } = await createInstalledProjectAgentLaunchFixture({ prepareProject: false,
    ...(sessionActionOrigin ? { boundSessionId: sessionActionOrigin.caller.sessionId } : {}),
    machineAccess: { custodianAccountId: 'custodian', role: 'use' }, agentIsolationEnabled: false,
    readAdditionalHttpResponse: async url => {
      const { pathname } = new URL(url);
      if (pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: { v: 1, rows: [] } };
      }
      if (pathname === `/v1/projects/sources/${projectSourceRef.sourceId}`) {
        return { status: 200, data: { ok: true, source: { id: projectSourceRef.sourceId,
          name: 'Team Project', revision: 1, owner: { kind: 'team', teamId: 'team' },
          createdByAccountId: 'requester', audience: [] }, canManage: false } };
      }
      return undefined;
    } });
  await startRunAdmissionServer();
  const managed = await createManagedRunLaunchFixture({ directory: join(f.directory, 'provider'),
    happyHomeDir: f.directory, controller: pluginReloadController });
  onTestFinished(() => managed.cleanup());
  const target = { kind: 'machine', machineId: 'machine' } as const;
  const actionId = 'execution.run.start';
  const serverUrl = 'https://session-home.test';
  const wireAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1, token: 'signed-run-start', binding: {
      accountId: 'requester', custodianAccountId: 'custodian', admittedMachineRole: 'use',
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      serverIdentityId: 'srv_session_home', machineId: target.machineId, installationId: f.installation.installationId,
      actionId, requestId: 'brokered-start', requestEnvelopeDigest: 'a'.repeat(43), target,
      ...(sessionActionOrigin ? { sessionActionOrigin, sessionActionSource: {
        machineId: target.machineId, installationId: f.installation.installationId,
      } } : {}),
    },
  });
  const purpose = { kind: 'external_action' } as const;
  const authorization = sessionActionOrigin ? wireAuthorization : sealExternalActionRequesterAccountContextV1({ authorization: wireAuthorization, purpose,
    credentials: { token: f.bootstrap.credentials.token, encryption: null },
    installationPublicKey: decodeBase64(f.installation.publicKey, 'base64url'), randomBytes });
  const requester = await prepareRequesterAccountActionContext({ authorization, purpose,
    machineId: target.machineId, installationId: f.installation.installationId,
    installationPrivateKey: decodeBase64(f.installation.privateKey, 'base64url'),
    serverId: 'session-home', serverIdentityId: 'srv_session_home', serverHttpBaseUrl: serverUrl,
    ...(sessionActionOrigin ? { requesterSessionBootstrap: { ...f.bootstrap, release: async () => {} } } : {}),
    signal: f.signal, isCurrent: async () => f.isHomeCurrent(),
    isCustodyCurrent: async () => f.isHomeCurrent(), isRetainedCustodyCurrent: async () => f.isHomeCurrent(),
    createExecutor: context => createActionExecutor(createCliActionDeps({ sessionId: 'cli-global',
      token: context.credentials.token, credentials: context.credentials, mode: 'plain', ctx: null,
      serverId: 'session-home', serverIdentityId: 'srv_session_home', serverHttpBaseUrl: serverUrl })),
  });
  if (!requester) throw new Error('Guest Account Action admission failed');
  onTestFinished(() => requester.dispose());
  const custody = readRequesterAccountActionContext(requester.authorization);
  if (!custody) throw new Error('Missing host-private requester custody');
  const machineAdmission = { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId: target.machineId,
    installationId: f.installation.installationId, role: 'use', encryptionMode: 'plain' } as const;
  const selection = { kind: 'team_credential_provider_model', resourceId: 'guest-offer', teamId: 'team',
    expectedResourceRevision: 3, agentTargetKey: managed.agentTargetKey, modelId: 'model-a', deliveryMode: 'brokered' } as const;
  const resolveRunSnapshot = Reflect.get(machine, 'executionRunAccountSnapshots') as AccountSettingsSnapshotResolver | undefined;
  if (!resolveRunSnapshot) throw new Error('Missing installed Machine Account snapshot owner');
  const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
  const prepareRunTeamCredentialProviderBinding = createDetachedRunTeamCredentialProviderBindingPreparer(async open => {
    // Stand in for Home's broker-open transport. Resolve currentness through the installed daemon RPC.
    if (!open.consumer || open.consumer.kind !== 'execution_run') throw new Error('Expected detached Run broker open');
    const token = open.providerSettingsOperationContext?.credentials.token;
    const requestingAccountId = token ? readAccountIdFromToken(token) : null;
    if (!requestingAccountId) throw new Error('Missing requester Account');
    const authorityRequest = { v: 1, requestNonce: '11111111-1111-4111-8111-111111111111',
      serverIdentityId: 'srv_session_home', requestingAccountId, workerMachineId: target.machineId,
      executionRunId: open.consumer.executionRunId, expectedOccurrenceId: null } as const;
    const resolveAuthority = async (accountId: string) => DaemonExecutionRunBrokerAuthorityResponseV1Schema.parse(
      await rpc.invokeLocal(RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE,
        { ...authorityRequest, requestingAccountId: accountId }, { signal: f.signal }));
    const current = await resolveAuthority(requestingAccountId);
    if (current.status !== 'current') {
      throw Object.assign(new Error(current.reason), { code: 'operation_not_current' });
    }
    expect(current).toMatchObject({ requestingAccountId: 'requester', parentSessionId: null, projectSourceRef,
      teamCredentialProviderModel: { resourceId: selection.resourceId, deliveryMode: 'brokered' } });
    for (const accountId of ['custodian', 'outsider']) {
      await expect(resolveAuthority(accountId)).resolves.toMatchObject({ status: 'not_current', reason: 'identity_mismatch' });
    }
    return {
      providerBinding: { source: { kind: 'team_resource', resourceId: selection.resourceId,
        resourceRevision: selection.expectedResourceRevision }, model: { id: selection.modelId, name: 'Model A' },
      upstream: { protocol: 'openai-responses', normalizedUrl: 'https://broker.test/v1', credential: 'apiKey' },
      materialization: { v: 1, kind: 'spawnEnv' } },
      environmentOverlay: [], additionalRedactionValues: [], cleanup: async () => {},
    };
  }, () => target.machineId);
  const agentIsolation: HostAgentIsolationLaunchContext = {
    read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
  };
  const resolveHostHomeServerIdentityId = async () => 'srv_session_home';
  const filesystemEffectAdmission = createFilesystemEffectAdmission({
    readAgentIsolation: agentIsolation.read, resolveHomeServerIdentityId: resolveHostHomeServerIdentityId,
    resolveHostIdentity: async () => ({ machineId: target.machineId, installationId: f.installation.installationId,
      custodianAccountId: 'custodian' }),
  });
  const registration = registerMachineRpcHandlers({ rpcHandlerManager: rpc,
    handlers: { spawnSession: async () => { throw new Error('No Session expected'); }, stopSession: async () => true, requestShutdown() {} },
    deps: { currentMachineId: 'machine', currentServerId: 'session-home', workingDirectory: f.directory,
      executionRunRuntimeAccountId: 'custodian', createProjectFiniteRuntime: finite, prepareRunTeamCredentialProviderBinding,
      agentIsolation, filesystemEffectAdmission, resolveHostHomeServerIdentityId,
      nativeOperationRuntime: { prepareNativeOperation: input => machine.prepareNativeOperation(input),
        readMemberFolderOwner: path => machine.readMemberFolderOwner(path) },
      executionRunAccountSettings: { serverUrl, resolveAccountSettingsSnapshot: resolveRunSnapshot,
        resolveAccountSettings: () => null,
        actionsSettingsProvider: createActionSettingsProvider({ allowEnvironmentOverride: false }) },
      getServerFeaturesSnapshot: () => ({ status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } },
          capabilities: { serverIdentity: { serverIdentityId: 'srv_session_home' } } }) }),
      actionOperations: createHostActionOperationRuntime({ machineId: 'machine',
        resolveAccountId: async () => 'custodian',
        custodyBinding: { serverId: 'session-home', installationId: f.installation.installationId } }),
    } });
  onTestFinished(() => registration.dispose());
  const authority = sessionActionOrigin ? 'account_automation' as const : 'present_user' as const;
  const ingress = { callerAuthority: authority, machineAdmission, verifyMachineAdmissionCurrent: custody.isCurrent,
    callerInputAuthorization: requester.authorization, ...(sessionActionOrigin ? { sessionActionOrigin } : {}) };
  const executor = createActionExecutor(createCliActionDeps({ sessionId: 'cli-global', token: custody.credentials.token,
    mode: 'plain', ctx: null, credentials: custody.credentials, serverId: 'session-home',
    serverIdentityId: 'srv_session_home', serverHttpBaseUrl: serverUrl,
    externalActionMachineInstallationId: f.installation.installationId,
    externalActionMachineRequestPrivateKey: decodeBase64(f.installation.privateKey, 'base64url'),
    machineActionDirectTargetTransport: { machineId: target.machineId,
      invoke: (method, input, options) => rpc.invokeLocal(method, input, { ...options, rpcContext: { ...options?.rpcContext, ...ingress,
        callerInputAuthorization: options?.localActionContext?.externalActionExecutionAuthorization } }),
    },
  }));
  const input = { sessionId: null, intent: 'agent', backendTarget: { kind: 'backend', backendId: managed.agentId },
    permissionMode: 'default', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', cwd: f.directory,
    teamCredentialModel: selection, projectContext: { sourceRef: projectSourceRef },
    instructions: 'Return the brokered marker.' };
  const result = await executor.execute(actionId, input, { surface: sessionActionOrigin ? 'agent' : 'cli', authority,
    ...(sessionActionOrigin ? { actionCaller: sessionActionOrigin.caller, defaultSessionId: sessionActionOrigin.caller.sessionId,
      callerPermissionMode: sessionActionOrigin.callerPermissionMode,
      agentStartContext: { caller: sessionActionOrigin.caller, baseline: { machineId: target.machineId, directory: f.directory },
        roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' as const } } : {}),
    actionRequestId: wireAuthorization.binding.requestId, serverId: 'session-home', executionRunTargetMachineId: target.machineId,
    ...ingress, externalActionExecutionAuthorization: requester.authorization, externalActionTarget: target });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
  if (!result.ok) throw new Error(result.errorCode);
  const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
  const readRun = (rpcContext: Pick<RpcHandlerContext, 'machineAdmission' | 'verifyMachineAdmissionCurrent' | 'callerInputAuthorization'>) =>
    rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, { signal: f.signal, rpcContext });
  await expect(readRun(ingress)).resolves.toMatchObject({ run: { runId,
    resolvedSelection: { source: 'independent', teamCredentialModel: selection, modelId: selection.modelId },
  } });
  await expect(readRun({ machineAdmission: { ...machineAdmission, actorAccountId: 'custodian', role: 'manage' },
    verifyMachineAdmissionCurrent: async () => true })).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
  const waited = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId, timeoutSeconds: 10 },
    { signal: f.signal, rpcContext: ingress });
  expect(waited, JSON.stringify(waited)).toMatchObject({ ok: true, status: 'succeeded' });
});
