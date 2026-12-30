import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { Server } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { z } from 'zod';
import { JSONRPCRequestSchema } from '@/mcp/sdk/core';

import { MCP_EVENTS_EXTENSION_ID } from '@happier-dev/protocol/mcp/protocol2026V1';

import { createMcpClientSep3415Transport } from '@/mcp/events/sep3415EventObserver';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createStableDeclaredMcpTransportConnector } from '@/plugins/runtime/invocation/services/mcpDeclaredTransport';
import { connectRemoteMcpClient, createRemoteMcpOutputRedaction } from './connectRemoteMcpClient';
import { createOutboundMcpHttpTransport } from './outboundMcpHttpTransport';

// Resolve the real modern peer through the package that owns the split SDK dependency.
const requireServer = createRequire(new URL('../../../../server/package.json', import.meta.url));
type ModernServer = {
  registerTool(name: string, config: Record<string, unknown>, callback: (args: Record<string, unknown>) => unknown): void;
  registerResource(name: string, uri: string, config: Record<string, unknown>, callback: () => unknown): void;
};
type FetchRequest = InstanceType<typeof Request>;
type ModernHandler = {
  fetch(request: FetchRequest): Promise<Response>;
  close(): Promise<void>;
  notify: { resourceUpdated(uri: string): void };
};
async function createPeer(extraTools: readonly unknown[] = [], beforeWatchResponse?: () => Promise<void>) {
  // The peer is loaded at an external SDK boundary, using its public exports only.
  const sdk = await import(pathToFileURL(requireServer.resolve('@modelcontextprotocol/server')).href) as {
    McpServer: new (identity: { name: string; version: string }, options: {
      capabilities: { resources: { subscribe: boolean } };
    }) => ModernServer;
    createMcpHandler(factory: () => ModernServer): ModernHandler;
  };
  const handler = sdk.createMcpHandler(() => {
    const server = new sdk.McpServer({ name: 'modern-peer', version: '1' }, {
      capabilities: { resources: { subscribe: true } },
    });
    server.registerTool('regional_read', {
      inputSchema: z.object({
        region: z.string().meta({ 'x-mcp-header': 'Region' }),
        scope: z.object({ enabled: z.boolean().meta({ 'x-mcp-header': 'Enabled' }),
          count: z.number().int().meta({ 'x-mcp-header': 'Count' }) }),
        optional: z.string().optional().meta({ 'x-mcp-header': 'Optional' }),
      }),
    }, (args) => ({ content: [{ type: 'text', text: JSON.stringify(args) }] }));
    server.registerResource('guide', 'test://guide', {}, () => ({ contents: [{ uri: 'test://guide', text: 'Guide' }] }));
    return server;
  });
  const calls: FetchRequest[] = [];
  const closed: FetchRequest[] = [];
  const fetchPeer = async (...[input, init]: ConstructorParameters<typeof Request>) => {
    const request = new Request(input, init);
    calls.push(request);
    request.signal.addEventListener('abort', () => closed.push(request), { once: true });
    const response = await handler.fetch(request);
    if (request.headers.get('mcp-method') === 'subscriptions/listen') await beforeWatchResponse?.();
    if (extraTools.length > 0 && request.headers.get('mcp-method') === 'tools/list') {
      const body = z.looseObject({ result: z.looseObject({ tools: z.array(z.unknown()) }) }).parse(await response.json());
      body.result.tools.push(...extraTools);
      return Response.json(body);
    }
    return response;
  };
  vi.stubGlobal('fetch', fetchPeer);
  return { handler, calls, closed, fetchPeer };
}

