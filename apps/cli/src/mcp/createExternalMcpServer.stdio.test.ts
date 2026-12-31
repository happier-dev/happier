import { PassThrough } from 'node:stream';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { InMemoryTransport, ReadBuffer, serializeMessage } from "@modelcontextprotocol/server";
import type { Transport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema, createActionExecutor, getActionSpec } from '@happier-dev/protocol';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { LocalServiceActionRequestV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import fastify from 'fastify';

import { configuration, reloadConfiguration } from '@/configuration';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createDaemonExternalActionContributedDefinitionLister, createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { readDaemonPluginCatalog } from '@/plugins/daemon/controlClient';
import { createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { bindRequesterSessionCredentialScope, writeStoredCredentialsForServerId } from '@/persistence';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createExternalMcpServer } from './createExternalMcpServer';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

describe('standalone MCP stdio startup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetActiveAccountSettingsSnapshotForTests();
    reloadConfiguration();
  });

  it('preserves the revoked requester Machine refusal in selected-Session quota', async () => {
    const home = fastify();
    onTestFinished(() => home.close());
    const accountId = 'quota-borrower';
    const machineId = 'quota-borrower-machine';
    const sessionId = 'borrower-shared-session';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const features = registerAccountHomeHttp(home, { accountId, serverId: 'srv_stdio_quota' });
    const observed: string[] = [];
    home.post(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.body).toEqual({ queries: [{ teamQuotaForSession: { sessionId } }] });
      observed.push('qualified');
      return reply.type('application/x-ndjson').send(`${JSON.stringify({
        index: 0, kind: 'team_quota_for_session',
        selection: { resourceId: 'lender-shared-muse', service: { pluginId: 'example.accounts', localId: 'muse' } },
        value: { ok: false, reasonCode: 'machine_required' },
      })}\n`);
    });
    home.get(`/v1/machines/${machineId}`, async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      observed.push('revoked');
      return { machine: { id: machineId, revokedAt: 123, replacedByMachineId: null } };
    });
    const origin = await home.listen({ port: 0, host: '127.0.0.1' });
    vi.stubEnv('HAPPIER_SERVER_URL', origin);
    vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
    reloadConfiguration();

    const { mcp } = createExternalMcpServer({
      credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
      machineId, defaultSessionId: sessionId, daemonControlTarget: null,
      serverFeaturesSnapshot: { status: 'ready', provenance: 'authenticated', features },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'selected-quota-stdio', version: '1' });
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const query = normalizeUsageQuery({ session: [sessionId], includeQuota: true,
        includeAccounting: false, includeComparison: false, includeQuotaHistory: false,
        includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false, includeCoach: false });
      const result = await client.callTool({ name: 'action_execute', arguments: {
        actionId: USAGE_QUERY_ACTION_ID_V1, input: { queries: [query] },
      } });
      if (!Array.isArray(result.content) || result.content[0]?.type !== 'text') throw new Error('Missing MCP Usage result');
      const { results: [scope] } = UsageQueryBatchResultSchema.parse(JSON.parse(result.content[0].text));
      expect(observed).toEqual(['qualified', 'revoked']);
      expect(result.isError ?? false).toBe(false);
      expect(scope?.sharedQuota).toBeUndefined();
      expect(scope?.sources).toContainEqual({ source: 'quota', status: 'error', errorCode: 'machine_target_not_current' });
    } finally {
      await client.close();
      await mcp.close();
    }
  });

  it('uses the admitted Home for standalone MCP Action policy when both Homes have the same subject', async () => {
    const accountId = 'mcp-local-subject';
    const payload = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
    const installed = { token: `header.${payload}.installed`, encryption: null };
    const openHome = async (version: number, disabled: boolean) => {
      const home = fastify();
      onTestFinished(() => home.close());
      registerAccountHomeHttp(home, { accountId, serverId: `srv_stdio_scope_${version}`, settings: {
        actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {
          'localServices.actions.openPreview': { enabled: !disabled, toolExposureModes: { mcp: 'direct' } },
        } }),
      } });
      return await home.listen({ port: 0, host: '127.0.0.1' });
    };
    const installedUrl = await openHome(1, true);
    const requesterUrl = await openHome(2, false);
    const requester = bindRequesterSessionCredentialScope({
      token: `header.${payload}.requester`, encryption: null,
    }, { serverId: 'srv_stdio_scope_2', serverHttpBaseUrl: requesterUrl });
    const load = (credentials: typeof requester) => bootstrapAccountSettingsContext({
      credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false,
      expectedAccountEncryptionMode: 'plain',
    });
    const listed = async (credentials: typeof requester) => {
      const { mcp } = createExternalMcpServer({
        credentials, daemonControlTarget: null, machineId: 'scope-machine',
        serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
          localServices: { enabled: true, inventory: { enabled: true }, launcher: { enabled: true },
            actions: { enabled: true }, managed: { enabled: true } },
          browser: { enabled: true, viewTargets: { enabled: true } },
        }, capabilities: {} }) },
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'scope-policy-stdio', version: '1' });
      try {
        await mcp.connect(serverTransport);
        await client.connect(clientTransport);
        return (await client.listTools()).tools.map(tool => tool.name);
      } finally {
        await client.close();
        await mcp.close();
      }
    };
    const toolName = getActionSpec('localServices.actions.openPreview').bindings?.mcpToolName;
    await runWithServerHttpBaseUrl(installedUrl, async () => {
      expect((await load(installed)).source).toBe('network');
      expect(await listed(installed)).not.toContain(toolName);
      const snapshot = await runWithServerHttpBaseUrl(requesterUrl, () => load(requester));
      expect(snapshot.source).toBe('network');
      expect(await listed(requester)).toContain(toolName);
    });
  });

  it('initializes and discovers Local Service tools after their shared input has been parsed', async () => {
    publishAccountActionSettings('stdio-fixture', { v: 1, actions: {
      'localServices.actions.openPreview': { toolExposureModes: { mcp: 'direct' } },
    } });
    LocalServiceActionRequestV1Schema.parse({ requestId: 'stdio-review', action: 'open_preview',
      target: { kind: 'inventory_entry', inventoryEntryId: 'detected', machineId: 'source' } });
    const { mcp } = createExternalMcpServer({
      credentials: { token: 'stdio-fixture', encryption: null, credentialProvenance: 'stored_session' },
      machineId: 'source', daemonControlTarget: null,
      serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
        localServices: { enabled: true, inventory: { enabled: true }, launcher: { enabled: true },
          actions: { enabled: true }, managed: { enabled: true } },
        browser: { enabled: true, viewTargets: { enabled: true } },
      }, capabilities: {} }) },
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const readBuffer = new ReadBuffer();
    // Replace only process pipes. Both protocol peers, the stdio server's
    // framing, Action inventory, schema projection and registration stay real.
    const transport: Transport = {
      async start() {
        stdout.on('data', chunk => {
          readBuffer.append(chunk);
          let message;
          while ((message = readBuffer.readMessage()) !== null) transport.onmessage?.(message);
        });
      },
      async send(message) { stdin.write(serializeMessage(message)); },
      async close() { stdout.removeAllListeners('data'); readBuffer.clear(); transport.onclose?.(); },
    };
    const client = new Client({ name: 'standalone-stdio-regression', version: '1' });
    try {
      await mcp.connect(new StdioServerTransport(stdin, stdout));
      await client.connect(transport);
      // The SDK consumes and compiles every advertised output schema here.
      const { tools } = await client.listTools();

      expect(tools).toContainEqual(expect.objectContaining({
        name: getActionSpec('localServices.actions.openPreview').bindings?.mcpToolName,
        inputSchema: expect.objectContaining({ type: 'object', properties: expect.objectContaining({
          requestId: expect.any(Object), target: expect.any(Object), action: expect.any(Object),
        }) }),
      }));
    } finally {
      await client.close();
      await mcp.close();
      stdin.destroy();
      stdout.destroy();
    }
  });

  it('carries the signed requester through named and qualified Machine plugin Tool calls', async () => {
    const accountId = 'stdio-requester';
    const machineId = 'stdio-machine';
    const serverIdentityId = 'srv_stdio_tools';
    const controlToken = 'stdio-control-fixture';
    const pluginId = 'acme.stdio-requester';
    const toolName = 'qa_stdio_requester';
    const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'read' });
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const home = fastify();
    onTestFinished(() => home.close());
    const features = registerAccountHomeHttp(home, { accountId, serverId: serverIdentityId });
    home.get('/v1/features', async () => features);
    const homeUrl = await home.listen({ port: 0, host: '127.0.0.1' });
    const plugin = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{
        id: 'read', title: 'Read requester witness', scopes: ['global'], surfaces: ['mcp'],
        execution: { target: 'daemon' }, dangerLevel: 'safe', readOnly: true,
        inputSchema: { type: 'object', additionalProperties: false, properties: { witness: { type: 'string' } }, required: ['witness'] },
        tool: { name: toolName }, toolExposure: { mcp: 'direct' },
      }] } }),
      files: { 'daemon.mjs': `let invocations = 0;
      export function activate(api) { api.actions.register('read', (input, context) => ({
        witness: input.witness, accountId: context.requesterAccount?.accountId ?? null, invocations: ++invocations,
      })); }` },
    }] });
    onTestFinished(() => plugin.dispose());
    vi.stubEnv('HAPPIER_HOME_DIR', plugin.happyHomeDir);
    vi.stubEnv('HAPPIER_SERVER_URL', homeUrl);
    vi.stubEnv('HAPPIER_WEBAPP_URL', homeUrl);
    reloadConfiguration();
    await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);

    const list = createDaemonExternalActionContributedDefinitionLister({
      tryAcquireRuntimeRegistryLease: () => pluginReloadController.tryAcquireRuntimeRegistry(),
    });
    const executor = createActionExecutor({ listContributedActionDefinitions: list,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
      invokeContributedAction: createDaemonExternalActionContributedInvoker({
        acquireRuntimeRegistryLease: async () => {
          const lease = await pluginReloadController.acquireExecutableRuntimeRegistry();
          if (!lease) throw new Error('Expected the installed plugin registry to be served');
          return lease;
        },
      }),
    });
    const daemon = createDaemonControlApp({
      controlToken, machineId, getChildren: () => [], requestShutdown: () => {}, onHappySessionWebhook: () => {},
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
      externalActionApi: {
        receivingCustody: testAccountActionCustody,
        currentAccountId: accountId, currentServerId: configuration.activeServerId,
        verifyPat: async () => { throw new Error('Unexpected PAT verification'); },
        executor,
        // A plugin Action from the terminal goes through Home; Home hands it back to this daemon's executor.
        executeOriginalAccountAction: async request => await executor.execute(request.actionId, request.input, {
          surface: request.surface ?? 'cli', authority: request.authority, actionCaller: { kind: 'host' },
          serverId: configuration.activeServerId, runtimeAccountId: accountId, executionRunTargetMachineId: machineId,
          ...(request.actionRequestId ? { actionRequestId: request.actionRequestId } : {}),
          ...(request.signal ? { signal: request.signal } : {}) }),
        resolvePluginExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
        resolveInstallationId: () => 'stdio-installation',
        resolveTarget: async ({ target }) => target?.kind === 'machine' && target.machineId === machineId ? target : null,
      },
      pluginChangeService: {
        requestPluginChange: vi.fn(), decidePluginChange: vi.fn(), shutdown: async () => {},
        statusPluginChange: async () => ({ kind: 'expired' }), listPendingPluginChanges: async () => ({ changes: [] }),
      },
    });
    onTestFinished(() => daemon.close());
    await daemon.listen({ port: 0, host: '127.0.0.1' });
    const address = daemon.server.address();
    if (!address || typeof address === 'string') throw new Error('Expected daemon HTTP address');
    const daemonControlTarget = { pid: process.pid, httpPort: address.port, controlToken, machineId, accountId };
    const catalog = await readDaemonPluginCatalog({ selection: 'tools', target: daemonControlTarget });
    expect(catalog).toMatchObject({ kind: 'available', tools: expect.arrayContaining([
      expect.objectContaining({ actionId, name: toolName, expectedContributorOccurrenceId: expect.any(String) }),
    ]) });
    if (catalog.kind !== 'available') throw new Error('Expected applied daemon Tool catalog');

    const connect = async (requesterCredentials: typeof credentials) => {
      const { mcp } = createExternalMcpServer({ credentials: requesterCredentials, machineId, daemonControlTarget,
        pluginToolCatalog: catalog.tools,
        serverFeaturesSnapshot: { status: 'ready', provenance: 'authenticated', features },
      });
      const client = new Client({ name: 'stdio-requester-regression', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      onTestFinished(async () => { await client.close(); await mcp.close(); });
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      return client;
    };
    const client = await connect(credentials);
    expect((await client.listTools()).tools.some(tool => tool.name === toolName)).toBe(true);
    const direct = await client.callTool({ name: toolName, arguments: { witness: 'direct' } });
    expect(direct).toMatchObject({ isError: false, content: [{ type: 'text', text: JSON.stringify({ witness: 'direct', accountId, invocations: 1 }) }] });

    const otherAccount = await connect({ ...credentials,
      token: `header.${Buffer.from(JSON.stringify({ sub: 'different-requester' })).toString('base64url')}.signature`,
    });
    const refused = CallToolResultSchema.parse(await otherAccount.callTool({ name: toolName, arguments: { witness: 'refused' } }));
    expect(refused.isError).toBe(true);
    expect(refused.content).toContainEqual({ type: 'text', text: expect.stringContaining('target_mismatch') });

    const qualified = await client.callTool({ name: 'action_execute', arguments: { actionId, input: { witness: 'qualified' } } });
    expect(qualified).toMatchObject({ isError: false, content: [{ type: 'text', text: JSON.stringify({ witness: 'qualified', accountId, invocations: 2 }) }] });
  });
});
