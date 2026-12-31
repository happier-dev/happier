import { readFileSync } from 'node:fs';
import { logger } from '@/ui/logger';
import { MachinePoolDeleteWireInputV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { createDeferred } from '@/testkit/async/deferred';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';

const credentialBoundary = vi.hoisted(() => ({ readStoredCredentials: vi.fn<typeof import('@/persistence').readStoredCredentials>(async () => null) }));
const approvalTerminal = vi.hoisted(() => ({ promptInput: vi.fn(async (_message?: string, _options?: { signal?: AbortSignal }) => 'yes'), isInteractiveTerminal: vi.fn(() => false) }));
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  promptInput: approvalTerminal.promptInput,
  isInteractiveTerminal: approvalTerminal.isInteractiveTerminal,
}));
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: credentialBoundary.readStoredCredentials,
}));
import { handleActionsCommand, resolveActionDefinitionForCliCompletion } from './actions';
import { resolveCommandCompletionCandidates } from '@/cli/commandRegistry';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { FeaturesResponseSchema, createBlockingApprovalCoordinator, createDeploymentApprovalScopeResolverV1, DeploymentEnvironmentGetResultV1Schema, type ApprovalRequest, type ActionExecutorDeps } from '@happier-dev/protocol';
import { withCliApiToken } from '@/auth/cliApiToken';
import { writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createHostApprovalOriginCurrentness } from '@/session/actions/approvals/hostOriginCurrentness';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import {
  acquireExecutableAuthoritativePluginRuntimeRegistryLease,
  tryAcquireAuthoritativePluginRuntimeRegistryLease,
} from '@/plugins/runtime/reload/runtimeLease';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { SessionGoalControlFailureV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { compileActionCliCommands } from '@/cli/actions/compiledCommands';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionDefinitionSummaryV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_RECOVERY_SENTENCES_V1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { deploymentVersionWriteHttpPathV1 } from '@happier-dev/protocol/actions/specs/deploymentVersions';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { installAxiosFastifyAdapter, installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import Fastify from 'fastify';
import { registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createClientActionReverseDispatcher } from '@/session/actions/clientActionReverseDispatch';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { executeActionOperationActionV1, type ActionOperationMachineTransportV1 } from '@happier-dev/protocol/actions/executor/actionOperationActions';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createPluginActionExecutor } from '@/session/actions/createDaemonPluginActionExecutor';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import axios from 'axios';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { reloadConfiguration } from '@/configuration';
import { withTempDir } from '@/testkit/fs/tempDir';

afterEach(() => {
  vi.restoreAllMocks();
  credentialBoundary.readStoredCredentials.mockReset();
  process.exitCode = undefined;
});

it('reads the CLI client’s saved Homes through actions invoke', async () => {
  await withTempDir('happier-cli-server-inventory-', async (homeDir) => {
    vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
    reloadConfiguration();
    try {
      const profile = await seedTestServerProfile({ id: 'local-profile', homeId: 'srv_local_fixture',
        serverUrl: 'https://inventory.example.test' });
      const auth = credentials('stored_session');
      const executor = createCliActionExecutor({ credentials: auth, token: auth.token, sessionId: '', mode: 'plain', ctx: null });
      let output = '';
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
        output += String(chunk);
        const callback = args.find(argument => typeof argument === 'function');
        if (typeof callback === 'function') callback();
        return true;
      });
      await handleActionsCommand(['invoke', 'servers.list', '--input-json', '{}', '--json'], {
        readCredentialsFn: async () => auth,
        createExecutorFn: () => executor,
      });
      expect(JSON.parse(output), output).toMatchObject({ ok: true, kind: 'actions_invoke', data: { items: expect.arrayContaining([
        expect.objectContaining({ id: profile.id, value: 'srv_local_fixture', serverUrl: profile.serverUrl }),
      ]) } });
    } finally {
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
});

it('answers each target in a Session continuation batch through the CLI Action executor', async () => {
  const sessionId = 'c111111111111111111111111';
  const baseUrl = 'https://continuation-home.example';
  const credentials: StoredCredentials = { token: 'continuation-fixture', encryption: null };
  const sessionUrl = `${baseUrl}/v2/sessions/${sessionId}`;
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url === `${baseUrl}/v1/account/encryption/currentness`) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (url === sessionUrl) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, active: false, encryptionMode: 'plain', machineId: 'machine-1', metadata: '{}',
    }) } };
    throw new Error(`Unexpected Home read: ${url}`);
  });
  const deps = createCliActionDeps({ credentials, token: credentials.token, sessionId,
    mode: 'plain', ctx: null, serverId: 'continuation-home', serverHttpBaseUrl: baseUrl });
  const executor = createActionExecutor(deps);
  const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
  const result = await runWithServerHttpBaseUrl(baseUrl, () => executor.execute('session.continuation.inspect',
    { sessionId, selections: [{ v: 1, agentId: 'claude' }, { v: 1, agentId: 'codex' }] },
    { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'continuation-home' },
  ));
  expect(result).toMatchObject({ ok: true, result: { status: 'batch', inspections: Array.from({ length: 2 }, () => ({
    status: 'answered',
    inspection: { type: 'unavailable', reason: 'unsupported_session' },
  })) } });
  expect(get.mock.calls.filter(([url]) => url === sessionUrl)).toHaveLength(1);
});

it('preserves invitation token guidance at actions invoke dispatch', async () => {
  const token = 'a'.repeat(43);
  const output: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output.push(String(chunk));
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  await handleActionsCommand(['invoke', 'teams.invitations.accept', '--input-json',
    JSON.stringify({ v: 1, token: `https://app.example/join/${token}?target=opaque&targetBinding=binding` }), '--json']);
  expect(JSON.parse(output.join(''))).toMatchObject({ ok: false, error: {
    code: 'invitation_token_expected', message: expect.stringContaining('open the link in the app'),
  } });
  expect(output.join('')).not.toContain(token);
});

it.each([
  ['the missing placement of a cloud start', { configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
    permissionIntent: { value: null, updatedAtMs: 0 }, options: {}, providerEnvironment: {} } },
    'sessionPlacement: Cloud Sessions require a controller with no Project file transfer (projectFiles: { "kind": "none" })'],
  ['a misspelled field', { sesionPlacement: { kind: 'private-value' } }, 'Unrecognized input fields: sesionPlacement'],
])('says at actions invoke dispatch what is wrong with %s', async (_name, input, message) => {
  const output: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output.push(String(chunk));
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  await handleActionsCommand(['invoke', 'session.spawn_new', '--input-json', JSON.stringify({
    creationKey: 'cloud-start', executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'managed' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } }, initialInput: { text: 'Start' }, ...input }), '--json']);
  expect(JSON.parse(output.join(''))).toMatchObject({ ok: false, error: { message: expect.stringContaining(message) } });
  expect(output.join('')).not.toContain('private-value');
});

it('returns the app route when a noninteractive CLI reopens an Agent command secret request', async () => {
  let approval: ApprovalRequest | null = null;
  const executor = createActionExecutor({
    approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'command-secret-approval' }; },
    approvalsGet: async () => approval,
    approvalsUpdate: async () => { throw new Error('Pending request was mutated'); },
    resolveSessionSecretRequestTarget: () => ({ machineId: 'target-machine', instanceKey: 'live-instance',
      onUnavailable: async () => true,
      deliver: async () => { throw new Error('Unexpected private delivery'); } }),
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'approval.request.decide': ['cli'] } }),
  });
  const opened = await executor.execute('secrets.request', { purpose: 'Read an authorized test value',
    delivery: { kind: 'session_commands', variable: 'API_TOKEN' } }, {
    surface: 'agent', authority: 'account_automation', runtimeAccountId: 'owner',
    serverId: 'home', serverIdentityId: 'srv_verified_home', defaultSessionMachineId: 'target-machine',
    actionRequestId: 'secret-request', actionCaller: { kind: 'session', sessionId: 'live-session', starterDepth: 0, turnDepth: 0 },
  });
  expect(opened).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'command-secret-approval' } });

  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  await handleActionsCommand(['invoke', 'approval.request.decide', '--input-json',
    JSON.stringify({ artifactId: 'command-secret-approval', decision: 'approve' }), '--json'], {
    readCredentialsFn: async () => credentials('stored_session'),
    createExecutorFn: () => ({ execute: (id, input, context) => executor.execute(id, input, {
      ...context, authority: 'present_user', runtimeAccountId: 'owner', serverId: 'home',
      serverIdentityId: 'srv_verified_home', actionCaller: { kind: 'host' },
    }), resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
  });
  expect(JSON.parse(output), output).toMatchObject({ ok: true, kind: 'actions_invoke', data: {
    kind: 'approval_request_created', artifactId: 'command-secret-approval', actionId: 'secrets.request', approveIn: 'app',
  } });
  expect(approval).toMatchObject({ status: 'open' });
});

it('does not offer confidential continuation for an invalid approval receipt', async () => {
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  const result = {
    kind: 'approval_request_created', artifactId: 'unverified-approval',
    actionId: 'secrets.request', approvalProfile: false,
  };
  await handleActionsCommand(['invoke', 'secrets.request', '--input-json',
    JSON.stringify({ purpose: 'Read an authorized test value', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } }),
    '--session-id', 'live-session', '--json'], {
    readCredentialsFn: async () => credentials('stored_session'),
    createExecutorFn: () => ({
      execute: async () => ({ ok: true, result }),
      resolveSessionTarget: async () => ({ ok: true, sessionId: 'live-session' }),
    }),
  });
  expect(JSON.parse(output)).toMatchObject({ ok: true, data: result });
  expect(JSON.parse(output).data).not.toHaveProperty('approveIn');
});

it.each([
  ['machine', false, 'friend'], ['machine', true, 'friend'], ['account', true, undefined],
] as const)('names the chosen computer in a Provider switch for scope %s (enabled %s) before it is reviewed', async (scope, enabled, machineId) => {
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  const input = { action: 'setEnabled', scope, enabled, connectionId: 'pc_mine' };
  let reviewed: unknown;
  await handleActionsCommand(['invoke', 'providers.connections.enabled.set', '--machine-id', 'friend',
    '--input-json', JSON.stringify(input), '--json'], {
    readCredentialsFn: async () => credentials('stored_session'),
    createExecutorFn: () => ({
      execute: async (_actionId, value) => { reviewed = value; return { ok: true, result: { status: 'success' } }; },
      resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); },
    }),
  });
  expect(reviewed, output).toEqual({ ...input, ...(machineId ? { machineId } : {}) });
});

