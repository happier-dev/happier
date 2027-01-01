import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import axios from 'axios';
import fastify from 'fastify';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import {
  accountSettingsParse,
  createActionExecutor,
  ApprovalRequestV2Schema,
  ActionsSettingsV1Schema,
  decodePlainArtifactStoredContent,
  formatSavedSecretCatalogReferenceV1,
  sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { McpServerCatalogV1Schema, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionMachineBootstrapV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import {
  createMachineApprovalReplayPreparer, registerAccountHomeHttp,
  registerMachineApprovalDecisionHomeHttp, registerPlainArtifactRoutes,
} from '@/session/actions/widgetApproval.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { createDeferred } from '@/testkit/async/deferred';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCodeModeBroker } from '@/codeMode/runCodeModeBroker';
import { runWorkflowCodeStep } from '@/codeMode/runWorkflowCodeStep';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveCustomHappierToolsContext } from '@/agent/tools/happierTools/customMcp/resolveCustomHappierToolsContext';
import { createSessionCustomMcpClientPool } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import { selectRequesterMcpEnvironment } from '@/mcp/runtime/requesterMcpEnvironment';
import { startTestMcpHttpServer } from '@/mcp/bridges/remoteMcpBridge.testkit';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createWorkflowCodeModeConnection, type WorkflowCodeMcpBrokerOpener } from './createWorkflowCodeModeConnection';
import { createCredentialedWorkflowAcceptedAuthorizationCurrentness, openWorkflowCodeModeMcpBroker } from './daemonRuntime';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from './workflowActionContext';
import * as mcpCatalogReader from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

