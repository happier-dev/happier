import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { readControllerWorkspaceActionToolNames } from '@/daemon/agentRuntime/sessionWorkspaceFileActions';
import { admitControllerSessionWorkspace, prepareSessionTargetPlacement } from '@/daemon/spawn/prepareSessionTargetPlacement';
import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import { resolveSessionMcpPreview } from '@/mcp/preview/resolveSessionMcpPreview';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { buildClaudeMcpConfigArgs } from '../../../../../packages/plugins/claude/src/agent/mcp/materializeConfigArgs';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { authorizeResolvedAgentNativeExecLaunchForHost, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { readProcessIdentityByPid } from '../processIdentity';
import { hashProcessCommand } from '@happier-dev/cli-common/processInstance';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The private HTTP listener is the transport boundary. Its production dispatcher,
// installed finite registration, requester custody and Exec remain real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });

it('authorizes a fresh-folder Claude launch while the same requester has slow Claude credential materialization', async () => {
  // Requester materialization uses the production daemon singleton. This one
  // fixture owns its lifetime; per-case fixtures retain separate controllers.
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', true, undefined, pluginReloadController, {
    machineAccess: { custodianAccountId: 'requester', role: 'manage' }, externalActionAccountId: 'requester',
    homeServerIdentityId: 'srv_claude_launch',
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_claude_launch', machineId: 'machine' }),
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
  });
  const account = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'claude-account' };
  const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
    ref: account, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null, metadata: { scopes: [] },
    content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
      payload: { v: 1, values: { accessToken: 'fixture-access', expiresAtMs: '2000000000000',
        scopes: '["user:inference","user:sessions:claude_code"]', subscriptionType: 'pro', rateLimitTier: 'default' } },
      randomBytes: length => new Uint8Array(length) }),
  });
  let holdCredentials = false;
  let readStarted!: () => void;
  const started = new Promise<void>(resolve => { readStarted = resolve; });
  let releaseCredentials!: () => void;
  const released = new Promise<void>(resolve => { releaseCredentials = resolve; });
  const homeGet = vi.mocked(axios.get).getMockImplementation()!;
  // Delay only Home's credential HTTP boundary. Requester currentness, the real
  // bundled Claude callback and its materialization revision guards stay real.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    if (new URL(String(url)).pathname === '/v4/connect/qualified/credential') {
      if (holdCredentials) { readStarted(); await released; }
      return { status: 200, data: credential };
    }
    return homeGet(url, config);
  });
  let materializationSettled = false;
  const materialization = h.requester.qualifiedConnectedAccountEstablishedRuntimeOwner.invokeWithReceipt({
    account, signal: h.signal, operation: { kind: 'materialize', request: { kind: 'files', fileIds: ['.credentials.json'] } },
    beforeInvoke: () => { holdCredentials = true; },
  }).finally(() => { materializationSettled = true; });
  const materialized = expect(materialization).resolves.toMatchObject({ result: { kind: 'files',
    files: { '.credentials.json': expect.any(Uint8Array) } } });
  try {
    await Promise.race([started, materialized]);
    const local = createUnavailablePluginServices();
    const services = await prepareRunnerDaemonPluginServices({ invocationId: 'cold-invocation', signal: h.signal,
      dispatch: async operation => {
        const response = await h.dispatch(operation);
        if (!response.ok) throw Object.assign(new Error(response.error.message), response.error);
        if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing daemon service result');
        return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
      }, local });
    const launch = await authorizeResolvedAgentNativeExecLaunchForHost(services.exec, {
      command: '/installed/claude', args: ['--session-id', 'native-session'], cwd: h.cwd, env: {},
    }, h.signal, issueAgentNativeLaunchQualifierForHost(services.exec));
    expect(launch).toMatchObject({ command: '/installed/claude', cwd: h.cwd, env: {} });
    expect(h.nativeEffects()).toBe(0);
    expect(materializationSettled).toBe(false);
    await launch.release();
    await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase() });
  } finally {
    releaseCredentials();
    await materialized;
  }
}, 120_000);


it('refuses a second entry for a tracked Claude conversation through the production spawn dispatcher', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude');
  h.tracked.vendorResumeId = 'live-conversation';
  const identity = await readProcessIdentityByPid(process.pid);
  if (!identity || identity.processStartTimeMs === undefined || !('command' in identity)) throw new Error('Missing real runner process identity');
  h.tracked.processStartTimeMs = identity.processStartTimeMs;
  h.tracked.processCommandHash = hashProcessCommand(identity.command);
  const control = boundary.control;
  if (!control) throw new Error('Missing production spawn dispatcher');
  const result = await control.spawnSession({
    directory: h.cwd, resume: 'live-conversation',
    backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: 'claude' },
  });
  expect(result).toMatchObject({ type: 'error', errorCode: 'INVALID_REQUEST' });
  expect(h.nativeEffects()).toBe(0);
}, 120_000);