describe('public Action failure evidence', () => {
  it('preserves the managed purpose-binding ownership issue at invoke output', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await handleActionsCommand(['invoke', 'providers.connections.update', '--input-json', JSON.stringify({
      action: 'update', connectionId: 'pc_managed', machineId: 'machine-a', expectedRevision: 1,
      deployment: { kind: 'managedLocal', purposeBindingDefaults: {
        upstream: { kind: 'team_resource', teamId: 'team-a',
          selection: { source: 'team_resource', resourceId: 'resource-a', deliveryMode: 'brokered' } },
      } },
    }), '--json']);

    expect(JSON.parse(output)).toMatchObject({ ok: false, error: {
      code: 'invalid_parameters',
      message: expect.stringContaining('connected account or group owned by the Account'),
      details: { issues: [{
        code: 'managed_purpose_bindings_invalid',
        path: ['deployment', 'purposeBindingDefaults', 'upstream'],
      }] },
    } });
    expect(output).not.toContain('resource-a');
  });

  it.each(['failed', 'executed'] as const)('projects a %s plugin approval decision at the CLI boundary', async status => {
    const failure = { errorCode: 'plugin_change_failed', error: 'Plugin requires installation review before it can be enabled',
      failureCause: { phase: 'plugins.change.apply', errorClass: 'Error', errorCode: null, httpStatus: null } } as const;
    const request: ApprovalRequest = {
      v: 2, status, createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      actionId: 'plugins.enable', actionArgs: { pluginId: 'acme.development-removal' }, summary: 'Enable plugin',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId: 'plugins.enable', requestId: 'enable-request' },
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: status === 'failed' ? { ok: false, executedAtMs: 2, ...failure } : { ok: true, executedAtMs: 2 },
    };
    const { executor } = createCliActionExecutorHarness({ token: 'test-account', sessionId: '', mode: 'plain', ctx: null, serverId: 'home' }, {
      approvalsGet: async () => request,
      approvalsUpdate: async () => { throw new Error('Attempted to update a settled approval'); },
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'approval.request.decide': ['cli'] } }),
    });
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await handleActionsCommand(['invoke', 'approval.request.decide', '--input-json',
      JSON.stringify({ artifactId: 'plugin-approval', decision: 'approve' }), '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ execute: (id, input, context) => executor.execute(id, input, {
        ...context, authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' },
      }), resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
    });
    if (status === 'failed') {
      expect(JSON.parse(output), output).toMatchObject({ ok: false, kind: 'actions_invoke', error: {
        code: failure.errorCode, message: failure.error, failureCause: failure.failureCause,
      } });
      expect(process.exitCode).toBe(1);
    } else {
      expect(JSON.parse(output), output).toMatchObject({ ok: true, kind: 'actions_invoke', data: { status } });
    }
  });

  it.each([
    { actionId: 'deployments.rollback', input: { serverId: 'home', environmentId: 'environment' }, missing: 'deploymentId' },
    { actionId: 'deployments.teardown', input: { serverId: 'home', environmentId: 'environment', mode: 'preview' }, missing: 'reason' },
  ])('preserves $actionId missing-field diagnostics at invoke output', async ({ actionId, input, missing }) => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(input), '--json']);
    expect(JSON.parse(output)).toMatchObject({ ok: false, error: {
      code: 'invalid_parameters', message: expect.stringContaining(missing),
      details: { issues: expect.arrayContaining([expect.objectContaining({
        code: actionId === 'deployments.teardown' ? 'invalid_value' : 'invalid_type', path: [missing],
      })]) },
    } });
  });

  it('preserves canonical Action input diagnostics for a malformed Workflow projection', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const readCredentialsFn = vi.fn();
    await handleActionsCommand(['invoke', 'workflow.run.list', '--input-json', '{"projection":"unsupported"}', '--json'], { readCredentialsFn });
    expect(JSON.parse(output)).toMatchObject({ ok: false, error: {
      code: 'invalid_parameters',
      details: { issues: expect.arrayContaining([expect.objectContaining({ path: ['projection'] })]) },
    } });
    expect(readCredentialsFn).not.toHaveBeenCalled();
  });

  it.each([
    { cooperation: 'cooperative', prepared: false },
    { cooperation: 'noncooperative', prepared: false },
    { cooperation: 'noncooperative', prepared: true },
  ] as const)('returns control with a Request ID when a $cooperation Action is cancelled (prepared=$prepared)', async ({ cooperation, prepared }) => {
    const closed = createDeferred<void>();
    let requestOpened = false;
    let providerClosed = false;
    const provider = createServer((_request, response) => {
      requestOpened = true;
      response.once('close', () => { providerClosed = true; closed.resolve(); });
      response.flushHeaders();
      response.write('held');
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Missing provider address');
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
      manifest: createPluginManifestV2Fixture({ id: 'acme.cancel-read', contributes: { actions: [{
        id: 'read', title: 'Read held provider', ...(cooperation === 'cooperative' ? { readOnly: true } : {}), dangerLevel: 'safe',
        scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' },
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      }] } }),
      files: { 'daemon.mjs': `export function activate(api) {
        api.actions.register('read', async (_input, context) => {
          const response = await fetch('http://127.0.0.1:${address.port}', ${cooperation === 'cooperative' ? '{ signal: context.signal }' : '{}'});
          return await response.text();
        });
      }` },
    }] });
    const executor = createCliActionExecutor({ token: 'token', sessionId: 'cli-global', mode: 'plain', ctx: null,
      pluginActionExecutionOwner: 'current_process',
      listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
        tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: fixture.controller }),
      }),
      invokeContributedAction: createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: options => acquireExecutableAuthoritativePluginRuntimeRegistryLease({
          ...options, controller: fixture.controller,
        }),
      }),
    });
    const caller = new AbortController();
    let settled = false;
    const pending = handleActionsCommand(['invoke', 'action.invoke', '--input-json', JSON.stringify({
      action: { pluginId: 'acme.cancel-read', localId: 'read' }, input: {},
    }), '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ execute: prepared ? async (actionId, input, context) => {
        const invocation = await executor.prepare(actionId, input, context);
        return invocation.kind === 'ready' ? await invocation.invocation.run() : invocation.result;
      } : executor.execute,
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
    }, caller.signal).then(() => { settled = true; });
    try {
      await vi.waitFor(() => expect({ requestOpened, output }).toEqual({ requestOpened: true, output: '' }), { timeout: 10_000 });
      caller.abort(new Error('Command interrupted by SIGINT'));
      await vi.waitFor(() => expect(settled).toBe(true));
      expect(JSON.parse(output)).toMatchObject({ ok: false, error: {
        code: 'cancelled', requestId: expect.any(String), details: { outcome: 'unknown' },
      } });
      if (cooperation === 'cooperative') await closed.promise;
      else expect(providerClosed).toBe(false);
    } finally {
      provider.closeAllConnections();
      await pending;
      await fixture.dispose();
      await new Promise<void>((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each([
    { json: false, phase: 'preview' }, { json: true, phase: 'preview' },
    { json: false, phase: 'set' }, { json: true, phase: 'set' },
  ] as const)('explains a Machine setup prerequisite in CLI output ($phase, json=$json)', async ({ json, phase }) => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await seedTestServerProfile({ id: 'acl-home', homeId: 'srv_acl_home', serverUrl: 'https://acl-home.example' });
    const reasonCode = phase === 'preview' ? 'native_check_unavailable' : 'native_effect_failed';
    const result = { ...(phase === 'preview'
      ? { kind: 'unavailable', status: { kind: 'unavailable', code: 'provisioning_unavailable' } }
      : { kind: 'failed', code: 'denied', operationId: 'missing-acl' }),
      setup: { outcome: 'not_applied', reasonCode, failure: { kind: reasonCode,
        reason: 'required_fact_unavailable', requiredFact: 'commandExecutable',
        remedy: 'Install the acl package on this Machine, then try again.' } } } as const;
    const actionsSettings = setScopedActionApprovalPreference({ actionId: 'machines.agentIsolation.set',
      scope: { kind: 'machine', machineId: 'machine-1' }, surface: 'cli', mode: 'waived',
      settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
    // The host policy snapshot and Machine RPC are boundaries; CLI admission and output stay real.
    const executor = createCliActionExecutorHarness({ token: 'token', sessionId: 'cli-acl', mode: 'plain', ctx: null,
      actionsSettingsProvider: { getActionsSettings: () => actionsSettings } }, {
      ...createUnavailableActionTransportDeps(), machineAgentIsolationAction: async () => result,
    }).executor;
    await handleActionsCommand(['invoke', `machines.agentIsolation.${phase}`, '--server-id', 'acl-home',
      '--input-json', JSON.stringify({ machineId: 'machine-1', enabled: true, memberProvisioning: 'linuxUsersV1',
        ...(phase === 'set' ? { expectedPolicy: { enabled: false }, expectedMetadataVersion: 1, expectedPlanDigest: 'reviewed' } : {}) }),
      ...(json ? ['--json'] : [])], {
      readCredentialsForServerIdFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async sessionId => ({ ok: true as const, sessionId }) }),
    });
    const printed = JSON.parse(output);
    expect(json ? printed.data : printed).toMatchObject(result);
  });
  it.each(['connectedServices.quota.get', 'machines.agents.list', 'session.open'] as const)(
    'keeps the typed cause and caller request ID through %s', async actionId => {
      let output = '';
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
        output += String(chunk);
        const callback = args.find(argument => typeof argument === 'function');
        if (typeof callback === 'function') callback();
        return true;
      });
      await seedTestServerProfile({ id: 'failure-home', homeId: 'srv_failure_home', serverUrl: 'https://failure-home.example' });
      const stored = credentials('stored_session');
      const code = actionId === 'connectedServices.quota.get'
        ? 'account_encryption_currentness_unavailable' : actionId === 'session.open' ? 'session_archived' : 'machine_inventory_unavailable';
      // HTTP and Machine RPC are the boundaries. Keep the real quota reader,
      // Machine adapter, Action executor and public CLI projection below them.
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (actionId !== 'session.open') throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
        if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        return { status: 200, data: { session: createSessionRecordFixture({ id: 'c111111111111111111111111',
          active: false, archivedAt: 10, encryptionMode: 'plain', machineId: 'machine-1',
          metadata: JSON.stringify({ path: '/repo', machineId: 'machine-1', flavor: 'codex' }),
        }) } };
      });
      if (actionId === 'machines.agents.list') {
        // Capability detection spends Home admission even for the local Machine.
        vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async ({ method }) => {
          expect(method).toBe(RPC_METHODS.CAPABILITIES_DETECT);
          throw createRpcCallError({ error: 'Inventory unavailable', errorCode: code,
            failureCause: { phase: 'capabilities.detect', errorClass: 'RpcError', errorCode: code, httpStatus: null } });
        });
      }
      const executor = createActionExecutor(createCliActionDeps({
        token: stored.token, credentials: stored, sessionId: '', mode: 'plain', ctx: null,
        serverId: 'failure-home', serverHttpBaseUrl: 'https://failure-home.example',
        machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async method => {
          if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {},
              agentsById: { codex: { id: 'codex', title: 'Codex',
                capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } } } } };
          }
          throw new Error(`Unexpected direct Machine RPC: ${method}`);
        } },
      }));
      const input = actionId === 'connectedServices.quota.get'
        ? { source: { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'fixture-account' } } }
        : actionId === 'session.open' ? { sessionId: 'c111111111111111111111111', intent: 'resume' }
        : { machineId: 'machine-1', agentId: 'codex' };
      await handleActionsCommand(['invoke', actionId, '--server-id', 'failure-home', '--input-json', JSON.stringify(input),
        '--request-id', 'fixture-public-failure', '--json'], {
        readCredentialsForServerIdFn: async () => stored,
        createExecutorFn: () => ({ ...executor, resolveSessionTarget: async sessionId => ({ ok: true as const, sessionId }) }),
      });
      expect(JSON.parse(output)).toMatchObject({ ok: false, error: {
        code: actionId === 'connectedServices.quota.get' ? 'action_failed' : code, requestId: 'fixture-public-failure',
        ...(actionId === 'session.open' ? {} : { failureCause: {
          phase: actionId === 'machines.agents.list' ? 'capabilities.detect' : 'dispatch', errorCode: code,
        } }),
      } });
      expect(process.exitCode).toBe(1);
    },
  );
});

function credentials(provenance: 'api_token' | 'stored_session'): StoredCredentials {
  return { token: 'token', encryption: null, credentialProvenance: provenance };
}

function finiteDeploymentTransport(submit: NonNullable<ActionExecutorDeps['deploymentAction']>) {
  const transport: NonNullable<ActionExecutorDeps['deploymentAction']> = async (actionId, input, context) => {
    if (actionId !== 'deployments.environments.get') return submit(actionId, input, context);
    if (!('environmentId' in input)) throw new Error('Expected Environment');
    return DeploymentEnvironmentGetResultV1Schema.parse({ ok: true,
      environment: createDeploymentEnvironmentHeaderV1({ id: input.environmentId, serverId: input.serverId, projectSourceId: 'source',
        owner: { kind: 'account', accountId: 'account' }, controllerMachineId: 'controller', contentArtifactId: 'content',
        capabilities: { editData: false, role: 'manager', read: true, deploy: true, manage: true,
          manageBindings: true, manageTargets: true, delete: true } }), targetLinks: [] });
  };
  return transport;
}

function finiteDeploymentExecutor(submit: NonNullable<ActionExecutorDeps['deploymentAction']>) {
  const transport = finiteDeploymentTransport(submit);
  return createCliActionExecutorHarness({ token: 'token', sessionId: '', mode: 'plain', ctx: null, serverId: 'home' }, {
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"teams.invitations.accept": Object.keys(ActionSurfaceSchema.shape), "deployments.rollback": Object.keys(ActionSurfaceSchema.shape), "deployments.teardown": Object.keys(ActionSurfaceSchema.shape), "action.invoke": Object.keys(ActionSurfaceSchema.shape), "machines.agentIsolation.set": Object.keys(ActionSurfaceSchema.shape), "connectedServices.quota.get": Object.keys(ActionSurfaceSchema.shape), "machines.agents.list": Object.keys(ActionSurfaceSchema.shape), "session.open": Object.keys(ActionSurfaceSchema.shape), "deployments.environments.get": Object.keys(ActionSurfaceSchema.shape), "browser.diagnostics.snapshot": Object.keys(ActionSurfaceSchema.shape), "projects.open": Object.keys(ActionSurfaceSchema.shape), "projects.script.run": Object.keys(ActionSurfaceSchema.shape), "deployments.deploy": Object.keys(ActionSurfaceSchema.shape), "action.operations.get": Object.keys(ActionSurfaceSchema.shape), "session.goal.get": Object.keys(ActionSurfaceSchema.shape), "account.apiTokens.list": Object.keys(ActionSurfaceSchema.shape), "account.apiTokens.revoke": Object.keys(ActionSurfaceSchema.shape), "account.apiTokens.revokeAll": Object.keys(ActionSurfaceSchema.shape), "approval.request.decide": Object.keys(ActionSurfaceSchema.shape), "account.apiTokens.create": Object.keys(ActionSurfaceSchema.shape), "daemon.filesystem.upload": Object.keys(ActionSurfaceSchema.shape), "memory.search": Object.keys(ActionSurfaceSchema.shape), "workflow.run.start": Object.keys(ActionSurfaceSchema.shape), "deployments.domains.add": Object.keys(ActionSurfaceSchema.shape), "session.list": Object.keys(ActionSurfaceSchema.shape), "home.public_profiles.restrict": Object.keys(ActionSurfaceSchema.shape), "machines.list": Object.keys(ActionSurfaceSchema.shape), "action.spec.search": Object.keys(ActionSurfaceSchema.shape), "action.spec.get": Object.keys(ActionSurfaceSchema.shape), "teams.identity.connections.list": Object.keys(ActionSurfaceSchema.shape), "identity.providers.list": Object.keys(ActionSurfaceSchema.shape), "session.status.get": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), deploymentAction: transport,
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(transport) }).executor;
}

