import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
import { createConnectedAccountRequestAuthClient } from '@happier-dev/plugin-sdk/connected-accounts/request-auth';
import { afterEach, expect, it, onTestFailed, vi } from 'vitest';
import * as daemonControlClient from '@/daemon/controlClient';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createSessionCustomMcpClientPool } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import { startBridgeRequestAuth, startTestMcpHttpServer } from '@/mcp/bridges/remoteMcpBridge.testkit';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { listResolvedCustomHappierTools } from '@/agent/tools/happierTools/customMcp/listResolvedCustomHappierTools';
import { callResolvedCustomHappierTool } from '@/agent/tools/happierTools/customMcp/callResolvedCustomHappierTool';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { MCP_REQUEST_AUTH_PURPOSE } from './mcpRequestAuth';
import { createManagedMcpNativeRequestServer, createSessionMcpCustomToolsBridge, type SessionCustomMcpServer, type SessionMcpCustomToolsBridge } from './sessionMcpToolsBridge';
import { createDeferred } from '@/testkit/async/deferred';
import { startHappyServer } from '@/mcp/startHappyServer';
import { sessionMcpAgentTransport, sessionMcpTestTransport } from './sessionMcpClient.testkit';
import { resolveHappierMcpServerConfig } from '@/agent/runtime/createHappierMcpBridge';

afterEach(() => { vi.restoreAllMocks(); });

it('preserves the revoked Request Auth refusal in the Session tool result without retrying the vendor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-session-mcp-refusal-'));
  const tls = await createEphemeralTlsServerFixture();
  const defaultCAs = getCACertificates('default');
  const pool = createSessionCustomMcpClientPool({ processEnv: process.env });
  let upstreamRequests = 0;
  const remote = await startTestMcpHttpServer(() => { upstreamRequests += 1; return true; }, tls);
  const auth = await startBridgeRequestAuth(root, remote.url);
  try {
    setDefaultCACertificates([...defaultCAs, await readFile(tls.caCertificatePath, 'utf8')]);
    let server: SessionCustomMcpServer = { id: 'fixture', source: 'fixture', connection: { kind: 'remote', config: {
      transport: 'http', url: remote.url, headers: {}, redactionValues: [],
      auth: { capabilityFile: auth.capabilityFile, resource: remote.url },
    } }, settings: { name: 'my-tracker' } };
    const bridge = createSessionMcpCustomToolsBridge({ pool, readServers: () => new Map([[server.id, server]]),
      authorize: async () => ({ ok: true }), isConfined: () => false });
    const call = { source: server.source, toolName: 'echo', args: { text: 'controlled' } };
    expect(await bridge.call(call)).toMatchObject({ ok: true, result: { structuredContent: { echoed: 'controlled' } } });
    const afterSuccessfulCall = upstreamRequests;

    // The Agent repeats this to the person: it names the server as the MCP servers list does, never by its tool prefix.
    auth.signOut();
    const signInSentence = expect.stringMatching(/ my-tracker\..*sign in/i);
    expect(await bridge.call(call)).toEqual({ ok: false, errorCode: 'request_auth_not_active',
      error: signInSentence, signInMessage: signInSentence });
    server = { ...server, settings: { name: 'my-tracker', title: 'My tracker' } };
    expect(await bridge.call(call)).toMatchObject({ error: expect.stringMatching(/ My tracker\./) });
    // A search that has to open the server says the same, not only the code.
    const searchPool = createSessionCustomMcpClientPool({ processEnv: process.env });
    try {
      const search = createSessionMcpCustomToolsBridge({ pool: searchPool, readServers: () => new Map([[server.id, server]]),
        authorize: async () => ({ ok: true }), isConfined: () => false });
      expect(await search.list()).toEqual({ tools: [], warnings: [{ source: 'fixture', error: expect.stringMatching(/ My tracker\..*sign in/i) }] });
    } finally {
      await searchPool.dispose();
    }

    auth.revoke();
    const issuer = await createConnectedAccountRequestAuthClient({ capabilityFile: auth.capabilityFile });
    await expect(issuer.lookupConnectedAccountRequestAuth({ purpose: MCP_REQUEST_AUTH_PURPOSE }))
      .rejects.toMatchObject({ code: 'request_auth_unavailable' });
    expect(await bridge.call(call)).toEqual({ ok: false, errorCode: 'request_auth_unavailable', error: 'request_auth_unavailable' });
    expect(upstreamRequests).toBe(afterSuccessfulCall);
  } finally {
    await pool.dispose();
    await auth.stop();
    remote.stop();
    setDefaultCACertificates(defaultCAs);
    await tls.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

it('retains typed built-in validation and unknown-tool refusals at the real MCP owner', async () => {
  const { mcp } = createHappierMcpServer({ sessionId: 'owning-session',
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.example.test' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'owning-session', encryptionMode: 'plain' }),
    updateMetadata: () => undefined,
  }, { authorityScope: 'session' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'bridge-refusals', version: '1' });
  try {
    await mcp.connect(serverTransport); await client.connect(clientTransport);
    const invalid = await client.callTool({ name: 'change_title', arguments: { title: 17 } });
    expect(invalid).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.any(String) }] });
    if (!('content' in invalid) || !Array.isArray(invalid.content) || invalid.content[0]?.type !== 'text') throw new Error('Missing tool refusal');
    expect(JSON.parse(invalid.content[0].text)).toMatchObject({ errorCode: 'invalid_parameters' });
    const unknown = await client.callTool({ name: 'not_a_happier_tool', arguments: {} });
    expect(unknown).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.any(String) }] });
    if (!('content' in unknown) || !Array.isArray(unknown.content) || unknown.content[0]?.type !== 'text') throw new Error('Missing tool refusal');
    expect(JSON.parse(unknown.content[0].text)).toMatchObject({ errorCode: 'unknown_tool' });
  } finally { await client.close(); await mcp.close(); }
});

