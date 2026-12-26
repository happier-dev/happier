import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import {
  DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, ProviderConnectionIdSchema, ProviderSettingsV1Schema,
  QualifiedConnectedAccountListResponseV4Schema, sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, splitProviderSettingsV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { resolveProviderConnectionForMachine } from '@/providers/registry/resolve';
import { createDeferred } from '@/testkit/async/deferred';
import { executeScmDiffSummaryAction } from '@/scm/actions/executeScmDiffSummaryAction';
import type { StoredCredentials } from '@/persistence';
import { createExecutionRunAccountSettingsSnapshotResolver } from './resolveExecutionRunAccountSettingsSnapshot';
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
import { configuration } from '@/configuration';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import {
  CONNECTED_SERVICE_RUN_MATERIALIZE_PATH, CONNECTED_SERVICE_RUN_RELEASE_PATH, ConnectedServiceRunMaterializeRequestSchema,
} from '@/daemon/connectedServices/runs/materializeContract';
import { createExecutionRunRequesterHomePreparer } from '@/daemon/connectedServices/runs/requesterHome';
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
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { completeExecutionRunServiceActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { createWorkflowDetachedExecutionRunStepExecutor } from '@/daemon/workflows/executionRunStepExecutor';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { createWorkflowProducerBinding } from '@/daemon/workflows/workflowScopeBinding';
import { registerMachineRpcHandlers, type MachineRpcHandlerDeps } from './rpcHandlers';

/** A Run for another person starts in that person's own Agent home, which the daemon prepares. */
async function prepareRequesterHome(body: unknown) {
  const input = ConnectedServiceRunMaterializeRequestSchema.parse(body);
  if (!input.requesterHome) throw new Error('Expected only a requester home');
  const home = await createExecutionRunRequesterHomePreparer({ activeServerDir: configuration.activeServerDir,
    readIsolation: () => undefined, resolveBaseDir: async (_sessionId, runId) => join(configuration.activeServerDir, 'requester-homes', runId),
  })({ runKey: input.runId, agentId: input.agentId as CatalogAgentId, parentSessionId: null, sessionDirectory: input.cwd });
  const connectedServicesBindings = { v: 2, bindingsByServiceId: {} };
  return { ok: true, result: { activationId: input.activationId, env: home?.env ?? {}, connectedServicesBindings, registration: {
    v: 1, activationId: input.activationId, runKey: input.runId, agentId: input.agentId, materializationKey: input.runId,
    connectedServicesBindings, connectedServiceSelectionsEnv: {}, sessionDirectory: input.cwd,
    materializedRoot: home?.targetMaterializedRoot ?? null } } };
}

async function startRunAdmissionServer() {
  const daemonHttp = createServer((request, response) => {
    const answer = (status: number, body: unknown) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (request.url === '/execution-run/admission') { answer(200, { admitted: true }); return; }
    if (request.url === CONNECTED_SERVICE_RUN_RELEASE_PATH) { answer(200, { ok: true, released: true }); return; }
    if (request.url !== CONNECTED_SERVICE_RUN_MATERIALIZE_PATH) { response.writeHead(404).end(); return; }
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      void Promise.resolve().then(() => prepareRequesterHome(JSON.parse(body)))
        .then(result => answer(200, result), (error: unknown) => answer(500, { error: String(error) }));
    });
  });
  await new Promise<void>(resolve => daemonHttp.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => daemonHttp.close(error => error ? reject(error) : resolve())));
  const address = daemonHttp.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture daemon endpoint');
  writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(),
    startedWithCliVersion: 'fixture', controlToken: 'fixture-control-token' });
}

