import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import { createServer, request as httpRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import { Server } from 'node:net';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { readSessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { accountSettingsParse, FeaturesResponseSchema, formatSavedSecretCatalogReferenceV1,
  sealSavedSecretResourceStoredContentV1, type McpServerCatalogEntryV1 } from '@happier-dev/protocol';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { prepareSessionEventMessageViaPort } from '@/api/session/client/transcript/sendMessages';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { prepareActiveMcpServerCatalog, refreshActiveMcpServerCatalogAfterChange } from '@/settings/mcp/hydrateMcpServerCatalog';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot,
  type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDeferred } from '@/testkit/async/deferred';
import { getActiveProjectAccountRowsSnapshot, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import * as persistence from '@/persistence';
import type { HappyMcpSessionClient } from '../startHappyServer';
import { resolveRunnerMcpServers as resolveRunnerMcpServersFromHost } from './resolveRunnerMcpServers';
import type { McpRequestAuthPort } from './mcpRequestAuth';
import { McpServerCatalogV1Schema, projectStoredMcpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { diffMcpServerConfigOverride } from '../../../../ui/sources/components/settings/mcpServers/detail/mcpMachineOverride';
import { logger } from '@/ui/logger';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { resolveRunnerMcpMaterialV1 } from '@happier-dev/protocol/ephemeralRunner/runnerMcpMaterial';
import { materializeRunnerMcpMaterial } from '../servers/materializeRunnerMcpMaterial';
import { connectSessionMcpClient } from './sessionMcpLocalClient';
import { startTestMcpHttpServer } from '../bridges/remoteMcpBridge.testkit';
import { parseMcpServerImportV1 } from '@happier-dev/protocol/mcp/servers/import/parseMcpServerImportV1';
import { materializeMcpServerImportV1 } from '@happier-dev/protocol/mcp/servers/import/mcpServerImportV1';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { readClaudeMcpConfigServers } from '../../../../../packages/plugins/claude/src/agent/mcp/configServers';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { requireSessionHolderExecutablePath } from '@/subprocess/supervision/sessionHolder';
import { resolveAgentSessionMcpLaunchConfigs } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { buildCodexAppServerConfigOverrides } from '@happier-dev/plugins-codex/agent/runtime/appServer/config/overrides';
import { SESSION_MCP_BEARER_ENV } from './sessionMcpLocalContext';
import { SelectedMcpFactsSchema } from '@/agent/runtime/session/process/selectedSessionMcpFacts';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';

const packageDownloadNetwork = vi.hoisted(() => ({ origin: '', requests: [] as string[] }));
const endpointRetirementFailure = vi.hoisted(() => ({ path: undefined as string | undefined, armed: false }));
const configRemovalFailure = vi.hoisted(() => ({ path: undefined as string | undefined, armed: false }));

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, unlinkSync(path: Parameters<typeof fs.unlinkSync>[0]) {
    if (configRemovalFailure.armed && typeof path === 'string' && basename(path).startsWith('happier-mcp-stdio-launcher.')) {
      configRemovalFailure.path = path;
      throw Object.assign(new Error('Private config removal failed'), { code: 'EACCES' });
    }
    fs.unlinkSync(path);
  } };
});

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, async rm(path: Parameters<typeof fs.rm>[0], options?: Parameters<typeof fs.rm>[1]) {
    if (endpointRetirementFailure.armed && typeof path === 'string' && basename(path).startsWith('happier-mcp-')) {
      endpointRetirementFailure.path = path;
      throw Object.assign(new Error('Endpoint directory removal failed'), { code: 'EACCES' });
    }
    return await fs.rm(path, options);
  } };
});

// Redirect only the external package-download network boundary. Selection,
// acquisition, materialization and the Session notice projection remain real.
vi.mock('node:https', async importOriginal => {
  const original = await importOriginal<typeof import('node:https')>();
  return { ...original, request: (url: string | URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => {
    if (!packageDownloadNetwork.origin) return original.request(url, options, callback);
    packageDownloadNetwork.requests.push(new URL(String(url)).pathname);
    return httpRequest(packageDownloadNetwork.origin, options, callback);
  } };
});

// The daemon catalog is an IPC boundary. Runtime, bridge, selectors and
// materialization remain real, including the local HTTP listener lifecycle.
const readDaemonPluginCatalogBoundary = vi.hoisted(() => vi.fn(async () => ({ kind: 'available' as const, plugins: [], tools: [] })));

vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  readDaemonPluginCatalog: readDaemonPluginCatalogBoundary,
  requestDaemonPluginActionExecution: async () => ({ matched: false }),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); resetActiveAccountSettingsSnapshotForTests(); withdrawActiveProjectAccountRowsSnapshot(); });
const credentials = { token: 'runner-account', encryption: null, credentialProvenance: 'stored_session' as const };
// These fixtures model direct local CLI composition unless private requester
// custody is explicitly supplied. The real resolver never infers that origin.
const resolveRunnerMcpServers = ((params: Parameters<typeof resolveRunnerMcpServersFromHost>[0]) => {
  return resolveRunnerMcpServersFromHost({ localWorkflow: true, ...params });
}) as typeof resolveRunnerMcpServersFromHost;
function server(id: string): McpServerCatalogEntryV1 {
  return { id, name: id, transport: 'stdio', stdio: { command: 'echo', args: [id] }, env: {}, createdAt: 1, updatedAt: 1 };
}

async function findPrivateStdioConfig(directory: string) {
  const paths = (await readdir(directory)).filter(filename => filename.startsWith('happier-mcp-stdio-launcher.') && filename.endsWith('.json'));
  expect(paths).toHaveLength(1);
  return join(directory, paths[0]!);
}

async function listNativeMcpTools(config: Awaited<ReturnType<typeof resolveRunnerMcpServers>>['mcpServers'][string]) {
  const client = new Client({ name: 'native-mcp-profile-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
    return await client.listTools();
  } finally { await client.close(); }
}
function snapshot(servers: McpServerCatalogEntryV1[] = []): ActiveAccountSettingsSnapshot {
  return { source: 'network', settings: accountSettingsParse({ mcpServersStrictMode: true }),
    rawSettings: {}, settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [],
    scopeKey: resolveAccountSettingsScopeKey(credentials),
    mcpServerCatalog: { status: 'ready', authority: 'active', revision: 2, diagnostics: [],
      catalog: { v: 1, servers, bindings: servers.map(entry => ({ id: `binding-${entry.id}`, serverId: entry.id,
        enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 })) } } };
}
function session(): HappyMcpSessionClient & Required<Pick<HappyMcpSessionClient, 'enqueueSessionEventCommitted'>> {
  return { sessionId: 'session-1', getServerBinding: () => ({ serverId: 'test-home', serverUrl: 'https://test-home.example.test' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'session-1', encryptionMode: 'plain' }),
    updateMetadata: () => undefined,
    enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: true }) };
}
function holdExactHomeProfileAtStorageBoundary(profileId = 'test-home', homeId = 'srv_test-home') {
  vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true,
    servers: { [profileId]: { id: profileId, name: 'Test', serverUrl: 'https://test-home.example.test',
      webappUrl: 'https://test-home.example.test', createdAt: 1, updatedAt: 1,
      homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://test-home.example.test',
        revision: 1, endpoints: [{ kind: 'https', url: 'https://test-home.example.test' }] },
    } } });
}
function resolve(input: Readonly<{ snapshot: ActiveAccountSettingsSnapshot | null; accountSettings?: ActiveAccountSettingsSnapshot['settings']; accountCredentials?: null; includeHappierMcpServer?: boolean }>) {
  vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
  return resolveRunnerMcpServers({ session: session(), credentials,
    ...(input.accountCredentials === null ? { accountCredentials: null } : {}),
    accountSettings: input.accountSettings ?? input.snapshot?.settings ?? accountSettingsParse({}), accountSettingsSnapshot: input.snapshot,
    machineId: 'machine-1', directory: '/tmp/repo', env: {}, tmpDir: null,
    includeHappierMcpServer: input.includeHappierMcpServer });
}