function contributedActionDefinition() {
  return {
    kindVersion: 1,
    id: 'example.plugin/actions/do-work',
    title: 'Do work',
    description: 'Runs the contributed operation.',
    safety: 'danger',
    placements: [],
    slash: null,
    bindings: null,
    examples: { mcp: { argsExample: '{"note":"Review this","mode":"safe"}' } },
    surfaces: { ui: false, voice: false, agent: false, mcp: false, cli: true, rpc: false, api: true, plugin: true },
    inputHints: {
      title: 'Do work',
      fields: [
        { path: 'note', title: 'Note', widget: 'text', required: true },
        {
          path: 'mode',
          title: 'Mode',
          widget: 'select',
          options: [
            { value: 'safe', label: 'Safe' },
            { value: 'fast', label: 'Fast' },
          ],
        },
        {
          path: 'attempts',
          title: 'Attempts',
          widget: 'integer',
          requiredWhen: { op: 'eq', path: 'mode', value: 'fast' },
        },
      ],
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        note: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: ['safe', 'fast'] },
        attempts: { type: 'integer', minimum: 1, maximum: 5 },
        config: { type: 'object' },
      },
      required: ['note'],
    },
  } as const;
}

it('explains an unchecked deployment address when Home refuses to save a version', async () => {
  const actionId = DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1;
  const serverId = 'version-home';
  const homeId = 'srv_version_home';
  const serverUrl = 'https://version-home.example';
  const environmentId = 'staging';
  const key = 'offer';
  const requestId = 'version-save';
  const reason = DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1;
  const errorCode = 'deployment_access_denied';
  const refusal = { ok: false, error: errorCode, errorCode, details: { reason } };
  const storedCredentials = credentials('stored_session');
  await seedTestServerProfile({ id: serverId, homeId, serverUrl });
  const home = Fastify();
  let response: 'saved' | 'unchecked' | 'denied' = 'saved';
  home.post(deploymentVersionWriteHttpPathV1(actionId), async (_request, reply) => {
    if (response === 'saved') return { environmentId, key, revision: 1 };
    return reply.code(403).send(response === 'unchecked' ? refusal : { ok: false, error: errorCode });
  });
  const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: serverUrl });
  onTestFinished(async () => { restoreHttp(); await home.close(); });
  const transport = finiteDeploymentTransport(async () => { throw new Error('Expected only the Environment read'); });
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] } }),
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(transport),
    homeDomainAction: createAccountServerActionDeps({
      token: storedCredentials.token, credentials: storedCredentials, serverId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl,
    }).homeDomainAction,
  });
  const deps = {
    readCredentialsForServerIdFn: async () => storedCredentials,
    createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
  };
  const argv = ['invoke', actionId, '--server-id', serverId, '--request-id', requestId, '--input-json', JSON.stringify({
    serverId: homeId, environmentId, key, expectedRevision: null,
    serving: { versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } }],
      originalVersionId: 'a', rules: [], allowedOrigins: ['https://visitors.example.test'] },
    originDomains: [{ origin: 'https://visitors.example.test', domainId: 'test-domain' }],
  })];
  const output = captureStdoutJsonOutput<unknown>();
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);

  await handleActionsCommand([...argv, '--json'], deps);
  expect(output.json(), output.chunks.join('')).toMatchObject({ ok: true, data: { environmentId, key, revision: 1 } });

  response = 'unchecked';
  output.chunks.length = 0;
  await handleActionsCommand([...argv, '--json'], deps);
  expect(output.chunks.join('')).toBe(JSON.stringify({
    v: 1, ok: false, kind: 'actions_invoke',
    error: { code: errorCode, requestId, message: errorCode, details: refusal, effectAttempted: false },
  }) + '\n');
  expect(process.exitCode).toBe(1);

  stderr.mockClear();
  await handleActionsCommand(argv, deps);
  const terminal = stderr.mock.calls.flat().join(' ');
  expect(process.exitCode).toBe(1);
  expect(terminal).toContain('No effect attempted');
  expect(terminal).toContain(DEPLOYMENT_RECOVERY_SENTENCES_V1[reason].remedy);

  response = 'denied';
  stderr.mockClear();
  await handleActionsCommand(argv, deps);
  expect(stderr.mock.calls.flat().join(' ')).toContain(DEPLOYMENT_RECOVERY_SENTENCES_V1[errorCode].remedy);
});

