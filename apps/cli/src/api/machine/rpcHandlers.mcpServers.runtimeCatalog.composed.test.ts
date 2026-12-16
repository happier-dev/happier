import axios from 'axios';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { McpServersSettingsV1Schema, mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { DaemonMcpServersTestResponseSchema, DetectedMcpServerV1Schema, type DetectedMcpServerV1 } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { McpServerCatalogRowMutationV1Schema, openMcpServerCatalogContentV1, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { DaemonMcpServersPreviewResponseSchema } from '@happier-dev/protocol/mcp/servers/previewV1';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { resolveAccountSettingsCachePath } from '@/settings/accountSettings/accountSettingsCache';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, subscribeActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { registerMachineMcpServersRpcHandlers } from './rpcHandlers.mcpServers';
import { probeMcpStdioServerTools, type McpServerProbeResult } from '@/mcp/servers/probeMcpStdioServerTools';
import { PromptLibraryCatalogKeyV1Schema, PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { configuration } from '@/configuration';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListRequestV1Schema, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactReadBatchInputV1Schema, ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { PromptBundleArtifactHeaderV1Schema } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { createMcpOwnerRpcContext, MCP_TEST_HOME_ID } from './mcpServers.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createAccountPluginSettingsRecordStorage } from '@/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';

const childBoundary = vi.hoisted(() => ({ observe: undefined as ((phase: string) => void) | undefined }));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => {
    const observe = childBoundary.observe;
    const child = actual.spawn(...args);
    observe?.('child_created');
    child.once('spawn', () => observe?.('child_spawned'));
    child.once('error', () => observe?.('child_error'));
    child.once('exit', () => observe?.('child_exited'));
    child.once('close', () => observe?.('child_closed'));
    child.stdout?.once('data', () => observe?.('child_stdout'));
    child.stderr?.once('data', () => observe?.('child_stderr'));
    return child;
  } };
});
vi.mock('node:http', async importOriginal => {
  const actual = await importOriginal<typeof import('node:http')>();
  return { ...actual, createServer: (...args: Parameters<typeof actual.createServer>) => {
    const server = actual.createServer(...args);
    const observe = childBoundary.observe;
    server.on('request', (_request, response) => {
      observe?.('http_request');
      response.once('finish', () => observe?.('http_response_finished'));
      response.once('close', () => observe?.('http_response_closed'));
    });
    server.once('close', () => observe?.('http_server_closed'));
    return server;
  } };
});

// Home transport/cache-file I/O and process probing are real system boundaries.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  // Credential-bearing HTTP keeps the real Axios defaults/redirect contract;
  // only requests leave through this test's external Home boundary.
  return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn(), isAxiosError: () => false } };
});

const settings = McpServersSettingsV1Schema.parse({ v: 1, strictMode: true,
  servers: [{ id: 'srv-row', name: 'row-server', transport: 'stdio', stdio: { command: 'fixture', args: [] },
    env: { KEEP: { t: 'literal', v: 'present' }, REMOVE: { t: 'literal', v: 'removed' } },
    configOverrides: [{ target: { t: 'workspace', machineId: 'm1', workspaceRoot: 'C:\\workspace' },
      envPatch: { REMOVE: null, EXTRA: { t: 'literal', v: 'override' } } }], createdAt: 1, updatedAt: 1 }],
  bindings: [{ id: 'binding-row', serverId: 'srv-row', enabled: true,
    target: { t: 'workspace', machineId: 'm1', workspaceRoot: 'C:\\workspace' },
    createdAt: 1, updatedAt: 1 }],
});
const catalog = { v: 1 as const, servers: settings.servers, bindings: settings.bindings };

