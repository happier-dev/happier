import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse, FeaturesResponseSchema, type McpServerCatalogEntryV1 } from '@happier-dev/protocol';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { resolveRunnerMcpServers } from './resolveRunnerMcpServers';
import type { McpToolPolicyContext } from './resolveMcpToolIdentity';
import { vi } from 'vitest';

// The daemon is a process boundary. This fixture has no contributed plugin tools.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  readDaemonPluginCatalog: async () => ({ kind: 'available', tools: [] }),
  requestDaemonPluginActionExecution: async () => ({ matched: false }),
}));

const sessionId = 'code-mode-session';
const getActiveTurnAdmissionWitness: NonNullable<HappyMcpSessionClient['getActiveTurnAdmissionWitness']> = () => ({
  inputId: 'input-1', turnId: 'turn-1', userMessageSeq: 1, userMessageSeqs: [1],
  causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
  agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
});

export function createCodeModePermissionFixture(getMcpToolContext?: () => McpToolPolicyContext | null) {
  const permissionSession = createMutableApiSessionClientFixture({ sessionId });
  const permissionRpc = new ServerBoundPermissionRpcHandlerManager(sessionId);
  const permission = new ProviderEnforcedPermissionHandler({
    ...permissionSession, rpcHandlerManager: permissionRpc,
  } as unknown as ApiSessionClient, { logPrefix: '[Session tools fixture]', getWorkspaceWrites: () => 'allow', getMcpToolContext });
  return { permission, permissionSession, permissionRpc, getActiveTurnAdmissionWitness };
}

export function codeModeStdioServer(source: string, tools: readonly (string | {
  name: string;
  _meta?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
})[], logs?: Readonly<{ spawn?: string; calls?: string; resources?: string }>,
  callResult?: import('@/mcp/sdk/server').CallToolResult): McpServerCatalogEntryV1 {
  return {
    id: source, name: source, transport: 'stdio', env: {}, createdAt: 1, updatedAt: 1,
    stdio: { command: process.execPath, args: ['-e', `
      const tools = JSON.parse(process.argv[1]);
      const logs = JSON.parse(process.argv[2]);
      const callResult = JSON.parse(process.argv[3]);
      const { appendFileSync } = require('node:fs');
      if (logs.spawn) appendFileSync(logs.spawn, 'spawn\\n');
      let calls = 0;
      let resourceReads = 0;
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { method, id, params } = JSON.parse(line);
        if (id === undefined) return;
        if (method === 'tools/call' && logs.calls) appendFileSync(logs.calls, params.name + '\\n');
        if (method === 'resources/read' && logs.resources) appendFileSync(logs.resources, params.uri + '\\n');
        const result = method === 'initialize'
          ? { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'fixture', version: '1' } }
          : method === 'tools/list' ? { tools }
          : method === 'resources/list' ? { resources: [
              { uri: 'file:///records/schema', name: 'Schema' },
              { uri: 'ui://records/dashboard', name: 'Dashboard' },
              { uri: 'file:///records/app', name: 'App', mimeType: 'text/html;profile=mcp-app' },
            ] }
          : method === 'resources/templates/list' ? { resourceTemplates: [
              { uriTemplate: 'file:///records/{name}', name: 'Record' },
              { uriTemplate: 'ui://records/{name}', name: 'Dashboard' },
            ] }
          : method === 'resources/read' && params.uri === 'file:///records/schema'
            ? { contents: [{ uri: params.uri, mimeType: 'text/plain', text: 'namespace, key' }] }
          : method === 'resources/read' ? { contents: [{ uri: params.uri, mimeType: 'text/html;profile=mcp-app',
            text: '<!doctype html><p>' + tools[0].name + ':' + (++resourceReads) + '</p>' }] }
          : method === 'tools/call'
            ? callResult ?? { content: [{ type: 'text', text: String(++calls) }], structuredContent: { received: params.arguments ?? {} } }
            : {};
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
      });
    `, JSON.stringify(tools.map(tool => {
      const { name, ...metadata } = typeof tool === 'string' ? { name: tool } : tool;
      return {
        name,
        ...metadata,
        description: `Read or write a row in the ${name} collection of the workspace datastore. Select the namespace and provide the record key before supplying filter values.`,
        inputSchema: {
          type: 'object',
          required: ['namespace', 'key'],
          properties: {
            namespace: { type: 'string', description: 'Logical namespace for the selected workspace records.' },
            key: { type: 'string', description: 'The primary record key in this workspace namespace.' },
            filter: { type: 'object', properties: { archived: { type: 'boolean' }, tags: { type: 'array', items: { type: 'string' } } } },
          },
        },
      };
    })), JSON.stringify(logs ?? {}), JSON.stringify(callResult ?? null)] },
  };
}

export async function openCodeModeMcpFixture(input: Readonly<{
  servers: readonly McpServerCatalogEntryV1[];
  featureEnabled?: boolean;
  strictMode?: boolean;
  profile?: Partial<Parameters<typeof resolveRunnerMcpServers>[0]>;
  session?: Partial<HappyMcpSessionClient>;
}>) {
  const credentials = { token: 'code-mode-fixture', encryption: null, credentialProvenance: 'stored_session' as const };
  const serverUrl = 'https://code-mode.example.test';
  const features = FeaturesResponseSchema.parse({ features: { sessions: {
    enabled: true,
    ...(input.featureEnabled === undefined ? {} : { codeMode: { enabled: input.featureEnabled } }),
  } }, capabilities: {} });
  const session: HappyMcpSessionClient & Required<Pick<HappyMcpSessionClient, 'enqueueSessionEventCommitted'>> = {
    sessionId,
    getActiveTurnAdmissionWitness,
    getServerBinding: () => ({ serverId: 'code-mode-home', serverUrl }),
    getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }),
    getMetadataSnapshot: () => createTestMetadata({ path: process.cwd(), host: 'fixture-host', machineId: 'fixture-machine' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'code-mode-session', encryptionMode: 'plain' }),
    updateMetadata: () => undefined,
    ...input.session,
    enqueueSessionEventCommitted: input.session?.enqueueSessionEventCommitted
      ?? (async () => ({ persisted: true, delivered: true })),
  };
  const binding = session.getServerBinding();
  const profile = await runWithServerHttpBaseUrl({ serverId: binding.serverId, serverApiUrl: binding.serverUrl }, async () => {
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network', settings: accountSettingsParse({ mcpServersStrictMode: input.strictMode ?? false }), rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: {
        v: 1, servers: [...input.servers],
        bindings: input.servers.map(server => ({ id: `binding-${server.id}`, serverId: server.id,
          enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 })),
      } },
    };
    setActiveAccountSettingsSnapshot(snapshot);
    try {
      return await resolveRunnerMcpServers({
        credentials, accountSettings: snapshot.settings, accountSettingsSnapshot: snapshot, session,
        machineId: 'fixture-machine', directory: process.cwd(), localWorkflow: true,
        ...(process.getuid ? { localTransport: { agentUid: process.getuid() } } : {}),
        ...input.profile,
      });
    } catch (error) {
      clearActiveAccountSettingsSnapshot();
      throw error;
    }
  });
  return { profile, readCatalog: () => getActiveAccountSettingsSnapshot()?.mcpServerCatalog ?? null, close: async () => {
    try { await profile.happierMcpServer.stop(); } finally { clearActiveAccountSettingsSnapshot(); }
  } };
}