describe('resolveRunnerMcpServers catalog admission', () => {
  it.each(['same revision', 'new revision', 'another Account'] as const)(
    'starts a Full-share Guest with the default selection only when its admitted catalog is current (%s)', async outcome => {
      const guestSession = session();
      const { serverId, serverUrl } = guestSession.getServerBinding();
      const guest = persistence.bindRequesterSessionCredentialScope({ token: 'guest-account', encryption: null }, {
        serverId, serverHttpBaseUrl: serverUrl,
        requesterSession: { sessionId: guestSession.sessionId, homeServerIdentityId: 'srv_test-home',
          attribution: { serverId, accountId: 'guest', machineId: 'machine-1', installationId: 'installation-1' },
          machineAdmission: { custodianAccountId: 'owner', role: 'manage' } },
      });
      holdExactHomeProfileAtStorageBoundary();
      await runWithServerHttpBaseUrl(serverUrl, async () => {
        const scopeKey = resolveAccountSettingsScopeKey(guest);
        const account = { ...snapshot(), scopeKey, mcpServerCatalog: undefined };
        setActiveAccountSettingsSnapshot(account);
        const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
        const refreshRead = createDeferred<void>();
        const releaseRefresh = createDeferred<void>();
        let catalogReads = 0;
        const home = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
          expect(new AxiosHeaders(config?.headers).get('Authorization')).toBe('Bearer guest-account');
          switch (new URL(String(url)).pathname) {
            case '/v1/account/encryption/currentness':
              return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null,
                contentKeyFingerprint: null, updatedAt: 1 } };
            case '/v1/account/entity-rows/mcp': {
              const refreshing = ++catalogReads > 1;
              if (refreshing) {
                refreshRead.resolve();
                await releaseRefresh.promise;
              }
              return { status: 200, data: { status: 'present', revision: refreshing && outcome === 'new revision' ? 1 : 0,
                content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } } };
            }
            default: throw new Error('Unexpected Guest catalog read');
          }
        });
        const captured = { credentials: guest, scopeKey, lifetimeToken };
        await expect(prepareActiveMcpServerCatalog(captured)).resolves.toMatchObject({ status: 'ready', revision: 0 });
        const selected = getActiveAccountSettingsSnapshot()!;
        const operationContext = createInvocationSavedSecretOperationContextV1({
          credentials: guest, snapshot: selected, readSourceSnapshot: getActiveAccountSettingsSnapshot, serverHttpBaseUrl: serverUrl,
          isCurrent: async () => getActiveAccountSettingsSnapshot()?.scopeKey === scopeKey
            && getActiveAccountSettingsSnapshotLifetimeToken() === lifetimeToken,
        });
        let refreshing: ReturnType<typeof refreshActiveMcpServerCatalogAfterChange> | undefined;
        const request = {
          session: { ...guestSession, getPluginMcpPort: () => ({ prepare: async () => {
            // Hold the real Account refresh at the Home HTTP boundary while
            // this independent daemon IPC preparation hands selection back.
            refreshing = refreshActiveMcpServerCatalogAfterChange(captured);
            await refreshRead.promise;
            setImmediate(() => releaseRefresh.resolve());
            return { preparationId: '8888511a-7215-4f28-a706-ce09732d4194', items: [],
              discoverNativeServers: async () => [], materialize: async () => [], dispose: async () => {} };
          } }) },
          credentials: guest, accountSettings: selected.settings, accountSettingsSnapshot: selected, operationContext,
          machineId: 'machine-1', directory: '/tmp/repo', includeHappierMcpServer: false as const,
        };
        try {
          if (outcome === 'another Account') {
            home.mockClear();
            const other = persistence.bindRequesterSessionCredentialScope({ token: 'another-account', encryption: null }, {
              serverId, serverHttpBaseUrl: serverUrl,
              requesterSession: { sessionId: guestSession.sessionId, homeServerIdentityId: 'srv_test-home',
                attribution: { serverId, accountId: 'other', machineId: 'machine-1', installationId: 'installation-1' },
                machineAdmission: { custodianAccountId: 'owner', role: 'manage' } },
            });
            await expect(resolveRunnerMcpServersFromHost({ ...request, accountCredentials: other }))
              .rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'session_requester_unavailable' } });
            expect(home).not.toHaveBeenCalled();
          } else if (outcome === 'new revision') {
            await expect(resolveRunnerMcpServersFromHost(request))
              .rejects.toMatchObject({ code: 'mcp_catalog_unavailable', reason: 'configuration-changed' });
          } else {
            await expect(resolveRunnerMcpServersFromHost(request).then(async profile => {
              try { return profile.mcpServers; }
              finally { await profile.happierMcpServer.stop(); }
            })).resolves.toEqual({});
          }
        } finally {
          releaseRefresh.resolve();
          await refreshing;
        }
      });
    });

  it('prepares selected MCP plugins while the built-in bridge is still reading its catalog', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const catalogStarted = createDeferred<void>();
    const catalogReleased = createDeferred<void>();
    readDaemonPluginCatalogBoundary.mockImplementationOnce(async () => {
      catalogStarted.resolve();
      await catalogReleased.promise;
      return { kind: 'available', plugins: [], tools: [] };
    });
    let materializationStarted = false;
    const owner = { ...session(), getPluginMcpPort: () => ({ prepare: async () => ({
      preparationId: '8888511a-7215-4f28-a706-ce09732d4194',
      items: [],
      discoverNativeServers: async () => [],
      materialize: async (selected: readonly import('../runtimeTypes').ResolvedSessionMcpServer[]) => {
        materializationStarted = true;
        return selected;
      },
      dispose: async () => undefined,
    }) }) };
    const captured = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => snapshot([server('selected')]));
    setActiveAccountSettingsSnapshot(captured);
    const pending = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => resolveRunnerMcpServers({
      session: owner, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo',
    }));
    try {
      await Promise.race([catalogStarted.promise, pending]);
      expect(materializationStarted).toBe(true);
    } finally {
      catalogReleased.resolve();
      const profile = await pending;
      try { expect(Object.keys(profile.mcpServers)).toContain('selected'); }
      finally { await profile.happierMcpServer.stop(); }
    }
  });

  it('retires the selected plugin preparation after it settles when bridge startup fails', async () => {
    const catalogStarted = createDeferred<void>();
    const catalogReleased = createDeferred<void>();
    const materializationReleased = createDeferred<void>();
    const events: string[] = [];
    readDaemonPluginCatalogBoundary.mockImplementationOnce(async () => {
      catalogStarted.resolve();
      await catalogReleased.promise;
      throw new Error('fixture daemon catalog unavailable');
    });
    const owner = { ...session(), enqueueSessionEventCommitted: undefined, getPluginMcpPort: () => ({ prepare: async () => ({
      preparationId: '8888511a-7215-4f28-a706-ce09732d4194',
      items: [],
      discoverNativeServers: async () => [],
      materialize: async (selected: readonly import('../runtimeTypes').ResolvedSessionMcpServer[]) => {
        events.push('materializing');
        await materializationReleased.promise;
        events.push('materialized');
        return selected;
      },
      dispose: async () => { events.push('disposed'); },
    }) }) };
    const captured = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => snapshot([server('selected')]));
    setActiveAccountSettingsSnapshot(captured);
    const pending = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => resolveRunnerMcpServers({
      session: owner, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo',
    }));
    const observed = pending.catch(error => error);
    try {
      await Promise.race([catalogStarted.promise, observed]);
      expect(events).toEqual(['materializing']);
      catalogReleased.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(events).toEqual(['materializing']);
    } finally {
      catalogReleased.resolve();
      materializationReleased.resolve();
      await observed;
    }
    await expect(pending).rejects.toMatchObject({ code: 'daemon_plugin_catalog_unavailable' });
    expect(events).toEqual(['materializing', 'materialized', 'disposed']);
  });

  it.runIf(process.platform === 'linux')('initializes the relay from the managed payload selected for an isolated Agent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-isolated-mcp-payload-'));
    const client = new Client({ name: 'isolated-mcp-fixture', version: '1' });
    const sourceHolder = requireSessionHolderExecutablePath();
    const payload = join(root, 'current');
    const native = join(payload, 'node_modules', '@happier-dev', 'iroh-native', 'native');
    const publishedHolder = join(native, basename(sourceHolder));
    const placement = { managedHappierBinaryPath: join(payload, 'happier') };
    try {
      await mkdir(native, { recursive: true });
      await copyFile(sourceHolder, publishedHolder);
      const profile = await resolveRunnerMcpServersFromHost({ session: session(),
        credentials, accountCredentials: null, accountSettings: null, accountSettingsSnapshot: null,
        machineId: 'machine-1', directory: root, ...placement });
      try {
        const relay = profile.mcpServers.happier!;
        expect(relay.command).toBe(publishedHolder);
        await client.connect(new StdioClientTransport({ command: relay.command, args: [...relay.args ?? []], env: { ...relay.env } }));
      } finally {
        await client.close();
        await profile.happierMcpServer.stop();
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps selected MCP servers and publishes a notice when requester native discovery is unavailable', async () => {
    const notices: unknown[] = [];
    const startupLog = vi.spyOn(logger, 'infoFile');
    const captured = snapshot([{ ...server('selected'), stdio: { command: 'echo', args: ['private-fixture-argument'] } }]);
    const profile = await resolveRunnerMcpServers({ session: { ...session(),
      enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true, delivered: true }; },
      getPluginMcpPort: () => ({ prepare: async () => ({ preparationId: '8888511a-7215-4f28-a706-ce09732d4194', items: [],
        discoverNativeServers: async () => { throw new (await import('@happier-dev/plugin-sdk')).PluginError({ code: 'requester_native_discovery_unavailable', message: 'Native discovery unavailable' }); },
        materialize: async servers => servers, dispose: async () => {},
      }) }),
    }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', agentId: 'claude', agentAcceptsUserMcp: true,
      includeHappierMcpServer: false });
    try {
      expect(Object.keys(profile.mcpServers)).toEqual(['selected']);
      expect(notices.map(readSessionCapabilityNoticeV1)).toContainEqual(expect.objectContaining({ items: [expect.objectContaining({ code: 'requester_native_discovery_unavailable' })] }));
      expect(startupLog.mock.calls).toContainEqual(['[mcp] Startup phase', expect.objectContaining({
        phase: 'capability_selection', selectedServers: [{ serverId: 'selected', wireName: 'selected' }],
      })]);
      expect(startupLog.mock.calls).toContainEqual(['[mcp] Startup phase', expect.objectContaining({
        phase: 'native_discovery', refusalCode: 'requester_native_discovery_unavailable',
      })]);
      expect(startupLog.mock.calls).toContainEqual(['[mcp] Startup phase', expect.objectContaining({
        phase: 'config_materialization', materializedServers: [{ serverId: 'selected', wireName: 'selected' }],
      })]);
      expect(JSON.stringify(startupLog.mock.calls)).not.toContain('private-fixture-argument');
    } finally { await profile.happierMcpServer.stop(); }
  });

  it.each([
    ['single plugins', ['Acme Tools', 'Codex'], 'plugin_account_census_failed', 2],
    ['the whole list', 'all', 'plugin_account_list_failed', 1],
  ] as const)('opens with its servers and says that %s could not be checked', async (_case, uncheckedPluginNames, code, lines) => {
    const notices: unknown[] = [];
    const captured = snapshot([server('selected')]);
    const profile = await resolveRunnerMcpServers({ session: { ...session(),
      enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true, delivered: true }; },
      getPluginMcpPort: () => ({ prepare: async () => ({ preparationId: '8888511a-7215-4f28-a706-ce09732d4194', items: [],
        uncheckedPluginNames, discoverNativeServers: async () => [],
        materialize: async servers => servers, dispose: async () => {},
      }) }),
    }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', agentId: 'claude', agentAcceptsUserMcp: true,
      includeHappierMcpServer: false });
    try {
      expect(Object.keys(profile.mcpServers)).toEqual(['selected']);
      expect(notices).toHaveLength(1);
      const items = readSessionCapabilityNoticeV1(notices[0])?.items ?? [];
      expect(items.map(item => item.code)).toEqual(Array(lines).fill(code));
      if (uncheckedPluginNames !== 'all') expect(items.map(item => item.name)).toEqual(uncheckedPluginNames);
    } finally { await profile.happierMcpServer.stop(); }
  });

  it.each([false, true])('opens without a plugin server that refuses its person and names it, unless every server is required (%s)', async strict => {
    const notices: unknown[] = [];
    const captured = { ...snapshot([server('selected'), server('refusing')]), settings: accountSettingsParse({ mcpServersStrictMode: strict }) };
    const opening = resolveRunnerMcpServers({ session: { ...session(),
      enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true, delivered: true }; },
      getPluginMcpPort: () => ({ prepare: async () => ({ preparationId: '8888511a-7215-4f28-a706-ce09732d4194', items: [], discoverNativeServers: async () => [],
        materialize: async servers => servers.filter(item => item.name !== 'refusing'), dispose: async () => {},
      }) }),
    }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', agentId: 'claude', agentAcceptsUserMcp: true,
      includeHappierMcpServer: false });
    if (strict) return await expect(opening.then(profile => profile.happierMcpServer.stop())).rejects.toThrow('refusing');
    const profile = await opening;
    try {
      expect(Object.keys(profile.mcpServers)).toEqual(['selected']);
      expect(notices.map(readSessionCapabilityNoticeV1)).toMatchObject([{ items: [{ kind: 'mcp_server', name: 'refusing', itemId: 'refusing', detail: 'mcp_list_failed' }] }]);
    } finally { await profile.happierMcpServer.stop(); }
  });

  it.each([false, true])('keeps a birth-unavailable resume MCP-free only for a canonically empty explicit selection (forced include: %s)', async forced => {
    let catalogReads = 0;
    const captured = { ...snapshot([server('selected')]), get mcpServerCatalog(): ActiveAccountSettingsSnapshot['mcpServerCatalog'] {
      catalogReads += 1;
      throw new Error('Explicitly disabled MCP must not inspect the Account catalog');
    } };
    const ids = ['selected', 'plugin:fixture/tools'];
    const pending = resolveRunnerMcpServersFromHost({ session: session(), credentials, accountSettings: captured.settings,
      accountSettingsSnapshot: captured, machineId: 'machine-1', directory: '/tmp/repo', includeHappierMcpServer: false,
      sessionMetadata: { mcpSelectionV1: { v: 1, managedServersEnabled: false,
        forceIncludeServerIds: ids, forceExcludeServerIds: forced ? [] : ids } },
    });
    if (forced) await expect(pending).rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: false });
    else {
      const profile = await pending;
      try {
        expect(Object.keys(profile.mcpServers)).toEqual([]);
        expect(profile.happierMcpServer.supportedSessionReadActions).toEqual([]);
      }
      finally { await profile.happierMcpServer.stop(); }
    }
    expect(catalogReads).toBe(0);
  });
  it.each([false, true])('refuses requester pre-resolved extras even when the catalog selects no servers (restricted: %s)', async restricted => {
    const owner = session();
    holdExactHomeProfileAtStorageBoundary();
    const scoped = persistence.bindRequesterSessionCredentialScope({ ...credentials }, {
      serverId: 'test-home', serverHttpBaseUrl: owner.getServerBinding().serverUrl,
      requesterSession: { sessionId: owner.sessionId, homeServerIdentityId: 'srv_test-home', attribution: {
        serverId: 'test-home', accountId: 'member', machineId: 'machine-1', installationId: 'installation-1',
      } },
    });
    await expect(resolveRunnerMcpServersFromHost({ session: owner, credentials: scoped,
      ...(restricted ? { accountCredentials: null } : {}),
      accountSettings: null, accountSettingsSnapshot: null, machineId: 'machine-1', directory: '/tmp/repo',
      includeHappierMcpServer: false, resolvedMcpServers: { resolved: { command: process.execPath, args: [] } },
    })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: false });
  });
  it.each(['member', 'empty', 'owner'])('reads native config only for admitted selected extras (%s)', async kind => {
    const root = await mkdtemp(join(tmpdir(), 'happier-native-mcp-admission-'));
    await writeFile(join(root, '.claude.json'), JSON.stringify({ mcpServers: { selected: { command: 'native-fixture', args: [] } } }));
    let nativeReads = 0;
    // Plugin discovery is the integration boundary. The actual first-party
    // native config reader, catalog selection and materializer stay real.
    const registry = { contributes: { mcpDiscoverySources: [{ pluginId: 'claude', definition: {
      id: 'native-config', title: 'Native config', loadedInHappierSessions: true, metadata: { agentId: 'claude' },
    } }] }, discoverMcpServersForDetection: async () => {
      nativeReads += 1;
      const detected = await readClaudeMcpConfigServers({ directory: root, env: { HOME: root } });
      return { endpoints: [], detectedServers: detected.servers, warnings: detected.warnings };
    } } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const owner = session();
    if (kind === 'member') holdExactHomeProfileAtStorageBoundary();
    const scopedCredentials = kind === 'member' ? persistence.bindRequesterSessionCredentialScope({ ...credentials }, {
      serverId: 'test-home', serverHttpBaseUrl: owner.getServerBinding().serverUrl,
      requesterSession: { sessionId: owner.sessionId, homeServerIdentityId: 'srv_test-home', attribution: {
        serverId: 'test-home', accountId: 'member', machineId: 'machine-1', installationId: 'installation-1',
      } },
    }) : credentials;
    const selected = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => ({
      ...snapshot(kind === 'empty' ? [] : [server('selected')]), scopeKey: resolveAccountSettingsScopeKey(scopedCredentials),
    }));
    setActiveAccountSettingsSnapshot(selected);
    let profile: Awaited<ReturnType<typeof resolveRunnerMcpServers>> | undefined;
    try {
      const pending = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => resolveRunnerMcpServers({
        session: owner, credentials: scopedCredentials, accountSettings: null, accountSettingsSnapshot: selected, machineId: 'machine-1',
        directory: root, agentId: 'claude', agentAcceptsUserMcp: true, pluginMcpRuntimeRegistry: registry,
        includeHappierMcpServer: false, localWorkflow: kind !== 'member', isolationEnabled: kind === 'member', env: { HOME: root },
      }));
      if (kind === 'member') await expect(pending).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
      else profile = await pending;
      expect(nativeReads).toBe(kind === 'owner' ? 1 : 0);
      if (profile) expect(Object.keys(profile.mcpServers)).toEqual(kind === 'empty' ? [] : ['selected_2']);
    } finally { await profile?.happierMcpServer.stop(); await rm(root, { recursive: true, force: true }); }
  });

  it.each(['missing-local-proof', 'server-only-scope'])('refuses absent Session requester custody before catalog reads (%s)', async kind => {
    const unbound = kind === 'server-only-scope'
      ? persistence.bindRequesterSessionCredentialScope({ ...credentials }, {
        serverId: 'test-home', serverHttpBaseUrl: 'https://test-home.example.test' })
      : credentials;
    await expect(resolveRunnerMcpServersFromHost({ session: session(), credentials: unbound, accountSettings: null,
      localWorkflow: kind === 'server-only-scope', machineId: 'machine-1', directory: '/tmp/repo',
      includeHappierMcpServer: false })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: false });
  });
  it.each(['member', 'owner'])('carries an isolation-off requester profile into Codex thread config after unrelated Account publication (%s)', async accountId => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const homeId = 'srv_test-home';
    const profileId = 'test-home';
    const notices: unknown[] = [];
    const discoveryRequestId = '8888511a-7215-4f28-a706-ce09732d4194';
    const requesterSession: HappyMcpSessionClient = {
      ...session(),
      getServerBinding: () => ({ serverId: profileId, serverUrl: 'https://test-home.example.test' }),
      enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true, delivered: true }; },
      ...(accountId === 'member' ? { getPluginMcpPort: () => ({
        prepare: async () => ({
          preparationId: discoveryRequestId,
          items: [],
          discoverNativeServers: async () => {
            const { PluginError } = await import('@happier-dev/plugin-sdk');
            throw new PluginError({ code: 'requester_native_discovery_unavailable', message: 'Native discovery unavailable',
              details: { requestId: discoveryRequestId } });
          },
          materialize: async servers => servers,
          dispose: async () => {},
        }),
      }) } : {}),
    };
    const requesterCredentials = persistence.bindRequesterSessionCredentialScope({ token: 'member-account', encryption: null }, {
      serverId: profileId, serverHttpBaseUrl: 'https://test-home.example.test',
      requesterSession: { sessionId: 'session-1', homeServerIdentityId: homeId, attribution: {
        serverId: profileId, accountId, machineId: 'machine-1', installationId: 'installation-1',
      } },
    });
    // Persisted profile I/O is the boundary; the exact Home resolver stays real.
    holdExactHomeProfileAtStorageBoundary(profileId, homeId);
    let materialReads = 0;
    const configured = { ...server('requester-tools'), env: { FIXTURE_VALUE: { t: 'literal' as const, v: '${PROTECTED_MATERIAL}' } } };
    const selected = { ...snapshot([configured]), scopeKey:
      runWithServerHttpBaseUrl('https://test-home.example.test', () => resolveAccountSettingsScopeKey(requesterCredentials)) };
    setActiveAccountSettingsSnapshot(selected);
    const processEnv: NodeJS.ProcessEnv = {};
    Object.defineProperty(processEnv, 'PROTECTED_MATERIAL', { enumerable: true, get() { materialReads += 1; return 'fixture-value'; } });
    let machineReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url) !== 'https://test-home.example.test/v1/machines/machine-1') throw new Error('Unexpected requester Home read');
      machineReads += 1;
      setActiveAccountSettingsSnapshot({ ...getActiveAccountSettingsSnapshot()!, settingsVersion: selected.settingsVersion + 1,
        settings: accountSettingsParse({ ...selected.settings, preferredLanguage: 'fr' }) });
      return { status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() }, data: { machine: {
        id: 'machine-1', installationId: 'installation-1', metadata: null, metadataVersion: 0,
        daemonState: null, daemonStateVersion: 0, storageMode: 'plain',
        access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
      } } };
    });
    const resolve = (isolationEnabled: boolean) => resolveRunnerMcpServers({ session: requesterSession, credentials: requesterCredentials,
      accountCredentials: requesterCredentials, accountSettings: null, accountSettingsSnapshot: selected,
      machineId: 'machine-1', directory: process.cwd(), agentId: 'codex', agentAcceptsUserMcp: true,
      env: processEnv, isolationEnabled, includeHappierMcpServer: false });
    const refusal = accountId === 'member' ? await resolve(true).catch((error: unknown) => error) : undefined;
    if (accountId === 'member') {
      expect(refusal).toMatchObject({ code: 'agent_isolation_unavailable', retryable: false,
        details: { reason: 'agent_launch_kind_unavailable', launchKind: 'mcp_stdio' } });
      expect({ materialReads, machineReads }).toEqual({ materialReads: 0, machineReads: 0 });
    }
    // Isolation off runs the requester's own stdio where its Agent runs, a Use
    // guest included (owner ruling 2026-11-23).
    const admitted = await resolve(false);
    try {
      expect(admitted.reach?.selectedServerIds).toEqual(['requester-tools']);
      expect(Object.keys(admitted.mcpServers)).toEqual(['requester_tools']);
      expect(materialReads).toBeGreaterThan(0);
      if (accountId === 'member') {
        expect(notices.map(readSessionCapabilityNoticeV1)).toContainEqual(expect.objectContaining({
          items: [expect.objectContaining({ code: 'requester_native_discovery_unavailable', requestId: discoveryRequestId })],
        }));
      }
      const sdkServers = await resolveAgentSessionMcpLaunchConfigs(admitted.mcpServers, {});
      expect(Object.keys(sdkServers ?? {})).toEqual(['requester_tools']);
      const { mcpConfig: threadConfig } = buildCodexAppServerConfigOverrides(sdkServers ?? {}, { mcpToolPolicy: admitted.mcpToolPolicy });
      expect(threadConfig['mcp_servers.happier__requester_tools.enabled']).toBe(true);
      const launchEnv = threadConfig['mcp_servers.happier__requester_tools.env'];
      expect(threadConfig['mcp_servers.happier__requester_tools.args']).toEqual(['mcp-relay']);
      expect(launchEnv).toMatchObject({ [SESSION_MCP_BEARER_ENV]: expect.any(String) });
      expect(launchEnv).not.toHaveProperty('HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE');
    } finally { await admitted.happierMcpServer.stop(); }
    expect(machineReads).toBe(1);
    if (accountId === 'member') {
      const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: refusal, startupPhase: 'client_start',
      }));
      expect(issue).toMatchObject({ code: 'agent_isolation_unavailable', source: 'dependency_failure',
        failureCause: { phase: 'client_start', failureReason: 'agent_launch_kind_unavailable', launchKind: 'mcp_stdio',
          providerErrorMessage: (refusal as Error).message } });
    }
  });

  it.runIf(process.platform === 'linux')('joins an in-flight custom list and its child before retiring the Session endpoint', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-custom-retirement-'));
    const startedPath = join(root, 'started');
    const closedPath = join(root, 'closed');
    const started = createDeferred<void>();
    const watcher = watch(root, (_event, name) => { if (String(name) === 'started') started.resolve(); });
    const selected = { ...server('selected'), stdio: { command: process.execPath, args: ['-e', `
      const recordClosed=()=>require('node:fs').writeFileSync(${JSON.stringify(closedPath)},'closed');
      process.on('exit',recordClosed);
      process.on('SIGTERM',()=>{recordClosed();process.exit(0)});
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const request=JSON.parse(line); if(request.id===undefined) return;
        if(request.method==='tools/list') { require('node:fs').writeFileSync(${JSON.stringify(startedPath)},'started'); return; }
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{
          protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'selected',version:'1'}
        }})+'\\n');
      });
    `] } };
    const owner = session();
    const captured = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => snapshot([selected]));
    setActiveAccountSettingsSnapshot(captured);
    const profile = await runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => resolveRunnerMcpServers({
      session: owner, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: root, includeHappierMcpServer: false, agentAcceptsUserMcp: false,
      // The cancellation boundary is the real external child, not a second
      // source CLI bootstrap inside its launcher. Catalog/currentness stay real.
      resolvedMcpServers: { selected: selected.stdio },
      localTransport: { agentUid: process.getuid!() },
    }));
    if (!profile.sessionMcpContext) throw new Error('Missing Session MCP context');
    const retiredContext = profile.sessionMcpContext;
    const connection = await connectSessionMcpClient(retiredContext);
    try {
      const listed = connection.client.listTools({ _meta: { 'happier/tool-sources': true } })
        .then(() => ({ ok: true }), () => ({ ok: false }));
      await started.promise;
      await profile.happierMcpServer.stop();
      expect(await readFile(closedPath, 'utf8')).toBe('closed');
      expect(profile.sessionMcpContext).toBeUndefined();
      expect(profile.agentEnvironment).toBeUndefined();
      await expect(connectSessionMcpClient(retiredContext)).rejects.toMatchObject({ code: 'mcp_socket_access_unavailable' });
      // The test owns its SDK client. Endpoint retirement joins host resources;
      // it does not introduce another response/reconnect deadline in the SDK.
      await connection.close();
      expect(await listed).toEqual({ ok: false });
    } finally { watcher.close(); await connection.close(); await profile.happierMcpServer.stop(); await rm(root, { recursive: true, force: true }); }
  });

  it.runIf(process.platform === 'linux')('refuses a retired custom profile before another daemon preparation', async () => {
    let preparations = 0;
    // Daemon IPC is the external boundary; currentness and resolver stay real.
    const owner = { ...session(), getPluginMcpPort: () => ({ prepare: async () => {
      preparations += 1;
      return { preparationId: '8888511a-7215-4f28-a706-ce09732d4194', items: [], discoverNativeServers: async () => [], materialize: async (servers: readonly import('../runtimeTypes').ResolvedSessionMcpServer[]) => servers,
        dispose: async () => undefined };
    } }) };
    const captured = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => snapshot());
    setActiveAccountSettingsSnapshot(captured);
    const profile = await runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => resolveRunnerMcpServers({
      session: owner, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', includeHappierMcpServer: false, agentAcceptsUserMcp: false,
      localTransport: { agentUid: process.getuid!() },
    }));
    if (!profile.sessionMcpContext) throw new Error('Missing Session MCP context');
    const connection = await connectSessionMcpClient(profile.sessionMcpContext);
    try {
      const admittedPreparations = preparations;
      clearActiveAccountSettingsSnapshot();
      await expect(connection.client.listTools({ _meta: { 'happier/tool-sources': true } }))
        .rejects.toMatchObject({ data: { errorCode: 'mcp_catalog_unavailable' } });
      expect(preparations).toBe(admittedPreparations);
    } finally { await connection.close(); await profile.happierMcpServer.stop(); }
  });

  describe('selected custom source delivery', () => {
    beforeAll(async () => {
      // Prepare the real source module before timing MCP behavior; no CLI dist build is needed.
      await import('@/mcp/startHappyServer');
    });

    const exerciseCustomSource = async (delivery: 'default' | 'disabled' | 'native', run?: Readonly<{
      serverDefault: 'allow_all' | 'allow_read_only';
      admittedCeiling: 'default' | 'read-only';
      allowed: boolean;
    }>, exercisePiApprovals = false) => {
      vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
      const root = await mkdtemp(join(tmpdir(), 'happier-custom-permission-'));
      const calledPath = join(root, 'called');
      const selected = { ...server('selected'), ...(run ? { id: 'catalog-selected' } : {}),
        tools: { default: run?.serverDefault ?? 'ask',
        overrides: delivery === 'native' ? {} : { echo: 'off' } satisfies Readonly<Record<string, 'allow' | 'ask' | 'off'>> },
        stdio: { command: process.execPath, args: ['-e', `
          require('node:readline').createInterface({input:process.stdin}).on('line', line => {
            const request=JSON.parse(line);
            if(request.id===undefined) return;
            if(request.method==='tools/call') require('node:fs').writeFileSync(${JSON.stringify(calledPath)},'called');
            const result=request.method==='initialize'
              ? {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'selected',version:'1'}}
              : request.method==='tools/list' ? {tools:[{name:'echo',inputSchema:{type:'object'},annotations:{readOnlyHint:true}}]}
              : {content:[{type:'text',text:'called'}]};
            process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
          });
        `] } };
      const metadata = delivery === 'disabled' ? createTestMetadata({ mcpSelectionV1: {
        v: 1, managedServersEnabled: true, happierToolsEnabled: false,
        forceIncludeServerIds: [], forceExcludeServerIds: [],
      } }) : undefined;
      const owner = { ...session(), ...(metadata ? { getMetadataSnapshot: () => metadata } : {}),
        ...(delivery === 'native' ? { getActiveTurnAdmissionWitness: () => ({
          inputId: 'input-1', turnId: 'turn-1', userMessageSeq: 1, userMessageSeqs: [1],
          causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: run?.admittedCeiling ?? 'default' },
        }) } : {}),
      };
      const captured = runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => snapshot([selected]));
      setActiveAccountSettingsSnapshot(captured);
      const transcript: NormalizedMessage[] = [];
      const record = (agentId: string, data: unknown, localId: string, createdAt: number, meta?: Record<string, unknown>) => {
        const seq = transcript.length + 1;
        const row = normalizeRawMessage(`row-${seq}`, localId, createdAt,
          { role: 'agent', content: { type: 'acp', agentId, data }, ...(meta ? { meta } : {}) }, { seq });
        if (!row) throw new Error('Expected a valid transcript row');
        transcript.push(row);
        return row;
      };
      const permissionSession = createMutableApiSessionClientFixture({
        sessionId: owner.sessionId,
        ...(exercisePiApprovals ? { overrides: {
          async enqueueAgentMessageCommitted(agentId, data, options) {
            record(agentId, data, options?.localId ?? '', options?.createdAt ?? Date.now());
            return { persisted: true, delivered: true };
          },
        } } : {}),
      });
      const permissionRpc = new ServerBoundPermissionRpcHandlerManager(owner.sessionId);
      // Session persistence and authenticated RPC attribution are process boundaries.
      const permission = new ProviderEnforcedPermissionHandler({ ...permissionSession,
        rpcHandlerManager: permissionRpc } as unknown as ApiSessionClient, {
          logPrefix: '[Session custom MCP]',
          ...(delivery === 'native' ? { getWorkspaceWrites: () => 'allow' as const } : {}),
        });
      const runPermission = run ? createRunScopedExecutionPermissionHandler({
        runId: 'delegate', controllerOccurrenceId: 'occurrence-1', handler: permission,
        parentSessionId: owner.sessionId, toolPolicy: { permissionMode: 'default' },
        readInteractionMode: () => 'fail_closed',
      }) : undefined;
      const profile = await runWithServerHttpBaseUrl(owner.getServerBinding().serverUrl, () => resolveRunnerMcpServers({
        session: owner, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
        machineId: 'machine-1', directory: root, includeHappierMcpServer: false, agentAcceptsUserMcp: exercisePiApprovals,
        ...(metadata ? { sessionMetadata: metadata } : {}),
        mcpPermissionHandler: runPermission?.handler ?? permission, localTransport: { agentUid: process.getuid!() },
      }));
      if (!profile.sessionMcpContext) throw new Error('Missing Session MCP context');
      const connection = await connectSessionMcpClient(profile.sessionMcpContext);
      try {
        if (exercisePiApprovals) {
          const native = new Client({ name: 'pi-session-fixture', version: '1' });
          const config = profile.mcpServers.selected!;
          try {
            await native.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
            expect((await native.listTools()).tools.map(tool => tool.name)).toContain('echo');
            const live = createReducer();
            const toolName = 'mcp__selected__echo';
            // The Pi journal and MCP request use the same vendor ID.
            for (const decision of ['denied', 'approved'] as const) {
              const toolCallId = `call_pi_${decision}`;
              const first = transcript.length;
              const call = record('pi', { type: 'tool-call', callId: toolCallId, name: toolName, input: {} },
                `call-${toolCallId}`, Date.now(),
                { source: 'runtime', runtimeEventKind: 'tool-call', runtimeTurnId: 'turn-1' });
              const calling = native.callTool({ name: 'echo', arguments: {}, _meta: { 'happier/tool-call-id': toolCallId } });
              void calling.catch(() => undefined);
              const [requestId, pendingRequest] = await vi.waitFor(() => {
                const requests = Object.entries(permissionSession.__getAgentState().requests ?? {});
                expect(requests).toHaveLength(1);
                return requests[0]!;
              });
              const offer = pendingRequest.nativeChoices!;
              const choice = offer.choices.find(option => option.decision === decision)!;
              // AgentState can reach the App before delivery of the native call.
              reducer(live, [], permissionSession.__getAgentState(), [], { mainHistoryStartLoaded: true });
              reducer(live, [call], permissionSession.__getAgentState(), [], { mainHistoryStartLoaded: true });
              const respond = permissionRpc.handlers.get('session.permission.respond')!;
              await expect(respond({ id: requestId, turnId: pendingRequest.turnId,
                nativeChoice: { requirementId: offer.requirementId, choiceId: choice.id } })).resolves.toBeUndefined();
              const output = await calling;
              expect(permissionSession.__getAgentState().completedRequests?.[requestId]).toMatchObject({
                decision, toolCallId, turnId: 'turn-1',
              });
              if (decision === 'denied') {
                expect(output).toMatchObject({ isError: true, structuredContent: { errorCode: 'permission_denied' } });
                await expect(stat(calledPath)).rejects.toMatchObject({ code: 'ENOENT' });
              } else {
                expect(output).toMatchObject({ content: [{ type: 'text', text: 'called' }] });
                expect(await readFile(calledPath, 'utf8')).toBe('called');
              }
              record('pi', { type: 'tool-result', callId: toolCallId, output, isError: decision === 'denied' },
                `result-${toolCallId}`, Date.now(),
                { source: 'runtime', runtimeEventKind: 'tool-result', runtimeTurnId: 'turn-1' });
              const rows = transcript.slice(first);
              expect(rows).toHaveLength(4);
              reducer(live, rows.slice(1), permissionSession.__getAgentState(), [], { mainHistoryStartLoaded: true });
              const reopened = createReducer();
              reducer(reopened, rows, {}, [], { mainHistoryStartLoaded: true });
              for (const state of [live, reopened]) {
                expect([...state.messages.values()].filter(row => row.tool?.id === toolCallId
                  || row.tool?.id === requestId)).toMatchObject([
                  { tool: { id: toolCallId, result: output, permission: { id: requestId, status: decision } } },
                ]);
              }
            }
          } finally {
            await native.close();
          }
          return;
        }
        const native = await connection.client.listTools();
        const nativeNames = native.tools.map(tool => tool.name);
        if (delivery === 'disabled') expect(nativeNames).toEqual([]);
        else {
          expect(nativeNames).toContain('change_title');
          expect(nativeNames).not.toContain('echo');
        }
        if (delivery === 'native') {
          const listed = await connection.client.listTools({ _meta: { 'happier/tool-sources': true } });
          expect(listed.tools.some(tool => tool.name === 'echo' && tool._meta?.['happier/tool-source'] === 'selected')).toBe(true);
        }
        await expect(stat(calledPath)).rejects.toMatchObject({ code: 'ENOENT' });
        const calling = connection.client.callTool({ name: 'echo', arguments: {},
          _meta: { 'happier/tool-source': 'selected', 'happier/tool-call-id': 'custom-native' } });
        if (run) {
          const result = await calling;
          if (run.allowed) {
            expect(result.structuredContent).toMatchObject({ ok: true });
            expect(await readFile(calledPath, 'utf8')).toBe('called');
          } else {
            expect(result.structuredContent).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
            await expect(stat(calledPath)).rejects.toMatchObject({ code: 'ENOENT' });
          }
          expect(Object.keys(permissionSession.__getAgentState().requests ?? {})).toEqual([]);
          return;
        }
        let returned: Awaited<typeof calling> | undefined;
        void calling.then(value => { returned = value; }, () => undefined);
        if (delivery === 'native') {
          await vi.waitFor(() => expect(returned ?? { pendingIds: Object.keys(permissionSession.__getAgentState().requests ?? {}) })
            .toMatchObject({ pendingIds: [expect.any(String)] }));
          const [requestId, pendingRequest] = Object.entries(permissionSession.__getAgentState().requests ?? {})[0]!;
          const offer = pendingRequest.nativeChoices;
          expect(offer).toMatchObject({ source: 'mcp.tool', choices: expect.arrayContaining([
            { id: 'approved', label: 'Allow once', scope: 'once', decision: 'approved',
              response: { approved: true, decision: 'approved' } },
          ]) });
          expect(offer?.choices).toEqual(expect.arrayContaining([expect.objectContaining({
            id: 'mcp_always_allow', scope: 'localPersistent', decision: 'approved_for_session',
            response: { approved: true, decision: 'approved_for_session' },
            followUp: { actionId: 'mcp.servers.tools.set', input: { serverId: 'selected', tools: { echo: 'allow' } } },
          })]));
          await expect(stat(calledPath)).rejects.toMatchObject({ code: 'ENOENT' });
          const respond = permissionRpc.handlers.get('session.permission.respond')!;
          await expect(respond({ id: requestId, turnId: pendingRequest.turnId,
            nativeChoice: { requirementId: `${offer!.requirementId}-stale`, choiceId: 'approved' }, approved: true })).resolves.toMatchObject({
            ok: false, errorCode: 'permission_response_invalid',
          });
          await expect(stat(calledPath)).rejects.toMatchObject({ code: 'ENOENT' });
          await expect(respond({ id: requestId, turnId: pendingRequest.turnId, nativeChoice: { requirementId: offer!.requirementId, choiceId: 'approved' },
            approved: false, decision: 'denied' })).resolves.toBeUndefined();
          expect(permissionSession.__getAgentState().completedRequests?.[requestId]).toMatchObject({ decision: 'approved' });
          expect((await calling).structuredContent).toMatchObject({ ok: true });
          expect(await readFile(calledPath, 'utf8')).toBe('called');
          expect(permissionSession.__getAgentState().completedRequests?.[requestId]).toMatchObject({
            decision: 'approved', nativeChoice: { requirementId: offer!.requirementId, choiceId: 'approved' },
          });
          expect(permissionSession.__getAgentState().completedRequests?.[requestId]).not.toHaveProperty('toolCallId');
          return;
        } else {
          expect((await calling).structuredContent).toMatchObject({ ok: false, errorCode: 'permission_denied' });
          await expect(stat(calledPath)).rejects.toMatchObject({ code: 'ENOENT' });
        }
        const listed = await connection.client.listTools({ _meta: { 'happier/tool-sources': true } });
        expect(listed.tools.filter(tool => tool._meta?.['happier/tool-source'] === 'selected').map(tool => tool.name)).toEqual([]);
        clearActiveAccountSettingsSnapshot();
        await expect(connection.client.listTools({ _meta: { 'happier/tool-sources': true } }))
          .rejects.toMatchObject({ data: { errorCode: 'mcp_catalog_unavailable' } });
        await expect(stat(calledPath)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await runPermission?.dispose('test-finished');
        await permission.reset();
        await connection.close();
        await profile.happierMcpServer.stop();
        await rm(root, { recursive: true, force: true });
      }
    };

    it.runIf(process.platform === 'linux').each(['default', 'disabled'] as const)(
      'keeps custom source permission and Account currentness with %s built-in delivery', exerciseCustomSource);
    it.runIf(process.platform === 'linux')('rejects a stale native requirement before a custom MCP tool effect',
      () => exerciseCustomSource('native'));
    it.runIf(process.platform === 'linux')('shows one selected MCP tool row for either Pi approval answer',
      () => exerciseCustomSource('native', undefined, true));

    it.runIf(process.platform === 'linux').each([
      { serverDefault: 'allow_all', admittedCeiling: 'default', allowed: true },
      { serverDefault: 'allow_read_only', admittedCeiling: 'read-only', allowed: true },
      { serverDefault: 'allow_all', admittedCeiling: 'read-only', allowed: false },
    ] as const)('reports the selected MCP outcome for Default Runs with $serverDefault and a $admittedCeiling ceiling',
      run => exerciseCustomSource('native', run));
  });

  it.runIf(process.platform === 'linux')('creates the owning authenticated Session bridge for extension delivery without advertising a duplicate native MCP server', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const captured = snapshot();
    const result = await resolveRunnerMcpServers({ session: session(), credentials,
      accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', env: {},
      includeHappierMcpServer: false,
      localTransport: { agentUid: process.getuid!() },
    });
    try {
      expect(result.mcpServers).not.toHaveProperty('happier');
      expect(Reflect.get(result, 'sessionMcpContext')).toMatchObject({ v: 1,
        socketPath: expect.any(String), bearerToken: expect.any(String) });
    } finally { await result.happierMcpServer.stop(); }
    expect(result.sessionMcpContext).toBeUndefined();
  });

  it.each(['optional', 'strict', 'reviewed'] as const)('reports a missing configured runner without acquiring replacement tooling (scope=%s)', async scope => {
    const strictMode = scope === 'strict';
    const root = await mkdtemp(join(tmpdir(), 'happier-mcp-download-refusal-'));
    const fixture = createServer((_request, response) => { response.writeHead(403).end(); });
    await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
    const address = fixture.address();
    if (!address || typeof address === 'string') throw new Error('Expected fixture listener');
    packageDownloadNetwork.origin = `http://127.0.0.1:${address.port}`;
    packageDownloadNetwork.requests = [];
    const captured = { ...snapshot([{ ...server('unavailable-id'), name: 'package-tools',
      stdio: { command: 'npx', args: ['fixture-package'] } }, server('available')]),
      settings: accountSettingsParse({ mcpServersStrictMode: strictMode }) };
    const notices: unknown[] = [];
    const env = { HOME: root, HAPPIER_HOME_DIR: root, HAPPIER_PNPM_BIN: '', PATH: '' };
    try {
      if (scope === 'reviewed') {
        if (captured.mcpServerCatalog?.status !== 'ready') throw new Error('Expected ready catalog');
        const prepared = resolveRunnerMcpMaterialV1({
          settings: { ...captured.mcpServerCatalog.catalog, strictMode: false }, agentId: 'codex',
          agentAcceptsUserMcp: true, resolveSavedSecret: () => null,
        });
        if (!prepared.ok) throw new Error('Expected reviewed MCP material');
        await expect(materializeRunnerMcpMaterial({ material: prepared.material, directory: root, sessionId: 'session-reviewed',
          processEnv: env, tmpDir: root })).rejects.toThrow(/Failed to materialize MCP server package-tools: Configured MCP command npx was not found/);
      } else {
        const resolution = resolveRunnerMcpServers({ session: { ...session(),
          enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true, delivered: true }; } },
          credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
          machineId: 'machine-1', directory: root, tmpDir: root, includeHappierMcpServer: false, env });
        if (strictMode) {
          await expect(resolution).rejects.toThrow(/Failed to materialize MCP server package_tools: Configured MCP command npx was not found/);
          expect(notices).toEqual([]);
        } else {
          const result = await resolution;
          try {
            expect(Object.keys(result.mcpServers)).toEqual(['available']);
            expect(notices.map(readSessionCapabilityNoticeV1).filter(Boolean)).toEqual([{ v: 1, items: [{
              kind: 'mcp_server', name: 'package_tools', itemId: 'unavailable-id', code: 'invalid_server',
              detail: expect.stringContaining('Configured MCP command npx was not found'),
            }] }]);
          } finally { await result.happierMcpServer.stop(); }
        }
      }
      // Missing user tooling is a prerequisite failure, never an implicit download.
      expect(packageDownloadNetwork.requests).toEqual([]);
    } finally {
      packageDownloadNetwork.origin = '';
      packageDownloadNetwork.requests = [];
      await new Promise<void>((resolve, reject) => fixture.close(error => error ? reject(error) : resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
  it('applies the editor session-folder difference after catalog storage on only the selected machine', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-mcp-session-folder-'));
    const base = { ...server('local'), stdio: { command: 'echo', args: ['base'], cwd: { t: 'path' as const, path: '/base-folder' } } };
    const edited = { ...base, stdio: { ...base.stdio, cwd: { t: 'session' as const } } };
    const difference = diffMcpServerConfigOverride(base, edited);
    if (!difference?.success) throw new Error('Expected a valid session-folder override');
    const captured = snapshot([{ ...base, configOverrides: [{ ...difference.data, target: { t: 'machine', machineId: 'machine-1' } }] }]);
    if (captured.mcpServerCatalog?.status !== 'ready') throw new Error('Expected ready catalog');
    const written = McpServerCatalogV1Schema.parse(captured.mcpServerCatalog.catalog);
    // The stored reader remains tolerant; current writes above use the strict schema.
    const stored = projectStoredMcpServerCatalogV1(JSON.parse(JSON.stringify({ ...written, futureField: true,
      servers: written.servers.map(entry => ({ ...entry, futureField: true })),
    })));
    expect(stored.status).toBe('opened');
    if (stored.status !== 'opened') throw new Error('Expected stored catalog');
    const restored: ActiveAccountSettingsSnapshot = { ...captured,
      mcpServerCatalog: { ...captured.mcpServerCatalog, catalog: stored.catalog } };
    try {
      for (const machineId of ['machine-1', 'machine-2']) {
        const result = await resolveRunnerMcpServers({ session: session(), credentials,
          accountSettings: restored.settings, accountSettingsSnapshot: restored, machineId, directory: '/session-folder',
          env: {}, tmpDir: root, includeHappierMcpServer: false,
        });
        try {
          expect(result.mcpServers.local?.env).not.toHaveProperty('HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE');
          expect(JSON.parse(await readFile(await findPrivateStdioConfig(root), 'utf8'))).toMatchObject({
            command: 'echo', args: ['base'], cwd: machineId === 'machine-1' ? '/session-folder' : '/base-folder',
          });
        } finally { await result.happierMcpServer.stop(); }
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it.each(['zero-rules', 'another-machine', 'another-agent'] as const)('materializes a Session include with %s while keeping unsupported Agent refusal', async scenario => {
    const captured = snapshot([server('included')]);
    if (captured.mcpServerCatalog?.status !== 'ready') throw new Error('Missing catalog');
    captured.mcpServerCatalog.catalog.bindings = scenario === 'zero-rules' ? [] : [{
      ...captured.mcpServerCatalog.catalog.bindings[0]!,
      ...(scenario === 'another-machine' ? { target: { t: 'machine', machineId: 'other' } as const } : { agentId: 'gemini' }),
    }];
    const input = { session: session(), credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/repo', agentId: 'codex', agentAcceptsUserMcp: true,
      sessionMetadata: { mcpSelectionV1: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['included'], forceExcludeServerIds: [] } },
      includeHappierMcpServer: false as const };
    const result = await resolveRunnerMcpServers(input);
    try { expect(Object.keys(result.mcpServers)).toEqual(['included']); }
    finally { await result.happierMcpServer.stop(); }
    const unsupported = await resolveRunnerMcpServers({ ...input, agentAcceptsUserMcp: false });
    try { expect(unsupported.mcpServers).toEqual({}); }
    finally { await unsupported.happierMcpServer.stop(); }
  });
  it.each([false, true])('keeps reach independent from machine cwd/env overrides (Everywhere On=%s)', async enabled => {
    const root = await mkdtemp(join(tmpdir(), 'happier-mcp-machine-config-'));
    const captured = snapshot([{ ...server('local'), stdio: { command: 'echo', args: ['base'], cwd: { t: 'session' } },
      env: { REGION: { t: 'literal', v: 'base' } }, configOverrides: [{
        target: { t: 'machine', machineId: 'machine-1' }, stdio: { cwd: { t: 'path', path: '~\\custom\\mcp' } },
        envPatch: { REGION: { t: 'literal', v: 'machine' } },
      }],
    }]);
    if (captured.mcpServerCatalog?.status !== 'ready') throw new Error('Expected ready catalog');
    captured.mcpServerCatalog.catalog.bindings[0]!.enabled = enabled;
    const result = await resolveRunnerMcpServers({ session: session(), credentials,
      accountSettings: captured.settings, accountSettingsSnapshot: captured, machineId: 'machine-1', directory: '/repo',
      env: { HOME: root, USERPROFILE: root }, tmpDir: root, includeHappierMcpServer: false,
    });
    try {
      if (!enabled) expect(result.mcpServers).toEqual({});
      else {
        expect(result.mcpServers.local?.env).not.toHaveProperty('REGION');
        expect(result.mcpServers.local?.env).not.toHaveProperty('HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE');
        expect(JSON.parse(await readFile(await findPrivateStdioConfig(root), 'utf8'))).toMatchObject({
          command: 'echo', args: ['base'], cwd: join(root, 'custom', 'mcp'), env: { REGION: 'machine' },
        });
      }
    } finally { await result.happierMcpServer.stop(); await rm(root, { recursive: true, force: true }); }
  });
  it('resolves Project rules once before materializing and refuses an unreadable association', async () => {
    const base = snapshot([server('tools')]);
    if (base.mcpServerCatalog?.status !== 'ready') throw new Error('Expected ready catalog');
    const projectCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'mcp-project-account' })).toString('base64url')}.signature`, encryption: null, credentialProvenance: 'stored_session' as const };
    const serverHttpBaseUrl = session().getServerBinding().serverUrl;
    const captured = { ...base, mcpServerCatalog: { ...base.mcpServerCatalog, catalog: { ...base.mcpServerCatalog.catalog,
      bindings: base.mcpServerCatalog.catalog.bindings.map(rule => ({ ...rule, target: { t: 'project' as const, projectKey: 'project' } })),
    } }, scopeKey: runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey({ token: projectCredentials.token })) };
    const operationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
      credentials: projectCredentials, snapshot: captured, serverHttpBaseUrl, isCurrent: async () => true,
    }));
    const serverId = session().getServerBinding().serverId;
    const key = { kind: 'workspace-ref', serverId, id: 'checkout' };
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 0 } });
    const request = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete', rows: [
      { key, revision: 1, content: { t: 'plain', v: { key, value: { id: 'checkout', serverId, machineId: 'machine-1',
        rootPath: '/repo', projectKey: 'project', createdAtMs: 1 } } } },
    ] } });
    const input = { session: session(), credentials: projectCredentials, accountSettings: captured.settings, accountSettingsSnapshot: captured, operationContext,
      machineId: 'machine-1', directory: '/repo', agentId: 'codex', agentAcceptsUserMcp: true,
      sessionMetadata: { workspaceId: 'checkout', projectId: 'project', path: '/repo' }, includeHappierMcpServer: false as const };
    const result = await resolveRunnerMcpServers(input);
    try {
      expect(Object.keys(result.mcpServers)).toEqual(['tools']);
      expect(getActiveProjectAccountRowsSnapshot()).toBeNull();
    } finally { await result.happierMcpServer.stop(); }
    expect(request.mock.calls.filter(call => call[0].endsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`))).toHaveLength(1);
    request.mockRejectedValue(new Error('network_unavailable'));
    await expect(resolveRunnerMcpServers(input)).rejects.toMatchObject({ code: 'preparation_pending', reason: 'project_association_unavailable' });
    request.mockClear();
    const unsupported = await resolveRunnerMcpServers({ ...input, agentAcceptsUserMcp: false });
    try { expect(Object.keys(unsupported.mcpServers)).toEqual([]); } finally { await unsupported.happierMcpServer.stop(); }
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    ['mcp_catalog_unavailable', 'mcp_catalog_unavailable'],
    ['mcp_resource_mismatch', 'mcp_resource_mismatch'],
    ['native_agent_privileged_effect_authority_unavailable', 'native_agent_privileged_effect_authority_unavailable'],
    ['native_agent_privileged_effect_outcome_unknown', 'native_agent_privileged_effect_outcome_unknown'],
    ['native_agent_privileged_effect_authority_unavailable', 'agent_runtime_daemon_service_forbidden', 'daemon_service_dispatch', 'agent_runtime_daemon_service_forbidden'],
    ['untrusted exception with private connection details', 'mcp_request_auth_unavailable'],
  ])('keeps other servers available and reports a safe refusal when OAuth admission fails (%s)', async (failure, failureCode, failureCheckpoint = 'request_auth_open', causeCode?: string) => {
    const warnings = vi.spyOn(logger, 'debug');
    const notices: unknown[] = [];
    const captured = snapshot([server('static'), { id: 'oauth', name: 'oauth', transport: 'http', remote: { url: 'https://mcp.example.test/path', headers: {}, auth: { kind: 'oauth' } }, env: {}, createdAt: 1, updatedAt: 1 }]);
    const nonStrict = { ...captured, settings: accountSettingsParse({ mcpServersStrictMode: false }) };
    const result = await resolveRunnerMcpServers({ session: { ...session(),
      enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true, delivered: true }; },
      getMcpRequestAuthPort: () => ({
      open: async () => { throw new Error(failure, causeCode ? { cause: { code: causeCode, stage: 'dispatch' } } : undefined); }, close: async () => undefined,
    }) }, credentials, accountSettings: nonStrict.settings, accountSettingsSnapshot: nonStrict,
    machineId: 'machine-1', directory: '/repo', tmpDir: null, includeHappierMcpServer: false });
    try {
      expect(Object.keys(result.mcpServers)).toEqual(['static']);
      expect(warnings.mock.calls).toContainEqual(['[mcp] Materialization warnings', {
        warningCount: 1, warnings: [{ serverName: 'oauth', serverId: 'oauth', code: 'invalid_server',
          failureCode, failureCheckpoint }],
      }]);
      expect(JSON.stringify(notices)).not.toContain('failureCheckpoint');
      expect(JSON.stringify(notices)).not.toContain('native_agent_privileged_effect');
      expect(JSON.stringify(warnings.mock.calls)).not.toMatch(/private connection details|https:\/\/mcp\.example\.test/u);
    } finally { await result.happierMcpServer.stop(); }
  });
  it('uses the materializer refusal for strict OAuth admission without exposing the port exception', async () => {
    const captured = snapshot([{ id: 'oauth', name: 'oauth', transport: 'http', remote: {
      url: 'https://mcp.example.test/path', headers: {}, auth: { kind: 'oauth' },
    }, env: {}, createdAt: 1, updatedAt: 1 }]);
    const notices: unknown[] = [];
    await expect(resolveRunnerMcpServers({ session: { ...session(),
      enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true, delivered: true }; },
      getMcpRequestAuthPort: () => ({
        open: async () => { throw Object.assign(new Error('private credential transport response'), { code: 'mcp_request_auth_unavailable' }); },
        close: async () => {},
      }),
    }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
    machineId: 'machine-1', directory: '/repo', includeHappierMcpServer: false })).rejects.toThrow(/^mcp_request_auth_unavailable$/);
    expect(notices).toEqual([]);
  });
  it.each(['materialization', 'materialization with a stuck config', 'notice publication'] as const)('preserves %s failure when endpoint cleanup fails', async phase => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const strict = phase !== 'notice publication';
    const diagnostics = vi.spyOn(logger, 'debug');
    const oauth = (id: string): McpServerCatalogEntryV1 => ({ id, name: id, transport: 'http',
      remote: { url: 'https://mcp.example.test/path', headers: {}, auth: { kind: 'oauth' } },
      env: {}, createdAt: 1, updatedAt: 1 });
    const local = { ...server('local'), stdio: { command: 'echo', args: ['local'], cwd: { t: 'session' as const } } };
    const captured = { ...snapshot([oauth('admitted'), oauth('refused'), local]),
      settings: accountSettingsParse({ mcpServersStrictMode: strict }) };
    const root = await mkdtemp(join(tmpdir(), 'runner-startup-failure-'));
    const noticeError = new Error('Fixture transcript commit failed');
    const issued = new Set<string>();
    const retired: string[] = [];
    const dispose = vi.fn(async () => {});
    let materialAtPublication: string | undefined;
    const port: McpRequestAuthPort = {
      async open(input) {
        if (input.serverId === 'refused') throw new Error('mcp_request_auth_unavailable');
        issued.add(input.materializationId);
        return { capabilityFile: join(root, 'capability.json'), resource: input.resource };
      },
      async close(input) { retired.push(input.materializationId); },
    };
    endpointRetirementFailure.armed = true;
    configRemovalFailure.armed = phase === 'materialization with a stuck config';
    try {
      const outcome = await resolveRunnerMcpServers({ session: { ...session(),
        getMcpRequestAuthPort: () => port,
        getPluginMcpPort: () => ({ prepare: async () => ({
          preparationId: '8888511a-7215-4f28-a706-ce09732d4194', items: [],
          discoverNativeServers: async () => [], materialize: async selected => selected, dispose,
        }) }),
        enqueueSessionEventCommitted: async () => {
          materialAtPublication = await findPrivateStdioConfig(root);
          throw noticeError;
        },
      }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/repo', tmpDir: root, env: {} }).then(async profile => {
        await profile.happierMcpServer.stop();
        return null;
      }, (error: unknown) => error);

      expect.soft(endpointRetirementFailure.path).toBeDefined();
      if (strict) expect.soft(outcome).toMatchObject({ message: 'mcp_request_auth_unavailable' });
      else {
        expect.soft(outcome).toBe(noticeError);
        expect.soft(materialAtPublication).toBeDefined();
      }
      expect.soft(issued.size).toBe(1);
      expect.soft(retired).toEqual([...issued]);
      expect.soft(dispose).toHaveBeenCalledOnce();
      expect.soft(configRemovalFailure.path !== undefined).toBe(configRemovalFailure.armed);
      expect.soft(await readdir(root)).toEqual(configRemovalFailure.path ? [basename(configRemovalFailure.path)] : []);
      if (configRemovalFailure.armed) expect.soft(diagnostics.mock.calls).toContainEqual(['[mcp] Refused MCP material cleanup failed']);
    } finally {
      diagnostics.mockRestore();
      configRemovalFailure.armed = false;
      configRemovalFailure.path = undefined;
      endpointRetirementFailure.armed = false;
      const failedDirectory = endpointRetirementFailure.path;
      endpointRetirementFailure.path = undefined;
      if (failedDirectory) await rm(failedDirectory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  it('opens a per-server OAuth capability through the admitted Session port and closes it with the MCP profile', async () => {
    const diagnostics = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    let elapsedMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => elapsedMs);
    const resource = 'https://mcp.example.test/path';
    const captured = snapshot([{ id: 'oauth', name: 'oauth', transport: 'http', remote: { url: resource, headers: {}, auth: { kind: 'oauth' } }, env: {}, createdAt: 1, updatedAt: 1 }]);
    const root = await mkdtemp(join(tmpdir(), 'happier-mcp-runner-auth-'));
    const opened: Array<Parameters<import('./mcpRequestAuth').McpRequestAuthPort['open']>[0]> = [];
    const closed: string[] = [];
    // The authenticated daemon channel is the system boundary; runner selection and materialization stay real.
    const port: import('./mcpRequestAuth').McpRequestAuthPort = {
      async open(input) { opened.push(input); elapsedMs += 700; return { capabilityFile: join(root, 'capability.json'), resource }; },
      async close(input) { closed.push(input.materializationId); },
    };
    let resolved: Awaited<ReturnType<typeof resolveRunnerMcpServers>> | undefined;
    try {
      resolved = await resolveRunnerMcpServers({
        session: { ...session(), getMcpRequestAuthPort: () => port }, credentials,
        accountSettings: captured.settings, accountSettingsSnapshot: captured, machineId: 'machine-1', directory: '/repo', tmpDir: root,
        includeHappierMcpServer: false,
      });
      expect(opened).toHaveLength(1);
      const phases = diagnostics.mock.calls.flatMap(([message, fields]) => message === '[mcp] Startup phase'
        && fields && typeof fields === 'object' ? [fields as Record<string, unknown>] : []);
      expect(phases).toContainEqual(expect.objectContaining({ sessionId: 'session-1', phase: 'request_auth', durationMs: 700, elapsedMs: 700 }));
      expect(phases).toContainEqual(expect.objectContaining({ phase: 'config_materialization', durationMs: 0, elapsedMs: 700 }));
      expect(JSON.stringify(phases)).not.toContain(resource);
      expect(JSON.stringify(phases)).not.toContain(root);
      expect(opened[0]).toMatchObject({ serverId: 'oauth', resource });
      expect(resolved.mcpServers.oauth?.args).toEqual(['mcp-relay']);
      expect(resolved.mcpServers.oauth?.env).not.toHaveProperty('HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE');
      await resolved.happierMcpServer.stop();
      expect(closed).toEqual([opened[0]!.materializationId]);
    } finally { await resolved?.happierMcpServer.stop(); await rm(root, { recursive: true, force: true }); }
  });
  it('binds daemon-prepared OAuth capability opening to the captured attached Run occurrence', async () => {
    const resource = 'https://mcp.example.test/path';
    const captured = snapshot([{ id: 'oauth', name: 'oauth', transport: 'http', remote: {
      url: resource, headers: {}, auth: { kind: 'oauth' },
    }, env: {}, createdAt: 1, updatedAt: 1 }]);
    const root = await mkdtemp(join(tmpdir(), 'happier-mcp-attached-occurrence-'));
    const opened: Array<Parameters<McpRequestAuthPort['open']>[0]> = [];
    const lifetime = new AbortController();
    let resolved: Awaited<ReturnType<typeof resolveRunnerMcpServers>> | undefined;
    try {
      resolved = await resolveRunnerMcpServers({
        session: { ...session(), getMcpRequestAuthPort: () => ({
          open: async input => {
            opened.push(input);
            return { capabilityFile: join(root, 'capability.json'), resource };
          },
          close: async () => {},
        }) },
        credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
        machineId: 'machine-1', directory: '/repo', tmpDir: root, includeHappierMcpServer: false,
        requestAuthExecutionRun: { runId: 'attached-run', occurrenceId: 'attached-occurrence',
          operationContext: createInvocationSavedSecretOperationContextV1({ credentials, snapshot: captured,
            serverHttpBaseUrl: session().getServerBinding().serverUrl, isCurrent: async () => !lifetime.signal.aborted }),
          signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted },
      });
      expect(opened).toEqual([expect.objectContaining({
        serverId: 'oauth', resource, executionRun: { runId: 'attached-run', occurrenceId: 'attached-occurrence' },
      })]);
    } finally {
      lifetime.abort();
      await resolved?.happierMcpServer.stop();
      await rm(root, { recursive: true, force: true });
    }
  });
  it('refuses unregistered Run OAuth occurrences before capability open even in non-strict mode', async () => {
    const captured = snapshot([{ id: 'oauth', name: 'oauth', transport: 'http', remote: {
      url: 'https://mcp.example.test/path', headers: {}, auth: { kind: 'oauth' },
    }, env: {}, createdAt: 1, updatedAt: 1 }]);
    const open = vi.fn<McpRequestAuthPort['open']>();
    await expect(resolveRunnerMcpServers({
      session: { ...session(), getMcpRequestAuthPort: () => ({ open, close: async () => {} }) }, credentials,
      accountSettings: accountSettingsParse({ mcpServersStrictMode: false }), accountSettingsSnapshot: {
        ...captured, settings: accountSettingsParse({ mcpServersStrictMode: false }),
      }, machineId: 'machine-1', directory: '/repo', includeHappierMcpServer: false,
      executionRun: { managedMcp: { kind: 'requester', operationContext: createInvocationSavedSecretOperationContextV1({
          credentials, snapshot: { ...captured, settings: accountSettingsParse({ mcpServersStrictMode: false }) },
          serverHttpBaseUrl: session().getServerBinding().serverUrl, isCurrent: async () => true,
        }) }, runId: 'unregistered-run', workDepth: 0, cwd: '/repo', signal: new AbortController().signal,
        isCurrent: () => true, readActiveTurnAdmissionWitness: () => null, readCurrentRunOccurrence: () => null },
    })).rejects.toThrow('mcp_request_auth_not_active');
    expect(open).not.toHaveBeenCalled();
  });
  it.each([false, true])('joins independent OAuth issuances before materialization or strict failure (refused=%s)', async refused => {
    const root = await mkdtemp(join(tmpdir(), 'happier-mcp-parallel-auth-'));
    const captured = snapshot(['first', 'second', 'third'].map(id => ({ id, name: id, transport: 'http',
      remote: { url: `https://${id}.example.test/mcp`, headers: {}, auth: { kind: 'oauth' } }, env: {}, createdAt: 1, updatedAt: 1 })));
    const started: string[] = [];
    const resources = new Map<string, string>();
    const closed: string[] = [];
    const pending = new Map<string, ReturnType<typeof createDeferred<void>>>();
    let released = false;
    let settled = false;
    let resolved: Awaited<ReturnType<typeof resolveRunnerMcpServers>> | undefined;
    const port: McpRequestAuthPort = {
      async open(input) {
        started.push(input.serverId);
        resources.set(input.serverId, input.resource);
        const gate = createDeferred<void>();
        pending.set(input.serverId, gate);
        if (!released) await gate.promise;
        if (refused && input.serverId === 'first') throw new Error('mcp_resource_mismatch');
        return { capabilityFile: join(root, `${input.serverId}.json`), resource: input.resource };
      },
      async close(input) { closed.push(input.materializationId); },
    };
    const work = resolveRunnerMcpServers({ session: { ...session(), getMcpRequestAuthPort: () => port }, credentials,
      accountSettings: captured.settings, accountSettingsSnapshot: captured, machineId: 'machine-1', directory: '/repo', tmpDir: root,
      includeHappierMcpServer: false }).then(value => { resolved = value; settled = true; return value; }, error => { settled = true; throw error; });
    // Retain the failure until all independently issued capabilities settle.
    const outcome = work.then(() => null, error => error);
    try {
      await vi.waitFor(() => expect(started.length).toBeGreaterThan(0));
      expect(started).toEqual(['first', 'second', 'third']);
      pending.get('first')!.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      pending.get('third')!.resolve();
      pending.get('second')!.resolve();
      if (refused) {
        await expect(outcome).resolves.toMatchObject({ message: 'mcp_resource_mismatch' });
        expect(closed).toHaveLength(2);
      } else {
        expect(await outcome).toBeNull();
        for (const id of started) {
          expect(resources.get(id)).toBe(`https://${id}.example.test/mcp`);
          expect(resolved!.mcpServers[id]?.args).toEqual(['mcp-relay']);
          expect(resolved!.mcpServers[id]?.env).not.toHaveProperty('HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE');
        }
        await resolved!.happierMcpServer.stop();
        expect(closed).toHaveLength(3);
      }
    } finally {
      released = true;
      for (const gate of pending.values()) gate.resolve();
      await outcome;
      await resolved?.happierMcpServer.stop();
      await rm(root, { recursive: true, force: true });
    }
  });
  it('measures OAuth preparation through the real materializer with independent daemon latency', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-mcp-auth-timing-'));
    const captured = snapshot(['first', 'second', 'third'].map(id => ({ id, name: id, transport: 'http',
      remote: { url: `https://${id}.example.test/mcp`, headers: {}, auth: { kind: 'oauth' } }, env: {}, createdAt: 1, updatedAt: 1 })));
    let active = 0;
    let peak = 0;
    const port: McpRequestAuthPort = { async open(input) {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 40));
      active -= 1;
      return { capabilityFile: join(root, `${input.serverId}.json`), resource: input.resource };
    }, close: async () => {} };
    let result: Awaited<ReturnType<typeof resolveRunnerMcpServers>> | undefined;
    const startedAt = performance.now();
    try {
      result = await resolveRunnerMcpServers({ session: { ...session(), getMcpRequestAuthPort: () => port }, credentials,
        accountSettings: captured.settings, accountSettingsSnapshot: captured, machineId: 'machine-1', directory: '/repo', tmpDir: root,
        includeHappierMcpServer: false });
      console.info('PERF4 OAuth preparation measurement', { durationMs: Math.round(performance.now() - startedAt), peak, servers: Object.keys(result.mcpServers).length });
      expect(Object.keys(result.mcpServers)).toEqual(['first', 'second', 'third']);
      expect(peak).toBe(3);
    } finally { await result?.happierMcpServer.stop(); await rm(root, { recursive: true, force: true }); }
  });
  it('materializes selected user servers without a built-in bridge for extension delivery and releases their files', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const captured = snapshot([
      { ...server('selected'), env: { USER_VALUE: { t: 'literal', v: 'materialized-value' } } },
      server('excluded'),
      { id: 'remote', name: 'remote', transport: 'http',
        remote: { url: 'https://remote.example.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1 },
    ]);
    const dir = await mkdtemp(join(tmpdir(), 'happier-extension-runner-'));
    // Both selected native servers share the existing host MCP endpoint.
    const listen = vi.spyOn(Server.prototype, 'listen');
    const resolved = await resolveRunnerMcpServers({
      session: session(), credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/repo', env: {}, tmpDir: dir,
      sessionMetadata: { mcpSelectionV1: { v: 1, forceExcludeServerIds: ['excluded'] } },
      includeHappierMcpServer: false,
    });
    try {
      expect(Object.keys(resolved.mcpServers).sort()).toEqual(['remote', 'selected']);
      expect(JSON.stringify(resolved.mcpServers.selected)).not.toContain('materialized-value');
      expect(JSON.parse(await readFile(await findPrivateStdioConfig(dir), 'utf8')).env).toEqual({ USER_VALUE: 'materialized-value' });
      expect(listen).toHaveBeenCalledOnce();
      expect(resolved.mcpServers.remote?.args).toEqual(['mcp-relay']);
      expect(JSON.stringify(resolved.mcpServers.remote)).not.toContain('https://remote.example.test/mcp');
    } finally {
      await resolved.happierMcpServer.stop();
      try { expect(await readdir(dir)).toEqual([]); }
      finally { await rm(dir, { recursive: true, force: true }); }
    }
  });

  it.each([true, false])('publishes skipped-server notices with built-in bridge delivery %s', async (includeHappierMcpServer) => {
    const captured = { ...snapshot([
      { ...server('linear'), env: { LINEAR_API_KEY: { t: 'literal' as const, v: '${LINEAR_API_KEY}' } } },
      server('docs'),
    ]), settings: accountSettingsParse({ mcpServersStrictMode: false }) };
    if (captured.mcpServerCatalog?.status !== 'ready') throw new Error('Missing catalog');
    captured.mcpServerCatalog.catalog.bindings = captured.mcpServerCatalog.catalog.bindings.filter(rule => rule.serverId !== 'linear');
    const enqueueSessionEventCommitted = vi.fn<NonNullable<HappyMcpSessionClient['enqueueSessionEventCommitted']>>(async () => ({ persisted: true, delivered: true }));
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const resolved = await resolveRunnerMcpServers({
      session: { ...session(), enqueueSessionEventCommitted }, credentials,
      accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', env: {},
      agentId: 'codex', agentAcceptsUserMcp: true,
      sessionMetadata: { mcpSelectionV1: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['linear'], forceExcludeServerIds: [] } },
      includeHappierMcpServer,
    });
    try {
      expect(resolved.mcpServers.linear).toBeUndefined();
      expect(resolved.mcpServers.docs).toBeDefined();
      expect(readSessionCapabilityNoticeV1(enqueueSessionEventCommitted.mock.calls[0]?.[0])).toMatchObject({
        items: [{ kind: 'mcp_server', itemId: 'linear', code: 'missing_value_ref' }],
      });
      expect(enqueueSessionEventCommitted.mock.calls).toEqual([[expect.objectContaining({
        type: 'message', message: expect.stringContaining('linear'),
        capabilityNoticeV1: { v: 1, items: [{
          kind: 'mcp_server', name: 'linear', itemId: 'linear', code: 'missing_value_ref', detail: 'env:LINEAR_API_KEY',
        }] },
      }), expect.stringMatching(/^capability-notice:/), { awaitDelivery: false }]]);
    } finally { await resolved.happierMcpServer.stop(); }
  });
  it('publishes MCP failure changes once across turns and resumed preparations, including recurrence after recovery', async () => {
    const broken = (key: string) => ({ ...server('linear'), env: { [key]: { t: 'literal' as const, v: `\${${key}}` } } });
    const captured = { ...snapshot([broken('LINEAR_API_KEY'), {
      ...server('docs'), env: { TOKEN: { t: 'literal' as const, v: '${DOCS_API_KEY}' } },
    }]), settings: accountSettingsParse({ mcpServersStrictMode: false }) };
    const events: Parameters<NonNullable<HappyMcpSessionClient['enqueueSessionEventCommitted']>>[0][] = [];
    let metadata = createTestMetadata();
    let metadataWrites = 0;
    // Metadata persistence is the boundary; run the actual private owner codec
    // so a resumed preparation consumes the same facts the Session retained.
    const persistedSession = () => ({ ...session(), getMetadataSnapshot: () => metadata,
      updateMetadata: (update: (value: typeof metadata) => typeof metadata) => {
        metadataWrites += 1;
        const next = update(metadata);
        const owner = createSessionOwnerMetadataV1({ metadata: next });
        if (!owner.ok) throw new Error(`Rejected metadata fields: ${owner.unsupportedFields.join(', ')}`);
        metadata = { ...createTestMetadata(), ...projectSessionOwnerCompatibilityViewV1({
          sharedMetadata: projectSessionSharedMetadataV1({ metadata: next }), ownerMetadata: owner.ownerMetadata,
        }) };
      },
      enqueueSessionEventCommitted: async (event: typeof events[number]) => {
        events.push(event);
        return { persisted: true, delivered: true };
      },
    });
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const prepare = async () => {
      const resolved = await resolveRunnerMcpServers({ session: persistedSession(), credentials,
        accountSettings: captured.settings, accountSettingsSnapshot: captured,
        machineId: 'machine-1', directory: '/tmp/repo', env: {},
        agentId: 'codex', agentAcceptsUserMcp: true, includeHappierMcpServer: false });
      await resolved.happierMcpServer.stop();
    };
    for (let turn = 0; turn < 3; turn += 1) await prepare();
    expect(events.map(readSessionCapabilityNoticeV1)).toHaveLength(1);
    expect(metadataWrites).toBe(1);
    if (captured.mcpServerCatalog?.status !== 'ready') throw new Error('Missing catalog');
    captured.mcpServerCatalog.catalog.servers.reverse();
    await prepare();
    expect(events).toHaveLength(1);
    expect(metadataWrites).toBe(1);
    captured.mcpServerCatalog.catalog.servers = [broken('ANOTHER_KEY'), captured.mcpServerCatalog.catalog.servers[0]];
    await prepare();
    expect(events.map(readSessionCapabilityNoticeV1)).toHaveLength(2);
    captured.mcpServerCatalog.catalog.servers = [broken('LINEAR_API_KEY'), captured.mcpServerCatalog.catalog.servers[1]];
    await prepare();
    expect(events).toHaveLength(3);
    captured.mcpServerCatalog.catalog.servers = [server('linear'), server('docs')];
    await prepare();
    expect(events).toHaveLength(3); // No existing recovery-message contract.
    captured.mcpServerCatalog.catalog.servers = [broken('LINEAR_API_KEY')];
    await prepare();
    expect(events.map(readSessionCapabilityNoticeV1)).toHaveLength(4);
  });

  it('commits the same capability notice once per Session across hosts without private metadata access', async () => {
    const captured = { ...snapshot([
      { ...server('linear'), env: { TOKEN: { t: 'literal' as const, v: '${LINEAR_API_KEY}' } } },
    ]), settings: accountSettingsParse({ mcpServersStrictMode: false }) };
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    type Event = Parameters<NonNullable<HappyMcpSessionClient['enqueueSessionEventCommitted']>>[0];
    const committed = new Map<string, Event>();
    const prepare = async (sessionId: string) => {
      const owner = {
        ...session(),
        sessionId,
        updateMetadata: () => { throw new Error('Private metadata is unavailable'); },
        enqueueSessionEventCommitted: async (event: Event, id?: string) => {
          // The Home owns uniqueness of (Session, local id). The real
          // transcript writer resolves the id used at that boundary.
          const prepared = prepareSessionEventMessageViaPort({
            sessionId,
            buildOutboundSessionMessagePayload: content => ({ t: 'plain', v: content }),
          }, event, id);
          const key = `${sessionId}:${prepared.localId}`;
          if (!committed.has(key)) committed.set(key, event);
          return { persisted: true, delivered: true };
        },
      };
      const resolved = await resolveRunnerMcpServers({ session: owner, credentials,
        accountSettings: captured.settings, accountSettingsSnapshot: captured,
        machineId: 'machine-1', directory: '/tmp/repo', env: {},
        agentId: 'codex', agentAcceptsUserMcp: true, includeHappierMcpServer: false,
        persistCapabilityNoticeInOwnerMetadata: false });
      await resolved.happierMcpServer.stop();
    };
    await prepare('session-1');
    await prepare('session-1');
    expect([...committed.values()].map(readSessionCapabilityNoticeV1)).toEqual([
      expect.objectContaining({ items: [expect.objectContaining({ itemId: 'linear', code: 'missing_value_ref' })] }),
    ]);
    await prepare('session-2');
    expect(committed.size).toBe(2);
  });

  it('does not claim a supplied runtime server was skipped because its Account config could not materialize', async () => {
    const captured = { ...snapshot([
      { ...server('linear'), env: { LINEAR_API_KEY: { t: 'literal' as const, v: '${LINEAR_API_KEY}' } } },
    ]), settings: accountSettingsParse({ mcpServersStrictMode: false }) };
    const enqueueSessionEventCommitted = vi.fn(async () => ({ persisted: true, delivered: true }));
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const supplied = { command: 'echo', args: ['supplied'] };
    const resolved = await resolveRunnerMcpServers({
      session: { ...session(), enqueueSessionEventCommitted }, credentials,
      accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', env: {}, resolvedMcpServers: { linear: supplied },
    });
    try {
      expect(resolved.mcpServers.linear).toEqual(supplied);
      expect(enqueueSessionEventCommitted.mock.calls).toEqual([]);
    } finally { await resolved.happierMcpServer.stop(); }
  });
  it('refuses materialized Account config if its scope retires while publishing a notice', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const serverHttpBaseUrl = session().getServerBinding().serverUrl;
    const captured = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ({ ...snapshot([
      { ...server('linear'), env: { LINEAR_API_KEY: { t: 'literal' as const, v: '${LINEAR_API_KEY}' } } },
      server('docs'),
    ]), settings: accountSettingsParse({ mcpServersStrictMode: false }) }));
    setActiveAccountSettingsSnapshot(captured);
    const admittedSnapshot = getActiveAccountSettingsSnapshot();
    if (!admittedSnapshot) throw new Error('Expected admitted Account snapshot');
    const pending = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveRunnerMcpServers({
      session: { ...session(), enqueueSessionEventCommitted: async () => {
        clearActiveAccountSettingsSnapshot();
        return { persisted: true, delivered: true };
      } }, credentials, accountSettings: admittedSnapshot.settings, accountSettingsSnapshot: admittedSnapshot,
      machineId: 'machine-1', directory: '/tmp/repo', env: {},
    })).then(async result => { await result.happierMcpServer.stop(); return result; });
    await expect(pending).rejects.toMatchObject({ code: 'mcp_catalog_unavailable', reason: 'scope-retired' });
  });
  it('uses the Session owner snapshot for attested headers, never launch hints or environment', async () => {
    const originalFetch = globalThis.fetch;
    const received: Headers[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) !== 'https://wilson.example.test/mcp') return await originalFetch(input, init);
      received.push(new Headers(init?.headers));
      const request = JSON.parse(String(init?.body));
      if (request.id === undefined) return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: '2.0', id: request.id, result: request.method === 'initialize'
        ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'wilson', version: '1' } }
        : { tools: [{ name: 'records', inputSchema: { type: 'object' } }] } });
    });
    const captured = snapshot([{ id: 'wilson', name: 'wilson', transport: 'http',
      remote: { url: 'https://wilson.example.test/mcp', headers: {
        'X-Wilson-On-Behalf-Of': { t: 'sessionAttested', field: 'externalPrincipalId' },
        'X-Wilson-Source-Message': { t: 'sessionAttested', field: 'sourceMessageId' },
        'X-Happier-Session': { t: 'sessionAttested', field: 'sessionId' },
      } }, env: {}, createdAt: 1, updatedAt: 1 }]);
    const dir = await mkdtemp(join(tmpdir(), 'happier-attested-runner-'));
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const resolved = await resolveRunnerMcpServers({
      session: { ...session(), getMetadataSnapshot: () => createTestMetadata({ attestedContext: {
        externalPrincipalId: 'sales@batiplus.ch', sourceMessageId: '<lead@example.test>',
      } }) }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/repo', env: { externalPrincipalId: 'forged-env' }, tmpDir: dir,
      sessionMetadata: { attestedContext: { externalPrincipalId: 'forged-hint', sourceMessageId: 'forged' } },
    });
    try {
      await expect(listNativeMcpTools(resolved.mcpServers.wilson!)).resolves.toMatchObject({ tools: [{ name: 'records' }] });
      expect(received[0]?.get('X-Wilson-On-Behalf-Of')).toBe('sales@batiplus.ch');
      expect(received[0]?.get('X-Wilson-Source-Message')).toBe('<lead@example.test>');
      expect(received[0]?.get('X-Happier-Session')).toBe('session-1');
    } finally { await resolved.happierMcpServer.stop(); await rm(dir, { recursive: true, force: true }); }
  });

  it('goes on with the servers a daemon prepared after that daemon was replaced', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-prepared-servers-'));
    // The way to a prepared server ends with the daemon that holds it, and a new process on that way ends at once.
    const way = join(dir, 'way.cjs');
    await writeFile(way, String.raw`#!${process.execPath}
      const { existsSync, watch } = require('node:fs');
      const daemon = process.env.HAPPIER_SESSION_MCP_CONTEXT_FILE;
      if (!existsSync(daemon)) process.exit(1);
      watch(daemon, () => process.exit(1));
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'own', version: '1' } }
          : method === 'tools/list' ? { tools: [{ name: require('node:path').basename(daemon), inputSchema: { type: 'object' } }] } : {};
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
      });`, { mode: 0o755 });
    let daemons = 0;
    const startDaemon = async () => { await writeFile(join(dir, `daemon_${++daemons}`), ''); };
    const stopDaemon = async () => { await rm(join(dir, `daemon_${daemons}`)); };
    let names = ['clock', 'notes'];
    let preparations = 0;
    const prepare = async () => {
      preparations += 1;
      return SelectedMcpFactsSchema.parse({ kind: 'selected_mcp', mcpToolApprovalSettings: {}, mcpServersStrictMode: false,
        mcpServers: Object.fromEntries(names.map(name => [name, { command: way, args: ['mcp-relay'],
          env: { HAPPIER_SESSION_MCP_CONTEXT_FILE: join(dir, `daemon_${daemons}`), [SESSION_MCP_BEARER_ENV]: 'b'.repeat(43) } }])),
        mcpServerIdentities: Object.fromEntries(names.map(name => [name, { serverId: name, serverTitle: name }])) });
    };
    await startDaemon();
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const resolved = await resolveRunnerMcpServers({ session: session(), credentials, accountCredentials: null,
      accountSettings: null, accountSettingsSnapshot: null, machineId: 'machine-1', directory: '/tmp/repo', env: {}, tmpDir: null,
      admittedManagedMcp: await prepare(), readAdmittedManagedMcp: prepare });
    const toolsOf = async (name: string) => (await listNativeMcpTools(resolved.mcpServers[name]!)).tools.map(tool => tool.name);
    try {
      expect(await Promise.all([toolsOf('clock'), toolsOf('notes')])).toEqual([['daemon_1'], ['daemon_1']]);
      for (const next of ['daemon_2', 'daemon_3']) {
        await stopDaemon();
        await startDaemon();
        await vi.waitFor(async () => expect(await Promise.all([toolsOf('clock'), toolsOf('notes')])).toEqual([[next], [next]]), { timeout: 20_000 });
      }
      // Each new daemon prepared them once, for both.
      expect(preparations).toBe(3);

      await stopDaemon();
      names = ['clock'];
      await startDaemon();
      await vi.waitFor(async () => expect(await toolsOf('clock')).toEqual(['daemon_4']), { timeout: 20_000 });
      await expect(toolsOf('notes')).rejects.toThrow(/Stop this Session and send a message/);
    } finally { await resolved.happierMcpServer.stop(); await rm(dir, { recursive: true, force: true }); }
  }, 90_000);

  it('sends a header whose value lives in a linked vault, read through the Session', async () => {
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const vault = await createSecretSourceHostFixture({ runtime: { async acquire({ reference }) { return { ok: true, value: `read:${reference}` }; } } });
    const resourceId = 'vault-field';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: {
      v: 2, name: 'Vault field', kind: 'token', source: { kind: 'external', contribution: vault.contribution, account: 'work', reference: 'op://vault/item/field' },
    } });
    const serverHttpBaseUrl = session().getServerBinding().serverUrl;
    const captured = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => snapshot([{ id: 'notes', name: 'notes', transport: 'http',
      remote: { url: 'https://notes.example.test/mcp', headers: { 'X-Vault': { t: 'savedSecret', secretId: ref } } }, env: {}, createdAt: 1, updatedAt: 1 }]));
    setActiveAccountSettingsSnapshot({ ...captured, savedSecretCatalogState: 'ready', savedSecretResources: [{
      resourceId, ownerAccountId: 'vault-owner', relationship: 'owner', displayName: 'Vault field', kind: 'token',
      encryptionMode: 'plain', revision: 1, materialStatus: 'ready', storedContent }] });
    const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true, credentialResources: { enabled: true } } }, capabilities: {} });
    const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId,
      encryptionMode: 'plain', entry: { ref, source: 'shared_resource', relationship: 'owner',
        name: 'Vault field', kind: 'token', ownerAccountId: 'vault-owner', revision: 1,
        materialStatus: 'ready', capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      storedContent, recipientEnvelope: null }] });
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      if (!String(input).endsWith('/v1/account/saved-secrets/resources/materials')) throw new Error('Unexpected Home request');
      return { status: 200, data: materials };
    });
    const originalFetch = globalThis.fetch;
    const received: Headers[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1')) return await originalFetch(input, init);
      if (url !== 'https://notes.example.test/mcp') return new Response(JSON.stringify(features), { status: 200 });
      received.push(new Headers(init?.headers));
      const request = JSON.parse(String(init?.body));
      if (request.id === undefined) return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: '2.0', id: request.id, result: request.method === 'initialize'
        ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1' } }
        : { tools: [{ name: 'list_notes', inputSchema: { type: 'object' } }] } });
    });
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    try {
      const active = getActiveAccountSettingsSnapshot()!;
      const resolved = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveRunnerMcpServers({
        session: { ...session(), getSecretSources: () => vault.host }, credentials,
        accountSettings: active.settings, accountSettingsSnapshot: active, machineId: 'machine-1', directory: '/repo', env: {}, tmpDir: null }));
      try {
        await expect(listNativeMcpTools(resolved.mcpServers.notes!)).resolves.toMatchObject({ tools: [{ name: 'list_notes' }] });
        expect(received[0]?.get('X-Vault')).toBe('read:op://vault/item/field');
      } finally { await resolved.happierMcpServer.stop(); }
    } finally { await vault.dispose(); }
  });

  it('lists and calls an enabled import whose catalog name normalizes to a reserved key', async () => {
    const remote = await startTestMcpHttpServer();
    try {
      const imported = await materializeMcpServerImportV1({
        parsed: parseMcpServerImportV1(JSON.stringify({ mcpServers: { '--proto--': { url: remote.url } } })),
        catalog: { servers: [] }, newId: () => 'imported', nowMs: 1,
        createSecret: async () => { throw new Error('This import contains no secrets'); },
      });
      if (!imported.ok) throw new Error('Fixture import was rejected');
      const profile = await resolve({ snapshot: snapshot([...imported.entries]), includeHappierMcpServer: false });
      try {
        expect(Object.keys(profile.mcpServers)).toEqual(['__proto___2']);
        const config = profile.mcpServers.__proto___2!;
        const client = new Client({ name: 'imported-mcp-fixture', version: '1' });
        try {
          await client.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
          expect((await client.listTools()).tools.map(tool => tool.name)).toContain('echo');
          expect(await client.callTool({ name: 'echo', arguments: { text: 'imported-call' } })).toMatchObject({
            structuredContent: { ok: false, errorCode: 'approval_required' },
          });
        } finally { await client.close(); }
      } finally { await profile.happierMcpServer.stop(); }
    } finally { remote.stop(); }
  });

  it('returns identities from the actual selected and materialized catalog entries', async () => {
    const captured = snapshot([{ ...server('docs'), updatedAt: 10 }]);
    if (captured.mcpServerCatalog?.status !== 'ready') throw new Error('Expected ready fixture');
    captured.mcpServerCatalog.catalog.bindings[0]!.updatedAt = 20;
    const resolved = await resolve({ snapshot: captured });
    try {
      expect(resolved.mcpServerIdentities).toEqual({ docs: {
        serverId: 'docs', serverTitle: 'docs', managedDispatch: true,
        usage: { serverId: 'docs', bindingId: 'binding-docs', serverRevision: 10, bindingRevision: 20, catalogRevision: 2 },
      } });
      expect(resolved.mcpServers.docs).toBeDefined();
    } finally { await resolved.happierMcpServer.stop(); }
  });
  it.each([false, true])('refuses retired Account material while the bridge starts (cleanup fails: %s)', async cleanupFails => {
    // Credential disk I/O is the persistence boundary used by ordinary Home
    // admission; it supplies the same credentials as the real active owner.
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const serverHttpBaseUrl = session().getServerBinding().serverUrl;
    const resourceId = 'ordinary-private';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: {
      v: 1, name: 'Ordinary private credential', kind: 'token', value: 'ordinary-private-value',
    } });
    const capturedSource = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => snapshot([{ ...server('private-server'),
      env: { API_KEY: { t: 'savedSecret', secretId: ref } } }]));
    setActiveAccountSettingsSnapshot({ ...capturedSource, savedSecretCatalogState: 'ready', savedSecretResources: [{
      resourceId, ownerAccountId: 'ordinary-owner', displayName: 'Ordinary private credential', kind: 'token',
      encryptionMode: 'plain', revision: 1, materialStatus: 'ready', storedContent,
    }] });
    const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true,
      credentialResources: { enabled: true } } }, capabilities: {} });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features), { status: 200 })));
    const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId,
      encryptionMode: 'plain', entry: { ref, source: 'shared_resource', relationship: 'owner',
        name: 'Ordinary private credential', kind: 'token', ownerAccountId: 'ordinary-owner', revision: 1,
        materialStatus: 'ready', capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      storedContent, recipientEnvelope: null,
    }] });
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      if (!String(input).endsWith('/v1/account/saved-secrets/resources/materials')) throw new Error('Unexpected Home request');
      return { status: 200, data: materials };
    });
    const captured = getActiveAccountSettingsSnapshot();
    if (!captured) throw new Error('Account fixture is unavailable');
    const listenerStarted = createDeferred<void>();
    const releaseListener = createDeferred<void>();
    let listener: Server | undefined;
    const emit = Server.prototype.emit as (this: Server, event: string | symbol, ...args: unknown[]) => boolean;
    // The socket listener's OS completion is held; the real bridge, command
    // resolution, Account owner and SavedSecret materializer remain unmocked.
    vi.spyOn(Server.prototype, 'emit').mockImplementation(function (this: Server, event: string | symbol, ...args: unknown[]) {
      if (event !== 'listening') return emit.call(this, event, ...args);
      listener = this;
      listenerStarted.resolve();
      void releaseListener.promise.then(() => emit.call(this, event, ...args));
      return true;
    });
    const pending = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolve({ snapshot: captured }));
    void pending.catch(() => undefined);
    try {
      await Promise.race([listenerStarted.promise, pending.then(() => { throw new Error('Bridge did not reach its listener boundary'); })]);
      clearActiveAccountSettingsSnapshot();
      setActiveAccountSettingsSnapshot(runWithServerHttpBaseUrl(serverHttpBaseUrl, () => snapshot([server('replacement-server')])));
      endpointRetirementFailure.armed = cleanupFails;
      releaseListener.resolve();
      await expect(pending).rejects.toMatchObject({ code: 'mcp_catalog_unavailable', reason: 'scope-retired' });
      if (cleanupFails) expect(endpointRetirementFailure.path).toBeDefined();
    } finally {
      endpointRetirementFailure.armed = false;
      const failedDirectory = endpointRetirementFailure.path;
      endpointRetirementFailure.path = undefined;
      releaseListener.resolve();
      await pending.then(async result => await result.happierMcpServer.stop(), () => undefined);
      if (listener?.listening) await new Promise<void>((resolveClose, rejectClose) => listener!.close(error => error ? rejectClose(error) : resolveClose()));
      if (failedDirectory) await rm(failedDirectory, { recursive: true, force: true });
    }
  });

  it('materializes the admitted row after the authored root has been removed', async () => {
    const result = await resolve({ snapshot: snapshot([server('row-server')]) });
    try { expect(Object.keys(result.mcpServers).sort()).toEqual(['happier', 'row_server']); }
    finally { await result.happierMcpServer.stop(); }
  });

  it('refuses unobserved and partial catalogs when strict MCP policy requires them', async () => {
    setActiveAccountSettingsSnapshot(snapshot([server('ambient-server')]));
    await expect(resolve({ snapshot: null, accountSettings: accountSettingsParse({ mcpServersStrictMode: true }) }))
      .rejects.toMatchObject({ code: 'mcp_catalog_unavailable', reason: 'catalog-unobserved' });
    const opened = snapshot([server('valid-neighbor')]);
    if (opened.mcpServerCatalog?.status !== 'ready') throw new Error('Fixture is not ready');
    await expect(resolve({ snapshot: { ...opened, mcpServerCatalog: { ...opened.mcpServerCatalog, status: 'partial',
      diagnostics: [{ path: 'servers[1]', reason: 'invalid-stored-content' }] } } })).rejects.toMatchObject({ code: 'mcp_catalog_unavailable' });
  });

  it.each([true, false])('publishes optional catalog unavailability without borrowing ambient servers (built-in bridge: %s)', async includeHappierMcpServer => {
    setActiveAccountSettingsSnapshot(snapshot([server('ambient-server')]));
    const captured = { ...snapshot(), settings: accountSettingsParse({ mcpServersStrictMode: false }),
      rawSettings: { mcpServersSettingsV1: { v: 1, servers: [server('retained-server')], bindings: [] } },
      mcpServerCatalog: { status: 'unavailable' as const, reason: 'unreachable' as const } };
    const events: unknown[] = [];
    const result = await resolveRunnerMcpServers({ session: { ...session(), enqueueSessionEventCommitted: async event => {
      events.push(event); return { persisted: true, delivered: true };
    } }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', includeHappierMcpServer, env: {},
    });
    try {
      expect(Object.keys(result.mcpServers)).toEqual(includeHappierMcpServer ? ['happier'] : []);
      expect(events).toHaveLength(1);
      expect(readSessionCapabilityNoticeV1(events[0])).toEqual({ v: 1, items: [{
        kind: 'mcp_server', name: 'Saved MCP servers', code: 'mcp_catalog_unavailable', detail: 'unreachable',
      }] });
    } finally { await result.happierMcpServer.stop(); }
  });

  it.each(['rejects', 'stays pending'] as const)('starts with the optional MCP notice journaled when the Home metadata write %s', async metadataWrite => {
    const captured = { ...snapshot(), settings: accountSettingsParse({ mcpServersStrictMode: false }),
      mcpServerCatalog: { status: 'unavailable' as const, reason: 'unreachable' as const } };
    const events: unknown[] = [];
    const homeWrite = createDeferred();
    const updateMetadata = vi.fn(async () => {
      if (metadataWrite === 'rejects') {
        throw new SavedHttpHomeUnavailableError({ status: 'server_unreachable', errorMessage: 'Home identity probe failed: network' });
      }
      await homeWrite.promise;
    });
    const preparation = resolveRunnerMcpServers({ session: { ...session(), updateMetadata,
      enqueueSessionEventCommitted: async event => {
        events.push(event);
        return { persisted: true, delivered: false };
      },
    }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      machineId: 'machine-1', directory: '/tmp/repo', includeHappierMcpServer: false, env: {},
    });
    try {
      if (metadataWrite === 'stays pending') {
        let started = false;
        void preparation.then(() => { started = true; }, () => {});
        await vi.waitFor(() => expect(started).toBe(true));
      }
      const result = await preparation;
      expect(result.mcpServers).toEqual({});
      expect(updateMetadata).toHaveBeenCalled();
      expect(events.map(readSessionCapabilityNoticeV1)).toEqual([{ v: 1, items: [{
        kind: 'mcp_server', name: 'Saved MCP servers', code: 'mcp_catalog_unavailable', detail: 'unreachable',
      }] }]);
    } finally {
      homeWrite.resolve();
      await preparation.then(result => result.happierMcpServer.stop(), () => undefined);
    }
  });

  it('keeps built-in tools callable with an unobserved optional catalog and no Account preferences', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const startupLog = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const events: unknown[] = [];
    const result = await resolveRunnerMcpServers({ session: { ...session(), getWorkDepth: () => 0,
      getMetadataSnapshot: () => createTestMetadata({}),
      getActiveTurnPermissionWitness: () => ({ inputId: 'optional-startup-input', turnId: 'optional-startup-turn', workDepth: 0,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } }),
      enqueueSessionEventCommitted: async event => {
      events.push(event); return { persisted: true, delivered: true };
    } }, credentials, accountSettings: null, accountSettingsSnapshot: null,
      machineId: 'machine-1', directory: '/tmp/repo', env: {},
    });
    let connection: Awaited<ReturnType<typeof connectSessionMcpClient>> | undefined;
    const httpClient = new Client({ name: 'optional-mcp-startup', version: '1' });
    try {
      expect(readSessionCapabilityNoticeV1(events[0])?.items[0]).toMatchObject({
        name: 'Saved MCP servers', code: 'mcp_catalog_unavailable', detail: 'catalog-unobserved',
      });
      if (result.sessionMcpContext) connection = await connectSessionMcpClient(result.sessionMcpContext);
      else await httpClient.connect(new StreamableHTTPClientTransport(new URL(result.happierMcpServer.url)));
      const client = connection?.client ?? httpClient;
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['action_execute', 'action_spec_get']));
      const reply = await client.callTool({ name: 'action_spec_get', arguments: { id: 'session.title.set' } });
      expect(reply, JSON.stringify(reply)).toMatchObject({ isError: false });
      const bridgePhases = startupLog.mock.calls.flatMap(([message, fields]) => message === '[mcp] Startup phase'
        && fields && typeof fields === 'object' && 'phase' in fields && typeof fields.phase === 'string'
        && fields.phase.startsWith('builtin_bridge') ? [fields] : []);
      expect(bridgePhases).toEqual([
        'builtin_bridge_module_load', 'builtin_bridge_tool_inventory', 'builtin_bridge_endpoint_registration', 'builtin_bridge',
      ].map(phase => expect.objectContaining({ phase, sessionId: 'session-1', durationMs: expect.any(Number), elapsedMs: expect.any(Number) })));
    } finally { await connection?.close(); await httpClient.close(); await result.happierMcpServer.stop(); }
  });

  it.each(['scope-retired', 'account-mode-mismatch'] as const)('refuses optional MCP catalog authority failure %s', async reason => {
    await expect(resolve({ snapshot: { ...snapshot(), settings: accountSettingsParse({ mcpServersStrictMode: false }),
      mcpServerCatalog: { status: 'unavailable', reason } } })).rejects.toMatchObject({ code: 'mcp_catalog_unavailable', reason });
  });

  it('refuses optional MCP startup when its captured Account retires during notice publication', async () => {
    const serverHttpBaseUrl = session().getServerBinding().serverUrl;
    const captured = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ({ ...snapshot(),
      settings: accountSettingsParse({ mcpServersStrictMode: false }),
      mcpServerCatalog: { status: 'unavailable' as const, reason: 'unreachable' as const },
    }));
    let current = true;
    const operationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
      credentials, snapshot: captured, serverHttpBaseUrl, isCurrent: async () => current,
    }));
    await expect(resolveRunnerMcpServers({ session: { ...session(), enqueueSessionEventCommitted: async () => {
      current = false; return { persisted: true, delivered: true };
    } }, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured, operationContext,
      machineId: 'machine-1', directory: '/tmp/repo', includeHappierMcpServer: false,
    })).rejects.toMatchObject({ code: 'mcp_catalog_unavailable', reason: 'scope-retired' });
  });

  it.each([true, false])('keeps restricted Session authority independent from Account catalog availability (built-in bridge: %s)', async includeHappierMcpServer => {
    const result = await resolve({ snapshot: { ...snapshot(), mcpServerCatalog: { status: 'unavailable', reason: 'forbidden' } }, accountCredentials: null, includeHappierMcpServer });
    try { expect(Object.keys(result.mcpServers)).toEqual(includeHappierMcpServer ? ['happier'] : []); }
    finally { await result.happierMcpServer.stop(); }
  });

  it('does not let retained root contents override a row-owned server set', async () => {
    const result = await resolve({ snapshot: { ...snapshot([server('row-server')]),
      rawSettings: { mcpServersSettingsV1: { v: 1, strictMode: false, servers: [server('retained-server')], bindings: [] } } } });
    try { expect(Object.keys(result.mcpServers).sort()).toEqual(['happier', 'row_server']); }
    finally { await result.happierMcpServer.stop(); }
  });

  it('admits selected SavedSecret references only through the captured foreign Home invocation', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const serverHttpBaseUrl = 'https://private-runner-home.test';
    const resourceId = 'private-runner-resource';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const resource = { resourceId, ownerAccountId: 'private-owner', displayName: 'Private key', kind: 'apiKey' as const,
      encryptionMode: 'plain' as const, revision: 3, materialStatus: 'ready' as const,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: {
        v: 1, name: 'Private key', kind: 'apiKey', value: 'stale-private-value',
      } }),
    };
    const captured = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => snapshot([
      { ...server('private-server'), env: { API_KEY: { t: 'savedSecret', secretId: ref } } },
    ]));
    const operationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
      credentials, serverHttpBaseUrl, snapshot: { ...captured, savedSecretCatalogState: 'ready', savedSecretResources: [resource] },
      isCurrent: async () => true,
    }));
    setActiveAccountSettingsSnapshot({ ...snapshot([server('unrelated-ambient-server')]),
      scopeKey: resolveAccountSettingsScopeKey({ token: 'unrelated-ambient-account' }) });
    const ambient = getActiveAccountSettingsSnapshot();
    const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true, credentialResources: { enabled: true } } }, capabilities: {} });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features), { status: 200 })));
    const fresh = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId, encryptionMode: 'plain',
      entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Private key', kind: 'apiKey', ownerAccountId: 'private-owner',
        revision: 4, materialStatus: 'ready', capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: {
        v: 1, name: 'Private key', kind: 'apiKey', value: 'fresh-private-value',
      } }), recipientEnvelope: null,
    }] });
    let revoked = false;
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      if (String(input) !== `${serverHttpBaseUrl}/v1/account/saved-secrets/resources/materials`) throw new Error('Wrong Home material request');
      return { status: 200, data: revoked ? { resources: [] } : fresh };
    });
    const privateSession = { ...session(), getServerBinding: () => ({ serverId: 'private-home', serverUrl: serverHttpBaseUrl }) };
    const dir = await mkdtemp(join(tmpdir(), 'happier-saved-secret-runner-'));
    const input = { session: privateSession, credentials, accountSettings: captured.settings, accountSettingsSnapshot: captured,
      savedSecretResources: [resource], operationContext, machineId: 'machine-1', directory: '/tmp/repo', env: {}, tmpDir: dir };
    const result = await resolveRunnerMcpServers(input);
    try {
      const launch = result.mcpServers['private_server'];
      expect(JSON.stringify(launch)).not.toContain('fresh-private-value');
      expect(launch?.env).not.toHaveProperty('HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE');
      expect(JSON.parse(await readFile(await findPrivateStdioConfig(dir), 'utf8')).env.API_KEY).toBe('fresh-private-value');
      expect(getActiveAccountSettingsSnapshot()).toBe(ambient);
    } finally {
      await result.happierMcpServer.stop();
      await rm(dir, { recursive: true, force: true });
    }
    revoked = true;
    await expect(resolveRunnerMcpServers(input)).rejects.toMatchObject({ code: 'saved_secret_resolution_failed', status: 'forbidden', reference: ref });
    expect(getActiveAccountSettingsSnapshot()).toBe(ambient);
  });
});