function register(input: Readonly<{ unavailable?: boolean; retire?: boolean; retireDuringMaterialization?: boolean; project?: boolean;
  useReceivingAdmission?: boolean;
  requester?: 'member';
  requesterRole?: 'use' | 'manage';
  resolveHostHomeServerIdentityId?: (signal?: AbortSignal) => Promise<string | null>;
  serverHttpBaseUrl?: string;
  realProbe?: boolean; env?: NodeJS.ProcessEnv;
  featureToggles?: Record<string, boolean>;
  rules?: typeof catalog.bindings;
  retireDuringDetection?: boolean; reenterDuringHandoff?: boolean;
  detected?: readonly DetectedMcpServerV1[];
  discoveryRegistry?: ResolvedExecutablePluginRuntimeRegistry;
  detectionReady?: () => Promise<void>;
  probeResult?: () => Promise<McpServerProbeResult> }> = {}) {
  const diagnostics: unknown[] = [];
  const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'm1', encryptionMode: 'plain',
    ...(input.useReceivingAdmission ? {
      localMachineId: 'm1',
      authorizeRequest: async request => (await import('./machineRpcAuthorization')).authorizeMachineRpcRequest(request, {
        machineId: 'm1', resolveCustodianAccountId: async () => 'owner', resolveInstallationId: () => 'install',
        resolveHomeServerIdentityId: async () => MCP_TEST_HOME_ID, verifyMachineAdmission: async () => true,
      }),
    } : {}), logger: (message, data) => {
    if (message === '[RPC] Request completed') diagnostics.push(data);
  } });
  const handlers = new Map<string, (raw: unknown) => Promise<unknown>>([
    RPC_METHODS.DAEMON_MCP_SERVERS_TEST, RPC_METHODS.DAEMON_MCP_SERVERS_DETECT, RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
  ].map(method => [method, (raw: unknown) => rpcHandlerManager.invokeLocal(method, raw)] as const));
  let reentered = false;
  let probeObservedReentry = false;
  let observedProtectedEnv: unknown;
  const observedHomeOrigins: string[] = [];
  const probe = vi.fn(async (request: Parameters<typeof probeMcpStdioServerTools>[0]) => {
    const { config } = request;
    probeObservedReentry = reentered;
    const configPath = config.env?.HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE;
    if (configPath) observedProtectedEnv = JSON.parse(await readFile(configPath, 'utf8')).env;
    if (input.realProbe) {
      childBoundary.observe?.('probe_entered');
      try { return await probeMcpStdioServerTools(request); }
      finally { childBoundary.observe?.('probe_settled'); }
    }
    return input.probeResult ? input.probeResult() : { tools: [{ name: 'echo', inputSchema: { type: 'object' as const } }] };
  });
  let handoffScheduled = false;
  let credentialReads = 0;
  const stopHandoffObservation = input.reenterDuringHandoff ? subscribeActiveAccountSettingsSnapshot((_previous, next) => {
    if (handoffScheduled || next?.mcpServerCatalog?.status !== 'ready') return;
    handoffScheduled = true;
    // The real admission/readable/prepare/load Promise handoff runs between
    // these microtasks. Re-entry preserves scope, but retires its lifetime.
    queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => {
      setActiveAccountSettingsSnapshot({ ...next, scopeKey: 'retired-account' });
      setActiveAccountSettingsSnapshot({ ...next, mcpServerCatalog: { status: 'ready', authority: 'active', revision: 4,
        catalog: { v: 1, servers: [], bindings: [] }, diagnostics: [] } });
      reentered = true;
    }))));
  }) : () => undefined;
  const retireAccount = () => {
    const active = getActiveAccountSettingsSnapshot();
    if (active) setActiveAccountSettingsSnapshot({ ...active, scopeKey: 'replacement-account', settingsVersion: 5 });
  };
  const env: NodeJS.ProcessEnv = input.env ?? {};
  if (input.retireDuringMaterialization) {
    // OS environment expansion is a boundary during real async materialization.
    Object.defineProperty(env, 'RETIRE_ACCOUNT', { get: () => { retireAccount(); return 'expanded'; } });
  }
  vi.mocked(axios.get).mockImplementation(async url => {
    observedHomeOrigins.push(new URL(String(url)).origin);
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 0,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    if (path.startsWith('/v1/account/plugin-settings/')) return { status: 200, data: { status: 'absent' } };
    if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
      key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) } };
    if (path === '/v1/artifacts') return { status: 200, data: new URL(String(url)).searchParams.has('kind')
      ? { items: [], hasUnclassified: false } : [] };
    if (path === '/v1/account/entity-rows/mcp') {
      if (input.retire) retireAccount();
      const rowCatalog = input.project ? { ...catalog, bindings: catalog.bindings.map(rule => ({ ...rule,
        target: { t: 'project' as const, projectKey: 'project' } })) } : input.retireDuringMaterialization ? { ...catalog, servers: catalog.servers.map(server => ({ ...server,
        env: { ...server.env, KEEP: { t: 'literal' as const, v: '${RETIRE_ACCOUNT}' } },
      })) } : catalog;
      const scopedCatalog = input.serverHttpBaseUrl && new URL(String(url)).origin !== new URL(input.serverHttpBaseUrl).origin
        ? { v: 1 as const, servers: [], bindings: [] } : rowCatalog;
      return { status: 200, data: input.unavailable ? { status: 'account-mode-mismatch' }
        : { status: 'present', revision: 3, content: { t: 'plain', v: { ...scopedCatalog, bindings: input.rules ?? scopedCatalog.bindings } } } };
    }
    if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: { featureToggles: input.featureToggles ?? {} } } } };
    throw new Error(`Unexpected HTTP path: ${path}`);
  });
  vi.mocked(axios.post).mockImplementation(async url => new URL(String(url)).pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`
    ? { status: 200, data: ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', rows: [], coverage: 'complete' }) }
    : { status: 200, data: { status: 'updated', revision: 4, cursor: 1 } });
  registerMachineMcpServersRpcHandlers({
    rpcHandlerManager: { registerHandler(method, handler) {
      rpcHandlerManager.registerHandler(method, (raw, context) => {
        if (input.useReceivingAdmission) return handler(raw, context);
        const admitted = createMcpOwnerRpcContext(context);
        return handler(raw, input.requester === 'member' ? { ...admitted,
          machineAdmission: { ...admitted.machineAdmission!, actorAccountId: 'member', role: input.requesterRole ?? 'use' } } : admitted);
      });
    } } as Pick<RpcHandlerManager, 'registerHandler'> as RpcHandlerManager,
    deps: {
      env, hostHomeServerIdentityId: MCP_TEST_HOME_ID,
      resolveHostHomeServerIdentityId: input.resolveHostHomeServerIdentityId,
      serverHttpBaseUrl: input.serverHttpBaseUrl ?? 'https://home.example.test',
      readCredentials: async () => { credentialReads += 1; return { token: 'rpc-mcp-account', encryption: null }; },
      bootstrapAccountSettingsContext: request => bootstrapAccountSettingsContext({ ...request,
        honorAccountSettingsModeEnv: false, deps: { resolveCachePath: resolveAccountSettingsCachePath,
          readCache: async () => null, writeCache: async () => undefined,
          fetchFromServer: async () => ({ settingsVersion: 4, settingsContent: { t: 'plain', v: { featureToggles: input.featureToggles ?? {} } } }),
        },
      }),
      probeMcpStdioServerTools: probe,
      detectProviderMcpServers: async request => {
        await input.detectionReady?.();
        if (input.retireDuringDetection) retireAccount();
        if (input.discoveryRegistry) return detectProviderMcpServers({ ...request, runtimeRegistry: input.discoveryRegistry });
        return { servers: input.detected ?? [], warnings: [] };
      },
    },
  });
  return { handlers, rpcHandlerManager, diagnostics, probe, stopHandoffObservation, didReenter: () => reentered,
    readCredentialReads: () => credentialReads,
    readObservedHomeOrigins: () => observedHomeOrigins,
    probeObservedReentry: () => probeObservedReentry, readObservedProtectedEnv: () => observedProtectedEnv };
}

describe('Machine MCP catalog admission', () => {
  const sourceEnvironment = createEnvKeyScope(['HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT']);
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => { runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.agent.codex'],
      accountSettingsRecordAdapter: createAccountPluginSettingsRecordStorage({
        readCredentials: async () => ({ token: 'rpc-mcp-account', encryption: null }),
        isCurrentAccount: () => getActiveAccountSettingsSnapshot()?.scopeKey === resolveAccountSettingsScopeKeyForToken('rpc-mcp-account'),
        resolveBaseUrl: () => 'https://home.example.test',
      }),
    } }); });
  afterAll(async () => { await runtime?.dispose(); });
  beforeEach(() => { resetInMemoryAccountSettingsContextForTests(); vi.mocked(axios.get).mockReset();
    sourceEnvironment.patch({ HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' }); });
  afterEach(() => { childBoundary.observe = undefined; resetInMemoryAccountSettingsContextForTests(); sourceEnvironment.restore(); });

  it('refuses a member before selecting the distinct custodian catalog or probe environment', async () => {
    const manager = register({ requester: 'member', requesterRole: 'manage' });
    await expect(manager.rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_TEST,
      { t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row' }))
      .resolves.toMatchObject({ ok: true, toolCount: 1 });
    vi.mocked(axios.get).mockClear();
    const owner = register({ requester: 'member' });
    await expect(owner.rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_TEST,
      { t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row' }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: false });
    expect(owner.readCredentialReads()).toBe(0);
    expect(vi.mocked(axios.get)).not.toHaveBeenCalled();
    expect(owner.probe).not.toHaveBeenCalled();
  });

  it('does not substitute a fixture or ambient Home when the held Machine origin is unavailable', async () => {
    const owner = register({ resolveHostHomeServerIdentityId: async () => null });
    await expect(owner.rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_TEST,
      { t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row' }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: false });
    expect(owner.readCredentialReads()).toBe(0);
    expect(vi.mocked(axios.get)).not.toHaveBeenCalled();
    expect(owner.probe).not.toHaveBeenCalled();
  });

  it('selects and materializes the held Home catalog rather than an ambient second Home', async () => {
    const owner = register({ serverHttpBaseUrl: 'https://held-home.example.test',
      resolveHostHomeServerIdentityId: async () => MCP_TEST_HOME_ID });
    const result = await runWithServerHttpBaseUrl('https://ambient-home.example.test', () =>
      owner.rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_TEST,
        { t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row' }));
    expect(result).toMatchObject({ ok: true, toolCount: 1 });
    expect(owner.probe).toHaveBeenCalledOnce();
    expect(owner.readObservedHomeOrigins().length).toBeGreaterThan(0);
    expect(new Set(owner.readObservedHomeOrigins())).toEqual(new Set(['https://held-home.example.test']));
  });

  it('previews first-party skills through the admitted Home feature and Account preference owners', async () => {
    // Fetch is the external Home boundary; settings, feature decisions, reach and delivery stay real.
    const featureHttp = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      features: { automations: { enabled: true }, workflows: { enabled: true }, deployments: { enabled: true } }, capabilities: {},
    })));
    resetServerFeaturesClientForTests();
    try {
      const owner = register({ featureToggles: { automations: true, deployments: true } });
      const preview = DaemonMcpServersPreviewResponseSchema.parse(await owner.rpcHandlerManager.invokeLocal(
        RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'm1', agentId: 'codex' },
      ));
      expect(preview.ok).toBe(true);
      if (!preview.ok) throw new Error('preview unavailable');
      for (const id of ['happier:deploy', 'happier:workflows']) {
        expect(preview.skills.items.find(item => item.id === id)).toMatchObject({ selected: true, selectable: true, state: 'delivered' });
      }
      expect(new URL(String(featureHttp.mock.calls[0]?.[0])).pathname).toBe('/v1/features');
      resetInMemoryAccountSettingsContextForTests();
      const disabled = register({ featureToggles: { automations: false, deployments: false } });
      const off = DaemonMcpServersPreviewResponseSchema.parse(await disabled.rpcHandlerManager.invokeLocal(
        RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'm1', agentId: 'codex' },
      ));
      expect(off.ok).toBe(true);
      if (!off.ok) throw new Error('preview unavailable');
      for (const id of ['happier:deploy', 'happier:workflows']) {
        expect(off.skills.items.find(item => item.id === id)).toMatchObject({ selected: false, selectable: false, reason: 'managed_off' });
      }
    } finally {
      featureHttp.mockRestore();
      resetServerFeaturesClientForTests();
    }
  });

  it('previews MCP servers for a signed CLI root on its installed Machine', async () => {
    const [{ createActionExecutor }, machineRpc, { createCliMachineActionTransport }, { createCliActionInventoryDeps }] =
      await Promise.all([
        import('@happier-dev/protocol/actions/actionExecutor'),
        import('@/session/transport/rpc/machineRpc'),
        import('@/session/actions/cliActionDeps/machineTransport'),
        import('@/session/actions/cliActionDeps/createCliActionInventoryDeps'),
      ]);
    const { rpcHandlerManager } = register({ useReceivingAdmission: true });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const params = {
      credentials: { token, encryption: null, credentialProvenance: 'stored_session' as const },
      serverId: 'home-profile', serverIdentityId: MCP_TEST_HOME_ID, serverHttpBaseUrl: 'https://home.example.test',
      externalActionMachineInstallationId: 'install',
      machineActionDirectTargetTransport: {
        machineId: 'm1',
        invoke: rpcHandlerManager.invokeLocal.bind(rpcHandlerManager),
      },
    };
    // The Home socket boundary admits the signed Account on this installation.
    const homeSocket = vi.spyOn(machineRpc, 'callMachineRpc');
    onTestFinished(() => { homeSocket.mockRestore(); });
    homeSocket.mockImplementation(async ({ credentials, machineId, method, request }) => {
      expect(credentials.token).toBe(token);
      expect(machineId).toBe('m1');
      return await rpcHandlerManager.invokeLocal(method, request, { rpcContext: createMcpOwnerRpcContext() });
    });
    const { callMachineAction } = createCliMachineActionTransport(params);
    const executor = createActionExecutor(createCliActionInventoryDeps({
      ...params, token, callMachineAction, sessionId: '', mode: 'plain', ctx: null,
    }));
    const input = { machineId: 'm1', agentId: 'codex', directory: 'C:\\workspace' };
    const context = { surface: 'cli', authority: 'present_user', serverId: params.serverId,
      serverIdentityId: MCP_TEST_HOME_ID } as const;
    const preview = { ok: true, result: { ok: true, preview: { ok: true, managed: [{ serverId: 'srv-row', selected: true }] } } };
    const activeOrigin = createCliMachineActionTransport({ ...params, machineActionDirectTargetTransport: undefined });
    const control = createActionExecutor(createCliActionInventoryDeps({
      ...params, token, callMachineAction: activeOrigin.callMachineAction, sessionId: '', mode: 'plain', ctx: null,
    }));
    const activeOriginResult = await control.execute('sessions.spawn.mcp_servers.preview', input, context);
    expect(activeOriginResult, JSON.stringify(activeOriginResult)).toMatchObject(preview);
    const signedRootResult = await executor.execute('sessions.spawn.mcp_servers.preview', input, { ...context,
      authenticatedLocalRootCustody: { accountId: 'owner', serverIdentityId: MCP_TEST_HOME_ID, machineId: 'm1', installationId: 'install' },
    });
    expect(signedRootResult, JSON.stringify(signedRootResult)).toMatchObject(preview);
    await expect(executor.execute('sessions.spawn.mcp_servers.preview', input, { ...context,
      authenticatedLocalRootCustody: { accountId: 'other-account', serverIdentityId: MCP_TEST_HOME_ID, machineId: 'm1', installationId: 'install' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'agent_isolation_unavailable',
      details: { details: { reason: 'requester_authority_unavailable' } } });
  });

  it('settles the retained preview through its real RPC entry and strict response consumer', async () => {
    const { rpcHandlerManager, diagnostics } = register({ detected: [DetectedMcpServerV1Schema.parse({
      provider: 'codex', name: 'native-tools', transport: 'stdio', stdio: { command: 'native-fixture', args: [] },
      envKeys: [], enabled: true, loadedInHappierSessions: true, source: { kind: 'user', path: '/native/codex/config.toml' },
    })] });
    const result = DaemonMcpServersPreviewResponseSchema.parse(await rpcHandlerManager.invokeLocal(
      RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'm1', directory: 'C:\\workspace', agentId: 'codex' },
    ));
    expect(result).toMatchObject({ ok: true, builtIn: [{ name: 'happier' }],
      managed: [{ serverId: 'srv-row', selected: true }],
      detected: [{ name: 'native-tools', provider: 'codex', sourceKind: 'detected', selected: true, selectable: false }],
      mcp: { items: [{ id: 'srv-row', selected: true }] } });
    expect(JSON.stringify(result)).not.toContain('removed');
    expect(diagnostics).toEqual([expect.objectContaining({ method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, outcomeCode: 'ok' })]);
    rpcHandlerManager.unregisterHandler(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW);
    expect(await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
      { machineId: 'm1', directory: 'C:\\workspace', agentId: 'claude' }))
      .toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
  });

  it('previews only the selected Agent in the target home with exact path spelling', async () => {
    // Plugin-native discovery callbacks are the external integration boundary;
    // keep the host filter, registration, resolver and strict consumer real.
    // The fake carries only the declared sources and the host discovery entry
    // point that detection reads from the production `runtimeRegistry` input.
    const home = process.platform === 'win32' ? 'C:\\daemon-home' : '/daemon-home';
    const expectedDirectory = join(home, process.platform === 'win32' ? 'workspace' : 'workspace ');
    const discoveryRegistry = {
      contributes: { mcpDiscoverySources: [
        { pluginId: 'codex', definition: { id: 'native-config', title: 'Codex MCP', loadedInHappierSessions: true, metadata: { agentId: 'codex' } } },
        { pluginId: 'claude', definition: { id: 'other-config', title: 'Claude MCP', loadedInHappierSessions: true, metadata: { agentId: 'claude' } } },
      ] },
      discoverMcpServersForDetection: async ({ localId, input }: Readonly<{ localId: string; input: { directory?: string } }>) => {
        if (localId !== 'native-config') throw new Error('Unrelated Agent discovery unavailable');
        return { endpoints: input.directory === expectedDirectory
          ? [{ id: 'native', name: 'native-tools', kind: 'http' as const, url: 'https://native.example.test/mcp' }] : [] };
      },
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const { rpcHandlerManager } = register({ discoveryRegistry, env: { HOME: home, USERPROFILE: home } });
    const result = DaemonMcpServersPreviewResponseSchema.parse(await rpcHandlerManager.invokeLocal(
      RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'm1', agentId: 'codex', directory: '~/workspace ' },
    ));
    expect(result).toMatchObject({ ok: true, detected: [{ name: 'native-tools', provider: 'codex' }] });
    expect(result).not.toHaveProperty('warnings');
  });

  it('reads current skill rules on each finite preview without retained Settings/history maintenance', async () => {
    const { rpcHandlerManager } = register();
    const request = { machineId: 'm1', agentId: 'codex' };
    const initial = vi.mocked(axios.get).getMockImplementation()!;
    let enabled = true;
    const paths: string[] = [];
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      const path = new URL(String(args[0])).pathname;
      paths.push(path);
      if (path !== PROMPT_LIBRARY_ROWS_ROUTE_V1) return initial(...args);
      return { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: enabled ? 1 : 2, content: { t: 'plain', v: key === 'skill-rules'
          ? { key, value: { v: 1, rules: [{ id: 'fixture-rule', skillId: 'happier:happier', enabled,
            target: { t: 'allMachines' }, createdAt: 1, updatedAt: 2 }] } }
          : emptyPromptLibraryRecordV1(key) },
      })) } };
    });
    const first = DaemonMcpServersPreviewResponseSchema.parse(await rpcHandlerManager.invokeLocal(
      RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, request,
    ));
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, skills: { items: expect.arrayContaining([expect.objectContaining({
      id: 'happier:happier', selected: true,
    })]) } });
    enabled = false;
    const second = DaemonMcpServersPreviewResponseSchema.parse(await rpcHandlerManager.invokeLocal(
      RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, request,
    ));
    expect(second).toMatchObject({ ok: true, skills: { items: expect.arrayContaining([expect.objectContaining({
      id: 'happier:happier', selected: false,
    })]) } });
    expect(paths.filter(path => path === PROMPT_LIBRARY_ROWS_ROUTE_V1)).toHaveLength(2);
    expect(paths.filter(path => path === '/v2/account/settings' || path.includes('/settings/history'))).toEqual([]);
  });

  it('does not serialize independent plugin and native discovery behind the Artifact inventory', async () => {
    let nativeObserved = false;
    let pluginObserved = false;
    const { rpcHandlerManager } = register({ detectionReady: async () => { nativeObserved = true; } });
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const post = vi.mocked(axios.post).getMockImplementation()!;
    let inventoryEntered!: () => void;
    let releaseInventory!: () => void;
    const entered = new Promise<void>(resolve => { inventoryEntered = resolve; });
    const released = new Promise<void>(resolve => { releaseInventory = resolve; });
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname === '/v1/artifacts') {
        inventoryEntered();
        await released;
      }
      return get(...args);
    });
    vi.mocked(axios.post).mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) pluginObserved = true;
      return post(...args);
    });
    const preview = rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
      { machineId: 'm1', agentId: 'codex' });
    try {
      await entered;
      await vi.waitFor(() => {
        expect(pluginObserved).toBe(true);
        expect(nativeObserved).toBe(true);
      });
    } finally { releaseInventory(); await preview; }
    expect(DaemonMcpServersPreviewResponseSchema.parse(await preview)).toMatchObject({ ok: true });
  });

  it('starts the read-only Artifact inventory while Account catalog admission is still pending', async () => {
    const { rpcHandlerManager } = register();
    const get = vi.mocked(axios.get).getMockImplementation()!;
    let enteredCatalog!: () => void;
    let releaseCatalog!: () => void;
    const entered = new Promise<void>(resolve => { enteredCatalog = resolve; });
    const released = new Promise<void>(resolve => { releaseCatalog = resolve; });
    let inventoryObserved = false;
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      const path = new URL(String(args[0])).pathname;
      if (path === '/v1/account/entity-rows/mcp') { enteredCatalog(); await released; }
      if (path === '/v1/artifacts') inventoryObserved = true;
      return get(...args);
    });
    const preview = rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
      { machineId: 'm1', agentId: 'codex' });
    try {
      await entered;
      await vi.waitFor(() => expect(inventoryObserved).toBe(true));
    } finally { releaseCatalog(); await preview; }
    expect(DaemonMcpServersPreviewResponseSchema.parse(await preview)).toMatchObject({ ok: true });
  });

  it('projects selected skill content through the existing Artifact batch read without per-skill requests', async () => {
    const { rpcHandlerManager } = register();
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const post = vi.mocked(axios.post).getMockImplementation()!;
    const artifacts = ['selected-skill', 'off-skill'].map(id => ({ id, ownerAccountId: 'account', access: 'owner' as const,
      encryptionMode: 'plain' as const, publicAudience: 'none' as const, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      header: encodePlainArtifactStoredContent(PromptBundleArtifactHeaderV1Schema.parse({ v: 1, kind: 'prompt_bundle.v2',
        title: id, bundleSchemaId: 'skills.skill_md_v1' })),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, createdAtMs: 1, updatedAtMs: 1, entries: [{
        path: 'SKILL.md', contentKind: 'utf8', contentBase64: Buffer.from(`---\nname: ${id}-content\n---\nRead it.`).toString('base64'),
      }] }) }),
    }));
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      const path = new URL(String(args[0])).pathname;
      if (path === '/v1/artifacts') {
        const items = artifacts.map(({ body: _body, ...header }) => header);
        return { status: 200, data: new URL(String(args[0])).searchParams.has('kind')
          ? { items, hasUnclassified: false } : items };
      }
      // Isolated item routes are unavailable; a read preview must use the admitted batch.
      if (path.startsWith('/v1/artifacts/')) return { status: 503, data: {} };
      return get(...args);
    });
    vi.mocked(axios.post).mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname !== '/v1/artifacts/read') return post(...args);
      const request = ArtifactReadBatchInputV1Schema.parse(args[1]);
      expect(request.artifactIds).toEqual(['selected-skill']);
      return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({ items: request.artifactIds.map(artifactId => ({
        artifactId, ok: true, artifact: artifacts.find(item => item.id === artifactId), recipientCensus: null,
      })) }) };
    });
    const result = DaemonMcpServersPreviewResponseSchema.parse(await rpcHandlerManager.invokeLocal(
      RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'm1', agentId: 'codex', capabilitySelection: {
        skills: { v: 1, forceIncludeSkillIds: ['selected-skill'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
      } },
    ));
    expect(result).toMatchObject({ ok: true, skills: { items: expect.arrayContaining([
      expect.objectContaining({ id: 'selected-skill', name: 'selected-skill-content', state: 'delivered' }),
      expect.objectContaining({ id: 'off-skill', state: 'off' }),
    ]) } });
  });

  it('keeps an unavailable Account catalog as a refusal without preview data', async () => {
    const { rpcHandlerManager, diagnostics } = register({ unavailable: true });
    const result = DaemonMcpServersPreviewResponseSchema.parse(await rpcHandlerManager.invokeLocal(
      RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'm1', directory: 'C:\\workspace', agentId: 'claude' },
    ));
    expect(result).toMatchObject({ ok: false, errorCode: 'internal_error' });
    expect(result).not.toHaveProperty('managed');
    expect(result).not.toHaveProperty('skills');
    expect(diagnostics).toEqual([expect.objectContaining({ outcomeCode: 'internal_error' })]);
  });

  it('withdraws a cancelled retained preview without returning private entries', async () => {
    let enterDetection!: () => void;
    let releaseDetection!: () => void;
    const entered = new Promise<void>(resolve => { enterDetection = resolve; });
    const released = new Promise<void>(resolve => { releaseDetection = resolve; });
    const { rpcHandlerManager, diagnostics } = register({ detectionReady: async () => { enterDetection(); await released; } });
    const controller = new AbortController();
    const request = rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
      { machineId: 'm1', directory: 'C:\\workspace', agentId: 'claude' }, { signal: controller.signal });
    const settled = request.then(value => ({ status: 'returned' as const, value }), error => ({ status: 'thrown' as const, error }));
    try {
      await Promise.race([entered, settled.then(() => { throw new Error('Preview settled before the held discovery boundary'); })]);
      controller.abort();
      releaseDetection();
      expect(await settled).toMatchObject({ status: 'thrown', error: { name: 'AbortError' } });
      expect(diagnostics).toEqual([expect.objectContaining({ method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
        outcomeCode: 'request_cancelled' })]);
      expect(rpcHandlerManager.getActiveHandlerExecutions()).toEqual([]);
    } finally { releaseDetection(); await settled; }
  });

  it.each([
    { rules: [] },
    { rules: [{ ...catalog.bindings[0]!, target: { t: 'machine' as const, machineId: 'elsewhere' } }] },
    { rules: [{ ...catalog.bindings[0]!, target: { t: 'allMachines' as const }, agentId: 'codex' }] },
  ])('previews explicit Session inclusion through the registered producer independent of defaults %j', ({ rules }) => {
    const { handlers } = register({ rules });
    const preview = handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW);
    if (!preview) throw new Error('Missing preview registration');
    return preview({ machineId: 'm1', directory: '/repo', agentId: 'claude', capabilitySelection: {
      mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['srv-row'], forceExcludeServerIds: [] },
    } }).then(raw => {
      expect(DaemonMcpServersPreviewResponseSchema.parse(raw), JSON.stringify(raw)).toMatchObject({ ok: true,
        managed: [{ serverId: 'srv-row', selected: true, selectable: true, reasonCode: 'forced_included' }] });
    });
  });

  it('keeps released preview input and gives the valid current carrier precedence without malformed fallback', async () => {
    const { handlers } = register();
    const preview = handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW)!;
    const target = { machineId: 'm1', directory: 'C:\\workspace', agentId: 'claude' };
    const legacy = { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: ['srv-row'] };
    expect(await preview({ ...target, selection: legacy })).toMatchObject({ ok: true,
      managed: [{ serverId: 'srv-row', selected: false, reasonCode: 'forced_excluded' }] });
    expect(await preview({ ...target, selection: legacy, capabilitySelection: {
      mcp: { ...legacy, forceExcludeServerIds: [] },
      skills: { v: 1, forceIncludeSkillIds: ['lint'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
    } })).toMatchObject({ ok: true, managed: [{ serverId: 'srv-row', selected: true }] });
    expect(await preview({ ...target, selection: legacy, capabilitySelection: { mcp: 'invalid' } }))
      .toMatchObject({ ok: false, errorCode: 'invalid_request' });
  });

  it('forwards the authoritative Project key to the existing preview producer without a directory-derived association', async () => {
    const { handlers } = register({ project: true });
    const preview = handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW)!;
    const target = { machineId: 'm1', directory: 'C:\\workspace', agentId: 'claude' };
    expect(await preview({ ...target, projectKey: 'project' })).toMatchObject({ ok: true,
      managed: [{ serverId: 'srv-row', selected: true }] });
    expect(await preview({ ...target, projectKey: 'other' })).toMatchObject({ ok: true,
      managed: [{ serverId: 'srv-row', selected: false }] });
    const unassociated = await preview(target);
    expect(unassociated, JSON.stringify(unassociated)).toMatchObject({ ok: true, managed: [{ serverId: 'srv-row', selected: false }] });
    expect(await preview({ ...target, projectKey: 1 })).toMatchObject({ ok: false, errorCode: 'invalid_request' });
  });

  it('returns pending preparation for an unavailable Home Project association', async () => {
    const { rpcHandlerManager } = register({ project: true });
    // The running daemon publishes its Account before the finite preview borrows it.
    await runWithServerHttpBaseUrl('https://home.example.test', () => bootstrapAccountSettingsContext({
      credentials: { token: 'rpc-mcp-account', encryption: null }, mode: 'blocking', refresh: 'force', publication: 'active',
      honorAccountSettingsModeEnv: false,
    }));
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, ...args) =>
      new URL(String(url)).pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`
        ? { status: 200, data: { status: 'invalid-stored-content' } }
        : post(url, ...args));
    const result = await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, {
      machineId: 'm1', directory: 'C:\\workspace', agentId: 'claude',
    });
    const admittedProjectRead = vi.mocked(axios.post).mock.calls.some(([url]) =>
      new URL(String(url)).pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`);
    expect(result, JSON.stringify({ result, admittedProjectRead })).toMatchObject({
      ok: false, errorCode: 'preparation_pending', reason: 'project_association_unavailable',
    });
    expect(admittedProjectRead).toBe(true);
  });

  it('previews a Project-scoped plugin MCP server only in an accepted checkout for that Project', async () => {
    const pluginId = 'acme.project-scoped-mcp';
    const serverId = mcpPluginItemIdV1({ pluginId, localId: 'tools' });
    const projectKey = 'scope-project';
    const otherProjectKey = 'other-project';
    const directory = process.cwd();
    const otherDirectory = join(directory, 'other-checkout');
    const { rpcHandlerManager } = register();
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      happyHomeDir: configuration.happyHomeDir,
      resolveContributes: async happyHomeDir => {
        const contributes = await resolvePluginContributes({ happyHomeDir });
        return createResolvedContributionRegistry({ ...contributes, pluginEnablementById: {
          ...contributes.pluginEnablementById,
          [pluginId]: { enabled: true, machineEnabled: true, projectScope: { kind: 'only', projectKeys: [projectKey] } },
        } });
      },
      plugins: [{ manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { mcp: { servers: [
        { id: 'tools', title: 'Scoped tools', kind: 'static', transport: { kind: 'http', url: 'https://scope.test/mcp' } },
      ] } } }), files: { 'daemon.mjs': 'export function activate() {}' } }],
    });
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname !== `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return post(...args);
      const serverId = ProjectAccountRowListRequestV1Schema.parse(args[1]).serverId!;
      const rows = [[directory, projectKey], [otherDirectory, otherProjectKey]].map(([rootPath, associatedProject], index) => {
        const key = { kind: 'workspace-ref', serverId, id: `checkout-${index}` };
        return { key, revision: 1, content: { t: 'plain', v: {
          key, value: { id: key.id, serverId, machineId: 'm1', rootPath, projectKey: associatedProject, createdAtMs: 1 },
        } } };
      });
      return { status: 200, data: ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows }) };
    });
    const preview = async (request: Readonly<{ directory?: string; projectKey?: string }>) => {
      const response = DaemonMcpServersPreviewResponseSchema.parse(await rpcHandlerManager.invokeLocal(
        RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, { machineId: 'm1', agentId: 'claude', ...request,
          capabilitySelection: { mcp: { v: 1, managedServersEnabled: true,
            forceIncludeServerIds: [serverId], forceExcludeServerIds: [] } },
        },
      ));
      if (!response.ok) throw new Error(`Preview failed: ${response.error}`);
      return response.mcp.items.find(item => item.id === serverId);
    };
    try {
      expect(await preview({ directory })).toMatchObject({ id: serverId, source: 'plugin' });
      expect(await preview({ directory: otherDirectory, projectKey: otherProjectKey })).toBeUndefined();
      expect(await preview({ directory: otherDirectory, projectKey })).toBeUndefined();
      expect(await preview({})).toBeUndefined();
    } finally {
      await fixture.dispose();
    }
  });

  it('tests a saved row server with Windows binding roots and nullable env patches', async () => {
    const { handlers, probe, readObservedProtectedEnv } = register();
    const result = await handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!({
      t: 'byId', machineId: 'm1', directory: 'C:\\workspace\\child', serverId: 'srv-row', bindingId: 'binding-row',
    });
    expect(result).toMatchObject({ ok: true, toolCount: 1, toolNamesSample: ['echo'], durationMs: expect.any(Number) });
    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({
      env: expect.objectContaining({ HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE: expect.any(String) }),
    }) }));
    expect(readObservedProtectedEnv()).toEqual({ KEEP: 'present', EXTRA: 'override' });
  });

  it('returns a typed refusal for unavailable catalog facts before probing', async () => {
    const { handlers, probe } = register({ unavailable: true });
    const result = await handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!({
      t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row',
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'materialization_failed' });
    expect(probe).not.toHaveBeenCalled();
  });

  it('refuses a retired finite Account capture rather than using another active catalog', async () => {
    const { handlers, probe } = register({ retire: true });
    const result = await handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!({
      t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row',
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'materialization_failed' });
    expect(probe).not.toHaveBeenCalled();
    expect(getActiveAccountSettingsSnapshot()?.scopeKey).toBe('replacement-account');
  });

  it('refuses OS probe dispatch when literal-only materialization retires the captured Account', async () => {
    const { handlers, probe } = register({ retireDuringMaterialization: true });
    const result = await handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!({
      t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row',
    });
    expect(getActiveAccountSettingsSnapshot()?.scopeKey).toBe('replacement-account');
    expect(result).toMatchObject({ ok: false, errorCode: 'materialization_failed' });
    expect(probe).not.toHaveBeenCalled();
  });

  it('refuses private preview results when machine detection retires the captured Account', async () => {
    const { handlers } = register({ retireDuringDetection: true });
    const result = await handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW)!({
      machineId: 'm1', directory: 'C:\\workspace', agentId: 'claude',
    });
    expect(getActiveAccountSettingsSnapshot()?.scopeKey).toBe('replacement-account');
    expect(result).toMatchObject({ ok: false, errorCode: 'internal_error' });
    expect(result).not.toHaveProperty('managed');
  });

  it('keeps original Account lifetime custody across an admitted-load handoff', async () => {
    const { handlers, probe, stopHandoffObservation, didReenter, probeObservedReentry } = register({ reenterDuringHandoff: true });
    try {
      const result = await handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!({
        t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row',
      });
      expect(didReenter()).toBe(true);
      // If the incumbent dispatched, establish that it blessed the old facts
      // after re-entry rather than merely observing an already-issued effect.
      if (probe.mock.calls.length > 0) expect(probeObservedReentry()).toBe(true);
      expect(result).toMatchObject({ ok: false, errorCode: 'materialization_failed' });
      expect(probe).not.toHaveBeenCalled();
    } finally {
      stopHandoffObservation();
    }
  });

  it.each(['updated', 'conflict'] as const)('tests an installed plugin id through registration and snapshot CAS (%s)', async writeStatus => {
    let phase = 'plugin_admission';
    const boundaryPhases: Record<string, number> = {};
    childBoundary.observe = value => { boundaryPhases[value] = (boundaryPhases[value] ?? 0) + 1; };
    onTestFailed(() => console.error('[MCP fixture boundary]', { phase, boundaryPhases }));
    const pluginId = `acme.mcp-test.${writeStatus}`;
    const serverId = `plugin:${pluginId}/tools`;
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      happyHomeDir: configuration.happyHomeDir,
      resolveContributes: async happyHomeDir => createResolvedContributionRegistry(await resolvePluginContributes({ happyHomeDir })),
      plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { mcp: { servers: [
          { id: 'tools', title: 'Tools', kind: 'dynamic', sessionScope: 'session' },
        ] } } }),
        files: { 'daemon.mjs': `export function activate(api) {
          api.mcp.registerServer('tools', {
            async listTools() { return { items: [{ name: 'echo', inputSchema: { type: 'object' } }] }; }, async callTool() { return {}; },
            async listResources() { return { items: [] }; }, async listResourceTemplates() { return { items: [] }; },
            async readResource(request) { return { contents: [{ uri: request.uri, text: '' }] }; },
            async subscribeResource() { return { dispose() {} }; }, async listPrompts() { return { items: [] }; },
            async getPrompt() { return { messages: [] }; }, async dispose() {}
          });
        }` },
      }] });
    phase = 'catalog_setup';
    let held: McpServerCatalogV1 = { v: 1, servers: [], bindings: [], pluginServers: {
      [serverId]: { tools: { default: 'ask', overrides: { write: 'off' } } },
    } };
    let revision = 3;
    const { rpcHandlerManager, probe } = register({ realProbe: true,
      env: { ...process.env, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' } });
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (...args) => new URL(String(args[0])).pathname === '/v1/account/entity-rows/mcp'
      ? { status: 200, data: { status: 'present', revision, content: { t: 'plain', v: held } } } : get(...args));
    vi.mocked(axios.post).mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname !== '/v1/account/entity-rows/mcp') return post(...args);
      phase = 'catalog_write';
      const mutation = McpServerCatalogRowMutationV1Schema.parse(args[1]);
      expect(mutation.expectedRevision).toBe(revision);
      if (writeStatus === 'conflict') return { status: 409, data: { status: 'conflict', revision: revision + 1 } };
      const opened = openMcpServerCatalogContentV1({ content: mutation.content, mode: 'plain', material: null });
      if (opened.status !== 'opened') throw new Error('Expected current catalog write');
      held = opened.catalog;
      revision += 1;
      return { status: 200, data: { status: 'updated', revision, cursor: revision } };
    });
    try {
      phase = 'rpc_dispatch';
      const result = DaemonMcpServersTestResponseSchema.parse(await rpcHandlerManager.invokeLocal(
        RPC_METHODS.DAEMON_MCP_SERVERS_TEST, { t: 'byId', serverId, machineId: 'm1', directory: '/tmp' },
      ));
      phase = 'rpc_settled';
      expect(result, JSON.stringify(result)).toMatchObject(writeStatus === 'updated' ? { ok: true, toolCount: 1, toolNamesSample: ['echo'] }
        : { ok: false, errorCode: 'materialization_failed', error: 'mcp_tools_snapshot_conflict' });
      expect(probe).toHaveBeenCalled();
      expect(held.servers).toEqual([]);
      expect(held.pluginServers?.[serverId]?.tools).toEqual({ default: 'ask', overrides: { write: 'off' } });
      if (writeStatus === 'updated') expect(held.pluginServers?.[serverId]?.toolsSnapshot).toMatchObject({
        machineId: 'm1', checkedAt: expect.any(Number), tools: [{ name: 'echo', tokens: expect.any(Number) }],
      });
      else expect(held.pluginServers?.[serverId]?.toolsSnapshot).toBeUndefined();
    } finally {
      phase = 'fixture_disposal';
      try { await fixture.dispose(); }
      finally { phase = 'fixture_disposed'; childBoundary.observe = undefined; }
    }
  });

  it('refuses private tool names after same-Account reentry while the OS probe is in flight', async () => {
    let markProbeStarted = () => {};
    const probeStarted = new Promise<void>(resolve => { markProbeStarted = resolve; });
    let releaseProbe = () => {};
    const probeResult = new Promise<McpServerProbeResult>(resolve => {
      releaseProbe = () => resolve({ tools: [{ name: 'retired-account-private-tool', inputSchema: { type: 'object' } }] });
    });
    const { handlers } = register({ probeResult: async () => { markProbeStarted(); return probeResult; } });
    const request = handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!({
      t: 'byId', machineId: 'm1', directory: 'C:\\workspace', serverId: 'srv-row',
    });
    try {
      await probeStarted;
      const original = getActiveAccountSettingsSnapshot();
      if (!original) throw new Error('Probe did not capture an Account');
      setActiveAccountSettingsSnapshot({ ...original, scopeKey: 'retired-account' });
      setActiveAccountSettingsSnapshot({ ...original });
      releaseProbe();
      const result = await request;
      expect(result).toMatchObject({ ok: false, errorCode: 'materialization_failed' });
      expect(JSON.stringify(result)).not.toContain('retired-account-private-tool');
    } finally {
      releaseProbe();
      await request;
    }
  });
});
