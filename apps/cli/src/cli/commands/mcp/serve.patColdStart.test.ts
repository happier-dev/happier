import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ExternalActionMachineBootstrapV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

const sdkConnectTelemetry = vi.hoisted(() => ({
  connectCount: 0,
  closeCount: 0,
  reset() {
    this.connectCount = 0;
    this.closeCount = 0;
  },
}));

vi.mock('@happier-dev/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/sdk')>();
  return {
    ...actual,
    connect: (...args: Parameters<typeof actual.connect>) => {
      sdkConnectTelemetry.connectCount += 1;
      const client = actual.connect(...args);
      const realClose = client.close.bind(client);
      return {
        ...client,
        close: async () => {
          sdkConnectTelemetry.closeCount += 1;
          await realClose();
        },
      };
    },
  };
});

import { withCliApiToken } from '@/auth/cliApiToken';
import { configuration, reloadConfiguration } from '@/configuration';
import { disableMcpStdioConsolePatch } from '@/mcp/server/mcpStdioConsolePatch';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import type { McpCommandDeps } from './deps';
import { runMcpServeCommand } from './serve';

const patToken = `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`;

function makeSavedSelection(serverUrl: string, homeServerIdentityId: string) {
  return {
    homeTarget: {
      profileId: 'p2b-pat-home',
      homeServerIdentityId,
      descriptor: {
        v: 1 as const,
        homeServerIdentityId,
        canonicalServerUrl: serverUrl,
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: serverUrl }],
      },
      canonicalAuthUrl: serverUrl,
      applicationUrl: serverUrl,
      webappUrl: serverUrl,
      credentialDestination: {
        v: 1 as const,
        homeServerIdentityId,
        canonicalServerUrl: serverUrl,
        applicationEndpointUrls: [serverUrl],
        irohEndpointIds: [],
      },
      preferredTransport: 'https' as const,
      authority: 'saved_profile' as const,
    },
    serverUrl,
    localServerUrl: serverUrl,
    webappUrl: serverUrl,
    activeServerId: 'p2b-pat-home',
    application: { kind: 'ephemeralEnv' as const },
  };
}