it('uses the Controller preview names in the admitted Claude MCP launch', async () => {
  const homeServerIdentityId = 'srv_claude_controller_mcp';
  const catalog = McpServerCatalogV1Schema.parse({ v: 1,
    servers: [{ id: 'mcp-linear', name: 'linear', transport: 'http',
      remote: { url: 'http://127.0.0.1:1/mcp', headers: {} }, env: {},
      tools: { default: 'allow_all', overrides: {}, loading: 'every_turn' }, createdAt: 1, updatedAt: 1 }],
    bindings: [{ id: 'selected', serverId: 'mcp-linear', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 }],
  });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', true, undefined, pluginReloadController, {
    homeServerIdentityId, mcpCatalog: catalog,
    machineAccess: { custodianAccountId: 'requester', role: 'manage', admitted: true },
    freshRequesterCustody: true,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
  });
  const { pid, processStartTimeMs, processCommandHash } = h.runner;
  h.tracked.runnerProcessIdentity = { pid, processStartTimeMs, processCommandHash };
  expect(h.requester.bootstrap.allowNativeAccountCredentials).toBe(true);
  // Native discovery reads Claude's actual on-disk configuration in both arms.
  await writeFile(join(h.cwd, '.mcp.json'), JSON.stringify({ mcpServers: { linear: { command: 'native-fixture' } } }));
  const { registry } = h.plugin;
  const agentId = h.retainedAgent.agentId;
  const agent = await registry.acquireAgentCatalogEntry?.(agentId);
  if (!agent) throw new Error('Missing admitted Claude catalog entry');
  const readManagedLaunchNames = async () => {
    const response = await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } });
    if (!response.ok || response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'selected_mcp') {
      throw new Error(`Missing selected MCP result ${JSON.stringify(response)}`);
    }
    const [, config] = buildClaudeMcpConfigArgs(response.result.facts.mcpServers, {});
    if (!config) throw new Error('Missing managed Claude config');
    return Object.keys(JSON.parse(config).mcpServers).sort();
  };
  expect(await readManagedLaunchNames()).toEqual(['linear_2']);

  const acceptedWorkspace = { managedId: 'guest', rootPath: '/guest/checkout' };
  const admission = await admitControllerSessionWorkspace({ workspace: acceptedWorkspace,
    target: { managedId: acceptedWorkspace.managedId, workspaceRoot: acceptedWorkspace.rootPath },
    resolveToolPolicy: async () => agent.resolveControllerWorkspaceToolPolicy?.(readControllerWorkspaceActionToolNames()),
  });
  if (!admission.ok) throw new Error('Missing Controller placement admission');
  expect(admission.workspace.toolPolicy.unlistedTools).toBe('deny');
  const resources = createProviderLaunchResourceScope();
  try {
    const { promise: runnerExit, resolve: reportRunnerExit } = Promise.withResolvers<void>();
    onTestFinished(reportRunnerExit);
    const landed = await prepareSessionTargetPlacement({ request: acceptedWorkspace, controllerWorkspace: admission.workspace,
      sessionKey: h.sessionId, requesterAccountId: h.requester.bootstrap.attribution.accountId, holderVersion: 'fixture',
      readTrustedCallerPid: () => pid, runnerExit, launchResourceScope: resources,
      openManagedSessionTarget: async ({ lifetime }) => ({ id: 'managed:guest', lifetime,
        holderPath: '/guest/holder', helperPath: '/guest/helper', socketDirectory: '/guest/run', home: '/guest',
        platform: { os: 'linux', arch: 'x64', home: '/guest' },
        exec: async () => { throw new Error('No target command required'); },
        putFile: async () => { throw new Error('No target file required'); },
        ensureWorkspaceRuntime: async () => ({ binaryPath: '/guest/happier' }),
        openChannel: () => { throw new Error('No target channel required'); },
      }),
    });
    if (!landed.ok || !landed.placement.controllerWorkspace) throw new Error('Missing prepared Controller runner placement');
    // The test transport replaces runner launch. Retain the relay address
    // produced by the real placement owner, as launch does on registration.
    h.tracked.controllerWorkspaceRelaySocketPath = landed.placement.relaySocketPath;
    const launchNames = await readManagedLaunchNames();
    expect(launchNames).toEqual(['linear']);
    const detected = await detectProviderMcpServers({ providers: [agentId], directory: h.cwd, runtimeRegistry: registry });
    const previewInput = { settings: catalog, machineId: 'machine', directory: h.cwd, agentId, agentCatalogEntry: agent,
      controllerWorkspaceRegistry: registry, detectedServers: detected.servers, detectedWarnings: detected.warnings };
    const preview = await resolveSessionMcpPreview(previewInput);
    expect(launchNames).toEqual(preview.managed.filter(server => server.selected).map(server => server.name).sort());
  } finally {
    await resources.release();
  }
}, 120_000);