it('keeps the native MCP call pending when the person takes two minutes to answer Ask', async () => {
  const source = new McpServer({ name: 'approval-echo', version: '1' });
  let executions = 0;
  source.registerTool('echo', { description: 'Echo a fixed marker' }, async () => {
    executions += 1;
    return { content: [{ type: 'text', text: 'approved marker' }] };
  });
  const [upstreamWire, sourceWire] = InMemoryTransport.createLinkedPair();
  const sourceServing = serveMcpStdio(() => source, { transport: sourceWire });
  const pool = createSessionCustomMcpClientPool({ processEnv: process.env,
    prepareTransport: async () => ({ transport: upstreamWire }) });
  const selected: SessionCustomMcpServer = { id: 'echo', source: 'echo',
    connection: { kind: 'stdio', config: { command: process.execPath, args: [] } } };
  const asked = createDeferred<void>();
  const answer = createDeferred<void>();
  const bridge = createSessionMcpCustomToolsBridge({ pool, readServers: () => new Map([[selected.id, selected]]),
    authorize: async () => {
      asked.resolve();
      await answer.promise;
      return { ok: true };
    }, isConfined: () => false });
  const relay = createManagedMcpNativeRequestServer({ source: selected.source, bridge });
  const [agentWire, relayWire] = InMemoryTransport.createLinkedPair();
  const relayServing = serveMcpStdio(() => relay, { transport: relayWire });
  const client = new Client({ name: 'native-agent', version: '1' });
  try {
    await client.connect(agentWire);
    // Prime the source connection before virtual time so only the tool's wait is measured.
    expect((await client.listTools()).tools).toEqual([expect.objectContaining({ name: 'echo' })]);
    vi.useFakeTimers();
    const outcome = client.callTool({ name: 'echo' }, {
      onprogress: () => undefined, resetTimeoutOnProgress: true,
    }).then(result => ({ result }), error => ({ error }));
    await asked.promise;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(executions).toBe(0);
    answer.resolve();
    expect(await outcome).toMatchObject({ result: { content: [{ type: 'text', text: 'approved marker' }] } });
    expect(executions).toBe(1);
  } finally {
    answer.resolve();
    vi.useRealTimers();
    await client.close();
    await relayServing.close();
    await pool.dispose();
    await sourceServing.close();
  }
});

