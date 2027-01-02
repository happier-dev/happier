import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { AutomationExecutionRunLifecycleSourcesResponseSchema } from '@happier-dev/protocol/automations/automationRunLifecycle';
import { ActionOperationGetV1ResponseSchema, ActionOperationGetV2RequestSchema } from '@happier-dev/protocol/actions/operations/v1';
import { createServer } from 'node:http';
import axios from 'axios';
import { chmod, copyFile, mkdir, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { afterEach, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { ApiClient } from '@/api/api';
import { ApiMachineClient } from '@/api/apiMachine';
import { createInstalledProjectAgentLaunchFixture } from '@/daemon/testkit/installedProjectAgentLaunchFixture';
import { createDaemonMachineBootstrapRuntime } from './createDaemonMachineBootstrapRuntime';
import { createProductionWorkflowRunCoordinator, resolveWorkflowTriggerClaimSource } from '@/daemon/workflows/production';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { buildWorkflowActionContext, createCredentialedWorkflowAcceptedAuthorizationCurrentness } from '@/daemon/workflows/daemonRuntime';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createWorkflowRunStorageClient } from '@/daemon/workflows/workflowRunStorageClient';
import { WorkflowRunStorageHttpOperationSchema } from '../../../../server/sources/app/workflows/runs/workflowRunStorageHttpOperation';
import { createWorkflowRunStorageTestkit, createPlainWorkflowRunKeyCensusFixture } from '@/daemon/workflows/workflowRunStorage.testkit';
import { materializeWorkflowAcceptedSnapshotV1, serializeWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  FeaturesResponseSchema, WorkflowDefinitionV1Schema, WorkflowProgressEnvelopeV1Schema, openWorkflowProgressStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1, DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { AutomationV3WorkerAssignmentsResponseSchema, AutomationV3WorkerClaimRequestSchema,
  AutomationV3WorkerClaimResponseSchema, AutomationV3WorkerFailRequestSchema, AutomationV3WorkerHeartbeatRequestSchema,
  AutomationV3WorkerHeartbeatResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readStoredCredentialsForServerId, writeDaemonState, writeStoredCredentialsForServerId } from '@/persistence';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { buildWorkflowPullRequestAutomationFixture, createWorkflowPullRequestPublicationTestkit } from '@/daemon/workflows/workflowPullRequestPublication.testkit';
import { createGitWorkflowWorkspaceTestDependencies } from '@/daemon/workflows/workflowWorkspace.testkit';
import * as pluginRuntime from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import * as workspaceCheckout from '@/scm/workspace/workspaceCheckoutOperations';
import * as workspaceLocation from '@/scm/workspace/workspaceLocationInspection';

// Before a detached start, the Home relays the Agent check to this computer.
// The Home socket is the boundary; the computer's own registered handler answers.
const homeRelay = vi.hoisted(() => ({ detect: null as ((request: unknown) => Promise<unknown>) | null }));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => {
  const actual = await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>();
  return { ...actual, callMachineRpc: async (params: Parameters<typeof actual.callMachineRpc>[0]) =>
    homeRelay.detect && params.method === RPC_METHODS.CAPABILITIES_DETECT
      ? await homeRelay.detect(params.request) : await actual.callMachineRpc(params) };
});

// The registry shares the Account's one Home connection, so it retires with its case, before that Home closes.
const retireWithCase = (fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>) => { onTestFinished(() => fixture.dispose()); };

afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

it.each(['follow-up', 'renewal', 'kilo', 'acp', 'acp-failure', 'external', 'foreign'] as const)('carries the claimed Workflow %s Account through installed dispatch into Project launch', async scenario => {
  const configuredAcp = scenario === 'acp' || scenario === 'acp-failure';
  const accountId = scenario === 'foreign' ? 'foreign' : 'requester';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
  const homeServerIdentityId = 'srv_workflow-project-home';
  const h = await createInstalledProjectAgentLaunchFixture({ accountActionCredentials: { token, encryption: null }, homeServerIdentityId,
    machineRpcMethods: [RPC_METHODS.CAPABILITIES_DETECT] });
  const credentials = h.installedCredentials!;
  // Never invoke an ambient vendor binary or borrow a developer's login.
  vi.stubEnv('HAPPIER_KILO_PATH', process.execPath);
  const machineId = 'machine';
  const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
  const currentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const receipt = join(h.f.directory, 'native-project.json');
  const inputsReceipt = join(h.f.directory, 'native-workflow-inputs.json');
  const acpScript = configuredAcp ? writeAcpTestAgentScript({ dir: h.f.directory, fileName: 'judge.mjs', source: `
    import { createInterface } from 'node:readline';
    import { appendFileSync, writeFileSync } from 'node:fs';
    let selectedMode = 'fixture-default';
    for await (const line of createInterface({ input: process.stdin })) {
      const r = JSON.parse(line);
      if (r.id === undefined) continue;
      const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
      if (r.method === 'session/new') {
        writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ native: process.env.NATIVE, cwd: process.cwd() }));
        writeFileSync(${JSON.stringify(inputsReceipt + '.pid')}, String(process.pid));
        appendFileSync(${JSON.stringify(inputsReceipt + '.conversations')}, 'opened\\n');
      }
      if (r.method === 'session/set_config_option' && r.params.configId === 'reasoning_effort') {
        send({ id: r.id, error: { code: -32602, message: 'unknown config option reasoning_effort' } }); continue;
      }
      if (r.method === 'session/set_mode') selectedMode = r.params.modeId;
      if (r.method === 'session/set_model') {
        send({ id: r.id, result: { models: { currentModelId: r.params.modelId,
          availableModels: [{ modelId: r.params.modelId, name: r.params.modelId }] } } }); continue;
      }
      if (r.method === 'session/prompt') {
        const text = r.params.prompt.filter(part => part.type === 'text').map(part => part.text).join('\\n');
        appendFileSync(${JSON.stringify(inputsReceipt)}, JSON.stringify(text) + '\\n');
        appendFileSync(${JSON.stringify(inputsReceipt + '.modes')}, JSON.stringify(selectedMode) + '\\n');
        const reply = text.includes('FX44_PRODUCE') ? '{"name":"FX44_NAMED_VALUE"}'
          : text.includes('FX44_CONSUME') ? (text.includes('FX44_NAMED_VALUE') ? 'FX44_CONSUMED' : 'FX44_MISSING_VALUE')
          : 'CONFIGURED JUDGE DONE';
        send({ method: 'session/update', params: { sessionId: r.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
      }
      send({ id: r.id, result: r.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} }
        : r.method === 'session/new' ? { sessionId: 'native-workflow-judge', modes: {
          currentModeId: selectedMode, availableModes: [{ id: 'fixture-default', name: 'Default' },
            { id: 'fixture-read-only', name: 'Read only' }] },
          // Offered here and refused above: the host skips an option its Agent never offers.
          configOptions: [{ id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: 'high',
            options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] }
        : r.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} });
    }
  ` }) : undefined;
  if (scenario === 'kilo' || scenario === 'foreign') {
    const bin = join(h.f.directory, 'bin');
    await mkdir(bin);
    const command = process.platform === 'win32' ? 'kilo.exe' : 'kilo';
    await copyFile(process.execPath, join(bin, command));
    if (process.platform !== 'win32') await chmod(join(bin, command), 0o755);
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
    // The host refuses a runtime such as node as an Agent's tool, so the stand-in has the tool's own name.
    vi.stubEnv('HAPPIER_KILO_PATH', join(bin, command));
  }
  if (scenario === 'external') {
    const bin = join(h.f.directory, 'bin');
    await mkdir(bin);
    const tool = process.platform === 'win32' ? 'fixture-project-agent.exe' : 'fixture-project-agent';
    await copyFile(process.execPath, join(bin, tool));
    if (process.platform !== 'win32') await chmod(join(bin, tool), 0o755);
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
    retireWithCase(await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: h.f.directory, controller: pluginReloadController,
      plugins: [{ manifest: createPluginManifestV2Fixture({ id: 'acme.workflow-project',
        hostAccess: { required: [{ id: 'process', capability: 'process', reason: 'Launch the fixture Agent',
          scope: { executables: [{ kind: 'systemTool', id: 'fixture' }] } },
          { id: 'workspace', capability: 'filesystem', reason: 'Use the admitted Project directory',
            scope: { locations: [{ root: 'workspace' }], access: ['read'] } }], optional: [] },
        contributes: { agents: [{ id: 'agent', title: 'Workflow Project Agent', runtime: { kind: 'custom' }, primary: 'sessions',
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, executionRunContext: { versions: [1] } } } }],
          systemTools: [{ id: 'fixture', title: 'Fixture Agent', executableNames: [tool] }] } }),
        files: { 'daemon.mjs': `import { factory } from './agent.mjs';
          export function activate(api) { api.agents.register('agent', factory, {
            sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } }); }`,
          'agent.mjs': `export function factory() { async function openRun(request, context) {
            await context.services.exec.run({ executable: { kind: 'systemTool', id: 'fixture' },
              args: ['-e', ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ native: process.env.NATIVE, cwd: process.cwd() }));`)}],
              cwd: { root: 'workspace', relativePath: '' } }, { nativeLaunch: context.executionRun.services.nativeLaunch });
            throw new Error('fixture_vendor_unavailable');
          } return { sessions: { open: openRun } }; }` } }] }));
  } else {
    retireWithCase(await createAdmittedPluginRuntimeFixture({ happyHomeDir: h.f.directory,
      controller: pluginReloadController, runtimeOptions: { pluginIds: [configuredAcp ? 'happier.agent.custom-acp' : 'happier.agent.kilo'] } }));
  }
  const agentTarget = configuredAcp ? { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'workflow-judge' }
    : { kind: 'agent' as const, identity: scenario === 'external' ? { pluginId: 'acme.workflow-project', localId: 'agent' }
      : { pluginId: 'happier.agent.kilo', localId: 'kilo' } };
  let definition = WorkflowDefinitionV1Schema.parse({ version: 1,
    defaults: { agentTarget, permissionMode: 'read_only',
      ...(configuredAcp ? { modelSelection: { v: 1, updatedAt: 0, ref: {
        agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:workflow-judge',
        providerConnectionId: null, modelId: 'opencode/glm-5.3-flash-free' } } } : {}),
      ...(scenario === 'acp-failure' ? { sessionConfigOptionOverrides: { v: 1, updatedAt: 0,
        overrides: { reasoning_effort: { value: 'low', updatedAt: 0 } } } } : {}),
    }, blocks: scenario === 'follow-up' ? [{ kind: 'finish', id: 'finish', outcome: 'no_work' }] : scenario === 'acp' ? [
      { kind: 'step', id: 'first', document: { text: 'FX44_FIRST', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      { kind: 'step', id: 'producer', document: { text: 'FX44_PRODUCE', references: [], attachments: [] }, input: [],
        result: { kind: 'json', schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } } },
      { kind: 'step', id: 'consumer', document: { text: 'FX44_CONSUME', references: [], attachments: [] },
        input: [{ kind: 'result', producer: { blockId: 'producer', scope: { kind: 'current' } }, path: ['name'] }], result: { kind: 'text' } },
    ] : [{ kind: 'step', id: configuredAcp ? 'judge' : 'background',
      document: { text: 'Run the background check.', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
  const definitionId = '44114411-4411-4411-8411-441144114411';
  if (scenario === 'acp') {
    let artifact: Record<string, unknown> = {};
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      if (!String(url).endsWith('/v1/artifacts')) return await post(url, body, options);
      if (!body || typeof body !== 'object') throw new Error('Invalid Artifact HTTP write');
      artifact = { ...body, id: definitionId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: accountId };
      return { status: 200, data: artifact };
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      if (String(url).endsWith(`/v1/artifacts/${definitionId}/access/recipients`)) return { status: 200, data: {
        artifactId: definitionId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } };
      if (String(url).endsWith(`/v1/artifacts/${definitionId}`)) return { status: 200, data: artifact };
      return await get(url, options);
    });
    await createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' }).create({
      artifactId: definitionId, header: { kind: 'workflow-definition.v1', definitionId,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'QA44 saved three-step Workflow' } },
      savedBy: { kind: 'person', accountId }, body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
    });
    const saved = await resolveWorkflowTriggerClaimSource({ target: { kind: 'workflow', ref: definitionId }, credentials,
      encryption: { kind: 'available', witness: currentness } });
    expect(saved).toMatchObject({ kind: 'saved', definitionId });
    if (!saved) throw new Error('Saved Workflow unavailable');
    definition = saved.definition;
  }
  const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
    context: { source: { kind: 'automation', automationId: 'automation-project', ...(scenario === 'acp' ? { definitionId,
        revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'person' as const, accountId } } : {}) }, inputs: {}, machineId,
      executionTarget: { kind: 'detached_run' }, workspaceTarget: { project: { machineId, directory: h.cwd, checkoutRootPath: h.cwd } },
      authorization: { principal: { kind: 'host' } } }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
  if (!accepted.ok) throw new Error(accepted.error.code);
  const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot }));
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'automation', automationId: 'automation-project' },
    acceptedEnvelope: envelope, state: 'claimed', keyCensus: { ...createPlainWorkflowRunKeyCensusFixture({ runId, accountId }),
      ownerAccountCurrentness: currentness } });
  const storageClient = scenario === 'follow-up' ? createWorkflowRunStorageClient({
    token, machineId, serverHttpBaseUrl: 'https://session-home.test', createPublisherHeader: async () => null,
  }) : undefined;
  let projectRequester: string | undefined;
  // This computer runs everyone's work as its owner; it says so rather than leaving it unread.
  const agentIsolation = { read: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }) };
  const machine = new ApiMachineClient(token, { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' }, undefined, {
      agentIsolation, resolveCurrentServerIdentityId: () => homeServerIdentityId,
      createProjectFiniteRuntime: async (ports, ingress) => {
        const runtime = await h.finite(ports, ingress);
        projectRequester = runtime?.accountId;
        return runtime;
    } });
  homeRelay.detect = request => machine.invokeLocalMachineAction(RPC_METHODS.CAPABILITIES_DETECT, request, { signal: h.signal,
    rpcContext: { callerAuthority: 'present_user', signal: h.signal, requesterSessionBootstrap: h.f.bootstrap,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
        installationId: h.f.installation.installationId, role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: h.f.bootstrap.isCurrent } });
  onTestFinished(async () => { homeRelay.detect = null; await machine.shutdown(); });
  const registration = machine.setRPCHandlers({ spawnSession: async () => { throw new Error('Unexpected Session'); },
    stopSession: async () => true, requestShutdown() {} }, { workingDirectory: h.cwd });
  onTestFinished(() => registration.dispose());
  // ApiClient and its installed Machine client are real; only the Home socket
  // and HTTP responses are boundaries. Use the actual registered dispatcher.
  const api = await ApiClient.create(credentials);
  const calls: Array<{ method: string; code?: string; error?: string; hasRequester?: boolean; hasWorkflow?: boolean }> = [];
  // A requester's Run answers only its requester, so later reads and the stop carry the start's own context.
  const startedRuns = new Map<string, Parameters<typeof machine.invokeLocalMachineAction>[2]>();
  const stopStartedRuns = async () => {
    for (const [startedRunId, started] of startedRuns) await machine.invokeLocalMachineAction(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: startedRunId }, started);
  };
  onTestFinished(stopStartedRuns);
  onTestFailed(async () => { console.error('Workflow Project boundary observations', { scenario, calls,
    nativePrompts: await readFile(inputsReceipt, 'utf8').catch(() => 'unavailable') }); });
  vi.spyOn(api, 'machineSyncClient').mockReturnValue(machine);
  const invoke = machine.invokeLocalMachineAction.bind(machine);
  vi.spyOn(machine, 'invokeLocalMachineAction').mockImplementation(async (method, request, options) => {
    try { const result = await invoke(method, request, options);
      if (method === SESSION_RPC_METHODS.EXECUTION_RUN_START) {
        const started = ExecutionRunStartResponseSchema.safeParse(result);
        if (started.success) startedRuns.set(started.data.runId, { ...options, signal: h.signal });
      }
      const observed = ExecutionRunGetResponseSchema.safeParse(result);
      calls.push({ method, hasRequester: Boolean(options?.rpcContext?.requesterSessionBootstrap),
        hasWorkflow: Boolean(options?.localActionContext?.executionRunWorkflowRunId),
        ...(observed.success ? { code: observed.data.run.error?.code,
          error: observed.data.run.error?.message?.replaceAll(token, '[redacted]') } : {}),
        ...(result && typeof result === 'object' && 'errorCode' in result ? { code: String(result.errorCode),
          ...('error' in result && typeof result.error === 'string' ? { error: result.error.replaceAll(token, '[redacted]') } : {}) } : {}) });
      return result;
    } catch (error) { calls.push({ method, error: error instanceof Error ? error.message : 'unknown' }); throw error; }
  });
  let identityReads = 0;
  let coordinatorOpened = false;
  const baseGet = vi.mocked(axios.get).getMockImplementation()!;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile' && options?.headers?.Authorization === `Bearer ${token}`) identityReads++;
    if (path.endsWith('/worker/assignments')) return { status: 200, data: AutomationV3WorkerAssignmentsResponseSchema.parse({ assignments: [],
      settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } }) };
    if (path.endsWith('/worker/run-lifecycle')) return { status: 200, data: AutomationExecutionRunLifecycleSourcesResponseSchema.parse({ sources: [] }) };
    if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 1,
      content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
    if (path === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: AcpCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
      content: { t: 'plain', v: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'workflow-judge', name: 'workflow-judge', title: 'Judge',
        launch: { kind: 'command', command: process.execPath, args: acpScript ? [acpScript] : [] },
        runtime: { permissionModeMapping: { default: null, yolo: null, plan: 'fixture-read-only', 'safe-yolo': null, 'read-only': 'fixture-read-only' } },
        createdAt: 1, updatedAt: 1 }] }) } }) };
    return await baseGet(url, options);
  });
  let claimed = false;
  const basePost = vi.mocked(axios.post).getMockImplementation()!;
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    if (storageClient && path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      const operation = WorkflowRunStorageHttpOperationSchema.parse(JSON.parse(JSON.stringify(body)));
      const signal = options?.signal instanceof AbortSignal ? options.signal : undefined;
      return { status: 200, data: await storage.execute(operation, { signal }) };
    }
    if (path.endsWith('/runs/claim')) {
      expect(AutomationV3WorkerClaimRequestSchema.parse(body).machineId).toBe(machineId);
      if (claimed) return { data: AutomationV3WorkerClaimResponseSchema.parse({ run: null, automation: null, accountCurrentness: null }) };
      claimed = true;
      return { data: AutomationV3WorkerClaimResponseSchema.parse({ run: { id: runId, automationId: 'automation-project', attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: 0,
        recipeKind: 'workflow-v2', triggerId: null, triggerRetired: false, cause: { kind: 'manual', invokedAt: Date.now() },
        executionInputEnvelope: '{}', automationEvidenceEnvelope: null, workflowAcceptedSnapshotEnvelope: envelope,
        machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
          installationId: h.f.installation.installationId, role: 'manage', encryptionMode: 'plain' } },
        automation: { id: 'automation-project', name: 'Judge', enabled: true }, accountCurrentness: currentness }) };
    }
    if (path.endsWith('/heartbeat')) {
      expect(AutomationV3WorkerHeartbeatRequestSchema.parse(body).machineId).toBe(machineId);
      return { data: AutomationV3WorkerHeartbeatResponseSchema.parse({ ok: true, leaseExpiresAt: Date.now() + 120_000 }) };
    }
    if (path.endsWith('/fail')) {
      expect(AutomationV3WorkerFailRequestSchema.parse(body).machineId).toBe(machineId);
      return { data: { ok: true } };
    }
    return await basePost(url, body, options);
  });
  const baseFetch = globalThis.fetch;
  const daemonHttp = createServer((request, response) => {
    if (request.url !== '/execution-run/admission') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ admitted: true }));
  });
  await new Promise<void>(resolve => daemonHttp.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => { daemonHttp.close(); });
  const address = daemonHttp.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture daemon');
  writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'fixture', controlToken: 'fixture-control' });
  vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0], options?: RequestInit) => {
    if (new URL(String(url)).pathname === '/v1/features') return Response.json(FeaturesResponseSchema.parse({
      features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {} }));
    return await baseFetch(url, options);
  });
  vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
  vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
  const finishFollowUp = Promise.withResolvers<void>();
  let followUpRead: (() => Promise<unknown>) | undefined;
  let followUpResult: Promise<unknown> | undefined;
  let result: unknown;
  let failure: unknown;
  let coordinating: Promise<unknown> | undefined;
  const bootstrap = createDaemonMachineBootstrapRuntime({ api, credentials, controlPort: 43129, requesterServerId: 'session-home',
    resolveCurrentServerIdentityId: () => homeServerIdentityId,
    agentIsolation, runtimeId: 'workflow-project', publicReleaseChannel: 'dev', startupSource: 'manual', serviceLabel: undefined,
    transferRuntimeStatePublisher: null, spawnSessionForInternalResume: async () => { throw new Error('Unexpected Session'); },
    spawnSession: async () => { throw new Error('Unexpected Session'); }, stopSession: async () => true,
    awaitAgentSessionOpen: async () => { throw new Error('Unexpected Session'); }, isSessionAlreadyRunning: async () => false,
    loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown() {},
    directPeerServerLifecycle: null, directTransferRegistryHost: {} as never, daemonServerWorkScheduler: {} as never,
    setDaemonServerWorkOnline() {}, onMachineConnectionOnline: async () => {}, reconcileConnectedServicesProjection: async () => {},
    isShuttingDown: () => false,
    async createWorkflowRunCoordinatorForMachine(input) {
      coordinatorOpened = true;
      const authorizationCurrentness = createCredentialedWorkflowAcceptedAuthorizationCurrentness({ credentials, accountId });
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'session-home', serverApiUrl: 'https://session-home.test',
        machineId, machineActionDirectTargetTransport: input.machineActionDirectTargetTransport,
        workflowAcceptedAuthorizationCurrentness: authorizationCurrentness });
      // The Run's captured admission travels with its Actions, as the daemon's own coordinator hands it on.
      let requesterContext: Awaited<ReturnType<NonNullable<typeof input.resolveActionRequesterContext>>> = null;
      const context = () => ({ ...requesterContext,
        ...(requesterContext?.machineAdmission ? { admittedHostWorkflowRequester: requesterContext.machineAdmission } : {}), ...buildWorkflowActionContext({ runId, authorization: accepted.snapshot.authorization, workspace: { machineId } },
        input.requesterWorkAttributionV1), sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller: { kind: 'originless' as const, runId, runDepth: accepted.snapshot.workDepth },
          baseline: { machineId, directory: h.cwd }, ledSubtreeSessionIds: [], roles: {},
          callerPermissionCeiling: accepted.snapshot.authorization.admittedPermissionCeiling, workDepthLimit: 4 } });
      const coordinate = createProductionWorkflowRunCoordinator({ token, accountId, machineId,
        storage: storageClient ? { ...storage, execute: storageClient.execute } : storage,
        resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
        resolveControllerContext: async () => context(), isAcceptedAuthorizationCurrent: authorizationCurrentness,
        onCommittedTransition: scenario === 'follow-up' ? ({ run }) => {
          expect(run.state).toBe('skipped');
          followUpRead = () => input.machineActionDirectTargetTransport!.invoke(ACTION_OPERATION_RPC_METHODS_V2.get,
            ActionOperationGetV2RequestSchema.parse({ operationId: 'workflow-follow-up-probe' }));
          followUpResult = finishFollowUp.promise.then(followUpRead);
          return { followUps: followUpResult.then(() => {}) };
        } : input.onCommittedTransition,
        workspaceScm: { realizeWorktree: async () => { throw new Error('Unexpected worktree'); },
          inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
        execution: { credentials, serverId: 'session-home', machineAdmissionTransport: input.machineAdmissionTransport,
          resolveExistingSessionConversation: async () => null, detachedRun: { actionExecutor: executor, buildActionContext: context } } });
      return async claim => { try {
        requesterContext = await input.resolveActionRequesterContext?.() ?? null;
        if (scenario === 'renewal') {
          const readChildOperation = () => input.machineActionDirectTargetTransport!.invoke(ACTION_OPERATION_RPC_METHODS_V2.get,
            { operationId: 'workflow-renewal-probe' });
          expect(await readChildOperation()).toMatchObject({ kind: 'not_found' });
          const installed = await h.machine.resolveProjectFiniteRuntime({ signal: h.signal, requesterSessionBootstrap: h.f.bootstrap });
          expect(installed).not.toBeNull();
          // Renewing this Account's sign-in must not retire the admitted Run's next child.
          await writeStoredCredentialsForServerId('session-home', { ...credentials, token: `${credentials.token}-renewed` });
          expect(await readChildOperation()).toMatchObject({ kind: 'not_found' });
          expect(await installed!.isCurrent!()).toBe(true);
          worker?.stop();
          expect(await readChildOperation()).toMatchObject({ ok: false, errorCode: 'project_requester_credentials_unavailable' });
          result = { state: 'succeeded' };
          return { state: 'succeeded' as const };
        }
        const pending = coordinate(claim); coordinating = pending; const completed = await pending; result = completed; return completed; }
        catch (error) { failure = error; throw error; } };
    } });
  await bootstrap.createConnectedApiMachine({ id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' });
  const worker = await bootstrap.startAutomationWorkerForMachine(machineId);
  onTestFinished(() => worker?.stop());
  // As the first Machine connection does; until then the worker is paused.
  await worker?.resume();
  worker?.handleServerUpdate({ id: 'workflow-project-wake', seq: 1, createdAt: Date.now(), body: {
    t: 'automation-run-updated', runId, automationId: 'automation-project', state: 'queued', attempt: 0, scheduledAt: Date.now(), startedAt: null,
    finishedAt: null, updatedAt: Date.now(), machineId: null, targetMachineId: machineId } });
  if (scenario === 'follow-up') {
    try {
      await vi.waitFor(async () => {
        if (failure) throw failure;
        expect(result).toMatchObject({ state: 'skipped', followUps: expect.any(Promise) });
        expect((await worker!.liveWorkProducer.read()).items).toContainEqual(expect.objectContaining({
          category: 'workflow_run', ownerRef: runId, state: 'active',
        }));
      });
      finishFollowUp.resolve();
      expect(ActionOperationGetV1ResponseSchema.parse(await followUpResult)).toEqual({ kind: 'not_found' });
      await vi.waitFor(async () => {
        expect((await worker!.liveWorkProducer.read()).items).toEqual([]);
        expect(await followUpRead!()).toMatchObject({
          ok: false, errorCode: 'project_requester_credentials_unavailable',
        });
      });
    } finally { finishFollowUp.resolve(); }
  } else if (scenario === 'renewal') {
    await vi.waitFor(() => {
      expect(claimed).toBe(true);
      expect(failure).toBeUndefined();
      expect(result).toEqual({ state: 'succeeded' });
    }, { timeout: 30_000 });
  } else if (accountId === 'requester') {
    await vi.waitFor(() => {
      expect(claimed).toBe(true);
      expect(projectRequester, JSON.stringify({ result, failure, calls })).toBe('requester');
      expect(h.nativeEffects()).toBeGreaterThan(0);
      if (scenario === 'external') return readFile(receipt, 'utf8').then(content => {
        expect(JSON.parse(content)).toEqual({ native: 'active', cwd: h.cwd });
      });
    }, { timeout: 30_000 });
  }
  if (accountId === 'foreign') {
    // The Home names another person for this sign-in, so the claim is refused before a coordinator opens.
    await vi.waitFor(() => { expect(claimed).toBe(true); expect(identityReads).toBeGreaterThan(0); }, { timeout: 30_000 });
    // Unstopped, so the claim ended by that refusal and not by a cancel.
    await vi.waitFor(async () => expect((await worker!.liveWorkProducer.read()).items).toEqual([]), { timeout: 30_000 });
    expect(coordinatorOpened).toBe(false);
    expect(projectRequester).toBeUndefined();
    expect(h.nativeEffects()).toBe(0);
    expect(calls.some(call => call.method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(false);
  }
  if (configuredAcp) {
    await vi.waitFor(() => expect(result ?? failure, JSON.stringify(calls)).toBeDefined(), { timeout: 30_000 });
    await coordinating;
    expect(JSON.parse(await readFile(receipt, 'utf8'))).toEqual({ native: 'active', cwd: h.cwd });
    expect(storage.rows().some(row => row.index.lifecycle === (scenario === 'acp' ? 'completed' : 'failed'))).toBe(true);
    for (const [startedRunId, started] of startedRuns) {
      // The Run answers "failed" before its Agent has closed; its turn ends with that close.
      const observed = await vi.waitFor(async () => {
        const read = ExecutionRunGetResponseSchema.parse(await machine.invokeLocalMachineAction(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
          { runId: startedRunId, includeStructured: true }, started));
        expect(read.run.turnInFlight).not.toBe(true);
        return read;
      }, { timeout: 30_000 });
      const nativePrompts = await readFile(inputsReceipt, 'utf8').catch(() => 'unavailable');
      expect(observed.run.inputTurns?.current).toBeUndefined();
      expect(observed.run.inputTurns?.last?.state, JSON.stringify({ observed, nativePrompts })).toBe(scenario === 'acp' ? 'completed' : 'failed');
      if (scenario === 'acp') expect(observed.run.inputTurns?.last?.state).toBe('completed');
      else {
        expect(observed.run.status).toBe('failed');
        expect(observed.run.error?.code).toBe('acp_configuration_update_failed');
        expect(observed.run.error?.message).toContain('reasoning_effort');
      }
    }
    if (scenario === 'acp') {
      expect(result).toMatchObject({ state: 'succeeded' });
      const prompts = (await readFile(inputsReceipt, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string);
      expect(prompts).toEqual([expect.stringContaining('FX44_FIRST'), expect.stringContaining('FX44_PRODUCE'),
        expect.stringContaining('FX44_CONSUME')]);
      expect(prompts[2]).toContain('FX44_NAMED_VALUE');
      expect((await readFile(inputsReceipt + '.conversations', 'utf8')).trim().split('\n')).toEqual(['opened']);
      expect((await readFile(inputsReceipt + '.modes', 'utf8')).trim().split('\n').map(line => JSON.parse(line)))
        .toEqual(['fixture-read-only', 'fixture-read-only', 'fixture-read-only']);
      const progress = storage.rows().map(row => {
        const index = row.index;
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress',
          accountId, runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
          memberOrdinal: index.memberOrdinal, attempt: index.attempt }, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
        if (opened.kind !== 'available') throw new Error('Workflow progress unavailable');
        return { lifecycle: index.lifecycle, ...WorkflowProgressEnvelopeV1Schema.parse(opened.content) };
      });
      expect(progress.find(row => row.invocationPath.blockId === 'first')).toMatchObject({ lifecycle: 'completed', result: 'CONFIGURED JUDGE DONE' });
      expect(progress.find(row => row.invocationPath.blockId === 'producer')).toMatchObject({ lifecycle: 'completed', result: { name: 'FX44_NAMED_VALUE' } });
      expect(progress.find(row => row.invocationPath.blockId === 'consumer')).toMatchObject({ lifecycle: 'completed', result: 'FX44_CONSUMED' });
      const fixturePid = Number(await readFile(inputsReceipt + '.pid', 'utf8'));
      expect(fixturePid).toBeGreaterThan(1);
      await vi.waitFor(() => {
        expect(() => process.kill(fixturePid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      }, { timeout: 2_000 });
    }
  }
  await stopStartedRuns();
  worker?.stop();
  await coordinating?.catch(() => undefined);
}, 120_000);

it.each(['direct', 'held', 'refused', 'shared', 'full token', 'limited token', 'CI token'] as const)('hands a settled red suite to the real repair start before disposing the claimed requester (%s)', async scenario => {
  const { randomUUID } = await import('node:crypto');
  const { deriveServerIdFromUrl } = await import('@/server/serverId');
  const { logger } = await import('@/ui/logger');
  const { readInstallationIdentityIfExistsSync } = await import('@/daemon/identity/store');
  const config = await import('@/configuration');
  const { createProductionDaemonWorkflowRuntime } = await import('@/daemon/workflows/daemonRuntime');
  const { artifactReadResponse } = await import('@/testkit/http/artifactHome');
  const { retainWorkflowRequesterCredentials } = await import('@/daemon/workflows/requesterCustody');
  const { keepRunFollowUpContent, takeRunFollowUpContent } = await import('@/daemon/workflows/runFollowUpContent');
  const { createTokenStartRoot, openTokenStart } = await import('@/daemon/workflows/runFollowUpContent.testkit');
  const { readWorkflowLocatorRepairSearchStepV1, workflowLocatorRepairSearchRunIdV1 } =
    await import('@happier-dev/protocol/workflows/workflowLocatorRepairV1');
  const { BrowserAutomationActionRequestV1Schema } = await import('@happier-dev/protocol/browser/automation/v1');
  const { ActionIdSchema, getActionSpec, openWorkflowAcceptedSnapshotStoredEnvelopeV1 } = await import('@happier-dev/protocol');
  const { setActionApprovalOverride, normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
  const { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
  const accountId = 'repair-requester';
  const fromPullRequest = scenario === 'held' || scenario === 'refused' || scenario === 'shared';
  const byToken = scenario === 'full token' || scenario === 'limited token' || scenario === 'CI token';
  const custodianAccountId = scenario !== 'shared' && (fromPullRequest || byToken) ? accountId : 'repair-custodian';
  const signIn = (id: string) => ({
    token: `e30.${Buffer.from(JSON.stringify({ sub: id,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
    encryption: null,
  });
  const credentials = signIn(accountId);
  const installed = signIn(custodianAccountId);
  const homeServerIdentityId = 'srv_qa-home';
  const serverUrl = 'https://session-home.test';
  const serverId = deriveServerIdFromUrl(serverUrl);
  vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', serverUrl);
  vi.stubEnv('HAPPIER_LOCAL_SERVER_URL', serverUrl);
  const h = await createInstalledProjectAgentLaunchFixture({
    serverId, serverUrl, accountActionCredentials: installed, additionalAccountCredentials: [installed, credentials], homeServerIdentityId,
    machineAccess: { custodianAccountId, role: 'manage' }, machineRpcMethods: [RPC_METHODS.CAPABILITIES_DETECT],
    homeFeatures: FeaturesResponseSchema.parse({
      features: { automations: { enabled: true }, workflows: { enabled: true }, browser: { enabled: true } },
      capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeServerIdentityId } },
    }),
    accountSettings: { actionsSettingsV1: setActionApprovalOverride({
      settings: normalizeActionsSettingsV1({}), actionId: 'browser.automation.click', surface: scenario === 'full token' ? 'api' : 'agent', approvalRequired: false,
    }) },
  });
  config.reloadConfiguration();
  const bin = join(h.f.directory, 'bin');
  await mkdir(bin);
  const command = process.platform === 'win32' ? 'kilo.exe' : 'kilo';
  await copyFile(process.execPath, join(bin, command));
  if (process.platform !== 'win32') await chmod(join(bin, command), 0o755);
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
  vi.stubEnv('HAPPIER_KILO_PATH', join(bin, command));
  retireWithCase(await createAdmittedPluginRuntimeFixture({ happyHomeDir: h.f.directory,
    controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.kilo', 'happier.scm.git'] } }));
  expect(config.configuration.activeServerId).toBe(serverId);
  expect(config.configuration.apiServerUrl).toBe(serverUrl);
  const machineId = 'machine';
  const machineAdmission = { actorAccountId: accountId, custodianAccountId, machineId,
    installationId: h.f.installation.installationId, role: 'manage' as const, encryptionMode: 'plain' as const };
  const runId = randomUUID();
  const definitionId = randomUUID();
  const searchRunId = workflowLocatorRepairSearchRunIdV1(runId);
  const github = fromPullRequest ? await createWorkflowPullRequestPublicationTestkit(accountId, machineId, custodianAccountId) : undefined;
  const terminalResponse = Promise.withResolvers<void>();
  let terminalAttempts = 0;
  let pullRequest: ReturnType<typeof buildWorkflowPullRequestAutomationFixture> | undefined;
  if (github) {
    onTestFinished(github.dispose);
    onTestFinished(() => terminalResponse.resolve());
    // Use real Git at the SCM plugin boundary. The daemon still chooses, pins, and verifies the checkout.
    const git = createGitWorkflowWorkspaceTestDependencies();
    const realizeCheckout = workspaceCheckout.realizeWorkspaceCheckoutWithScmWorkspaceSource;
    vi.spyOn(workspaceCheckout, 'realizeWorkspaceCheckoutWithScmWorkspaceSource').mockImplementation(input =>
      git.runWithRuntime(() => realizeCheckout({ ...input, registry: git.registry })));
    const inspectLocation = workspaceLocation.inspectWorkspaceLocationWithScmWorkspace;
    vi.spyOn(workspaceLocation, 'inspectWorkspaceLocationWithScmWorkspace').mockImplementation(input =>
      git.runWithRuntime(() => inspectLocation({ ...input, registry: git.registry })));
    runGit(h.cwd, ['init']);
    runGit(h.cwd, ['-c', 'user.name=Workflow Test', '-c', 'user.email=workflow@example.test', 'commit', '--allow-empty', '-m', 'Suite head']);
    const headSha = runGit(h.cwd, ['rev-parse', 'HEAD']);
    github.provider.setHead(headSha);
    github.provider.observeTerminal(() => {
      terminalAttempts++;
    });
    if (scenario === 'held') github.provider.holdTerminal(terminalResponse.promise);
    if (scenario === 'refused') github.provider.refuseTerminal();
    pullRequest = buildWorkflowPullRequestAutomationFixture({ runId, headSha, definitionId, accountId, directory: h.cwd });
    // Supply the plugin execution boundary after the real Account placement owner has selected it.
    const resolveRegistry = pluginRuntime.resolveExecutablePluginRuntimeRegistry;
    vi.spyOn(pluginRuntime, 'resolveExecutablePluginRuntimeRegistry').mockImplementation(input =>
      input?.accountExecution?.credentials.token === credentials.token
        ? Promise.resolve({ ...github.accountRegistry, dispose: async () => {} })
        : resolveRegistry(input));
  }
  const currentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const savedBy = { kind: 'person' as const, accountId };
  const click = (id: string) => ({
    kind: 'action' as const, id, actionId: 'browser.automation.click',
    input: Object.fromEntries(Object.entries({
      v: 1, automationRequestId: id, browserSessionId: 'repair-browser', viewId: 'suite',
      navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'suite-agent' },
      actionKind: 'click', timeoutMs: 1000, payload: { locator: { kind: 'css', selector: '#save' } },
    }).map(([key, value]) => [key, { kind: 'literal' as const, value }])),
  });
  const childBlocks = [
    [randomUUID(), [click('first-miss')]],
    [randomUUID(), [click('second-miss')]],
    [randomUUID(), [click('independent-failure')]],
  ] as const;
  const children = new Map(childBlocks.map(([id, blocks]) => [id,
    WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', defaults: { permissionMode: 'yolo' }, blocks })] as const));
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1, purpose: 'suite',
    ...(pullRequest ? { pullRequests: { status: true, ...(scenario === 'shared' ? {} : { comment: 'off' as const }) } } : {}),
    defaults: { permissionMode: 'yolo', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.kilo', localId: 'kilo' } } },
    blocks: [...children.keys()].map((workflowRef, i) => ({
      kind: 'workflow', id: `test-${i}`, workflowRef, input: {}, onFailure: { then: 'continue' },
    })),
  });
  // The search runs with the Run's own token root, so its requests are signed for that root and carry no sign-in.
  const { API_TOKEN_FULL_GRANT_V1, ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol');
  const { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } =
    await import('@happier-dev/protocol/actions/externalActionHttpTransportV1');
  const ciActions = ['workflow.run.start', 'workflow.run.wait', 'workflow.run.get', 'workflow.run.invocations.list',
    'browser.view.open', 'browser.automation.check', 'browser.automation.click'];
  const searchActions = ['workflow.run.locator_repair.search', 'workflow.definition.get', 'session.spawn_new'];
  const credentialId = randomUUID();
  const tokenRoot = byToken ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-token-run-root', binding: {
    serverIdentityId: homeServerIdentityId, accountId, principalId: accountId, credentialId, custodianAccountId, machineId,
    grant: scenario === 'full token' ? API_TOKEN_FULL_GRANT_V1 : { ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: scenario === 'limited token' ? [...ciActions, ...searchActions] : ciActions } },
    installationId: h.f.installation.installationId, actionId: 'workflow.run.start', requestId: 'suite-start',
    requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId }, admittedMachineRole: 'manage' } }) : undefined;
  const expectRequester = (headers: Readonly<Record<string, unknown>> | undefined) => {
    const effect = headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
    if (!tokenRoot || effect === undefined) return expect(headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    expect(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(tokenRoot.token);
    // The two effects Home admits for this root: apps/server workflowReviewStepPurpose.sqlite.integration.spec.ts.
    expect(['workflow.run.locator_repair.search', 'workflow.run.start']).toContain(effect);
  };
  const accepted = pullRequest ? undefined : await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
    source: { kind: 'saved', definitionId, revision, savedBy }, inputs: {}, machineId,
    executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId, directory: h.cwd, checkoutRootPath: h.cwd } },
    authorization: tokenRoot ? { principal: { kind: 'api', accountId, principalId: accountId, credentialId },
      externalActionExecutionAuthorization: tokenRoot } : { principal: { kind: 'host' } },
    origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'suite-start', requester: { serverId, accountId } } },
  }, admission: { kind: 'user' }, effects: {
    resolveTargetAvailability: async () => true,
    readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    readWorkflowDefinition: async ref => {
      const child = ref.kind === 'artifact' ? children.get(ref.artifactId) : undefined;
      return child && ref.kind === 'artifact' ? { sourceKey: ref.artifactId, definition: child } : null;
    },
  } });
  if (accepted && !accepted.ok) throw new Error(JSON.stringify(accepted.error));
  const envelope = accepted ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot })) : undefined;
  const red = createWorkflowRunStorageTestkit({ runId, machineId,
    origin: pullRequest ? { kind: 'automation', automationId: pullRequest.automationId, cause: pullRequest.cause } : { kind: 'direct' },
    state: 'claimed', acceptedEnvelope: envelope, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }) });
  const search = createWorkflowRunStorageTestkit({ runId: searchRunId, machineId, origin: { kind: 'direct' },
    keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId: searchRunId, accountId }) });
  let searchAdmission: string | undefined;
  const readingRepairOccurrences = Promise.withResolvers<void>();
  const enteringSearch = Promise.withResolvers<void>();
  const finishAdmission = Promise.withResolvers<void>();
  onTestFinished(() => finishAdmission.resolve());
  const storedArtifacts = new Map<string, { id: string } & Record<string, unknown>>();
  const reads: string[] = [];
  const writes: string[] = [];
  const storageOperations: string[] = [];
  type CoordinationResult = Awaited<ReturnType<ReturnType<
    ReturnType<typeof createProductionDaemonWorkflowRuntime>['createCoordinatorForMachine']
  >>>;
  const coordination = Promise.withResolvers<unknown>();
  let repairFailure: unknown;
  const warnings = vi.spyOn(logger, 'warnLocalFile');
  warnings.mockImplementation((message, details) => {
    if (message === '[WORKFLOW] Automatic locator repair unavailable') repairFailure = details;
  });
  const workerWarnings = vi.spyOn(logger, 'warn');
  const workflowDiagnostics = vi.spyOn(logger, 'infoFile');
  const fetchHome = globalThis.fetch;
  vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], options?: RequestInit) => {
    reads.push('fetch ' + new URL(String(url)).pathname);
    return fetchHome(url, options);
  });
  onTestFailed(() => console.error({ publication: github?.invocations, terminalAttempts, reads, writes, storageOperations, requesterRetained: Boolean(readRequester?.()), red: red.operations(), search: search.operations(),
    diagnostics: workflowDiagnostics.mock.calls.flatMap(([value]) => {
      try {
        const { operation, errorCode, errorClass } = JSON.parse(value);
        return operation?.startsWith('workflow.') ? [{ operation, errorCode, errorClass }] : [];
      } catch { return []; }
    }),
    warnings: [...warnings.mock.calls, ...workerWarnings.mock.calls].filter(([message]) => message.includes('WORKFLOW') || message.includes('AUTOMATION')) }));
  const basePost = vi.mocked(axios.post).getMockImplementation()!;
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    const authorization = options?.headers?.Authorization;
    writes.push(path + (authorization === `Bearer ${credentials.token}` ? ' requester' : ' other'));
    if (path === '/v1/artifacts/read') {
      expect(authorization).toBe(`Bearer ${credentials.token}`);
      return artifactReadResponse(body, id => storedArtifacts.get(id) ?? null);
    }
    if (path.endsWith('/requester-custody-unavailable')) {
      coordination.resolve({ state: 'requester_custody_unavailable' });
      return { status: 200, data: { ok: true } };
    }
    if (path === '/v1/artifacts') {
      const artifact = { ...body, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, bodyWrittenBy: accountId };
      storedArtifacts.set(artifact.id, artifact);
      return { status: 200, data: artifact };
    }
    if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      expectRequester(options?.headers);
      const operation = WorkflowRunStorageHttpOperationSchema.parse(JSON.parse(JSON.stringify(body)));
      const id = operation.operation === 'list' ? operation.request.runId : 'runId' in operation ? operation.runId : undefined;
      storageOperations.push(`${operation.operation} (${id === searchRunId ? 'search' : id === runId ? 'red' : 'unspecified'})`);
      const store = id === searchRunId ? search : red;
      if (scenario === 'held' && id === runId && red.run().state === 'failed' && operation.operation === 'invocations.list'
        && Array.isArray(operation.lifecycles) && operation.lifecycles.length === 1 && operation.lifecycles[0] === 'failed') {
        readingRepairOccurrences.resolve();
      }
      if (store === search && operation.operation === 'admit') {
        searchAdmission = authorization ?? options?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        enteringSearch.resolve();
        await finishAdmission.promise;
      }
      return { status: 200, data: await store.execute(operation) };
    }
    if (path.endsWith('/runs/claim')) {
      expect(AutomationV3WorkerClaimRequestSchema.parse(body).machineId).toBe(machineId);
      const requested = authorization === `Bearer ${credentials.token}` && !claimed;
      if (requested) claimed = true;
      const common = { id: runId, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: 0,
        recipeKind: 'workflow-v2', triggerRetired: false, machineAdmission };
      return { data: AutomationV3WorkerClaimResponseSchema.parse(requested ? {
        run: pullRequest ? { ...common, automationId: pullRequest.automationId, triggerId: pullRequest.triggerId,
          cause: pullRequest.cause, causeWorkDepth: pullRequest.causeWorkDepth,
          executionInputEnvelope: pullRequest.definitionEnvelope, automationEvidenceEnvelope: pullRequest.automationEvidenceEnvelope,
          triggerDefinitionEnvelope: pullRequest.triggerDefinitionEnvelope,
        } : { ...common, automationId: null, triggerId: null, origin: { kind: 'direct' }, workflowAcceptedSnapshotEnvelope: envelope },
        automation: pullRequest ? { id: pullRequest.automationId, name: 'Pull request suite', enabled: true,
          workflowDefinitionId: definitionId, scopeSessionId: pullRequest.scopeSessionId } : null,
        accountCurrentness: currentness,
      } : { run: null, automation: null, accountCurrentness: null }) };
    }
    if (path.endsWith('/heartbeat')) return { data: AutomationV3WorkerHeartbeatResponseSchema.parse({ ok: true, leaseExpiresAt: Date.now() + 120_000 }) };
    if (path.endsWith('/fail')) {
      coordination.resolve(body);
      return { data: { ok: true } };
    }
    return await basePost(url, body, options);
  });
  let claimed = false;
  const baseGet = vi.mocked(axios.get).getMockImplementation()!;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    reads.push(path + (options?.headers?.Authorization === `Bearer ${credentials.token}` ? ' requester' : ' other'));
    if (path.endsWith('/worker/assignments')) return { status: 200, data: { assignments: [],
      settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } } };
    if (path.endsWith('/worker/run-lifecycle')) return { status: 200, data: { sources: [] } };
    const artifact = /^\/v1\/artifacts\/([^/]+)(\/access\/recipients)?$/.exec(path);
    if (artifact && storedArtifacts.has(artifact[1]!)) {
      expect(options?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      return { status: 200, data: artifact[2] ? {
        artifactId: artifact[1], ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
      } : storedArtifacts.get(artifact[1]!) };
    }
    return await baseGet(url, options);
  });
  const artifacts = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
  for (const [id, authored] of [[definitionId, definition] as const, ...children]) {
    await artifacts.create({ artifactId: id, header: { kind: 'workflow-definition.v1', definitionId: id,
      revision, metadata: { title: id } }, savedBy, body: JSON.stringify({ kind: 'workflow-definition.v1', definition: authored }) });
  }
  const api = await ApiClient.create(installed);
  vi.spyOn(api, 'machineSyncClient').mockReturnValue(h.machine);
  homeRelay.detect = request => h.machine.invokeLocalMachineAction(RPC_METHODS.CAPABILITIES_DETECT, request, {
    signal: h.signal, rpcContext: { callerAuthority: 'account_automation', signal: h.signal,
      machineAdmission, verifyMachineAdmissionCurrent: async () => true },
  });
  onTestFinished(() => { homeRelay.detect = null; });
  vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
  vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
  let readRequester: (() => unknown) | undefined;
  let coordinateAgain: (() => Promise<CoordinationResult>) | undefined;
  let claimedContent: ReturnType<typeof takeRunFollowUpContent>;
  // What a start left for this Run belongs to its claim until the search has been asked for.
  const startedElsewhere = await openTokenStart();
  keepRunFollowUpContent(machineId, { runId, authorization: startedElsewhere.authorization, accepted: { machineId, definition } });
  startedElsewhere.endRequest();
  const claimKeepsContent = async () => {
    const opened = await claimedContent?.open(runId, createTokenStartRoot());
    opened?.dispose();
    return Boolean(opened);
  };
  const agentIsolation = { read: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }) };
  const bootstrap = createDaemonMachineBootstrapRuntime({ api, credentials: installed, controlPort: 43129, requesterServerId: serverId,
    resolveCurrentServerIdentityId: () => homeServerIdentityId, agentIsolation, runtimeId: 'workflow-repair',
    publicReleaseChannel: 'dev', startupSource: 'manual', serviceLabel: undefined,
    transferRuntimeStatePublisher: null, spawnSessionForInternalResume: async () => { throw new Error('Unexpected Session'); },
    spawnSession: async () => { throw new Error('Unexpected Session'); }, stopSession: async () => true,
    awaitAgentSessionOpen: async () => { throw new Error('Unexpected Session'); }, isSessionAlreadyRunning: async () => false,
    loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown() {},
    directPeerServerLifecycle: null, directTransferRegistryHost: {} as never, daemonServerWorkScheduler: {} as never,
    setDaemonServerWorkOnline() {}, onMachineConnectionOnline: async () => {}, reconcileConnectedServicesProjection: async () => {},
    isShuttingDown: () => false,
    async createWorkflowRunCoordinatorForMachine(input) {
      expect(input.runCredentials.credentials.token).toBe(credentials.token);
      expect(input.requesterWorkAttributionV1?.accountId).toBe(accountId);
      readRequester = () => input.savedSecretOperationContext?.readSnapshot();
      claimedContent = input.followUpContent;
      const runtime = createProductionDaemonWorkflowRuntime({ credentials: input.runCredentials.credentials, accountId, serverId });
      const coordinate = runtime.createCoordinatorForMachine({ ...input, serverIdentityId: homeServerIdentityId,
        browserRuntimeActionExecute: async ({ input }) => {
          const request = BrowserAutomationActionRequestV1Schema.parse(input);
          const id = request.automationRequestId;
          return { v: 1, automationRequestId: id, status: 'failed' as const,
            errorCode: id === 'independent-failure' ? 'policy_denied' as const : 'selector_not_found' as const, durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
          navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0 };
        },
      });
      return async claim => {
        coordinateAgain = () => coordinate({
          ...claim, expectedRevision: red.run().revision, acceptedEnvelope: red.acceptedEnvelope() ?? undefined,
        });
        try {
          const result = await coordinate(claim);
          coordination.resolve(result);
          return result;
        } catch (error) {
          coordination.reject(error);
          throw error;
        }
      };
    } });
  await bootstrap.createConnectedApiMachine({ id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' });
  const worker = await bootstrap.startAutomationWorkerForMachine(machineId);
  onTestFinished(() => worker?.stop());
  if (!worker) throw new Error('Automation worker unavailable');
  expect(readInstallationIdentityIfExistsSync()?.installationId).toBe(h.f.installation.installationId);
  expect(config.configuration.activeServerId).toBe(serverId);
  await worker.resume();
  // A trigger keeps its person's sign-in on somebody else's computer under its own id.
  const requesterScopeId = scenario === 'shared' && pullRequest ? pullRequest.triggerId : runId;
  const binding = { happyHomeDir: config.configuration.happyHomeDir, scopeId: requesterScopeId,
    serverId, machineId, installationId: h.f.installation.installationId, homeServerIdentityId };
  await retainWorkflowRequesterCredentials({ ...binding, credentials,
    attribution: { serverId: binding.serverId, accountId, machineId, installationId: binding.installationId }, machineAdmission,
  });
  worker.handleServerUpdate({ id: 'workflow-repair-wake', seq: 1, createdAt: Date.now(), body: {
    t: 'automation-run-updated', runId, automationId: pullRequest?.automationId ?? null, state: 'queued', attempt: 0, scheduledAt: Date.now(), startedAt: null,
    finishedAt: null, updatedAt: Date.now(), machineId: null, targetMachineId: machineId, requesterScope: { kind: 'workflow_trigger', id: requesterScopeId },
  } });
  let result: unknown;
  void coordination.promise.then(outcome => { result = outcome; }, error => { result = error; });
  await vi.waitFor(() => expect(result).toMatchObject({ state: 'failed', reason: 'workflow_tests_failed' }), { timeout: 5000 });
  expect(red.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
  const expected = red.rows().flatMap(({ index, contentEnvelope }) => {
    if (index.lifecycle !== 'failed') return [];
    const progress = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
      v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
      parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt,
    }, envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope) });
    if (progress.kind !== 'available') throw new Error('Workflow progress unavailable');
    if (!['first-miss', 'second-miss'].includes(progress.content.invocationPath.blockId)) return [];
    expect(progress.content.reason?.code, progress.content.invocationPath.blockId).toBe('selector_not_found');
    return [index.id];
  });
  expect(expected).toHaveLength(2);
  if (scenario === 'limited token' || scenario === 'CI token') {
    // A limited token may not start an Agent with steps of its own, whatever Actions it names, and the search is one.
    await vi.waitFor(() => expect(repairFailure).toMatchObject({
      code: scenario === 'CI token' ? 'credential_scope_denied' : 'run_access_denied' }), { timeout: 5000 });
    expect(search.operations()).not.toContain('admit');
    expect(search.acceptedEnvelope()).toBeNull();
    expect(storageOperations.includes('get (search)')).toBe(scenario === 'limited token');
    expect(red.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
    expect(await coordinateAgain?.()).toMatchObject({ state: 'failed', reason: 'workflow_tests_failed' });
    return;
  }
  if (github) {
    await vi.waitFor(() => expect(terminalAttempts, JSON.stringify(warnings.mock.calls)).toBe(1), { timeout: 5000 });
    if (scenario === 'held') {
      // Observe the first storage read made by the repair as well as the admission it leads to.
      const first = await Promise.race([
        readingRepairOccurrences.promise.then(() => 'repair read started'),
        enteringSearch.promise.then(() => 'search admitted'),
        new Promise<string>(resolve => setTimeout(() => resolve('response still held'), 500)),
      ]);
      expect(first).toBe('response still held');
      expect(searchAdmission).toBeUndefined();
      terminalResponse.resolve();
    }
  }
  await vi.waitFor(() => expect({ admitted: Boolean(searchAdmission) }, JSON.stringify(repairFailure)).toEqual(
    { admitted: true },
  ), { timeout: 5000 });
  expect(searchAdmission).toBe(tokenRoot?.token ?? `Bearer ${credentials.token}`);
  expect(readRequester?.()).toBeTruthy();
  expect(takeRunFollowUpContent(runId)).toBeUndefined();
  expect(await claimKeepsContent()).toBe(true);
  if (scenario === 'refused') {
    expect(red.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
    expect(warnings).toHaveBeenCalledWith('[WORKFLOW] Pull request publication failed', { runId, code: 'github_forbidden' });
  }
  const recovered = await coordinateAgain?.();
  expect(recovered).toMatchObject({ state: 'failed', reason: 'workflow_tests_failed' });
  if (recovered && 'followUps' in recovered) await recovered.followUps;
  if (github) expect(terminalAttempts).toBe(scenario === 'refused' ? 2 : 1);
  if (github && scenario === 'shared') {
    // A Stop waits for the final status, and the computer's owner never lends a connection.
    expect(red.run().hasCleanup).toBe(true);
    expect(github.provider.writes.map(write => write.operation)).toEqual(['status', 'status', 'create']);
    expect(github.asks).toHaveLength(0);
    expect(new Set(github.invocations.map(call => call.accountId))).toEqual(new Set([accountId]));
    expect(new Set(github.provider.stub.materializations.map(value => value.account?.accountId))).toEqual(new Set(['configured-account']));
  }
  finishAdmission.resolve();
  await vi.waitFor(() => {
    expect(search.acceptedEnvelope()).not.toBeNull();
    expect(readRequester?.()).toBeNull();
  });
  await vi.waitFor(async () => expect(await claimKeepsContent()).toBe(false));
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: searchRunId },
    envelope: parseWorkflowStoredContentEnvelopeV1(search.acceptedEnvelope()!),
  });
  if (opened.kind !== 'available') throw new Error('Missing repair search snapshot');
  const marker = readWorkflowLocatorRepairSearchStepV1(opened.content.authoredDefinition)?.marker;
  expect(marker?.runId).toBe(runId);
  expect(marker?.occurrences).toEqual(expect.arrayContaining(expected));
  expect(marker?.occurrences).toHaveLength(2);
  expect(search.operations().filter(operation => operation === 'admit')).toHaveLength(1);
}, 120_000);