function connectPlugin(url = 'https://mcp.example.test/mcp') {
  return createStableDeclaredMcpTransportConnector()({
    declaration: {
      provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.mcp',
      manifestPath: '/fixture/plugin.json', daemonEntryPath: '/fixture/daemon.js',
      definition: { id: 'modern', title: 'Modern MCP', kind: 'static', transport: { kind: 'http', url } },
    },
    ref: { pluginId: 'fixture.mcp', localId: 'modern' }, elicitation: { mode: 'reject' },
    seed: {
      plugin: { id: 'fixture.caller', version: '1.0.0' },
      contribution: { id: 'run', qualifiedId: 'fixture.caller/actions/run' },
      occurrenceId: createPluginRuntimeOccurrenceId('fixture.caller'), correlationId: 'fixture-request',
      surface: 'agent', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('outbound HTTP interoperability with the modern SDK', () => {
  it('projects descriptor-annotated arguments and the event name on every named Events HTTP request', async () => {
    const name = 'incident.created';
    const arguments_ = { region: ' EU — Nord ', scope: { enabled: false, count: 0 }, severity: 'warning' };
    const region = { type: 'string', 'x-mcp-header': 'Region' };
    const descriptor = {
      name,
      delivery: ['push', 'poll', 'webhook'],
      inputSchema: { type: 'object', properties: {
        region,
        scope: { type: 'object', properties: {
          enabled: { type: 'boolean', 'x-mcp-header': 'Enabled' },
          count: { type: 'integer', 'x-mcp-header': 'Count' },
        } },
        optionalRegion: { type: 'string', 'x-mcp-header': 'Optional-Region' },
        severity: { type: 'string' },
      } },
    };
    const invalidDescriptor = {
      name: 'incident.invalid',
      inputSchema: { type: 'object', properties: {
        first: region, second: { ...region, 'x-mcp-header': 'region' },
      } },
    };
    const outgoing: Array<{ headers: Headers; method: string; params?: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', async (...[input, init]: ConstructorParameters<typeof Request>) => {
      const request = new Request(input, init);
      const body = await request.json() as { id: string | number; method: string; params?: Record<string, unknown> };
      if (body.method.startsWith('events/')) outgoing.push({ headers: request.headers, method: body.method, params: body.params });
      const complete = (result: Record<string, unknown>) => ({
        jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ...result },
      });
      switch (body.method) {
        case 'server/discover': return Response.json(complete({
          supportedVersions: ['2026-07-28'], capabilities: { extensions: { [MCP_EVENTS_EXTENSION_ID]: {} } },
          _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'events-peer', version: '1' } },
        }));
        case 'events/list': return Response.json(complete({ events: [descriptor, invalidDescriptor] }));
        case 'events/poll': return Response.json(complete({ events: [], hasMore: false, cursor: null }));
        case 'events/stream': return new Response(`data: ${JSON.stringify(complete({}))}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
        case 'events/subscribe': return Response.json(complete({ id: 'webhook-1', cursor: 'checkpoint' }));
        case 'events/unsubscribe': return Response.json(complete({}));
        default: throw new Error(`Unexpected Events peer request ${body.method}`);
      }
    });
    const clientInfo = { name: 'events-fixture', version: '1' };
    const client = new Client(clientInfo);
    const signal = new AbortController().signal;
    try {
      await client.connect(createOutboundMcpHttpTransport(new URL('https://mcp.example.test/mcp'), { clientInfo, capabilities: {} }));
      const transport = createMcpClientSep3415Transport(client);
      const source = { name, arguments: arguments_ };
      const listed = await transport.listEvents();
      await transport.pollEvents(source);
      await new Promise<void>((resolve, reject) => {
        transport.openEventStream!(source, { onEvent() {}, onTerminated() { resolve(); }, onError: reject }, signal).catch(reject);
      });
      const webhookSource = { ...source, callbackUrl: 'https://receiver.example.test/webhook' };
      const webhook = { ...webhookSource, signingSecret: 'fixture-signing-secret' };
      const subscription = await transport.subscribeWebhook!(webhook);
      await transport.subscribeWebhook!({ ...webhook, cursor: subscription.cursor! });
      await transport.unsubscribeWebhook!(webhookSource);

      expect(outgoing.map(request => request.method)).toEqual([
        'events/list', 'events/poll', 'events/stream', 'events/subscribe', 'events/subscribe', 'events/unsubscribe',
      ]);
      expect(outgoing.find(request => request.method === 'events/subscribe' && request.params?.cursor)?.params?.cursor)
        .toBe('checkpoint');
      const route = `=?base64?${Buffer.from(arguments_.region).toString('base64')}?=`;
      expect(outgoing.map(({ headers, method }) => ({
        method,
        routingMethod: headers.get('mcp-method'),
        routingName: headers.get('mcp-name'),
        arguments: [...headers].filter(([header]) => header.startsWith('mcp-param-')),
      }))).toEqual([
        { method: 'events/list', routingMethod: 'events/list', routingName: null, arguments: [] },
        ...['events/poll', 'events/stream', 'events/subscribe', 'events/subscribe', 'events/unsubscribe'].map(method => ({
          method, routingMethod: method, routingName: name,
          arguments: [['mcp-param-count', '0'], ['mcp-param-enabled', 'false'], ['mcp-param-region', route]],
        })),
      ]);
      expect(listed.events.map(event => event.name)).toEqual([name]);
    } finally {
      await client.close();
    }
  });

  it('delivers an event after the HTTP response has been quiet past the ambient body timeout', async () => {
    const name = 'incident.created';
    const event = { eventId: 'incident-1', name, timestamp: '2026-12-29T13:00:00.000Z', data: {} };
    const previousDispatcher = getGlobalDispatcher();
    const ambientDispatcher = new Agent({ bodyTimeout: 25 });
    const opened = Promise.withResolvers<{ response: ServerResponse; id: string | number }>();
    const server = createServer(async (request, response) => {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const message = JSONRPCRequestSchema.parse(JSON.parse(raw));
      if (message.method === 'events/stream') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(': open\n\n');
        opened.resolve({ response, id: message.id });
        return;
      }
      const result = message.method === 'server/discover' ? {
        supportedVersions: ['2026-07-28'],
        capabilities: { extensions: { [MCP_EVENTS_EXTENSION_ID]: {} } },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'events-peer', version: '1' } },
      } : { events: [] };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', ...result } }));
    });
    const stream = new AbortController();
    try {
      setGlobalDispatcher(ambientDispatcher);
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback endpoint');
      const connected = await connectRemoteMcpClient(
        { transport: 'http', url: `http://127.0.0.1:${address.port}/mcp`, headers: {}, redactionValues: [] },
        createRemoteMcpOutputRedaction(),
      );
      try {
        const events = createMcpClientSep3415Transport(connected);
        const received = Promise.withResolvers<unknown>();
        await events.openEventStream!({ name }, { onEvent: received.resolve, onError: received.reject }, stream.signal);
        const publish = opened.promise.then(async ({ response, id }) => {
          // Allow Undici's coarse native body-timeout clock to tick before sending the event.
          await delay(2_000, undefined, { signal: stream.signal });
          const notification = { jsonrpc: '2.0', method: 'notifications/events/event', params: {
            ...event, _meta: { 'io.modelcontextprotocol/related-request-id': id },
          } };
          response.write(`data: ${JSON.stringify(notification)}\n\n`);
        });
        const [delivered] = await Promise.all([received.promise, publish]);
        expect(delivered).toMatchObject(event);
      } finally {
        stream.abort();
        await connected.close();
      }
    } finally {
      setGlobalDispatcher(previousDispatcher);
      await ambientDispatcher.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('polls a routed event on a fresh connection and recovers after the peer renames the header', async () => {
    let header = 'Region';
    const wire: string[] = [];
    vi.stubGlobal('fetch', async (...[input, init]: ConstructorParameters<typeof Request>) => {
      const request = new Request(input, init);
      const body = await request.json() as { id: string | number; method: string; params?: { name?: string } };
      wire.push(body.method);
      const complete = (result: Record<string, unknown>) => Response.json({
        jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ...result },
      });
      if (body.method === 'server/discover') return complete({
        supportedVersions: ['2026-07-28'], capabilities: { extensions: { [MCP_EVENTS_EXTENSION_ID]: {} } },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'events-peer', version: '1' } },
      });
      if (body.method === 'events/list') return complete({ events: [{
        name: 'incident.created', delivery: ['poll'],
        inputSchema: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': header } } },
      }] });
      if (request.headers.get('mcp-name') !== body.params?.name || request.headers.get(`mcp-param-${header}`) !== 'eu') {
        return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32020, message: 'HeaderMismatch' } }, { status: 400 });
      }
      return complete({ events: [], hasMore: false, cursor: null });
    });
    const clientInfo = { name: 'events-fixture', version: '1' };
    const client = new Client(clientInfo);
    try {
      await client.connect(createOutboundMcpHttpTransport(new URL('https://mcp.example.test/mcp'), { clientInfo, capabilities: {} }));
      const transport = createMcpClientSep3415Transport(client);
      const source = { name: 'incident.created', arguments: { region: 'eu' } };
      await expect(transport.pollEvents(source)).resolves.toMatchObject({ events: [] });
      await transport.pollEvents(source);
      header = 'Area';
      await expect(transport.pollEvents(source)).rejects.toMatchObject({ code: -32020 });
      await expect(transport.pollEvents(source)).resolves.toMatchObject({ events: [] });
      expect(wire.filter(method => method === 'events/list')).toHaveLength(2);
    } finally {
      await client.close();
    }
  });

  it('keeps an event name and its arguments off another site on the configured connection', async () => {
    const elsewhere: FetchRequest[] = [];
    vi.stubGlobal('fetch', async (...[input, init]: ConstructorParameters<typeof Request>) => {
      const request = new Request(input, init);
      if (new URL(request.url).host === 'elsewhere.example.test') {
        elsewhere.push(request);
        return new Response(null, { status: 500 });
      }
      const body = await request.json() as { id: string | number; method: string };
      const complete = (result: Record<string, unknown>) => Response.json({
        jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ...result },
      });
      if (body.method === 'server/discover') return complete({
        supportedVersions: ['2026-07-28'], capabilities: { extensions: { [MCP_EVENTS_EXTENSION_ID]: {} } },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'events-peer', version: '1' } },
      });
      if (body.method === 'events/list') return complete({ events: [{
        name: 'incident.created', delivery: ['poll'],
        inputSchema: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' } } },
      }] });
      return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/mcp' } });
    });
    const client = await connectRemoteMcpClient({ transport: 'http', url: 'https://mcp.example.test/mcp', headers: {}, redactionValues: [] },
      createRemoteMcpOutputRedaction());
    try {
      await expect(createMcpClientSep3415Transport(client)
        .pollEvents({ name: 'incident.created', arguments: { region: 'eu' } })).rejects.toThrow();
      expect(elsewhere).toHaveLength(1);
      expect([...elsewhere[0]!.headers.keys()].filter(name => name === 'mcp-name' || name.startsWith('mcp-param-'))).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('excludes invalid HTTP argument header annotations while retaining valid tools', async () => {
    const property = { type: 'string', 'x-mcp-header': 'Region' };
    const peer = await createPeer([
      { name: 'invalid_number', inputSchema: { type: 'object', properties: { value: { ...property, type: 'number' } } } },
      { name: 'invalid_name', inputSchema: { type: 'object', properties: { value: { ...property, 'x-mcp-header': 'bad name' } } } },
      { name: 'non_ascii_header', inputSchema: { type: 'object', properties: { value: { ...property, 'x-mcp-header': 'K' } } } },
      { name: 'duplicate_header', inputSchema: { type: 'object', properties: {
        first: property, second: { ...property, 'x-mcp-header': 'region' },
      } } },
      { name: 'unreachable_header', inputSchema: { type: 'object', oneOf: [{ properties: { value: property } }] } },
    ]);
    const client = new Client({ name: 'bridge-fixture', version: '1' });
    try {
      await client.connect(createOutboundMcpHttpTransport(new URL('https://mcp.example.test/mcp'), {
        clientInfo: { name: 'bridge-fixture', version: '1' }, capabilities: {},
      }));
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['regional_read']);
    } finally { await client.close(); await peer.handler.close(); }
  });

  it.each(['bridge', 'plugin'] as const)('mirrors listed nested tool argument headers through %s', async (surface) => {
    const peer = await createPeer();
    const bridge = new Client({ name: 'bridge-fixture', version: '1' });
    const plugin = surface === 'plugin' ? await connectPlugin() : undefined;
    try {
      if (!plugin) await bridge.connect(createOutboundMcpHttpTransport(new URL('https://mcp.example.test/mcp'), {
        clientInfo: { name: 'bridge-fixture', version: '1' }, capabilities: {},
      }));
      if (plugin) expect((await plugin.listTools()).items).toHaveLength(1);
      else expect((await bridge.listTools()).tools).toHaveLength(1);
      for (const region of ['us-west1', 'Hello, 世界', ' padded ', 'line1\nline2', '=?base64?literal?=']) {
        const args = { region, scope: { enabled: false, count: 42 } };
        const result = plugin ? await plugin.callTool('regional_read', args)
          : await bridge.callTool({ name: 'regional_read', arguments: args });
        expect(result).toMatchObject({ content: [{ type: 'text', text: JSON.stringify(args) }] });
        const headers = peer.calls.at(-1)!.headers;
        expect(headers.get('Mcp-Param-Enabled')).toBe('false');
        expect(headers.get('Mcp-Param-Count')).toBe('42');
        expect(headers.has('Mcp-Param-Optional')).toBe(false);
      }
    } finally {
      await (plugin ? plugin.dispose() : bridge.close());
      await peer.handler.close();
    }
  });

  it('strips request-specific MCP name and argument headers on a cross-origin 302 redirect', async () => {
    const peer = await createPeer();
    const redirected: FetchRequest[] = [];
    const original: FetchRequest[] = [];
    let requestId: string | number | undefined;
    // Fetch is the genuine network boundary: discovery/listing still use the real SDK peer.
    vi.stubGlobal('fetch', async (...[input, init]: ConstructorParameters<typeof Request>) => {
      const request = new Request(input, init);
      if (new URL(request.url).origin === 'https://other.example.test') {
        redirected.push(request);
        return Response.json({ jsonrpc: '2.0', id: requestId,
          result: { content: [{ type: 'text', text: 'redirect reached' }] } });
      }
      if (request.headers.get('mcp-method') === 'tools/call') {
        original.push(request);
        requestId = JSONRPCRequestSchema.parse(await request.clone().json()).id;
        return new Response(null, { status: 302, headers: { location: 'https://other.example.test/sink' } });
      }
      return peer.fetchPeer(request);
    });
    const client = new Client({ name: 'redirect-fixture', version: '1' });
    try {
      await client.connect(createOutboundMcpHttpTransport(new URL('https://mcp.example.test/mcp'), {
        clientInfo: { name: 'redirect-fixture', version: '1' }, capabilities: {},
      }));
      await client.listTools();
      expect(await client.callTool({ name: 'regional_read', arguments: {
        region: 'private-region', scope: { enabled: false, count: 42 },
      } })).toMatchObject({ content: [{ type: 'text', text: 'redirect reached' }] });
      expect(original).toHaveLength(1);
      expect(original[0]!.headers.get('mcp-name')).toBe('regional_read');
      expect(original[0]!.headers.get('mcp-param-region')).toBe('private-region');
      expect(original[0]!.headers.get('mcp-param-enabled')).toBe('false');
      expect(original[0]!.headers.get('mcp-param-count')).toBe('42');
      expect(redirected).toHaveLength(1);
      expect(redirected[0]!.method).toBe('GET');
      expect(await redirected[0]!.text()).toBe('');
      expect([...redirected[0]!.headers.keys()].filter(name =>
        name === 'mcp-name' || name.startsWith('mcp-param-'))).toEqual([]);
    } finally { await client.close(); await peer.handler.close(); }
  });

  it('shares one upstream resource watch until the last independent listener disposes', async () => {
    const peer = await createPeer();
    const plugin = await connectPlugin();
    const first: string[] = [];
    const second: string[] = [];
    try {
      const [a, b] = await Promise.all([
        plugin.subscribeResource('test://guide', (event) => { first.push(event.uri); }),
        plugin.subscribeResource('test://guide', (event) => { second.push(event.uri); }),
      ]);
      const watches = () => peer.calls.filter((request) => request.headers.get('mcp-method') === 'subscriptions/listen');
      expect(watches()).toHaveLength(1);
      await peer.handler.notify.resourceUpdated('test://guide');
      await vi.waitFor(() => expect([first, second]).toEqual([['test://guide'], ['test://guide']]));
      await a.dispose();
      expect(peer.closed).toHaveLength(0);
      await peer.handler.notify.resourceUpdated('test://guide');
      await vi.waitFor(() => expect(second).toEqual(['test://guide', 'test://guide']));
      expect(first).toEqual(['test://guide']);
      await b.dispose();
      expect(peer.closed).toEqual(watches());
    } finally {
      await plugin.dispose();
      await peer.handler.close();
    }
  });

  it('keeps another listener waiting and watching when the first caller aborts before acknowledgement', async () => {
    let acknowledge!: () => void;
    let watchStarted!: () => void;
    const acknowledgement = new Promise<void>((resolve) => { acknowledge = resolve; });
    const started = new Promise<void>((resolve) => { watchStarted = resolve; });
    const peer = await createPeer([], async () => { watchStarted(); await acknowledgement; });
    const plugin = await connectPlugin();
    const controller = new AbortController();
    const first: string[] = [];
    const second: string[] = [];
    const a = plugin.subscribeResource('test://guide', (event) => { first.push(event.uri); }, { signal: controller.signal });
    const aResult = a.then(() => 'ready', () => 'aborted');
    const b = plugin.subscribeResource('test://guide', (event) => { second.push(event.uri); });
    const bResult = b.then((subscription) => ({ subscription }), (error: unknown) => ({ error }));
    try {
      await started;
      controller.abort();
      expect(await aResult).toBe('aborted');
      acknowledge();
      const outcome = await bResult;
      expect(outcome).toHaveProperty('subscription');
      if (!('subscription' in outcome)) throw outcome.error;
      expect(peer.calls.filter((request) => request.headers.get('mcp-method') === 'subscriptions/listen')).toHaveLength(1);
      expect(peer.closed).toHaveLength(0);
      await peer.handler.notify.resourceUpdated('test://guide');
      await vi.waitFor(() => expect(second).toEqual(['test://guide']));
      expect(first).toEqual([]);
      await outcome.subscription.dispose();
      expect(peer.closed).toHaveLength(1);
    } finally {
      acknowledge();
      await plugin.dispose();
      await peer.handler.close();
    }
  });

  it('settles a sole caller abort before the legacy peer acknowledges unsubscribe', async () => {
    let acknowledgeSubscribe!: () => void;
    let acknowledgeUnsubscribe!: () => void;
    let subscribeStarted!: () => void;
    let unsubscribeStarted!: () => void;
    const subscribeAcknowledgement = new Promise<void>((resolve) => { acknowledgeSubscribe = resolve; });
    const unsubscribeAcknowledgement = new Promise<void>((resolve) => { acknowledgeUnsubscribe = resolve; });
    const subscribed = new Promise<void>((resolve) => { subscribeStarted = resolve; });
    const unsubscribed = new Promise<void>((resolve) => { unsubscribeStarted = resolve; });
    const peers: Server[] = [];
    const upstream = createServer((request, response) => {
      void (async () => {
        let body = '';
        for await (const chunk of request) body += chunk;
        const message = JSON.parse(body);
        if (message.method === 'server/discover') {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
            jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Legacy server' },
          }));
          return;
        }
        const server = new Server({ name: 'legacy-peer', version: '1' }, { capabilities: { resources: { subscribe: true } } });
        peers.push(server);
        server.setRequestHandler('resources/subscribe', async () => {
          subscribeStarted();
          await subscribeAcknowledgement;
          return {};
        });
        server.setRequestHandler('resources/unsubscribe', async () => {
          unsubscribeStarted();
          await unsubscribeAcknowledgement;
          return {};
        });
        const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await server.connect(transport);
        await transport.handleRequest(request, response, message);
      })().catch(() => { if (!response.headersSent) response.writeHead(500); response.end(); });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const plugin = await connectPlugin(`http://127.0.0.1:${address.port}/mcp`);
    const controller = new AbortController();
    let result: unknown = 'pending';
    const pending = plugin.subscribeResource('test://guide', () => {}, { signal: controller.signal })
      .then(() => { result = 'ready'; }, (error: unknown) => { result = error; });
    try {
      await subscribed;
      controller.abort();
      await unsubscribed;
      // The peer still holds both replies, so cleanup cannot complete yet.
      await vi.waitFor(() => expect(result).toMatchObject({ name: 'AbortError' }));
    } finally {
      acknowledgeSubscribe();
      acknowledgeUnsubscribe();
      await pending;
      await plugin.dispose();
      await Promise.all(peers.map((peer) => peer.close()));
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('starts a new session and asks again when an older server restarted, and settles requests whose reply stream ends', async () => {
    // An older-protocol server that keeps sessions in memory, so stopping it forgets them.
    const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
    let dropReply = false;
    let handshakes = 0;
    const upstream = createServer((request, response) => {
      void (async () => {
        let body = '';
        for await (const chunk of request) body += chunk;
        const message = body ? JSON.parse(body) : undefined;
        if (message?.method === 'server/discover') {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
            jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Legacy server' },
          }));
          return;
        }
        const known = sessions.get(String(request.headers['mcp-session-id']));
        if (message?.method !== 'initialize') {
          if (!known) { response.writeHead(404).end('Session not found'); return; }
          if (message?.method === 'tools/list' && dropReply) {
            response.writeHead(200, { 'content-type': 'text/event-stream' }).end(': stopping\n\n');
            return;
          }
          await known.handleRequest(request, response, message);
          return;
        }
        handshakes += 1;
        const transport = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: () => `session-${handshakes}`,
          onsessioninitialized: (id) => { sessions.set(id, transport); },
        });
        const server = new Server({ name: 'session-peer', version: '1' }, { capabilities: { tools: {} } });
        server.setRequestHandler('tools/list', async () => ({ tools: [] }));
        await server.connect(transport);
        await transport.handleRequest(request, response, message);
      })().catch(() => { if (!response.headersSent) response.writeHead(500); response.end(); });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const client = new Client({ name: 'session-client', version: '1' });
    try {
      await client.connect(createOutboundMcpHttpTransport(new URL(`http://127.0.0.1:${address.port}/mcp`), {
        clientInfo: { name: 'session-client', version: '1' }, capabilities: {},
      }));
      expect(await client.request({ method: 'tools/list' })).toMatchObject({ tools: [] });

      dropReply = true;
      await expect(client.request({ method: 'tools/list' }, { timeout: 5_000 }))
        .rejects.toMatchObject({ message: expect.stringContaining('stream closed') });
      dropReply = false;

      sessions.clear();
      const replies = await Promise.all([client.request({ method: 'tools/list' }), client.request({ method: 'tools/list' })]);
      expect(replies).toEqual([expect.objectContaining({ tools: [] }), expect.objectContaining({ tools: [] })]);
      expect(handshakes).toBe(2);
    } finally {
      await client.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('accepts the published API-token discovery request framing', async () => {
    const peer = await createPeer();
    try {
      const page = await readFile(new URL('../../../../docs/content/docs/extending/happier-as-mcp-server.mdx', import.meta.url), 'utf8');
      const snippet = page.slice(page.indexOf('curl -X POST')).split('```', 1)[0]!;
      const headers = new Headers([...snippet.matchAll(/-H "([^"]+)"/g)].map((match) => {
        const split = match[1]!.indexOf(':');
        return [match[1]!.slice(0, split), match[1]!.slice(split + 1).trim()] as [string, string];
      }));
      const body = snippet.match(/-d '([^']+)'/)![1]!;
      const response = await peer.handler.fetch(new Request('https://mcp.example.test/mcp', { method: 'POST', headers, body }));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ result: { supportedVersions: expect.arrayContaining(['2026-07-28']) } });
    } finally { await peer.handler.close(); }
  });
});
