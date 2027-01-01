import axios, { AxiosHeaders } from 'axios';
import { UpdateSchema } from '@/api/types';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { materializeWorkflowAcceptedSnapshotV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { reloadConfiguration } from '@/configuration';
import { startAutomationWorker } from '@/daemon/automation/automationWorker';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import tweetnacl from 'tweetnacl';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createProjectDefinitionAction, registerProjectDefinitionHandlers } from '@/rpc/handlers/projectDefinitions';
import * as machineTransport from '@/session/transport/rpc/machineRpc';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import type { PtyExitEvent, PtyProcess, PtyProvider } from '@/terminal/pty/provider';
import { createProjectFiniteAction } from '@/workspaces/projectSetup/projectFiniteAction';
import { createWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { reviewProjectSetupEffect, type ProjectSetupPreparationInput } from '@/workspaces/projectSetup/projectSetupPreparation';
import { createTestWorkflowCoordinator, createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { registerProjectFiniteRpcHandlers } from '@/rpc/handlers/projects/registerProjectFiniteRpcHandlers';
import { registerActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2, ActionOperationCancelV1ResponseSchema, ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { createCoordinatorWorkspaceResolver } from './resolveWorkflowWorkspace';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { createProjectSetupTrustClient } from '@/workspaces/projectSetup/projectSetupTrust';
import { createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import { ProjectTrustMutationRequestV1Schema, type ProjectTrustContentV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { ProjectAccountRowReadRequestV1Schema, ProjectAccountRowReadResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';

// Only the OS process and authenticated HTTP transport are substituted.
// Preparation, final Exec authorization, PTY custody, Actions, operation owner,
// frozen Workflow materialization and completion all run their real logic.
class FinitePty implements PtyProcess {
  constructor(readonly pid = 12345) {}
  get ownedProcessGroupId() { return this.pid; }
  private readonly exits = new Set<(event: PtyExitEvent) => void>();
  write() { throw new Error('Finite commands never use interactive terminal input'); }
  resize() {}
  kill() {}
  onData() { return { dispose() {} }; }
  onExit(listener: (event: PtyExitEvent) => void) {
    this.exits.add(listener);
    return { dispose: () => this.exits.delete(listener) };
  }
  exit(exitCode: number) { for (const listener of this.exits) listener({ exitCode, signal: 0 }); }
}

describe('finite Project command Workflow completion', () => {
  const roots: string[] = [];
  const managers: Array<ReturnType<typeof createTerminalPtySessionManager>> = [];
  afterEach(async () => {
    managers.splice(0).forEach(manager => manager.dispose());
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    reloadConfiguration();
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  });

  it.each([
    'setup', 'script', 'consent', 'script-without-context-home',
    'placement-refusal', 'receiver-refusal', 'lost-reply',
    'stop-again-in-end-step', 'stop-again-after-body-stop', 'terminal-on-reconnect',
    'terminal-wake', 'open-on-reconnect',
    'normal-finish-terminal-wake', 'normal-finish-terminal-recovery',
  ] as const)('settles script custody through the real %s boundary', async scenario => {
    const stopInBody = scenario === 'stop-again-after-body-stop';
    const reconnect = scenario === 'terminal-on-reconnect' || scenario === 'open-on-reconnect';
    const terminalWake = scenario === 'terminal-wake';
    const normalFinishRecovery = scenario === 'normal-finish-terminal-recovery';
    const normalFinish = scenario === 'normal-finish-terminal-wake' || normalFinishRecovery;
    const workerJourney = scenario === 'stop-again-in-end-step' || stopInBody || reconnect || terminalWake || normalFinish;
    const failedPhase = scenario === 'script-without-context-home' ? 'script' : scenario;
    expect(getActionSpec('projects.script.run').operation).toBeDefined();
    const root = await mkdtemp(join(tmpdir(), 'happier-finite-workflow-'));
    roots.push(root);
    await mkdir(join(root, '.happier'));
    await mkdir(join(root, 'command-subdirectory'));
    const manifestPath = join(root, '.happier/project.json');
    const manifest = { version: 1, workspace: { setup: [{ kind: 'command', command: 'echo finite' }] },
      scripts: { check: { source: { kind: 'command', command: 'echo script', cwd: 'command-subdirectory' } },
        ...(workerJourney ? { second: { source: { kind: 'command', command: 'echo second' } } } : {}) } };
    const withoutDeclaration = { ...manifest, scripts: {} };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const machineId = 'machine-1'; // The accepted Workflow fixture's canonical Machine.
    const workspace = { id: 'workspace', serverId: 'home', machineId, rootPath: root,
      projectKey: 'project', createdAtMs: 1 };
    const preparation = { workspace,
      projectAssociation: { workspace, project: { serverId: 'home', projectId: 'project' } },
      requester: { credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: 'https://requester.example' },
      purpose: 'setup', platform: { os: 'linux', arch: 'x64' }, successHomeDir: join(root, 'completed'),
      nativeIo: { resolveTool: async () => null } } satisfies ProjectSetupPreparationInput;
    let trustRevision = 1;
    let trustContent: ProjectTrustContentV1;
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).endsWith(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1)
      ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) : { mode: 'plain', updatedAt: 1 } }));
    vi.spyOn(axios, 'request').mockImplementation(async request => {
      const reply = (data: unknown) => ({ status: 200, data, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
      if (request.url === `${preparation.requester.serverHttpBaseUrl}/v1/account/encryption`) return reply({ mode: 'plain', updatedAt: 1 });
      if (request.url === `${preparation.requester.serverHttpBaseUrl}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`) return reply(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
      if (request.url === `${preparation.requester.serverHttpBaseUrl}/v1/projects/execution/config/read`) return reply({
        status: 'present', revision: 1, content: { t: 'plain', v: {
          enabled: false, unavailable: 'ask', allowAdHoc: false, scriptOverrides: {}, services: {},
        } },
      });
      throw new Error(`Unexpected requester Home request: ${request.url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (String(url).endsWith('/admission/verify')) return { status: 200, data: { v: 1, ok: true },
        statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
      if (String(url).endsWith('/project-trust/read')) return { status: 200, data: { status: 'present', revision: trustRevision,
        content: trustContent } };
      if (String(url).endsWith('/project-trust/mutate')) {
        const mutation = ProjectTrustMutationRequestV1Schema.parse(body);
        if (mutation.expectedRevision !== trustRevision || !mutation.content) throw new Error('Unexpected trust mutation');
        trustContent = mutation.content;
        return { status: 200, data: { status: 'updated', revision: ++trustRevision, cursor: 1 } };
      }
      if (String(url).endsWith('/project-rows/read')) {
        const request = ProjectAccountRowReadRequestV1Schema.parse(body);
        if (request.key.kind === 'project-organization') return { status: 200,
          data: ProjectAccountRowReadResponseV1Schema.parse({ status: 'absent' }) };
      }
      const key = { kind: 'workspace-ref', serverId: 'home', id: workspace.id };
      const row = { key, revision: 1, content: { t: 'plain', v: { key, value: workspace } } };
      // An exact Workspace address reads its one row; only a census lists.
      return { status: 200, data: String(url).endsWith('/project-rows/read')
        ? { status: 'present', row } : { status: 'listed', coverage: 'complete', rows: [row] } };
    });
    const reviewed = await reviewProjectSetupEffect(preparation);
    if (reviewed.kind !== 'reviewed') throw new Error(reviewed.code);
    trustContent = { t: 'plain', v: { project: preparation.projectAssociation.project,
      reviewedEffectDigest: reviewed.plan.reviewedEffectDigest, approvedAtMs: 1 } };
    const processes: FinitePty[] = [];
    let stopRequests = 0;
    const scriptInputs: string[] = [];
    const provider: PtyProvider = { spawn({ options }) {
      if (options?.env?.HAPPIER_SCRIPT_INPUT) scriptInputs.push(options.env.HAPPIER_SCRIPT_INPUT);
      const process = new FinitePty(12345 + processes.length);
      processes.push(process);
      return process;
    } };
    const terminals = createTerminalPtySessionManager({ ptyProvider: provider, env: { NODE_ENV: 'test', SHELL: '/bin/bash' },
      stopProcessTree: async ({ pid }) => {
        stopRequests++;
        if (workerJourney) processes.find(process => process.pid === pid)?.exit(143);
      },
      // The OS boundary fixture has no surviving descendants after exit.
      probeProcessGroup: () => 'absent',
      config: { bufferMaxBytes: 100000, bufferMaxEvents: 1000,
        urlParseBufferLimit: 32768, maxWriteChunkBytes: 16384, defaultCols: 80, defaultRows: 24 } });
    managers.push(terminals);
    let operationSequence = 0;
    const operations = createHostActionOperationRuntime({ serverId: 'home', machineId, resolveAccountId: async () => 'account',
      custodyBinding: { serverId: 'home', installationId: 'installation' },
      generateOperationId: () => workerJourney ? `operation-${++operationSequence}` : failedPhase === 'consent' && operationSequence++ === 0 ? 'blocker' : 'finite' });
    const config = createWorkspaceExecutionConfigClientV1({ mode: 'plain', material: null, isCurrent: () => true,
      randomBytes: length => new Uint8Array(length), transport: {
        read: async () => ({ status: 'present', revision: 1, content: { t: 'plain', v: {
          enabled: false, unavailable: 'ask', allowAdHoc: false, scriptOverrides: {}, services: {} } } }),
        mutate: async () => { throw new Error('Read-only configuration transport'); },
      } });
    const workerAdmission = createProjectWorkerAdmission({ machineId, admissionDrain: createDaemonAdmissionDrain(),
      readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: failedPhase === 'consent' ? 1 : null }, source: 'stored', metadataVersion: 1 }) });
    const finiteRuntime = { accountId: 'account', serverId: 'home', machineId,
      credentials: preparation.requester.credentials, serverHttpBaseUrl: preparation.requester.serverHttpBaseUrl,
      operationRuntime: operations, workerAdmission, resolveWorkspaceExecutionConfig: async () => config,
      nativeIo: preparation.nativeIo, terminalSessions: terminals, platform: 'linux' as const, arch: 'x64',
      hostEnvironment: { NODE_ENV: 'test' as const, SHELL: '/bin/bash' }, successHomeDir: preparation.successHomeDir,
      environmentIo: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }),
    };
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'projects.script.run': ['agent', 'api'] } });
    const keys = tweetnacl.sign.keyPair();
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId,
        resolveCustodianAccountId: async () => 'account', resolveInstallationId: () => 'installation',
        verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: keys.secretKey,
          daemonToken: 'daemon', serverHttpBaseUrl: 'https://requester.example' }) }) });
    const definitions = createCliActionExecutorHarness({ mode: 'plain', ctx: null, token: preparation.requester.credentials.token,
      credentials: preparation.requester.credentials, sessionId: 'cli-global', serverId: 'home',
      serverHttpBaseUrl: preparation.requester.serverHttpBaseUrl, actionsSettingsProvider: { getActionsSettings: () => settings },
    }, { projectDefinitionAction: createProjectDefinitionAction({ serverId: 'home', machineId, workingDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] }, nativeIo: preparation.nativeIo }) }).executor;
    registerProjectDefinitionHandlers({ rpcHandlerManager: rpc, machineId, actionExecutor: definitions });
    registerActionOperationRpcHandlers(rpc, operations.handlers);
    registerProjectFiniteRpcHandlers(rpc, { serverId: 'home', machineId, runtime: finiteRuntime,
      createActionExecutor: (runtime, ingress) => {
        if (!runtime.credentials) throw new Error('Finite Workflow fixture requires credentials');
        return createCliActionExecutorHarness({ mode: 'plain', ctx: null, token: runtime.credentials.token, credentials: runtime.credentials,
          sessionId: 'cli-global', serverId: runtime.serverId, serverHttpBaseUrl: runtime.serverHttpBaseUrl,
          actionsSettingsProvider: { getActionsSettings: () => settings },
        }, { projectAction: createProjectFiniteAction({ ...runtime,
          requesterIdentity: selectHostRequesterExecutionIdentity({ rpcContext: ingress, hostHomeServerIdentityId: 'home' }) }, ingress) }).executor;
      } });
    const machineAdmission = { actorAccountId: 'account', custodianAccountId: 'account', machineId,
      installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const call = (method: string, params: unknown, requestId?: string, timeoutMs?: number) => rpc.handleRequest({ method: `${machineId}:${method}`, params,
      ...(requestId ? { requestId } : {}), ...(timeoutMs === undefined ? {} : { timeoutMs }),
      machineAdmission, callerAuthority: 'present_user' });
    const acceptedRequest: { current?: Readonly<{ method: string; input: unknown; requestId: string }> } = {};
    let lastFiniteResponse: unknown;
    let removeDeclarationOnDispatch = scenario === 'receiver-refusal';
    // Emulate only the external Machine RPC network; the real outgoing CLI
    // Action adapter and installed authenticated receiver stay in the path.
    const send = async ({ method, request: input, requestId, signal }: Parameters<typeof machineTransport.callExactMachineRpc>[0]) => {
      signal?.throwIfAborted();
      if (method === getActionSpec('projects.script.run').bindings?.rpcMethod) {
        if (!requestId) throw new Error('Missing real Workflow request identity');
        acceptedRequest.current = { method, input, requestId };
        if (removeDeclarationOnDispatch) {
          removeDeclarationOnDispatch = false;
          await writeFile(manifestPath, JSON.stringify(withoutDeclaration));
        }
      }
      const response = await call(method, input, requestId);
      if (method === getActionSpec('projects.script.run').bindings?.rpcMethod) {
        lastFiniteResponse = response;
        if (scenario === 'lost-reply') throw new Error('Machine connection lost before delivering the reply');
      }
      return response;
    };
    vi.spyOn(machineTransport, 'callExactMachineRpc').mockImplementation(send);
    vi.spyOn(machineTransport, 'callMachineRpc').mockImplementation(send);
    const executor = createCliActionExecutor({ mode: 'plain', ctx: null, token: preparation.requester.credentials.token,
      credentials: preparation.requester.credentials, sessionId: 'cli-global', serverId: 'home',
      serverHttpBaseUrl: preparation.requester.serverHttpBaseUrl, actionsSettingsProvider: { getActionsSettings: () => settings },
      pluginActionExecutionOwner: 'current_process', accountServerActionDeps: createAccountServerActionDeps({
        token: preparation.requester.credentials.token, credentials: preparation.requester.credentials,
        serverId: 'home', serverHttpBaseUrl: preparation.requester.serverHttpBaseUrl,
      }), machineActionDirectTargetTransport: { machineId,
        invoke: async (method, request, options) => await machineTransport.callExactMachineRpc({
          credentials: preparation.requester.credentials, machineId, method, request,
          ...(options?.localActionContext?.actionRequestId ? { requestId: options.localActionContext.actionRequestId } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
        }) } });
    // The production Workflow context carries no Home id; the admitted Action input selects it.
    const context = { surface: 'agent' as const, authority: 'account_automation' as const,
      ...(scenario === 'script-without-context-home' ? {} : { serverId: 'home' }),
      ...(scenario === 'placement-refusal' ? { executionRunTargetMachineId: machineId } : {}),
      actionsSettings: settings };
    const store = createInMemoryWorkflowCoordinatorStore();
    let downstream = false;
    const coordinator = createTestWorkflowCoordinator({ store,
      resolveWorkspace: createCoordinatorWorkspaceResolver({ store,
        projectWorkspace: { machineId, directory: root, checkoutRootPath: root },
        scm: createGitWorkflowWorkspaceTestDependencies() }),
      executeStep: async () => { downstream = true; return { kind: 'completed', result: 'after' }; },
      action: { executor, buildContext: async () => context,
        observeOperation: async target => {
          const observed = ActionOperationGetV1ResponseSchema.parse(await call(ACTION_OPERATION_RPC_METHODS_V2.get,
            { operationId: target.operationId, waitForTerminal: true, includeSetupReview: true }));
          if (observed.kind !== 'found') throw new Error('Exact operation unavailable');
          return observed.operation;
        }, observeRun: async () => { throw new Error('No invented Execution Run'); } } });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget }, blocks: [
      { kind: 'action', id: 'script', actionId: 'projects.script.run', input: {
        workspace: { kind: 'literal', value: { workspaceId: workspace.id, serverId: workspace.serverId,
          machineId: workspace.machineId, rootPath: workspace.rootPath } },
        selection: { kind: 'literal', value: { kind: 'named', name: 'check' } },
        ...(scenario === 'script-without-context-home'
          ? { scriptInput: { kind: 'literal' as const, value: { observed: 50, limit: 42 } } } : {}) } },
      { kind: 'step', id: 'after', document: { text: 'after', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ] };
    const runInput = { runId: 'run', definition, inputs: {}, executionTarget: { kind: 'session' as const },
      authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } } };
    if (workerJourney) {
      vi.stubEnv('HAPPIER_SERVER_URL', 'https://requester.example');
      vi.stubEnv('HAPPIER_WEBAPP_URL', 'https://app.example.test');
      vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'daemon'));
      reloadConfiguration();
      vi.stubGlobal('fetch', async (url: string | URL | Request) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/profile') return Response.json({ username: 'requester' });
        if (path.startsWith('/v1/features')) return Response.json({ features: {
          automations: { enabled: true }, workflows: { enabled: true },
        }, capabilities: {} });
        return Response.json({ error: 'unexpected_network_request' }, { status: 404 });
      });
      const now = Date.now();
      const runId = '00000000-0000-4000-8000-000000000075';
      const automationId = 'automation-cleanup';
      const accountId = 'account';
      const credentials = preparation.requester.credentials;
      const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
      const resolveAccountEncryption = async () => ({ kind: 'available' as const, witness });
      const script = definition.blocks[0]!;
      if (script.kind !== 'action') throw new Error('Missing Script fixture');
      let bodyReached = false;
      const bodyRelease = Promise.withResolvers<void>();
      const materialized = await materializeWorkflowAcceptedSnapshotV1({
        definition: { ...definition, blocks: [{ kind: 'action', id: 'body', actionId: 'machines.list', input: {} }],
          alwaysAtEnd: normalFinish
            ? [{ kind: 'action', id: 'end-read', actionId: 'machines.list', input: {} }]
            : [{ ...script, id: 'end-first' }, { ...script, id: 'end-second',
              input: { ...script.input, selection: { kind: 'literal', value: { kind: 'named', name: 'second' } } } }] },
        context: { source: { kind: 'automation', automationId }, machineId, inputs: {}, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: root, checkoutRootPath: root } },
          authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true,
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
      });
      if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: materialized.snapshot,
      }));
      const home = createWorkflowRunStorageTestkit({ runId, accountId, machineId, state: 'claimed', hasCleanup: true,
        origin: { kind: 'automation', automationId }, acceptedEnvelope });
      const storage = { observeChanges: home.observeChanges, execute: async (operation: WorkflowRunStorageTestkitOperation, options?: { signal?: AbortSignal }) => {
        options?.signal?.throwIfAborted();
        if (operation.operation === 'recovery.list') {
          // With end steps outstanding and the root cancelling, Home omits
          // this open Run from recovery.list until it has ended.
          const run = home.run();
          return { candidates: (run.state === 'cancelled' || run.state === 'succeeded') && run.workflowCustodyState === 'pending'
            ? [{ run, parentAttempt: 1 }] : [] };
        }
        if (normalFinishRecovery && operation.operation === 'transition' && operation.state === 'succeeded') {
          // Home can commit a successful verdict while independent custody remains pending.
          const { settleCustodyWhenClear: _settleCustodyWhenClear, ...transition } = operation;
          return await home.execute(transition, options);
        }
        return await home.execute(operation, options);
      } };
      vi.mocked(axios.get).mockImplementation(async url => {
        if (String(url).endsWith('/run-lifecycle')) return { status: 200, data: { sources: [] } };
        if (String(url).endsWith('/assignments')) return { status: 200, data: { runLifecycleSources: [], assignments: [
          { machineId, automationId, nextClaimAt: now + 60_000, executionRecipeVersion: 2 }],
          settings: { maxActiveRunsPerMachine: 1 } } };
        if (String(url).endsWith(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1)) return {
          status: 200, data: { ...witness, signingKeyFingerprint: null, updatedAt: now } };
        if (String(url).endsWith('/v1/machines')) {
          bodyReached = true;
          if (stopInBody) await bodyRelease.promise;
          return { data: [] };
        }
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      });
      let claimed = false;
      const post = vi.mocked(axios.post).getMockImplementation()!;
      vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
        if (String(url).endsWith('/heartbeat')) return { status: 200, data: { ok: true, leaseExpiresAt: Date.now() + 30_000 } };
        if (!String(url).endsWith('/v3/automations/runs/claim')) return await post(url, body, options);
        if (claimed) return { status: 200, data: { run: null, automation: null, accountCurrentness: null } };
        claimed = true;
        return { status: 200, data: { run: { id: runId, automationId, leaseExpiresAt: now + 30_000, attempt: 1, revision: 0,
          recipeKind: 'workflow-v2', triggerId: null, triggerRetired: false, cause: { kind: 'manual', invokedAt: now },
          executionInputEnvelope: '{}', automationEvidenceEnvelope: null, workflowAcceptedSnapshotEnvelope: acceptedEnvelope },
          automation: { id: automationId, name: 'Cleanup', enabled: true }, accountCurrentness: witness } };
      });
      let outcome: Awaited<ReturnType<ReturnType<typeof createProductionWorkflowRunCoordinator>>> | undefined;
      const invokeOperation = (method: string, request: object, signal?: AbortSignal) =>
        rpc.invokeLocal(method, request, { signal, rpcContext: { machineAdmission, callerAuthority: 'present_user' } });
      const readOperation = (id: string, waitForTerminal?: true, signal?: AbortSignal, terminalOnly?: true) =>
        invokeOperation(ACTION_OPERATION_RPC_METHODS_V2.get, { operationId: id,
          ...(waitForTerminal ? { waitForTerminal, ...(terminalOnly ? {} : { includeSetupReview: true }) } : {}) }, signal);
      const cancelOperation = (id: string, signal?: AbortSignal) =>
        invokeOperation(ACTION_OPERATION_RPC_METHODS_V1.cancel, { operationId: id }, signal);
      let observing = false;
      let activeClaim: Parameters<ReturnType<typeof createProductionWorkflowRunCoordinator>>[0] | undefined;
      let savingStarted = false;
      const savingRelease = Promise.withResolvers<void>();
      const publicationPath = join(root, 'published-result');
      const coordinate = createProductionWorkflowRunCoordinator({
        token: credentials.token, accountId, machineId, storage,
        onCommittedTransition: async ({ run, result }) => {
          if (!normalFinish || run.state !== 'succeeded') return;
          savingStarted = true;
          await savingRelease.promise;
          // Persist through the post-commit publication boundary using the claim's storage lifetime.
          await writeFile(publicationPath, result.state, { signal: activeClaim?.storageSignal });
        },
        resolveControllerContext: async () => context, resolveAccountEncryption, isAcceptedAuthorizationCurrent: async () => true,
        workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
        execution: { credentials, serverId: 'home', machineAdmissionTransport: async () => { throw new Error('Unexpected Machine admission'); },
          resolveExistingSessionConversation: async () => null, detachedRun: { actionExecutor: executor, buildActionContext: () => context },
          action: { executor, buildContext: async execution => ({ ...context, signal: execution.signal,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: root } } }),
            cancelOperation: async (target, options) => ActionOperationCancelV1ResponseSchema.parse(await cancelOperation(target.operationId, options.signal)),
            observeOperation: async (target, options) => {
              if (target.operationId === 'operation-1') observing = true;
              const result = ActionOperationGetV1ResponseSchema.parse(await readOperation(target.operationId, true, options.signal, options.terminalOnly));
              if (result.kind !== 'found') throw new Error('Exact operation unavailable');
              return result.operation;
            }, observeRun: async () => { throw new Error('No invented Execution Run'); } },
        },
      });
      const cleanupTerminalRun = vi.fn(async () => {});
      const reconcileInvocation = createWorkflowInvocationRecoveryObserver({ credentials, machineId, actionExecutor: executor,
          nativeActionOperations: {
            get: (target, signal) => readOperation(target.operationId, undefined, signal),
            wait: (target, signal) => readOperation(target.operationId, true, signal),
            cancel: (target, signal) => cancelOperation(target.operationId, signal),
          } });
      const recovery = createWorkflowRunRecoveryReader({
        accountId, machineId, storage, resolveAccountEncryption, cleanupTerminalRun,
        stopExecutingTerminalRun: (id, attempt): boolean => worker.stopExecutingTerminalRun?.(id, attempt) === true,
        reconcileInvocation,
      });
      const worker = startAutomationWorker({ token: credentials.token, credentials, machineId,
        recoverWorkflowRuns: async (id, _requester, signal) => await recovery('control', signal, id),
        coordinateWorkflowRun: async claim => {
          activeClaim = claim;
          outcome = await coordinate(claim);
          return outcome;
        },
      });
      const push = (seq: number, fields: object) => worker.handleServerUpdate(UpdateSchema.parse({
        id: String(seq), seq, createdAt: now, body: { t: 'automation-run-updated', runId, automationId,
          state: 'running', scheduledAt: now, startedAt: now, updatedAt: now, machineId, targetMachineId: machineId, attempt: 1, ...fields },
      }));
      const operation = (id: number) => operations.store.get({ accountId, machineId }, `operation-${id}`);
      try {
        await worker.resume();
        push(1, { attempt: 0, state: 'queued', machineId: null });
        if (normalFinish) {
          await expect.poll(() => savingStarted).toBe(true);
          expect(home.run().state).toBe('succeeded');
          if (!activeClaim?.storageSignal) throw new Error('Missing claim storage lifetime');
          expect(activeClaim.storageSignal.aborted).toBe(false);
          if (normalFinishRecovery) {
            expect(home.run().workflowCustodyState).toBe('pending');
            await recovery('reconnect');
            expect(cleanupTerminalRun).not.toHaveBeenCalled();
          } else {
            push(2, { state: home.run().state });
          }
          expect(activeClaim.storageSignal.aborted).toBe(false);
          if (normalFinishRecovery) expect(activeClaim.signal?.aborted).toBe(false);
          savingRelease.resolve();
          await expect.poll(() => outcome?.state).toBe('succeeded');
          expect(await readFile(publicationPath, 'utf8')).toBe('succeeded');
          return;
        }
        if (stopInBody) await expect.poll(() => bodyReached).toBe(true);
        else {
          await expect.poll(() => operation(1)?.domainRef).toMatchObject({ kind: 'projectCommand', purpose: 'setup' });
          await expect.poll(() => processes.length).toBe(1);
          processes[0]!.exit(0);
          await expect.poll(() => processes.length).toBe(2);
          await expect.poll(() => observing).toBe(true);
        }
        home.requestControl('cancel_requested');
        push(2, { workflowControl: 'cancel_requested' });
        if (stopInBody) {
          bodyRelease.resolve();
          await expect.poll(() => processes.length).toBe(1);
          processes[0]!.exit(0);
          await expect.poll(() => processes.length).toBe(2);
          await expect.poll(() => observing).toBe(true);
        }
        if (reconnect || terminalWake) {
          if (scenario !== 'open-on-reconnect') home.requestControl('cancelled');
          if (terminalWake) push(3, { state: 'cancelled' });
          else {
            worker.pause();
            await worker.resume();
            await recovery('reconnect');
          }
          if (scenario === 'open-on-reconnect') {
            expect(operation(1)?.state).toBe('running');
            expect(operation(2)).toBeNull();
            expect(cleanupTerminalRun).not.toHaveBeenCalled();
            return;
          }
          await expect.poll(() => operation(1)?.state).toBe('cancelled');
          await expect.poll(() => home.run().workflowCustodyState).toBe('settled');
          expect(home.run().state).toBe('cancelled');
          expect(operation(2)).toBeNull();
          expect(cleanupTerminalRun).toHaveBeenCalledTimes(1);
          expect(stopRequests).toBe(1);
        } else {
          push(3, { workflowControl: 'cancel_requested', stopAgain: true });
          await expect.poll(() => ({ run: home.run().state, first: operation(1)?.state, second: operation(2)?.state }))
            .toMatchObject({ first: 'cancelled', second: 'running' });
          await expect.poll(() => processes.length).toBe(3);
          processes[2]!.exit(0);
          await expect.poll(() => home.run().state).toBe('cancelled');
          await expect.poll(() => outcome?.state).toBe('cancelled');
          expect(operation(2)?.state).toBe('succeeded');
          expect(operation(3)).toBeNull();
          expect(stopRequests).toBe(1);
        }
      } finally {
        bodyRelease.resolve();
        savingRelease.resolve();
        const stopping = worker.stop();
        for (const process of processes) process.exit(0);
        await stopping;
      }
      return;
    }
    if (failedPhase === 'consent') {
      const blocker = await executor.execute('projects.script.run', { workspace: { serverId: 'home', machineId,
        workspaceId: workspace.id, rootPath: root }, selection: { kind: 'named', name: 'check' } },
      { ...context, actionRequestId: 'blocker' });
      expect(blocker, JSON.stringify(blocker)).toMatchObject({ ok: true, result: { operation: { operationId: 'blocker' } } });
      await expect.poll(() => processes.length).toBe(1);
      processes[0]!.exit(0);
      await expect.poll(() => processes.length).toBe(2);
    }
    if (scenario === 'placement-refusal') {
      await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { check: 'echo detected' } }));
      await writeFile(manifestPath, JSON.stringify(withoutDeclaration));
    }
    const executing = coordinator.run(runInput);
    if (scenario === 'placement-refusal' || scenario === 'receiver-refusal') {
      expect(await executing).toMatchObject({ state: 'interrupted', reason: 'project_script_not_found' });
      const refused = store.list().find(row => row.blockId === 'script');
      expect(refused).toMatchObject({ lifecycle: 'failed', reason: 'project_script_not_found' });
      expect(downstream).toBe(false);
      expect(processes).toHaveLength(0);
      if (scenario === 'placement-refusal') expect(acceptedRequest.current).toBeUndefined();
      else expect(lastFiniteResponse).toMatchObject({ ok: false, errorCode: 'project_script_not_found' });

      if (!refused) throw new Error('Expected the refused Script invocation');
      await writeFile(manifestPath, JSON.stringify(manifest));
      const replacement = await store.admitReplacement({ kind: 'retry', prior: refused, recordId: 'script-retry' });
      const retried = coordinator.run(runInput);
      await expect.poll(() => processes.length, { timeout: 10_000 }).toBe(1);
      processes[0]!.exit(0);
      await expect.poll(() => processes.length).toBe(2);
      processes[1]!.exit(0);
      await expect(retried).resolves.toMatchObject({ state: 'succeeded' });
      expect(store.read(replacement.key)).toMatchObject({ lifecycle: 'completed', previousAttemptRecordId: refused.recordId });
      expect(downstream).toBe(true);
      return;
    }
    if (scenario === 'lost-reply') {
      await expect(executing).resolves.toMatchObject({ state: 'outcome_uncertain' });
      expect(store.list().find(row => row.blockId === 'script')).toMatchObject({ lifecycle: 'outcome_uncertain' });
      expect(lastFiniteResponse).toMatchObject({ operation: { operationId: 'finite' } });
      expect(downstream).toBe(false);
      await expect.poll(() => processes.length, { timeout: 10_000 }).toBe(1);
      processes[0]!.exit(0);
      await expect.poll(() => processes.length).toBe(2);
      processes[1]!.exit(0);
      await expect.poll(() => operations.store.get({ accountId: 'account', machineId }, 'finite')?.state).toBe('succeeded');
      return;
    }
    if (failedPhase === 'consent') {
      const scope = { accountId: 'account', machineId };
      await expect.poll(() => store.list().find(row => row.blockId === 'script')?.execution)
        .toMatchObject({ awaitedOperations: [{ operationId: 'finite' }] });
      expect(workerAdmission.dependencies()).toHaveLength(2);
      await writeFile(join(root, '.happier/project.json'), JSON.stringify({ version: 1,
        workspace: { setup: [{ kind: 'command', command: 'echo newly reviewed setup' }] },
        scripts: { check: { source: { kind: 'command', command: 'echo script', cwd: 'command-subdirectory' } } } }));
      processes[1]!.exit(0);
      expect(await executing).toMatchObject({ state: 'interrupted', reason: 'project_setup_consent_required' });
      const held = store.list().find(row => row.blockId === 'script');
      expect(held).toMatchObject({ lifecycle: 'needs_attention', attempt: 0, reason: 'project_setup_consent_required',
        execution: { awaitedOperations: [{ serverId: 'home', machineId, operationId: 'finite' }],
          output: { operation: { operationId: 'finite', setupReview: { code: 'project_setup_consent_required' } } } } });
      expect(held?.review).toBeUndefined();
      expect(downstream).toBe(false);
      expect(processes).toHaveLength(2);
      expect(workerAdmission.dependencies()).toMatchObject([{ operationId: 'finite', state: 'setup' }]);
      const pending = operations.store.get(scope, 'finite');
      if (!pending?.setupReview) throw new Error('Missing actual retained setup review');
      const remembered = await createProjectSetupTrustClient(preparation.requester).approveReviewedEffect({
        project: preparation.projectAssociation.project, reviewedEffectDigest: pending.setupReview.reviewedEffectDigest,
        currentEffectDigest: pending.setupReview.reviewedEffectDigest, expectedRevision: trustRevision, approvedAtMs: 2,
        authority: 'present_user' });
      expect(remembered).toMatchObject({ status: 'updated' });
      const resumed = coordinator.run(runInput);
      const resumedDiagnostic = () => ({ processCount: processes.length,
        invocation: store.list().find(row => row.blockId === 'script'),
        operation: operations.store.get(scope, 'finite'), finiteResponse: lastFiniteResponse });
      try {
        await expect.poll(() => processes.length === 3 ? 3 : resumedDiagnostic()).toBe(3);
      } catch (error) {
        throw new Error(`Retained setup review did not resume the continued process: ${JSON.stringify(resumedDiagnostic())}`, { cause: error });
      }
      const continued = store.list().find(row => row.blockId === 'script');
      expect(continued?.recordId).toBe(held?.recordId);
      expect(continued?.execution).toMatchObject({ kind: 'action',
        actionRequestId: held?.execution?.kind === 'action' ? held.execution.actionRequestId : undefined,
        input: held?.execution?.kind === 'action' ? held.execution.input : undefined,
        awaitedOperations: [{ operationId: 'finite' }] });
      processes[2]!.exit(0);
      await expect.poll(() => processes.length).toBe(4);
      processes[3]!.exit(0);
      expect(await resumed).toMatchObject({ state: 'succeeded' });
      expect(operations.store.list(scope).items).toHaveLength(2);
      expect(workerAdmission.dependencies()).toEqual([]);
      expect(downstream).toBe(true);
      return;
    }
    // The first case also loads the setup and terminal modules, which takes longer than the poll's one second.
    await expect.poll(() => processes.length || {
      invocation: store.list().find(row => row.blockId === 'script'),
      finiteResponse: lastFiniteResponse,
    }, { timeout: 10_000 }).toBe(1);
    await expect.poll(() => store.list().find(row => row.blockId === 'script')?.execution)
      .toMatchObject({ kind: 'action', awaitedOperations: [{ serverId: 'home', machineId, operationId: 'finite' }] });
    expect(downstream).toBe(false);
    expect(operations.store.list({ accountId: 'account', machineId }).items).toHaveLength(1);
    expect((await operations.activity.read()).items).toContainEqual(expect.objectContaining({ ownerRef: 'finite',
      attribution: { serverId: 'home', accountId: 'account', machineId, installationId: 'installation' },
    }));
    if (!acceptedRequest.current) throw new Error('Missing accepted RPC request');
    expect(await call(acceptedRequest.current.method, acceptedRequest.current.input, acceptedRequest.current.requestId))
      .toMatchObject({ operation: { operationId: 'finite', state: 'accepted' } });
    expect(rpc.getActiveHandlerExecutions()).not.toContainEqual(expect.objectContaining({ method: acceptedRequest.current.method }));
    // The real receiving RPC deadline ends only this observation. The accepted
    // command has already survived the invocation handler's complete cleanup.
    expect(await call(ACTION_OPERATION_RPC_METHODS_V2.get, { operationId: 'finite', waitForTerminal: true }, undefined, 1))
      .toMatchObject({ error: expect.any(String) });
    expect(operations.store.get({ accountId: 'account', machineId }, 'finite')).toMatchObject({ state: 'running' });
    expect(stopRequests).toBe(0);
    expect(processes).toHaveLength(1);
    expect(operations.store.list({ accountId: 'account', machineId }).items).toHaveLength(1);
    const waiting = executor.execute('wait', { target: { kind: 'action_operation', serverId: 'home', machineId,
      operationId: 'finite' }, condition: { kind: 'terminal' } }, context);
    processes[0]!.exit(failedPhase === 'setup' ? 7 : 0);
    if (failedPhase === 'script') {
      await expect.poll(() => processes.length).toBe(2);
      const scriptOperation = operations.store.get({ accountId: 'account', machineId }, 'finite');
      expect(scriptOperation?.domainRef).toMatchObject({ cwd: join(root, 'command-subdirectory'), terminalId: expect.any(String) });
      if (scriptOperation?.domainRef?.kind !== 'projectCommand' || !scriptOperation.domainRef.terminalId) throw new Error('Actual finite terminal missing');
      expect(terminals.getCustody(scriptOperation.domainRef.terminalId)).toMatchObject({ rootPath: root,
        requesterAccountId: 'account', installationId: 'installation' });
      expect(downstream).toBe(false);
      if (scenario === 'script-without-context-home') expect(scriptInputs.map(input => JSON.parse(input))).toEqual([{ observed: 50, limit: 42 }]);
      processes[1]!.exit(scenario === 'script-without-context-home' ? 23 : 7);
    }
    const errorCode = failedPhase === 'setup' ? 'project_setup_step_failed' : 'project_command_step_failed';
    expect(await executing).toMatchObject({ state: 'interrupted', reason: errorCode });
    expect(store.list().find(row => row.blockId === 'script')).toMatchObject({ lifecycle: 'failed', reason: errorCode,
      execution: { awaitedOperations: [{ operationId: 'finite' }] } });
    expect(await waiting).toMatchObject({ ok: true, result: { disposition: 'matched', snapshot: { state: 'failed',
      error: { errorCode }, domainRef: { kind: 'projectCommand', purpose: failedPhase, terminalId: expect.any(String) } } } });
    expect(downstream).toBe(false);
    expect(processes).toHaveLength(failedPhase === 'setup' ? 1 : 2);
  });
});