describe('actions root command', () => {
  it.each([false, true])('reads a settled forwarded approval without collecting it again (yes: %s)', async yes => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    approvalTerminal.promptInput.mockClear();
    const input = { browserSessionId: 'session', viewId: 'view' };
    const receipt = { v: 1, machineId: 'machine', generatedAt: 1, refreshState: 'idle', events: [], diagnostics: [] };
    // Another surface may have completed the approval before this terminal
    // decides it. Artifact persistence and the browser daemon are boundaries.
    const request: ApprovalRequest = { v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'browser.diagnostics.snapshot',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId: 'browser.diagnostics.snapshot', requestId: 'browser-request' },
      actionArgs: input, summary: 'Browser diagnostics', decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { ok: true, effectAttempted: true, executedAtMs: 2, result: receipt } };
    const native = vi.fn(async () => ({ kind: 'approval_request_created', artifactId: 'cli-forwarded', actionId: request.actionId }));
    const stored: StoredCredentials = { ...credentials('stored_session'),
      token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature` };
    const artifact = { id: 'cli-forwarded', ownerAccountId: 'account', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/artifacts/cli-forwarded') return { status: 200, data: artifact };
      throw new Error(`Unexpected forwarded-approval Home read: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (new URL(String(url)).pathname === '/v1/artifacts/read') return artifactReadResponse(body,
        id => id === artifact.id ? artifact : null);
      throw new Error('Unexpected forwarded-approval Home write');
    });
    approvalTerminal.isInteractiveTerminal.mockReturnValueOnce(!yes);
    // Like the terminal, a question that is still open closes when the settled result arrives; nobody answers it.
    approvalTerminal.promptInput.mockImplementation(async (_message, options) => await new Promise<never>((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true });
    }));
    await handleActionsCommand(['invoke', request.actionId, '--input-json', JSON.stringify(input), ...(yes ? ['--yes'] : []), '--json'], {
      readCredentialsFn: async () => stored,
      // Full credentialed host owns person authority; only Home HTTP and the
      // browser daemon are substituted, including the already-settled receipt.
      createExecutorFn: params => ({ ...createCliActionExecutor({ ...params, token: stored.token, credentials: stored,
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://forwarded-home.test',
        runtimeActionExecute: native }),
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
    });
    expect(JSON.parse(output), output).toMatchObject({ ok: true, data: receipt });
    approvalTerminal.promptInput.mockImplementation(async () => 'yes');
    expect(native).toHaveBeenCalledOnce();
  });

  it.each([
    { mode: 'native', code: 'invalid_materialization', guidance: /review.*checkout/i },
    { mode: 'native', code: 'source_selection_changed', guidance: /review.*source/i },
    { mode: 'generic', code: 'invalid_materialization', guidance: /review.*checkout/i },
    { mode: 'generic-wait', code: 'source_selection_changed', guidance: /review.*source/i },
  ])('prints actionable Projects Open refusal $code in $mode', async ({ mode, code, guidance }) => {
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation((_chunk, ...args) => {
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await seedTestServerProfile({ id: 'open-home', homeId: 'srv_open_home', serverUrl: 'https://open-home.example' });
    const projectOpen = vi.fn(async () => ({ kind: 'refused' as const, code, effectAttempted: false }));
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({
        v: 1, ...context.actionsSettings,
        approvalWaivedSurfaces: { 'projects.open': Object.keys(ActionSurfaceSchema.shape) },
      }),
      projectsOpen: projectOpen,
    });
    const args = ['--server-id', 'open-home', '--input-json', JSON.stringify({
      serverId: 'srv_open_home', machineId: 'machine', source: { kind: 'folder', path: '/repo' },
      materialization: { kind: 'attach' },
    })];
    const deps = {
      readCredentialsForServerIdFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    };
    if (mode === 'native') {
      const [command] = compileActionCliCommands([{ spec: getActionSpec('projects.open'),
        binding: { path: ['projects', 'open'], visibility: 'canonical' } }]);
      if (!command) throw new Error('Missing native Projects Open command');
      await runCompiledActionCliCommand({ command, argv: ['projects', 'open', ...args], deps });
    } else {
      await handleActionsCommand(['invoke', 'projects.open', ...args, ...(mode === 'generic-wait' ? ['--wait'] : [])], deps);
    }
    expect(projectOpen).toHaveBeenCalledOnce();
    expect(stderr.mock.calls.flat().join(' ')).toMatch(guidance);
    expect(stderr.mock.calls.flat().join(' ')).toContain('No effect attempted');
    expect(process.exitCode).toBe(1);
  });

  it.each(['native', 'generic'] as const)('uses the given API token for a named Home, else its saved sign-in, in %s commands', async mode => {
    vi.spyOn(process.stdout, 'write').mockImplementation((_chunk, ...args) => {
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await seedTestServerProfile({ id: 'named-home', homeId: 'srv_named_home', serverUrl: 'https://named-home.example' });
    await writeStoredCredentialsForServerId('named-home', { token: 'saved-sign-in', encryption: null });
    const apiToken = `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`;
    const persistence = await vi.importActual<typeof import('@/persistence')>('@/persistence');
    credentialBoundary.readStoredCredentials.mockImplementation(persistence.readStoredCredentials);
    onTestFinished(() => { credentialBoundary.readStoredCredentials.mockImplementation(async () => null); });
    const used: unknown[] = [];
    const args = ['--server-id', 'named-home', '--input-json', JSON.stringify({
      serverId: 'srv_named_home', machineId: 'machine', source: { kind: 'folder', path: '/repo' },
      materialization: { kind: 'attach' },
    })];
    const run = async () => {
      const deps: Parameters<typeof handleActionsCommand>[1] = {
        createExecutorFn: params => ({
          execute: async () => {
            used.push([params.credentials.token, (await params.readCredentials?.())?.token]);
            return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
          },
          resolveSessionTarget: async () => { throw new Error('No Session'); },
        }),
      };
      if (mode === 'generic') return await handleActionsCommand(['invoke', 'projects.open', ...args], deps);
      const [command] = compileActionCliCommands([{ spec: getActionSpec('projects.open'),
        binding: { path: ['projects', 'open'], visibility: 'canonical' } }]);
      if (!command) throw new Error('Missing native Projects Open command');
      await runCompiledActionCliCommand({ command, argv: ['projects', 'open', ...args], deps });
    };
    await withCliApiToken(apiToken, run);
    await run();
    expect(used).toEqual([[apiToken, apiToken], ['saved-sign-in', 'saved-sign-in']]);
  });

  it('reports a Projects Open refusal without its own guidance as a failure', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await seedTestServerProfile({ id: 'home', homeId: 'srv_refused_home', serverUrl: 'https://refused-home.example' });
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({
        v: 1, ...context.actionsSettings,
        approvalWaivedSurfaces: { 'projects.open': Object.keys(ActionSurfaceSchema.shape) },
      }),
      projectsOpen: async () => ({ kind: 'refused' as const, code: 'COMMAND_FAILED', effectAttempted: true,
        failureCause: { phase: 'project_open.checkout_ref', errorClass: 'Error', errorCode: 'COMMAND_FAILED', httpStatus: null } }),
    });
    await handleActionsCommand(['invoke', 'projects.open', '--server-id', 'home', '--input-json', JSON.stringify({
      serverId: 'srv_refused_home', machineId: 'machine', source: { kind: 'folder', path: '/repo' },
      materialization: { kind: 'attach' },
    }), '--json'], {
      readCredentialsForServerIdFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    });
    expect(JSON.parse(output), output).toMatchObject({ ok: false, error: { code: 'COMMAND_FAILED',
      details: { kind: 'refused', effectAttempted: true },
      failureCause: { phase: 'project_open.checkout_ref' } } });
    expect(process.exitCode).toBe(1);
  });

  it('wait preserves a settled result from an Action that declares an operation', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await seedTestServerProfile({ id: 'home', homeId: 'srv_wait_home', serverUrl: 'https://wait-home.example' });
    const result = { kind: 'ambiguous' as const, candidates: [] };
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"projects.open": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(),
      projectsOpen: async () => result });
    await handleActionsCommand(['invoke', 'projects.open', '--server-id', 'home', '--input-json', JSON.stringify({
      serverId: 'srv_wait_home', machineId: 'machine', source: { kind: 'folder', path: '/repo' },
      materialization: { kind: 'attach' },
    }), '--wait', '--json'], {
      readCredentialsForServerIdFn: async () => credentials('api_token'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    });
    expect(JSON.parse(output), output).toMatchObject({ ok: true, data: result });
    expect(process.exitCode ?? 0).toBe(0);
  });

  it.each(['succeeded', 'resumed', 'held', 'deferred', 'deferred-other', 'uncertain', 'mismatched'] as const)('finite operation uses one owner wait for %s', async outcome => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const store = createActionOperationStore();
    const scope = { accountId: 'account', machineId: 'controller' };
    const actionId = outcome === 'deferred-other' ? 'projects.script.run' : 'deployments.deploy';
    store.create({ operationId: 'operation', actionId, scope,
      title: 'Deploy', cancellation: 'unsupported', inputIdentity: 'reviewed' });
    store.markRunning('operation');
    const receipt = { ok: true as const, environmentId: 'staging', revision: 2,
      deploymentId: 'deployment', deploymentRevision: 1, state: 'succeeded' as const };
    // Only the Machine RPC hop is substituted. The operation adapter, snapshot
    // producer, strict response schema, executor and CLI stay real.
    const rpc = vi.fn<ActionOperationMachineTransportV1>(async () => {
      if (outcome === 'resumed') store.updateProgress('operation', { kind: 'phase', phase: 'waiting_for_approval', label: 'Waiting' });
      if (outcome === 'succeeded' || outcome === 'resumed') store.succeed('operation', receipt);
      else if (outcome === 'deferred' || outcome === 'deferred-other') store.succeed('operation', { kind: 'approval_request_created', actionId, artifactId: 'approval' });
      else if (outcome === 'held') store.updateProgress('operation', { kind: 'phase', phase: 'waiting_for_approval', label: 'Waiting' });
      else store.updateObservation('operation', { kind: 'outcome_uncertain', code: 'outcome_unknown' });
      const operation = store.get(scope, 'operation');
      return { kind: 'found' as const, operation: outcome === 'mismatched' ? { ...operation, operationId: 'another-operation' } : operation };
    });
    const operationInputs: unknown[] = [];
    const executor = createCliActionExecutorHarness({ token: 'token', sessionId: '', mode: 'plain', ctx: null, serverId: 'home' }, {
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"projects.script.run": Object.keys(ActionSurfaceSchema.shape), "deployments.deploy": Object.keys(ActionSurfaceSchema.shape), "action.operations.get": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(),
      actionOperationAction: args => {
        operationInputs.push(args.input);
        return executeActionOperationActionV1({ ...args, transport: async request => rpc(request) });
      } }).executor;
    await handleActionsCommand(['invoke', 'action.operations.get', '--input-json', JSON.stringify({
      serverId: 'home', machineId: 'controller', operationId: 'operation',
    }), '--wait', '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    });
    const successful = outcome === 'succeeded' || outcome === 'resumed';
    const held = outcome === 'held' || outcome === 'deferred' || outcome === 'deferred-other';
    expect(process.exitCode ?? 0, output).toBe(successful ? 0 : held ? 3 : 5);
    expect(JSON.parse(output)).toMatchObject(successful ? { ok: true, data: receipt }
      : { ok: false, error: { code: held ? 'approval_waiting' : 'outcome_unknown' } });
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ payload: { operationId: 'operation', waitForTerminal: true } }));
    expect(operationInputs).toEqual([{ serverId: 'home', machineId: 'controller', operationId: 'operation', waitForTerminal: true }]);
  });

  it.each(['failed', 'setup'] as const)('waits on the recorded Project worker and reports %s', async outcome => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const workspace = { serverId: 'home', workspaceId: 'workspace', machineId: 'checkout-host', rootPath: '/repo' };
    const scope = { accountId: 'account', machineId: 'project-worker' };
    const actionId = PROJECT_SCRIPT_RUN_ACTION_ID_V1;
    const completionOptions = { resolveDynamicActionDefinition: resolveActionDefinitionForCliCompletion };
    const nameFlag = (await resolveCommandCompletionCandidates(
      ['actions', 'invoke', actionId, '--name'], completionOptions,
    )).find(flag => flag === '--name');
    expect(nameFlag).toBe('--name');
    const onFlag = (await resolveCommandCompletionCandidates(
      ['actions', 'invoke', actionId, nameFlag!, 'test', '--on'], completionOptions,
    )).find(flag => flag === '--on');
    expect(onFlag).toBe('--on');
    const operationId = 'project-command';
    const store = createActionOperationStore();
    store.create({ operationId, actionId, scope, title: 'Run script', cancellation: 'supported',
      domainRef: { kind: 'projectCommand', purpose: 'script', serverId: workspace.serverId,
        machineId: scope.machineId, workspaceRefId: workspace.workspaceId, cwd: workspace.rootPath } });
    const launched = store.get(scope, operationId);
    const execute = vi.fn(async (id: string, _input: unknown, _options: unknown) => {
      if (id === actionId) return { ok: true as const, result: { operation: launched } };
      if (id !== 'action.operations.get') throw new Error(`Unexpected Action: ${id}`);
      store.markRunning(operationId);
      if (outcome === 'setup') {
        store.updateProgress(operationId, { kind: 'phase', phase: 'setup', label: 'Setup' });
        store.updateSetupReview(operationId, { kind: 'pendingApproval', code: 'project_setup_consent_required',
          reviewedEffectDigest: 'reviewed-effect', reviewedEffect: { commands: ['setup'] } });
      } else {
        store.fail(operationId, { errorCode: 'command_failed', error: 'Script failed' });
      }
      return { ok: true as const, result: { kind: 'found', operation: store.get(scope, operationId) } };
    });
    await handleActionsCommand([
      'invoke', actionId, nameFlag!, 'test', onFlag!, scope.machineId,
      '--workspace-json', JSON.stringify(workspace), '--wait', '--json',
    ], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ execute, resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    });
    expect(process.exitCode ?? 0, output).toBe(outcome === 'setup' ? 3 : 1);
    expect(JSON.parse(output)).toMatchObject({ ok: false,
      error: { code: outcome === 'setup' ? 'approval_waiting' : 'command_failed' } });
    expect(execute.mock.calls).toEqual([
      [actionId, {
        workspace, selection: { kind: 'named', name: 'test' },
        choice: { kind: 'workers', destination: { kind: 'machine', machineId: scope.machineId } },
      }, expect.anything()],
      ['action.operations.get', { serverId: workspace.serverId, machineId: scope.machineId, operationId,
        waitForTerminal: true, includeSetupReview: true }, expect.anything()],
    ]);
  });

  it.each(['succeeded', 'held', 'missing', 'mismatched', 'home-alias', 'foreign-home', 'rollback'] as const)('finite pending submission observes its recorded host for %s', async outcome => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const addressHome = outcome === 'home-alias' ? 'srv_finite_home' : outcome === 'foreign-home' ? 'srv_foreign_home' : 'home';
    if (outcome === 'home-alias' || outcome === 'foreign-home') await seedTestServerProfile({
      id: 'home', homeId: 'srv_finite_home', serverUrl: 'https://finite-home.example',
    });
    const scope = { accountId: 'account', machineId: 'original-host' };
    const actionId = outcome === 'rollback' ? 'deployments.rollback' : 'deployments.deploy';
    const observed: unknown[] = [];
    const store = createActionOperationStore();
    store.create({ operationId: 'operation', actionId, scope,
      title: 'Deploy', cancellation: 'unsupported', inputIdentity: 'reviewed' });
    store.markRunning('operation');
    const receipt = { ok: true as const, environmentId: 'staging', revision: 2,
      deploymentId: 'deployment', deploymentRevision: 1, state: 'succeeded' as const };
    const submit = vi.fn(async () => ({ ok: true as const, environmentId: 'staging', revision: 2,
      kind: 'pending' as const, actionOperationId: 'operation', ...(outcome !== 'missing' ? { operation: {
        serverId: addressHome, machineId: 'original-host', operationId: outcome === 'mismatched' ? 'another-operation' : 'operation',
      } } : {}) }));
    const deployment = finiteDeploymentTransport(submit);
    const rpc = vi.fn<ActionOperationMachineTransportV1>(async request => {
      expect(request).toMatchObject({ serverId: addressHome, machineId: 'original-host',
        payload: { operationId: 'operation', waitForTerminal: true } });
      if (outcome === 'held') store.updateProgress('operation', { kind: 'phase', phase: 'waiting_for_approval', label: 'Waiting' });
      else store.succeed('operation', receipt);
      return { kind: 'found', operation: store.get(scope, 'operation') };
    });
    const executor = createCliActionExecutorHarness({ token: 'token', sessionId: '', mode: 'plain', ctx: null, serverId: 'home',
      serverIdentityId: await resolveServerProfileHomeIdentityId('home') ?? undefined }, {
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {[actionId]: Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(),
      // Current Environment metadata names a different controller. Only the
      // original returned operation address may select the observation host.
      deploymentAction: deployment,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deployment),
      actionOperationAction: args => { observed.push(args.input); return executeActionOperationActionV1({ ...args, transport: rpc }); } }).executor;
    await handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(outcome === 'rollback' ? {
      serverId: 'home', environmentId: 'staging', deploymentId: 'earlier', requestKey: 'run-1',
    } : {
      serverId: 'home', environmentId: 'staging', expectedRevision: 1, targetLinkId: 'target',
      expectedTargetLinkRevision: 1, contentArtifactId: 'content', contentHeaderVersion: 1,
      contentBodyVersion: 1, requestKey: 'run-1',
    }), '--wait', '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: () => ({ ...executor,
        resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    });
    const successful = outcome === 'succeeded' || outcome === 'home-alias' || outcome === 'rollback';
    expect(process.exitCode ?? 0, output).toBe(successful ? 0 : outcome === 'held' ? 3 : 5);
    expect(JSON.parse(output)).toMatchObject(successful ? { ok: true, data: receipt }
      : { ok: false, error: { code: outcome === 'held' ? 'approval_waiting' : 'outcome_unknown' } });
    expect(submit).toHaveBeenCalledOnce();
    // A token for one Environment can read only an operation it names the Environment for.
    if (successful) expect(observed).toEqual([expect.objectContaining({ operationId: 'operation', environmentId: 'staging' })]);
    expect(rpc).toHaveBeenCalledTimes(outcome === 'missing' || outcome === 'mismatched' || outcome === 'foreign-home' ? 0 : 1);
  });

  it.each([
    ['succeeded', 0, undefined],
    ['running_unverified', 0, undefined],
    ['failed', 1, 'deployment_failed'],
    ['cancelled', 1, 'cancelled'],
    ['waitingApproval', 1, 'invalid_action_output'],
    ['outcome_unknown', 5, 'outcome_unknown'],
    ['queued', 5, 'outcome_unknown'],
    ['running', 5, 'outcome_unknown'],
  ] as const)('finite deployment %s has exit %s without another submission', async (state, exitCode, code) => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const receipt = { ok: true as const, environmentId: 'staging', revision: 2,
      deploymentId: 'deployment', deploymentRevision: 1, state };
    // Deployment storage/effect transport is the system boundary; parsing,
    // Action admission and the CLI outcome projection remain real.
    const submit = vi.fn(async () => receipt);
    const executor = finiteDeploymentExecutor(submit);
    await handleActionsCommand(['invoke', 'deployments.deploy', '--input-json', JSON.stringify({
      serverId: 'home', environmentId: 'staging', expectedRevision: 1, targetLinkId: 'target',
      expectedTargetLinkRevision: 1, contentArtifactId: 'content', contentHeaderVersion: 1,
      contentBodyVersion: 1, requestKey: 'run-1',
    }), '--wait', '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    });
    expect(process.exitCode ?? 0, output).toBe(exitCode);
    expect(JSON.parse(output)).toMatchObject(code ? { ok: false, error: { code } } : { ok: true, data: receipt });
    expect(submit).toHaveBeenCalledOnce();
  });

  it('finite controller-offline failure keeps its typed remedy and exit distinct from Ask and failure', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const details = { role: 'controller' as const, machineIds: ['controller'], nextActions: ['start' as const] };
    const submit = vi.fn(async () => ({ ok: false as const, errorCode: 'machine_unavailable', error: 'machine_unavailable', details }));
    const executor = finiteDeploymentExecutor(submit);
    await handleActionsCommand(['invoke', 'deployments.deploy', '--input-json', JSON.stringify({
      serverId: 'home', environmentId: 'staging', expectedRevision: 1, targetLinkId: 'target',
      expectedTargetLinkRevision: 1, contentArtifactId: 'content', contentHeaderVersion: 1,
      contentBodyVersion: 1, requestKey: 'run-1',
    }), '--wait', '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('No Session'); } }),
    });
    expect(process.exitCode, output).toBe(4);
    expect(JSON.parse(output)).toMatchObject({ ok: false, error: { code: 'machine_unavailable', details } });
    expect(submit).toHaveBeenCalledOnce();
  });

  it.each([false, true])('opens a Session not already viewed by the signed-in client (exact Machine: %s)', async exactMachine => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sessionId = `c${'a'.repeat(24)}`;
    const stored = credentials('stored_session');
    const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
    const addressOwner = createCliActionExecutorFromCredentials({ credentials: stored, readCredentials: async () => stored });
    const opened: string[] = [];
    let severalClients = false;
    const { selectRpcTarget } = await import('../../../../server/sources/app/api/socket/rpc/rpcTargetSelection');
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      clientActionExecute: createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
        // Replace only the network hop; the real CLI, Action executor and
        // dispatcher must select the App without a mounted destination Session.
        callConnectedClientRpc: async (method, _request, options) => {
          if (method !== RPC_METHODS.UI_ACTION_EXECUTE) return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
          const receiver = (id: string) => ({ id, timeout: () => ({ emitWithAck: async () => {
            opened.push(sessionId);
            return { v: 1, execution: { ok: true, result: { status: 'opened', sessionId, serverId: 'home' } } };
          } }) });
          const selection = selectRpcTarget({ targets: severalClients ? [receiver('app-a'), receiver('app-b')] : [receiver('app-b')],
            answeringClient: options.answeringClient });
          if (selection.type === 'ambiguous') return { ok: false, errorCode: 'RPC_CLIENT_AMBIGUOUS', answeringClients: selection.clients };
          if (selection.type !== 'target') return { ok: false, errorCode: 'RPC_CLIENT_NOT_AVAILABLE' };
          options.onIssued();
          return { ok: true, result: await selection.target.timeout(0).emitWithAck('rpc-request', _request) };
        },
      })),
    });
    await handleActionsCommand(['invoke', 'session.open', '--input-json', JSON.stringify({ sessionId }),
      ...(exactMachine ? ['--machine-id', 'machine_1'] : []), '--json'], {
      readCredentialsFn: async () => stored,
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: addressOwner.resolveSessionTarget }),
    });
    expect(opened).toEqual([sessionId]);
    severalClients = true;
    await handleActionsCommand(['invoke', 'session.open', '--input-json', JSON.stringify({ sessionId }),
      '--client-id', 'app-b', ...(exactMachine ? ['--machine-id', 'machine_1'] : []), '--json'], {
      readCredentialsFn: async () => stored,
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: addressOwner.resolveSessionTarget }),
    });
    expect(opened, JSON.stringify(vi.mocked(console.log).mock.calls)).toEqual([sessionId, sessionId]);
    expect(process.exitCode ?? 0).toBe(0);
  });
  it.each(['invoke', 'friendly'] as const)('preserves native Goal failure evidence in the %s JSON envelope', async surface => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const goalControlFailure = SessionGoalControlFailureV1Schema.parse({ phase: 'native_effect' });
    // Session RPC is the system boundary; Action dispatch and both CLI adapters stay real.
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"session.goal.get": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      ...createUnavailableActionTransportDeps(),
      sessionGoalGet: async () => ({ ok: false, errorCode: 'codex_goal_thread_unavailable',
        error: 'codex_goal_thread_unavailable', goalControlFailure }),

    });
    const deps = {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ ...executor,
        resolveSessionTarget: async (sessionId: string) => ({ ok: true as const, sessionId }) }),
    };
    if (surface === 'invoke') {
      await handleActionsCommand(['invoke', 'session.goal.get', '--input-json',
        JSON.stringify({ sessionId: 'goal-session' }), '--json'], deps);
    } else {
      // Goal currently exposes generic invoke only; exercise the shared friendly
      // adapter with its real compiler and canonical Goal schema, without adding a command.
      const [command] = compileActionCliCommands([{ spec: getActionSpec('session.goal.get'),
        binding: { path: ['session', 'goal', 'get'], positionals: ['sessionId'], visibility: 'canonical' } }]);
      if (!command) throw new Error('Missing friendly Goal command');
      await runCompiledActionCliCommand({ command, argv: ['session', 'goal', 'get', 'goal-session', '--json'], deps });
    }
    expect(JSON.parse(output)).toEqual({ v: 1, ok: false,
      kind: surface === 'invoke' ? 'actions_invoke' : 'session_goal_get',
      error: { code: 'codex_goal_thread_unavailable', message: 'codex_goal_thread_unavailable',
        requestId: expect.any(String), goalControlFailure } });
    expect(process.exitCode).toBe(1);
  });

  it.each([
    { facet: { phase: 'provider_completion' }, expected: { phase: 'provider_completion' } },
    { facet: { phase: 'native_effect', nativeError: 'private native content' }, expected: undefined },
    { facet: { phase: 'unknown_native_phase' }, expected: undefined },
  ])('projects only closed Goal evidence from a nested friendly failure: $facet', async ({ facet, expected }) => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"session.goal.get": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      ...createUnavailableActionTransportDeps(),
      // The supported `code` failure spelling reaches the nested CLI normalizer
      // through a real Action success; native response data is a boundary.
      sessionGoalGet: async () => ({ ok: false, code: 'native_goal_refused', goalControlFailure: facet }),

    });
    const [command] = compileActionCliCommands([{ spec: getActionSpec('session.goal.get'),
      binding: { path: ['session', 'goal', 'get'], positionals: ['sessionId'], visibility: 'canonical' } }]);
    if (!command) throw new Error('Missing friendly Goal command');
    await runCompiledActionCliCommand({ command, argv: ['session', 'goal', 'get', 'goal-session', '--json'], deps: {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ ...executor,
        resolveSessionTarget: async (sessionId: string) => ({ ok: true as const, sessionId }) }),
    } });
    expect(JSON.parse(output)).toEqual({ v: 1, ok: false, kind: 'session_goal_get',
      error: { code: 'native_goal_refused', ...(expected ? { goalControlFailure: expected } : {}) } });
    expect(process.exitCode).toBe(1);
  });

  it.each(['account.apiTokens.list', 'account.apiTokens.revoke', 'account.apiTokens.revokeAll'] as const)(
    'admits %s through the generic command and the canonical approval owner', async actionId => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const coordinator = createBlockingApprovalCoordinator();
    const cancellation = new AbortController();
    let request: ApprovalRequest | null = null;
    const list = vi.fn(async () => ({ tokens: [] }));
    const revoke = vi.fn(async () => ({ revoked: true }));
    const revokeAll = vi.fn(async () => ({ revokedCount: 1 }));
    const { executor } = createCliActionExecutorHarness({ token: 'synthetic-account', sessionId: '', mode: 'plain', ctx: null }, {
      // Native Account HTTP and Artifact persistence are the system boundaries.
      accountApiTokensListAction: list, accountApiTokensRevokeAllAction: revokeAll,
      homeDomainAction: async request => {
        expect(request).toMatchObject({ actionId: 'account.apiTokens.revoke',
          input: { tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d' } });
        return await revoke();
      },
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['account.apiTokens.revoke']: { approvalRequiredSurfaces: Object.keys(ActionSurfaceSchema.shape) }, ['account.apiTokens.revokeAll']: { approvalRequiredSurfaces: Object.keys(ActionSurfaceSchema.shape) } } }),
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsCreate: async ({ request: value }) => { request = value; return { artifactId: 'cli-lifecycle-approval' }; },
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: value }) => { request = value; return { ok: true }; },
      approvalsWaitForDecision: async args => ({ ...await coordinator.waitForDecision(args), request: request! }),
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
    });
    const invoke = handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(
      actionId === 'account.apiTokens.revoke' ? { tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d' } : {}), '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ execute: (...[id, input, context]: Parameters<typeof executor.execute>) => executor.execute(id, input, {
        ...context, authority: 'present_user', runtimeAccountId: 'account-1', serverId: 'home-1', defaultSessionMachineId: 'token-machine',
      }), resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
    }, cancellation.signal);
    try {
      if (actionId !== 'account.apiTokens.list') {
        await vi.waitFor(() => expect(request).not.toBeNull());
        expect(revoke).not.toHaveBeenCalled(); expect(revokeAll).not.toHaveBeenCalled();
        expect(await executor.execute('approval.request.decide', { artifactId: 'cli-lifecycle-approval', decision: 'approve' }, {
          surface: 'ui', authority: 'present_user', serverId: 'home-1', actionCaller: { kind: 'host' },
        })).toMatchObject({ ok: true });
      }
      await invoke;
      expect(JSON.parse(output)).toMatchObject({ ok: true });
      expect((actionId === 'account.apiTokens.list' ? list : actionId === 'account.apiTokens.revoke' ? revoke : revokeAll))
        .toHaveBeenCalledOnce();
    } finally { cancellation.abort(); coordinator.dispose(); await invoke; }
  });
  it.each(['active', 'historical'] as const)('Pool deletion keeps the Account content admission contract with %s keys', async custody => {
    installAxiosRequestMethodAdapter();
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    const cancellation = new AbortController();
    const stored: StoredCredentials = { ...credentials('stored_session'),
      token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`,
      accountE2eeCustody: custody,
      encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) } };
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {
      serverIdentity: { serverIdentityId: 'srv_pool-home' },
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' },
    } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    const sockets = await createRequesterCurrentnessSocketHarness();
    sockets.server.on('connection', socket => {
      socket.on(SOCKET_RPC_EVENTS.REGISTER, packet => socket.emit(SOCKET_RPC_EVENTS.REGISTERED, packet));
      socket.on(SOCKET_RPC_EVENTS.CALL, (packet, ack) => {
        socket.emit(SOCKET_RPC_EVENTS.REQUEST, { ...packet, callerAuthority: 'present_user' },
          (result: unknown) => ack({ ok: true, result }));
      });
    });
    const home = Fastify();
    registerPlainArtifactRoutes(home, 'account-1');
    home.get('/v1/account/encryption/currentness', async () => ({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    }));
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: sockets.serverUrl });
    onTestFinished(async () => { cancellation.abort(); restoreHttp(); await home.close(); await sockets.close(); });
    let exists = true;
    home.post('/v1/machines/pools/get', async (_request, reply) => exists ? {
      pool: { id: poolId, name: { kind: 'available', label: { content: { t: 'plain', v: 'Workers' }, recipientEnvelope: null } },
        description: null, revision: 0, createdAt: 1, updatedAt: 1, members: [] },
      availability: { state: 'known', connectedCount: 0, enabledCount: 0 },
    } : reply.code(404).send({ code: 'pool_not_found' }));
    home.post('/v1/machines/pools/delete', async request => {
      const body = MachinePoolDeleteWireInputV1Schema.parse(request.body);
      if ('prepareDelete' in body) return { witness: 'reviewed-pool' };
      expect(body).toEqual({ poolId, expectedRevision: 0, expectedBrokerReferencesWitness: 'reviewed-pool' });
      exists = false;
      return { poolId, deleted: true };
    });
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1,
      actions: { ['machines.pools.delete']: { approvalRequiredSurfaces: ['cli'] } } } });
    const createExecutor = (params: Partial<Parameters<typeof createCliActionExecutor>[0]> = {}) => createCliActionExecutor({ ...params, token: stored.token, credentials: stored,
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home-1', serverIdentityId: 'srv_pool-home',
      serverHttpBaseUrl: sockets.serverUrl, runtimeActionMachineId: 'pool-machine',
      isApprovalExecutionOriginCurrent: createHostApprovalOriginCurrentness({ credentials: stored,
        serverId: 'home-1', serverApiUrl: sockets.serverUrl,
        resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: sockets.serverUrl, token: stored.token }),
        checkDaemonOrigin: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials: stored,
          machineId: 'pool-machine', serverId: 'home-1', serverApiUrl: sockets.serverUrl }),
      }),
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
      accountServerActionDeps: createAccountServerActionDeps({ token: stored.token, credentials: stored,
        serverId: 'home-1', serverIdentityId: 'srv_pool-home', serverHttpBaseUrl: sockets.serverUrl }) });
    const executor = createExecutor();
    if (custody === 'historical') {
      await expect(executor.execute('machines.pools.get', { poolId }, { surface: 'cli' }))
        .resolves.toMatchObject({ ok: true, result: { pool: { id: poolId, name: 'Workers' } } });
    }
    await handleActionsCommand(['invoke', 'machines.pools.delete', '--input-json',
      JSON.stringify({ poolId, expectedRevision: 0 }), '--yes', '--json'], {
      readCredentialsFn: async () => stored,
      createExecutorFn: params => ({ ...createExecutor(params),
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
    }, cancellation.signal);
    expect(JSON.parse(output), output).toMatchObject(custody === 'historical'
      ? { ok: true, data: { poolId, deleted: true } }
      : { ok: false, error: { code: 'account_mode_downgrade_unverified',
        failureCause: { errorCode: 'account_mode_downgrade_unverified' } } });
    expect(exists).toBe(custody === 'active');
  });

  it('refuses a filesystem byte transfer without local custody before reading credentials', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const readCredentialsFn = vi.fn(async () => credentials('stored_session'));
    await handleActionsCommand(['invoke', 'daemon.filesystem.upload', '--machine-id', 'machine-1', '--input-json', JSON.stringify({
      rootPath: '/repo', path: 'literal \n ', source: { sourceId: 'source-1', sizeBytes: 4 }, overwrite: false,
    }), '--json'], { readCredentialsFn });
    expect(JSON.parse(output)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(readCredentialsFn).not.toHaveBeenCalled();
  });
  it.each(['global', 'project'] as const)('dispatches %s mixed-corpus memory search through the real Action executor', async (type) => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find((argument) => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const result = { v: 1 as const, ok: true as const, hits: [], documents: { state: 'unavailable' as const } };
    // The daemon RPC is the system boundary; CLI parsing and Action admission remain real.
    const daemonMemorySearch = vi.fn(async () => result);
    const scope = type === 'project' ? { type, projectRef: { serverId: 'home', projectKey: 'payments' } } : { type };
    const query = { v: 1, query: 'decision', scope, mode: 'deep', corpora: ['sessions', 'documents'] };
    await handleActionsCommand(['invoke', 'memory.search', '--input-json', JSON.stringify({ machineId: 'machine_1', query }), '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({
        ...createCliActionExecutorHarness({ token: 'token', sessionId: '', mode: 'plain', ctx: null }, { daemonMemorySearch }).executor,
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); },
      }),
    });
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ ok: true, data: result });
    expect(daemonMemorySearch).toHaveBeenCalledWith({ machineId: 'machine_1', query, serverId: null });
  });

  it('carries standalone Workflow project selection as target context, never Action input', async () => {
    const execute = vi.fn(async () => ({ ok: true, result: { run: { id: 'run-1' }, admission: 'created' } }));
    await handleActionsCommand([
      'invoke', 'workflow.run.start',
      '--machine-id', 'machine-1',
      '--project-directory', '/repo/packages/app',
      '--workspace-ref-id', 'workspace-1',
      '--input-json', JSON.stringify({
        runId: '11111111-1111-4111-8111-111111111111',
        source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: ['work'] } },
      }),
      '--json',
    ], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: (() => ({ execute })) as any,
    });
    expect(execute).toHaveBeenCalledWith(
      'workflow.run.start',
      expect.not.objectContaining({ project: expect.anything() }),
      expect.objectContaining({
        externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: '/repo/packages/app', workspaceRefId: 'workspace-1' } },
      }),
    );
  });

  it('describes request ids as correlation unless the Action owns idempotency', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await handleActionsCommand(['--help']);

    const help = log.mock.calls.map(([value]) => String(value)).join('\n');
    expect(help).toContain('--request-id <id>');
    expect(help).toContain('Request correlation identifier');
    expect(help).not.toContain('Idempotency request identifier');
  });

  it.each([['deployments.deploy', true], ['deployments.domains.add', true], ['session.list', false], ['home.public_profiles.restrict', false]] as const)(
    'finite invocation help and parser agree for %s', async (actionId, supported) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const readCredentialsFn = vi.fn();
      await handleActionsCommand(['invoke', actionId, '--help'], { readCredentialsFn });
      expect(readCredentialsFn).not.toHaveBeenCalled();
      expect(log.mock.calls.flat().join('\n').includes('--wait')).toBe(supported);
      let output = '';
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
        output += String(chunk);
        const callback = args.find(argument => typeof argument === 'function');
        if (typeof callback === 'function') callback();
        return true;
      });
      await handleActionsCommand(['invoke', actionId, '--wait', '--unknown-option', '--json'], { readCredentialsFn });
      const envelope = JSON.parse(output);
      expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      const [reason, ...usage] = envelope.error.message.split('\n');
      expect(reason).toContain(`Unknown option: ${supported ? '--unknown-option' : '--wait'}`);
      expect(usage.join('\n').includes('--wait')).toBe(supported);
      expect(readCredentialsFn).not.toHaveBeenCalled();
    });

  it('shows help from a concrete subcommand without reading credentials', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const readCredentialsFn = vi.fn();

    await handleActionsCommand(['search', '--help'], { readCredentialsFn });

    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('happier actions search');
    expect(process.exitCode).toBeUndefined();
  });

  it('preserves canonical Action failure code, candidates, and details as expected exit 1', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: any, ...args: any[]) => {
      output += String(chunk); args.find((value) => typeof value === 'function')?.(); return true;
    }) as any);
    const execute = vi.fn(async () => ({ ok: false, errorCode: 'action_disabled', error: 'Disabled by policy', details: { policy: 'deny' } }));
    await handleActionsCommand(['get', 'machines.list', '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: (() => ({ execute })) as any,
    });
    expect(JSON.parse(output)).toMatchObject({
      ok: false,
      error: { code: 'action_disabled', message: 'Disabled by policy', details: { policy: 'deny' } },
    });
    expect(process.exitCode).toBe(1);
  });

  it('uses the real stored-credential source so a token-only PAT reaches public transport composition', async () => {
    credentialBoundary.readStoredCredentials.mockResolvedValue(credentials('api_token'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({ ok: true, result: { actionSpecs: [] } }));
    const createExecutorFn = vi.fn(() => ({ execute }));
    await handleActionsCommand(['search', 'machine', 'actions'], { createExecutorFn: createExecutorFn as any });
    expect(credentialBoundary.readStoredCredentials).toHaveBeenCalledOnce();
    expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({
      credentials: expect.objectContaining({ credentialProvenance: 'api_token' }),
      externalActionClient: true,
    }));
    expect(execute).toHaveBeenCalledWith(
      'action.spec.search',
      { query: 'machine actions' },
      expect.objectContaining({ surface: 'cli' }),
    );
  });

  it.each(['stored_session', 'api_token'] as const)('uses the same API surface for built-in and contributed invoke with %s credentials', async (provenance) => {
    vi.spyOn(process.stdout, 'write').mockImplementation(((...args: any[]) => { args.find((value) => typeof value === 'function')?.(); return true; }) as any);
    const execute = vi.fn(async (actionId: string, _input: unknown, _context: unknown) => actionId === 'action.spec.get'
      ? { ok: true as const, result: { actionSpec: contributedActionDefinition() } }
      : { ok: true as const, result: { invoked: true } });
    const deps = {
      readCredentialsFn: async () => credentials(provenance),
      createExecutorFn: (() => ({ execute })) as any,
    };
    await handleActionsCommand(['invoke', 'machines.list', '--input-json', '{}'], deps);
    await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--input-json', '{"note":"hi"}'], deps);
    expect(execute.mock.calls[0]).toEqual(['machines.list', {}, expect.objectContaining({
      surface: 'cli',
    })]);
    expect(execute.mock.calls[1]).toEqual([
      'action.spec.get',
      { id: 'example.plugin/actions/do-work', includeOutputSchema: false },
      expect.objectContaining({ surface: 'cli' }),
    ]);
    expect(execute.mock.calls[2]).toEqual(['action.invoke', {
      action: { pluginId: 'example.plugin', localId: 'do-work' }, input: { note: 'hi' },
    }, expect.objectContaining({ surface: 'cli' })]);
  });

  it.each([
    {
      actionId: 'teams.identity.connections.list',
      inputArgs: ['--v', '1', '--team-id', 'team_1'],
    },
    {
      actionId: 'identity.providers.list',
      inputArgs: [],
    },
  ])('does not let generic invoke bypass the exact-Home requirement for $actionId', async ({ actionId, inputArgs }) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const readCredentialsFn = vi.fn(async () => credentials('stored_session'));
    const createExecutorFn = vi.fn();

    await handleActionsCommand([
      'invoke',
      actionId,
      ...inputArgs,
    ], {
      readCredentialsFn,
      createExecutorFn: createExecutorFn as never,
    });

    expect(error.mock.calls.flat().join('\n')).toContain('--server-id');
    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(createExecutorFn).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it.each([
    { v: 1, ok: true, hits: [] },
    { v: 1, ok: false, errorCode: 'memory_disabled', error: 'Memory is disabled' },
  ])('preserves an admitted Action result unchanged when its own result contains ok=$ok', async (result) => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: any, ...args: any[]) => {
      output += String(chunk);
      args.find((value) => typeof value === 'function')?.();
      return true;
    }) as any);
    const execute = vi.fn(async () => ({ ok: true as const, result }));

    await handleActionsCommand([
      'invoke',
      'memory.search',
      '--input-json',
      '{"machineId":"machine_1","query":{"v":1,"query":"needle","scope":{"type":"global"},"mode":"hints"}}',
      '--json',
    ], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    expect(JSON.parse(output)).toEqual({
      v: 1,
      ok: true,
      kind: 'actions_invoke',
      data: result,
    });
    expect(process.exitCode).toBe(0);
  });

  it('accepts the Protocol request-id grammar instead of imposing a CLI-only ASCII subset', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(((...args: any[]) => {
      args.find((value) => typeof value === 'function')?.();
      return true;
    }) as any);
    const execute = vi.fn(async () => ({ ok: true as const, result: { invoked: true } }));

    await handleActionsCommand(['invoke', 'machines.list', '--request-id', 'corrélation-☃', '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    expect(execute).toHaveBeenCalledWith(
      'machines.list',
      {},
      expect.objectContaining({ actionRequestId: 'corrélation-☃' }),
    );
    expect(process.exitCode).toBe(0);
  });

  it('rejects a request id beyond the Protocol-owned limit', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: any, ...args: any[]) => {
      output += String(chunk);
      args.find((value) => typeof value === 'function')?.();
      return true;
    }) as any);
    const execute = vi.fn();

    await handleActionsCommand(['invoke', 'machines.list', '--request-id', 'x'.repeat(129), '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(JSON.parse(output)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(process.exitCode).toBe(1);
  });

  it('rejects request-id outer whitespace instead of silently changing the Protocol identity', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: any, ...args: any[]) => {
      output += String(chunk);
      args.find((value) => typeof value === 'function')?.();
      return true;
    }) as any);
    const execute = vi.fn();

    await handleActionsCommand(['invoke', 'machines.list', '--request-id', ' correlation ', '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(JSON.parse(output)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(process.exitCode).toBe(1);
  });

  it('emits a stable invalid_arguments JSON envelope for a missing option value', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: any, ...args: any[]) => {
      output += String(chunk);
      const callback = args.find((value) => typeof value === 'function');
      callback?.();
      return true;
    }) as any);
    await handleActionsCommand(['invoke', 'machines.list', '--input-json', '--json'], {
      readCredentialsFn: vi.fn(), createExecutorFn: vi.fn() as any,
    });
    expect(JSON.parse(output)).toMatchObject({ v: 1, ok: false, error: { code: 'invalid_arguments' } });
    expect(process.exitCode).toBe(1);
  });

  it.each(['stored_session', 'api_token'] as const)('binds an exact machine and uses canonical get input for %s credentials', async (provenance) => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({ ok: true, result: { actionSpec: { id: 'machines.list', title: 'Machines', inputSchema: {} } } }));
    const createExecutorFn = vi.fn(() => ({ execute }));
    await handleActionsCommand(['get', 'machines.list', '--machine-id', 'machine-1'], {
      readCredentialsFn: async () => credentials(provenance),
      createExecutorFn: createExecutorFn as any,
    });
    expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({ externalActionClient: true, machineId: 'machine-1' }));
    expect(execute).toHaveBeenCalledWith('action.spec.get', { id: 'machines.list' }, expect.objectContaining({
      surface: 'cli',
    }));
    expect(process.exitCode).toBeUndefined();
  });

  it('binds discovery credentials and endpoint to the same exact saved Home', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({ ok: true, result: { actionSpecs: [] } }));
    const createExecutorFn = vi.fn(() => ({ execute }));
    const readCredentialsFn = vi.fn();
    const readCredentialsForServerIdFn = vi.fn(async () => credentials('stored_session'));
    const getServerProfileFn = vi.fn(async () => ({
      id: 'home-a',
      name: 'Home A',
      serverUrl: 'https://home-a.example',
      webappUrl: 'https://home-a.example',
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: 1,
    }));

    await handleActionsCommand(
      ['search', 'machines', '--server-id', 'home-a'],
      {
        readCredentialsFn,
        readCredentialsForServerIdFn,
        getServerProfileFn,
        createExecutorFn: createExecutorFn as any,
      },
    );

    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(readCredentialsForServerIdFn).toHaveBeenCalledWith('home-a');
    expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({
      serverId: 'home-a',
      serverApiUrl: 'https://home-a.example',
      externalActionClient: true,
    }));
    expect(createExecutorFn).not.toHaveBeenCalledWith(expect.objectContaining({
      serverIdentityId: expect.anything(),
    }));
  });

  it('binds contributed discovery and invocation to one exact saved Home', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async (actionId: string, _input: unknown) => actionId === 'action.spec.get'
      ? { ok: true as const, result: { actionSpec: contributedActionDefinition() } }
      : { ok: true as const, result: { ok: true } });
    const createExecutorFn = vi.fn(() => ({ execute }));
    const readCredentialsFn = vi.fn();
    const readCredentialsForServerIdFn = vi.fn(async () => credentials('stored_session'));
    const profile = await seedTestServerProfile({
      id: 'profile-a', homeId: 'srv_home_stable_a', serverUrl: 'https://public-a.example',
      localServerUrl: 'http://127.0.0.1:5353',
    });
    const getServerProfileFn = vi.fn(async () => profile);

    await handleActionsCommand(
      ['invoke', 'example.plugin/actions/do-work', '--note', 'hi', '--server-id', 'profile-a'],
      {
        readCredentialsFn,
        readCredentialsForServerIdFn,
        getServerProfileFn: getServerProfileFn as any,
        createExecutorFn: createExecutorFn as any,
      },
    );

    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(readCredentialsForServerIdFn).toHaveBeenCalledWith('profile-a');
    expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({
      credentials: expect.objectContaining({ token: 'token' }),
      serverId: 'profile-a',
      serverIdentityId: 'srv_home_stable_a',
      serverApiUrl: 'http://127.0.0.1:5353',
      externalActionClient: true,
    }));
    expect(execute.mock.calls.map(([actionId]) => actionId)).toEqual(['action.spec.get', 'action.invoke']);
  });

  it.each([
    ['missing', ['--server-id']],
    ['duplicate', ['--server-id', 'home-a', '--server-id', 'home-b']],
  ] as const)('rejects a %s exact-Home selector before reading credentials', async (_case, selector) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const readCredentialsFn = vi.fn();
    const readCredentialsForServerIdFn = vi.fn();
    await handleActionsCommand(
      ['invoke', 'session.list', ...selector],
      { readCredentialsFn, readCredentialsForServerIdFn, createExecutorFn: vi.fn() as any },
    );
    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(readCredentialsForServerIdFn).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('reports an absent saved Home as an invalid Deploy selector', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const readCredentialsForServerIdFn = vi.fn();
    await handleActionsCommand(['invoke', 'deployments.deploy', '--server-id', 'absent-deploy-home',
      '--input-json', JSON.stringify({ serverId: 'home', environmentId: 'staging', expectedRevision: 1,
        targetLinkId: 'target', expectedTargetLinkRevision: 1, contentArtifactId: 'content',
        contentHeaderVersion: 1, contentBodyVersion: 1, requestKey: 'deploy-missing-home' }), '--json'],
      { readCredentialsForServerIdFn });
    expect(JSON.parse(output)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(process.exitCode).toBe(1);
    expect(readCredentialsForServerIdFn).not.toHaveBeenCalled();
  });

  it('rejects unknown options before reading credentials', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const readCredentialsFn = vi.fn(async () => credentials('stored_session'));
    await handleActionsCommand(['search', '--bogus'], { readCredentialsFn, createExecutorFn: vi.fn() as any });
    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('accepts ordinary Action fields without whole-input JSON', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async (_actionId: string, _input: unknown) => ({ ok: true, result: { sessions: [] } }));
    await handleActionsCommand(
      ['invoke', 'session.list', '--limit', '5', '--archived-only', '--json'],
      {
        readCredentialsFn: async () => credentials('api_token'),
        createExecutorFn: (() => ({ execute })) as any,
      },
    );
    expect(execute).toHaveBeenCalledTimes(1);
    const [actionId, input] = execute.mock.calls[0]!;
    expect(actionId).toBe('session.list');
    expect(input).toMatchObject({ limit: 5, archivedOnly: true });
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('reads a native transcript delta through a separate linked Session target', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const actionId = EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID;
    const request = {
      machineId: 'native-machine',
      agentId: 'claude',
      remoteSessionId: 'native-id',
      source: { kind: 'claudeConfig', configDir: '/fixture/claude' },
      cursor: 'native-cursor',
    };
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] } }),
      // The receiver is remote. Keep CLI parsing, dispatch and Action schema validation real.
      hostExternalSessionAction: async ({ input, context }) => {
        expect(input).toEqual(request);
        if (context.externalActionTarget?.kind !== 'session' || context.externalActionTarget.sessionId !== 'linked-exact') {
          return { ok: false, errorCode: 'target_required', error: 'target_required' };
        }
        return { ok: true, result: { ok: true, items: [], nextCursor: 'advanced-cursor', truncated: false } };
      },
    });
    await handleActionsCommand(['invoke', actionId, '--session-id', 'linked-prefix', '--input-json', JSON.stringify(request), '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async selector => {
        expect(selector).toBe('linked-prefix');
        return { ok: true, sessionId: 'linked-exact' };
      } }),
    });
    expect(JSON.parse(output)).toMatchObject({ ok: true, data: { nextCursor: 'advanced-cursor' } });
  });

  it('resolves a built-in invoke Session selector exactly once before execution', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({ ok: true as const, result: { active: true } }));
    const resolveSessionTarget = vi.fn(async () => ({ ok: true as const, sessionId: 'session_exact' }));
    await handleActionsCommand(['invoke', 'session.status.get', '--input-json', JSON.stringify({ sessionId: 'prefix' })], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: (() => ({ execute, resolveSessionTarget })) as any,
    });
    expect(resolveSessionTarget).toHaveBeenCalledOnce();
    expect(resolveSessionTarget).toHaveBeenCalledWith('prefix');
    expect(execute).toHaveBeenCalledWith(
      'session.status.get',
      expect.objectContaining({ sessionId: 'session_exact' }),
      expect.objectContaining({ defaultSessionId: 'session_exact' }),
    );
  });

  it('preserves typed ambiguous Session candidates and invokes no built-in effect', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: any, ...args: any[]) => {
      output += String(chunk); args.find((value) => typeof value === 'function')?.(); return true;
    }) as any);
    const execute = vi.fn();
    await handleActionsCommand(['invoke', 'session.status.get', '--input-json', JSON.stringify({ sessionId: 'ambiguous' }), '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: (() => ({
        execute,
        resolveSessionTarget: vi.fn(async () => ({ ok: false as const, code: 'ambiguous_session', candidates: ['a', 'b'] })),
      })) as any,
    });
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.parse(output)).toMatchObject({
      ok: false,
      error: { code: 'ambiguous_session', candidates: ['a', 'b'] },
    });
  });

  it('does not reinterpret a contributed input field named sessionId as a host Session selector', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const definition = {
      ...contributedActionDefinition(),
      inputHints: null,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { sessionId: { type: 'string' } },
        required: ['sessionId'],
      },
    } as const;
    const execute = vi.fn(async (actionId: string, _input: unknown) => actionId === 'action.spec.get'
      ? { ok: true as const, result: { actionSpec: definition } }
      : { ok: true as const, result: { ok: true } });
    const resolveSessionTarget = vi.fn();
    await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--session-id', 'opaque-plugin-value'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: (() => ({ execute, resolveSessionTarget })) as any,
    });
    expect(resolveSessionTarget).not.toHaveBeenCalled();
    expect(execute.mock.calls[1]?.[1]).toMatchObject({ input: { sessionId: 'opaque-plugin-value' } });
  });

  it('keeps whole-input JSON usable and rejects a duplicated field source', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async (_actionId: string, _input: unknown) => ({ ok: true, result: { sessions: [] } }));
    const createExecutorFn = vi.fn(() => ({ execute }));
    await handleActionsCommand(
      ['invoke', 'session.list', '--input-json', '{"limit":7}', '--json'],
      {
        readCredentialsFn: async () => credentials('api_token'),
        createExecutorFn: createExecutorFn as any,
      },
    );
    expect(execute.mock.calls[0]?.[1]).toMatchObject({ limit: 7 });

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const readCredentialsFn = vi.fn(async () => credentials('api_token'));
    await handleActionsCommand(
      ['invoke', 'session.list', '--input-json', '{"limit":7}', '--limit', '9'],
      { readCredentialsFn, createExecutorFn: vi.fn() as any },
    );
    expect(process.exitCode).toBe(1);
    expect(readCredentialsFn).not.toHaveBeenCalled();
  });

  it.each([['--help', '--json'], ['--input-json', '{}', '--json']])('rejects retired combined Publish through the unknown Action boundary with %j', async (...args) => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const readCredentialsFn = vi.fn(async () => credentials('api_token'));
    await handleActionsCommand(['invoke', 'deployments.publish', ...args], { readCredentialsFn });
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(output)).toMatchObject({
      ok: false, error: { code: 'invalid_arguments' },
    });
    expect(readCredentialsFn).not.toHaveBeenCalled();
  });

  it('rejects an unknown Action field before reading credentials', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const readCredentialsFn = vi.fn(async () => credentials('api_token'));
    await handleActionsCommand(['invoke', 'session.list', '--not-a-field', 'x'], {
      readCredentialsFn, createExecutorFn: vi.fn() as any,
    });
    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('restores sectioned contributed schemas before completion and CLI input validation', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pluginId = 'example.plugin';
    const actionId = `${pluginId}/actions/do-work`;
    const inputSchema = { type: 'object', additionalProperties: false, required: ['note'],
      properties: { note: { type: 'string', allOf: [{ $ref: '#/definitions/Note' }] }, wait: { type: 'boolean' } },
      definitions: { Note: { type: 'string', pattern: '^review:' } } };
    const outputSchema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
    // Authored plugin bytes/native effects are synthetic; committed source,
    // activation, catalog, schema discovery and input validation stay real.
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{
        id: 'do-work', title: 'Do work', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'],
        execution: { target: 'daemon' }, inputSchema, resultSchema: outputSchema,
        inputHints: { fields: [{ path: 'note', title: 'Note', widget: 'text', required: true }] },
      }] } }),
      files: { 'daemon.mjs': 'const inputs = []; export function readInputs() { return inputs; } export function activate(api) { api.actions.register("do-work", async input => { inputs.push(input); return { ok: true }; }); }' },
    }] });
    onTestFinished(() => fixture.dispose());
    const readInputs = fixture.modulesByPluginId.get(pluginId)?.readInputs;
    if (typeof readInputs !== 'function') throw new Error('Authored Action fixture has no native input reader');
    const executor = createCliActionExecutor({ token: 'token', sessionId: 'cli-global', mode: 'plain', ctx: null,
      pluginActionExecutionOwner: 'current_process',
      listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
        tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: fixture.controller }),
      }),
      invokeContributedAction: createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: options => acquireExecutableAuthoritativePluginRuntimeRegistryLease({
          ...options, controller: fixture.controller,
        }),
      }),
    });
    const deps = { readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ execute: executor.execute,
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }) };
    await expect(resolveActionDefinitionForCliCompletion(actionId, [], deps))
      .resolves.toMatchObject({ inputSchema, outputSchema });
    await handleActionsCommand(['invoke', actionId, '--note', 'review:done'], deps);
    expect(process.exitCode).toBeUndefined();
    expect(readInputs()).toEqual([{ note: 'review:done' }]);
    await handleActionsCommand(['invoke', actionId, '--note', 'review:wait', '--wait'], deps);
    expect(process.exitCode).toBeUndefined();
    expect(readInputs()).toEqual([{ note: 'review:done' }, { note: 'review:wait', wait: true }]);
    await handleActionsCommand(['invoke', actionId, '--note', 'invalid'], deps);
    expect(process.exitCode).toBe(1);
    expect(readInputs()).toEqual([{ note: 'review:done' }, { note: 'review:wait', wait: true }]);
  });

  it('discovers a contributed Action and compiles its canonical fields before invocation', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { inputSchema, ...definition } = contributedActionDefinition();
    const outputSchema = { type: 'object', properties: { ok: { type: 'boolean' } } };
    const executor = createActionExecutor({
      listContributedActionDefinitions: () => [ActionDefinitionSummaryV1Schema.parse(definition)],
      readContributedActionSchemas: async () => ({ inputSchema, outputSchema }),
    });
    const discoveryResponses: unknown[] = [];
    const execute = vi.fn(async (actionId: string, input: unknown, context?: ActionExecutorContext) => {
      if (actionId !== 'action.spec.get') return { ok: true as const, result: { ok: true } };
      const response = await executor.execute('action.spec.get', input, context);
      if (response.ok) discoveryResponses.push(response.result);
      return response;
    });
    await handleActionsCommand(
      ['invoke', 'example.plugin/actions/do-work', '--note', 'hi', '--mode', 'safe', '--config-json', '{"retries":2}', '--json'],
      {
        readCredentialsFn: async () => credentials('stored_session'),
        createExecutorFn: () => ({ execute, resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
      },
    );
    expect(discoveryResponses).toHaveLength(1);
    expect(discoveryResponses[0]).not.toHaveProperty('actionSpec.outputSchema');
    expect(execute.mock.calls[0]).toEqual([
      'action.spec.get',
      { id: 'example.plugin/actions/do-work', includeOutputSchema: false },
      expect.objectContaining({ surface: 'cli' }),
    ]);
    const [actionId, input] = execute.mock.calls[1]!;
    expect(actionId).toBe('action.invoke');
    expect(input).toMatchObject({
      action: { pluginId: 'example.plugin', localId: 'do-work' },
      input: { note: 'hi', mode: 'safe', config: { retries: 2 } },
    });
  });

  it('uses the contributed invocation JSON reference to list and get its sole operation', async () => {
    const pluginId = 'example.plugin';
    const localId = 'sessions/prepare';
    const serverId = 'home';
    const machineId = 'worker';
    const operationRuntime = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'owner' });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{
        id: localId, title: 'Prepare', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'],
        execution: { target: 'daemon' }, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
      }] } }),
      files: { 'daemon.mjs': 'export function activate(api) { api.actions.register("sessions/prepare", async () => ({ prepared: true })); }' },
    }] });
    onTestFinished(() => fixture.dispose());
    const executor = createActionExecutor({
      listContributedActionDefinitions: createCommittedContributedActionDefinitionLister({
        tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease({ controller: fixture.controller }),
      }),
      invokeContributedAction: createCommittedContributedActionInvoker({
        observePluginExecution: operationRuntime.observePluginExecution,
        acquireRuntimeRegistryLease: options => acquireExecutableAuthoritativePluginRuntimeRegistryLease({
          ...options, controller: fixture.controller,
        }),
      }),
      runActionOperation: operationRuntime.runActionOperation,
      actionOperationAction: args => executeActionOperationActionV1({ ...args, transport: async ({ method, payload }) => {
        if (method === ACTION_OPERATION_RPC_METHODS_V2.list) return await operationRuntime.handlers.listV2(payload);
        if (method === ACTION_OPERATION_RPC_METHODS_V2.get) return await operationRuntime.handlers.getV2(payload);
        throw new Error(`Unexpected operation RPC ${method}`);
      } }),
    });
    const deps = { readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ execute: executor.execute,
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }) };
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const invoke = async (id: string, input: unknown, flags: string[] = []) => {
      output = '';
      await handleActionsCommand(['invoke', id, '--input-json', JSON.stringify(input), ...flags, '--json'], deps);
      return JSON.parse(output);
    };
    const reply = await invoke('action.invoke', { action: { pluginId, localId }, input: {} }, ['--request-id', 'fixture-request']);
    expect(reply).toMatchObject({ ok: true, data: { prepared: true },
      operationRequestIdentity: { actionId: 'example.plugin/actions/sessions/prepare', requestId: 'fixture-request' } });
    const listed = await invoke('action.operations.list', { serverId, machineId, requestIdentity: reply.operationRequestIdentity });
    expect(listed).toMatchObject({ ok: true, data: { items: [{
      actionId: 'example.plugin/sessions/prepare', requestId: 'fixture-request', state: 'succeeded',
    }] } });
    const { operationId } = listed.data.items[0];
    expect(await invoke('action.operations.get', { serverId, machineId, operationId })).toMatchObject({
      ok: true, data: { kind: 'found', operation: { operationId, state: 'succeeded' } },
    });
    expect(await operationRuntime.handlers.listV2({})).toMatchObject({ items: [{ operationId }] });
  });

  it('uses the original contributed invocation identity in a deferred approval reply', async () => {
    const executor = createPluginActionExecutor({ base: createActionExecutor({}),
      // The receiving Machine has queued the approval and returned its receipt over the transport.
      requestPluginActionExecution: async () => ({ matched: true,
        result: { ok: true, result: { kind: 'approval_request_created', artifactId: 'operation-approval' } },
      }) });
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    await handleActionsCommand(['invoke', 'action.invoke', '--input-json', JSON.stringify({
      action: { pluginId: 'example.plugin', localId: 'sessions/prepare' }, input: {},
    }), '--request-id', 'needs-approval', '--json'], {
      readCredentialsFn: async () => credentials('stored_session'),
      createExecutorFn: () => ({ execute: executor.execute,
        resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
    });
    expect(JSON.parse(output)).toMatchObject({ ok: true,
      data: { kind: 'approval_request_created', artifactId: 'operation-approval' },
      operationRequestIdentity: { actionId: 'example.plugin/actions/sessions/prepare', requestId: 'needs-approval' },
    });
  });

  it('rejects a contributed unknown field after discovery and before invocation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({ ok: true as const, result: { actionSpec: contributedActionDefinition() } }));

    await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--bogus', 'x'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      'action.spec.get',
      { id: 'example.plugin/actions/do-work', includeOutputSchema: false },
      expect.objectContaining({ surface: 'cli' }),
    );
    expect(process.exitCode).toBe(1);
  });

  it('preserves the contributed Action owner refusal for malformed JSON input', async () => {
    let output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
      output += String(chunk);
      const callback = args.find(argument => typeof argument === 'function');
      if (typeof callback === 'function') callback();
      return true;
    });
    const details = { issues: [{ code: 'invalid_type', path: ['note'], message: 'Expected string.' }] };
    const execute = vi.fn(async (actionId: string) => actionId === 'action.spec.get'
      ? { ok: true as const, result: { actionSpec: contributedActionDefinition() } }
      : { ok: false as const, errorCode: 'plugin_action_input_schema_invalid',
          error: 'The Action input does not match its schema.', details });
    await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--input-json', '{"note":42}', '--json'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: () => ({ execute, resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
    });

    expect(JSON.parse(output)).toMatchObject({ ok: false, error: {
      code: 'plugin_action_input_schema_invalid', details,
    } });
    expect(process.exitCode).toBe(1);
  });

  it('rejects a duplicated contributed field source instead of silently overwriting the JSON', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async (actionId: string, _input: unknown, _context: unknown) => actionId === 'action.spec.get'
      ? { ok: true as const, result: { actionSpec: contributedActionDefinition() } }
      : { ok: true as const, result: { ok: true } });

    await handleActionsCommand(
      ['invoke', 'example.plugin/actions/do-work', '--input-json', '{"note":"from-json"}', '--note', 'from-flag'],
      {
        readCredentialsFn: async () => credentials('api_token'),
        createExecutorFn: (() => ({ execute })) as any,
      },
    );
    // Discovery ran; the invocation did not, and neither source silently won.
    expect(execute).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    await handleActionsCommand(
      ['invoke', 'example.plugin/actions/do-work', '--input-json', '{"note":"from-json"}', '--mode', 'safe'],
      {
        readCredentialsFn: async () => credentials('api_token'),
        createExecutorFn: (() => ({ execute })) as any,
      },
    );
    expect(execute.mock.calls[2]?.[0]).toBe('action.invoke');
    expect(execute.mock.calls[2]?.[1]).toMatchObject({
      input: { note: 'from-json', mode: 'safe' },
    });
  });

  it('rejects a mismatched contributed discovery response before invocation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({
      ok: true as const,
      result: {
        actionSpec: { ...contributedActionDefinition(), id: 'example.plugin/actions/different' },
      },
    }));

    await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--input-json', '{"note":"hello"}'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(2);
  });

  it('uses the JSON-only predecessor fallback only when action discovery is unsupported', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async (actionId: string, _input: unknown, _context: unknown) => actionId === 'action.spec.get'
      ? { ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action:action.spec.get' }
      : { ok: true as const, result: { ok: true } });

    await handleActionsCommand(
      ['invoke', 'example.plugin/actions/do-work', '--input-json', '{"note":"legacy"}'],
      {
        readCredentialsFn: async () => credentials('api_token'),
        createExecutorFn: (() => ({ execute })) as any,
      },
    );

    expect(execute.mock.calls[1]).toEqual([
      'action.invoke',
      {
        action: { pluginId: 'example.plugin', localId: 'do-work' },
        input: { note: 'legacy' },
      },
      expect.objectContaining({ surface: 'cli' }),
    ]);
    expect(error.mock.calls.flat().join('\n')).toContain('legacy JSON-only');
    expect(process.exitCode).toBeUndefined();
  });

  it('does not reinterpret a discovery denial as the legacy JSON-only fallback', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({ ok: false as const, errorCode: 'action_disabled', error: 'Disabled by policy' }));

    await handleActionsCommand(
      ['invoke', 'example.plugin/actions/do-work', '--input-json', '{"note":"blocked"}'],
      {
        readCredentialsFn: async () => credentials('api_token'),
        createExecutorFn: (() => ({ execute })) as any,
      },
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
  });

  it('renders discovered contributed fields for invoke help without invoking the Action', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({ ok: true as const, result: { actionSpec: contributedActionDefinition() } }));

    await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--help'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    const help = log.mock.calls.flat().join('\n');
    expect(help).toContain('happier actions invoke example.plugin/actions/do-work');
    expect(help).toContain('--note');
    expect(help).toContain('--mode');
    expect(help).toContain('safe');
    expect(help).toContain('--attempts');
    expect(help).toContain('(number)');
    expect(help).toContain('[conditionally required]');
    expect(help).toContain('1–5');
    expect(help).toContain('Safety: danger.');
    expect(help).toContain('Example input: {"note":"Review this","mode":"safe"}');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('renders a precise JSON-only help page when the runtime cannot publish the definition', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const execute = vi.fn(async () => ({
      ok: false as const,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:action.spec.get',
    }));

    await handleActionsCommand(['invoke', 'example.plugin/actions/do-work', '--help'], {
      readCredentialsFn: async () => credentials('api_token'),
      createExecutorFn: (() => ({ execute })) as any,
    });

    const help = log.mock.calls.flat().join('\n');
    expect(help).toContain('happier actions invoke example.plugin/actions/do-work');
    expect(help).toContain('--input-json <json>');
    expect(help).toContain('Canonical definition unavailable');
    expect(help).not.toContain('Use a query and --limit');
    expect(error.mock.calls.flat().join('\n')).toContain('legacy JSON-only');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('passes cancellation to both contributed discovery and invocation', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const controller = new AbortController();
    const execute = vi.fn(async (actionId: string, _input: unknown, _context: unknown) => actionId === 'action.spec.get'
      ? { ok: true as const, result: { actionSpec: contributedActionDefinition() } }
      : { ok: true as const, result: { ok: true } });

    await handleActionsCommand(
      ['invoke', 'example.plugin/actions/do-work', '--note', 'hello'],
      {
        readCredentialsFn: async () => credentials('api_token'),
        createExecutorFn: (() => ({ execute })) as any,
      },
      controller.signal,
    );

    expect(execute.mock.calls[0]?.[2]).toMatchObject({ signal: controller.signal });
    expect(execute.mock.calls[1]?.[2]).toMatchObject({ signal: controller.signal });
  });

  it('classifies an unexpected dependency exception as exit 2 and keeps its cause in the log file', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await handleActionsCommand(['search', 'machines'], {
      readCredentialsFn: async () => { throw new Error('dependency exploded'); },
      createExecutorFn: vi.fn() as any,
    });
    expect(process.exitCode).toBe(2);
    expect(readFileSync(logger.logFilePath, 'utf8')).toContain('dependency exploded');
  });
});