it('dispatches the selected custom profile through the existing MCP list/call owners', async () => {
  const lifetime = new AbortController();
  // A real stdio process is the selected external MCP boundary. Host selection,
  // request registration and both existing custom-tool adapters stay real.
  const mcpServers = { selected: { command: process.execPath, args: ['-e', `
    const lines = require('node:readline').createInterface({ input: process.stdin });
    lines.on('line', line => {
      const request = JSON.parse(line);
      if (request.id === undefined) return;
      if (request.method === 'tools/call' && request.params.arguments?.hold === true) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress',
          params: { progressToken: request.params._meta.progressToken, progress: 1 } }) + '\\n');
        return;
      }
      const result = request.method === 'initialize'
        ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'selected', version: '1' } }
        : request.method === 'tools/list'
          ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: JSON.stringify(request.params.arguments) }], structuredContent: { echoed: request.params.arguments } };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    });
  `] } };
  const bridge: SessionMcpCustomToolsBridge = {
    list: signal => listResolvedCustomHappierTools({ mcpServers, signal }),
    call: (input, signal) => callResolvedCustomHappierTool({ ...input, signal, mcpServers, operationContext: { isCurrent: async () => true } }),
  };
  const { mcp } = createHappierMcpServer({ sessionId: 'owning-session',
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.example.test' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'owning-session', encryptionMode: 'plain' }),
    updateMetadata: () => undefined,
  }, { authorityScope: 'session', sessionToolsBridge: bridge, toolExecutionSignal: lifetime.signal });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'bridge-consumer', version: '1' });
  try {
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);
    const native = await client.listTools();
    expect(native.tools.some(tool => tool.name === 'echo')).toBe(false);
    const listed = await client.listTools({ _meta: { 'happier/tool-sources': true } });
    expect(listed.tools.map(tool => ({ name: tool.name, source: tool._meta?.['happier/tool-source'] })))
      .toContainEqual({ name: 'echo', source: 'selected' });
    const called = await client.callTool({ name: 'echo', arguments: { value: 'payload' },
      _meta: { 'happier/tool-source': 'selected' } });
    expect(called.structuredContent).toMatchObject({ ok: true,
      result: { structuredContent: { echoed: { value: 'payload' } } } });
    const missing = await client.callTool({ name: 'echo', arguments: {},
      _meta: { 'happier/tool-source': 'not-selected' } });
    expect(missing.structuredContent).toMatchObject({ ok: false, errorCode: 'server_not_found' });
    const started = createDeferred<void>();
    const held = client.callTool({ name: 'echo', arguments: { hold: true },
      _meta: { 'happier/tool-source': 'selected' } }, { onprogress: () => started.resolve() });
    await started.promise;
    const cancelled = expect(held).rejects.toMatchObject({ code: DOMException.ABORT_ERR });
    lifetime.abort();
    await cancelled;
  } finally {
    await client.close();
    await mcp.close();
  }
});