describe('PAT stdio mcp serve cold-start & SDK reuse contracts (P2b)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    sdkConnectTelemetry.reset();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    disableMcpStdioConsolePatch();
    process.env = originalEnv;
    reloadConfiguration();
  });

  it('skips E2EE settings bootstrap, machine id, daemon plugin catalog, and duplicate /v1/features on PAT saved-profile startup', async () => {
    const serverUrl = 'https://pat-saved-home.example.test';
    const homeServerIdentityId = 'srv_pat_saved_home';
    const selection = makeSavedSelection(serverUrl, homeServerIdentityId);
    const observeServerFeaturesSnapshot = vi.fn(async (): Promise<CliServerFeaturesSnapshot> => ({
      status: 'ready',
      provenance: 'public',
      features: FeaturesResponseSchema.parse({
        features: {},
        capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } },
      }),
    }));
    const fetchServerFeaturesSnapshot = vi.fn(async (): Promise<CliServerFeaturesSnapshot> => ({
      status: 'ready',
      provenance: 'authenticated',
      features: FeaturesResponseSchema.parse({
        features: {},
        capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } },
      }),
    }));
    const bootstrapAccountSettingsContext = vi.fn(async () => ({
      source: 'none' as const,
      settings: accountSettingsParse({}),
      settingsVersion: 0,
      loadedAtMs: 0,
      settingsSecretsReadKeys: [],
      whenRefreshed: null,
    }));
    const ensureMachineIdForCredentials = vi.fn(async () => ({ machineId: 'should-not-be-called' }));
    const readDaemonPluginCatalog = vi.fn(async () => ({
      kind: 'available' as const,
      plugins: [],
      tools: [],
    }));
    const resolveLiveDaemonControlTargetForServer = vi.fn(async () => null);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'p2b-pat-startup-test', version: '1.0.0' });
    const connectedServerRef: { current: { close?: () => Promise<void> } | null } = { current: null };

    try {
      await runMcpServeCommand(
        ['serve'],
        {
          readStoredCredentials: async () => ({
            token: patToken,
            encryption: null,
            credentialProvenance: 'api_token',
          }),
          observeServerFeaturesSnapshot,
          fetchServerFeaturesSnapshot,
          bootstrapAccountSettingsContext,
          ensureMachineIdForCredentials,
          readDaemonPluginCatalog,
          resolveLiveDaemonControlTargetForServer,
          connectMcpStdio: async (factory) => {
            const server = await factory({ era: 'legacy' });
            connectedServerRef.current = server as { close?: () => Promise<void> };
            await server.connect(serverTransport);
          },
        } satisfies McpCommandDeps,
        selection,
      );

      expect(bootstrapAccountSettingsContext).toHaveBeenCalledTimes(0);
      expect(ensureMachineIdForCredentials).toHaveBeenCalledTimes(0);
      expect(readDaemonPluginCatalog).toHaveBeenCalledTimes(0);
      expect(resolveLiveDaemonControlTargetForServer).toHaveBeenCalledTimes(0);
      expect(observeServerFeaturesSnapshot).toHaveBeenCalledTimes(1);
      expect(fetchServerFeaturesSnapshot).toHaveBeenCalledTimes(0);

      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        'action_execute',
        'action_spec_get',
        'action_spec_search',
        'approval_request_decide',
        'approval_request_list',
        'change_title',
        'machines_list',
        'projects_list',
        'session_activity_get',
        'session_list',
        'session_message_send',
        'session_needs_you_raise',
        'session_status_get',
        'session_tasks_set',
        'session_transcript_get',
        'session_wait_idle',
      ]);
    } finally {
      await client.close();
      await connectedServerRef.current?.close?.();
    }
  });

  it('fetches /v1/features at most once on PAT --server-url startup while still skipping settings, machine id, and daemon catalog', async () => {
    const serverUrl = 'http://127.0.0.1:53289';
    const fetchServerFeaturesSnapshot = vi.fn(async (): Promise<CliServerFeaturesSnapshot> => ({
      status: 'ready',
      provenance: 'public',
      features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
    }));
    const bootstrapAccountSettingsContext = vi.fn(async () => ({}) as never);
    const ensureMachineIdForCredentials = vi.fn(async () => ({ machineId: 'should-not-run' }));
    const readDaemonPluginCatalog = vi.fn(async () => ({ kind: 'unavailable' as const, code: 'daemon_unavailable' }));
    const connectMcpStdio = vi.fn(async () => {});

    await runMcpServeCommand(['serve', '--server-url', serverUrl], {
      readStoredCredentials: async () => ({
        token: patToken,
        encryption: null,
        credentialProvenance: 'api_token',
      }),
      fetchServerFeaturesSnapshot,
      bootstrapAccountSettingsContext,
      ensureMachineIdForCredentials,
      readDaemonPluginCatalog,
      connectMcpStdio,
    });

    expect(bootstrapAccountSettingsContext).toHaveBeenCalledTimes(0);
    expect(ensureMachineIdForCredentials).toHaveBeenCalledTimes(0);
    expect(readDaemonPluginCatalog).toHaveBeenCalledTimes(0);
    expect(fetchServerFeaturesSnapshot).toHaveBeenCalledTimes(1);
    expect(fetchServerFeaturesSnapshot).toHaveBeenCalledWith({ serverUrl, projection: 'public' });
    expect(connectMcpStdio).toHaveBeenCalledTimes(1);
  });

  it('reads the PAT Action catalog from Home when there is no selectable Machine', async () => {
    const catalog = createActionExecutor({});
    const grant = ApiTokenGrantV1Schema.parse({
      ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['follow.list', 'projects.list', 'account.apiTokens.list'] },
      targets: { sessions: ['granted-session'], machines: [] },
    });
    const unexpectedRequests: string[] = [];
    const home = createServer(async (request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.url?.split('?')[0] === '/v1/machines') {
        response.end('[]');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      const actionId = request.url?.slice('/v1/actions/'.length);
      if (request.headers.authorization === `Bearer ${patToken}` && body?.v === 1
        && body.surface === 'mcp' && body.target === undefined) {
        if (actionId === 'action.spec.search' || actionId === 'action.spec.get') {
          const execution = await catalog.execute(actionId, body.input, { surface: 'mcp',
            externalActionCredential: { accountId: 'owner', principalId: 'pat', credentialId: 'pat', grant },
          });
          response.end(JSON.stringify({ v: 1, actionId, requestId: body.requestId, execution }));
          return;
        }
      }
      unexpectedRequests.push(`${request.method} ${request.url}`);
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'not_found' }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing test Home TCP address');
    const serverUrl = `http://127.0.0.1:${address.port}`;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'scoped-catalog-client', version: '1.0.0' });
    const connectedServer: { current?: { close?: () => Promise<void> } } = {};

    try {
      await runMcpServeCommand(['serve', '--server-url', serverUrl], {
        readStoredCredentials: async () => ({ token: patToken, encryption: null, credentialProvenance: 'api_token' }),
        fetchServerFeaturesSnapshot: async () => ({
          status: 'ready', provenance: 'public', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
        }),
        bootstrapAccountSettingsContext: async () => { throw new Error('An API token must not read Account settings'); },
        ensureMachineIdForCredentials: async () => { throw new Error('An API token must not name a computer'); },
        connectMcpStdio: async (factory) => {
          const server = await factory({ era: 'legacy' });
          connectedServer.current = server as { close?: () => Promise<void> };
          await server.connect(serverTransport);
        },
      });
      await client.connect(clientTransport);
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
        const content = result.content.find(item => item.type === 'text');
        return content?.type === 'text' ? JSON.parse(content.text) : null;
      };
      const search = await call('action_spec_search', { query: 'follow.list' });
      const spec = await call('action_spec_get', { id: 'follow.list' });
      expect.soft(search).toMatchObject({ actionSpecs: expect.arrayContaining([expect.objectContaining({ id: 'follow.list' })]) });
      expect.soft(spec).toMatchObject({ actionSpec: { id: 'follow.list' } });
      for (const id of ['projects.list', 'account.apiTokens.list']) {
        const hidden = await call('action_spec_search', { query: id });
        expect.soft(hidden.actionSpecs.map((item: { id: string }) => item.id)).not.toContain(id);
        expect.soft(await call('action_spec_get', { id })).toMatchObject({ errorCode: 'credential_scope_denied' });
      }
      expect(unexpectedRequests).toEqual([]);
    } finally {
      await client.close();
      await connectedServer.current?.close?.();
      await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    }
  });

  it('reuses one SDK connect() client across consecutive PAT action_execute calls and closes it once on server shutdown', async () => {
    const actionRequests: Array<Readonly<{ path: string; body: unknown; auth: string | undefined }>> = [];
    const waitInput = {
      target: { kind: 'execution_run', serverId: configuration.activeServerId, machineId: 'mach-1', runId: 'run' },
      condition: { kind: 'terminal' },
    };
    const waitResult = { ...waitInput, disposition: 'matched', snapshot: { status: 'succeeded' } };
    const homeRequests: string[] = [];
    const machineRow = ExternalActionMachineBootstrapV1Schema.parse({
      id: 'mach-1',
      kind: 'persistent',
      active: true,
      revokedAt: null,
      replacedByMachineId: null,
    });
    const home = createServer(async (request, response) => {
      homeRequests.push(request.url ?? '');
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      response.setHeader('content-type', 'application/json');
      if (request.method === 'GET' && request.url === '/v1/machines') {
        response.end(JSON.stringify([machineRow]));
        return;
      }
      if (request.url === '/v1/actions/projects.list' || request.url === '/v1/actions/daemon.filesystem.copy') {
        const localCopy = request.url === '/v1/actions/daemon.filesystem.copy';
        actionRequests.push({ path: request.url, body, auth: request.headers.authorization });
        response.end(JSON.stringify({
          v: 1,
          actionId: localCopy ? 'daemon.filesystem.copy' : 'projects.list',
          requestId: body && typeof body === 'object' ? Reflect.get(body, 'requestId') : undefined,
          execution: { ok: true, result: localCopy ? { success: true } : { items: [], truncated: false, coverage: 'complete' } },
        }));
        return;
      }
      if (request.url === '/v1/actions/wait') {
        actionRequests.push({ path: request.url, body, auth: request.headers.authorization });
        response.end(JSON.stringify({
          v: 1,
          actionId: 'wait',
          requestId: body && typeof body === 'object' ? Reflect.get(body, 'requestId') : undefined,
          execution: { ok: true, result: waitResult },
        }));
        return;
      }
      if (request.url === '/v1/actions/action.invoke') {
        actionRequests.push({ path: request.url, body, auth: request.headers.authorization });
        response.end(JSON.stringify({
          v: 1,
          actionId: 'action.invoke',
          requestId: body && typeof body === 'object' ? Reflect.get(body, 'requestId') : undefined,
          execution: { ok: true, result: { echoed: true } },
        }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'not_found' }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing test Home TCP address');
    const endpoint = `http://127.0.0.1:${address.port}`;

    const { mcp, toolNames } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({
      credentials: { token: patToken, encryption: null, credentialProvenance: 'api_token' },
      serverFeaturesSnapshot: {
        status: 'ready',
        provenance: 'public',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      },
    }));

    const client = new Client({ name: 'p2b-sdk-reuse-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);

      const { tools } = await client.listTools();
      expect(toolNames).not.toContain('watch');
      expect.soft(tools.map(({ name }) => name)).not.toContain('watch');
      expect.soft(client.getServerCapabilities()?.resources?.subscribe).not.toBe(true);
      expect(tools.map(({ name }) => name)).toContain('action_execute');

      // No SDK client is opened merely by starting or listing tools.
      expect(sdkConnectTelemetry.connectCount).toBe(0);
      expect(sdkConnectTelemetry.closeCount).toBe(0);

      const source = { serverId: 'source-home', machineId: 'source', rootPath: '/repo', path: 'file.dat' };
      const destination = { ...source, serverId: 'destination-home', machineId: 'mach-1', path: 'copy.dat' };
      const copyOptions = { destination, overwrite: false, recursive: false };
      const refusals = [
        { actionId: 'daemon.filesystem.upload', input: {
          rootPath: '/repo', path: 'file.dat', source: { sourceId: 'unowned-source', sizeBytes: 4 }, overwrite: false,
        } },
        { actionId: 'daemon.filesystem.download', input: {
          rootPath: '/repo', path: 'file.dat', destination: { destinationId: 'unowned-destination' }, asZip: false,
        } },
        { actionId: 'daemon.filesystem.copy', input: { ...copyOptions, kind: 'target_copy', source } },
        { actionId: 'daemon.filesystem.copy', input: { ...copyOptions, kind: 'prepared_transfer', source: {
          ...source, kind: 'entry_tree', sourceId: 'unowned-tree', sizeBytes: 4, sha256: 'a'.repeat(64),
          entryTree: { operationId: 'unowned-operation', expectation: { kind: 'missing' }, blobs: [] },
        } } },
      ];
      const requestsBeforeRefusals = homeRequests.length;
      for (const { actionId, input } of refusals) {
        const result = CallToolResultSchema.parse(await withCliApiToken(patToken, () => client.callTool({
          name: 'action_execute',
          arguments: { actionId, input, machineId: 'mach-1' },
        })));
        expect.soft(result.isError).toBe(true);
        expect.soft(JSON.stringify(result.content), JSON.stringify(input)).toContain('filesystem_transfer_custody_required');
      }
      expect.soft(homeRequests.slice(requestsBeforeRefusals)).toEqual([]);
      expect.soft(sdkConnectTelemetry.connectCount).toBe(0);

      const first = CallToolResultSchema.parse(await withCliApiToken(patToken, () => client.callTool({
        name: 'action_execute',
        arguments: { actionId: 'projects.list', input: {}, machineId: 'mach-1' },
      })));
      expect(first.isError, JSON.stringify(first)).not.toBe(true);
      expect(sdkConnectTelemetry.connectCount).toBe(1);
      expect(sdkConnectTelemetry.closeCount).toBe(0);

      const second = CallToolResultSchema.parse(await withCliApiToken(patToken, () => client.callTool({
        name: 'action_execute',
        arguments: {
          actionId: 'daemon.filesystem.copy',
          input: { rootPath: '/repo', from: 'file.dat', to: 'copy.dat', overwrite: false, recursive: false },
          machineId: 'mach-1',
        },
      })));
      expect(second.isError, JSON.stringify(second)).not.toBe(true);
      expect(sdkConnectTelemetry.connectCount).toBe(1);
      expect(sdkConnectTelemetry.closeCount).toBe(0);

      // Generic contributed plugin action invocation reuses the same SDK client.
      const third = CallToolResultSchema.parse(await withCliApiToken(patToken, () => client.callTool({
        name: 'action_execute',
        arguments: {
          actionId: 'action.invoke',
          input: { action: { pluginId: 'acme.plugin', localId: 'echo' }, input: { value: 1 } },
          machineId: 'mach-1',
        },
      })));
      expect(third.isError, JSON.stringify(third)).not.toBe(true);
      expect(sdkConnectTelemetry.connectCount).toBe(1);
      expect(sdkConnectTelemetry.closeCount).toBe(0);

      const waited = CallToolResultSchema.parse(await withCliApiToken(patToken, () => client.callTool({
        name: 'action_execute',
        arguments: { actionId: 'wait', input: waitInput, machineId: 'mach-1' },
      })));
      expect(waited.isError, JSON.stringify(waited)).not.toBe(true);
      const text = waited.content.find(entry => entry.type === 'text');
      if (!text || text.type !== 'text') throw new Error('Missing wait result');
      expect(JSON.parse(text.text)).toMatchObject(waitResult);

      expect(actionRequests.map((r) => r.path)).toEqual([
        '/v1/actions/projects.list',
        '/v1/actions/daemon.filesystem.copy',
        '/v1/actions/action.invoke',
        '/v1/actions/wait',
      ]);
      expect(actionRequests.every((r) => r.auth === `Bearer ${patToken}`)).toBe(true);

      await client.close();
      await mcp.close();
      expect(sdkConnectTelemetry.closeCount).toBe(1);
    } finally {
      await client.close().catch(() => undefined);
      await mcp.close().catch(() => undefined);
      await new Promise<void>((resolve, reject) => home.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('preserves identical PAT authorization, policy, scope, invalid/cross-account refusal, and token redaction', async () => {
    const httpCalls: string[] = [];
    const machineRow = ExternalActionMachineBootstrapV1Schema.parse({
      id: 'mach-1',
      kind: 'persistent',
      active: true,
      revokedAt: null,
      replacedByMachineId: null,
    });
    const home = createServer(async (request, response) => {
      for await (const _chunk of request) {
        // drain
      }
      response.setHeader('content-type', 'application/json');
      if (request.method === 'GET' && request.url === '/v1/machines') {
        response.end(JSON.stringify([machineRow]));
        return;
      }
      httpCalls.push(request.url ?? '');
      response.statusCode = 403;
      response.end(JSON.stringify({ error: 'api_token_forbidden' }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing test Home TCP address');
    const endpoint = `http://127.0.0.1:${address.port}`;

    const { mcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({
      credentials: { token: patToken, encryption: null, credentialProvenance: 'api_token' },
      serverFeaturesSnapshot: {
        status: 'ready',
        provenance: 'public',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      },
    }));

    const client = new Client({ name: 'p2b-pat-authz-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);

      // 1. Home decides whether this PAT can list Sessions.
      const sessionListRefused = CallToolResultSchema.parse(await client.callTool({
        name: 'action_execute',
        arguments: { actionId: 'session.list', input: {}, machineId: 'mach-1' },
      }));
      expect(sessionListRefused.isError).toBe(true);
      const sessionListRefusal = JSON.stringify(sessionListRefused.content);
      expect(sessionListRefusal).toContain('api_token_forbidden');
      expect(sessionListRefusal).not.toContain(patToken);
      expect(httpCalls.splice(0)).toEqual(['/v1/actions/session.list']);

      // 2. Non-public action (human-only API token creation) is refused before HTTP
      const nonPublicRefused = CallToolResultSchema.parse(await client.callTool({
        name: 'action_execute',
        arguments: { actionId: 'account.apiTokens.create', input: { label: 'nope' } },
      }));
      expect(nonPublicRefused.isError).toBe(true);
      expect(httpCalls).toHaveLength(0);

      // 3. Invalid parameters on session.spawn_new are refused before HTTP
      const invalidParams = CallToolResultSchema.parse(await client.callTool({
        name: 'action_execute',
        arguments: {
          actionId: 'session.spawn_new',
          input: {
            creationKey: 'k',
            executionTarget: { serverId: 's', machineId: 'mach-1' },
            directory: { kind: 'managed' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            observeSessionCommit: true,
          },
        },
      }));
      expect(invalidParams.isError).toBe(true);
      expect(JSON.stringify(invalidParams.content)).toContain('invalid_parameters');
      expect(httpCalls).toHaveLength(0);

      // 4. Cross-account / revoked / forbidden PAT refusal from Home passes through typed error without leaking secret
      const forbidden = CallToolResultSchema.parse(await client.callTool({
        name: 'action_execute',
        arguments: { actionId: 'projects.list', input: {}, machineId: 'mach-1' },
      }));
      expect(forbidden.isError).toBe(true);
      const forbiddenText = JSON.stringify(forbidden.content);
      expect(forbiddenText).toContain('api_token_forbidden');
      expect(forbiddenText).not.toContain(patToken);
      expect(httpCalls).toEqual(['/v1/actions/projects.list']);
    } finally {
      await client.close();
      await mcp.close();
      await new Promise<void>((resolve, reject) => home.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