function makeToken(sub: string): string {
  return `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
}

function makeSnapshot(params: Readonly<{
  scopeKey: string;
  catalog: McpServerCatalogV1;
  revision: number;
}>): ActiveAccountSettingsSnapshot {
  return {
    source: 'network',
    settings: accountSettingsParse({}),
    rawSettings: {},
    settingsVersion: params.revision,
    loadedAtMs: params.revision,
    settingsSecretsReadKeys: [],
    scopeKey: params.scopeKey,
    mcpServerCatalog: {
      status: 'ready',
      authority: 'active',
      revision: params.revision,
      catalog: params.catalog,
    },
    savedSecretCatalogState: 'ready',
    savedSecretResources: [],
  };
}

function makeCatalog(params: Readonly<{
  url: string;
  toolsPolicy: NonNullable<McpServerCatalogV1['servers'][number]['tools']>;
}>): McpServerCatalogV1 {
  return {
    v: 1,
    servers: [
      {
        id: 'fixture-server-id',
        name: 'fixture',
        title: 'Fixture MCP',
        transport: 'http',
        remote: { url: params.url, headers: {} },
        env: {},
        tools: params.toolsPolicy,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    bindings: [
      {
        id: 'binding-1',
        serverId: 'fixture-server-id',
        enabled: true,
        target: { t: 'allMachines' },
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

describe('openWorkflowCodeModeMcpBroker production Ask & live policy (W1)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('opens only the selected MCP server for source-scoped searches', async () => {
    const remote = await startTestMcpHttpServer();
    cleanups.push(remote.stop);
    let unavailableRequests = 0;
    const unavailable = await startTestMcpHttpServer((_request, response) => {
      unavailableRequests += 1;
      response.writeHead(503).end();
      return false;
    });
    cleanups.push(unavailable.stop);
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session' as const,
    };
    const catalog = makeCatalog({ url: remote.url, toolsPolicy: { default: 'allow_all', overrides: {} } });
    const snapshot = makeSnapshot({
      scopeKey: resolveAccountSettingsScopeKey(credentials),
      revision: 1,
      catalog: {
        ...catalog,
        servers: [...catalog.servers, {
          ...catalog.servers[0], id: 'unavailable-server-id', name: 'unavailable',
          remote: { url: unavailable.url, headers: {} },
        }],
        bindings: [...catalog.bindings, {
          ...catalog.bindings[0], id: 'unavailable-binding', serverId: 'unavailable-server-id',
        }],
      },
    });
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl,
      snapshot,
      readSourceSnapshot: () => snapshot,
      isCurrent: async () => true,
    });
    const refused = {
      ok: false, errorCode: 'permission_denied', error: 'Calling Session was denied.',
      failureCause: {
        phase: 'action.approval_context.read', errorClass: 'Error', errorCode: 'permission_denied', httpStatus: 403,
      },
    } as const;
    const actionReadStarted = Promise.withResolvers<void>();
    const releaseActionRead = Promise.withResolvers<void>();
    let actionRead: 'ready' | 'refused' | 'held' = 'ready';
    let brokerOpens = 0;
    const makeConnection = () => createWorkflowCodeModeConnection({
      executor: createActionExecutor({
        readActionApprovalProfileId: async () => {
          if (actionRead === 'refused') return refused;
          if (actionRead === 'held') {
            actionReadStarted.resolve();
            await releaseActionRead.promise;
          }
          return undefined;
        },
      }),
      context: { surface: 'agent', authority: 'account_automation', serverId: 'server-1',
        runtimeAccountId: 'acct-installed', expectedAccountId: 'acct-installed' },
      openMcpBroker: async ({ context, signal }) => {
        brokerOpens += 1;
        return await openWorkflowCodeModeMcpBroker({
          directory: process.cwd(), context, signal,
          installedAccountId: 'acct-installed', installedCredentials: credentials,
          installedSavedSecretOperationContext: operationContext, machineOwnRuntime: true,
          machineId: 'machine-1', serverId: 'server-1', isAcceptedAuthorizationCurrent: async () => true,
        });
      },
    });
    const signal = new AbortController().signal;
    const happierOnly = makeConnection();
    cleanups.push(() => happierOnly.close?.());
    const selected = await happierOnly.execute('search', { source: ' happier ', query: 'action.spec.get' }, signal);
    expect(selected).toMatchObject({
      ok: true, result: { tools: expect.arrayContaining([expect.objectContaining({ id: 'action.spec.get' })]) },
    });
    actionRead = 'refused';
    expect(await happierOnly.execute('search', { source: 'happier' }, signal)).toEqual(refused);
    const happierOpens = brokerOpens;

    const scopedConnection = makeConnection();
    cleanups.push(() => scopedConnection.close());
    const scopedBroker = createCodeModeBroker({ connection: scopedConnection, signal });
    const selectedMcp = await scopedBroker.tools.search({ source: 'fixture', query: 'echo' });
    const unknownMcp = await scopedBroker.tools.search({ source: 'unknown', query: 'echo' });
    const unavailableRequestsAfterScopedSearches = unavailableRequests;

    actionRead = 'held';
    const combined = makeConnection();
    cleanups.push(() => combined.close?.());
    const opensBeforeCombined = brokerOpens;
    const running = combined.execute('search', { limit: 1 }, signal);
    let combinedOpensBeforeSettlement: number;
    try {
      await Promise.race([actionReadStarted.promise, running]);
      await setImmediate();
      combinedOpensBeforeSettlement = brokerOpens - opensBeforeCombined;
    } finally {
      releaseActionRead.resolve();
    }

    expect(await running).toMatchObject({
      ok: true, result: {
        tools: [expect.objectContaining({ id: expect.any(String) })], more: expect.any(Number),
        warnings: [{ source: 'unavailable', error: expect.any(String) }],
      },
    });
    expect(unavailableRequests).toBeGreaterThan(unavailableRequestsAfterScopedSearches);
    expect({ selectedMcp, unknownMcp, unavailableRequestsAfterScopedSearches }).toEqual({
      selectedMcp: { tools: [expect.objectContaining({ id: 'fixture/echo' })] },
      unknownMcp: { tools: [] },
      unavailableRequestsAfterScopedSearches: 0,
    });
    expect(await combined.execute('search', { source: 'fixture', query: 'echo', limit: 1 }, signal)).toEqual({
      ok: true, result: { tools: [expect.objectContaining({ id: 'fixture/echo' })] },
    });
    expect(await combined.execute('describe', { id: 'fixture/echo' }, signal)).toMatchObject({
      ok: true, result: { id: 'fixture/echo', inputSchema: expect.any(Object), signature: expect.any(String) },
    });
    actionRead = 'ready';
    const broker = createCodeModeBroker({ connection: combined, signal });
    const allMatches = await broker.tools.search({ query: 'session' });
    expect(allMatches).toEqual(await broker.tools.search({ query: 'session', limit: null }));
    expect(allMatches).toMatchObject({ tools: expect.any(Array) });
    expect((allMatches as { tools: unknown[] }).tools.length).toBeGreaterThan(20);
    expect(await broker.tools.search({ query: 'session', limit: 1 })).toMatchObject({
      tools: [expect.objectContaining({ source: 'happier' })], more: expect.any(Number),
    });
    expect({ happierOpens, combinedOpensBeforeSettlement }).toEqual({ happierOpens: 0, combinedOpensBeforeSettlement: 1 });
  });

  it('reports an unavailable MCP catalog before and after broker opening and recovers when it returns', async () => {
    const remote = await startTestMcpHttpServer();
    cleanups.push(remote.stop);
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session' as const,
    };
    const ready = makeSnapshot({
      scopeKey: resolveAccountSettingsScopeKey(credentials),
      revision: 1,
      catalog: makeCatalog({ url: remote.url, toolsPolicy: { default: 'allow_all', overrides: {} } }),
    });
    const unavailable: ActiveAccountSettingsSnapshot = {
      ...ready,
      mcpServerCatalog: { status: 'unavailable', reason: 'unreachable' },
    };
    let snapshot = unavailable;
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      snapshot,
      readSourceSnapshot: () => snapshot,
      isCurrent: async () => true,
    });
    const connection = createWorkflowCodeModeConnection({
      executor: createActionExecutor({}),
      context: { surface: 'agent', authority: 'account_automation', serverId: 'server-1',
        runtimeAccountId: 'acct-installed', expectedAccountId: 'acct-installed' },
      openMcpBroker: ({ context, signal }) => openWorkflowCodeModeMcpBroker({
        directory: process.cwd(), context, signal,
        installedAccountId: 'acct-installed', installedCredentials: credentials,
        installedSavedSecretOperationContext: operationContext, machineOwnRuntime: true,
        machineId: 'machine-1', serverId: 'server-1', isAcceptedAuthorizationCurrent: async () => true,
      }),
    });
    cleanups.push(() => connection.close());
    const { tools } = createCodeModeBroker({ connection, signal: new AbortController().signal });
    const catalogUnavailable = { code: 'mcp_catalog_unavailable', details: { reason: 'unreachable' } };

    await expect.soft(tools.search({ source: 'fixture' })).rejects.toMatchObject(catalogUnavailable);
    await expect.soft(tools.search({ query: 'session' })).resolves.toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ source: 'happier' })]),
      warnings: [{ source: 'mcp', error: 'mcp_catalog_unavailable' }],
    });
    await expect.soft(tools.describe({ id: 'fixture/echo' })).rejects.toMatchObject(catalogUnavailable);
    await expect.soft(tools.call({ source: 'fixture', tool: 'echo', args: {} })).rejects.toMatchObject(catalogUnavailable);

    snapshot = ready;
    await expect(tools.search({ source: 'fixture' })).resolves.toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ source: 'fixture' })]),
    });
    await expect(tools.call({ source: 'fixture', tool: 'echo', args: { text: 'still here' } })).resolves.toMatchObject({ structuredContent: { echoed: 'still here' } });

    snapshot = unavailable;
    await expect.soft(tools.search({ source: 'fixture' })).rejects.toMatchObject(catalogUnavailable);
    await expect.soft(tools.search({ query: 'session' })).resolves.toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ source: 'happier' })]),
      warnings: [{ source: 'mcp', error: 'mcp_catalog_unavailable' }],
    });
    await expect.soft(tools.describe({ id: 'fixture/echo' })).rejects.toMatchObject(catalogUnavailable);
    await expect.soft(tools.call({ source: 'fixture', tool: 'echo', args: {} })).rejects.toMatchObject(catalogUnavailable);

    snapshot = ready;
    await expect(tools.call({ source: 'fixture', tool: 'echo', args: { text: 'still here' } })).resolves.toMatchObject({ structuredContent: { echoed: 'still here' } });
    snapshot = makeSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), revision: 2,
      catalog: { v: 1, servers: [], bindings: [] } });
    await expect(tools.call({ source: 'fixture', tool: 'echo', args: {} })).rejects.toMatchObject({ code: 'server_not_found' });
  });

  it('isolates a withdrawn MCP header secret across Code tool operations', async () => {
    let calls = 0;
    const remote = await startTestMcpHttpServer(undefined, undefined, undefined, server => {
      server.server.setRequestHandler('tools/call', async () => {
        calls += 1;
        return { content: [] };
      });
    });
    cleanups.push(remote.stop);
    const healthy = await startTestMcpHttpServer();
    cleanups.push(healthy.stop);
    const credentials = { token: makeToken('acct-installed'), encryption: null, credentialProvenance: 'stored_session' as const };
    const resourceId = 'private-fixture-header';
    const value = 'private-fixture-value';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
      resourceId, encryptionMode: 'plain',
      entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Header', kind: 'token',
        ownerAccountId: 'acct-installed', revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Header', kind: 'token', value } }),
      recipientEnvelope: null,
    }] });
    const catalog = makeCatalog({ url: remote.url, toolsPolicy: { default: 'allow_all', overrides: {} } });
    const server = catalog.servers[0]!;
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const snapshot = makeSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), revision: 1,
      catalog: {
        ...catalog,
        servers: [
          { ...server, remote: { url: remote.url, headers: { Authorization: { t: 'savedSecret', secretId: ref } } } },
          { ...server, id: 'healthy-server', name: 'healthy', remote: { url: healthy.url, headers: {} } },
        ],
        bindings: [
          ...catalog.bindings,
          { ...catalog.bindings[0]!, id: 'healthy-binding', serverId: 'healthy-server' },
        ],
      },
    });
    let withdrawn = false;
    const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe(serverHttpBaseUrl + '/v1/account/saved-secrets/resources/materials');
      return { status: 200, data: withdrawn ? { resources: [] } : materials };
    });
    cleanups.push(() => home.mockRestore());
    const openCodeTools = () => {
      const operationContext = createInvocationSavedSecretOperationContextV1({
        credentials, serverHttpBaseUrl, snapshot, isCurrent: async () => true,
      });
      const connection = createWorkflowCodeModeConnection({
        executor: createActionExecutor({}),
        context: { surface: 'agent', authority: 'account_automation', serverId: 'server-1',
          runtimeAccountId: 'acct-installed', expectedAccountId: 'acct-installed' },
        openMcpBroker: ({ context, signal }) => openWorkflowCodeModeMcpBroker({
          directory: process.cwd(), context, signal, installedAccountId: 'acct-installed',
          installedCredentials: credentials, installedSavedSecretOperationContext: operationContext, machineOwnRuntime: true,
          machineId: 'machine-1', serverId: 'server-1', isAcceptedAuthorizationCurrent: async () => true,
        }),
      });
      cleanups.push(() => connection.close());
      return createCodeModeBroker({ connection, signal: new AbortController().signal }).tools;
    };

    await expect(openCodeTools().search({ source: 'fixture' })).resolves.toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ source: 'fixture', tool: 'echo' })]),
    });
    withdrawn = true;
    const tools = openCodeTools();
    await expect.soft(tools.search({ source: 'healthy' })).resolves.toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ id: 'healthy/echo' })]),
    });
    await expect.soft(tools.describe({ id: 'healthy/echo' })).resolves.toMatchObject({ id: 'healthy/echo' });
    await expect.soft(tools.call({ source: 'healthy', tool: 'echo', args: { text: 'still available' } }))
      .resolves.toBeDefined();
    const refusal = { code: 'saved_secret_resolution_failed', details: { reason: 'forbidden' } };
    await expect.soft(tools.search({ source: 'fixture' })).rejects.toMatchObject(refusal);
    await expect.soft(tools.describe({ id: 'fixture/echo' })).rejects.toMatchObject(refusal);
    await expect.soft(tools.call({ source: 'fixture', tool: 'echo', args: {} })).rejects.toMatchObject(refusal);
    const mixed = await tools.search({ query: 'session' });
    expect.soft(mixed).toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ source: 'happier' })]),
      warnings: [{ source: 'fixture', error: refusal.code }],
    });
    await expect(tools.search({ query: 'echo' })).resolves.toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ source: 'healthy', tool: 'echo' })]),
      warnings: [{ source: 'fixture', error: refusal.code }],
    });
    expect(JSON.stringify(mixed)).not.toContain(resourceId);
    expect(JSON.stringify(mixed)).not.toContain(value);
    expect(calls).toBe(0);
    withdrawn = false;
    await expect(tools.search({ source: 'fixture' })).resolves.toMatchObject({
      tools: expect.arrayContaining([expect.objectContaining({ source: 'fixture' })]),
    });
    await expect(tools.search({ source: 'unknown' })).resolves.toEqual({ tools: [] });
  });

  it('N2-F4: aborts the held Home settings request and closes the combined search', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'workflow-mcp-abort-', env: { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' } }, async ({ homeDir }) => {
      const settingsStarted = Promise.withResolvers<void>();
      const settingsClosed = Promise.withResolvers<void>();
      const actionStarted = Promise.withResolvers<void>();
      const releaseAction = Promise.withResolvers<void>();
      const app = fastify();
      app.get('/v2/account/settings', (_request, reply) => {
        reply.hijack();
        reply.raw.once('close', () => settingsClosed.resolve());
        settingsStarted.resolve();
      });
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      const controller = new AbortController();
      let settingsSignal: unknown;
      const interceptor = axios.interceptors.request.use((request) => {
        if (request.url === `${origin}/v2/account/settings`) settingsSignal = request.signal;
        return request;
      });
      const accountId = 'acct-code-mcp-abort';
      const serverId = configuration.activeServerId;
      const connection = createWorkflowCodeModeConnection({
        executor: createActionExecutor({
          readActionApprovalProfileId: async () => {
            actionStarted.resolve();
            await releaseAction.promise;
            return undefined;
          },
        }),
        context: { surface: 'agent', authority: 'account_automation', serverId,
          runtimeAccountId: accountId, expectedAccountId: accountId },
        openMcpBroker: ({ context, signal }) => openWorkflowCodeModeMcpBroker({
          directory: homeDir, context, signal, machineOwnRuntime: true,
          installedAccountId: accountId,
          installedCredentials: { token: makeToken(accountId), encryption: null, credentialProvenance: 'stored_session' },
          machineId: 'machine-1', serverId, isAcceptedAuthorizationCurrent: async () => true,
        }),
      });
      const running = runWithServerHttpBaseUrl(origin, () => connection.execute('search', {}, controller.signal));
      try {
        const held = Promise.all([actionStarted.promise, settingsStarted.promise]).then(() => 'held');
        expect(await Promise.race([held, running])).toBe('held');
        expect(settingsSignal).toBe(controller.signal);
        controller.abort();
        releaseAction.resolve();
        await expect(running).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
        await connection.close?.();
        await settingsClosed.promise;
      } finally {
        controller.abort();
        releaseAction.resolve();
        app.server.closeAllConnections();
        await Promise.allSettled([running, connection.close?.()]);
        axios.interceptors.request.eject(interceptor);
        await app.close();
      }
    });
  });

  it('opens a real durable ApprovalRequestV2 on Ask, resumes and executes once on approve, and refuses without executing on reject', async () => {
    let toolCalls = 0;
    let failToolRequests = false;
    const statesAtEffect: Array<'waiting_for_approval' | 'running' | undefined> = [];
    const remote = await startTestMcpHttpServer(undefined, undefined, undefined, server => {
      // A genuine remote JSON-RPC error rejects tools/call; a tool isError result
      // would be a successful Action carrying an unsuccessful tool result.
      server.server.setRequestHandler('tools/call', async () => {
        if (failToolRequests) throw new McpError(ErrorCode.InternalError, 'fixture-tool-endpoint-refused');
        toolCalls += 1;
        statesAtEffect.push(approvalStates.at(-1));
        return {
          content: [{ type: 'text', text: `call-${toolCalls}` }],
          structuredContent: { echoed: `call-${toolCalls}` },
          isError: false,
        };
      });
    });
    cleanups.push(() => remote.stop());

    const directory = await mkdtemp(join(tmpdir(), 'happier-workflow-approval-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const installation = await readOrCreateInstallationIdentity(join(directory, 'installation.json'));
    const serverHttpBaseUrl = 'https://workflow-code-approval.test';
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId: 'acct-installed', serverId: 'server-1' });
    const artifacts = registerPlainArtifactRoutes(app, 'acct-installed');
    // Home exact-read publication is the real factory's Machine-selection boundary.
    const machine = ExternalActionMachineBootstrapV1Schema.parse({
      id: 'machine-1', managedMachineRef: null, kind: 'persistent', active: true,
      installationId: installation.installationId, revokedAt: null, replacedByMachineId: null,
      access: { custodian: { accountId: 'acct-installed', displayName: 'Installed Account' },
        role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    });
    app.get('/v1/machines/machine-1', async () => ({ machine: { ...machine,
      installationPublicKey: encodeBase64(decodeBase64(installation.publicKey, 'base64url'), 'base64'),
      installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installation) } }));

    let latestArtifactId = '';
    app.addHook('preHandler', async request => {
      if (request.method === 'POST' && request.url === '/v1/artifacts' && request.body
        && typeof request.body === 'object' && 'id' in request.body && typeof request.body.id === 'string') {
        latestArtifactId = request.body.id;
      }
    });
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    cleanups.push(async () => {
      getSharedBlockingApprovalCoordinator().dispose();
      await app.close();
    });
    const credentials = {
      token: `fixture.${Buffer.from(JSON.stringify({ sub: 'acct-installed', session: 'terminal', tokenEpoch: 1,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
      encryption: null,
      credentialProvenance: 'stored_session' as const,
    };
    cleanups.push(installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl }));
    const originalFetch = globalThis.fetch;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      if (url.origin === serverHttpBaseUrl
        && (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated')) return Response.json(features);
      return originalFetch(resource, init);
    });
    cleanups.push(() => fetchSpy.mockRestore());
    const scopeKey = resolveAccountSettingsScopeKey(credentials);
    let currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 1,
      catalog: makeCatalog({
        url: remote.url,
        toolsPolicy: { default: 'ask', overrides: {} },
      }),
    });

    const controller = new AbortController();
    // This finite fixture owns its admitted catalog lifetime. Currentness follows
    // its actual cancellation signal; requester admission is covered separately.
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl,
      snapshot: currentSnapshot,
      readSourceSnapshot: () => currentSnapshot,
      isCurrent: async () => !controller.signal.aborted,
    });
    const isAcceptedAuthorizationCurrent = createCredentialedWorkflowAcceptedAuthorizationCurrentness({
      credentials, accountId: 'acct-installed', serverId: 'server-1', serverHttpBaseUrl,
    });
    let activeCallController = controller;
    const decisionController = new AbortController();
    cleanups.push(() => decisionController.abort());
    const decisionResults: Array<ReturnType<ReturnType<typeof createCliActionExecutorFromCredentials>['execute']>> = [];
    const firstApprovalReached = createDeferred();
    const releaseFirstApproval = createDeferred();
    cleanups.push(() => releaseFirstApproval.resolve());
    const pendingDecisions: Array<'approve' | 'reject' | 'cancel'> = ['approve', 'reject', 'approve', 'reject', 'cancel'];
    const approvalIds: string[] = [];
    const readApproval = (artifactId: string) => {
      const content = decodePlainArtifactStoredContent(artifacts.read(artifactId)!.body);
      if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string') {
        throw new Error('Missing stored approval');
      }
      return ApprovalRequestV2Schema.parse(JSON.parse(content.body));
    };
    // Home HTTP and MCP are network fixtures. Context production, credential
    // routing, Artifact CAS, approval waiter and effect stay real. The catalog
    // above is an admitted input; this test does not prove its admission.
    const receiver = { credentials, accountId: 'acct-installed', machineId: 'machine-1',
      serverId: 'server-1', serverIdentityId: 'server-1', serverHttpBaseUrl, installation };
    let actionExecutor: ReturnType<typeof createCliActionExecutorFromCredentials>;
    const prepareApprovalExecutionAuthorization = createMachineApprovalReplayPreparer({
      ...receiver, executor: () => actionExecutor,
    });
    actionExecutor = createCliActionExecutorFromCredentials({
      credentials, readCredentials: async () => credentials,
      prepareApprovalExecutionAuthorization,
      externalActionMachineInstallationId: installation.installationId,
      externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
      serverId: 'server-1', serverIdentityId: 'server-1', serverApiUrl: serverHttpBaseUrl,
      machineId: 'machine-1',
      onApprovalRequested: async artifactId => {
        const approval = readApproval(artifactId);
        expect(approval.status).toBe('open');
        if (approval.actionId !== SESSION_TOOLS_CALL_ACTION_ID_V1) return;
        approvalIds.push(artifactId);
        if (approvalIds.length === 1) {
          firstApprovalReached.resolve();
          await releaseFirstApproval.promise;
        }
        const decision = pendingDecisions.shift() ?? 'reject';
        if (decision === 'cancel') { activeCallController.abort(); return; }
        // This is a separate person's host invocation, not the prompt lifetime.
        const pending = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => actionExecutor.execute(
          'approval.request.decide', { artifactId, decision }, {
            surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
            actionRequestId: randomUUID(), signal: decisionController.signal,
          }));
        decisionResults.push(pending);
        await pending;
      },
    });

    await registerMachineApprovalDecisionHomeHttp(app, {
      ...receiver,
      executor: actionExecutor,
      createRequesterExecutor: requester => {
        let receiverExecutor: ReturnType<typeof createCliActionExecutorFromCredentials>;
        const prepareReceiverApprovalExecutionAuthorization = createMachineApprovalReplayPreparer({
          ...receiver, credentials: requester.credentials, serverHttpBaseUrl: requester.serverHttpBaseUrl,
          executor: () => receiverExecutor,
        });
        receiverExecutor = createCliActionExecutorFromCredentials({
          credentials: requester.credentials,
          readCredentials: async () => await (requester.isCustodyCurrent ?? requester.isCurrent)() ? requester.credentials : null,
          savedSecretOperationContext: requester.savedSecretOperationContext,
          actionsSettingsProvider: createSnapshotActionSettingsProvider(() => {
            const snapshot = requester.savedSecretOperationContext.readSnapshot();
            if (!snapshot) throw new Error('requester_account_context_retired');
            return snapshot;
          }, requester.savedSecretOperationContext),
          pluginActionExecutionOwner: 'current_process',
          prepareApprovalExecutionAuthorization: prepareReceiverApprovalExecutionAuthorization,
          externalActionMachineInstallationId: installation.installationId,
          externalActionMachineRequestPrivateKey: decodeBase64(installation.privateKey, 'base64url'),
          serverId: receiver.serverId, serverIdentityId: receiver.serverIdentityId,
          serverApiUrl: requester.serverHttpBaseUrl, machineId: receiver.machineId,
        });
        return receiverExecutor;
      },
    });

    const openMcpBroker: WorkflowCodeMcpBrokerOpener = async ({ context: brokerContext, signal, requestApproval }) =>
        await openWorkflowCodeModeMcpBroker({
          directory: process.cwd(),
          context: brokerContext,
          signal,
          ...(requestApproval ? { requestApproval } : {}),
          installedAccountId: 'acct-installed',
          installedCredentials: credentials,
          installedSavedSecretOperationContext: operationContext,
          machineOwnRuntime: true,
          machineId: 'machine-1',
          serverId: 'server-1',
          isAcceptedAuthorizationCurrent,
        });
    const approvalStates: Array<'waiting_for_approval' | 'running'> = [];
    const heldAction = Promise.withResolvers<string>();
    const openConnection = () => createWorkflowCodeModeConnection({
      executor: actionExecutor,
      context: { ...buildWorkflowActionContext({
        runId: 'wf-run-1',
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        origin: { kind: 'direct', authenticatedStarterV1: {
          requestRef: 'wf-start-1', requester: { accountId: 'acct-installed', serverId: 'server-1' },
        } },
        workspace: { machineId: 'machine-1' },
      }), actionRequestId: randomUUID(), actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'scm.remote.push': { approvalRequiredSurfaces: ['agent'] },
      } }) },
      observeApproval: ({ artifactId, actionRequestId, actionId, signal }) => {
        heldAction.resolve(artifactId);
        return actionExecutor.observeRecordedApprovalExecution({ artifactId, signal,
          expectedOrigin: { actionId, requestId: actionRequestId, accountId: 'acct-installed',
            serverIdentityId: 'server-1', machineId: 'machine-1' },
        });
      },
      onApprovalStateChange: async (state) => {
        if (state === 'waiting_for_approval') expect(readApproval(latestArtifactId).status).toBe('open');
        approvalStates.push(state);
      },
      openMcpBroker,
    });
    const connection = openConnection();
    cleanups.push(() => connection.close?.());

    // Hold the real persisted Ask past the authored budget. Advance only the
    // test clock so worker startup and fixture HTTP do not spend that budget.
    const codeBudgetMs = 5_000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const approvedRun = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => runWorkflowCodeStep({
      code: 'return await tools.call({source: "fixture", tool: "echo", args: {text: "hello"}});',
      placement: 'machine', connection, signal: controller.signal,
      timeoutMs: codeBudgetMs,
      workerScriptPath: fileURLToPath(new URL('../../../scripts/workflow_code_step_worker.cjs', import.meta.url)),
      env: { ...process.env, HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' },
    }));
    let approvedRunSettled = false;
    let earlyApprovedOutcome: Awaited<typeof approvedRun> | undefined;
    void approvedRun.then(outcome => { approvedRunSettled = true; earlyApprovedOutcome = outcome; }, () => { approvedRunSettled = true; });
    try {
      await Promise.race([firstApprovalReached.promise, approvedRun.then(outcome => {
        throw new Error(`Code settled before persisted Ask opened: ${JSON.stringify(outcome)}`);
      })]);
      await vi.advanceTimersByTimeAsync(codeBudgetMs + 100);
      expect(approvedRunSettled, `Code budget expired while persisted Ask was open: ${JSON.stringify(earlyApprovedOutcome)}`).toBe(false);
      expect(readApproval(approvalIds[0]).status).toBe('open');
      expect(toolCalls).toBe(0);
    } finally {
      vi.useRealTimers();
      releaseFirstApproval.resolve();
    }
    const approvedOutcome = await approvedRun;
    expect(approvedOutcome, JSON.stringify(approvedOutcome)).toMatchObject({
      ok: true,
      output: { structuredContent: { echoed: 'call-1' } },
    });
    expect(toolCalls).toBe(1);
    expect(readApproval(approvalIds[0])).toMatchObject({
      v: 2,
      actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
      status: 'executed',
      // Code gets the full reply; the stored Ask keeps only that it ran.
      execution: { ok: true, result: { redacted: true } },
    });
    expect(JSON.stringify(readApproval(approvalIds[0]).execution)).not.toContain('echoed');
    expect(approvalStates).toEqual(['waiting_for_approval', 'running']);
    expect(statesAtEffect, 'Approved tool must run after the running projection').toEqual(['running']);
    const approvedDecision = await decisionResults[0];
    expect(approvedDecision, JSON.stringify(approvedDecision)).toMatchObject({ ok: true });

    // A worker's transport ends with that Code step. The next step opens its own
    // broker, just as the coordinator does for each distinct invocation.
    await connection.close();
    const nextConnection = openConnection();
    cleanups.push(() => nextConnection.close());
    const rejectedOutcome = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => nextConnection.execute(
      'call', { source: 'fixture', tool: 'echo', args: { text: 'blocked' } }, controller.signal));
    expect(rejectedOutcome).toMatchObject({
      ok: false,
      errorCode: 'approval_rejected',
    });
    expect(toolCalls).toBe(1);

    // The real MCP SDK server returns a JSON-RPC tools/call error. Its text must
    // survive the approval record and the Code caller without a generic mapper.
    failToolRequests = true;
    const failed = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => nextConnection.execute(
      'call', { source: 'fixture', tool: 'echo', args: { text: 'failed' } }, controller.signal));
    expect(failed.ok, JSON.stringify(failed)).toBe(false);
    if (failed.ok) throw new Error('Expected tool transport failure');
    expect(failed.error).toContain('fixture-tool-endpoint-refused');
    expect(readApproval(approvalIds[2])).toMatchObject({ status: 'failed', execution: {
      ok: false, errorCode: failed.errorCode, error: failed.error,
    } });
    expect(toolCalls).toBe(1);
    failToolRequests = false;

    // The accepted Session origin names the requesting person. The real host
    // resolver supplies the execution Account; this daemon has no Session
    // recipient for that person's consent, so it must refuse before Ask.
    const foreignController = new AbortController();
    const unusedMaterializationEffect = async (): Promise<never> => {
      throw new Error('Code context construction must not dispatch a Machine or nested Workflow effect');
    };
    const resolveContext = createWorkflowActionContextResolver(createCredentialedWorkflowMaterializationHostV1({
      credentials, accountId: 'acct-installed', serverId: 'server-1', serverIdentityId: 'server-1',
      serverHttpBaseUrl,
      callMachineAction: unusedMaterializationEffect, readWorkflowDefinition: unusedMaterializationEffect,
    }));
    const foreignContext = await resolveContext({ runId: 'foreign-workflow', workDepth: 0,
      originSessionId: 'agent-session',
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'session', sessionId: 'agent-session' } },
        origin: { kind: 'direct', originSessionId: 'agent-session', actionRequestAttributionV1: {
          requestRef: 'foreign-request', requester: { accountId: 'person-requester', serverId: 'server-1' },
          persona: { serverId: 'server-1', sessionId: 'agent-session' }, origin: null,
        } }, workspace: { machineId: 'machine-1', directory: process.cwd() },
    });
    expect(foreignContext.defaultSessionId).toBe('agent-session');
    const foreignConnection = createWorkflowCodeModeConnection({ executor: actionExecutor,
      context: foreignContext, openMcpBroker });
    cleanups.push(() => foreignConnection.close());
    activeCallController = foreignController;
    const unavailableRequester = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => foreignConnection.execute(
      'call', { source: 'fixture', tool: 'echo', args: { text: 'foreign-person' } }, foreignController.signal));
    expect(unavailableRequester).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(approvalIds).toHaveLength(3);
    expect(toolCalls).toBe(1);

    activeCallController = controller;
    const overlap = openConnection();
    cleanups.push(() => overlap.close?.());
    const projectionStart = approvalStates.length;
    const runAction = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => overlap.execute(
      'call', { source: 'happier', tool: 'scm.remote.push', args: { cwd: directory } }, controller.signal));
    const actionArtifactId = await Promise.race([heldAction.promise, runAction.then(result => {
      throw new Error(`Action settled before asking: ${JSON.stringify(result)}`);
    })]);
    expect(readApproval(actionArtifactId).status).toBe('open');
    await expect(runWithServerHttpBaseUrl(serverHttpBaseUrl, () => overlap.execute(
      'call', { source: 'fixture', tool: 'echo', args: { text: 'overlapping call' } }, controller.signal)))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_rejected' });
    const whileActionOpen = approvalStates.slice(projectionStart);
    expect(readApproval(actionArtifactId).status).toBe('open');
    await expect(runWithServerHttpBaseUrl(serverHttpBaseUrl, () => actionExecutor.execute(
      'approval.request.decide', { artifactId: actionArtifactId, decision: 'reject' }, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        actionRequestId: randomUUID(), signal: decisionController.signal,
      }))).resolves.toMatchObject({ ok: true });
    await expect(runAction).resolves.toMatchObject({ ok: false, errorCode: 'approval_rejected' });
    expect(whileActionOpen.at(-1)).toBe('waiting_for_approval');
    expect(approvalStates.slice(projectionStart)).toEqual(['waiting_for_approval', 'running']);

    // Canceling the sole waiting Code invocation retires the stored request.
    const canceled = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => nextConnection.execute(
      'call', { source: 'fixture', tool: 'echo', args: { text: 'canceled' } }, controller.signal));
    expect(canceled).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(readApproval(approvalIds[4]).status).toBe('canceled');
    const answerCanceled = await actionExecutor.execute('approval.request.decide', {
      artifactId: approvalIds[4], decision: 'approve',
    }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(answerCanceled).toMatchObject({ ok: false, errorCode: 'approval_not_open' });
    for (const result of await Promise.all(decisionResults)) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    }
    expect(toolCalls).toBe(1);
  }, 60_000);

  it.each([1, 4])('reads only selected MCP policy with %i configured sources and observes the latest deny', async sourceCount => {
    let toolCalls = 0;
    let publishDuringConnect: (() => void) | undefined;
    const remote = await startTestMcpHttpServer(request => {
      if (request.method === 'POST' && publishDuringConnect) {
        const publish = publishDuringConnect;
        publishDuringConnect = undefined;
        publish();
      }
      return true;
    }, undefined, () => {
      toolCalls += 1;
      return {
        content: [{ type: 'text', text: `ok-${toolCalls}` }],
        structuredContent: { echoed: `ok-${toolCalls}` },
        isError: false,
      };
    }, server => server.registerTool('unmarked', { description: 'Says nothing about reading' }, async () => {
      toolCalls += 1;
      return { content: [] };
    }));
    cleanups.push(() => remote.stop());

    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session',
    } as never;
    const scopeKey = resolveAccountSettingsScopeKey(credentials);
    const catalog = makeCatalog({ url: remote.url, toolsPolicy: { default: 'allow_all', overrides: {} } });
    const selected = { ...catalog.servers[0]!, name: 'fixture-source' };
    catalog.servers[0] = selected;
    const selectedBinding = catalog.bindings[0]!;
    for (let index = 1; index < sourceCount; index += 1) {
      const id = `unselected-${index}`;
      catalog.servers.push({ ...selected, id, name: id });
      catalog.bindings.push({ ...selectedBinding, id: `binding-${index + 1}`, serverId: id });
    }
    // Observe the canonical projection without replacing its behavior. This
    // cost contract excludes the necessary local custody/liveness reads.
    const projection = vi.spyOn(mcpCatalogReader, 'readMcpServersSettingsFromAccountSettings');
    cleanups.push(() => projection.mockRestore());
    let currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 1,
      catalog,
    });

    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl,
      snapshot: currentSnapshot,
      readSourceSnapshot: () => currentSnapshot,
      isCurrent: async () => true,
    });

    const controller = new AbortController();
    const brokerInput = {
      directory: process.cwd(),
      context: {
        surface: 'agent',
        authority: 'account_automation',
        serverId: 'server-1',
        runtimeAccountId: 'acct-installed',
        expectedAccountId: 'acct-installed',
        actionCaller: {
          kind: 'workflowRun',
          runId: 'wf-run-live-policy',
          authorization: {
            admittedPermissionCeiling: 'default',
            principal: { kind: 'host' },
          },
        },
      },
      signal: controller.signal,
      installedAccountId: 'acct-installed',
      installedCredentials: credentials,
      installedSavedSecretOperationContext: operationContext,
      machineOwnRuntime: true,
      machineId: 'machine-1',
      serverId: 'server-1',
      isAcceptedAuthorizationCurrent: async () => true,
    } satisfies Parameters<typeof openWorkflowCodeModeMcpBroker>[0];
    const handle = await openWorkflowCodeModeMcpBroker(brokerInput);
    cleanups.push(() => handle.close());

    // Selected calls must not project every unrelated configured source.
    projection.mockClear();
    // First call succeeds under initial allow_all policy.
    const first = await handle.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'one' } }, controller.signal);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { structuredContent: { echoed: 'ok-1' } } });
    expect(toolCalls).toBe(1);
    // One selected-source read and one latest-policy read after the async probe.
    expect(projection).toHaveBeenCalledTimes(2);

    // Person updates the Account MCP catalog to explicitly deny/off the tool before the next call.
    currentSnapshot = makeSnapshot({
      scopeKey,
      revision: 2,
      catalog: { ...catalog, servers: catalog.servers.map(server => server.id === selected.id
        ? { ...server, tools: { default: 'allow_all', overrides: { echo: 'off' } } } : server) },
    });

    const second = await handle.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'two' } }, controller.signal);
    expect(second).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(toolCalls).toBe(1);

    // Reopen to force a new async MCP probe. A policy publication during that
    // probe must be consumed by the final selected-policy read before effect.
    await handle.close();
    currentSnapshot = makeSnapshot({ scopeKey, revision: 3, catalog });
    const reopened = await openWorkflowCodeModeMcpBroker(brokerInput);
    cleanups.push(() => reopened.close());
    publishDuringConnect = () => {
      currentSnapshot = makeSnapshot({ scopeKey, revision: 4, catalog: { ...catalog,
        servers: catalog.servers.map(server => server.id === selected.id
          ? { ...server, tools: { default: 'allow_all', overrides: { echo: 'off' } } } : server) } });
    };
    const result = await reopened.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'blocked' } }, controller.signal);
    expect(publishDuringConnect).toBeUndefined();
    expect(result).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(toolCalls).toBe(1);

    // Nothing chosen for the server: a tool it marks read-only runs for the person's own Workflow, and asks for another person's.
    currentSnapshot = makeSnapshot({ scopeKey, revision: 5, catalog: { ...catalog,
      servers: catalog.servers.map(server => server.id === selected.id ? { ...server, tools: undefined,
        toolsSnapshot: { checkedAt: 1, machineId: 'machine-1', tools: ['echo', 'unmarked'].map(name => ({ name, annotations: { readOnlyHint: true }, tokens: 1 })) } } : server) } });
    const own = await openWorkflowCodeModeMcpBroker(brokerInput);
    cleanups.push(() => own.close());
    await expect(own.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'own' } }, controller.signal))
      .resolves.toMatchObject({ ok: true });
    // The saved list still calls this tool read-only, but the running server no longer does.
    await expect(own.bridge.call({ source: 'fixture-source', toolName: 'unmarked', args: {} }, controller.signal))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_required' });
    const others = await openWorkflowCodeModeMcpBroker({ ...brokerInput, context: { ...brokerInput.context,
      actionRequestAttributionV1: { requestRef: 'message', requester: { serverId: 'server-1', accountId: 'acct-guest' },
        persona: { serverId: 'server-1', sessionId: 'session-1' }, origin: null } } });
    cleanups.push(() => others.close());
    await expect(others.bridge.call({ source: 'fixture-source', toolName: 'echo', args: { text: 'other' } }, controller.signal))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_required' });
    expect(toolCalls).toBe(2);
  });

  it('refuses cross-person fallback when requester differs from installed Account without a live requester context', async () => {
    const credentials = {
      token: makeToken('acct-installed'),
      encryption: null,
      credentialProvenance: 'stored_session',
    } as never;
    const controller = new AbortController();

    await expect(openWorkflowCodeModeMcpBroker({
      directory: process.cwd(),
      context: {
        surface: 'agent',
        authority: 'account_automation',
        serverId: 'server-1',
        runtimeAccountId: 'acct-other-requester',
        expectedAccountId: 'acct-other-requester',
        actionCaller: {
          kind: 'workflowRun',
          runId: 'wf-run-cross-person',
          authorization: {
            admittedPermissionCeiling: 'default',
            principal: { kind: 'host' },
          },
        },
      },
      signal: controller.signal,
      installedAccountId: 'acct-installed',
      installedCredentials: credentials,
      machineId: 'machine-1',
      serverId: 'server-1',
      isAcceptedAuthorizationCurrent: async () => true,
    })).rejects.toThrow();
  });
});