it.each([
  { runs: 'the bundled Auggie ACP host', guest: false },
  { runs: 'the Agent a guest set up themselves', guest: true },
  { runs: 'the Agent a guest set up themselves, named by a step of their Workflow', guest: true, step: true },
])('completes one read-only detached bounded Run through $runs', async ({ guest, step = false }) => {
  onTestFinished(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
  const agentIsolation: HostAgentIsolationLaunchContext = {
    read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
  };
  const custodianAccountId = guest ? 'computer-owner' : 'requester';
  const role = guest ? 'use' as const : 'manage' as const;
  const computerOwner: StoredCredentials = { encryption: null,
    token: `e30.${Buffer.from(JSON.stringify({ sub: custodianAccountId, session: 'computer-owner' })).toString('base64url')}.signature` };
  let script = '';
  const { f, finite, machine } = await createInstalledProjectAgentLaunchFixture({
    prepareProject: false, machineAccess: { custodianAccountId, role },
    ...(guest ? { accountActionCredentials: computerOwner, readAdditionalHttpResponse: async (url, options) => {
      if (new URL(url).pathname !== ACP_CATALOG_ROWS_ROUTE_V1) return undefined;
      // Both people have an Agent with this id; its argument tells whose was started.
      const owner = options?.headers?.Authorization === `Bearer ${computerOwner.token}` ? 'computer-owner' : 'guest';
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        id: 'my-agent', name: 'my-agent', title: 'My Agent', launch: { kind: 'command', command: process.execPath, args: [script, owner] }, env: {},
        createdAt: 1, updatedAt: 1, capabilities: { supportsLoadSession: false, supportsModes: 'no', supportsModels: 'unknown',
          supportsConfigOptions: 'unknown', promptImageSupport: 'no' } }] }) } } };
    } } : {}),
    agentIsolationEnabled: false, agentIsolation,
    mcpCatalog: { v: 1, servers: [], bindings: [] },
  });
  const directory = f.directory;
  const observed = join(directory, 'auggie-inputs.jsonl');
  script = writeAcpTestAgentScript({ dir: directory, fileName: 'auggie-peer.mjs', source: `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const record = value => appendFileSync(${JSON.stringify(observed)}, JSON.stringify(value) + '\\n');
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      const ok = result => send({ id: request.id, result });
      if (request.method === 'initialize') ok({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
      else if (request.method === 'session/new') {
        record({ kind: 'open', args: process.argv.slice(2) });
        ok({ sessionId: 'native-auggie-review' });
      } else if (request.method === 'session/prompt') {
        record({ kind: 'prompt', contents: request.params.prompt });
        send({ method: 'session/update', params: { sessionId: request.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text',
            text: JSON.stringify({ summary: 'Auggie completed.', sections: [{ title: 'Steps', items: ['Review the change'] }] }) } } } });
        ok({ stopReason: 'end_turn' });
      } else if (request.id != null) ok({});
    }
  ` });
  const windows = process.platform === 'win32';
  await writeExecutableShim({ dir: directory, fileName: windows ? 'auggie.cmd' : 'auggie', contents: windows
    ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n` });
  vi.stubEnv('PATH', [directory, process.env.PATH ?? ''].join(delimiter));
  const runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: directory, controller: pluginReloadController,
    runtimeOptions: { pluginIds: [guest ? 'happier.agent.custom-acp' : 'happier.agent.auggie'] } });
  onTestFinished(() => runtime.dispose());
  await startRunAdmissionServer();

  const readSnapshot = () => {
    const snapshot = f.bootstrap.savedSecretOperationContext.readSnapshot();
    if (!snapshot) throw new Error('Requester Account lifetime retired');
    return snapshot;
  };
  if (guest) setActiveAccountSettingsSnapshot({ ...readSnapshot(), scopeKey: resolveAccountSettingsScopeKey(computerOwner) });
  const actionsSettingsProvider = createActionSettingsProvider({ getAccountSettings: () => readSnapshot().settings,
    scopeKey: readSnapshot().scopeKey, allowEnvironmentOverride: false });
  const readRunSnapshot = Reflect.get(machine, 'executionRunAccountSnapshots') as AccountSettingsSnapshotResolver | undefined;
  if (!readRunSnapshot) throw new Error('Missing installed Machine Account snapshot owner');
  const resolveHostHomeServerIdentityId = async () => f.bootstrap.homeServerIdentityId;
  const filesystemEffectAdmission = createFilesystemEffectAdmission({
    readAgentIsolation: agentIsolation.read, resolveHomeServerIdentityId: resolveHostHomeServerIdentityId,
    resolveHostIdentity: async () => ({ machineId: 'machine', installationId: f.installation.installationId,
      custodianAccountId }),
  });
  const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
  const registration = registerMachineRpcHandlers({ rpcHandlerManager: rpc,
    handlers: { spawnSession: async () => { throw new Error('No Session expected'); }, stopSession: async () => true, requestShutdown() {} },
    deps: { currentMachineId: 'machine', currentServerId: 'session-home', workingDirectory: directory,
      executionRunRuntimeAccountId: custodianAccountId, actionsSettingsProvider,
      executionRunAccountSettings: { serverUrl: 'https://session-home.test',
        resolveAccountSettings: () => readSnapshot().settings, resolveAccountSettingsSnapshot: readRunSnapshot,
        actionsSettingsProvider },
      actionOperations: createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => custodianAccountId,
        custodyBinding: { serverId: 'session-home', installationId: f.installation.installationId } }),
      createProjectFiniteRuntime: finite, agentIsolation, filesystemEffectAdmission, resolveHostHomeServerIdentityId,
      nativeOperationRuntime: { prepareNativeOperation: input => machine.prepareNativeOperation(input),
        readMemberFolderOwner: path => machine.readMemberFolderOwner(path) },
    },
  });
  onTestFinished(() => registration.dispose());
  const context = { signal: f.signal, rpcContext: { callerAuthority: 'present_user' as const, requesterSessionBootstrap: f.bootstrap,
    machineAdmission: { actorAccountId: 'requester', custodianAccountId, machineId: 'machine',
      installationId: f.installation.installationId, role, encryptionMode: 'plain' as const },
    verifyMachineAdmissionCurrent: f.bootstrap.isCurrent } };
  if (step) {
    const executeStep = createWorkflowDetachedExecutionRunStepExecutor({ workDepth: 0,
      actionExecutor: { execute: async (actionId, input, localActionContext) => {
        const method = getActionSpec(actionId).bindings?.rpcMethod;
        if (!method) throw new Error(`No computer call for ${actionId}`);
        return completeExecutionRunServiceActionResult(actionId, await rpc.invokeLocal(method, input, { signal: f.signal,
          rpcContext: { ...context.rpcContext, callerAuthority: 'account_automation' }, ...(localActionContext ? { localActionContext } : {}) }));
      } },
      buildActionContext: execution => ({ ...buildWorkflowActionContext(execution), serverId: 'session-home', runtimeAccountId: 'requester' }),
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null });
    const result = await executeStep({ runId: 'workflow-1', executionTarget: { kind: 'detached_run' },
      step: { kind: 'step', id: 'plan', document: { text: 'Draft a read-only plan.', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      invocation: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'plan', scope: [] }, blockKind: 'step', attempt: '0',
        logicalInvocationRecordId: 'invocation-1' },
      input: { text: 'Draft a read-only plan.', references: [], attachments: [], values: [] },
      execution: { agentTarget: { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'my-agent' },
        permissionMode: 'read-only', conversation: { kind: 'fresh' } },
      workspace: { machineId: 'machine', directory, checkoutRootPath: directory },
      authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } }, signal: f.signal,
      beforeInputAdmission: async () => {}, onInputAccepted: async () => {},
      producerBinding: createWorkflowProducerBinding({ runId: 'workflow-1', store: createInMemoryWorkflowCoordinatorStore(), frame: { blocks: [], scope: [] } }) });
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'completed' });
    const seen: unknown[] = (await readFile(observed, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(seen[0]).toEqual({ kind: 'open', args: ['guest'] });
    return;
  }
  const started = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
    sessionId: null, cwd: directory, intent: 'plan', instructions: 'Draft a read-only plan.',
    backendTarget: guest ? { kind: 'configuredAcpBackend', backendId: 'my-agent' }
      : { kind: 'agent', identity: { pluginId: 'happier.agent.auggie', localId: 'auggie' } },
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    modelSelection: null, connectedServices: null,
  }, context);
  expect(started, JSON.stringify(started)).toMatchObject({ runId: expect.any(String) });
  const { runId } = ExecutionRunStartResponseSchema.parse(started);
  const waited = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId, timeoutSeconds: 30 }, context);
  expect(waited, JSON.stringify(waited)).toMatchObject({ ok: true, status: 'succeeded',
    result: { run: { runId, runClass: 'bounded', status: 'succeeded', permissionMode: 'read-only' } } });
  const requests: unknown[] = (await readFile(observed, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  expect(requests).toEqual([
    { kind: 'open', args: guest ? ['guest'] : expect.arrayContaining(['--acp', '--ask', 'save-file:deny']) },
    { kind: 'prompt', contents: expect.arrayContaining([expect.objectContaining({ type: 'text',
      text: expect.stringContaining('Draft a read-only plan.') })]) },
  ]);
});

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
  // Only an Agent that can use another home can run for another person.
  const managed = await createManagedRunLaunchFixture({ directory: join(f.directory, 'provider'),
    happyHomeDir: f.directory, controller: pluginReloadController, materializeInNativeHome: true });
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
    credentials: { token: f.bootstrap.credentials.token },
    ...await readOwnInstallationRecipient(f.installation), randomBytes });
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

it.each(['own resource', 'foreign resource', 'wrong installation'] as const)(
  'carries the SCM requester through the registered detached Provider Run (%s)', async scenario => {
    onTestFinished(() => vi.restoreAllMocks());
    const itsOwnMaterial = scenario !== 'foreign resource';
    const connectionId = ProviderConnectionIdSchema.parse('pc_detached_deepseek');
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const modelId = 'deepseek-flash';
    const resourceId = itsOwnMaterial ? 'requester-deepseek' : 'custodian-deepseek';
    const ref = `happier:shared-secret:v1:${resourceId}`;
    const home = 'https://detached-provider.session-home.test';
    const installed: StoredCredentials = {
        token: `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`,
        encryption: null,
    };
    let requesterBearer: string | undefined;
    let catalog: ProviderConnectionsCatalogV1 | undefined;
    const materialReaders: string[] = [];
    const purposeReaders: string[] = [];
    const materialRead = createDeferred();
    const { f, finite } = await createInstalledProjectAgentLaunchFixture({
        serverUrl: home, prepareProject: false, agentIsolationEnabled: false,
        machineAccess: { custodianAccountId: 'custodian', role: 'use' },
        async readAdditionalHttpResponse(url, options) {
            const pathname = new URL(url).pathname;
            if (pathname === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && catalog) {
                return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } } };
            }
            if (pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
                // Run defaults read the requester's saved purposes; none are saved here.
                purposeReaders.push(options?.headers?.Authorization === requesterBearer ? 'requester' : 'other');
                return { status: 200, data: { status: 'present', revision: 1,
                    content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
            }
            if (pathname !== '/v1/account/saved-secrets/resources/materials') return undefined;
            const requesterRead = options?.headers?.Authorization === requesterBearer;
            // Start reads this before it returns (startExecutionRun.ts:1340-1343 -> runtime/create.ts:336),
            // while the outer Action is still alive, so this read cannot be held behind its disposal.
            materialReaders.push(requesterRead ? 'requester' : 'other');
            materialRead.resolve();
            const canRead = itsOwnMaterial === requesterRead;
            return { status: 200, data: { resources: [{
                resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: canRead ? sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
                    content: { v: 1, name: 'DeepSeek fixture', kind: 'apiKey', value: 'synthetic-provider-key' },
                }) : null,
                entry: { ref, source: 'shared_resource', relationship: canRead ? 'owner' : 'recipient',
                    ownerAccountId: itsOwnMaterial ? 'requester' : 'custodian', name: 'DeepSeek fixture',
                    kind: 'apiKey', revision: 1, materialStatus: canRead ? 'ready' : 'access_removed',
                    capabilities: { use: canRead, rename: canRead, rotate: canRead, manageAccess: canRead, delete: canRead },
                },
            }] } };
        },
    });
    requesterBearer = `Bearer ${f.bootstrap.credentials.token}`;
    const fetchHome = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
        const url = new URL(typeof request === 'string' ? request : request instanceof URL ? request.href : request.url);
        if (url.pathname === '/v1/features') return Response.json(FeaturesResponseSchema.parse({
            features: { providers: { enabled: true }, teams: { enabled: true } }, capabilities: {},
        }));
        return await fetchHome(request, init);
    });
    const agent = await createAdmittedPluginRuntimeFixture({ happyHomeDir: f.directory, controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.opencode', 'happier.provider.deepseek'] } });
    onTestFinished(() => agent.dispose());
    const providerSettings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [{ v: 1, id: connectionId, role: 'default', displayName: 'DeepSeek', displayNameMode: 'automatic',
            source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
            revision: 1, createdAt: 1, updatedAt: 1 }],
        secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: ref }, byMachineId: {} } },
    });
    const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: 'machine', providerSettings,
        registry: agent.registry.contributes, dnsEvidenceByEndpointUrl: new Map() });
    expect(resolved.status).toBe('resolved');
    if (resolved.status !== 'resolved') return;
    await agent.registry.acquireAgentCatalogEntry('opencode');
    const binding = readLeasedAgentProviderBindingAdapter({ lease: agent.lease, agentId: 'opencode' });
    const { source } = resolved.record;
    const declaration = source.kind === 'contribution' ? source.definition.catalog : null;
    const model = declaration && 'staticModels' in declaration
        ? declaration.staticModels.find(candidate => candidate.id === modelId)
        : undefined;
    if (!binding || !model) throw new Error('Expected the OpenCode binding and DeepSeek model declaration');
    catalog = splitProviderSettingsV1(ProviderSettingsV1Schema.parse({
        ...providerSettings,
        // On another person's Machine only the requester's grant for that Machine counts.
        machineGrants: [{ v: 1, connectionId, machineId: 'machine', confirmedAt: 1,
            endpointSetFingerprint: resolved.record.endpointSetFingerprint,
            connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint }],
    })).catalog;

    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'detached-provider-scm-' });
    onTestFinished(() => removeTempDir(repository.rootPath));
    await writeFile(join(repository.rootPath, repository.trackedPath), 'Request a Walkthrough of this change.\n');
    await startRunAdmissionServer();
    const target = { kind: 'machine', machineId: 'machine',
      project: { machineId: 'machine', directory: repository.rootPath } } as const;
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'nested-provider-action',
      binding: { accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', serverIdentityId: 'srv_session_home', machineId: 'machine',
        installationId: f.installation.installationId, actionId: 'scm.diffSummary.generate', admittedMachineRole: 'use',
        requestId: 'detached-provider', requestEnvelopeDigest: 'a'.repeat(43), target } });
    const admission = { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId: 'machine',
      installationId: f.installation.installationId, role: 'use', encryptionMode: 'plain' } as const;
    const readInstalledCredentials = vi.fn(async () => installed);
    const resolver = createExecutionRunAccountSettingsSnapshotResolver({ machineId: 'machine',
      serverHttpBaseUrl: home, readCredentials: readInstalledCredentials, isOwnerCurrent: () => true,
      readHostAgentExecutionContext: async () => null, onSettings() {} });
    onTestFinished(() => resolver.dispose());

    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
    const registration = registerMachineRpcHandlers({
      rpcHandlerManager: rpc,
      handlers: { spawnSession: async () => { throw new Error('No external Session expected'); },
        stopSession: async () => true, requestShutdown() {} },
      deps: { currentMachineId: 'machine', currentServerId: 'session-home', workingDirectory: repository.rootPath,
        executionRunRuntimeAccountId: 'custodian', createProjectFiniteRuntime: finite,
        executionRunAccountSettings: { serverUrl: home, resolveAccountSettingsSnapshot: resolver,
          resolveAccountSettings: () => null,
          actionsSettingsProvider: createActionSettingsProvider({ allowEnvironmentOverride: false }) },
        getServerFeaturesSnapshot: () => ({ status: 'ready',
          features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } }) }),
        actionOperations: createHostActionOperationRuntime({ machineId: 'machine',
          resolveAccountId: async () => 'custodian',
          custodyBinding: { serverId: 'session-home', installationId: f.installation.installationId } }),
      },
    });
    onTestFinished(() => registration.dispose());
    const purpose = { kind: 'external_action' } as const;
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const prepared = await prepareRequesterAccountActionContext({
      authorization: sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
        credentials: { token: f.bootstrap.credentials.token },
        ...await readOwnInstallationRecipient(f.installation), randomBytes }),
      purpose, machineId: 'machine', installationId: f.installation.installationId,
      installationPrivateKey: decodeBase64(f.installation.privateKey, 'base64url'),
      serverId: 'session-home', serverIdentityId: 'srv_session_home', serverHttpBaseUrl: home,
      isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => f.isHomeCurrent(),
      signal: f.signal,
      createExecutor: context => createActionExecutor(createCliActionDeps({ sessionId: 'cli-global', token: context.credentials.token,
        credentials: context.credentials, mode: 'plain', ctx: null, serverId: 'session-home',
        serverIdentityId: 'srv_session_home', serverHttpBaseUrl: home,
        externalActionMachineInstallationId: f.installation.installationId,
        externalActionMachineRequestPrivateKey: f.installation.privateKey,
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: (method, input, options) => {
          // A conflicting receipt enters through the receiving boundary. The
          // ordinary Start consumes the real CLI transport projection verbatim.
          return rpc.invokeLocal(method, input, scenario === 'wrong installation' ? {
            ...options, rpcContext: { ...options?.rpcContext, machineAdmission: { ...admission, installationId: 'foreign-installation' },
              verifyMachineAdmissionCurrent: async () => true },
          } : options);
        } },
      })),
    });
    if (!prepared) throw new Error('Requester Action admission failed');
    onTestFinished(() => prepared.dispose());
    const parentContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      actionRequestId: root.binding.requestId, externalActionTarget: target,
      externalActionExecutionAuthorization: prepared.authorization, executionRunTargetMachineId: 'machine',
      serverId: 'session-home', signal: f.signal } as const;
    let nestedStart: unknown;
    const generated = await executeScmDiffSummaryAction({
      actionContext: parentContext, machineId: 'machine', backendTarget: null,
      signal: f.signal, request: { cwd: repository.rootPath, source: { kind: 'workingTree' },
        outputs: ['walkthrough'], cachePolicy: { mode: 'bypass' },
        modelSelector: { modelSelection: { agentTargetKey, modelId, providerConnectionId: connectionId } } },
      executeCanonicalAction: async (id, input) => {
        const result = await prepared.executor.execute(id, input, parentContext);
        nestedStart = result;
        return result;
      },
    });
    const disposed = prepared.dispose();
    if (scenario === 'wrong installation') {
      // An earlier receipt owner may refuse first; no Run and no read of either Account may follow.
      expect(nestedStart, JSON.stringify(nestedStart)).toMatchObject({ ok: false });
      expect(generated.runId).toBeUndefined();
      expect(materialReaders).toEqual([]);
    } else {
      expect(generated, JSON.stringify({ generated, nestedStart })).toMatchObject({ success: true, runId: expect.any(String) });
      const ingress = { signal: f.signal, rpcContext: { callerAuthority: 'present_user' as const,
        machineAdmission: admission, verifyMachineAdmissionCurrent: f.bootstrap.isCurrent } };
      if (scenario === 'foreign resource') {
        const result = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId: generated.runId, timeoutSeconds: 10 }, ingress);
        // Safety first: no read used the installed Account, whatever the Run reports.
        await disposed;
        expect(readInstalledCredentials).not.toHaveBeenCalled();
        expect(materialReaders).toContain('requester');
        expect(materialReaders.every(reader => reader === 'requester')).toBe(true);
        expect(purposeReaders.every(reader => reader === 'requester')).toBe(true);
        const typed = { code: 'provider_secret_missing', providerError: { savedSecretReason: 'reference_forbidden' } };
        expect(result, JSON.stringify({ result, generated })).toMatchObject({ ok: true, status: 'failed', result: { run: { error: typed } } });
        await expect(rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: generated.runId }, ingress))
          .resolves.toMatchObject({ run: { status: 'failed', error: typed } });
        // The installed Account does not see the requester's Run as its own.
        const installedIngress = { ...ingress, rpcContext: { ...ingress.rpcContext,
          machineAdmission: { ...admission, actorAccountId: 'custodian' } } };
        await expect(rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: generated.runId }, installedIngress))
          .resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
      } else {
        const status = rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId: generated.runId, timeoutSeconds: 10 }, ingress);
        expect(await Promise.race([materialRead.promise.then(() => 'requester material read'), status]))
          .toBe('requester material read');
        await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: generated.runId }, ingress);
        await status;
      }
      expect(materialReaders).toContain('requester');
      expect(materialReaders.every(reader => reader === 'requester')).toBe(true);
      expect(purposeReaders.every(reader => reader === 'requester')).toBe(true);
    }
    await disposed;
    expect(readInstalledCredentials).not.toHaveBeenCalled();
  });