it.each(['code', 'session', 'carried-sign-in', 'missing-sign-in', 'shared', 'app', 'full-sign-in', 'full-sign-in-encrypted', 'shared-full-sign-in', 'shared-full-share-sync', 'shared-full-unlisted'] as const)('opens the enrolled Run repository (%s)', async (scenario) => {
  const fullSignIn = scenario === 'full-sign-in' || scenario === 'full-sign-in-encrypted';
  const encryptedShared = scenario === 'shared-full-share-sync' || scenario === 'shared-full-unlisted';
  const sharedFull = scenario === 'shared-full-sign-in' || encryptedShared;
  const shared = scenario === 'shared' || sharedFull;
  let homeKnown = true;
  const mode = scenario === 'full-sign-in-encrypted' ? 'e2ee' : 'plain';
  const { randomBytes, randomUUID } = await import('node:crypto');
  const { writeFile } = await import('node:fs/promises');
  const { readOrCreateInstallationXWingSeed } = await import('@/daemon/identity/store');
  const { computeContentPublicKeyFingerprint } = await import('@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint');
  const { AccountSettingsSchema, AutomationRunCauseSchema, AutomationStoredWorkflowDefinitionV2Schema } = await import('@happier-dev/protocol');
  const { AutomationKeptStartClaimV1Schema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { prepareAutomationKeptStartGrantV1 } = await import('@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1');
  const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
  const { RUN_REPOSITORY, createRunRepositoryAccounts, requesterToken, startRunRepositoryForge } = await import('@/daemon/workflows/runRepository.testkit');
  const { createProductionDaemonWorkflowRuntime } = await import('@/daemon/workflows/daemonRuntime');
  const { createWorkflowAccountRunActionOwner } = await import('@happier-dev/protocol');
  const { isWorkflowActionApprovalInvocationV1 } = await import('@happier-dev/protocol/workflows/workflowRunStorageV1');
  const { WorkflowRunAcceptedContentV1Schema } = await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
  const { deriveServerIdFromUrl } = await import('@/server/serverId');
  const { configuration, reloadConfiguration } = await import('@/configuration');
  const networkFetch = globalThis.fetch;
  const serverUrl = 'https://session-home.test';
  const serverId = deriveServerIdFromUrl(serverUrl);
  const homeId = 'srv_enrolled-workflow-repository';
  const machineId = 'machine';
  const accountId = 'workflow-requester';
  const custodianAccountId = shared ? 'installed-account' : accountId;
  vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', serverUrl);
  vi.stubEnv('HAPPIER_LOCAL_SERVER_URL', serverUrl);
  const h = await createInstalledProjectAgentLaunchFixture({ serverId, serverUrl, homeServerIdentityId: homeId,
    accountActionCredentials: { token: requesterToken(custodianAccountId), encryption: null },
    machineAccess: { custodianAccountId, role: 'manage' } });
  reloadConfiguration();
  const hostSignInsUsed: string[] = [];
  const connectedAccounts = createRunRepositoryAccounts(['owner-default'], hostSignInsUsed);
  retireWithCase(await createAdmittedPluginRuntimeFixture({ happyHomeDir: h.f.directory,
    controller: pluginReloadController, runtimeOptions: { pluginIds: [...RUN_REPOSITORY.pluginIds, 'happier.agent.kilo'], connectedAccounts } }));
  vi.stubEnv('HAPPIER_KILO_PATH', process.execPath);
  const carriedToken = 'github_pat_fixture';
  const carriedAccount = { service: RUN_REPOSITORY.service, accountId: 'run-brought' };
  const forge = await startRunRepositoryForge(scenario === 'carried-sign-in' ? carriedToken
    : scenario === 'missing-sign-in' ? 'private-token' : undefined, networkFetch);
  // Git's fixture has binary.bin only on the selected branch. The computer's
  // home has its own marker, so neither home nor the default branch qualifies.
  vi.stubEnv('HOME', h.cwd);
  await writeFile(join(h.cwd, 'sentinel.txt'), 'computer home');
  const branchOnly = 'binary.bin';
  const { installationId } = h.f.installation;
  // Only a computer added as Restricted takes its own person's kept start; with their full sign-in it starts their work with that sign-in.
  const { default: nacl } = await import('tweetnacl');
  const ownerKeys = encryptedShared ? nacl.box.keyPair() : null;
  const ownerEncryption = ownerKeys ? { type: 'dataKey' as const, publicKey: ownerKeys.publicKey,
    machineKey: ownerKeys.secretKey, contentRoot: nacl.randomBytes(32) } : null;
  const installed = fullSignIn || sharedFull ? { token: requesterToken(custodianAccountId), encryption: ownerEncryption }
    : { token: `e30.${Buffer.from(JSON.stringify({ sub: custodianAccountId, sid: 'installed-only',
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      restrictedMachine: { v: 1, homeId, machineId, installationId },
    })).toString('base64url')}.fixture`, encryption: null };
  let connectedMachine = h.machine;
  let readCurrentStatement = scenario === 'shared-full-unlisted';
  let metadataVersion = 0;
  let metadata: Record<string, unknown> = {};
  if (ownerEncryption) {
    const { updateMachineOwnerShareStatementV1 } = await import('@happier-dev/protocol/machines/machineOwnerShareStatementV1');
    const principal = { kind: 'account', accountId: scenario === 'shared-full-unlisted' ? 'another-guest' : accountId } as const;
    expect(await updateMachineOwnerShareStatementV1({
      port: {
        read: async () => ({ status: 'ready', metadata, metadataVersion }),
        compareAndSwap: async (input) => {
          metadata = input.metadata;
          return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
        },
      },
      identity: { homeId, accountId: custodianAccountId, machineId, installationId },
      contentRoot: ownerEncryption.contentRoot, randomBytes: nacl.randomBytes, readHistory: async () => null,
      change: { principal, role: 'use' }, readRemaining: async () => ({ manage: [], use: [principal] }),
    })).toBe('applied');
    const encryptedMachine = new ApiMachineClient(installed.token, {
      id: machineId, encryptionMode: 'e2ee', encryptionVariant: 'dataKey', encryptionKey: nacl.randomBytes(32),
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    });
    onTestFinished(() => encryptedMachine.shutdown());
    connectedMachine = encryptedMachine;
    await writeStoredCredentialsForServerId(configuration.activeServerId, installed);
  }
  const automationId = 'saved-automation';
  const armingGrantId = randomUUID();
  const machineAdmission = { actorAccountId: accountId, custodianAccountId, machineId, installationId, role: shared ? 'use' as const : 'manage' as const,
    encryptionMode: mode } as const;
  const accountCurrentness = mode === 'plain'
    ? { mode, version: 1, contentKeyFingerprint: null } as const
    : { mode, version: 1, contentKeyFingerprint: 'requester-root' } as const;
  const definition = AutomationStoredWorkflowDefinitionV2Schema.parse({
    inlineDefinition: { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.kilo', localId: 'kilo' } } },
      blocks: encryptedShared ? [{ kind: 'code', id: 'check-branch', input: [], code: "return { outcome: 'continue' };" }]
        : scenario === 'session' || scenario === 'carried-sign-in' ? [{
        kind: 'step', id: 'check-branch', input: [], result: { kind: 'text' },
        document: { text: 'Read binary.bin', references: [], attachments: [] },
        execution: { executionTarget: { kind: 'session' } },
      }] : [
      { kind: 'code', id: 'check-branch', input: [], code: `
        const { copyFile } = await import('node:fs/promises');
        await copyFile(${JSON.stringify(branchOnly)}, 'first-step.txt');
        return { outcome: 'continue' };
      ` },
      { kind: 'code', id: 'follow-up', input: [], code: `
        const { copyFile } = await import('node:fs/promises');
        await copyFile('first-step.txt', 'second-step.txt');
        return { outcome: 'continue' };
      ` },
    ] },
    workspace: encryptedShared ? { directory: h.cwd } : { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: 'repository-preset',
      projectFiles: { kind: 'git_clone', source: RUN_REPOSITORY.source, branch: forge.branch, ...(scenario === 'missing-sign-in' ? {
        gitAccount: { service: RUN_REPOSITORY.service, accountId: 'owner-default' },
      } : scenario === 'carried-sign-in' ? { gitAccount: carriedAccount }
        : scenario === 'app' ? { gitHubApp: RUN_REPOSITORY.app } : {}) } } },
    executionTarget: { kind: 'session' },
  });
  const random = (length: number) => new Uint8Array(randomBytes(length));
  const recipient = await createXWingDraft11Recipient(await readOrCreateInstallationXWingSeed(h.f.installation));
  const computer = { homeId, accountId, machineId, installationId };
  const { keptMaterial, stepActionIds } = await prepareAutomationKeptStartGrantV1({
    ...(accountCurrentness.mode === 'plain' ? { mode: accountCurrentness.mode, computer } : {
      mode: accountCurrentness.mode,
      computer: { ...computer, installationXWingPublicKey: Buffer.from(recipient.publicKey).toString('base64url') },
      contentRoot: random(32), randomBytes: random, runKeyCensus: { ownerAccountId: accountId,
        ownerAccountCurrentness: accountCurrentness, ownerWriteRecipient: { kind: 'other' as const, publicKey: Buffer.from(recipient.publicKey).toString('base64'),
          bindingFingerprint: computeContentPublicKeyFingerprint(recipient.publicKey) } },
    }), armingGrantId,
    settings: AccountSettingsSchema.parse({}), keepStartContent: false,
    start: { automationId, templateVersion: 4, content: definition, workflowCopy: { children: {} },
      ...(scenario === 'carried-sign-in' ? { signIns: { defaultsByAgentTargetKey: {}, accounts: [{
        account: carriedAccount, content: { kind: 'connectedService' as const, authenticationModeId: 'fine-grained-pat',
          credentialRevision: 'csr_abcdefghijklmnopqrstuv', payload: { v: 1, values: { token: carriedToken } } },
      }] } } : {}) },
  });
  const cause = AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() });
  const queued = Array.from({ length: scenario === 'code' ? 2 : 1 }, () => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, state: 'claimed',
      origin: { kind: 'automation', automationId, cause } });
    return { runId, storage, completion: Promise.withResolvers<unknown>(), report: Promise.withResolvers<string>(),
      claim: AutomationV3WorkerClaimResponseSchema.parse({
        run: { id: runId, automationId, recipeKind: 'workflow-v2', leaseExpiresAt: Date.now() + 120_000,
          attempt: 1, revision: 0, triggerId: null, triggerRetired: false, cause, causeWorkDepth: 0,
          machineAdmission: { ...machineAdmission, ...(encryptedShared ? { metadataVersion } : {}) }, automationEvidenceEnvelope: null, executionInputEnvelope: JSON.stringify(mode === 'plain' ? { t: 'plain', v: definition } : { t: 'encrypted', c: 'sealed-template' }) },
        automation: { id: automationId, name: 'Repository', enabled: true }, accountCurrentness,
        keptStart: AutomationKeptStartClaimV1Schema.parse({ v: 1, runId, homeId, automationId, templateVersion: 4,
          ...machineAdmission, armingGrantId, tokenEpoch: 0, stepActionIds, keptMaterial }),
      }) };
  });
  const awaiting = sharedFull ? [] : [...queued];
  let claims = 0;
  let storageRequests = 0;
  const failures: string[] = [];
  const coordinatedAttempts: number[] = [];
  const admissionResults = Array.from({ length: 2 }, () => Promise.withResolvers<
    Awaited<ReturnType<typeof connectedMachine.authorizeClaimedRequester>>>());
  if (encryptedShared) {
    const { authorizeClaimedRequester } = await import('@/api/machine/machineRpcAuthorization');
    const { readCliMachineOwnerShareMaterial } = await import('@/api/machine/machineOwnerShareMaterial');
    const stored = await readStoredCredentialsForServerId(configuration.activeServerId);
    const material = readCliMachineOwnerShareMaterial(stored ?? undefined, serverUrl);
    if (!stored || !material) throw new Error('Expected installed Account share custody');
    // The fixture owns the received metadata. Production admission opens the statement using the installed Account's keys.
    const boundary: import('@/api/machine/machineRpcAuthorization').MachineRpcAdmissionBoundary = {
      machineId, resolveInstallationId: () => installationId, resolveHomeServerIdentityId: async () => homeId,
      resolveCustodianAccountId: async () => custodianAccountId,
      verifyMachineAdmission: async () => { throw new Error('Unexpected online admission check'); },
      readOwnerShareCustody: () => ({ installed: stored, read: async () => ({
        ...material,
        metadataVersion: readCurrentStatement ? metadataVersion : 0,
        statement: readCurrentStatement ? metadata.ownerShareStatement : undefined,
      }) }),
    };
    let nextAdmission = 0;
    vi.spyOn(connectedMachine, 'authorizeClaimedRequester').mockImplementation(async (claim, activeAccountId, signal) => {
      const observed = admissionResults[nextAdmission++];
      const result = await authorizeClaimedRequester(claim, activeAccountId, boundary, signal);
      observed?.resolve(result);
      return result;
    });
  }
  let beforeRetry: { storageRequests: number; failures: string[]; coordinatedAttempts: number[]; repositoryRequests: number } | undefined;
  const basePost = vi.mocked(axios.post).getMockImplementation()!;
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/runs/claim')) {
      expect(options?.headers?.Authorization).toBe(`Bearer ${installed.token}`);
      if (scenario === 'shared-full-sign-in') {
        // Right after a reconnect this computer doesn't know its Home yet. The Home gives the same Run out again.
        homeKnown = ++claims !== 1;
        if (claims < 3) return { status: 200, data: queued[0]!.claim };
      }
      if (encryptedShared) {
        ++claims;
        if (claims === 1) return { status: 200, data: queued[0]!.claim };
        if (claims === 2 && scenario === 'shared-full-share-sync') {
          beforeRetry = { storageRequests, failures: [...failures], coordinatedAttempts: [...coordinatedAttempts],
            repositoryRequests: forge.requests.length };
          readCurrentStatement = true;
          const { claim } = queued[0]!;
          return { status: 200, data: { ...claim, run: { ...claim.run, attempt: 2 } } };
        }
      }
      return { status: 200, data: awaiting.shift()?.claim ?? { run: null, automation: null, accountCurrentness: null } };
    }
    if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      ++storageRequests;
      expect(options?.headers?.Authorization).toBe(`Bearer ${installed.token}`);
      const operation = WorkflowRunStorageHttpOperationSchema.parse(JSON.parse(JSON.stringify(body)));
      const pending = 'runId' in operation && queued.find(item => item.runId === operation.runId);
      if (!pending) throw new Error(`Unexpected storage operation ${operation.operation}`);
      return { status: 200, data: await pending.storage.execute(operation) };
    }
    if (path.endsWith('/heartbeat')) return { status: 200, data: { ok: true, leaseExpiresAt: Date.now() + 120_000 } };
    if (path.endsWith('/fail')) {
      expect(options?.headers?.Authorization).toBe(`Bearer ${installed.token}`);
      const pending = queued.find(item => path.endsWith(`/${item.runId}/fail`));
      if (!pending) throw new Error(`Unexpected worker failure path ${path}`);
      const { errorCode } = AutomationV3WorkerFailRequestSchema.parse(body);
      if (!errorCode) throw new Error('Expected a typed worker refusal');
      failures.push(errorCode);
      pending.report.resolve(errorCode);
      return { status: 200, data: { ok: true } };
    }
    return await basePost(url, body, options);
  });
  const baseGet = vi.mocked(axios.get).getMockImplementation()!;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => new URL(String(url)).pathname.endsWith('/worker/assignments')
    ? { status: 200, data: { assignments: [], runLifecycleSources: [], settings: { maxActiveRunsPerMachine: 1 } } } : await baseGet(url, options));
  const api = await ApiClient.create(encryptedShared ? installed : h.installedCredentials!);
  vi.spyOn(api, 'machineSyncClient').mockResolvedValue(connectedMachine);
  const bootstrap = createDaemonMachineBootstrapRuntime({ api, credentials: installed, controlPort: 43129, requesterServerId: serverId,
    resolveCurrentServerIdentityId: () => homeKnown ? homeId : null, runtimeId: 'workflow-repository', publicReleaseChannel: 'dev',
    startupSource: 'manual', serviceLabel: undefined, transferRuntimeStatePublisher: null,
    spawnSessionForInternalResume: async () => { throw new Error('Unexpected Session'); },
    spawnSession: async () => { throw new Error('Unexpected Session'); }, stopSession: async () => true,
    awaitAgentSessionOpen: async () => { throw new Error('Unexpected Session'); }, isSessionAlreadyRunning: async () => false,
    loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown() {},
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    directPeerServerLifecycle: null, directTransferRegistryHost: {} as never, daemonServerWorkScheduler: {} as never,
    setDaemonServerWorkOnline() {}, onMachineConnectionOnline: async () => {}, reconcileConnectedServicesProjection: async () => {},
    isShuttingDown: () => false,
    async createWorkflowRunCoordinatorForMachine(input) {
      const runtime = createProductionDaemonWorkflowRuntime({ credentials: input.runCredentials.credentials, accountId, serverId });
      const coordinate = runtime.createCoordinatorForMachine({ ...input, serverIdentityId: homeId });
      return async claim => {
        coordinatedAttempts.push(claim.attempt);
        const pending = queued.find(item => item.runId === claim.runId);
        if (!pending) throw new Error('Coordinator received a different Run');
        expect(input.requesterWorkAttributionV1?.accountId).toBe(accountId);
        try {
          let result = await coordinate(claim);
          if ((scenario === 'code' || encryptedShared) && result.state === 'waiting_for_review' && accountCurrentness.mode === 'plain') {
            const storage = pending.storage;
            const owner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, storage,
              definitions: { get: async () => { throw new Error('Unexpected definition read'); } },
              resolveEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
              normalizeAbsolutePath: path => path,
              randomBytes: () => { throw new Error('Plain Account needs no key'); },
            });
            // A kept-start claim carries this same accepted snapshot on reentry.
            const { restrictedFirstStart: _firstStart, ...continuation } = claim;
            for (const step of encryptedShared ? ['check-branch'] : ['check-branch', 'follow-up']) {
              if (result.state === 'succeeded') break;
              expect(result.state, JSON.stringify({ step, result, rows: storage.rows().map(({ index }) => index) })).toBe('waiting_for_review');
              const hold = storage.rows().find(row => row.index.lifecycle === 'waiting_for_review'
                && isWorkflowActionApprovalInvocationV1(row.index));
              if (!hold) throw new Error('Missing Code approval');
              const reviewed = await owner.execute({
                actionId: 'workflow.run.invocations.complete_review',
                input: { runId: claim.runId, invocation: { recordId: hold.index.id },
                  expectedContentRevision: hold.index.contentRevision, mode: 'use_result', value: 'allow' },
                context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                  runtimeAccountId: accountId, callerPermissionMode: 'yolo' },
              });
              expect(reviewed).toMatchObject({ disposition: 'completed' });
              result = await coordinate({ ...continuation, acceptedEnvelope: storage.acceptedEnvelope()!,
                expectedRevision: storage.run().revision });
            }
          }
          pending.completion.resolve(result);
          return result;
        } catch (error) {
          pending.completion.reject(error);
          throw error;
        }
      };
    },
  });
  await bootstrap.createConnectedApiMachine({ id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0,
    daemonState: null, daemonStateVersion: 0, dataEncryptionKey: 'plain' });
  const worker = await bootstrap.startAutomationWorkerForMachine(machineId);
  if (!worker) throw new Error('Expected the installed first-start worker');
  onTestFinished(() => worker.stop());
  await (fullSignIn || sharedFull ? worker.resume() : worker.catchUp());
  if (scenario === 'shared-full-unlisted') {
    const [{ completion, report }] = queued;
    const { MACHINE_OWNER_SHARE_REQUIRED } = await import('@happier-dev/protocol/machines/machineAccessV1');
    const admission = await admissionResults[0]!.promise;
    expect(admission, JSON.stringify(admission)).toMatchObject({ ok: false, errorCode: MACHINE_OWNER_SHARE_REQUIRED });
    expect(await Promise.race([report.promise, completion.promise.then(result => ({ ran: result }))])).toBe(MACHINE_OWNER_SHARE_REQUIRED);
    expect(coordinatedAttempts).toEqual([]);
    expect(storageRequests).toBe(0);
    expect(forge.requests).toEqual([]);
    return;
  }
  if (scenario === 'shared-full-share-sync') {
    const [{ completion, report }] = queued;
    const { MACHINE_SHARE_SYNC_PENDING } = await import('@happier-dev/protocol/machines/machineAccessV1');
    const admission = await admissionResults[0]!.promise;
    expect(admission, JSON.stringify(admission)).toMatchObject({ ok: false, errorCode: MACHINE_SHARE_SYNC_PENDING });
    const result = await Promise.race([completion.promise, report.promise]);
    expect(coordinatedAttempts).toEqual([2]);
    expect(beforeRetry).toEqual({ storageRequests: 0, failures: [], coordinatedAttempts: [], repositoryRequests: 0 });
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(await admissionResults[1]!.promise).toEqual({ ok: true });
    return;
  }
  if (fullSignIn) {
    const [{ completion, report }] = queued;
    expect(await Promise.race([report.promise, completion.promise.then(result => ({ ran: result }))])).toBe('automation_rearm_required');
    expect(forge.requests).toEqual([]);
    return;
  }
  const results = await Promise.all(queued.map(({ completion }) => completion.promise));
  const clones = forge.requests.filter(request => request.method === 'GET'
    && request.path.endsWith('/info/refs') && request.status === 200);
  expect(hostSignInsUsed).toEqual([]);
  expect(forge.requests.every(request => request.hadAuthorizationHeader === (scenario === 'carried-sign-in'))).toBe(true);
  if (scenario === 'missing-sign-in' || shared || scenario === 'app') {
    const reason = shared ? 'workspace_private_checkout_required'
      : scenario === 'app' ? 'requester_unavailable' : 'workflow_repository_sign_in_required';
    expect(results).toEqual([expect.objectContaining({ state: 'failed', reason })]);
    expect(forge.requests).toEqual([]);
    if (scenario === 'missing-sign-in') expect(await queued[0]!.report.promise).toBe(reason);
    return;
  }
  expect(clones, JSON.stringify({ results, requests: forge.requests }, null, 2)).toHaveLength(queued.length);
  const directories = new Set<string>();
  for (const { storage } of queued) {
    const accepted = WorkflowRunAcceptedContentV1Schema.parse(JSON.parse(storage.acceptedEnvelope()!).v.content);
    const project = accepted.workspaceTarget.project;
    expect(accepted.workspaceTarget).toMatchObject({ projectFiles: { kind: 'none' },
      sessionPlacement: { kind: 'machine', projectFiles: { kind: 'none' } } });
    expect(project.directory).not.toBe(h.cwd);
    directories.add(project.directory);
    const branchFile = await readFile(join(project.directory, branchOnly));
    expect(branchFile).toHaveLength(131072);
    if (scenario === 'code') {
      expect(await readFile(join(project.directory, 'first-step.txt'))).toEqual(branchFile);
      expect(await readFile(join(project.directory, 'second-step.txt'))).toEqual(branchFile);
    }
  }
  expect(directories.size).toBe(queued.length);
  if (scenario === 'code') {
    expect(results).toEqual(queued.map(() => expect.objectContaining({ state: 'succeeded' })));
  }
}, 120_000);