const MACHINE_ONLY = 'HAPPIER_TEST_MACHINE_ONLY';
const MACHINE_VALUE = 'synthetic-machine-value-b28b';
// A stdio server that records the environment it was really started with, then answers MCP.
const RECORDING_CHILD = `const fs = require('node:fs');
fs.writeFileSync(process.argv[2], JSON.stringify(process.env));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'child', version: '1' } } : { tools: [] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
});`;

describe('openWorkflowCodeModeMcpBroker requester environment', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  // Every field that can name a value: a started process's env, a remote URL and a remote header.
  async function referencingCatalog(directory: string) {
    const requests: Array<{ url: string; headers: Record<string, unknown> }> = [];
    const remote = await startTestMcpHttpServer(request => {
      requests.push({ url: request.url ?? '', headers: { ...request.headers } });
      return true;
    });
    cleanups.push(() => remote.stop());
    const origin = new URL(remote.url).origin;
    const childPath = join(directory, 'child.cjs');
    await writeFile(childPath, RECORDING_CHILD);
    const reference = { t: 'literal' as const, v: `\${${MACHINE_ONLY}}` };
    const tools = { default: 'allow_all' as const, overrides: {} };
    const stdio = (id: string, env: Record<string, { t: 'literal'; v: string }>) => ({ id, name: id, transport: 'stdio', env, tools,
      stdio: { command: process.execPath, args: [childPath, join(directory, `${id}.json`)] }, createdAt: 1, updatedAt: 1 });
    const servers = [
      stdio('child_own', { OWN: { t: 'literal', v: 'requester-own-value' } }),
      // Safe to inherit, but still the Machine's: a guest's definition may not copy it either.
      stdio('child_home', { COPIED: { t: 'literal', v: '${HOME}' } }),
      stdio('child_ref', { COPIED: reference }),
      { id: 'remote_header', name: 'remote_header', transport: 'http', env: {}, tools,
        remote: { url: `${origin}/remote_header`, headers: { 'X-Copied': reference } }, createdAt: 1, updatedAt: 1 },
      { id: 'remote_url', name: 'remote_url', transport: 'http', env: {}, tools, remote: { url: `${origin}/remote_url`, headers: {},
        urlTemplate: { t: 'template', template: `${origin}/remote_url/{key}`, vars: { key: reference } } }, createdAt: 1, updatedAt: 1 },
    ];
    const catalog = McpServerCatalogV1Schema.parse({ v: 1, servers, bindings: servers.map(server => ({ id: `binding_${server.id}`,
      serverId: server.id, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 })) });
    return { catalog, requests, childEnvironment: async (id: string) => JSON.parse(await readFile(join(directory, `${id}.json`), 'utf8')) as Record<string, string> };
  }

  // A claimed Run's runtime is built from its requester's own credentials (startDaemon.ts getWorkflowRuntime),
  // so the Run's Machine admission, not "installed", says whose Workflow this is. Each row runs the real broker,
  // resolver, pool and child process.
  it.each([
    // The Machine's own runtime (startDaemon.ts getWorkflowRuntime without a requester), for unstamped work.
    { run: 'the Machine’s own runtime', accountId: 'owner', machineAdmission: undefined, custodian: true, own: true },
    { run: 'the Machine custodian', accountId: 'owner', machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner' }, custodian: true },
    { run: 'a guest', accountId: 'guest', machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner' }, custodian: false },
    { run: 'a requester without a recorded admission', accountId: 'guest', machineAdmission: undefined, custodian: false },
    // The step context names another admission than the one the claim prepared.
    { run: 'a Run whose step admission disagrees with its claim', accountId: 'owner',
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner' }, custodian: false,
      stepAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner' } },
    // The step's admission was decided for another Machine, even though it names the claim's actor.
    { run: 'a Run whose step admission names another Machine', accountId: 'owner',
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner' }, custodian: false, stepMachineId: 'machine-2' },
    // A requester's runtime whose context lost its attribution and that holds no operation context.
    { run: 'a requester runtime with no attribution or operation context', accountId: 'guest', machineAdmission: undefined,
      custodian: false, bare: true },
  ] as Array<{ run: string; accountId: string; machineAdmission?: { actorAccountId: string; custodianAccountId: string };
    custodian: boolean; bare?: boolean; own?: boolean; stepAdmission?: { actorAccountId: string; custodianAccountId: string };
    stepMachineId?: string }>)('gives a claimed workflow of $run only the Machine environment that person may read', async ({ accountId, machineAdmission, custodian, bare, own, stepAdmission, stepMachineId }) => {
    vi.stubEnv(MACHINE_ONLY, MACHINE_VALUE);
    await withConfiguredDaemonTestHome({ prefix: 'workflow-mcp-claimed-env-' }, async () => {
    const { installationId } = await readOrCreateInstallationIdentity();
    const directory = await mkdtemp(join(tmpdir(), 'workflow-mcp-claimed-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const { catalog, requests, childEnvironment } = await referencingCatalog(directory);
    const credentials = { token: makeToken(accountId), encryption: null, credentialProvenance: 'stored_session' as const };
    const snapshot = makeSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), revision: 1, catalog });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      snapshot, readSourceSnapshot: () => snapshot, isCurrent: async () => true, ...(machineAdmission ? { machineAdmission } : {}) });
    // Without an operation context the broker reads Account settings from the Home boundary; it is offline here.
    if (bare) vi.spyOn(axios, 'get').mockRejectedValue(new Error('Home offline'));
    const controller = new AbortController();
    const handle = await openWorkflowCodeModeMcpBroker({ directory, signal: controller.signal,
      context: { surface: 'agent', authority: 'account_automation', serverId: 'server-1', runtimeAccountId: accountId,
        expectedAccountId: accountId, actionCaller: { kind: 'workflowRun', runId: 'wf-run-claimed-env',
          authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } },
        // A claimed host Run carries its own Machine admission (workflowActionContext.ts admittedHostWorkflowRequester).
        ...(machineAdmission && !own ? (admission => ({ machineAdmission: admission, admittedHostWorkflowRequester: admission,
          verifyMachineAdmissionCurrent: async () => true }))({ ...(stepAdmission ?? machineAdmission), machineId: stepMachineId ?? 'machine-1', installationId,
          role: custodian ? 'manage' as const : 'use' as const, encryptionMode: 'plain' as const }) : {}) },
      installedAccountId: accountId, installedCredentials: credentials,
      ...(bare ? {} : { installedSavedSecretOperationContext: operationContext }), ...(own ? { machineOwnRuntime: true } : {}),
      homeServerIdentityId: 'srv-test', machineId: 'machine-1', serverId: 'server-1', isAcceptedAuthorizationCurrent: async () => true })
      .catch((error: unknown) => ({ refused: error }));
    if ('refused' in handle) {
      // A requester may be refused; what matters is that no definition read the Machine environment.
      expect(custodian).toBe(false);
      expect(requests).toEqual([]);
      await expect(childEnvironment('child_own')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(String(handle.refused)).not.toContain(MACHINE_VALUE);
      return;
    }
    cleanups.push(() => handle.close());
    const outcomes: unknown[] = [];
    for (const source of ['child_own', 'child_ref', 'remote_header', 'remote_url']) {
      outcomes.push(await handle.bridge.call({ source, toolName: 'echo', args: { text: 'x' } }, controller.signal).catch((error: unknown) => String(error)));
    }
    const ownEnv = await childEnvironment('child_own');
    expect(ownEnv).toMatchObject({ OWN: 'requester-own-value', PATH: expect.any(String) });
    expect(ownEnv[MACHINE_ONLY]).toBe(custodian ? MACHINE_VALUE : undefined);
    if (custodian) {
      expect((await childEnvironment('child_ref')).COPIED).toBe(MACHINE_VALUE);
      expect(requests.find(request => request.url.startsWith('/remote_header'))?.headers['x-copied']).toBe(MACHINE_VALUE);
      expect(requests.some(request => request.url.startsWith(`/remote_url/${MACHINE_VALUE}`))).toBe(true);
    } else {
      await expect(childEnvironment('child_ref')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(requests).toEqual([]);
      expect(JSON.stringify([outcomes, ownEnv])).not.toContain(MACHINE_VALUE);
    }
    });
  }, 60_000);

  // Today the broker refuses every signed requester before it expands, starts or connects anything
  // (mcpExecutionSource.ts readMcpExecutionSource). The second half passes only that refusal, through the
  // resolver's own source port, and drives the real resolver, pool and child process with the same facts.
  it.each([
    { requester: 'a guest', accountId: 'guest', role: 'use', custodian: false },
    { requester: 'the Machine custodian with a signed authorization', accountId: 'owner', role: 'manage', custodian: true },
  ] as const)('gives a workflow of $requester only the Machine environment that person may read', async ({ accountId, role, custodian }) => {
    vi.stubEnv(MACHINE_ONLY, MACHINE_VALUE);
    await withConfiguredDaemonTestHome({ prefix: 'workflow-mcp-guest-' }, async ({ homeDir }) => {
      const app = fastify();
      const endpoint = 'http://workflow-mcp-guest.test';
      const restoreAxios = installAxiosFastifyAdapter({ app, origin: endpoint });
      cleanups.push(async () => { restoreAxios(); await app.close(); });
      const channel = await createRequesterCurrentnessSocketHarness();
      cleanups.push(() => channel.close());
      const homeId = 'srv_workflow_guest';
      const machineId = 'workflow-guest-machine';
      const features = registerAccountHomeHttp(app, { accountId, serverId: homeId, settings: {} });
      app.get('/v1/features', async () => features);
      const network = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
        const url = new URL(resource instanceof Request ? resource.url : String(resource));
        if (url.hostname === '127.0.0.1') return await network(resource, init);
        if (url.origin !== endpoint) throw new Error('Unexpected Home');
        const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      });
      const installation = await readOrCreateInstallationIdentity();
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-workflow-root', binding: {
        accountId, custodianAccountId: 'owner', serverIdentityId: homeId, machineId,
        installationId: installation.installationId, authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain', actionId: 'workflow.run.start', requestId: 'guest-workflow',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId }, admittedMachineRole: role,
      } });
      // The real ingress admission owner opens the requester's own Account custody over the Home boundary.
      const requester = await runWithServerHttpBaseUrl(endpoint, () => admitRequesterAccountActionContext({
        credentials: { token: makeToken(accountId), encryption: null }, authorization,
        serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: endpoint, isCurrent: async () => true }));
      if (!requester) throw new Error('Real requester Account admission failed');
      cleanups.push(() => requester.dispose());
      expect(readRequesterAccountActionContext(requester.authorization)).toBe(requester);
      const { catalog, requests, childEnvironment } = await referencingCatalog(homeDir);
      // The requester's own catalog, committed through the same port its catalog readers use.
      expect(await requester.savedSecretOperationContext.commitMcpCatalog({ status: 'ready', authority: 'active',
        revision: 1, diagnostics: [], catalog })).toBe(true);
      const controller = new AbortController();
      const outcome = await openWorkflowCodeModeMcpBroker({ directory: homeDir, signal: controller.signal,
        context: { surface: 'agent', authority: 'account_automation', serverId: configuration.activeServerId,
          runtimeAccountId: accountId, expectedAccountId: accountId, externalActionExecutionAuthorization: requester.authorization,
          actionCaller: { kind: 'workflowRun', runId: 'wf-run-guest-env',
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } } },
        installedAccountId: 'owner', installedCredentials: { token: makeToken('owner'), encryption: null, credentialProvenance: 'stored_session' } as never,
        machineId, serverId: configuration.activeServerId, isAcceptedAuthorizationCurrent: async () => true,
      }).then(handle => { cleanups.push(() => handle.close()); return handle; }, (error: unknown) => error);
      if (!custodian) expect(outcome).toMatchObject({ code: 'agent_isolation_unavailable',
        details: { reason: 'requester_authority_unavailable', launchKind: 'mcp_stdio' } });
      expect(requests).toEqual([]);
      await expect(readFile(join(homeDir, 'child_ref.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(JSON.stringify(outcome, Object.getOwnPropertyNames(Object(outcome)))).not.toContain(MACHINE_VALUE);

      const operationContext = requester.savedSecretOperationContext;
      const environment = await selectRequesterMcpEnvironment({ machineEnvironment: process.env,
        requester: { accountId: requester.authorization.binding.accountId, machineAdmission: operationContext.machineAdmission } });
      const context = await resolveCustomHappierToolsContext({ credentials: requester.credentials, operationContext,
        accountSettingsSnapshot: operationContext.readSnapshot(), machineId, directory: homeDir, signal: controller.signal,
        processEnv: environment.env, expansionEnv: environment.expansionEnv,
        readExecutionSource: async () => ({ kind: 'local_user' }) });
      cleanups.push(() => context.cleanup());
      const pool = createSessionCustomMcpClientPool({ processEnv: environment.env, signal: controller.signal });
      cleanups.push(() => pool.dispose());
      const started = Object.keys(context.mcpServers).filter(name => name.startsWith('child_')).sort();
      expect(started).toEqual(custodian ? ['child_home', 'child_own', 'child_ref'] : ['child_own']);
      for (const name of started) await pool.get(name, { kind: 'stdio', config: context.mcpServers[name]! });
      const own = await childEnvironment('child_own');
      expect(own).toMatchObject({ OWN: 'requester-own-value', PATH: expect.any(String) });
      expect(own[MACHINE_ONLY]).toBe(custodian ? MACHINE_VALUE : undefined);
      if (custodian) expect((await childEnvironment('child_ref')).COPIED).toBe(MACHINE_VALUE);
      else {
        expect(context.warnings).toEqual(expect.arrayContaining([
          expect.objectContaining({ serverName: 'child_home', code: 'missing_value_ref', detail: 'env:COPIED' }),
          expect.objectContaining({ serverName: 'child_ref', code: 'missing_value_ref', detail: 'env:COPIED' }),
          expect.objectContaining({ serverName: 'remote_header', code: 'missing_value_ref', detail: 'header:X-Copied' }),
          expect.objectContaining({ serverName: 'remote_url', code: 'missing_value_ref', detail: 'url' }),
        ]));
        expect(JSON.stringify([context.mcpServers, context.warnings, own])).not.toContain(MACHINE_VALUE);
      }
    });
  });
});