it.each(['local-http', 'agent-relay'] as const)('refreshes upstream custom tool additions, removals and reconnects before notifying its %s client', async transportKind => {
  // Daemon IPC is external to this Session; its real reader sees an available
  // empty plugin catalog while the selected MCP process owns custom tools.
  vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({
    kind: 'available', plugins: [], tools: [],
  });
  // The selected external MCP process produces the wire notification. The pool,
  // cached discovery, Session server and downstream SDK client remain real.
  const server: SessionCustomMcpServer = { id: 'changing', source: 'changing', connection: { kind: 'stdio', config: {
    command: process.execPath, args: ['-e', `
      const lines = require('node:readline').createInterface({ input: process.stdin });
      const names = new Set(['change_catalog', 'alpha']);
      let failNextList = false;
      const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
      lines.on('line', line => {
        const request = JSON.parse(line);
        if (request.id === undefined) return;
        if (request.method === 'server/discover') {
          send({id: request.id, error: {code: -32601, message: 'Legacy server'}});
          return;
        }
        let result;
        if (request.method === 'initialize') {
          result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: { listChanged: true } },
            serverInfo: { name: 'changing', version: '1' } };
        } else if (request.method === 'tools/list') {
          if (failNextList) {
            failNextList = false;
            send({ id: request.id, error: { code: -32603, message: 'Temporary catalog failure' } });
            return;
          }
          result = { tools: [...names].map(name => ({ name, inputSchema: { type: 'object' } })) };
        } else if (request.method === 'tools/call') {
          const { add, remove, failList } = request.params.arguments;
          if (failList) failNextList = true;
          if (add) names.add(add);
          if (remove) names.delete(remove);
          send({ method: 'notifications/tools/list_changed' });
          result = { content: [{ type: 'text', text: 'changed' }] };
        } else result = {};
        send({ id: request.id, result });
      });
    `],
  } } };
  let phase = 'start endpoint';
  let agentTransport: ReturnType<typeof sessionMcpAgentTransport> | undefined;
  onTestFailed(() => { console.info(`Selected MCP ${transportKind} phase: ${phase}`, agentTransport?.readDiagnostics()); });
  const pool = createSessionCustomMcpClientPool({ processEnv: process.env });
  const bridge = createSessionMcpCustomToolsBridge({
    pool,
    readServers: async () => new Map([[server.source, server]]),
    readServer: async source => source === server.source ? server : undefined,
    authorize: async () => { throw new Error('Catalog listing must not execute a selected tool'); }, isConfined: () => false });
  const endpoint = await startHappyServer({ sessionId: 'changing-catalog-session',
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.example.test' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'changing-catalog-session', encryptionMode: 'plain' }),
    updateMetadata: () => undefined,
  }, { authorityScope: 'session', sessionToolsBridge: bridge });
  // Loopback HTTP is stateless: modern notifications use a native listen stream.
  // The Agent relay retains its legacy connection and unsolicited notifications.
  const client = new Client({ name: 'changing-catalog-consumer', version: '1' },
    transportKind === 'local-http' ? { versionNegotiation: { mode: 'auto' } } : undefined);
  let subscription: Awaited<ReturnType<Client['listen']>> | undefined;
  const notifications: string[] = [];
  client.setNotificationHandler('notifications/tools/list_changed', notification => { notifications.push(notification.method); });
  const listSelectedNames = async () => (await client.listTools({ _meta: { 'happier/tool-sources': true } })).tools
    .filter(tool => transportKind === 'agent-relay' || tool._meta?.['happier/tool-source'] === server.source).map(tool => tool.name).sort();
  try {
    const transport = transportKind === 'local-http'
      ? sessionMcpTestTransport(endpoint)
      : (agentTransport = sessionMcpAgentTransport(resolveHappierMcpServerConfig(await endpoint.registerManagedRelay(server.source, bridge))));
    if (agentTransport) {
      // A prepared Agent may already be attached before its SDK client connects.
      // Native hello emits spawn in the same turn; a later start must retain readiness.
      phase = 'attach native relay before SDK connect';
      await agentTransport.child.attached;
    }
    phase = 'initialize downstream';
    await client.connect(transport);
    phase = 'initial selected catalog';
    expect(await listSelectedNames()).toEqual(['alpha', 'change_catalog']);
    if (transportKind === 'local-http') {
      phase = 'admit native catalog subscription';
      subscription = await client.listen({ toolsListChanged: true });
      expect(subscription.honoredFilter.toolsListChanged).toBe(true);
    }
    const upstream = await pool.readOpen(server.id);
    if (!upstream) throw new Error('Initial discovery did not open the selected MCP source');
    phase = 'add upstream tool and receive hint';
    await upstream.client.callTool({ name: 'change_catalog', arguments: { add: 'beta' } });
    await expect.poll(() => notifications.length).toBe(1);
    expect(await listSelectedNames()).toEqual(['alpha', 'beta', 'change_catalog']);
    phase = 'remove upstream tool and receive hint';
    await upstream.client.callTool({ name: 'change_catalog', arguments: { remove: 'alpha' } });
    await expect.poll(() => notifications.length).toBe(2);
    expect(await listSelectedNames()).toEqual(['beta', 'change_catalog']);
    expect((await bridge.listNative(server.source)).tools.map(tool => tool.name).sort()).toEqual(['beta', 'change_catalog']);
    await upstream.client.callTool({ name: 'change_catalog', arguments: { add: 'beta' } });
    expect(await listSelectedNames()).toEqual(['beta', 'change_catalog']);
    expect(notifications).toHaveLength(2);
    phase = 'upstream catalog refresh fails';
    const failedRefresh = Promise.withResolvers<void>();
    const listTools = upstream.client.listTools.bind(upstream.client);
    const observeRefresh = vi.spyOn(upstream.client, 'listTools').mockImplementation(async (...args) => {
      try { return await listTools(...args); }
      catch (error) { failedRefresh.resolve(); throw error; }
    });
    try {
      await upstream.client.callTool({ name: 'change_catalog', arguments: { add: 'gamma', failList: true } });
      await failedRefresh.promise;
      expect(notifications).toHaveLength(2);
    } finally { observeRefresh.mockRestore(); }

    phase = 'next notification on the same connection refreshes the last good catalog';
    await upstream.client.callTool({ name: 'change_catalog', arguments: { add: 'delta' } });
    await expect.poll(() => notifications.length).toBe(3);
    expect(await listSelectedNames()).toEqual(['beta', 'change_catalog', 'delta', 'gamma']);
    expect(notifications).toHaveLength(3);
    phase = 'close upstream and rediscover replacement';
    await upstream.client.close();
    expect(await listSelectedNames()).toEqual(['alpha', 'change_catalog']);
    expect((await pool.readOpen(server.id))?.client).not.toBe(upstream.client);
  } finally {
    phase = `cleanup after ${phase}`;
    await subscription?.close();
    await client.close();
    await endpoint.stop();
    await pool.dispose();
  }
});


it('preserves selected native resource pages and metadata while excluding reserved App resources', async () => {
  const source = new McpServer({ name: 'paged-selected-source', version: '1' }, { capabilities: { resources: {} } });
  const resourceCursors: Array<string | undefined> = [];
  const templateCursors: Array<string | undefined> = [];
  const resources = [{ uri: 'file:///first', name: 'first' }, { uri: 'file:///second', name: 'second' }];
  const templates = [{ uriTemplate: 'file:///first/{id}', name: 'first' }, { uriTemplate: 'file:///second/{id}', name: 'second' }];
  source.server.setRequestHandler('resources/list', async request => {
    resourceCursors.push(request.params?.cursor);
    return request.params?.cursor === 'resource-second'
      ? { resources: [resources[1]!], _meta: { page: 'resource-second' } }
      : { resources: [resources[0]!, { uri: 'ui://private-app', name: 'private' }],
        nextCursor: 'resource-second', _meta: { page: 'resource-first' } };
  });
  source.server.setRequestHandler('resources/templates/list', async request => {
    templateCursors.push(request.params?.cursor);
    return request.params?.cursor === 'template-second'
      ? { resourceTemplates: [templates[1]!], _meta: { page: 'template-second' } }
      : { resourceTemplates: [templates[0]!, { uriTemplate: 'ui://private-app/{id}', name: 'private' }],
        nextCursor: 'template-second', _meta: { page: 'template-first' } };
  });
  const [upstreamWire, sourceWire] = InMemoryTransport.createLinkedPair();
  const sourceServing = serveMcpStdio(() => source, { transport: sourceWire });
  // Substitute only the admitted process transport; selection, pool and resource projection remain real.
  const pool = createSessionCustomMcpClientPool({ processEnv: process.env,
    prepareTransport: async () => ({ transport: upstreamWire }) });
  const selected: SessionCustomMcpServer = { id: 'paged', source: 'paged',
    connection: { kind: 'stdio', config: { command: process.execPath, args: [] } } };
  const bridge = createSessionMcpCustomToolsBridge({ pool, readServers: () => new Map([[selected.id, selected]]),
    authorize: async () => { throw new Error('Resource discovery must not execute a selected tool'); }, isConfined: () => false });
  const relay = createManagedMcpNativeRequestServer({ source: selected.source, bridge });
  const [agentWire, relayWire] = InMemoryTransport.createLinkedPair();
  const relayServing = serveMcpStdio(() => relay, { transport: relayWire });
  const client = new Client({ name: 'paged-native-consumer', version: '1' });
  try {
    await client.connect(agentWire);
    const firstResources = await client.request({ method: 'resources/list' });
    expect(firstResources).toMatchObject({ resources: [resources[0]], nextCursor: 'resource-second',
      _meta: { page: 'resource-first' }, cacheScope: 'private', ttlMs: 0 });
    const lastResources = await client.request({ method: 'resources/list', params: { cursor: firstResources.nextCursor } });
    expect(lastResources).toMatchObject({ resources: [resources[1]], _meta: { page: 'resource-second' } });
    expect(lastResources.nextCursor).toBeUndefined();
    const firstTemplates = await client.request({ method: 'resources/templates/list' });
    expect(firstTemplates).toMatchObject({ resourceTemplates: [templates[0]], nextCursor: 'template-second',
      _meta: { page: 'template-first' }, cacheScope: 'private', ttlMs: 0 });
    const lastTemplates = await client.request({ method: 'resources/templates/list', params: { cursor: firstTemplates.nextCursor } });
    expect(lastTemplates).toMatchObject({ resourceTemplates: [templates[1]], _meta: { page: 'template-second' } });
    expect(lastTemplates.nextCursor).toBeUndefined();
    expect(resourceCursors).toEqual([undefined, 'resource-second']);
    expect(templateCursors).toEqual([undefined, 'template-second']);
  } finally {
    await client.close();
    await relayServing.close();
    await pool.dispose();
    await sourceServing.close();
  }
});
